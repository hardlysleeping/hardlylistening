//! Kept copies: the songs a person asked this device to hold.
//!
//! A phone on a bad connection cannot stream, so the player keeps the bytes it was already
//! allowed to stream and plays them from its own folder. Three rules shape the whole module:
//!
//! * **Only the server a person signed into.** A keep command takes a song id, never an
//!   address. Rust resolves the origin from the bound account, exactly as `subsonic_source`
//!   does, so no payload can point this at another host.
//! * **The folder is ours.** Files live under the app's own data directory, one per song,
//!   named by a sanitised id, and the index that describes them is a JSON file beside them.
//! * **Playback is a loopback URL.** The WebView's `<audio>` needs a URL, not bytes, so a
//!   listener on `127.0.0.1` serves the file with `Range`, which is what seeking needs. Every
//!   URL carries a random per-process capability; no file path is exposed to the page.
//!
//! The half that can be tested on a machine without WebKit is here: the index, the naming
//! rules, the byte arithmetic and a real socket. The Tauri commands below it are glue.

use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// The index lives beside the files it describes.
pub const INDEX_FILE: &str = "index.json";

/// The manifest a chosen folder holds beside the audio files it describes.
pub const MANIFEST_FILE: &str = ".hardlylistening-kept.json";

/// Longest id this player will turn into a file name. Subsonic ids are short; a page that
/// hands us a sentence is a page that is wrong.
const MAX_ID: usize = 96;

/// Longest readable file name this player writes into a chosen folder, in bytes. iOS allows 255
/// bytes per component; the spare room keeps edits in Files from pushing a name over.
const MAX_NAME_BYTES: usize = 200;

const FALLBACK_ARTIST: &str = "Unknown Artist";
const FALLBACK_TITLE: &str = "Untitled";

/// One song the device holds.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Kept {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default, rename = "coverArt", alias = "cover_art")]
    pub cover_art: String,
    pub suffix: String,
    pub bytes: u64,
    #[serde(default)]
    pub kept_at: u64,
}

/// Every kept song, in the order they were kept.
#[derive(Default, Serialize, Deserialize, Clone, Debug)]
pub struct Index {
    #[serde(default)]
    pub entries: Vec<Kept>,
}

impl Index {
    /// Read the index. A missing, empty or corrupt file is an empty index rather than an
    /// error: the files themselves are still on disk, and a person who lost the index has
    /// lost names, not music.
    pub fn load(dir: &Path) -> Index {
        let path = dir.join(INDEX_FILE);
        let Ok(text) = crate::folders::read_to_string(&path) else {
            return Index::default();
        };
        serde_json::from_str(&text).unwrap_or_default()
    }

    /// Write it through a temporary file so a kill mid-write cannot leave half an index.
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let body = serde_json::to_vec_pretty(self)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
        let tmp = dir.join(INDEX_FILE.to_string() + ".tmp");
        crate::folders::write_bytes(&tmp, &body)?;
        match crate::folders::rename_file(&tmp, &dir.join(INDEX_FILE)) {
            Ok(()) => Ok(()),
            Err(error) => {
                let _ = crate::folders::remove_file(&tmp);
                Err(error)
            }
        }
    }

    pub fn get(&self, id: &str) -> Option<&Kept> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    /// One row per song: keeping the same song twice replaces the row instead of adding one.
    pub fn insert(&mut self, entry: Kept) {
        match self.entries.iter_mut().find(|row| row.id == entry.id) {
            Some(row) => *row = entry,
            None => self.entries.push(entry),
        }
    }

    pub fn remove(&mut self, id: &str) -> Option<Kept> {
        let at = self.entries.iter().position(|row| row.id == id)?;
        Some(self.entries.remove(at))
    }

    pub fn total_bytes(&self) -> u64 {
        self.entries.iter().map(|row| row.bytes).sum()
    }
}

/// One song in a chosen folder's manifest. `file` is the readable basename in that folder.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    pub id: String,
    #[serde(default)]
    pub file: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default, rename = "coverArt", alias = "cover_art")]
    pub cover_art: String,
    #[serde(default)]
    pub suffix: String,
    #[serde(default)]
    pub bytes: u64,
    #[serde(default, rename = "keptAt", alias = "kept_at")]
    pub kept_at: u64,
}

impl Entry {
    pub fn kept(&self) -> Kept {
        Kept {
            id: self.id.clone(),
            title: self.title.clone(),
            artist: self.artist.clone(),
            album: self.album.clone(),
            cover_art: self.cover_art.clone(),
            suffix: self.suffix.clone(),
            bytes: self.bytes,
            kept_at: self.kept_at,
        }
    }

    fn from_kept(row: Kept, file: String) -> Entry {
        Entry {
            id: row.id,
            file,
            title: row.title,
            artist: row.artist,
            album: row.album,
            cover_art: row.cover_art,
            suffix: row.suffix,
            bytes: row.bytes,
            kept_at: row.kept_at,
        }
    }
}

/// Every song a chosen folder holds, as its hidden manifest describes them.
#[derive(Default, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FolderManifest {
    #[serde(default)]
    pub entries: Vec<Entry>,
}

impl FolderManifest {
    pub fn load(dir: &Path) -> LoadedManifest {
        load_manifest(dir)
    }

    /// Write the manifest through a temporary file so a kill cannot leave half of one.
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let body = serde_json::to_vec_pretty(self)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
        let tmp = dir.join(format!("{MANIFEST_FILE}.tmp"));
        crate::folders::write_bytes(&tmp, &body)?;
        match crate::folders::rename_file(&tmp, &dir.join(MANIFEST_FILE)) {
            Ok(()) => Ok(()),
            Err(error) => {
                let _ = crate::folders::remove_file(&tmp);
                Err(error)
            }
        }
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    pub fn insert(&mut self, entry: Entry) {
        match self.entries.iter_mut().find(|row| row.id == entry.id) {
            Some(row) => *row = entry,
            None => self.entries.push(entry),
        }
    }

    pub fn remove(&mut self, id: &str) -> Option<Entry> {
        let at = self.entries.iter().position(|row| row.id == id)?;
        Some(self.entries.remove(at))
    }

    pub fn total_bytes(&self) -> u64 {
        self.entries.iter().map(|row| row.bytes).sum()
    }
}

/// What reading a folder manifest found.
#[derive(Clone, Debug, PartialEq)]
pub enum LoadedManifest {
    Missing,
    Corrupt,
    Ready(FolderManifest),
}

/// Read a folder manifest without guessing. A missing or damaged manifest is reported as such
/// so the scan can rebuild it; neither is ever treated as permission to delete files.
pub fn load_manifest(dir: &Path) -> LoadedManifest {
    let path = dir.join(MANIFEST_FILE);
    let Ok(text) = crate::folders::read_to_string(&path) else {
        return if crate::folders::exists(&path) {
            LoadedManifest::Corrupt
        } else {
            LoadedManifest::Missing
        };
    };
    match serde_json::from_str::<FolderManifest>(&text) {
        Ok(manifest) => LoadedManifest::Ready(manifest),
        Err(_) => LoadedManifest::Corrupt,
    }
}

/// Regular files directly inside a folder, sorted by name. Subdirectories and symlinks are
/// ignored: this app writes plain files and serves only what its manifest names.
pub fn list_files(dir: &Path) -> Vec<(String, u64)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<(String, u64)> = entries
        .flatten()
        .filter_map(|entry| {
            if !entry.file_type().ok()?.is_file() {
                return None;
            }
            let meta = entry.metadata().ok()?;
            let name = entry.file_name().into_string().ok()?;
            Some((name, meta.len()))
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// A name this app itself could have written for a kept audio file.
#[derive(Debug, PartialEq)]
struct ParsedName {
    id: String,
    artist: String,
    title: String,
    suffix: String,
}

fn is_audio_suffix(suffix: &str) -> bool {
    matches!(
        suffix,
        "mp3" | "m4a" | "aac" | "flac" | "ogg" | "opus" | "wav" | "webm" | "bin"
    )
}

fn parse_display_name(name: &str) -> Option<ParsedName> {
    if !safe_file_name(name) || name.starts_with('.') {
        return None;
    }
    let bracket = name.rfind(" [")?;
    let prefix = &name[..bracket];
    let rest = &name[bracket + 2..];
    let close = rest.find(']')?;
    let id = &rest[..close];
    if !safe_id(id) {
        return None;
    }
    let suffix = rest[close + 1..].strip_prefix('.')?;
    if suffix.is_empty()
        || suffix.len() > 8
        || !suffix.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return None;
    }
    let suffix = suffix.to_ascii_lowercase();
    if !is_audio_suffix(&suffix) {
        return None;
    }
    let (artist, title) = prefix.split_once(" - ")?;
    let artist = artist.trim();
    let title = title.trim();
    if artist.is_empty() || title.is_empty() {
        return None;
    }
    Some(ParsedName {
        id: id.to_string(),
        artist: artist.to_string(),
        title: title.to_string(),
        suffix,
    })
}

/// Drop manifest entries whose files are gone or whose names are not plain basenames.
/// Files not named by the manifest are never added to the list.
pub fn reconcile(manifest: FolderManifest, files: &[String]) -> FolderManifest {
    let mut out = FolderManifest::default();
    for entry in manifest.entries {
        if !safe_id(&entry.id) || !safe_file_name(&entry.file) {
            continue;
        }
        if !files.iter().any(|name| name == &entry.file) {
            continue;
        }
        if out.get(&entry.id).is_some() {
            continue;
        }
        out.entries.push(entry);
    }
    out
}

/// Rebuild minimal entries from well-formed readable names (best effort after a lost or
/// damaged manifest). Anything that does not carry our `[id].ext` tail is ignored.
pub fn scan_recover(files: &[(String, u64)]) -> FolderManifest {
    let mut sorted = files.to_vec();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    let mut manifest = FolderManifest::default();
    for (name, size) in sorted {
        if manifest.entries.len() >= 100_000 {
            break;
        }
        let Some(parsed) = parse_display_name(&name) else {
            continue;
        };
        if manifest.get(&parsed.id).is_some() {
            continue;
        }
        manifest.entries.push(Entry {
            id: parsed.id,
            file: name,
            title: parsed.title,
            artist: parsed.artist,
            album: String::new(),
            cover_art: String::new(),
            suffix: parsed.suffix,
            bytes: size,
            kept_at: 0,
        });
    }
    manifest
}

/// Remove leftover `.…part` files only when their inner name is one this app would write.
/// A person's own `notes.part` or any other file is never touched.
fn cleanup_parts(dir: &Path, files: &[(String, u64)]) -> bool {
    let mut removed = false;
    for (name, _) in files {
        if !name.starts_with('.') || !name.ends_with(".part") {
            continue;
        }
        let inner = &name[1..name.len() - ".part".len()];
        if parse_display_name(inner).is_none() {
            continue;
        }
        let path = dir.join(name);
        let active = ACTIVE_PARTS.lock().unwrap_or_else(|e| e.into_inner());
        if !active.contains(&path) && crate::folders::remove_file(&path).is_ok() {
            removed = true;
        }
    }
    removed
}

/// Reconcile a chosen folder with its directory listing, recovering a missing or corrupt
/// manifest from readable audio names. Writes back only when something changed.
pub fn sync_folder(dir: &Path) -> Result<FolderManifest, String> {
    std::fs::create_dir_all(dir).map_err(|error| format!("The keep folder could not be opened — {error}"))?;
    let listing = list_files(dir);
    let names: Vec<String> = listing.iter().map(|(name, _)| name.clone()).collect();
    cleanup_parts(dir, &listing);
    match load_manifest(dir) {
        LoadedManifest::Ready(manifest) => {
            let reconciled = reconcile(manifest.clone(), &names);
            if reconciled != manifest {
                reconciled
                    .save(dir)
                    .map_err(|error| format!("The keep manifest could not be written — {error}"))?;
            }
            Ok(reconciled)
        }
        LoadedManifest::Missing => {
            let recovered = scan_recover(&listing);
            if !recovered.entries.is_empty() {
                recovered
                    .save(dir)
                    .map_err(|error| format!("The keep manifest could not be written — {error}"))?;
            }
            Ok(recovered)
        }
        LoadedManifest::Corrupt => {
            let recovered = scan_recover(&listing);
            recovered
                .save(dir)
                .map_err(|error| format!("The keep manifest could not be written — {error}"))?;
            Ok(recovered)
        }
    }
}

/// The same reconciliation without writing: what the loopback listener may serve right now.
pub fn read_folder(dir: &Path) -> FolderManifest {
    let listing = list_files(dir);
    let names: Vec<String> = listing.iter().map(|(name, _)| name.clone()).collect();
    match load_manifest(dir) {
        LoadedManifest::Ready(manifest) => reconcile(manifest, &names),
        LoadedManifest::Missing | LoadedManifest::Corrupt => scan_recover(&listing),
    }
}

/// Whether two readable files hold the same bytes (size first, then a chunked read-back).
/// Callers outside a coordination block use `files_match`, which materialises both first;
/// `copy_verify` runs inside a coordinated write of the temporary file and must not nest a
/// second coordinator on the same path, so it compares the already-materialised source plainly.
fn compare_files(left: &Path, right: &Path) -> Result<bool, String> {
    let left_meta = std::fs::metadata(left).map_err(|error| format!("{left:?}: {error}"))?;
    let right_meta = std::fs::metadata(right).map_err(|error| format!("{right:?}: {error}"))?;
    if !left_meta.is_file() || !right_meta.is_file() || left_meta.len() != right_meta.len() {
        return Ok(false);
    }
    let mut a = std::fs::File::open(left).map_err(|error| format!("{left:?}: {error}"))?;
    let mut b = std::fs::File::open(right).map_err(|error| format!("{right:?}: {error}"))?;
    let mut buf_a = [0u8; 64 * 1024];
    let mut buf_b = [0u8; 64 * 1024];
    loop {
        let read_a = a.read(&mut buf_a).map_err(|error| error.to_string())?;
        let read_b = b.read(&mut buf_b).map_err(|error| error.to_string())?;
        if read_a != read_b {
            return Ok(false);
        }
        if read_a == 0 {
            return Ok(true);
        }
        if buf_a[..read_a] != buf_b[..read_b] {
            return Ok(false);
        }
    }
}

/// Whether two files hold the same bytes, materialising iCloud placeholders first.
pub fn files_match(left: &Path, right: &Path) -> Result<bool, String> {
    if !crate::folders::materialize_file(left) || !crate::folders::materialize_file(right) {
        return Err(format!("{left:?} or {right:?}: not a readable file"));
    }
    compare_files(left, right)
}

/// Copy one file through a hidden temporary sibling, read it back and verify every byte, and
/// only then rename it into place. A mismatch leaves the original untouched and removes the
/// temporary copy.
pub fn copy_verify(src: &Path, dst: &Path) -> Result<u64, String> {
    let parent = dst
        .parent()
        .ok_or_else(|| "The destination has no folder".to_string())?;
    let name = dst
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "The destination has no usable name".to_string())?;
    if !safe_file_name(name) {
        return Err("The destination name is not a plain file name".to_string());
    }
    if !crate::folders::materialize_file(src) {
        return Err("The kept song could not be read".to_string());
    }
    let tmp = parent.join(part_name(name));
    let source = src.to_path_buf();
    let writing = tmp.clone();
    let result = crate::folders::coordinated_write(&writing, move |output_path| {
        let built: Result<u64, String> = (|| -> Result<u64, String> {
            let mut input = std::fs::File::open(&source).map_err(|error| format!("The kept song could not be read — {error}"))?;
            let mut output = std::fs::File::create(output_path).map_err(|error| format!("The copy could not be written — {error}"))?;
            let mut buf = [0u8; 64 * 1024];
            let mut total = 0u64;
            loop {
                let read = input.read(&mut buf).map_err(|error| error.to_string())?;
                if read == 0 {
                    break;
                }
                output.write_all(&buf[..read]).map_err(|error| error.to_string())?;
                total += read as u64;
            }
            output.sync_all().map_err(|error| error.to_string())?;
            drop(output);
            if !compare_files(&source, output_path)? {
                return Err("The copied file did not match the original".to_string());
            }
            Ok(total)
        })();
        Ok(built)
    });
    let result = result.map_err(|error| error.to_string()).and_then(|built| built);
    match result {
        Ok(total) => match crate::folders::rename_file(&tmp, dst) {
            Ok(()) => Ok(total),
            Err(error) => {
                let _ = crate::folders::remove_file(&tmp);
                Err(format!("The copied song could not be finished — {error}"))
            }
        },
        Err(error) => {
            let _ = crate::folders::remove_file(&tmp);
            Err(error)
        }
    }
}

/// Put one finished `.part` file into a chosen folder and update its manifest. A matching file
/// for the same id is kept rather than rewritten; different bytes replace it through the part.
pub fn commit_folder_song(
    dir: &Path,
    manifest: &mut FolderManifest,
    part: &Path,
    mut entry: Entry,
) -> Result<(), String> {
    if !safe_id(&entry.id) || !safe_file_name(&entry.file) {
        return Err("The kept song has an unusable name".to_string());
    }
    let target = dir.join(&entry.file);
    if let Some(existing) = manifest.get(&entry.id).cloned() {
        if existing.file == entry.file
            && crate::folders::materialize_file(&target)
            && files_match(part, &target)?
        {
            let _ = crate::folders::remove_file(part);
            if let Ok(meta) = std::fs::metadata(&target) {
                entry.bytes = meta.len();
            }
            manifest.insert(entry);
            manifest
                .save(dir)
                .map_err(|error| format!("The keep manifest could not be written — {error}"))?;
            return Ok(());
        }
    }
    if let Err(error) = crate::folders::rename_file(part, &target) {
        let _ = crate::folders::remove_file(part);
        return Err(format!("The song could not be finished — {error}"));
    }
    if let Some(existing) = manifest.get(&entry.id).cloned() {
        if existing.file != entry.file && safe_file_name(&existing.file) {
            let _ = crate::folders::remove_file(&dir.join(&existing.file));
        }
    }
    manifest.insert(entry);
    manifest
        .save(dir)
        .map_err(|error| format!("The keep manifest could not be written — {error}"))?;
    Ok(())
}

/// A destination folder's manifest before a staged migration touched it, so a rollback can
/// put that folder back the way it was.
enum ManifestSnapshot {
    Absent,
    Bytes(Vec<u8>),
    Unreadable,
}

fn snapshot_manifest(dir: &Path) -> ManifestSnapshot {
    let path = dir.join(MANIFEST_FILE);
    if !crate::folders::exists(&path) {
        return ManifestSnapshot::Absent;
    }
    match crate::folders::read_to_string(&path) {
        Ok(text) => ManifestSnapshot::Bytes(text.into_bytes()),
        Err(_) => ManifestSnapshot::Unreadable,
    }
}

fn restore_manifest(dir: &Path, snapshot: &ManifestSnapshot) {
    let path = dir.join(MANIFEST_FILE);
    match snapshot {
        ManifestSnapshot::Absent => {
            if crate::folders::exists(&path) {
                let _ = crate::folders::remove_file(&path);
            }
        }
        ManifestSnapshot::Bytes(bytes) => {
            let _ = crate::folders::write_bytes(&path, bytes);
        }
        ManifestSnapshot::Unreadable => {}
    }
}

struct SourceItem {
    entry: Entry,
    source: PathBuf,
}

/// Copy or merge kept songs into a destination folder, verifying every copy before the
/// destination manifest is written. Returns the destination manifest, the destination files
/// this run created, older destination files to remove only after commit, and the manifest
/// snapshot for a rollback; originals are untouched until the caller commits.
struct MigratedDestination {
    manifest: FolderManifest,
    created: Vec<PathBuf>,
    old_to_remove: Vec<PathBuf>,
    snapshot: ManifestSnapshot,
}

fn migrate_items(
    items: &[SourceItem],
    dst_dir: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<MigratedDestination, String> {
    std::fs::create_dir_all(dst_dir)
        .map_err(|error| format!("The keep folder could not be opened — {error}"))?;
    let snapshot = snapshot_manifest(dst_dir);
    let mut created: Vec<PathBuf> = Vec::new();
    match migrate_items_into(items, dst_dir, &mut created, progress) {
        Ok((manifest, old_to_remove)) => Ok(MigratedDestination {
            manifest,
            created,
            old_to_remove,
            snapshot,
        }),
        Err(error) => {
            // Nothing this migration wrote should stay listed or on disk in the destination.
            for path in &created {
                let _ = crate::folders::remove_file(path);
            }
            restore_manifest(dst_dir, &snapshot);
            Err(error)
        }
    }
}

fn migrate_items_into(
    items: &[SourceItem],
    dst_dir: &Path,
    created: &mut Vec<PathBuf>,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<(FolderManifest, Vec<PathBuf>), String> {
    let total = items.len() as u64;
    progress(0, total);
    let mut manifest = sync_folder(dst_dir)?;
    let mut old_to_remove: Vec<PathBuf> = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let source = &item.source;
        if !crate::folders::materialize_file(source) {
            progress(index as u64 + 1, total);
            continue;
        }
        let mut entry = item.entry.clone();
        if let Ok(meta) = std::fs::metadata(source) {
            entry.bytes = meta.len();
        }
        let existing = manifest.get(&entry.id).cloned();
        if let Some(existing) = &existing {
            if safe_file_name(&existing.file) {
                let target = dst_dir.join(&existing.file);
                if crate::folders::materialize_file(&target)
                    && files_match(source, &target)?
                {
                    entry.file = existing.file.clone();
                    manifest.insert(entry);
                    progress(index as u64 + 1, total);
                    continue;
                }
            }
        }
        let target_name = display_name(&entry.id, &entry.title, &entry.artist, &entry.suffix);
        entry.file = target_name.clone();
        let target = dst_dir.join(&target_name);
        let existed = crate::folders::exists(&target);
        copy_verify(source, &target)?;
        if !existed {
            created.push(target);
        }
        if let Some(existing) = &existing {
            if existing.file != target_name && safe_file_name(&existing.file) {
                old_to_remove.push(dst_dir.join(&existing.file));
            }
        }
        manifest.insert(entry);
        progress(index as u64 + 1, total);
    }
    manifest
        .save(dst_dir)
        .map_err(|error| format!("The keep manifest could not be written — {error}"))?;
    Ok((manifest, old_to_remove))
}

/// A migration whose destination copies have verified and whose destination manifest is
/// written, but whose originals are still untouched. The caller commits its own state (the
/// bookmark record and active storage) and only then calls `finish_*`; `rollback` removes the
/// copies this migration created, restores the destination manifest and leaves old storage
/// whole.
struct StagedMigration {
    manifest: FolderManifest,
    items: Vec<SourceItem>,
    dst_dir: PathBuf,
    created: Vec<PathBuf>,
    old_to_remove: Vec<PathBuf>,
    snapshot: ManifestSnapshot,
    old_manifest: Option<FolderManifest>,
}

impl StagedMigration {
    fn rollback(&self) {
        for path in &self.created {
            let _ = crate::folders::remove_file(path);
        }
        restore_manifest(&self.dst_dir, &self.snapshot);
    }

    fn finish_app(self, app_dir: &Path) -> Result<FolderManifest, String> {
        let manifest = self.manifest;
        let ids: Vec<String> = self.items.iter().map(|item| item.entry.id.clone()).collect();
        for item in &self.items {
            let _ = crate::folders::remove_file(&item.source);
        }
        let mut index = Index::load(app_dir);
        index.entries.retain(|row| !ids.iter().any(|id| id == &row.id));
        index
            .save(app_dir)
            .map_err(|error| format!("The keep index could not be written — {error}"))?;
        for path in &self.old_to_remove {
            let _ = crate::folders::remove_file(path);
        }
        Ok(manifest)
    }

    fn finish_folder(self, old_dir: &Path) -> Result<FolderManifest, String> {
        let manifest = self.manifest;
        let ids: Vec<String> = self.items.iter().map(|item| item.entry.id.clone()).collect();
        for item in &self.items {
            let _ = crate::folders::remove_file(&item.source);
        }
        let mut old = self.old_manifest.unwrap_or_default();
        old.entries.retain(|entry| !ids.iter().any(|id| id == &entry.id));
        old.save(old_dir)
            .map_err(|error| format!("The keep manifest could not be written — {error}"))?;
        for path in &self.old_to_remove {
            let _ = crate::folders::remove_file(path);
        }
        Ok(manifest)
    }
}

fn stage_app_to_folder(
    app_dir: &Path,
    folder_dir: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<StagedMigration, String> {
    let index = Index::load(app_dir);
    let items: Vec<SourceItem> = index
        .entries
        .iter()
        .filter(|row| safe_id(&row.id))
        .map(|row| {
            let source = app_dir.join(file_name(&row.id, &row.suffix));
            let entry = Entry::from_kept(row.clone(), file_name(&row.id, &row.suffix));
            SourceItem { entry, source }
        })
        .filter(|item| crate::folders::materialize_file(&item.source))
        .collect();
    let outcome = migrate_items(&items, folder_dir, progress)?;
    Ok(StagedMigration {
        manifest: outcome.manifest,
        items,
        dst_dir: folder_dir.to_path_buf(),
        created: outcome.created,
        old_to_remove: outcome.old_to_remove,
        snapshot: outcome.snapshot,
        old_manifest: None,
    })
}

fn stage_folder_to_folder(
    old_dir: &Path,
    new_dir: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<StagedMigration, String> {
    let old = sync_folder(old_dir)?;
    let old_manifest = old.clone();
    let items: Vec<SourceItem> = old
        .entries
        .into_iter()
        .filter(|entry| safe_id(&entry.id) && safe_file_name(&entry.file))
        .map(|entry| {
            let source = old_dir.join(&entry.file);
            SourceItem { entry, source }
        })
        .filter(|item| crate::folders::materialize_file(&item.source))
        .collect();
    let outcome = migrate_items(&items, new_dir, progress)?;
    Ok(StagedMigration {
        manifest: outcome.manifest,
        items,
        dst_dir: new_dir.to_path_buf(),
        created: outcome.created,
        old_to_remove: outcome.old_to_remove,
        snapshot: outcome.snapshot,
        old_manifest: Some(old_manifest),
    })
}

/// Move the app's inside-storage songs into a chosen folder. Originals (and the app index) are
/// removed only after every copy has verified and the folder manifest is written; on any
/// failure the app keeps its copies and still holds the collection.
pub fn migrate_to_folder(app_dir: &Path, folder_dir: &Path) -> Result<FolderManifest, String> {
    let mut progress = |_done: u64, _total: u64| {};
    let staged = stage_app_to_folder(app_dir, folder_dir, &mut progress)?;
    staged.finish_app(app_dir)
}

/// Move kept songs from one chosen folder to another. Only manifest-listed files are removed
/// from the old folder; unrelated files stay.
pub fn migrate_folder_to_folder(old_dir: &Path, new_dir: &Path) -> Result<FolderManifest, String> {
    let mut progress = |_done: u64, _total: u64| {};
    let staged = stage_folder_to_folder(old_dir, new_dir, &mut progress)?;
    staged.finish_folder(old_dir)
}

/// Which storage kind a kept-song folder is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StorageMode {
    App,
    Folder,
}

/// The active storage for kept songs.
#[derive(Clone, Debug, PartialEq)]
pub enum ActiveStorage {
    App {
        dir: PathBuf,
    },
    Folder {
        dir: Option<PathBuf>,
        label: String,
        bookmark: Option<Vec<u8>>,
        connected: bool,
        reason: String,
    },
}

impl ActiveStorage {
    pub fn folder(dir: PathBuf, label: &str, bookmark: Option<Vec<u8>>) -> ActiveStorage {
        ActiveStorage::Folder {
            dir: Some(dir),
            label: label.to_string(),
            bookmark,
            connected: true,
            reason: String::new(),
        }
    }

    pub fn folder_disconnected(label: &str, reason: &str) -> ActiveStorage {
        ActiveStorage::Folder {
            dir: None,
            label: label.to_string(),
            bookmark: None,
            connected: false,
            reason: reason.to_string(),
        }
    }

    pub fn mode(&self) -> StorageMode {
        match self {
            ActiveStorage::App { .. } => StorageMode::App,
            ActiveStorage::Folder { .. } => StorageMode::Folder,
        }
    }

    fn connected_dir(&self) -> Option<&Path> {
        match self {
            ActiveStorage::App { dir } => Some(dir),
            ActiveStorage::Folder {
                dir: Some(dir),
                connected: true,
                ..
            } => Some(dir),
            _ => None,
        }
    }
}

/// What the page is told about kept storage. No path is ever part of it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StorageDescriptor {
    pub mode: StorageMode,
    pub label: String,
    pub connected: bool,
    pub can_choose: bool,
    pub reason: String,
}

struct StorageInner {
    state: Mutex<ActiveStorage>,
    data_dir: PathBuf,
    app_dir: PathBuf,
    can_choose: bool,
    bookmarks: crate::folders::BookmarkStore,
}

impl Drop for StorageInner {
    fn drop(&mut self) {
        self.bookmarks.release_platform();
    }
}

/// The active storage, shared between the commands and the loopback listener. Cloning is cheap:
/// every clone looks at the same mutex, so the listener resolves storage per request.
#[derive(Clone)]
pub struct SharedStorage {
    inner: Arc<StorageInner>,
}

impl SharedStorage {
    /// Start from the platform's data folder and a bookmark restored at launch, if any.
    pub fn open(data: Option<PathBuf>, restored: Option<crate::folders::RestoredFolder>) -> SharedStorage {
        let data_dir = data.unwrap_or_else(|| {
            std::env::temp_dir().join(format!("hardlylistening-player-{}", std::process::id()))
        });
        let app_dir = keep_dir(&data_dir);
        let bookmarks = crate::folders::BookmarkStore::new(&data_dir);
        let active = match restored {
            Some(restored) => {
                let connected = restored.connected && restored.dir.is_some();
                ActiveStorage::Folder {
                    dir: restored.dir,
                    label: restored.label,
                    bookmark: restored.bookmark,
                    connected,
                    reason: if connected {
                        String::new()
                    } else {
                        restored.reason
                    },
                }
            }
            None => ActiveStorage::App { dir: app_dir.clone() },
        };
        if let ActiveStorage::Folder {
            dir: Some(dir),
            connected: true,
            ..
        } = &active
        {
            // `restore_folder` already opened the security scope on the platform side; the
            // store starts holding that same directory so it can stop it exactly once later.
            bookmarks.seed_held(dir.clone());
        }
        Self::with(data_dir, app_dir, active, crate::folders::can_choose(), bookmarks)
    }

    /// A storage whose active folder is a specific directory (tests and simple hosts).
    pub fn at_app_dir(app_dir: PathBuf) -> SharedStorage {
        let data_dir = app_dir
            .parent()
            .map(|parent| parent.to_path_buf())
            .unwrap_or_else(|| app_dir.clone());
        let bookmarks = crate::folders::BookmarkStore::new(&data_dir);
        Self::with(
            data_dir,
            app_dir.clone(),
            ActiveStorage::App { dir: app_dir },
            false,
            bookmarks,
        )
    }

    fn with(
        data_dir: PathBuf,
        app_dir: PathBuf,
        active: ActiveStorage,
        can_choose: bool,
        bookmarks: crate::folders::BookmarkStore,
    ) -> SharedStorage {
        SharedStorage {
            inner: Arc::new(StorageInner {
                state: Mutex::new(active),
                data_dir,
                app_dir,
                can_choose,
                bookmarks,
            }),
        }
    }

    pub fn active(&self) -> ActiveStorage {
        self.inner
            .state
            .lock()
            .map(|state| state.clone())
            .unwrap_or_else(|_| ActiveStorage::App {
                dir: self.inner.app_dir.clone(),
            })
    }

    pub fn set_active(&self, active: ActiveStorage) {
        if let Ok(mut state) = self.inner.state.lock() {
            *state = active;
        }
    }

    pub fn descriptor(&self) -> StorageDescriptor {
        let active = self.active();
        let (label, connected, reason) = match &active {
            ActiveStorage::App { .. } => ("Inside the app".to_string(), true, String::new()),
            ActiveStorage::Folder {
                label,
                connected,
                reason,
                ..
            } => (
                label.clone(),
                *connected,
                if *connected { String::new() } else { reason.clone() },
            ),
        };
        StorageDescriptor {
            mode: active.mode(),
            label,
            connected,
            can_choose: self.inner.can_choose,
            reason,
        }
    }

    pub fn can_choose(&self) -> bool {
        self.inner.can_choose
    }

    pub fn data_dir(&self) -> &Path {
        &self.inner.data_dir
    }

    pub fn app_dir(&self) -> PathBuf {
        self.inner.app_dir.clone()
    }
}

/// The active folder for a command that needs one, or a sentence when it is disconnected.
fn active_dir(storage: &SharedStorage) -> Result<(StorageMode, PathBuf), Failure> {
    let active = storage.active();
    if let Some(dir) = active.connected_dir() {
        return Ok((active.mode(), dir.to_path_buf()));
    }
    let reason = match &active {
        ActiveStorage::Folder { reason, .. } if !reason.is_empty() => reason.clone(),
        _ => "Choose the folder again to reconnect.".to_string(),
    };
    Err(Failure::config(reason))
}

/// Whether an id can become a file name. Digits, letters, `-` and `_` only — the same shapes
/// Subsonic ids take — and nothing that could climb out of the folder.
pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The extension to store a stream under, as a plain safe extension with no dot.
fn extension_of(suffix: &str) -> String {
    let extension = suffix.trim_start_matches('.').to_ascii_lowercase();
    let extension: String = extension
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    if extension.is_empty() {
        "bin".to_string()
    } else {
        extension
    }
}

/// The file a kept song lives in, inside the app's own folder.
pub fn file_name(id: &str, suffix: &str) -> String {
    format!("{id}.{}", extension_of(suffix))
}

/// Whether a file name is one plain basename that cannot step out of its folder.
pub fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.chars().any(|c| c.is_control() || c == '\0')
}

/// A label safe for a file name: control characters and path separators become spaces,
/// repeated dots and spaces collapse, and an empty label uses its fallback.
fn clean_label(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut prev_space = false;
    let mut prev_dot = false;
    for ch in raw.chars() {
        if ch.is_control() || ch == '\0' || matches!(ch, '/' | '\\' | ':') {
            if !out.is_empty() && !prev_space {
                out.push(' ');
                prev_space = true;
            }
            prev_dot = false;
            continue;
        }
        if ch.is_whitespace() {
            if !out.is_empty() && !prev_space {
                out.push(' ');
                prev_space = true;
            }
            prev_dot = false;
            continue;
        }
        if ch == '.' {
            if prev_dot {
                continue;
            }
            out.push('.');
            prev_dot = true;
            prev_space = false;
            continue;
        }
        out.push(ch);
        prev_dot = false;
        prev_space = false;
    }
    let trimmed = out.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn truncate_bytes(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// The readable file name a chosen folder holds a song under:
/// `Artist - Title [song-id].ext`. The bracketed id keeps names unique even when metadata is
/// missing, cleaned, or later edited in Files.
pub fn display_name(id: &str, title: &str, artist: &str, suffix: &str) -> String {
    let artist = clean_label(artist, FALLBACK_ARTIST);
    let title = clean_label(title, FALLBACK_TITLE);
    let extension = extension_of(suffix);
    let tail = format!(" [{id}].{extension}");
    let budget = MAX_NAME_BYTES.saturating_sub(tail.len()).max(1);
    let mut head = format!("{artist} - {title}");
    let capped = truncate_bytes(&head, budget).trim().trim_matches('.').trim().to_string();
    head = if capped.is_empty() { "Song".to_string() } else { capped };
    format!("{head}{tail}")
}

/// The hidden temporary file a write for `file_name` goes through before it is renamed into
/// place. Its shape is what makes cleanup safe: only files named like one of ours are removed.
pub fn part_name(file_name: &str) -> String {
    format!(".{file_name}.part")
}

// Folder scans can run during a transfer, including just before its final rename.
// Register before creating the file and release on success, error or cancellation.
static ACTIVE_PARTS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

struct DownloadPart(PathBuf);

impl DownloadPart {
    fn register(path: PathBuf) -> Self {
        ACTIVE_PARTS.lock().unwrap_or_else(|e| e.into_inner()).push(path.clone());
        Self(path)
    }
}

impl Drop for DownloadPart {
    fn drop(&mut self) {
        let mut active = ACTIVE_PARTS.lock().unwrap_or_else(|e| e.into_inner());
        active.retain(|path| path != &self.0);
    }
}

/// The extension to store a stream under, from what the server said it is.
pub fn suffix_from(content_type: &str, fallback: &str) -> String {
    let kind = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let picked = match kind.as_str() {
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/mp4" | "audio/aac" | "audio/x-m4a" | "audio/m4a" => "m4a",
        "audio/flac" | "audio/x-flac" => "flac",
        "audio/ogg" | "audio/vorbis" => "ogg",
        "audio/opus" => "opus",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/webm" => "webm",
        _ => "",
    };
    if picked.is_empty() {
        let cleaned: String = fallback
            .trim()
            .trim_start_matches('.')
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(8)
            .collect();
        if cleaned.is_empty() {
            "bin".to_string()
        } else {
            cleaned.to_ascii_lowercase()
        }
    } else {
        picked.to_string()
    }
}

/// What one request asks for.
#[derive(Debug, PartialEq)]
pub enum Wanted {
    /// No `Range`: the whole file, 200.
    Whole,
    /// `Range: bytes=…`: these inclusive byte positions, 206.
    Part { start: u64, end: u64 },
    /// A range this file cannot answer, 416.
    Impossible,
}

/// `Range` arithmetic. Only the single-range form is answered, which is what a media element
/// sends; anything else falls back to the whole file rather than guessing.
pub fn parse_range(header: Option<&str>, size: u64) -> Wanted {
    let Some(raw) = header else { return Wanted::Whole };
    let Some(rest) = raw.trim().strip_prefix("bytes=") else {
        return Wanted::Whole;
    };
    if rest.contains(',') {
        return Wanted::Whole;
    }
    let Some((from, to)) = rest.split_once('-') else {
        return Wanted::Whole;
    };
    let (from, to) = (from.trim(), to.trim());
    if size == 0 {
        return Wanted::Impossible;
    }
    if from.is_empty() {
        // `bytes=-500`: the last 500 bytes.
        let Ok(tail) = to.parse::<u64>() else { return Wanted::Whole };
        if tail == 0 {
            return Wanted::Impossible;
        }
        let start = size.saturating_sub(tail);
        return Wanted::Part { start, end: size - 1 };
    }
    let Ok(start) = from.parse::<u64>() else { return Wanted::Whole };
    if start >= size {
        return Wanted::Impossible;
    }
    let end = if to.is_empty() {
        size - 1
    } else {
        match to.parse::<u64>() {
            Ok(value) => value.min(size - 1),
            Err(_) => return Wanted::Whole,
        }
    };
    if end < start {
        return Wanted::Impossible;
    }
    Wanted::Part { start, end }
}

/// Seconds since the epoch, for a kept-at stamp.
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

/// The folder kept songs live in, under whatever data directory the platform gave us.
pub fn keep_dir(data: &Path) -> PathBuf {
    data.join("kept")
}

/* ---- the loopback server --------------------------------------------------------- */

/// A request line and headers, read as plain text. Media elements speak HTTP/1.1 and ask for
/// one thing; a request this small does not need a parser crate.
pub fn read_request(stream: &mut TcpStream) -> Option<(String, Vec<(String, String)>)> {
    let mut raw = Vec::new();
    let mut buf = [0u8; 1024];
    loop {
        let read = stream.read(&mut buf).ok()?;
        if read == 0 {
            break;
        }
        raw.extend_from_slice(&buf[..read]);
        if raw.windows(4).any(|w| w == b"\r\n\r\n") || raw.len() > 16384 {
            break;
        }
    }
    let text = String::from_utf8(raw).ok()?;
    let mut lines = text.split("\r\n");
    let request = lines.next()?.to_string();
    let headers = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| {
            let (name, value) = line.split_once(':')?;
            Some((name.trim().to_ascii_lowercase(), value.trim().to_string()))
        })
        .collect();
    Some((request, headers))
}

/// Answer one request from one connection, then close it. The page's `<audio>` sends a `GET`
/// with an optional `Range`; an `<img>` asks for `<capability>/art/<name>`. The active storage
/// is resolved per request, so changing folders changes what the same listener serves without
/// restarting it. Anything else is refused rather than guessed.
pub fn answer(
    stream: &mut TcpStream,
    storage: &SharedStorage,
    art: &Path,
    capability: &str,
) -> std::io::Result<()> {
    answer_with(stream, storage, art, capability, None)
}

fn answer_with(
    stream: &mut TcpStream,
    storage: &SharedStorage,
    art: &Path,
    capability: &str,
    app: Option<&AppHandle>,
) -> std::io::Result<()> {
    let Some((request, headers)) = read_request(stream) else {
        return reply(stream, 400, "Bad Request", &[], b"", None);
    };
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    if method != "GET" && method != "HEAD" {
        return reply(stream, 405, "Method Not Allowed", &[], b"", None);
    }
    // The capability is a random per-process path segment. The wildcard CORS header below is
    // safe only after the caller has presented it; song ids and artwork names alone are public.
    let route = target.split(['?', '#']).next().unwrap_or("");
    let Some(path) = route.strip_prefix('/') else {
        return reply(stream, 403, "Forbidden", &[], b"", None);
    };
    let Some((presented, id)) = path.split_once('/') else {
        return reply(stream, 403, "Forbidden", &[], b"", None);
    };
    if !constant_time_eq(presented.as_bytes(), capability.as_bytes()) {
        return reply(stream, 403, "Forbidden", &[], b"", None);
    }

    if let Some(track_id) = id.strip_prefix("local/") {
        let Some(app) = app else {
            return reply(stream, 404, "Not Found", &[], b"", None);
        };
        let range = headers
            .iter()
            .find(|(name, _)| name == "range")
            .map(|(_, value)| value.as_str());
        let answer = crate::local_library::serve_local_request(app, track_id, method, range);
        let describe = answer
            .describe
            .as_ref()
            .map(|(kind, length)| (kind.as_str(), *length));
        return reply(
            stream,
            answer.status,
            answer.reason,
            &answer.headers,
            &answer.body,
            describe,
        );
    }

    if let Some(name) = id.strip_prefix("art/") {
        // A name is one file this process wrote, never a path from the page.
        if name.is_empty() || name.contains('/') || name.contains("..") {
            return reply(stream, 400, "Bad Request", &[], b"", None);
        }
        let mut stored = name.to_string();
        if !art.join(&stored).exists() {
            // Newer URLs spell out the image type the bytes are; the file on disk stays `.img`.
            if let Some((stem, suffix)) = name.rsplit_once('.') {
                if !stem.is_empty()
                    && matches!(
                        suffix.to_ascii_lowercase().as_str(),
                        "png" | "jpg" | "jpeg" | "webp" | "gif"
                    )
                {
                    stored = format!("{stem}.img");
                }
            }
        }
        let Ok(bytes) = std::fs::read(art.join(&stored)) else {
            return reply(stream, 404, "Not Found", &[], b"", None);
        };
        let Some(kind) = image_content_type(&bytes) else {
            return reply(stream, 404, "Not Found", &[], b"", None);
        };
        let headers = vec![(
            "Cache-Control".to_string(),
            "max-age=31536000, immutable".to_string(),
        )];
        let body: &[u8] = if method == "HEAD" { b"" } else { &bytes };
        return reply(stream, 200, "OK", &headers, body, Some((kind, bytes.len() as u64)));
    }

    let active = storage.active();
    let located: Option<(PathBuf, String)> = match &active {
        ActiveStorage::App { dir } => {
            let index = Index::load(dir);
            index
                .get(id)
                .filter(|row| safe_id(&row.id))
                .map(|row| (dir.join(file_name(&row.id, &row.suffix)), row.suffix.clone()))
        }
        ActiveStorage::Folder {
            dir: Some(dir),
            connected: true,
            ..
        } => {
            let manifest = read_folder(dir);
            manifest
                .get(id)
                .filter(|row| safe_id(&row.id) && safe_file_name(&row.file))
                .map(|row| (dir.join(&row.file), row.suffix.clone()))
        }
        _ => None,
    };
    let Some((file, suffix)) = located else {
        return reply(stream, 404, "Not Found", &[], b"", None);
    };
    // On iOS a chosen folder may hold an iCloud placeholder: ask for its download and only
    // serve it once its bytes are readable here.
    if !crate::folders::materialize_file(&file) {
        return reply(stream, 404, "Not Found", &[], b"", None);
    }
    let Ok(meta) = std::fs::metadata(&file) else {
        return reply(stream, 404, "Not Found", &[], b"", None);
    };
    if !meta.is_file() {
        return reply(stream, 404, "Not Found", &[], b"", None);
    }
    let size = meta.len();
    let range = headers
        .iter()
        .find(|(name, _)| name == "range")
        .map(|(_, value)| value.as_str());
    // Use registered media types here. `audio/mp3` and `audio/m4a` are common-looking
    // aliases, but WebKit on iOS rejects them for local playback; MP3 is audio/mpeg and
    // M4A/AAC-in-MP4 is audio/mp4.
    let content_type = audio_content_type(&suffix);
    let mut file = std::fs::File::open(&file)?;
    match parse_range(range, size) {
        Wanted::Impossible => reply(
            stream,
            416,
            "Range Not Satisfiable",
            &[("Content-Range".into(), format!("bytes */{size}"))],
            b"",
            None,
        ),
        Wanted::Whole => {
            if method == "HEAD" {
                return reply(stream, 200, "OK", &[], b"", Some((&content_type, size)));
            }
            let mut body = Vec::with_capacity(size as usize);
            file.read_to_end(&mut body)?;
            reply(
                stream,
                200,
                "OK",
                &[
                    ("Content-Type".into(), content_type),
                    ("Content-Length".into(), size.to_string()),
                    ("Accept-Ranges".into(), "bytes".into()),
                ],
                &body,
                None,
            )
        }
        Wanted::Part { start, end } => {
            let length = end - start + 1;
            if method == "HEAD" {
                return reply(
                    stream,
                    206,
                    "Partial Content",
                    &[("Content-Range".into(), format!("bytes {start}-{end}/{size}"))],
                    b"",
                    Some((&content_type, length)),
                );
            }
            file.seek(SeekFrom::Start(start))?;
            let mut body = vec![0u8; length as usize];
            file.read_exact(&mut body)?;
            reply(
                stream,
                206,
                "Partial Content",
                &[
                    ("Content-Type".into(), content_type),
                    ("Content-Range".into(), format!("bytes {start}-{end}/{size}")),
                    ("Content-Length".into(), length.to_string()),
                    ("Accept-Ranges".into(), "bytes".into()),
                ],
                &body,
                None,
            )
        }
    }
}

/// Registered media type for a kept file. Keep `suffix_from` focused on filenames: a filename
/// extension and an HTTP media type are related, but they are not interchangeable strings.
pub(crate) fn audio_content_type(suffix: &str) -> String {
    match suffix.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "mp3" => "audio/mpeg".into(),
        "m4a" => "audio/mp4".into(),
        "aac" => "audio/aac".into(),
        "flac" => "audio/flac".into(),
        "ogg" => "audio/ogg".into(),
        "opus" => "audio/opus".into(),
        "wav" => "audio/wav".into(),
        "webm" => "audio/webm".into(),
        _ => "application/octet-stream".into(),
    }
}

/// Compare the fixed-size loopback capability without leaking the first differing byte.
fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter().zip(right).fold(0u8, |diff, (a, b)| diff | (*a ^ *b)) == 0
}

/// What an artwork file is, from its first bytes. The folder stores bytes, not a media type,
/// and guessing from the extension would be guessing about a name this module made up.
pub(crate) fn image_content_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8]) {
        Some("image/jpeg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("image/png")
    } else if bytes.starts_with(b"GIF8") {
        Some("image/gif")
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Write the status line, the headers and the body. `length` overrides `Content-Length` for a
/// `HEAD`, where the answer describes a body it does not send.
fn reply(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    headers: &[(String, String)],
    body: &[u8],
    length: Option<(&str, u64)>,
) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {status} {reason}\r\n");
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    match length {
        Some((kind, value)) => {
            head.push_str(&format!("Content-Type: {kind}\r\n"));
            head.push_str(&format!("Content-Length: {value}\r\n"));
        }
        None => {
            if !headers.iter().any(|(name, _)| name == "Content-Length") {
                head.push_str(&format!("Content-Length: {}\r\n", body.len()));
            }
        }
    }
    head.push_str("Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
    stream.write_all(head.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()?;
    let _ = stream.shutdown(std::net::Shutdown::Write);
    Ok(())
}

/* ---- the commands the page calls -------------------------------------------------- */

use std::collections::HashSet;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::accounts::Vault;
use crate::subsonic::{self, Failure, Registry};

/// The event the page listens on for progress. One name, both sides.
pub const KEEP_EVENT: &str = "hl:keep";

/// The event Rust sends while kept songs move into a newly chosen folder.
pub const KEEP_STORAGE_EVENT: &str = "hl:keep-storage";

/// How often a progress event is worth sending. A chunk is a few kilobytes; one event per
/// chunk would be thousands of messages for one song.
const PROGRESS_STEP: u64 = 128 * 1024;

/// The deadline for one song's fetch. Not the shared client's 30 seconds: that is a JSON call's
/// deadline, and this feature exists for the connection where 30 seconds is not enough.
const KEEP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// Which songs are being fetched right now, so a double tap cannot fetch one twice.
pub struct KeepState(Mutex<HashSet<String>>);

impl KeepState {
    pub fn new() -> KeepState {
        KeepState(Mutex::new(HashSet::new()))
    }
}

/// What the page knows about a song when it asks for it to be kept.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KeepSong {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub cover_art: String,
    #[serde(default)]
    pub suffix: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: String,
    received: u64,
    total: Option<u64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StorageMoveProgress {
    done: u64,
    total: u64,
}

/// Keep one song. The address comes from the bound account, never from the page.
#[tauri::command(rename_all = "camelCase")]
pub async fn keep_add(
    app: AppHandle,
    registry: State<'_, Registry>,
    vault: State<'_, Vault>,
    busy: State<'_, KeepState>,
    storage: State<'_, SharedStorage>,
    account_id: String,
    song: KeepSong,
) -> Result<Kept, Failure> {
    if !safe_id(&song.id) {
        return Err(Failure::config("That song id cannot be kept"));
    }
    {
        let mut running = busy
            .0
            .lock()
            .map_err(|_| Failure::config("The keep queue is unusable"))?;
        if !running.insert(song.id.clone()) {
            return Err(Failure::config("That song is already being kept"));
        }
    }
    let outcome = fetch_into(&app, &registry, &vault, &storage, &account_id, &song).await;
    if let Ok(mut running) = busy.0.lock() {
        running.remove(&song.id);
    }
    outcome
}

/// The body of `keep_add`, taking the states rather than the command's wrapper.
async fn fetch_into(
    app: &AppHandle,
    registry: &Registry,
    vault: &Vault,
    storage: &SharedStorage,
    account_id: &str,
    song: &KeepSong,
) -> Result<Kept, Failure> {
    let (mode, dir) = active_dir(storage)?;
    std::fs::create_dir_all(&dir)
        .map_err(|error| Failure::config(format!("The keep folder could not be made — {error}")))?;
    let url = subsonic::stream_url(registry, vault, account_id, &song.id)?;

    let response = subsonic::client()
        .get(&url)
        // The shared client's 30-second deadline is a JSON call's deadline. A song is megabytes,
        // and the whole point of this feature is a bad connection: a 10 MB track at 100 KB/s
        // would be killed at 30 s and never kept. Fifteen minutes bounds a hung socket without
        // failing a slow one.
        .timeout(KEEP_TIMEOUT)
        .header("Accept", "audio/*")
        .send()
        .await
        .map_err(|error| Failure::transport(format!("The song could not be fetched — {}", subsonic::reason(&error))))?;
    if !response.status().is_success() {
        return Err(Failure::http(
            response.status().as_u16(),
            format!("The server answered {} for that song", response.status().as_u16()),
        ));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let suffix = suffix_from(&content_type, &song.suffix);
    let total = response.content_length();

    let final_name = match mode {
        StorageMode::App => file_name(&song.id, &suffix),
        StorageMode::Folder => display_name(&song.id, &song.title, &song.artist, &suffix),
    };
    let part_name_on_disk = match mode {
        StorageMode::App => file_name(&song.id, "part"),
        StorageMode::Folder => part_name(&final_name),
    };
    let part = dir.join(part_name_on_disk);
    let _guard = (mode == StorageMode::Folder).then(|| DownloadPart::register(part.clone()));
    let mut body = response;
    let mut written = 0u64;
    let mut announced = 0u64;
    {
        let mut file = std::fs::File::create(&part)
            .map_err(|error| Failure::config(format!("The song could not be written — {error}")))?;
        loop {
            let chunk = body
                .chunk()
                .await
                .map_err(|error| Failure::transport(format!("The song stopped early — {}", subsonic::reason(&error))))?;
            let Some(chunk) = chunk else { break };
            file.write_all(&chunk)
                .map_err(|error| Failure::config(format!("The song could not be written — {error}")))?;
            written += chunk.len() as u64;
            if written - announced >= PROGRESS_STEP {
                announced = written;
                let _ = app.emit(
                    KEEP_EVENT,
                    Progress { id: song.id.clone(), received: written, total },
                );
            }
        }
        file.sync_all()
            .map_err(|error| Failure::config(format!("The song could not be saved — {error}")))?;
    }
    if written == 0 {
        let _ = crate::folders::remove_file(&part);
        return Err(Failure::transport("The server sent no audio for that song"));
    }

    let row = Kept {
        id: song.id.clone(),
        title: song.title.clone(),
        artist: song.artist.clone(),
        album: song.album.clone(),
        cover_art: song.cover_art.clone(),
        suffix,
        bytes: written,
        kept_at: now(),
    };
    match mode {
        StorageMode::App => {
            let fin = dir.join(&final_name);
            crate::folders::rename_file(&part, &fin)
                .map_err(|error| Failure::config(format!("The song could not be finished — {error}")))?;
            let mut index = Index::load(&dir);
            // A re-keep can change the extension (a server that now serves flac), and the old
            // file would then be an orphan beside the new one.
            if let Some(old) = index.get(&row.id).cloned() {
                if old.suffix != row.suffix {
                    let _ = crate::folders::remove_file(&dir.join(file_name(&old.id, &old.suffix)));
                }
            }
            index.insert(row.clone());
            index
                .save(&dir)
                .map_err(|error| Failure::config(format!("The keep index could not be written — {error}")))?;
        }
        StorageMode::Folder => {
            let mut manifest = sync_folder(&dir).map_err(Failure::config)?;
            let entry = Entry::from_kept(row.clone(), final_name);
            commit_folder_song(&dir, &mut manifest, &part, entry).map_err(Failure::config)?;
        }
    }
    let _ = app.emit(
        KEEP_EVENT,
        Progress { id: song.id.clone(), received: written, total: Some(written) },
    );
    Ok(row)
}

/// What this device holds.
#[tauri::command]
pub fn keep_list(_app: AppHandle, storage: State<'_, SharedStorage>) -> Vec<Kept> {
    match storage.active() {
        ActiveStorage::App { dir } => Index::load(&dir).entries,
        ActiveStorage::Folder {
            dir: Some(dir),
            connected: true,
            ..
        } => sync_folder(&dir)
            .map(|manifest| manifest.entries.iter().map(Entry::kept).collect())
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// Delete one file this app holds, tolerating one that is already gone. A refusal is reported
/// rather than hidden so the list is never silently cleared around a file still on disk.
fn remove_kept_file(path: &Path) -> std::io::Result<()> {
    // A plain existence check does not ask iCloud to download a placeholder just to delete it.
    if !path.exists() {
        return Ok(());
    }
    match crate::folders::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

/// Forget a song and free its bytes.
#[tauri::command(rename_all = "camelCase")]
pub fn keep_remove(
    _app: AppHandle,
    storage: State<'_, SharedStorage>,
    song_id: String,
) -> Result<(), Failure> {
    let (mode, dir) = active_dir(&storage)?;
    match mode {
        StorageMode::App => {
            let mut index = Index::load(&dir);
            let Some(row) = index.get(&song_id).cloned() else {
                return Ok(());
            };
            if safe_id(&row.id) {
                remove_kept_file(&dir.join(file_name(&row.id, &row.suffix))).map_err(|error| {
                    Failure::config(format!("The kept song could not be deleted — {error}"))
                })?;
            }
            index.remove(&song_id);
            index
                .save(&dir)
                .map_err(|error| Failure::config(format!("The keep index could not be written — {error}")))?;
        }
        StorageMode::Folder => {
            let mut manifest = sync_folder(&dir).map_err(Failure::config)?;
            let Some(row) = manifest.get(&song_id).cloned() else {
                return Ok(());
            };
            if safe_file_name(&row.file) {
                remove_kept_file(&dir.join(&row.file)).map_err(|error| {
                    Failure::config(format!("The kept song could not be deleted — {error}"))
                })?;
            }
            manifest.remove(&song_id);
            manifest.save(&dir).map_err(|error| {
                Failure::config(format!("The keep manifest could not be written — {error}"))
            })?;
        }
    }
    Ok(())
}

/// Forget everything.
#[tauri::command]
pub fn keep_clear(
    _app: AppHandle,
    storage: State<'_, SharedStorage>,
) -> Result<(), Failure> {
    let (mode, dir) = active_dir(&storage)?;
    match mode {
        StorageMode::App => {
            let index = Index::load(&dir);
            for row in &index.entries {
                if safe_id(&row.id) {
                    remove_kept_file(&dir.join(file_name(&row.id, &row.suffix))).map_err(|error| {
                        Failure::config(format!("The kept song could not be deleted — {error}"))
                    })?;
                }
            }
            Index::default()
                .save(&dir)
                .map_err(|error| Failure::config(format!("The keep index could not be written — {error}")))?;
        }
        StorageMode::Folder => {
            let manifest = sync_folder(&dir).map_err(Failure::config)?;
            for row in &manifest.entries {
                if safe_file_name(&row.file) {
                    remove_kept_file(&dir.join(&row.file)).map_err(|error| {
                        Failure::config(format!("The kept song could not be deleted — {error}"))
                    })?;
                }
            }
            FolderManifest::default().save(&dir).map_err(|error| {
                Failure::config(format!("The keep manifest could not be written — {error}"))
            })?;
        }
    }
    Ok(())
}

/// Where the page can play a kept song from, or `None` when it is not held here.
///
/// The address is this process's own loopback listener, so the page never learns a file path
/// and the platform's `media-src` rule needs nothing new.
#[tauri::command(rename_all = "camelCase")]
pub fn keep_source(
    app: AppHandle,
    storage: State<'_, SharedStorage>,
    song_id: String,
) -> Option<String> {
    kept_source_url(&app, &storage, &song_id)
}

/// The loopback address of a kept song, or `None` when it is not held (missing file, not kept).
/// Shared by the page's `keep_source` and native playback so both use the same kept-copy index
/// and materialisation rules.
pub fn kept_source_url(
    app: &AppHandle,
    storage: &SharedStorage,
    song_id: &str,
) -> Option<String> {
    let active = storage.active();
    let held = match &active {
        ActiveStorage::App { dir } => {
            let index = Index::load(dir);
            index
                .get(song_id)
                .filter(|row| safe_id(&row.id))
                .map(|row| {
                    crate::folders::materialize_file(&dir.join(file_name(&row.id, &row.suffix)))
                })
                .unwrap_or(false)
        }
        ActiveStorage::Folder {
            dir: Some(dir),
            connected: true,
            ..
        } => {
            let manifest = read_folder(dir);
            manifest
                .get(song_id)
                .filter(|row| safe_id(&row.id) && safe_file_name(&row.file))
                .map(|row| crate::folders::materialize_file(&dir.join(&row.file)))
                .unwrap_or(false)
        }
        _ => false,
    };
    if !held {
        return None;
    }
    local_url(app, song_id)
}

/// What storage the kept songs are using right now.
#[tauri::command]
pub fn keep_storage_get(storage: State<'_, SharedStorage>) -> StorageDescriptor {
    storage.descriptor()
}

/// Choose a folder through the system picker, migrate the current kept songs into it after
/// verifying every copy, and make it the active storage. Cancellation leaves everything as it
/// was.
#[tauri::command]
pub async fn keep_storage_choose(
    app: AppHandle,
    storage: State<'_, SharedStorage>,
) -> Result<StorageDescriptor, Failure> {
    if !storage.can_choose() {
        return Err(Failure::config(crate::folders::PICKER_UNAVAILABLE));
    }
    let Some(choice) = crate::folders::choose_folder(&app).await? else {
        return Ok(storage.descriptor());
    };
    switch_to_folder(&storage, choice, &app)?;
    Ok(storage.descriptor())
}

fn report_storage_move(app: &AppHandle, done: u64, total: u64) {
    let _ = app.emit(KEEP_STORAGE_EVENT, StorageMoveProgress { done, total });
}

fn same_dir(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    match (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

enum SwitchPlan {
    App(StagedMigration),
    FolderMove { old: PathBuf, staged: StagedMigration },
    Same,
    Fresh,
}

fn switch_to_folder(
    storage: &SharedStorage,
    choice: crate::folders::FolderChoice,
    app: &AppHandle,
) -> Result<(), Failure> {
    let active = storage.active();
    let planned: Result<SwitchPlan, String> = match &active {
        ActiveStorage::App { .. } => {
            let mut progress = |done, total| report_storage_move(app, done, total);
            stage_app_to_folder(&storage.app_dir(), &choice.dir, &mut progress)
                .map(SwitchPlan::App)
        }
        ActiveStorage::Folder {
            connected: true,
            dir: Some(old),
            ..
        } => {
            if same_dir(old, &choice.dir) {
                sync_folder(&choice.dir).map(|_| SwitchPlan::Same)
            } else {
                let mut progress = |done, total| report_storage_move(app, done, total);
                stage_folder_to_folder(old, &choice.dir, &mut progress).map(|staged| {
                    SwitchPlan::FolderMove {
                        old: old.clone(),
                        staged,
                    }
                })
            }
        }
        ActiveStorage::Folder { .. } => {
            // A disconnected folder is not a source; the person re-picked a folder fresh.
            sync_folder(&choice.dir).map(|_| SwitchPlan::Fresh)
        }
    };
    let plan = match planned {
        Ok(plan) => plan,
        Err(error) => {
            crate::folders::stop_scope(&choice.dir);
            return Err(Failure::config(error));
        }
    };
    // The bookmark record is the commit point: only once it is written (and the old scope's
    // directory displaced, not yet stopped) may originals be removed.
    let previous = match storage.inner.bookmarks.save_and_swap_platform(&choice) {
        Ok(previous) => previous,
        Err(error) => {
            match &plan {
                SwitchPlan::App(staged)
                | SwitchPlan::FolderMove { staged, .. } => staged.rollback(),
                SwitchPlan::Same | SwitchPlan::Fresh => {}
            }
            return Err(Failure::config(error));
        }
    };
    storage.set_active(ActiveStorage::Folder {
        dir: Some(choice.dir.clone()),
        label: choice.label.clone(),
        bookmark: choice.bookmark.clone(),
        connected: true,
        reason: String::new(),
    });
    match plan {
        SwitchPlan::App(staged) => {
            let _ = staged.finish_app(&storage.app_dir());
        }
        SwitchPlan::FolderMove { old, staged } => {
            let _ = staged.finish_folder(&old);
        }
        SwitchPlan::Same | SwitchPlan::Fresh => {}
    }
    if let Some(previous) = previous {
        crate::folders::stop_scope(&previous);
    }
    Ok(())
}

/// A loopback resource URL carrying this process's unguessable access capability.
pub fn local_url(app: &AppHandle, resource: &str) -> Option<String> {
    let port = listen(app)?;
    let state = app.try_state::<Listener>()?;
    Some(format!("http://127.0.0.1:{port}/{}/{resource}", state.capability))
}

/// Start the loopback listener once, and remember its port.
///
/// One listener, two folders: kept songs and cached artwork both require the listener's random
/// per-process capability, which is returned only to this app's WebView.
pub fn listen(app: &AppHandle) -> Option<u16> {
    let state = app.try_state::<Listener>()?;
    let mut port = state.port.lock().ok()?;
    if let Some(port) = *port {
        return Some(port);
    }
    let data = app.path().app_data_dir().ok()?;
    let storage = app
        .try_state::<SharedStorage>()
        .map(|state| (*state).clone())?;
    let art = crate::cache::art_dir(&data.join("cache"));
    if let ActiveStorage::App { dir } = storage.active() {
        std::fs::create_dir_all(dir).ok();
    }
    std::fs::create_dir_all(&art).ok();
    let listener = TcpListener::bind("127.0.0.1:0").ok()?;
    let bound = listener.local_addr().ok()?.port();
    let capability = state.capability.clone();
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let storage = storage.clone();
            let art = art.clone();
            let capability = capability.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = answer_with(&mut stream, &storage, &art, &capability, Some(&app));
            });
        }
    });
    *port = Some(bound);
    Some(bound)
}

/// The listener's port, once one exists.
pub struct Listener {
    port: Mutex<Option<u16>>,
    capability: String,
}

impl Listener {
    pub fn new() -> Listener {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes)
            .expect("the OS must provide randomness for the loopback capability");
        let digits = b"0123456789abcdef";
        let mut capability = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            capability.push(digits[(byte >> 4) as usize] as char);
            capability.push(digits[(byte & 0x0f) as usize] as char);
        }
        Listener {
            port: Mutex::new(None),
            capability,
        }
    }
}

/* ---- tests ----------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    const TEST_CAPABILITY: &str = "test-capability";

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hl-keep-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a scratch folder");
        dir
    }

    fn entry(id: &str) -> Kept {
        Kept {
            id: id.to_string(),
            title: "A song".into(),
            artist: "Someone".into(),
            album: "Somewhere".into(),
            cover_art: "cover-42".into(),
            suffix: "mp3".into(),
            bytes: 10,
            kept_at: 7,
        }
    }

    #[test]
    fn an_index_round_trips_through_its_file() {
        let dir = temp_dir("round-trip");
        let mut index = Index::default();
        index.insert(entry("42"));
        index.save(&dir).expect("saved");
        assert_eq!(Index::load(&dir).entries, index.entries);
        assert!(!dir.join(INDEX_FILE.to_string() + ".tmp").exists(), "no temporary file is left behind");
    }

    #[test]
    fn a_missing_or_corrupt_index_is_empty_not_an_error() {
        let dir = temp_dir("corrupt");
        assert_eq!(Index::load(&dir).entries.len(), 0);
        std::fs::write(dir.join(INDEX_FILE), b"{ this is not json").expect("written");
        assert_eq!(Index::load(&dir).entries.len(), 0);
    }

    #[test]
    fn one_row_per_song_and_removal_is_the_row() {
        let mut index = Index::default();
        index.insert(entry("42"));
        let mut again = entry("42");
        again.bytes = 99;
        index.insert(again);
        assert_eq!(index.entries.len(), 1, "keeping a song twice replaces its row");
        assert_eq!(index.get("42").map(|row| row.bytes), Some(99));
        assert_eq!(index.total_bytes(), 99);
        assert!(index.remove("42").is_some());
        assert!(index.get("42").is_none());
        assert!(index.remove("42").is_none());
    }

    #[test]
    fn an_id_that_could_leave_the_folder_is_refused() {
        for good in ["42", "abc-1_2", "0"] {
            assert!(safe_id(good), "{good} is a normal id");
        }
        for bad in ["", "../etc/passwd", "a/b", "a\\b", "a b", "a.b", &"9".repeat(MAX_ID + 1)] {
            assert!(!safe_id(bad), "{bad:?} must be refused");
        }
    }

    #[test]
    fn a_file_name_is_the_id_and_a_plain_extension() {
        assert_eq!(file_name("42", "mp3"), "42.mp3");
        assert_eq!(file_name("42", ".FLAC"), "42.flac");
        assert_eq!(file_name("42", "m4a/.."), "42.m4a");
        assert_eq!(file_name("42", ""), "42.bin");
    }

    #[test]
    fn the_stored_extension_follows_what_the_server_said() {
        assert_eq!(suffix_from("audio/mpeg", "flac"), "mp3");
        assert_eq!(suffix_from("audio/mp4; codecs=mp4a", ""), "m4a");
        assert_eq!(suffix_from("audio/flac", "mp3"), "flac");
        assert_eq!(suffix_from("audio/ogg", ""), "ogg");
        assert_eq!(suffix_from("application/octet-stream", "M4A"), "m4a");
        assert_eq!(suffix_from("application/octet-stream", ""), "bin");
    }

    #[test]
    fn kept_audio_uses_registered_media_types_for_webkit() {
        assert_eq!(audio_content_type("mp3"), "audio/mpeg");
        assert_eq!(audio_content_type("M4A"), "audio/mp4");
        assert_eq!(audio_content_type("aac"), "audio/aac");
        assert_eq!(audio_content_type("flac"), "audio/flac");
        assert_eq!(audio_content_type("opus"), "audio/opus");
        assert_eq!(audio_content_type("bin"), "application/octet-stream");
    }

    #[test]
    fn a_range_is_answered_for_the_part_it_names() {
        assert_eq!(parse_range(None, 1000), Wanted::Whole);
        assert_eq!(parse_range(Some("bytes=0-99"), 1000), Wanted::Part { start: 0, end: 99 });
        assert_eq!(parse_range(Some("bytes=100-"), 1000), Wanted::Part { start: 100, end: 999 });
        assert_eq!(parse_range(Some("bytes=-50"), 1000), Wanted::Part { start: 950, end: 999 });
        assert_eq!(parse_range(Some("bytes=900-5000"), 1000), Wanted::Part { start: 900, end: 999 });
        assert_eq!(parse_range(Some("bytes=0-0"), 10), Wanted::Part { start: 0, end: 0 });
    }

    #[test]
    fn a_range_this_file_cannot_answer_is_impossible() {
        assert_eq!(parse_range(Some("bytes=1000-"), 1000), Wanted::Impossible);
        assert_eq!(parse_range(Some("bytes=-0"), 1000), Wanted::Impossible);
        assert_eq!(parse_range(Some("bytes=5-1"), 1000), Wanted::Impossible);
        assert_eq!(parse_range(Some("bytes=0-"), 0), Wanted::Impossible);
        // Anything unreadable asks for the whole file instead of guessing at a slice.
        assert_eq!(parse_range(Some("items=0-9"), 1000), Wanted::Whole);
        assert_eq!(parse_range(Some("bytes=0-9,20-29"), 1000), Wanted::Whole);
        assert_eq!(parse_range(Some("bytes=abc-def"), 1000), Wanted::Whole);
    }

    #[test]
    fn cached_artwork_is_served_beside_the_kept_songs() {
        // The page's `<img>` asks the same listener the `<audio>` does: `<cap>/art/<name>` is a
        // different folder, not a different server, and it answers with the bytes' own type.
        let dir = temp_dir("art-served");
        let art = dir.join("art");
        std::fs::create_dir_all(&art).expect("the art folder");
        let bytes: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];
        std::fs::write(art.join("al-1-9-300.img"), bytes).expect("written");

        let answer = serve_one(
            dir.clone(),
            "GET /test-capability/art/al-1-9-300.img HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        assert!(answer.starts_with("HTTP/1.1 200 OK"), "got: {answer}");
        assert!(answer.contains("Content-Type: image/png"), "got: {answer}");
        assert!(answer.contains("Access-Control-Allow-Origin: *"), "WebView waveform fetch needs CORS: {answer}");
        assert!(answer.contains(&format!("Content-Length: {}", bytes.len())), "got: {answer}");

        // The page addresses the same file by the extension the bytes actually are.
        let typed = serve_one(
            dir.clone(),
            "GET /test-capability/art/al-1-9-300.png HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        assert!(typed.starts_with("HTTP/1.1 200 OK"), "got: {typed}");
        assert!(typed.contains("Content-Type: image/png"), "got: {typed}");
        assert!(typed.contains(&format!("Content-Length: {}", bytes.len())), "got: {typed}");

        // A name is never a path: a traversal attempt is a bad request, not a file.
        let refused = serve_one(
            dir.clone(),
            "GET /test-capability/art/../index.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        assert!(refused.starts_with("HTTP/1.1 400"), "got: {refused}");
    }

    #[test]
    fn loopback_files_require_the_process_capability() {
        let (dir, _) = kept_file("capability", b"private audio");
        let refused = serve_one(dir, "GET /wrong-capability/42 HTTP/1.1\r\n\r\n");
        assert!(refused.starts_with("HTTP/1.1 403 Forbidden"), "got: {refused}");
        assert!(!refused.ends_with("private audio"), "got: {refused}");
    }

    #[test]
    fn the_keep_folder_sits_under_the_data_directory() {
        assert_eq!(keep_dir(Path::new("/data")), PathBuf::from("/data/kept"));
    }

    /* ---- over a real socket, because that is what the media element talks to ---- */

    fn serve_one(dir: PathBuf, request: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("an address").port();
        let art = dir.join("art");
        let _ = std::fs::create_dir_all(&art);
        let storage = SharedStorage::at_app_dir(dir);
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("a connection");
            let _ = answer(&mut stream, &storage, &art, TEST_CAPABILITY);
        });
        let mut client = TcpStream::connect(("127.0.0.1", port)).expect("connected");
        client.write_all(request.as_bytes()).expect("sent");
        client.flush().expect("flushed");
        let mut answer = Vec::new();
        client.read_to_end(&mut answer).expect("read");
        handle.join().expect("the server thread");
        String::from_utf8_lossy(&answer).to_string()
    }

    fn kept_file(name: &str, bytes: &[u8]) -> (PathBuf, Index) {
        let dir = temp_dir(name);
        std::fs::write(dir.join("42.mp3"), bytes).expect("a file");
        let mut index = Index::default();
        let mut row = entry("42");
        row.bytes = bytes.len() as u64;
        index.insert(row);
        index.save(&dir).expect("saved");
        (dir, index)
    }

    #[test]
    fn a_whole_file_answers_200_with_its_bytes() {
        let (dir, _) = kept_file("whole", b"0123456789");
        let raw = serve_one(dir, "GET /test-capability/42 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        assert!(raw.starts_with("HTTP/1.1 200 OK\r\n"), "{raw}");
        assert!(raw.contains("Accept-Ranges: bytes"), "{raw}");
        assert!(raw.contains("Content-Length: 10"), "{raw}");
        assert!(raw.ends_with("0123456789"), "{raw}");
    }

    #[test]
    fn a_range_answers_206_with_the_part_and_its_total() {
        let (dir, _) = kept_file("part", b"0123456789");
        let raw = serve_one(dir, "GET /test-capability/42 HTTP/1.1\r\nRange: bytes=2-4\r\n\r\n");
        assert!(raw.starts_with("HTTP/1.1 206 Partial Content\r\n"), "{raw}");
        assert!(raw.contains("Content-Range: bytes 2-4/10"), "{raw}");
        assert!(raw.contains("Content-Length: 3"), "{raw}");
        assert!(raw.ends_with("234"), "{raw}");
    }

    #[test]
    fn a_range_past_the_end_answers_416_with_the_real_length() {
        let (dir, _) = kept_file("past", b"0123456789");
        let raw = serve_one(dir, "GET /test-capability/42 HTTP/1.1\r\nRange: bytes=99-\r\n\r\n");
        assert!(raw.starts_with("HTTP/1.1 416 Range Not Satisfiable\r\n"), "{raw}");
        assert!(raw.contains("Content-Range: bytes */10"), "{raw}");
    }

    /* ---- folder-backed kept storage --------------------------------------------------- */

    #[test]
    fn display_names_are_readable_and_always_safe_basenames() {
        assert_eq!(
            display_name("42", "A song", "Someone", "mp3"),
            "Someone - A song [42].mp3"
        );
        assert_eq!(
            display_name("42", "", "", "flac"),
            "Unknown Artist - Untitled [42].flac"
        );
        let hostile = display_name("42", "../etc/pass:wd\n\u{7f}", "A/B\\C", "MP3");
        assert!(safe_file_name(&hostile), "not a safe basename: {hostile:?}");
        assert!(!hostile.contains('/'), "{hostile:?}");
        assert!(!hostile.contains('\\'), "{hostile:?}");
        assert!(!hostile.contains(".."), "{hostile:?}");
        assert!(!hostile.chars().any(char::is_control), "{hostile:?}");
        assert!(hostile.ends_with(" [42].mp3"), "{hostile:?}");

        let long = display_name("42", &"x".repeat(500), &"Artist", "mp3");
        assert!(long.len() <= MAX_NAME_BYTES, "{} bytes", long.len());
        assert!(long.ends_with(" [42].mp3"), "{long:?}");
        let unicode = display_name("42", &"曲".repeat(300), &"歌手", "flac");
        assert!(unicode.len() <= MAX_NAME_BYTES, "{} bytes", unicode.len());
        assert!(unicode.ends_with(" [42].flac"), "{unicode:?}");
        assert!(safe_file_name(&unicode));
    }

    #[test]
    fn a_file_name_validation_rejects_paths_and_traversal() {
        for good in ["Someone - Song [42].mp3", ".hidden.mp3", "x"] {
            assert!(safe_file_name(good), "{good:?} is a plain basename");
        }
        for bad in ["", ".", "..", "a/b.mp3", "a\\b.mp3", "../escape.mp3", "a..b.mp3", "a\0b.mp3"] {
            assert!(!safe_file_name(bad), "{bad:?} must be refused");
        }
    }

    #[test]
    fn a_folder_manifest_round_trips_atomically_and_reports_damage() {
        let dir = temp_dir("manifest-round-trip");
        assert!(matches!(load_manifest(&dir), LoadedManifest::Missing));
        std::fs::write(dir.join(MANIFEST_FILE), b"{ nope").expect("written");
        assert!(matches!(load_manifest(&dir), LoadedManifest::Corrupt));

        let mut manifest = FolderManifest::default();
        manifest.insert(manifest_entry("42", "Someone - A song [42].mp3"));
        manifest.save(&dir).expect("saved");
        assert!(!dir.join(MANIFEST_FILE.to_string() + ".tmp").exists());
        match load_manifest(&dir) {
            LoadedManifest::Ready(loaded) => assert_eq!(loaded, manifest),
            other => panic!("expected ready manifest, got {other:?}"),
        }
    }

    #[test]
    fn reconcile_drops_missing_files_and_never_invents_entries() {
        let mut manifest = FolderManifest::default();
        manifest.insert(manifest_entry("1", "Artist - One [1].mp3"));
        manifest.insert(manifest_entry("2", "Artist - Two [2].mp3"));
        manifest.insert(manifest_entry("bad", "Artist - Bad [bad].mp3"));
        let files = vec!["Artist - One [1].mp3".to_string(), "unrelated notes.txt".to_string()];
        let kept = reconcile(manifest, &files);
        assert_eq!(kept.entries.len(), 1);
        assert_eq!(kept.entries[0].id, "1");
        assert_eq!(kept.entries[0].file, "Artist - One [1].mp3");
    }

    #[test]
    fn a_corrupt_manifest_recovers_wellformed_audio_names_only() {
        let dir = temp_dir("manifest-recover");
        let well = "Someone - A song [abc1].mp3";
        std::fs::write(dir.join(well), b"audio bytes").expect("written");
        std::fs::write(dir.join("not a kept name.mp3"), b"unrelated").expect("written");
        std::fs::write(dir.join("Random [not id!].mp3"), b"unrelated").expect("written");
        std::fs::write(dir.join("Someone - Notes [abc2].txt"), b"unrelated").expect("written");
        std::fs::write(dir.join("notes.part"), b"unrelated").expect("written");
        std::fs::write(dir.join(".Someone - Half [abc3].mp3.part"), b"our leftover").expect("written");
        std::fs::write(dir.join(MANIFEST_FILE), b"{ corrupt").expect("written");

        let synced = sync_folder(&dir).expect("recovered");
        assert_eq!(synced.entries.len(), 1, "{:?}", synced.entries);
        let row = &synced.entries[0];
        assert_eq!(row.id, "abc1");
        assert_eq!(row.file, well);
        assert_eq!(row.artist, "Someone");
        assert_eq!(row.title, "A song");
        assert_eq!(row.suffix, "mp3");
        assert_eq!(row.bytes, 11);
        assert!(dir.join("not a kept name.mp3").exists(), "unrelated files stay");
        assert!(dir.join("notes.part").exists(), "unrelated parts stay");
        assert!(!dir.join(".Someone - Half [abc3].mp3.part").exists(), "our own part is cleaned");
        match load_manifest(&dir) {
            LoadedManifest::Ready(manifest) => assert_eq!(manifest, synced),
            other => panic!("expected replaced manifest, got {other:?}"),
        }
    }

    #[test]
    fn sync_folder_drops_missing_manifest_rows_and_keeps_unrelated_files() {
        let dir = temp_dir("sync-reconcile");
        std::fs::write(dir.join("Artist - One [1].mp3"), b"one").expect("written");
        std::fs::write(dir.join("my own file.mp3"), b"mine").expect("written");
        let mut manifest = FolderManifest::default();
        manifest.insert(manifest_entry("1", "Artist - One [1].mp3"));
        manifest.insert(manifest_entry("2", "Artist - Gone [2].mp3"));
        manifest.save(&dir).expect("saved");

        let synced = sync_folder(&dir).expect("synced");
        assert_eq!(synced.entries.len(), 1);
        assert_eq!(synced.entries[0].id, "1");
        assert!(dir.join("my own file.mp3").exists(), "unrelated files are never deleted");
        match load_manifest(&dir) {
            LoadedManifest::Ready(saved) => assert_eq!(saved.entries.len(), 1),
            other => panic!("expected ready, got {other:?}"),
        }
    }

    #[test]
    fn scan_recover_reads_the_id_from_brackets_and_ignores_other_shapes() {
        let files = vec![
            ("Artist - Title [id42].FLAC".to_string(), 123u64),
            ("Just A Name [id7].mp3".to_string(), 5),
            ("Artist - Title [id42].mp3".to_string(), 9),
            ("notes.txt".to_string(), 1),
        ];
        let recovered = scan_recover(&files);
        assert_eq!(recovered.entries.len(), 1, "{:?}", recovered.entries);
        let row = &recovered.entries[0];
        assert_eq!(row.id, "id42");
        assert_eq!(row.suffix, "flac");
        assert_eq!(row.bytes, 123);
        assert_eq!(row.artist, "Artist");
        assert_eq!(row.title, "Title");
    }

    #[test]
    fn copy_verify_copies_bytes_and_detects_a_bad_copy() {
        let dir = temp_dir("copy-verify");
        let src = dir.join("src.mp3");
        let dst = dir.join("dst.mp3");
        let bytes = b"0123456789 audio bytes";
        std::fs::write(&src, bytes).expect("written");
        let copied = copy_verify(&src, &dst).expect("copied");
        assert_eq!(copied, bytes.len() as u64);
        assert_eq!(std::fs::read(&dst).expect("read"), bytes);
        assert!(files_match(&src, &dst).expect("matched"));
        assert!(!dir.join(".dst.mp3.part").exists());

        let short = dir.join("short.mp3");
        std::fs::write(&short, &bytes[..4]).expect("written");
        assert!(!files_match(&src, &short).expect("compared"), "a truncated copy is not equal");
        let missing_parent = dir.join("absent").join("copy.mp3");
        assert!(copy_verify(&src, &missing_parent).is_err());
        assert_eq!(std::fs::read(&src).expect("read"), bytes, "the original is untouched");
    }

    #[test]
    fn folder_reconciliation_preserves_a_download_until_commit() {
        let dir = temp_dir("reconcile-download");
        let name = "Someone - A song [42].mp3";
        let part = dir.join(part_name(name));
        let _guard = DownloadPart::register(part.clone());
        let stale = dir.join(part_name("Someone - Old song [19].mp3"));
        std::fs::write(&part, b"downloaded bytes").expect("staged download");
        std::fs::write(&stale, b"old bytes").expect("stale part");

        let mut manifest = sync_folder(&dir).expect("reconciled");
        assert!(!stale.exists(), "stale parts still get cleaned up");
        commit_folder_song(&dir, &mut manifest, &part, manifest_entry("42", name))
            .expect("the completed download can still be committed");
        assert_eq!(std::fs::read(dir.join(name)).expect("kept audio"), b"downloaded bytes");
        assert!(sync_folder(&dir).expect("reloaded").get("42").is_some());
    }

    #[test]
    fn committing_a_folder_song_keeps_matching_bytes_and_replaces_different_ones() {
        let dir = temp_dir("commit-folder");
        let mut manifest = FolderManifest::default();
        let name = "Someone - A song [42].mp3";
        let file = dir.join(name);
        std::fs::write(&file, b"old bytes").expect("written");
        manifest.insert(manifest_entry("42", name));
        manifest.save(&dir).expect("saved");
        let inode_before = inode(&file);

        // Same id and same bytes: the part is discarded and the existing file stays in place.
        let same_part = part_name(name);
        let same_path = dir.join(&same_part);
        std::fs::write(&same_path, b"old bytes").expect("written");
        let mut entry = manifest_entry("42", name);
        entry.bytes = 9;
        commit_folder_song(&dir, &mut manifest, &same_path, entry).expect("committed");
        assert!(!same_path.exists(), "the duplicate part is removed");
        assert_eq!(inode(&file), inode_before, "the matching file was not rewritten");

        // Same id, different bytes: the part is renamed over the file.
        let new_part = dir.join(part_name(name));
        std::fs::write(&new_part, b"new bytes here").expect("written");
        let mut next = manifest_entry("42", name);
        next.bytes = 14;
        next.kept_at = 99;
        commit_folder_song(&dir, &mut manifest, &new_part, next).expect("committed");
        assert_eq!(std::fs::read(&file).expect("read"), b"new bytes here");
        assert!(!new_part.exists());
        assert_eq!(manifest.get("42").map(|row| row.kept_at), Some(99));
    }

    #[test]
    fn migrating_readable_names_verifies_then_removes_the_app_originals() {
        let app = temp_dir("migrate-app");
        let folder = temp_dir("migrate-folder");
        std::fs::write(folder.join("my notes.txt"), b"keep me").expect("written");
        write_app_kept(&app, "42", "A song", "Someone", "mp3", b"first song bytes");
        write_app_kept(&app, "43", "", "", "flac", b"second song bytes");

        let manifest = migrate_to_folder(&app, &folder).expect("migrated");
        assert_eq!(manifest.entries.len(), 2);
        let first = manifest.get("42").expect("first entry");
        assert_eq!(first.file, "Someone - A song [42].mp3");
        assert_eq!(std::fs::read(folder.join(&first.file)).expect("read"), b"first song bytes");
        let second = manifest.get("43").expect("second entry");
        assert_eq!(second.file, "Unknown Artist - Untitled [43].flac");
        assert_eq!(std::fs::read(folder.join(&second.file)).expect("read"), b"second song bytes");
        assert!(!app.join("42.mp3").exists(), "originals are removed after verification");
        assert!(Index::load(&app).entries.is_empty());
        assert!(folder.join("my notes.txt").exists(), "unrelated files stay");
        match load_manifest(&folder) {
            LoadedManifest::Ready(saved) => assert_eq!(saved, manifest),
            other => panic!("expected folder manifest, got {other:?}"),
        }
    }

    #[test]
    fn migrating_reports_progress_for_each_copied_song() {
        let app = temp_dir("migrate-progress-app");
        let folder = temp_dir("migrate-progress-folder");
        write_app_kept(&app, "42", "A song", "Someone", "mp3", b"first song bytes");
        write_app_kept(&app, "43", "B song", "Someone", "mp3", b"second song bytes");

        let mut events: Vec<(u64, u64)> = Vec::new();
        let mut progress = |done: u64, total: u64| events.push((done, total));
        let staged = stage_app_to_folder(&app, &folder, &mut progress).expect("staged");
        drop(progress);
        assert_eq!(events, vec![(0, 2), (1, 2), (2, 2)]);
        staged.finish_app(&app).expect("finished");
    }

    #[test]
    fn migrating_does_not_copy_a_matching_song_twice_and_replaces_a_different_one() {
        let app = temp_dir("migrate-dedupe-app");
        let folder = temp_dir("migrate-dedupe-folder");
        write_app_kept(&app, "42", "A song", "Someone", "mp3", b"same bytes");
        write_app_kept(&app, "43", "B song", "Someone", "mp3", b"new bytes!!");

        let mut manifest = FolderManifest::default();
        let name42 = "Someone - A song [42].mp3";
        let name43 = "Someone - B song [43].mp3";
        std::fs::write(folder.join(name42), b"same bytes").expect("written");
        std::fs::write(folder.join(name43), b"old bytes!!").expect("written");
        manifest.insert(manifest_entry("42", name42));
        manifest.insert(manifest_entry("43", name43));
        manifest.save(&folder).expect("saved");
        let inode_before = inode(&folder.join(name42));

        let migrated = migrate_to_folder(&app, &folder).expect("migrated");
        assert_eq!(inode(&folder.join(name42)), inode_before, "matching file is kept");
        assert_eq!(std::fs::read(folder.join(name43)).expect("read"), b"new bytes!!");
        assert_eq!(migrated.entries.len(), 2);
        assert!(!app.join("43.mp3").exists());
    }

    #[test]
    fn a_failed_migration_keeps_the_app_originals_and_its_index() {
        let app = temp_dir("migrate-fail-app");
        let folder = temp_dir("migrate-fail-folder");
        write_app_kept(&app, "42", "A song", "Someone", "mp3", b"first song bytes");
        // A directory sitting where the copied file must land makes the write fail.
        std::fs::create_dir(folder.join("Someone - A song [42].mp3")).expect("blocker");

        assert!(migrate_to_folder(&app, &folder).is_err());
        assert_eq!(std::fs::read(app.join("42.mp3")).expect("read"), b"first song bytes");
        assert_eq!(Index::load(&app).entries.len(), 1, "the app index is untouched");
        assert!(!folder.join(MANIFEST_FILE).exists(), "no destination manifest is written");
    }

    #[test]
    fn the_loopback_answers_from_the_active_storage_per_request() {
        let app = temp_dir("switch-app");
        let folder = temp_dir("switch-folder");
        std::fs::write(app.join("42.mp3"), b"app audio").expect("written");
        let mut index = Index::default();
        let mut app_row = entry("42");
        app_row.bytes = 9;
        index.insert(app_row);
        index.save(&app).expect("saved");

        let name = "Someone - A song [42].mp3";
        std::fs::write(folder.join(name), b"folder audio bytes").expect("written");
        std::fs::write(folder.join("Unrelated [99].mp3"), b"never listed").expect("written");
        let mut manifest = FolderManifest::default();
        manifest.insert(manifest_entry("42", name));
        manifest.save(&folder).expect("saved");

        let storage = SharedStorage::at_app_dir(app);
        let art = folder.join("art");
        let responses = serve_requests(
            storage.clone(),
            &art,
            vec![
                "GET /test-capability/42 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".into(),
                "GET /test-capability/99 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".into(),
            ],
        );
        assert!(responses[0].starts_with("HTTP/1.1 200 OK"), "{}", responses[0]);
        assert!(responses[0].ends_with("app audio"), "{}", responses[0]);
        assert!(responses[1].starts_with("HTTP/1.1 404 Not Found"), "{}", responses[1]);

        storage.set_active(ActiveStorage::folder(folder.clone(), "Music", None));
        let responses = serve_requests(
            storage.clone(),
            &art,
            vec![
                "GET /test-capability/42 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".into(),
                "GET /test-capability/99 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".into(),
                "HEAD /test-capability/42 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".into(),
                "GET /test-capability/42 HTTP/1.1\r\nRange: bytes=0-5\r\n\r\n".into(),
            ],
        );
        assert!(responses[0].starts_with("HTTP/1.1 200 OK"), "{}", responses[0]);
        assert!(responses[0].ends_with("folder audio bytes"), "{}", responses[0]);
        assert!(responses[1].starts_with("HTTP/1.1 404 Not Found"), "folder serves only manifest rows: {}", responses[1]);
        assert!(responses[2].starts_with("HTTP/1.1 200 OK"), "{}", responses[2]);
        assert!(responses[2].contains("Content-Length: 18"), "{}", responses[2]);
        assert!(!responses[2].ends_with("folder audio bytes"), "HEAD has no body");
        assert!(responses[3].starts_with("HTTP/1.1 206 Partial Content"), "{}", responses[3]);
        assert!(responses[3].ends_with("folder"), "{}", responses[3]);
    }

    #[test]
    fn a_folder_entry_naming_a_path_is_never_served() {
        let folder = temp_dir("folder-traversal");
        let outside = temp_dir("folder-traversal-outside");
        std::fs::write(outside.join("escape.mp3"), b"secret").expect("written");
        let mut manifest = FolderManifest::default();
        manifest.insert(manifest_entry("42", "../escape.mp3"));
        manifest.save(&folder).expect("saved");
        let storage = SharedStorage::at_app_dir(folder.clone());
        storage.set_active(ActiveStorage::folder(folder.clone(), "Music", None));
        let art = folder.join("art");
        let response = serve_requests(
            storage,
            &art,
            vec!["GET /test-capability/42 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".into()],
        )
        .remove(0);
        assert!(response.starts_with("HTTP/1.1 404") || response.starts_with("HTTP/1.1 400"), "{response}");
        assert!(!response.ends_with("secret"));
    }

    #[test]
    fn a_storage_descriptor_names_the_mode_and_connection_state() {
        let app = temp_dir("descriptor-app");
        let storage = SharedStorage::at_app_dir(app);
        let descriptor = storage.descriptor();
        assert_eq!(descriptor.mode, StorageMode::App);
        assert_eq!(descriptor.label, "Inside the app");
        assert!(descriptor.connected);
        assert!(!descriptor.can_choose, "no picker on this build");
        assert_eq!(descriptor.reason, "");

        let folder = temp_dir("descriptor-folder");
        storage.set_active(ActiveStorage::folder(folder, "Drive", Some(vec![1, 2, 3])));
        let descriptor = storage.descriptor();
        assert_eq!(descriptor.mode, StorageMode::Folder);
        assert_eq!(descriptor.label, "Drive");
        assert!(descriptor.connected);
        assert_eq!(descriptor.reason, "");

        storage.set_active(ActiveStorage::folder_disconnected("Drive", "Choose the folder again to reconnect."));
        let descriptor = storage.descriptor();
        assert_eq!(descriptor.mode, StorageMode::Folder);
        assert!(!descriptor.connected);
        assert_eq!(descriptor.reason, "Choose the folder again to reconnect.");
    }

    fn manifest_entry(id: &str, file: &str) -> Entry {
        Entry {
            id: id.to_string(),
            file: file.to_string(),
            title: "A song".into(),
            artist: "Someone".into(),
            album: "Somewhere".into(),
            cover_art: "".into(),
            suffix: file.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("mp3").to_string(),
            bytes: 10,
            kept_at: 7,
        }
    }

    fn write_app_kept(dir: &Path, id: &str, title: &str, artist: &str, suffix: &str, bytes: &[u8]) {
        let mut index = Index::load(dir);
        let name = file_name(id, suffix);
        std::fs::write(dir.join(&name), bytes).expect("written");
        index.insert(Kept {
            id: id.to_string(),
            title: title.to_string(),
            artist: artist.to_string(),
            album: "Somewhere".into(),
            cover_art: "".into(),
            suffix: suffix.to_string(),
            bytes: bytes.len() as u64,
            kept_at: 7,
        });
        index.save(dir).expect("saved");
    }

    fn inode(path: &Path) -> u64 {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            std::fs::metadata(path).expect("metadata").ino()
        }
        #[cfg(not(unix))]
        {
            let _ = path;
            std::fs::metadata(path).and_then(|meta| meta.modified()).map(|t| t.duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)).unwrap_or(0)
        }
    }

    fn serve_requests(storage: SharedStorage, art: &Path, requests: Vec<String>) -> Vec<String> {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("an address").port();
        let art = art.to_path_buf();
        let count = requests.len();
        let handle = std::thread::spawn(move || {
            for _ in 0..count {
                let (mut stream, _) = listener.accept().expect("a connection");
                let _ = answer(&mut stream, &storage, &art, TEST_CAPABILITY);
            }
        });
        let mut out = Vec::new();
        for request in requests {
            let mut client = TcpStream::connect(("127.0.0.1", port)).expect("connected");
            client.write_all(request.as_bytes()).expect("sent");
            client.flush().expect("flushed");
            let mut reply = Vec::new();
            client.read_to_end(&mut reply).expect("read");
            out.push(String::from_utf8_lossy(&reply).to_string());
        }
        handle.join().expect("the server thread");
        out
    }

    #[test]
    fn a_song_that_is_not_kept_answers_404() {
        let (dir, _) = kept_file("missing", b"0123456789");
        let raw = serve_one(dir, "GET /test-capability/nope HTTP/1.1\r\n\r\n");
        assert!(raw.starts_with("HTTP/1.1 404 Not Found\r\n"), "{raw}");
    }
}

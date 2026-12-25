//! On-device library catalogue: sources a person picked, tracks found inside them, and tags
//! read in place. This module is pure Rust on purpose: the Tauri commands and platform pickers
//! sit on top of it in later work, while everything that can go wrong with files, duplicates,
//! removals and tag metadata is exercised without a window.
//!
//! Nothing in the page-facing listing carries a filesystem location. The Rust-only
//! [`SourceRecord`] and [`LocalTrackRow`] keep paths/bookmarks/identities in the catalog or in
//! memory; [`LocalListing`] has only display metadata and opaque ids.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use lofty::config::ParseOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::PictureType;
use lofty::probe::Probe as LoftyProbe;
use lofty::tag::{Accessor, ItemKey};
use md5::{Digest, Md5};
use rusqlite::{params, Connection, Row};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::local_picker::{OpenedSource, PickedLocation, Picker, ScopeAccess};
use crate::subsonic::Failure;

/// Mirrors the server importer's accepted audio extensions (`library.import_files.AUDIO_EXTS`).
pub const AUDIO_EXTS: &[&str] = &[
    ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wav", ".aiff", ".aif", ".wma", ".alac",
    ".webm",
];

pub const UNKNOWN_ARTIST: &str = "Unknown Artist";
pub const SOURCE_MISSING_REASON: &str =
    "This location cannot be reached. Pick it again to reconnect.";
pub const TRACK_MISSING_REASON: &str = "That file is no longer on this device.";
pub const CLOUD_REASON: &str = "Not downloaded yet — play or upload to download";

const KEY_BYTES: usize = 256 * 1024;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  path TEXT,
  bookmark BLOB,
  identity TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL,
  last_ok_at INTEGER
);
CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT NOT NULL,
  album_artist TEXT NOT NULL DEFAULT '',
  track_number INTEGER,
  disc_number INTEGER,
  year INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  suffix TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  content_key TEXT NOT NULL DEFAULT '',
  cover_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ready',
  reason TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  identity_key TEXT NOT NULL DEFAULT '',
  UNIQUE(source_id, relative_path)
);
CREATE TABLE IF NOT EXISTS excluded (
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  PRIMARY KEY(source_id, relative_path)
);
PRAGMA user_version = 1;
"#;

const TRACK_COLUMNS: &str = "id, source_id, relative_path, title, artist, album, album_artist, \
track_number, disc_number, year, duration_ms, suffix, bytes, mtime_ms, content_key, \
cover_hash, status, reason, identity_key";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn random_hex() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the OS random source is unavailable");
    hex_of(&bytes)
}

fn hex_of(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    out
}

fn md5_hex(bytes: &[u8]) -> String {
    let mut hasher = Md5::new();
    hasher.update(bytes);
    hex_of(&hasher.finalize())
}

/* ---- catalogue types --------------------------------------------------------------- */

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceKind {
    File,
    Folder,
}

fn kind_str(kind: SourceKind) -> &'static str {
    match kind {
        SourceKind::File => "file",
        SourceKind::Folder => "folder",
    }
}

fn kind_from_str(value: &str) -> SourceKind {
    if value == "file" {
        SourceKind::File
    } else {
        SourceKind::Folder
    }
}

/// What a picker hands the catalogue. Rust-only: never serialized to the page.
#[derive(Clone, Debug)]
pub struct SourceDescriptor {
    pub kind: SourceKind,
    pub label: String,
    pub path: Option<String>,
    pub bookmark: Option<Vec<u8>>,
    pub identity: String,
}

/// A source row as Rust uses it (includes path/bookmark/identity).
#[derive(Clone, Debug)]
pub struct SourceRecord {
    pub id: String,
    pub kind: SourceKind,
    pub label: String,
    pub path: Option<String>,
    pub bookmark: Option<Vec<u8>>,
    pub identity: String,
    pub added_at: i64,
    pub last_ok_at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceAddResult {
    pub source_id: String,
    pub reused: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ReconcileReport {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub removed: usize,
    pub duplicates: usize,
    pub missing: usize,
    pub cloud: usize,
}

/// The page-facing track shape. No path, identity or bookmark is ever serialized here.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTrack {
    pub id: String,
    pub source_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub year: Option<i64>,
    pub duration_ms: i64,
    pub suffix: String,
    pub bytes: i64,
    pub status: String,
    pub reason: String,
    pub has_cover: bool,
}

/// The Rust-side track row, including catalog-only columns.
#[derive(Clone, Debug)]
pub struct LocalTrackRow {
    pub id: String,
    pub source_id: String,
    pub relative_path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub year: Option<i64>,
    pub duration_ms: i64,
    pub suffix: String,
    pub bytes: i64,
    pub mtime_ms: i64,
    pub content_key: String,
    pub cover_hash: String,
    pub status: String,
    pub reason: String,
    pub identity_key: String,
}

/// The page-facing source shape: counts and a label only, never a location.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSourceInfo {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub last_ok_at: Option<i64>,
    pub track_count: i64,
    pub ready_count: i64,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AddResult {
    pub cancelled: bool,
    pub added: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LocalStatus {
    pub available: bool,
    pub platform: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct LocalListing {
    pub tracks: Vec<LocalTrack>,
    pub sources: Vec<LocalSourceInfo>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FileStat {
    pub bytes: i64,
    pub mtime_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Tags {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub year: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Probe {
    pub tags: Tags,
    pub duration_ms: i64,
    pub cover_bytes: Option<Vec<u8>>,
    pub cover_ext: Option<String>,
    pub status: String,
    pub reason: String,
}

/* ---- file access seam -------------------------------------------------------------- */

/// Platform operations the catalogue needs. Desktop uses [`StdIo`]; tests inject a fake; iOS
/// adds bookmarks/coordination/cloud detection behind the same methods later.
pub trait FileIo {
    fn resolve_source(&self, source: &SourceRecord) -> Result<(), String>;
    fn list_folder(&self, source: &SourceRecord) -> Result<Vec<String>, String>;
    fn stat(&self, source: &SourceRecord, relative_path: &str) -> Result<FileStat, String>;
    fn read(&self, source: &SourceRecord, relative_path: &str) -> Result<Vec<u8>, String>;
    fn read_range(
        &self,
        source: &SourceRecord,
        relative_path: &str,
        offset: u64,
        length: u64,
    ) -> Result<Vec<u8>, String>;
    fn identity(&self, source: &SourceRecord, relative_path: &str) -> Result<String, String>;
    fn is_cloud_placeholder(&self, source: &SourceRecord, relative_path: &str) -> bool;
    fn materialize(&self, source: &SourceRecord, relative_path: &str) -> Result<(), String>;
    fn read_path(&self, path: &Path) -> Result<Vec<u8>, String>;
}

/// The plain filesystem implementation used on desktop and as the fallback in tests.
pub struct StdIo;

pub fn validate_relative_path(value: &str) -> Option<String> {
    if value.is_empty() || value.contains('\0') {
        return None;
    }
    let normalized = value.replace('\\', "/");
    if normalized.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        if parts.is_empty() && part.len() == 2 && part.ends_with(':') {
            // A drive prefix is not a relative path.
            return None;
        }
        parts.push(part);
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

/// Whether a local track id can appear in a loopback URL. The catalog mints `ll:<hex>` ids;
/// this refuses path separators and anything that could act as a route.
pub(crate) fn safe_track_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':')
}

fn suffix_of(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_audio_name(name: &str) -> bool {
    let suffix = suffix_of(name);
    if suffix.is_empty() {
        return false;
    }
    let dotted = format!(".{suffix}");
    AUDIO_EXTS.contains(&dotted.as_str())
}

pub(crate) fn track_path(source: &SourceRecord, relative_path: &str) -> Result<PathBuf, String> {
    full_path(source, relative_path)
}

fn full_path(source: &SourceRecord, relative_path: &str) -> Result<PathBuf, String> {
    match source.kind {
        SourceKind::File => source
            .path
            .as_deref()
            .map(PathBuf::from)
            .ok_or_else(|| SOURCE_MISSING_REASON.to_string()),
        SourceKind::Folder => {
            let root = source
                .path
                .as_deref()
                .ok_or_else(|| SOURCE_MISSING_REASON.to_string())?;
            let safe = validate_relative_path(relative_path)
                .ok_or_else(|| TRACK_MISSING_REASON.to_string())?;
            Ok(Path::new(root).join(safe))
        }
    }
}

fn walk_folder(
    dir_path: &Path,
    root_canon: &Path,
    prefix: &str,
    out: &mut Vec<String>,
) -> Result<(), String> {
    let entries = fs::read_dir(dir_path).map_err(|_| SOURCE_MISSING_REASON.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|_| SOURCE_MISSING_REASON.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let meta = match fs::metadata(&path) {
            Ok(meta) => meta,
            Err(_) => continue,
        };
        if meta.is_dir() {
            let canon = match fs::canonicalize(&path) {
                Ok(canon) => canon,
                Err(_) => continue,
            };
            if !canon.starts_with(root_canon) {
                continue;
            }
            let next = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            walk_folder(&path, root_canon, &next, out)?;
        } else if meta.is_file() {
            if !is_audio_name(&name) {
                continue;
            }
            let canon = match fs::canonicalize(&path) {
                Ok(canon) => canon,
                Err(_) => continue,
            };
            if !canon.starts_with(root_canon) {
                continue;
            }
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            out.push(rel);
        }
    }
    Ok(())
}

impl FileIo for StdIo {
    fn resolve_source(&self, source: &SourceRecord) -> Result<(), String> {
        let path = source
            .path
            .as_deref()
            .ok_or_else(|| SOURCE_MISSING_REASON.to_string())?;
        let ok = match source.kind {
            SourceKind::File => Path::new(path).is_file(),
            SourceKind::Folder => Path::new(path).is_dir(),
        };
        if ok {
            Ok(())
        } else {
            Err(SOURCE_MISSING_REASON.to_string())
        }
    }

    fn list_folder(&self, source: &SourceRecord) -> Result<Vec<String>, String> {
        let root = source
            .path
            .as_deref()
            .map(PathBuf::from)
            .ok_or_else(|| SOURCE_MISSING_REASON.to_string())?;
        if !root.is_dir() {
            return Err(SOURCE_MISSING_REASON.to_string());
        }
        let root_canon = fs::canonicalize(&root).map_err(|_| SOURCE_MISSING_REASON.to_string())?;
        let mut out = Vec::new();
        walk_folder(&root, &root_canon, "", &mut out)?;
        out.sort();
        Ok(out)
    }

    fn stat(&self, source: &SourceRecord, relative_path: &str) -> Result<FileStat, String> {
        let path = full_path(source, relative_path)?;
        let meta = fs::metadata(&path).map_err(|_| TRACK_MISSING_REASON.to_string())?;
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0);
        Ok(FileStat {
            bytes: meta.len() as i64,
            mtime_ms,
        })
    }

    fn read(&self, source: &SourceRecord, relative_path: &str) -> Result<Vec<u8>, String> {
        let path = full_path(source, relative_path)?;
        fs::read(&path).map_err(|_| TRACK_MISSING_REASON.to_string())
    }

    fn read_range(
        &self,
        source: &SourceRecord,
        relative_path: &str,
        offset: u64,
        length: u64,
    ) -> Result<Vec<u8>, String> {
        let path = full_path(source, relative_path)?;
        let mut file = fs::File::open(&path).map_err(|_| TRACK_MISSING_REASON.to_string())?;
        let len = file
            .metadata()
            .map_err(|_| TRACK_MISSING_REASON.to_string())?
            .len();
        if offset >= len || length == 0 {
            return Ok(Vec::new());
        }
        let want = length.min(len - offset) as usize;
        file.seek(SeekFrom::Start(offset))
            .map_err(|_| TRACK_MISSING_REASON.to_string())?;
        let mut buffer = vec![0u8; want];
        file.read_exact(&mut buffer)
            .map_err(|_| TRACK_MISSING_REASON.to_string())?;
        Ok(buffer)
    }

    fn identity(&self, source: &SourceRecord, relative_path: &str) -> Result<String, String> {
        let path = full_path(source, relative_path)?;
        let canon = fs::canonicalize(&path).map_err(|_| TRACK_MISSING_REASON.to_string())?;
        Ok(canon.to_string_lossy().into_owned())
    }

    fn is_cloud_placeholder(&self, _source: &SourceRecord, _relative_path: &str) -> bool {
        false
    }

    fn materialize(&self, source: &SourceRecord, relative_path: &str) -> Result<(), String> {
        let path = full_path(source, relative_path)?;
        let meta = fs::metadata(&path).map_err(|_| TRACK_MISSING_REASON.to_string())?;
        if meta.is_file() {
            Ok(())
        } else {
            Err(TRACK_MISSING_REASON.to_string())
        }
    }

    fn read_path(&self, path: &Path) -> Result<Vec<u8>, String> {
        fs::read(path).map_err(|_| TRACK_MISSING_REASON.to_string())
    }
}

/* ---- content identity and tag probing ---------------------------------------------- */

/// Cheap stable identity: size plus the first and last 256 KB, md5-hexed. Same idea as the
/// server importer's `content_key`, without hashing a whole large file.
pub fn content_key(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|error| error.to_string())?;
    let size = meta.len();
    let mut hasher = Md5::new();
    hasher.update(size.to_string().as_bytes());
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let head_len = size.min(KEY_BYTES as u64);
    if head_len > 0 {
        let mut head = vec![0u8; head_len as usize];
        file.read_exact(&mut head)
            .map_err(|error| error.to_string())?;
        hasher.update(&head);
    }
    if size > (KEY_BYTES as u64) * 2 {
        file.seek(SeekFrom::Start(size - KEY_BYTES as u64))
            .map_err(|error| error.to_string())?;
        let mut tail = vec![0u8; KEY_BYTES];
        file.read_exact(&mut tail)
            .map_err(|error| error.to_string())?;
        hasher.update(&tail);
    }
    Ok(hex_of(&hasher.finalize()))
}

fn content_key_io(
    io: &dyn FileIo,
    source: &SourceRecord,
    relative_path: &str,
    size: i64,
) -> Result<String, String> {
    let size = size.max(0) as u64;
    let mut hasher = Md5::new();
    hasher.update(size.to_string().as_bytes());
    let head_len = size.min(KEY_BYTES as u64);
    if head_len > 0 {
        let head = io.read_range(source, relative_path, 0, head_len)?;
        hasher.update(&head);
    }
    if size > (KEY_BYTES as u64) * 2 {
        let tail = io.read_range(
            source,
            relative_path,
            size - KEY_BYTES as u64,
            KEY_BYTES as u64,
        )?;
        hasher.update(&tail);
    }
    Ok(hex_of(&hasher.finalize()))
}

struct FallbackName {
    title: String,
    artist: Option<String>,
    track_number: Option<i64>,
}

/// `NN - Artist - Title`, `Artist - Title`, `NN - Title` or plain stem. A leading number is a
/// track position, never an artist.
fn fallback_from_filename(name: &str) -> FallbackName {
    let file_name = Path::new(name)
        .file_name()
        .and_then(|part| part.to_str())
        .unwrap_or(name);
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|part| part.to_str())
        .unwrap_or(file_name)
        .trim();
    let trimmed = stem.trim_start();
    let mut chars = trimmed.chars().peekable();
    let mut digits = String::new();
    while digits.len() < 3 {
        match chars.peek() {
            Some(ch) if ch.is_ascii_digit() => {
                digits.push(*ch);
                chars.next();
            }
            _ => break,
        }
    }
    let mut track_number = None;
    let mut remainder = trimmed.to_string();
    if !digits.is_empty() {
        while chars.peek().is_some_and(|ch| ch.is_whitespace()) {
            chars.next();
        }
        if let Some(separator) = chars.peek().copied() {
            if matches!(separator, '-' | '–' | '—' | '.' | '_' | ')') {
                chars.next();
                while chars.peek().is_some_and(|ch| ch.is_whitespace()) {
                    chars.next();
                }
                let rest: String = chars.collect();
                let rest = rest.trim().to_string();
                if !rest.is_empty() {
                    track_number = digits.parse::<i64>().ok();
                    remainder = rest;
                }
            }
        }
    }
    let (artist, title) = match remainder.split_once(" - ") {
        Some((head, rest)) => {
            let head = head.trim();
            let rest = rest.trim();
            if !head.is_empty() && !head.chars().all(|ch| ch.is_ascii_digit()) && !rest.is_empty() {
                (Some(head.to_string()), rest.to_string())
            } else {
                (None, remainder.trim().to_string())
            }
        }
        None => (None, remainder.trim().to_string()),
    };
    let title = if title.is_empty() {
        "Untitled".to_string()
    } else {
        title
    };
    FallbackName {
        title,
        artist,
        track_number,
    }
}

fn fallback_probe(fallback: FallbackName) -> Probe {
    Probe {
        tags: Tags {
            title: fallback.title,
            artist: fallback
                .artist
                .unwrap_or_else(|| UNKNOWN_ARTIST.to_string()),
            album: String::new(),
            album_artist: String::new(),
            track_number: fallback.track_number,
            disc_number: None,
            year: None,
        },
        duration_ms: 0,
        cover_bytes: None,
        cover_ext: None,
        status: "ready".to_string(),
        reason: String::new(),
    }
}

fn ext_for_mime(mime: &str) -> String {
    match mime.to_ascii_lowercase().as_str() {
        "image/png" => "png".to_string(),
        "image/jpeg" | "image/jpg" => "jpg".to_string(),
        "image/tiff" => "tiff".to_string(),
        "image/bmp" => "bmp".to_string(),
        "image/gif" => "gif".to_string(),
        "image/webp" => "webp".to_string(),
        _ => "img".to_string(),
    }
}

fn probe_bytes(bytes: &[u8], _suffix: &str, file_name: &str) -> Probe {
    let fallback = fallback_from_filename(file_name);
    let parsed = LoftyProbe::new(std::io::Cursor::new(bytes))
        .options(ParseOptions::new().read_properties(true))
        .guess_file_type()
        .ok()
        .and_then(|probe| probe.read().ok());
    let Some(tagged) = parsed else {
        return fallback_probe(fallback);
    };
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let tagged_title = tag
        .and_then(|tag| tag.title())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let tagged_artist = tag
        .and_then(|tag| tag.artist())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let album = tag
        .and_then(|tag| tag.album())
        .map(|value| value.trim().to_string())
        .unwrap_or_default();
    let album_artist = tag
        .and_then(|tag| tag.get_string(&ItemKey::AlbumArtist))
        .map(|value| value.trim().to_string())
        .unwrap_or_default();
    let title = tagged_title.unwrap_or_else(|| fallback.title.clone());
    let artist = tagged_artist
        .or_else(|| {
            if album_artist.is_empty() {
                None
            } else {
                Some(album_artist.clone())
            }
        })
        .or_else(|| fallback.artist.clone())
        .unwrap_or_else(|| UNKNOWN_ARTIST.to_string());
    let track_number = tag
        .and_then(|tag| tag.track())
        .filter(|number| *number > 0)
        .map(|number| number as i64)
        .or(fallback.track_number);
    let disc_number = tag
        .and_then(|tag| tag.disk())
        .filter(|number| *number > 0)
        .map(|number| number as i64);
    let year = tag
        .and_then(|tag| tag.year())
        .filter(|number| *number > 0)
        .map(|number| number as i64)
        .or_else(|| {
            tag.and_then(|tag| tag.get_string(&ItemKey::RecordingDate))
                .and_then(|value| value.get(..4))
                .and_then(|head| head.parse::<i64>().ok())
        });
    let duration_ms = tagged.properties().duration().as_millis() as i64;
    let picture = tag.map(|tag| tag.pictures()).and_then(|pictures| {
        pictures
            .iter()
            .find(|picture| picture.pic_type() == PictureType::CoverFront)
            .or_else(|| pictures.first())
    });
    let cover_bytes = picture
        .map(|picture| picture.data().to_vec())
        .filter(|data| !data.is_empty());
    let cover_ext = picture
        .and_then(|picture| picture.mime_type())
        .map(|mime| ext_for_mime(mime.as_str()))
        .or_else(|| {
            if cover_bytes.is_some() {
                Some("jpg".to_string())
            } else {
                None
            }
        });
    Probe {
        tags: Tags {
            title,
            artist,
            album,
            album_artist,
            track_number,
            disc_number,
            year,
        },
        duration_ms,
        cover_bytes,
        cover_ext,
        status: "ready".to_string(),
        reason: String::new(),
    }
}

/// Probe one file through the platform seam. A corrupt tag falls back to the filename and never
/// makes the file uncatalogable.
pub fn probe(path: &Path, io: &dyn FileIo) -> Probe {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let suffix = suffix_of(file_name);
    match io.read_path(path) {
        Ok(bytes) => probe_bytes(&bytes, &suffix, file_name),
        Err(reason) => {
            let mut result = fallback_probe(fallback_from_filename(file_name));
            result.status = "unreadable".to_string();
            result.reason = reason;
            result
        }
    }
}

fn cache_cover(cache_dir: &Path, data: &[u8], ext: &str) -> String {
    let hash = md5_hex(data);
    let dir = cache_dir.join("covers");
    if fs::create_dir_all(&dir).is_ok() {
        let ext = if ext.is_empty() || ext.contains('/') || ext.contains('\\') {
            "img"
        } else {
            ext
        };
        let _ = fs::write(dir.join(format!("{hash}.{ext}")), data);
    }
    hash
}

/* ---- the SQLite catalogue ---------------------------------------------------------- */

pub struct LocalStore {
    conn: Connection,
    cache_dir: PathBuf,
}

struct TrackInsert<'a> {
    id: &'a str,
    source_id: &'a str,
    relative_path: &'a str,
    title: &'a str,
    artist: &'a str,
    album: &'a str,
    album_artist: &'a str,
    track_number: Option<i64>,
    disc_number: Option<i64>,
    year: Option<i64>,
    duration_ms: i64,
    suffix: &'a str,
    bytes: i64,
    mtime_ms: i64,
    content_key: &'a str,
    cover_hash: &'a str,
    status: &'a str,
    reason: &'a str,
    added_at: i64,
    updated_at: i64,
    identity_key: &'a str,
}

fn row_to_track_row(row: &Row<'_>) -> rusqlite::Result<LocalTrackRow> {
    Ok(LocalTrackRow {
        id: row.get(0)?,
        source_id: row.get(1)?,
        relative_path: row.get(2)?,
        title: row.get(3)?,
        artist: row.get(4)?,
        album: row.get(5)?,
        album_artist: row.get(6)?,
        track_number: row.get(7)?,
        disc_number: row.get(8)?,
        year: row.get(9)?,
        duration_ms: row.get(10)?,
        suffix: row.get(11)?,
        bytes: row.get(12)?,
        mtime_ms: row.get(13)?,
        content_key: row.get(14)?,
        cover_hash: row.get(15)?,
        status: row.get(16)?,
        reason: row.get(17)?,
        identity_key: row.get(18)?,
    })
}

impl LocalStore {
    pub fn open(db_path: &Path, cache_dir: &Path) -> Result<LocalStore, String> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
        }
        fs::create_dir_all(cache_dir).map_err(|error| error.to_string())?;
        let conn = Connection::open(db_path).map_err(|error| error.to_string())?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|error| error.to_string())?;
        let _mode: String = conn
            .query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        conn.execute_batch(SCHEMA)
            .map_err(|error| error.to_string())?;
        Ok(LocalStore {
            conn,
            cache_dir: cache_dir.to_path_buf(),
        })
    }

    pub fn add_file_source(&mut self, desc: SourceDescriptor) -> SourceAddResult {
        self.add_source(desc)
    }

    pub fn add_folder_source(&mut self, desc: SourceDescriptor) -> SourceAddResult {
        self.add_source(desc)
    }

    fn add_source(&mut self, desc: SourceDescriptor) -> SourceAddResult {
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM sources WHERE identity = ?1 LIMIT 1",
                params![&desc.identity],
                |row| row.get(0),
            )
            .ok();
        if let Some(id) = existing {
            let _ = self.conn.execute(
                "UPDATE sources SET label = ?2, path = ?3, bookmark = ?4 WHERE id = ?1",
                params![&id, &desc.label, desc.path, desc.bookmark],
            );
            let _ = self
                .conn
                .execute("DELETE FROM excluded WHERE source_id = ?1", params![&id]);
            return SourceAddResult {
                source_id: id,
                reused: true,
            };
        }
        let id = format!("src:{}", random_hex());
        let now = now_ms();
        let _ = self.conn.execute(
            "INSERT INTO sources (id, kind, label, path, bookmark, identity, added_at, last_ok_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
            params![
                &id,
                kind_str(desc.kind),
                &desc.label,
                desc.path,
                desc.bookmark,
                &desc.identity,
                now
            ],
        );
        SourceAddResult {
            source_id: id,
            reused: false,
        }
    }

    fn source(&self, source_id: &str) -> Option<SourceRecord> {
        self.conn
            .query_row(
                "SELECT id, kind, label, path, bookmark, identity, added_at, last_ok_at \
                 FROM sources WHERE id = ?1",
                params![source_id],
                |row| {
                    let kind: String = row.get(1)?;
                    Ok(SourceRecord {
                        id: row.get(0)?,
                        kind: kind_from_str(&kind),
                        label: row.get(2)?,
                        path: row.get(3)?,
                        bookmark: row.get(4)?,
                        identity: row.get(5)?,
                        added_at: row.get(6)?,
                        last_ok_at: row.get(7)?,
                    })
                },
            )
            .ok()
    }

    fn source_ids(&self) -> Vec<String> {
        let mut ids = Vec::new();
        if let Ok(mut statement) = self
            .conn
            .prepare("SELECT id FROM sources ORDER BY added_at, id")
        {
            if let Ok(rows) = statement.query_map([], |row| row.get::<_, String>(0)) {
                for id in rows.flatten() {
                    ids.push(id);
                }
            }
        }
        ids
    }

    fn set_source_location(
        &mut self,
        source_id: &str,
        path: Option<&str>,
        bookmark: Option<&[u8]>,
    ) {
        match bookmark {
            Some(bookmark) => {
                let _ = self.conn.execute(
                    "UPDATE sources SET path = ?2, bookmark = ?3 WHERE id = ?1",
                    params![source_id, path, bookmark],
                );
            }
            None => {
                let _ = self.conn.execute(
                    "UPDATE sources SET path = ?2 WHERE id = ?1",
                    params![source_id, path],
                );
            }
        }
    }

    pub fn refresh_source(&mut self, source_id: &str, io: &dyn FileIo) -> ReconcileReport {
        let mut report = ReconcileReport::default();
        let Some(source) = self.source(source_id) else {
            return report;
        };
        if io.resolve_source(&source).is_err() {
            report.missing = self.mark_source_missing(source_id, SOURCE_MISSING_REASON);
            return report;
        }
        let candidates: Vec<String> = match source.kind {
            SourceKind::File => {
                let rel = source
                    .path
                    .as_deref()
                    .and_then(|path| Path::new(path).file_name())
                    .and_then(|name| name.to_str())
                    .map(|name| name.to_string())
                    .unwrap_or_else(|| source.label.clone());
                vec![rel]
            }
            SourceKind::Folder => match io.list_folder(&source) {
                Ok(list) => list
                    .into_iter()
                    .filter(|rel| {
                        validate_relative_path(rel).is_some()
                            && !rel.split('/').any(|part| part.starts_with('.'))
                            && is_audio_name(rel)
                    })
                    .collect(),
                Err(_) => {
                    report.missing = self.mark_source_missing(source_id, SOURCE_MISSING_REASON);
                    return report;
                }
            },
        };
        let existing_rows = self.source_tracks(source_id);
        let existing: HashMap<String, LocalTrackRow> = existing_rows
            .into_iter()
            .map(|row| (row.relative_path.clone(), row))
            .collect();
        let excluded = self.excluded_paths(source_id);
        let mut seen: HashSet<String> = HashSet::new();

        for rel in candidates {
            if source.kind == SourceKind::Folder && excluded.contains(&rel) {
                continue;
            }
            let Some(rel_norm) = validate_relative_path(&rel) else {
                continue;
            };
            let stat = match io.stat(&source, &rel_norm) {
                Ok(stat) => stat,
                Err(_) => {
                    if source.kind == SourceKind::File {
                        report.missing += self.mark_tracks_missing_where(
                            source_id,
                            Some(&rel_norm),
                            TRACK_MISSING_REASON,
                        );
                    }
                    continue;
                }
            };
            let identity = io.identity(&source, &rel_norm).unwrap_or_default();
            let file_name = Path::new(&rel_norm)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(&rel_norm);
            let suffix = suffix_of(file_name);
            let fallback = fallback_from_filename(file_name);

            if io.is_cloud_placeholder(&source, &rel_norm) {
                seen.insert(rel_norm.clone());
                report.cloud += 1;
                let existing_row = existing.get(&rel_norm);
                let matches_cloud = existing_row.is_some_and(|row| {
                    row.status == "cloud"
                        && row.bytes == stat.bytes
                        && row.mtime_ms == stat.mtime_ms
                        && row.identity_key == identity
                        && row.title == fallback.title
                        && row.cover_hash.is_empty()
                        && row.content_key.is_empty()
                        && row.reason == CLOUD_REASON
                });
                if matches_cloud {
                    report.unchanged += 1;
                    continue;
                }
                if let Some(row) = existing_row {
                    let _ = self.conn.execute(
                        "UPDATE tracks SET title = ?2, artist = ?3, album = '', album_artist = '', \
                         track_number = ?4, disc_number = NULL, year = NULL, duration_ms = 0, \
                         suffix = ?5, bytes = ?6, mtime_ms = ?7, content_key = '', cover_hash = '', \
                         status = 'cloud', reason = ?8, identity_key = ?9, updated_at = ?10 \
                         WHERE id = ?1",
                        params![
                            &row.id,
                            &fallback.title,
                            UNKNOWN_ARTIST,
                            fallback.track_number,
                            &suffix,
                            stat.bytes,
                            stat.mtime_ms,
                            CLOUD_REASON,
                            &identity,
                            now_ms()
                        ],
                    );
                    report.updated += 1;
                } else {
                    if !identity.is_empty() && self.find_track_by_identity(&identity).is_some() {
                        report.duplicates += 1;
                        continue;
                    }
                    let id = format!("ll:{}", random_hex());
                    let now = now_ms();
                    self.insert_track(&TrackInsert {
                        id: &id,
                        source_id,
                        relative_path: &rel_norm,
                        title: &fallback.title,
                        artist: UNKNOWN_ARTIST,
                        album: "",
                        album_artist: "",
                        track_number: fallback.track_number,
                        disc_number: None,
                        year: None,
                        duration_ms: 0,
                        suffix: &suffix,
                        bytes: stat.bytes,
                        mtime_ms: stat.mtime_ms,
                        content_key: "",
                        cover_hash: "",
                        status: "cloud",
                        reason: CLOUD_REASON,
                        added_at: now,
                        updated_at: now,
                        identity_key: &identity,
                    });
                    report.added += 1;
                }
                continue;
            }

            let existing_row = existing.get(&rel_norm).cloned();
            if let Some(row) = &existing_row {
                let unchanged = row.status == "ready"
                    && row.bytes == stat.bytes
                    && row.mtime_ms == stat.mtime_ms
                    && row.identity_key == identity;
                if unchanged {
                    report.unchanged += 1;
                    seen.insert(rel_norm.clone());
                    continue;
                }
            }
            let key = content_key_io(io, &source, &rel_norm, stat.bytes).unwrap_or_default();
            let bytes = match io.read(&source, &rel_norm) {
                Ok(bytes) => bytes,
                Err(_) => {
                    if let Some(row) = &existing_row {
                        let _ = self.conn.execute(
                            "UPDATE tracks SET status = 'unreadable', reason = ?2, updated_at = ?3 \
                             WHERE id = ?1",
                            params![&row.id, TRACK_MISSING_REASON, now_ms()],
                        );
                        report.missing += 1;
                        seen.insert(rel_norm.clone());
                    }
                    continue;
                }
            };
            let probed = probe_bytes(&bytes, &suffix, file_name);
            let cover_hash = match &probed.cover_bytes {
                Some(data) if !data.is_empty() => cache_cover(
                    &self.cache_dir,
                    data,
                    probed.cover_ext.as_deref().unwrap_or("img"),
                ),
                _ => String::new(),
            };
            if let Some(row) = &existing_row {
                self.update_track_probed(
                    &row.id,
                    &probed,
                    &suffix,
                    stat.bytes,
                    stat.mtime_ms,
                    &identity,
                    &key,
                    &cover_hash,
                );
                report.updated += 1;
                seen.insert(rel_norm.clone());
            } else {
                if !identity.is_empty() && self.find_track_by_identity(&identity).is_some() {
                    report.duplicates += 1;
                    seen.insert(rel_norm.clone());
                    continue;
                }
                let id = format!("ll:{}", random_hex());
                let now = now_ms();
                self.insert_track(&TrackInsert {
                    id: &id,
                    source_id,
                    relative_path: &rel_norm,
                    title: &probed.tags.title,
                    artist: &probed.tags.artist,
                    album: &probed.tags.album,
                    album_artist: &probed.tags.album_artist,
                    track_number: probed.tags.track_number,
                    disc_number: probed.tags.disc_number,
                    year: probed.tags.year,
                    duration_ms: probed.duration_ms,
                    suffix: &suffix,
                    bytes: stat.bytes,
                    mtime_ms: stat.mtime_ms,
                    content_key: &key,
                    cover_hash: &cover_hash,
                    status: &probed.status,
                    reason: &probed.reason,
                    added_at: now,
                    updated_at: now,
                    identity_key: &identity,
                });
                report.added += 1;
                seen.insert(rel_norm.clone());
            }
        }

        if source.kind == SourceKind::Folder {
            for (relative_path, row) in existing.iter() {
                if !seen.contains(relative_path) {
                    let _ = self
                        .conn
                        .execute("DELETE FROM tracks WHERE id = ?1", params![&row.id]);
                    report.removed += 1;
                }
            }
        }
        let _ = self.conn.execute(
            "UPDATE sources SET last_ok_at = ?1 WHERE id = ?2",
            params![now_ms(), source_id],
        );
        report
    }

    pub fn refresh_all(&mut self, io: &dyn FileIo) -> Vec<ReconcileReport> {
        let mut ids = Vec::new();
        if let Ok(mut statement) = self
            .conn
            .prepare("SELECT id FROM sources ORDER BY added_at, id")
        {
            if let Ok(rows) = statement.query_map([], |row| row.get::<_, String>(0)) {
                for id in rows.flatten() {
                    ids.push(id);
                }
            }
        }
        ids.iter().map(|id| self.refresh_source(id, io)).collect()
    }

    /// Explicitly materialise a cloud placeholder for playback or upload, then re-probe it.
    pub fn materialize_for_action(
        &mut self,
        track_id: &str,
        io: &dyn FileIo,
    ) -> Result<LocalTrackRow, String> {
        let Some(row) = self.track(track_id) else {
            return Err("That track is no longer in the library.".to_string());
        };
        if row.status == "ready" {
            return Ok(row);
        }
        let Some(source) = self.source(&row.source_id) else {
            return Err(SOURCE_MISSING_REASON.to_string());
        };
        if let Err(error) = io.materialize(&source, &row.relative_path) {
            let _ = self.conn.execute(
                "UPDATE tracks SET status = 'cloud', reason = ?2, updated_at = ?3 WHERE id = ?1",
                params![track_id, &error, now_ms()],
            );
            return Err(error);
        }
        let stat = io
            .stat(&source, &row.relative_path)
            .map_err(|error| error.to_string())?;
        let identity = io
            .identity(&source, &row.relative_path)
            .unwrap_or_else(|_| row.identity_key.clone());
        let key = content_key_io(io, &source, &row.relative_path, stat.bytes).unwrap_or_default();
        let bytes = match io.read(&source, &row.relative_path) {
            Ok(bytes) => bytes,
            Err(error) => {
                let _ = self.conn.execute(
                    "UPDATE tracks SET status = 'cloud', reason = ?2, updated_at = ?3 WHERE id = ?1",
                    params![track_id, &error, now_ms()],
                );
                return Err(error);
            }
        };
        let file_name = Path::new(&row.relative_path)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&row.relative_path);
        let probed = probe_bytes(&bytes, &row.suffix, file_name);
        let cover_hash = match &probed.cover_bytes {
            Some(data) if !data.is_empty() => cache_cover(
                &self.cache_dir,
                data,
                probed.cover_ext.as_deref().unwrap_or("img"),
            ),
            _ => String::new(),
        };
        self.update_track_probed(
            track_id,
            &probed,
            &row.suffix,
            stat.bytes,
            stat.mtime_ms,
            &identity,
            &key,
            &cover_hash,
        );
        self.track(track_id)
            .ok_or_else(|| TRACK_MISSING_REASON.to_string())
    }

    pub fn remove_track(&mut self, track_id: &str) -> bool {
        let Ok((source_id, relative_path)) = self.conn.query_row(
            "SELECT source_id, relative_path FROM tracks WHERE id = ?1",
            params![track_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ) else {
            return false;
        };
        let kind = self.source(&source_id).map(|source| source.kind);
        let _ = self
            .conn
            .execute("DELETE FROM tracks WHERE id = ?1", params![track_id]);
        match kind {
            Some(SourceKind::Folder) => {
                let _ = self.conn.execute(
                    "INSERT OR IGNORE INTO excluded (source_id, relative_path) VALUES (?1, ?2)",
                    params![&source_id, &relative_path],
                );
            }
            Some(SourceKind::File) => {
                let _ = self
                    .conn
                    .execute("DELETE FROM sources WHERE id = ?1", params![&source_id]);
            }
            None => {}
        }
        true
    }

    pub fn remove_source(&mut self, source_id: &str) -> bool {
        self.conn
            .execute("DELETE FROM sources WHERE id = ?1", params![source_id])
            .map(|changed| changed > 0)
            .unwrap_or(false)
    }

    pub fn list(&self) -> LocalListing {
        let mut tracks = Vec::new();
        if let Ok(mut statement) = self.conn.prepare(
            "SELECT id, source_id, title, artist, album, album_artist, track_number, disc_number, \
             year, duration_ms, suffix, bytes, status, reason, cover_hash \
             FROM tracks ORDER BY relative_path COLLATE NOCASE, id",
        ) {
            if let Ok(rows) = statement.query_map([], |row| {
                let cover_hash: String = row.get(14)?;
                Ok(LocalTrack {
                    id: row.get(0)?,
                    source_id: row.get(1)?,
                    title: row.get(2)?,
                    artist: row.get(3)?,
                    album: row.get(4)?,
                    album_artist: row.get(5)?,
                    track_number: row.get(6)?,
                    disc_number: row.get(7)?,
                    year: row.get(8)?,
                    duration_ms: row.get(9)?,
                    suffix: row.get(10)?,
                    bytes: row.get(11)?,
                    status: row.get(12)?,
                    reason: row.get(13)?,
                    has_cover: !cover_hash.is_empty(),
                })
            }) {
                for track in rows.flatten() {
                    tracks.push(track);
                }
            }
        }
        let mut sources = Vec::new();
        if let Ok(mut statement) = self.conn.prepare(
            "SELECT s.id, s.kind, s.label, s.last_ok_at, \
             (SELECT COUNT(*) FROM tracks t WHERE t.source_id = s.id), \
             (SELECT COUNT(*) FROM tracks t WHERE t.source_id = s.id AND t.status = 'ready') \
             FROM sources s ORDER BY s.added_at, s.id",
        ) {
            if let Ok(rows) = statement.query_map([], |row| {
                Ok(LocalSourceInfo {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    label: row.get(2)?,
                    last_ok_at: row.get(3)?,
                    track_count: row.get(4)?,
                    ready_count: row.get(5)?,
                })
            }) {
                for source in rows.flatten() {
                    sources.push(source);
                }
            }
        }
        LocalListing { tracks, sources }
    }

    pub fn track(&self, id: &str) -> Option<LocalTrackRow> {
        let sql = format!("SELECT {TRACK_COLUMNS} FROM tracks WHERE id = ?1");
        self.conn
            .query_row(&sql, params![id], row_to_track_row)
            .ok()
    }

    /// A cached cover as a data URL, resolved through the catalog hash only. No path reaches
    /// the page.
    pub fn local_cover(&self, track_id: &str) -> Option<String> {
        let cover_hash: String = self
            .conn
            .query_row(
                "SELECT cover_hash FROM tracks WHERE id = ?1",
                params![track_id],
                |row| row.get(0),
            )
            .ok()?;
        if cover_hash.is_empty() {
            return None;
        }
        let dir = self.cache_dir.join("covers");
        let entries = fs::read_dir(dir).ok()?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.file_stem().and_then(|stem| stem.to_str()) != Some(cover_hash.as_str()) {
                continue;
            }
            let data = fs::read(&path).ok()?;
            let ext = path
                .extension()
                .and_then(|ext| ext.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let mime = match ext.as_str() {
                "png" => "image/png",
                "jpg" | "jpeg" => "image/jpeg",
                "gif" => "image/gif",
                "webp" => "image/webp",
                "bmp" => "image/bmp",
                "tiff" | "tif" => "image/tiff",
                _ => "application/octet-stream",
            };
            let encoded = base64::engine::general_purpose::STANDARD.encode(&data);
            return Some(format!("data:{mime};base64,{encoded}"));
        }
        None
    }

    fn source_tracks(&self, source_id: &str) -> Vec<LocalTrackRow> {
        let mut rows_out = Vec::new();
        let sql = format!("SELECT {TRACK_COLUMNS} FROM tracks WHERE source_id = ?1");
        if let Ok(mut statement) = self.conn.prepare(&sql) {
            if let Ok(rows) = statement.query_map(params![source_id], row_to_track_row) {
                for row in rows.flatten() {
                    rows_out.push(row);
                }
            }
        }
        rows_out
    }

    fn excluded_paths(&self, source_id: &str) -> HashSet<String> {
        let mut out = HashSet::new();
        if let Ok(mut statement) = self
            .conn
            .prepare("SELECT relative_path FROM excluded WHERE source_id = ?1")
        {
            if let Ok(rows) = statement.query_map(params![source_id], |row| row.get::<_, String>(0))
            {
                for path in rows.flatten() {
                    out.insert(path);
                }
            }
        }
        out
    }

    fn find_track_by_identity(&self, identity: &str) -> Option<String> {
        if identity.is_empty() {
            return None;
        }
        self.conn
            .query_row(
                "SELECT id FROM tracks WHERE identity_key = ?1 LIMIT 1",
                params![identity],
                |row| row.get(0),
            )
            .ok()
    }

    fn mark_source_missing(&self, source_id: &str, reason: &str) -> usize {
        self.conn
            .execute(
                "UPDATE tracks SET status = 'missing', reason = ?2, updated_at = ?3 \
                 WHERE source_id = ?1",
                params![source_id, reason, now_ms()],
            )
            .unwrap_or(0)
    }

    fn mark_tracks_missing_where(
        &self,
        source_id: &str,
        relative_path: Option<&str>,
        reason: &str,
    ) -> usize {
        match relative_path {
            Some(relative_path) => self
                .conn
                .execute(
                    "UPDATE tracks SET status = 'missing', reason = ?3, updated_at = ?4 \
                     WHERE source_id = ?1 AND relative_path = ?2",
                    params![source_id, relative_path, reason, now_ms()],
                )
                .unwrap_or(0),
            None => self.mark_source_missing(source_id, reason),
        }
    }

    fn insert_track(&self, track: &TrackInsert<'_>) {
        let _ = self.conn.execute(
            "INSERT INTO tracks (id, source_id, relative_path, title, artist, album, \
             album_artist, track_number, disc_number, year, duration_ms, suffix, bytes, \
             mtime_ms, content_key, cover_hash, status, reason, added_at, updated_at, \
             identity_key) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, \
             ?17, ?18, ?19, ?20, ?21)",
            params![
                track.id,
                track.source_id,
                track.relative_path,
                track.title,
                track.artist,
                track.album,
                track.album_artist,
                track.track_number,
                track.disc_number,
                track.year,
                track.duration_ms,
                track.suffix,
                track.bytes,
                track.mtime_ms,
                track.content_key,
                track.cover_hash,
                track.status,
                track.reason,
                track.added_at,
                track.updated_at,
                track.identity_key,
            ],
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn update_track_probed(
        &self,
        id: &str,
        probed: &Probe,
        suffix: &str,
        bytes: i64,
        mtime_ms: i64,
        identity: &str,
        content_key: &str,
        cover_hash: &str,
    ) {
        let _ = self.conn.execute(
            "UPDATE tracks SET title = ?2, artist = ?3, album = ?4, album_artist = ?5, \
             track_number = ?6, disc_number = ?7, year = ?8, duration_ms = ?9, suffix = ?10, \
             bytes = ?11, mtime_ms = ?12, content_key = ?13, cover_hash = ?14, status = ?15, \
             reason = ?16, identity_key = ?17, updated_at = ?18 WHERE id = ?1",
            params![
                id,
                &probed.tags.title,
                &probed.tags.artist,
                &probed.tags.album,
                &probed.tags.album_artist,
                probed.tags.track_number,
                probed.tags.disc_number,
                probed.tags.year,
                probed.duration_ms,
                suffix,
                bytes,
                mtime_ms,
                content_key,
                cover_hash,
                &probed.status,
                &probed.reason,
                identity,
                now_ms(),
            ],
        );
    }
}

/* ---- catalogue commands: picker-fed add, refresh and removal ----------------------- */

pub fn local_available() -> bool {
    crate::local_picker::available()
}

pub fn platform_name() -> &'static str {
    crate::local_picker::platform_name()
}

/// The command layer's handle on the SQLite catalogue. The store is opened lazily on the first
/// command that needs it, under the app's data folder; no picker work happens here.
pub struct LocalState {
    store: Mutex<Option<LocalStore>>,
    fresh: Mutex<bool>,
    /// Source id to the path whose security scope this process has open. Reusing a scope
    /// across commands keeps iOS from resolving and starting the same bookmark on every call.
    scopes: Mutex<HashMap<String, String>>,
}

impl LocalState {
    pub fn new() -> LocalState {
        LocalState {
            store: Mutex::new(None),
            fresh: Mutex::new(false),
            scopes: Mutex::new(HashMap::new()),
        }
    }
}

impl Drop for LocalState {
    fn drop(&mut self) {
        if let Ok(mut held) = self.scopes.lock() {
            for path in held.drain().map(|(_, path)| path) {
                crate::folders::stop_scope(Path::new(&path));
            }
        }
    }
}

/// Wraps the platform scopes with this process's opened-scope table. The tests drive
/// [`LocalCatalog`] with their own [`ScopeAccess`], so this wrapper lives only in commands.
struct StateScopes<'a> {
    held: &'a Mutex<HashMap<String, String>>,
    platform: Box<dyn ScopeAccess>,
}

impl ScopeAccess for StateScopes<'_> {
    fn open(&self, source: &SourceRecord) -> Result<OpenedSource, String> {
        let existing = self
            .held
            .lock()
            .ok()
            .and_then(|held| held.get(&source.id).cloned());
        if let Some(path) = existing {
            let candidate = PathBuf::from(&path);
            let exists = match source.kind {
                SourceKind::File => candidate.is_file(),
                SourceKind::Folder => candidate.is_dir(),
            };
            if exists {
                return Ok(OpenedSource {
                    path: candidate,
                    bookmark: None,
                });
            }
            if let Ok(mut held) = self.held.lock() {
                held.remove(&source.id);
            }
            crate::folders::stop_scope(&candidate);
        }
        let opened = self.platform.open(source)?;
        if let Ok(mut held) = self.held.lock() {
            held.insert(
                source.id.clone(),
                opened.path.to_string_lossy().into_owned(),
            );
        }
        Ok(opened)
    }

    fn release(&self, source: &SourceRecord) {
        let path = self
            .held
            .lock()
            .ok()
            .and_then(|mut held| held.remove(&source.id));
        if let Some(path) = path {
            crate::folders::stop_scope(Path::new(&path));
        } else {
            self.platform.release(source);
        }
    }
}

/// The pure catalogue workflow: a picker hands in Rust-private locations, the workflow adds
/// sources, opens security scopes, refreshes through [`FileIo`], and returns only counts and
/// display metadata. Tests drive this with a fake picker, I/O and scope layer.
pub struct LocalCatalog<'a> {
    pub store: &'a mut LocalStore,
    io: &'a dyn FileIo,
    scopes: &'a dyn ScopeAccess,
    opened: HashSet<String>,
}

impl<'a> LocalCatalog<'a> {
    pub fn new(
        store: &'a mut LocalStore,
        io: &'a dyn FileIo,
        scopes: &'a dyn ScopeAccess,
    ) -> LocalCatalog<'a> {
        LocalCatalog {
            store,
            io,
            scopes,
            opened: HashSet::new(),
        }
    }

    fn open_scope(&mut self, source_id: &str) -> bool {
        if self.opened.contains(source_id) {
            return true;
        }
        let Some(source) = self.store.source(source_id) else {
            return false;
        };
        match self.scopes.open(&source) {
            Ok(OpenedSource { path, bookmark }) => {
                let path_text = path.to_string_lossy().into_owned();
                self.store
                    .set_source_location(source_id, Some(&path_text), bookmark.as_deref());
                self.opened.insert(source_id.to_string());
                true
            }
            Err(_) => false,
        }
    }

    pub fn open_all(&mut self) {
        for id in self.store.source_ids() {
            let _ = self.open_scope(&id);
        }
    }

    fn refresh_source_opened(&mut self, source_id: &str) -> ReconcileReport {
        if self.store.source(source_id).is_none() {
            return ReconcileReport::default();
        }
        let _ = self.open_scope(source_id);
        self.store.refresh_source(source_id, self.io)
    }

    /// Add picked files (already returned by the picker) to the catalogue.
    pub fn add_picked_files(
        &mut self,
        picked: Option<Vec<PickedLocation>>,
    ) -> Result<AddResult, String> {
        let Some(locations) = picked else {
            return Ok(AddResult {
                cancelled: true,
                ..AddResult::default()
            });
        };
        let mut result = AddResult::default();
        for location in locations {
            if !is_audio_name(&location.label) {
                result.skipped += 1;
                result
                    .errors
                    .push("Skipped an item that is not an audio file.".to_string());
                continue;
            }
            let source = self.store.add_file_source(SourceDescriptor {
                kind: SourceKind::File,
                label: location.label,
                path: location.path,
                bookmark: location.bookmark,
                identity: location.identity,
            });
            let report = self.refresh_source_opened(&source.source_id);
            result.added += report.added;
            if report.added == 0 {
                result.skipped += 1;
            }
            if report.missing > 0 {
                result.errors.push(SOURCE_MISSING_REASON.to_string());
            }
        }
        Ok(result)
    }

    pub fn add_files(&mut self, picker: &dyn Picker) -> Result<AddResult, String> {
        let picked = picker.pick_files()?;
        self.add_picked_files(picked)
    }

    /// Add one picked folder (already returned by the picker) and its nested tracks.
    pub fn add_picked_folder(
        &mut self,
        picked: Option<PickedLocation>,
    ) -> Result<AddResult, String> {
        let Some(location) = picked else {
            return Ok(AddResult {
                cancelled: true,
                ..AddResult::default()
            });
        };
        let source = self.store.add_folder_source(SourceDescriptor {
            kind: SourceKind::Folder,
            label: location.label,
            path: location.path,
            bookmark: location.bookmark,
            identity: location.identity,
        });
        let report = self.refresh_source_opened(&source.source_id);
        let mut result = AddResult {
            added: report.added,
            ..AddResult::default()
        };
        if source.reused {
            result.skipped += 1;
        }
        if report.missing > 0 {
            result.errors.push(SOURCE_MISSING_REASON.to_string());
        }
        Ok(result)
    }

    pub fn add_folder(&mut self, picker: &dyn Picker) -> Result<AddResult, String> {
        let picked = picker.pick_folder()?.map(Some).unwrap_or(None);
        self.add_picked_folder(picked)
    }

    /// Resolve one track for playback or upload: open its source's scope, materialise a cloud
    /// placeholder and re-probe it, and refuse a track that is missing or unreadable.
    pub fn resolve_track(&mut self, track_id: &str) -> Result<LocalTrackRow, String> {
        let Some(row) = self.store.track(track_id) else {
            return Err("That track is no longer in the library.".to_string());
        };
        if row.status == "missing" || row.status == "unreadable" {
            return Err(if row.reason.is_empty() {
                TRACK_MISSING_REASON.to_string()
            } else {
                row.reason.clone()
            });
        }
        if !self.open_scope(&row.source_id) {
            return Err(SOURCE_MISSING_REASON.to_string());
        }
        let Some(source) = self.store.source(&row.source_id) else {
            return Err(SOURCE_MISSING_REASON.to_string());
        };
        if row.status == "cloud" {
            let ready = self
                .store
                .materialize_for_action(track_id, self.io)
                .map_err(|error| {
                    if error.is_empty() {
                        CLOUD_REASON.to_string()
                    } else {
                        error
                    }
                })?;
            if ready.status == "ready" {
                return Ok(ready);
            }
            return Err(if ready.reason.is_empty() {
                TRACK_MISSING_REASON.to_string()
            } else {
                ready.reason
            });
        }
        if self.io.stat(&source, &row.relative_path).is_err() {
            let _ = self.store.mark_tracks_missing_where(
                &row.source_id,
                Some(&row.relative_path),
                TRACK_MISSING_REASON,
            );
            return Err(TRACK_MISSING_REASON.to_string());
        }
        Ok(row)
    }

    /// Read one track's original bytes for upload. Validation happens before the read so an
    /// unsupported or oversized file never crosses the bridge; cloud placeholders are
    /// materialised and re-probed by [`resolve_track`](Self::resolve_track).
    pub fn upload_file(&mut self, track_id: &str) -> Result<(String, Vec<u8>), String> {
        if !safe_track_id(track_id) {
            return Err(TRACK_MISSING_REASON.to_string());
        }
        let row = self.resolve_track(track_id)?;
        let name = Path::new(&row.relative_path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or(&row.relative_path)
            .to_string();
        if !is_audio_name(&name) {
            return Err("imports take one audio file at a time (aiff, aac, aif, alac, flac, m4a, mp3, ogg, opus, wav, webm, wma) up to 20 MB — not folders, zips or multiple files".to_string());
        }
        let Some(source) = self.store.source(&row.source_id) else {
            return Err(SOURCE_MISSING_REASON.to_string());
        };
        let stat = self
            .io
            .stat(&source, &row.relative_path)
            .map_err(|_| TRACK_MISSING_REASON.to_string())?;
        if stat.bytes <= 0 {
            return Err("that file is empty".to_string());
        }
        if stat.bytes as usize > crate::local_upload::MAX_IMPORT_BYTES {
            return Err(format!(
                "that file is {:.1} MB; imports are limited to 20 MB",
                stat.bytes as f64 / (1024.0 * 1024.0)
            ));
        }
        let bytes = self
            .io
            .read(&source, &row.relative_path)
            .map_err(|_| TRACK_MISSING_REASON.to_string())?;
        if bytes.is_empty() {
            return Err("that file is empty".to_string());
        }
        if bytes.len() > crate::local_upload::MAX_IMPORT_BYTES {
            return Err(format!(
                "that file is {:.1} MB; imports are limited to 20 MB",
                bytes.len() as f64 / (1024.0 * 1024.0)
            ));
        }
        Ok((name, bytes))
    }

    /// Open every source's scope and rescan it. Outside additions, deletions and changed files
    /// are reflected in the returned listing.
    pub fn refresh(&mut self) -> LocalListing {
        for id in self.store.source_ids() {
            let _ = self.refresh_source_opened(&id);
        }
        self.store.list()
    }

    /// Remove one track reference. The file on disk is never touched; a file source is
    /// forgotten and its scope released, while a folder source keeps an exclusion.
    pub fn remove_track(&mut self, track_id: &str) -> LocalListing {
        if let Some(row) = self.store.track(track_id) {
            let source = self.store.source(&row.source_id);
            if self.store.remove_track(track_id) {
                if let Some(source) = source {
                    if source.kind == SourceKind::File {
                        self.scopes.release(&source);
                        self.opened.remove(&source.id);
                    }
                }
            }
        }
        self.store.list()
    }

    /// Forget one source, its tracks, exclusions and reference; release its scope.
    pub fn remove_source(&mut self, source_id: &str) -> LocalListing {
        if let Some(source) = self.store.source(source_id) {
            if self.store.remove_source(source_id) {
                self.scopes.release(&source);
                self.opened.remove(source_id);
            }
        }
        self.store.list()
    }
}

/* ---- loopback serving for local tracks --------------------------------------------- */

/// A local track's HTTP answer before the loopback listener frames it onto a socket. The
/// listener owns the response writer; this shape is what the catalogue tests inspect.
#[derive(Debug)]
pub(crate) struct LocalReply {
    pub status: u16,
    pub reason: &'static str,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    /// Set for HEAD answers, where the writer sends Content-Type and Content-Length for a body
    /// it does not send.
    pub describe: Option<(String, u64)>,
}

impl LocalReply {
    fn empty(status: u16, reason: &'static str) -> LocalReply {
        LocalReply {
            status,
            reason,
            headers: Vec::new(),
            body: Vec::new(),
            describe: None,
        }
    }
}

/// Serve one local track request from the catalogue and file seam. The track id comes from a
/// URL path, so it is validated before any lookup; bytes are read through [`FileIo`] and the
/// page never learns a filesystem path.
pub(crate) fn local_reply(
    store: &mut LocalStore,
    io: &dyn FileIo,
    scopes: &dyn ScopeAccess,
    track_id: &str,
    method: &str,
    range: Option<&str>,
) -> LocalReply {
    if method != "GET" && method != "HEAD" {
        return LocalReply::empty(405, "Method Not Allowed");
    }
    if !safe_track_id(track_id) {
        return LocalReply::empty(404, "Not Found");
    }
    let Some(row) = store.track(track_id) else {
        return LocalReply::empty(404, "Not Found");
    };
    if row.status != "ready" {
        return LocalReply::empty(404, "Not Found");
    }
    let Some(source) = store.source(&row.source_id) else {
        return LocalReply::empty(404, "Not Found");
    };
    let opened = match scopes.open(&source) {
        Ok(opened) => opened,
        Err(_) => return LocalReply::empty(404, "Not Found"),
    };
    let path_text = opened.path.to_string_lossy().into_owned();
    store.set_source_location(&source.id, Some(&path_text), opened.bookmark.as_deref());
    let source = store.source(&source.id).unwrap_or(source);
    let Ok(stat) = io.stat(&source, &row.relative_path) else {
        return LocalReply::empty(404, "Not Found");
    };
    let size = stat.bytes.max(0) as u64;
    let content_type = crate::keep::audio_content_type(&row.suffix);
    match crate::keep::parse_range(range, size) {
        crate::keep::Wanted::Impossible => LocalReply {
            status: 416,
            reason: "Range Not Satisfiable",
            headers: vec![("Content-Range".into(), format!("bytes */{size}"))],
            body: Vec::new(),
            describe: None,
        },
        crate::keep::Wanted::Whole => {
            if method == "HEAD" {
                return LocalReply {
                    status: 200,
                    reason: "OK",
                    headers: Vec::new(),
                    body: Vec::new(),
                    describe: Some((content_type, size)),
                };
            }
            let Ok(body) = io.read(&source, &row.relative_path) else {
                return LocalReply::empty(404, "Not Found");
            };
            LocalReply {
                status: 200,
                reason: "OK",
                headers: vec![
                    ("Content-Type".into(), content_type),
                    ("Content-Length".into(), size.to_string()),
                    ("Accept-Ranges".into(), "bytes".into()),
                ],
                body,
                describe: None,
            }
        }
        crate::keep::Wanted::Part { start, end } => {
            let length = end - start + 1;
            if method == "HEAD" {
                return LocalReply {
                    status: 206,
                    reason: "Partial Content",
                    headers: vec![(
                        "Content-Range".into(),
                        format!("bytes {start}-{end}/{size}"),
                    )],
                    body: Vec::new(),
                    describe: Some((content_type, length)),
                };
            }
            let Ok(body) = io.read_range(&source, &row.relative_path, start, length) else {
                return LocalReply::empty(404, "Not Found");
            };
            LocalReply {
                status: 206,
                reason: "Partial Content",
                headers: vec![
                    ("Content-Type".into(), content_type),
                    (
                        "Content-Range".into(),
                        format!("bytes {start}-{end}/{size}"),
                    ),
                    ("Content-Length".into(), length.to_string()),
                    ("Accept-Ranges".into(), "bytes".into()),
                ],
                body,
                describe: None,
            }
        }
    }
}

/// The listener's entry point for `/local/<trackId>` requests. The catalogue opens lazily and
/// the same process-wide scope table the commands use is reused, so range requests do not
/// re-open a bookmark or security scope.
pub(crate) fn serve_local_request(
    app: &AppHandle,
    track_id: &str,
    method: &str,
    range: Option<&str>,
) -> LocalReply {
    if !safe_track_id(track_id) {
        return LocalReply::empty(404, "Not Found");
    }
    let Some(state) = app.try_state::<LocalState>() else {
        return LocalReply::empty(404, "Not Found");
    };
    let Ok(mut guard) = ensure_store(&state, app) else {
        return LocalReply::empty(404, "Not Found");
    };
    let Some(store) = guard.as_mut() else {
        return LocalReply::empty(404, "Not Found");
    };
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    local_reply(store, &*io, &scopes, track_id, method, range)
}

fn ensure_store<'a>(
    state: &'a LocalState,
    app: &AppHandle,
) -> Result<std::sync::MutexGuard<'a, Option<LocalStore>>, Failure> {
    let mut guard = state
        .store
        .lock()
        .map_err(|_| Failure::config("The local library is busy."))?;
    if guard.is_none() {
        let data = app
            .path()
            .app_data_dir()
            .map_err(|_| Failure::config("The app has no data folder."))?;
        let cache = app
            .path()
            .app_cache_dir()
            .map_err(|_| Failure::config("The app has no cache folder."))?;
        let store = LocalStore::open(
            &data.join("local-library.sqlite"),
            &cache.join("local-library"),
        )
        .map_err(Failure::config)?;
        *guard = Some(store);
    }
    Ok(guard)
}

#[tauri::command]
pub fn local_status() -> LocalStatus {
    LocalStatus {
        available: local_available(),
        platform: platform_name().to_string(),
    }
}

#[tauri::command]
pub async fn local_list(
    app: AppHandle,
    state: State<'_, LocalState>,
) -> Result<LocalListing, Failure> {
    let mut guard = ensure_store(&state, &app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    let mut catalog = LocalCatalog::new(store, &*io, &scopes);
    let first = {
        let mut fresh = state
            .fresh
            .lock()
            .map_err(|_| Failure::config("The local library is busy."))?;
        let first = !*fresh;
        *fresh = true;
        first
    };
    if first {
        Ok(catalog.refresh())
    } else {
        catalog.open_all();
        Ok(catalog.store.list())
    }
}

#[tauri::command]
pub async fn local_refresh(
    app: AppHandle,
    state: State<'_, LocalState>,
) -> Result<LocalListing, Failure> {
    let mut guard = ensure_store(&state, &app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    let mut catalog = LocalCatalog::new(store, &*io, &scopes);
    let listing = catalog.refresh();
    if let Ok(mut fresh) = state.fresh.lock() {
        *fresh = true;
    }
    Ok(listing)
}

#[tauri::command]
pub async fn local_add_files(
    app: AppHandle,
    state: State<'_, LocalState>,
) -> Result<AddResult, Failure> {
    let picker = crate::local_picker::platform_picker(&app)
        .map_err(|_| Failure::config(crate::local_picker::PICKER_UNAVAILABLE))?;
    let picked = tauri::async_runtime::spawn_blocking(move || picker.pick_files())
        .await
        .map_err(|_| Failure::config("The picker stopped."))?
        .map_err(Failure::config)?;
    let mut guard = ensure_store(&state, &app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    let mut catalog = LocalCatalog::new(store, &*io, &scopes);
    catalog.add_picked_files(picked).map_err(Failure::config)
}

#[tauri::command]
pub async fn local_add_folder(
    app: AppHandle,
    state: State<'_, LocalState>,
) -> Result<AddResult, Failure> {
    let picker = crate::local_picker::platform_picker(&app)
        .map_err(|_| Failure::config(crate::local_picker::PICKER_UNAVAILABLE))?;
    let picked = tauri::async_runtime::spawn_blocking(move || picker.pick_folder())
        .await
        .map_err(|_| Failure::config("The picker stopped."))?
        .map_err(Failure::config)?;
    let mut guard = ensure_store(&state, &app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    let mut catalog = LocalCatalog::new(store, &*io, &scopes);
    catalog.add_picked_folder(picked).map_err(Failure::config)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn local_remove(
    app: AppHandle,
    state: State<'_, LocalState>,
    track_id: String,
) -> Result<LocalListing, Failure> {
    let mut guard = ensure_store(&state, &app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    let mut catalog = LocalCatalog::new(store, &*io, &scopes);
    Ok(catalog.remove_track(&track_id))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn local_remove_source(
    app: AppHandle,
    state: State<'_, LocalState>,
    source_id: String,
) -> Result<LocalListing, Failure> {
    let mut guard = ensure_store(&state, &app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    let mut catalog = LocalCatalog::new(store, &*io, &scopes);
    Ok(catalog.remove_source(&source_id))
}

/// A loopback capability URL for one local track, or the reason it cannot be played. Cloud
/// placeholders are materialised and re-probed here; the page receives only the loopback URL.
#[tauri::command(rename_all = "camelCase")]
pub async fn local_source(
    app: AppHandle,
    state: State<'_, LocalState>,
    track_id: String,
) -> Result<String, Failure> {
    local_source_url(&app, &state, &track_id)
}

/// Resolve one local-library track to its loopback address, materialising cloud placeholders
/// here. Shared by the page's `local_source` and native playback.
pub(crate) fn local_source_url(
    app: &AppHandle,
    state: &LocalState,
    track_id: &str,
) -> Result<String, Failure> {
    if !safe_track_id(track_id) {
        return Err(Failure::config(TRACK_MISSING_REASON));
    }
    let mut guard = ensure_store(state, app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    let io = crate::local_picker::platform_io();
    let scopes = StateScopes {
        held: &state.scopes,
        platform: crate::local_picker::platform_scopes(),
    };
    let mut catalog = LocalCatalog::new(store, &*io, &scopes);
    catalog.resolve_track(track_id).map_err(Failure::config)?;
    crate::keep::local_url(app, &format!("local/{track_id}"))
        .ok_or_else(|| Failure::config("The local player is unavailable."))
}

/// The cached cover for one local track as a data URL, or `None` when it has none. The cache is
/// resolved by cover hash only; no path crosses IPC.
#[tauri::command(rename_all = "camelCase")]
pub async fn local_cover(
    app: AppHandle,
    state: State<'_, LocalState>,
    track_id: String,
) -> Result<Option<String>, Failure> {
    if !safe_track_id(&track_id) {
        return Ok(None);
    }
    let mut guard = ensure_store(&state, &app)?;
    let store = guard
        .as_mut()
        .ok_or_else(|| Failure::config("The local library is unavailable."))?;
    Ok(store.local_cover(&track_id))
}

/// The same lookup for Rust callers (native Now Playing artwork): quiet and fallible-free.
pub(crate) fn local_cover_value(
    app: &AppHandle,
    state: &LocalState,
    track_id: &str,
) -> Option<String> {
    if !safe_track_id(track_id) {
        return None;
    }
    let mut guard = ensure_store(state, app).ok()?;
    let store = guard.as_mut()?;
    store.local_cover(track_id)
}

/// Upload one selected local file to the bound account through `uploadHardlyImport`. Only the
/// account id and local track id arrive from the page; the origin and credential live in the
/// binding and vault, and the reader never receives bytes from disk directly.
#[tauri::command(rename_all = "camelCase")]
pub async fn local_upload(
    app: AppHandle,
    state: State<'_, LocalState>,
    registry: State<'_, crate::subsonic::Registry>,
    vault: State<'_, crate::accounts::Vault>,
    account_id: String,
    track_id: String,
) -> Result<crate::local_upload::ImportResult, Failure> {
    if !safe_track_id(&track_id) {
        return Err(Failure::config(TRACK_MISSING_REASON));
    }
    let bound = registry
        .bound(&account_id)
        .ok_or_else(|| Failure::config("That account is not connected"))?;
    let secret = vault
        .get(&account_id)
        .ok_or_else(|| Failure::config("The keychain has no password for that account"))?;
    let (name, bytes) = {
        let mut guard = ensure_store(&state, &app)?;
        let store = guard
            .as_mut()
            .ok_or_else(|| Failure::config("The local library is unavailable."))?;
        let io = crate::local_picker::platform_io();
        let scopes = StateScopes {
            held: &state.scopes,
            platform: crate::local_picker::platform_scopes(),
        };
        let mut catalog = LocalCatalog::new(store, &*io, &scopes);
        catalog.upload_file(&track_id).map_err(Failure::config)?
    };
    crate::local_upload::upload_bytes(&bound, &secret, &name, &bytes).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashSet;
    use std::fs;
    use std::path::{Path, PathBuf};

    const PNG_1X1: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    struct Scratch {
        dir: PathBuf,
    }

    impl Scratch {
        fn new() -> Scratch {
            let mut bytes = [0u8; 8];
            getrandom::fill(&mut bytes).expect("random");
            let mut name = String::from("hl-local-test-");
            for byte in bytes {
                name.push_str(&format!("{byte:02x}"));
            }
            let dir = std::env::temp_dir().join(name);
            fs::create_dir_all(&dir).expect("scratch");
            Scratch { dir }
        }

        fn db(&self) -> PathBuf {
            self.dir.join("state").join("local-library.sqlite")
        }

        fn cache(&self) -> PathBuf {
            self.dir.join("cache")
        }

        fn store(&self) -> LocalStore {
            LocalStore::open(&self.db(), &self.cache()).expect("open store")
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn write(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("parent");
        }
        fs::write(path, bytes).expect("write");
    }

    fn canonical_text(path: &Path) -> String {
        fs::canonicalize(path)
            .expect("canonical")
            .to_string_lossy()
            .into_owned()
    }

    fn file_desc(path: &Path) -> SourceDescriptor {
        let canon = fs::canonicalize(path).expect("canonical");
        SourceDescriptor {
            kind: SourceKind::File,
            label: canon
                .file_name()
                .expect("name")
                .to_string_lossy()
                .into_owned(),
            path: Some(canon.to_string_lossy().into_owned()),
            bookmark: None,
            identity: canon.to_string_lossy().into_owned(),
        }
    }

    fn folder_desc(path: &Path) -> SourceDescriptor {
        let canon = fs::canonicalize(path).expect("canonical");
        SourceDescriptor {
            kind: SourceKind::Folder,
            label: canon
                .file_name()
                .expect("name")
                .to_string_lossy()
                .into_owned(),
            path: Some(canon.to_string_lossy().into_owned()),
            bookmark: None,
            identity: canon.to_string_lossy().into_owned(),
        }
    }

    #[derive(Default)]
    struct FakeIo {
        cloud: RefCell<HashSet<PathBuf>>,
        materialize_fail: RefCell<HashSet<PathBuf>>,
        resolve_fail: RefCell<HashSet<String>>,
        probes: RefCell<Vec<PathBuf>>,
        range_reads: RefCell<usize>,
        materialized: RefCell<Vec<PathBuf>>,
    }

    impl FakeIo {
        fn mark_cloud(&self, path: &Path) {
            self.cloud
                .borrow_mut()
                .insert(fs::canonicalize(path).expect("canonical"));
        }

        fn fail_materialize(&self, path: &Path) {
            self.materialize_fail
                .borrow_mut()
                .insert(fs::canonicalize(path).expect("canonical"));
        }

        fn probe_count(&self) -> usize {
            self.probes.borrow().len()
        }

        fn range_count(&self) -> usize {
            *self.range_reads.borrow()
        }
    }

    fn real_path(source: &SourceRecord, relative_path: &str) -> PathBuf {
        match source.kind {
            SourceKind::File => PathBuf::from(source.path.as_deref().expect("path")),
            SourceKind::Folder => {
                let root = PathBuf::from(source.path.as_deref().expect("path"));
                let safe = validate_relative_path(relative_path).expect("safe path");
                root.join(safe)
            }
        }
    }

    impl FileIo for FakeIo {
        fn resolve_source(&self, source: &SourceRecord) -> Result<(), String> {
            if self.resolve_fail.borrow().contains(&source.id) {
                return Err(SOURCE_MISSING_REASON.to_string());
            }
            StdIo.resolve_source(source)
        }

        fn list_folder(&self, source: &SourceRecord) -> Result<Vec<String>, String> {
            StdIo.list_folder(source)
        }

        fn stat(&self, source: &SourceRecord, relative_path: &str) -> Result<FileStat, String> {
            StdIo.stat(source, relative_path)
        }

        fn read(&self, source: &SourceRecord, relative_path: &str) -> Result<Vec<u8>, String> {
            let path = real_path(source, relative_path);
            self.probes.borrow_mut().push(path);
            StdIo.read(source, relative_path)
        }

        fn read_range(
            &self,
            source: &SourceRecord,
            relative_path: &str,
            offset: u64,
            length: u64,
        ) -> Result<Vec<u8>, String> {
            *self.range_reads.borrow_mut() += 1;
            StdIo.read_range(source, relative_path, offset, length)
        }

        fn identity(&self, source: &SourceRecord, relative_path: &str) -> Result<String, String> {
            StdIo.identity(source, relative_path)
        }

        fn is_cloud_placeholder(&self, source: &SourceRecord, relative_path: &str) -> bool {
            let path = real_path(source, relative_path);
            fs::canonicalize(path)
                .map(|path| self.cloud.borrow().contains(&path))
                .unwrap_or(false)
        }

        fn materialize(&self, source: &SourceRecord, relative_path: &str) -> Result<(), String> {
            let path = fs::canonicalize(real_path(source, relative_path))
                .map_err(|_| TRACK_MISSING_REASON.to_string())?;
            self.materialized.borrow_mut().push(path.clone());
            if self.materialize_fail.borrow().contains(&path) {
                return Err("That file could not be downloaded.".to_string());
            }
            self.cloud.borrow_mut().remove(&path);
            Ok(())
        }

        fn read_path(&self, path: &Path) -> Result<Vec<u8>, String> {
            StdIo.read_path(path)
        }
    }

    fn syncsafe(n: usize) -> [u8; 4] {
        [
            ((n >> 21) & 0x7f) as u8,
            ((n >> 14) & 0x7f) as u8,
            ((n >> 7) & 0x7f) as u8,
            (n & 0x7f) as u8,
        ]
    }

    fn id3_frame(id: &str, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(id.as_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(payload);
        out
    }

    fn text_frame(id: &str, text: &str) -> Vec<u8> {
        let mut payload = vec![0u8];
        payload.extend_from_slice(text.as_bytes());
        id3_frame(id, &payload)
    }

    fn apic_frame(png: &[u8]) -> Vec<u8> {
        let mut payload = vec![0u8];
        payload.extend_from_slice(b"image/png\0");
        payload.push(3);
        payload.push(0);
        payload.extend_from_slice(png);
        id3_frame("APIC", &payload)
    }

    fn png_bytes() -> Vec<u8> {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(PNG_1X1)
            .expect("png")
    }

    fn tagged_mp3() -> Vec<u8> {
        let png = png_bytes();
        let body: Vec<u8> = [
            text_frame("TIT2", "Fixture Title"),
            text_frame("TPE1", "Fixture Artist"),
            text_frame("TALB", "Fixture Album"),
            text_frame("TPE2", "Fixture Album Artist"),
            text_frame("TRCK", "3"),
            text_frame("TPOS", "2"),
            text_frame("TYER", "2001"),
            apic_frame(&png),
        ]
        .concat();
        let mut out = Vec::new();
        out.extend_from_slice(b"ID3");
        out.extend_from_slice(&[0x03, 0x00, 0x00]);
        out.extend_from_slice(&syncsafe(body.len()));
        out.extend_from_slice(&body);
        let mut frame = vec![0u8; 417];
        frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
        for _ in 0..8 {
            out.extend_from_slice(&frame);
        }
        out
    }

    fn tiny_audio(seed: u8, len: usize) -> Vec<u8> {
        let mut data = vec![seed; len];
        data[0..4.min(len)].copy_from_slice(b"RIFF");
        data
    }

    fn only_track(store: &LocalStore) -> LocalTrack {
        let listing = store.list();
        assert_eq!(listing.tracks.len(), 1, "{:?}", listing.tracks);
        listing.tracks.into_iter().next().expect("one track")
    }

    #[test]
    fn schema_create_reopen_keeps_rows_and_ids() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        write(&music.join("one.wav"), &tiny_audio(1, 2048));
        write(&music.join("two.wav"), &tiny_audio(2, 2048));
        let io = FakeIo::default();
        let mut store = scratch.store();
        let added = store.add_folder_source(folder_desc(&music));
        assert!(!added.reused);
        let report = store.refresh_source(&added.source_id, &io);
        assert_eq!(report.added, 2, "{report:?}");
        let before = store.list();
        assert_eq!(before.tracks.len(), 2);
        assert_eq!(before.sources.len(), 1);
        assert!(before
            .tracks
            .iter()
            .all(|track| track.id.starts_with("ll:")));
        let ids: Vec<String> = before.tracks.iter().map(|track| track.id.clone()).collect();

        // Pragmas and gathered schema details are visible while the store is open.
        let fk: i64 = store
            .conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("fk pragma");
        assert_eq!(fk, 1);
        let mode: String = store
            .conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("journal pragma");
        assert_eq!(mode.to_lowercase(), "delete");
        let default_status: String = store
            .conn
            .query_row(
                "SELECT dflt_value FROM pragma_table_info('tracks') WHERE name='status'",
                [],
                |row| row.get(0),
            )
            .expect("status default");
        assert!(default_status.contains("ready"), "{default_status}");
        drop(store);
        assert!(!scratch.db().with_extension("sqlite-wal").exists());
        assert!(!scratch.db().with_extension("sqlite-shm").exists());

        let mut reopened = LocalStore::open(&scratch.db(), &scratch.cache()).expect("reopen");
        let after = reopened.list();
        assert_eq!(after.tracks.len(), 2);
        let ids_after: Vec<String> = after.tracks.iter().map(|track| track.id.clone()).collect();
        assert_eq!(ids_after, ids);
        let report = reopened.refresh_source(&before.sources[0].id, &io);
        assert_eq!(report.unchanged, 2, "{report:?}");
        let ids_refreshed: Vec<String> = reopened
            .list()
            .tracks
            .iter()
            .map(|track| track.id.clone())
            .collect();
        assert_eq!(ids_refreshed, ids);
    }

    #[test]
    fn file_sources_collapse_by_identity_and_mint_stable_tracks() {
        let scratch = Scratch::new();
        let first = scratch.dir.join("First.wav");
        let second = scratch.dir.join("Second.wav");
        write(&first, &tiny_audio(1, 1024));
        write(&second, &tiny_audio(2, 1024));
        let io = FakeIo::default();
        let mut store = scratch.store();

        let one = store.add_file_source(file_desc(&first));
        let again = store.add_file_source(file_desc(&first));
        assert_eq!(again.source_id, one.source_id);
        assert!(again.reused);
        assert_eq!(store.list().sources.len(), 1);
        let two = store.add_file_source(file_desc(&second));
        assert_ne!(two.source_id, one.source_id);
        assert_eq!(store.list().sources.len(), 2);
        let report_one = store.refresh_source(&one.source_id, &io);
        let report_two = store.refresh_source(&two.source_id, &io);
        assert_eq!((report_one.added, report_two.added), (1, 1));
        let listing = store.list();
        assert_eq!(listing.tracks.len(), 2);
        assert_eq!(listing.sources.len(), 2);
        assert!(listing.sources.iter().all(|source| source.track_count == 1));
        let by_source: Vec<String> = listing
            .tracks
            .iter()
            .map(|track| track.source_id.clone())
            .collect();
        assert!(by_source.contains(&one.source_id));
        assert!(by_source.contains(&two.source_id));
        assert_eq!(io.probe_count(), 2);
        let ids: Vec<String> = listing
            .tracks
            .iter()
            .map(|track| track.id.clone())
            .collect();
        let again_report = store.refresh_source(&one.source_id, &io);
        assert_eq!(again_report.unchanged, 1, "{again_report:?}");
        assert_eq!(io.probe_count(), 2, "unchanged refresh must not re-probe");
        let again_ids: Vec<String> = store
            .list()
            .tracks
            .iter()
            .map(|track| track.id.clone())
            .collect();
        assert_eq!(again_ids, ids);
    }

    #[test]
    fn folder_scan_recursion_skips_hidden_non_audio_and_excluded() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        write(&music.join("a.wav"), &tiny_audio(1, 2048));
        write(&music.join("nested").join("b.wav"), &tiny_audio(2, 2048));
        write(&music.join(".hidden.wav"), &tiny_audio(3, 2048));
        write(&music.join(".secret").join("c.wav"), &tiny_audio(4, 2048));
        write(&music.join("notes.txt"), b"not audio");
        #[cfg(unix)]
        {
            let outside = scratch.dir.join("Outside.wav");
            write(&outside, &tiny_audio(5, 2048));
            std::os::unix::fs::symlink(&outside, music.join("escape.wav")).expect("symlink");
        }
        let io = FakeIo::default();
        let mut store = scratch.store();
        let folder = store.add_folder_source(folder_desc(&music));
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.added, 2, "{report:?}");
        let mut relative: Vec<String> = store
            .list()
            .tracks
            .iter()
            .map(|track| store.track(&track.id).expect("row").relative_path)
            .collect();
        relative.sort();
        assert_eq!(
            relative,
            vec!["a.wav".to_string(), "nested/b.wav".to_string()]
        );
        let b = store
            .list()
            .tracks
            .iter()
            .find(|track| track.title == "b" || track.title.contains('b'))
            .expect("nested b")
            .id
            .clone();
        let b_file = music.join("nested").join("b.wav");
        let b_bytes = fs::read(&b_file).expect("before");
        assert!(store.remove_track(&b));
        assert!(b_file.exists());
        assert_eq!(fs::read(&b_file).expect("after"), b_bytes);
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.added, 0, "{report:?}");
        assert!(store.list().tracks.iter().all(|track| track.id != b));
        let excluded: i64 = store
            .conn
            .query_row(
                "SELECT count(*) FROM excluded WHERE source_id=?1",
                [&folder.source_id],
                |row| row.get(0),
            )
            .expect("excluded count");
        assert_eq!(excluded, 1);

        // Re-picking the same folder clears exclusions and brings the file back.
        let again = store.add_folder_source(folder_desc(&music));
        assert!(again.reused);
        let excluded: i64 = store
            .conn
            .query_row(
                "SELECT count(*) FROM excluded WHERE source_id=?1",
                [&folder.source_id],
                |row| row.get(0),
            )
            .expect("excluded cleared");
        assert_eq!(excluded, 0);
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.added, 1, "{report:?}");
        assert_eq!(store.list().tracks.len(), 2);

        // New outside file, changed file keeps its id and re-probes, unchanged skips probing.
        let a = store
            .list()
            .tracks
            .iter()
            .find(|track| track.title == "a" || track.bytes == 2048)
            .expect("a track")
            .id
            .clone();
        let a_row_before = store.track(&a).expect("row");
        let a_path = music.join("a.wav");
        write(&a_path, &tiny_audio(9, 4096));
        write(&music.join("later.wav"), &tiny_audio(6, 2048));
        let probes_before = io.probe_count();
        let range_before = io.range_count();
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.added, 1, "{report:?}");
        assert_eq!(report.updated, 1, "{report:?}");
        let a_after = store.track(&a).expect("same id");
        assert_eq!(a_after.bytes, 4096);
        assert_eq!(a_after.relative_path, "a.wav");
        assert_eq!(store.list().tracks.len(), 3);
        assert!(io.probe_count() > probes_before);
        assert!(io.range_count() > range_before);
        let probes_now = io.probe_count();
        let range_now = io.range_count();
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.unchanged, 3, "{report:?}");
        assert_eq!(io.probe_count(), probes_now);
        assert_eq!(io.range_count(), range_now);

        // A vanished file loses its row; the others stay.
        fs::remove_file(&b_file).expect("delete");
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.removed, 1, "{report:?}");
        assert!(store.track(&b).is_none());
        assert!(store.track(&a).is_some());
    }

    #[test]
    fn overlapping_sources_dedupe_and_adopt_after_removal() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        let song = music.join("Song.wav");
        write(&song, &tiny_audio(1, 2048));
        let io = FakeIo::default();
        let mut store = scratch.store();
        let file = store.add_file_source(file_desc(&song));
        assert_eq!(store.refresh_source(&file.source_id, &io).added, 1);
        let original = only_track(&store);
        let folder = store.add_folder_source(folder_desc(&music));
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.added, 0, "{report:?}");
        assert_eq!(report.duplicates, 1, "{report:?}");
        let only = only_track(&store);
        assert_eq!(only.id, original.id);
        assert_eq!(only.source_id, file.source_id);
        assert_eq!(store.list().sources.len(), 2);

        let before = fs::read(&song).expect("before");
        assert!(store.remove_source(&file.source_id));
        assert!(store.list().tracks.is_empty());
        assert!(song.exists());
        assert_eq!(fs::read(&song).expect("still"), before);
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.added, 1, "{report:?}");
        let adopted = only_track(&store);
        assert_eq!(adopted.source_id, folder.source_id);
        assert_eq!(adopted.bytes, 2048);
        assert_eq!(fs::read(&song).expect("after"), before);
        let row = store.track(&adopted.id).expect("row");
        assert_eq!(row.relative_path, "Song.wav");
    }

    #[test]
    fn removal_forgets_only_catalog_references_and_never_files() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        let song = music.join("Song.wav");
        write(&song, &tiny_audio(4, 2048));
        let before_bytes = fs::read(&song).expect("bytes");
        let before_meta = fs::metadata(&song).expect("meta");
        let before_modified = before_meta.modified().expect("mtime");
        let io = FakeIo::default();
        let mut store = scratch.store();

        // Folder: remove_track writes an exclusion and keeps source + file.
        let folder = store.add_folder_source(folder_desc(&music));
        store.refresh_source(&folder.source_id, &io);
        let track = only_track(&store);
        assert!(store.remove_track(&track.id));
        assert!(store.track(&track.id).is_none());
        assert_eq!(store.list().sources.len(), 1);
        assert_eq!(store.list().sources[0].id, folder.source_id);
        assert_eq!(fs::read(&song).expect("bytes"), before_bytes);
        let after_meta = fs::metadata(&song).expect("meta");
        assert_eq!(after_meta.modified().expect("mtime"), before_modified);
        store.refresh_source(&folder.source_id, &io);
        assert!(store.list().tracks.is_empty());

        // remove_source forgets the source and exclusions, file still untouched.
        assert!(store.remove_source(&folder.source_id));
        assert!(store.list().sources.is_empty());
        let excluded: i64 = store
            .conn
            .query_row("SELECT count(*) FROM excluded", [], |row| row.get(0))
            .expect("count");
        assert_eq!(excluded, 0);
        assert_eq!(fs::read(&song).expect("bytes"), before_bytes);

        // File source: remove_track forgets its source row too; file remains.
        let file = store.add_file_source(file_desc(&song));
        store.refresh_source(&file.source_id, &io);
        let track = only_track(&store);
        assert!(store.remove_track(&track.id));
        assert!(store.track(&track.id).is_none());
        assert!(store.list().sources.is_empty());
        assert_eq!(fs::read(&song).expect("bytes"), before_bytes);
        let after_meta = fs::metadata(&song).expect("meta");
        assert_eq!(after_meta.modified().expect("mtime"), before_modified);
    }

    #[test]
    fn missing_source_and_track_keep_metadata_and_recover() {
        let scratch = Scratch::new();
        let io = FakeIo::default();
        let mut store = scratch.store();

        // File source: the file vanishes, the row stays as missing with its metadata.
        let lone_dir = scratch.dir.join("Lone");
        fs::create_dir_all(&lone_dir).expect("dir");
        let lone = lone_dir.join("01 - Kept Artist - Kept Song.wav");
        write(&lone, &tiny_audio(1, 2048));
        let file = store.add_file_source(file_desc(&lone));
        store.refresh_source(&file.source_id, &io);
        let original = only_track(&store);
        assert_eq!(original.title, "Kept Song");
        assert_eq!(original.artist, "Kept Artist");
        fs::remove_file(&lone).expect("delete");
        let report = store.refresh_source(&file.source_id, &io);
        assert_eq!(report.missing, 1, "{report:?}");
        let missing = store.track(&original.id).expect("kept row");
        assert_eq!(missing.status, "missing");
        assert!(!missing.reason.is_empty());
        assert_eq!(missing.title, "Kept Song");
        assert_eq!(missing.artist, "Kept Artist");
        let page = only_track(&store);
        assert_eq!(page.id, original.id);
        assert_eq!(page.status, "missing");
        write(&lone, &tiny_audio(1, 2048));
        let report = store.refresh_source(&file.source_id, &io);
        assert!(report.updated >= 1 || report.unchanged >= 1, "{report:?}");
        let recovered = store.track(&original.id).expect("same row");
        assert_eq!(recovered.status, "ready");
        assert!(recovered.reason.is_empty());

        // Folder source: the whole folder disappears, metadata is kept and reconnect restores it.
        let music = scratch.dir.join("Music");
        write(&music.join("Nested.wav"), &tiny_audio(2, 2048));
        let folder = store.add_folder_source(folder_desc(&music));
        store.refresh_source(&folder.source_id, &io);
        let folder_track = store
            .list()
            .tracks
            .into_iter()
            .find(|track| track.source_id == folder.source_id)
            .expect("folder track");
        let before = store.track(&folder_track.id).expect("row");
        fs::remove_dir_all(&music).expect("remove folder");
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.missing, 1, "{report:?}");
        let missing = store.track(&folder_track.id).expect("row kept");
        assert_eq!(missing.status, "missing");
        assert_eq!(missing.title, before.title);
        assert_eq!(missing.bytes, before.bytes);
        assert!(!missing.reason.is_empty());
        write(&music.join("Nested.wav"), &tiny_audio(2, 2048));
        store.refresh_source(&folder.source_id, &io);
        let recovered = store.track(&folder_track.id).expect("same id");
        assert_eq!(recovered.status, "ready");
    }

    #[test]
    fn cloud_placeholder_is_not_probed_or_downloaded_during_refresh() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Cloud");
        let ok = music.join("01 - Cloud Artist - Cloud Song.wav");
        let failing = music.join("Failing.wav");
        write(&ok, &tiny_audio(7, 2048));
        write(&failing, &tiny_audio(8, 2048));
        let io = FakeIo::default();
        io.mark_cloud(&ok);
        io.fail_materialize(&failing);
        io.mark_cloud(&failing);
        let mut store = scratch.store();
        let folder = store.add_folder_source(folder_desc(&music));
        let report = store.refresh_source(&folder.source_id, &io);
        assert_eq!(report.cloud, 2, "{report:?}");
        assert_eq!(
            io.probe_count(),
            0,
            "refresh must not read cloud placeholders"
        );
        assert_eq!(io.range_count(), 0, "refresh must not read cloud ranges");
        let listing = store.list();
        assert_eq!(listing.tracks.len(), 2);
        let cloud_ok = listing
            .tracks
            .iter()
            .find(|track| track.bytes == 2048 && track.title == "Cloud Song")
            .expect("cloud ok track");
        assert_eq!(cloud_ok.status, "cloud");
        assert_eq!(cloud_ok.artist, UNKNOWN_ARTIST);
        assert!(cloud_ok.reason.contains("Not downloaded yet"));
        assert!(!cloud_ok.has_cover);
        let cloud_fail = listing
            .tracks
            .iter()
            .find(|track| track.title == "Failing")
            .expect("cloud fail track");
        assert_eq!(cloud_fail.status, "cloud");

        // Explicit materialisation for the first one probes and becomes ready.
        let ready = store
            .materialize_for_action(&cloud_ok.id, &io)
            .expect("materialise");
        assert_eq!(ready.id, cloud_ok.id);
        assert_eq!(ready.status, "ready");
        assert_eq!(ready.title, "Cloud Song");
        assert_eq!(ready.artist, "Cloud Artist");
        assert!(io.probe_count() >= 1);
        assert!(io.materialized.borrow().len() == 1);

        // A failed download keeps the row as cloud and reports the reason.
        let error = store
            .materialize_for_action(&cloud_fail.id, &io)
            .expect_err("must refuse");
        assert!(error.contains("could not be downloaded"), "{error}");
        let still = store.track(&cloud_fail.id).expect("row");
        assert_eq!(still.status, "cloud");
        assert_eq!(still.reason, error);
    }

    #[test]
    fn embedded_cover_is_cached_and_local_cover_is_only_a_data_url() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        let tagged = music.join("tagged.mp3");
        let plain = music.join("plain.wav");
        write(&tagged, &tagged_mp3());
        write(&plain, &tiny_audio(3, 2048));
        let io = FakeIo::default();
        let mut store = scratch.store();
        let folder = store.add_folder_source(folder_desc(&music));
        store.refresh_source(&folder.source_id, &io);
        let rows: Vec<LocalTrackRow> = store
            .list()
            .tracks
            .iter()
            .map(|track| store.track(&track.id).expect("row"))
            .collect();
        let mp3 = rows
            .iter()
            .find(|row| row.suffix == "mp3")
            .expect("mp3 row");
        assert_eq!(mp3.title, "Fixture Title");
        assert_eq!(mp3.artist, "Fixture Artist");
        assert_eq!(mp3.album, "Fixture Album");
        assert_eq!(mp3.album_artist, "Fixture Album Artist");
        assert_eq!(mp3.track_number, Some(3));
        assert_eq!(mp3.disc_number, Some(2));
        assert_eq!(mp3.year, Some(2001));
        assert!(mp3.duration_ms > 0, "expected parsed duration, got 0");
        assert!(!mp3.cover_hash.is_empty());

        let png = png_bytes();
        let cover_dir = scratch.cache().join("covers");
        let mut cached = Vec::new();
        for entry in fs::read_dir(&cover_dir).expect("cover dir") {
            let path = entry.expect("entry").path();
            if path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .is_some_and(|stem| stem == mp3.cover_hash)
            {
                cached.push(path);
            }
        }
        assert_eq!(cached.len(), 1, "one cached cover file");
        assert_eq!(fs::read(&cached[0]).expect("cached bytes"), png);
        assert!(cached[0].starts_with(scratch.cache()));

        let url = store.local_cover(&mp3.id).expect("data url");
        assert!(url.starts_with("data:image/png;base64,"), "{url}");
        {
            use base64::Engine as _;
            let body = url.split_once(',').expect("data url comma").1;
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(body)
                .expect("base64");
            assert_eq!(decoded, png);
        }
        let scratch_text = scratch.dir.to_string_lossy();
        assert!(!url.contains(scratch_text.as_ref()));
        assert!(!url.contains("covers"));

        let plain_row = rows
            .iter()
            .find(|row| row.suffix == "wav")
            .expect("plain row");
        assert!(plain_row.cover_hash.is_empty());
        assert!(store.local_cover(&plain_row.id).is_none());
        assert!(store.local_cover("ll:missing").is_none());
    }

    #[test]
    fn probe_filename_fallback_corrupt_fixture_and_content_key() {
        let scratch = Scratch::new();
        let io = FakeIo::default();
        let named = scratch.dir.join("01 - Some Artist - Track Name.mp3");
        write(&named, &tiny_audio(1, 512));
        let probed = probe(&named, &io);
        assert_eq!(probed.status, "ready");
        assert!(probed.reason.is_empty());
        assert_eq!(probed.tags.title, "Track Name");
        assert_eq!(probed.tags.artist, "Some Artist");
        assert_eq!(probed.tags.track_number, Some(1));
        assert_eq!(probed.duration_ms, 0);
        assert!(probed.cover_bytes.is_none());

        let plain = scratch.dir.join("Just A Song.wav");
        write(&plain, &tiny_audio(2, 512));
        let probed = probe(&plain, &io);
        assert_eq!(probed.tags.title, "Just A Song");
        assert_eq!(probed.tags.artist, UNKNOWN_ARTIST);
        assert_eq!(probed.tags.track_number, None);

        let corrupt = scratch.dir.join("Corrupt.wav");
        write(
            &corrupt,
            &[b'I', b'D', b'3', 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
        );
        let probed = probe(&corrupt, &io);
        assert_eq!(probed.status, "ready");
        assert_eq!(probed.tags.title, "Corrupt");

        // Content key changes with content and stays stable for the same bytes.
        let file_a = scratch.dir.join("key-a.bin");
        write(&file_a, &tiny_audio(1, 1024));
        let first = content_key(&file_a).expect("key");
        assert_eq!(first, content_key(&file_a).expect("same"));
        write(&file_a, &tiny_audio(2, 1024));
        let second = content_key(&file_a).expect("key");
        assert_ne!(first, second);

        // Relative path validation rejects escapes and absolute paths.
        assert!(validate_relative_path("nested/song.wav").is_some());
        assert!(validate_relative_path("/song.wav").is_none());
        assert!(validate_relative_path("../song.wav").is_none());
        assert!(validate_relative_path("a/../song.wav").is_none());
        assert!(validate_relative_path("").is_none());
    }

    #[test]
    fn listing_serialization_has_no_paths_bookmarks_or_identities() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        write(&music.join("one.wav"), &tiny_audio(1, 2048));
        let io = FakeIo::default();
        let mut store = scratch.store();
        let folder = store.add_folder_source(folder_desc(&music));
        store.refresh_source(&folder.source_id, &io);
        let listing = store.list();
        let value = serde_json::to_value(&listing).expect("json");
        let text = value.to_string();
        for forbidden in [
            "path",
            "relativePath",
            "relative_path",
            "bookmark",
            "identity",
            "identityKey",
            "identity_key",
            "sourceUrl",
        ] {
            assert!(!text.contains(forbidden), "{forbidden} leaked in {text}");
        }
        let scratch_text = scratch.dir.to_string_lossy().into_owned();
        assert!(!text.contains(&scratch_text), "filesystem path leaked");
        let source = &value["sources"][0];
        assert!(source.get("id").is_some());
        assert!(source.get("lastOkAt").is_some());
        assert!(source.get("trackCount").is_some());
        assert!(source.get("readyCount").is_some());
        let track = &value["tracks"][0];
        assert!(track.get("sourceId").is_some());
        assert!(track.get("durationMs").is_some());
        assert!(track.get("albumArtist").is_some());
        assert!(track.get("hasCover").is_some());
        assert!(track.get("trackNumber").is_some());
        let row = store.track(&listing.tracks[0].id).expect("row");
        assert!(!row.relative_path.is_empty());
        assert!(!row.identity_key.is_empty());
        assert_eq!(row.source_id, folder.source_id);
    }

    fn location(path: &Path) -> PickedLocation {
        let canon = fs::canonicalize(path).expect("canonical");
        let text = canon.to_string_lossy().into_owned();
        PickedLocation {
            label: canon
                .file_name()
                .expect("name")
                .to_string_lossy()
                .into_owned(),
            path: Some(text.clone()),
            bookmark: None,
            identity: text,
        }
    }

    struct FakePicker {
        files: Result<Option<Vec<PickedLocation>>, String>,
        folder: Result<Option<PickedLocation>, String>,
    }

    impl FakePicker {
        fn cancelled() -> FakePicker {
            FakePicker {
                files: Ok(None),
                folder: Ok(None),
            }
        }
    }

    impl Picker for FakePicker {
        fn pick_files(&self) -> Result<Option<Vec<PickedLocation>>, String> {
            self.files.clone()
        }

        fn pick_folder(&self) -> Result<Option<PickedLocation>, String> {
            self.folder.clone()
        }
    }

    #[derive(Default)]
    struct FakeScopes {
        released: RefCell<Vec<String>>,
        fail: RefCell<HashSet<String>>,
    }

    impl FakeScopes {
        fn released(&self) -> Vec<String> {
            self.released.borrow().clone()
        }
    }

    impl ScopeAccess for FakeScopes {
        fn open(&self, source: &SourceRecord) -> Result<OpenedSource, String> {
            if self.fail.borrow().contains(&source.id) {
                return Err(SOURCE_MISSING_REASON.to_string());
            }
            let path = source
                .path
                .as_deref()
                .map(PathBuf::from)
                .ok_or_else(|| SOURCE_MISSING_REASON.to_string())?;
            let exists = match source.kind {
                SourceKind::File => path.is_file(),
                SourceKind::Folder => path.is_dir(),
            };
            if !exists {
                return Err(SOURCE_MISSING_REASON.to_string());
            }
            Ok(OpenedSource {
                path,
                bookmark: None,
            })
        }

        fn release(&self, source: &SourceRecord) {
            self.released.borrow_mut().push(source.id.clone());
        }
    }

    #[test]
    fn local_add_files_cancel_picks_two_files_and_never_leaks_locations() {
        let scratch = Scratch::new();
        let first = scratch.dir.join("First.wav");
        let second = scratch.dir.join("Second.wav");
        write(&first, &tiny_audio(1, 1024));
        write(&second, &tiny_audio(2, 1024));
        let io = FakeIo::default();
        let scopes = FakeScopes::default();
        let mut store = scratch.store();

        let mut catalog = LocalCatalog::new(&mut store, &io, &scopes);
        let cancelled = catalog
            .add_files(&FakePicker::cancelled())
            .expect("cancel is not an error");
        assert!(cancelled.cancelled);
        assert_eq!(cancelled.added, 0);
        assert!(catalog.store.list().tracks.is_empty());
        assert!(catalog.store.list().sources.is_empty());

        let picker = FakePicker {
            files: Ok(Some(vec![
                location(&first),
                location(&second),
                location(&first),
            ])),
            folder: Ok(None),
        };
        let picked = catalog.add_files(&picker).expect("add files");
        assert!(!picked.cancelled);
        assert_eq!(picked.added, 2, "{picked:?}");
        assert!(picked.errors.is_empty(), "{picked:?}");
        let listing = catalog.store.list();
        assert_eq!(listing.sources.len(), 2);
        assert_eq!(listing.tracks.len(), 2);
        assert!(listing.sources.iter().all(|source| source.kind == "file"));
        let text = serde_json::to_string(&listing).expect("json");
        for forbidden in [
            "path",
            "relativePath",
            "relative_path",
            "bookmark",
            "identity",
            "identityKey",
            "identity_key",
            "sourceUrl",
        ] {
            assert!(!text.contains(forbidden), "{forbidden} leaked in {text}");
        }
        assert!(!text.contains(&scratch.dir.to_string_lossy().into_owned()));
        let result_text = serde_json::to_string(&picked).expect("json");
        assert!(!result_text.contains(&scratch.dir.to_string_lossy().into_owned()));
    }

    #[test]
    fn local_add_folder_is_recursive_and_refresh_follows_outside_changes() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        write(&music.join("a.wav"), &tiny_audio(1, 2048));
        write(&music.join("nested").join("b.wav"), &tiny_audio(2, 2048));
        let io = FakeIo::default();
        let scopes = FakeScopes::default();
        let mut store = scratch.store();
        let mut catalog = LocalCatalog::new(&mut store, &io, &scopes);

        let folder = location(&music);
        let picker = FakePicker {
            files: Ok(None),
            folder: Ok(Some(PickedLocation {
                label: "Music".to_string(),
                ..folder
            })),
        };
        let added = catalog.add_folder(&picker).expect("add folder");
        assert_eq!(added.added, 2, "{added:?}");
        let listing = catalog.store.list();
        assert_eq!(listing.tracks.len(), 2);
        assert_eq!(listing.sources.len(), 1);
        assert_eq!(listing.sources[0].kind, "folder");
        let track_ids: Vec<String> = listing
            .tracks
            .iter()
            .map(|track| track.id.clone())
            .collect();

        // An outside addition appears on refresh and does not change existing ids.
        write(&music.join("later.wav"), &tiny_audio(3, 2048));
        let refreshed = catalog.refresh();
        assert_eq!(refreshed.tracks.len(), 3, "outside addition");
        for id in &track_ids {
            assert!(refreshed.tracks.iter().any(|track| &track.id == id));
        }

        // An outside deletion removes only that file's row.
        fs::remove_file(music.join("nested").join("b.wav")).expect("delete outside");
        let refreshed = catalog.refresh();
        assert_eq!(refreshed.tracks.len(), 2, "outside deletion");
        assert!(refreshed.tracks.iter().all(|track| track.title != "b"));

        // Replacing a file outside keeps its id, updates bytes and re-probes it.
        let a_id = refreshed
            .tracks
            .iter()
            .find(|track| track.title == "a")
            .expect("a track")
            .id
            .clone();
        write(&music.join("a.wav"), &tiny_audio(9, 4096));
        let refreshed = catalog.refresh();
        let a_track = refreshed
            .tracks
            .iter()
            .find(|track| track.id == a_id)
            .expect("same id");
        assert_eq!(a_track.bytes, 4096);
        assert_eq!(catalog.store.track(&a_id).expect("row").bytes, 4096);
        let text = serde_json::to_string(&refreshed).expect("json");
        assert!(!text.contains(&scratch.dir.to_string_lossy().into_owned()));
    }

    #[test]
    fn local_remove_forgets_references_and_remove_source_releases_the_scope() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        let first = music.join("a.wav");
        let second = music.join("b.wav");
        write(&first, &tiny_audio(1, 2048));
        write(&second, &tiny_audio(2, 2048));
        let first_bytes = fs::read(&first).expect("first");
        let io = FakeIo::default();
        let scopes = FakeScopes::default();
        let mut store = scratch.store();
        let mut catalog = LocalCatalog::new(&mut store, &io, &scopes);

        let picker = FakePicker {
            files: Ok(None),
            folder: Ok(Some(location(&music))),
        };
        assert_eq!(catalog.add_folder(&picker).expect("add").added, 2);
        let source_id = catalog.store.list().sources[0].id.clone();
        let a_id = catalog
            .store
            .list()
            .tracks
            .iter()
            .find(|track| track.title == "a")
            .expect("a")
            .id
            .clone();

        let after_remove = catalog.remove_track(&a_id);
        assert!(after_remove.tracks.iter().all(|track| track.id != a_id));
        assert!(first.exists(), "removing a track never deletes the file");
        assert_eq!(fs::read(&first).expect("still"), first_bytes);
        let excluded: i64 = catalog
            .store
            .conn
            .query_row(
                "SELECT count(*) FROM excluded WHERE source_id=?1",
                [&source_id],
                |row| row.get(0),
            )
            .expect("excluded");
        assert_eq!(excluded, 1);
        let refreshed = catalog.refresh();
        assert!(refreshed.tracks.iter().all(|track| track.id != a_id));
        assert_eq!(refreshed.tracks.len(), 1);
        assert_eq!(refreshed.sources.len(), 1);

        let after_source = catalog.remove_source(&source_id);
        assert!(after_source.tracks.is_empty());
        assert!(after_source.sources.is_empty());
        let excluded_left: i64 = catalog
            .store
            .conn
            .query_row("SELECT count(*) FROM excluded", [], |row| row.get(0))
            .expect("excluded left");
        assert_eq!(excluded_left, 0);
        assert!(first.exists() && second.exists());
        assert_eq!(scopes.released(), vec![source_id]);
    }

    #[test]
    fn local_remove_file_track_drops_its_source_and_releases_it() {
        let scratch = Scratch::new();
        let song = scratch.dir.join("Song.wav");
        write(&song, &tiny_audio(1, 1024));
        let before = fs::read(&song).expect("before");
        let io = FakeIo::default();
        let scopes = FakeScopes::default();
        let mut store = scratch.store();
        let mut catalog = LocalCatalog::new(&mut store, &io, &scopes);
        let picker = FakePicker {
            files: Ok(Some(vec![location(&song)])),
            folder: Ok(None),
        };
        assert_eq!(catalog.add_files(&picker).expect("add").added, 1);
        let listing = catalog.store.list();
        let source_id = listing.sources[0].id.clone();
        let track_id = listing.tracks[0].id.clone();
        let after = catalog.remove_track(&track_id);
        assert!(after.tracks.is_empty());
        assert!(after.sources.is_empty());
        assert!(song.exists());
        assert_eq!(fs::read(&song).expect("after"), before);
        assert_eq!(scopes.released(), vec![source_id]);
    }

    #[test]
    fn local_status_and_add_result_serialize_without_locations() {
        let status = LocalStatus {
            available: local_available(),
            platform: platform_name().to_string(),
        };
        let text = serde_json::to_value(&status).expect("status").to_string();
        assert!(text.contains("available"));
        assert!(text.contains("platform"));
        let result = AddResult {
            cancelled: true,
            added: 0,
            skipped: 0,
            errors: vec!["Could not reach that location.".to_string()],
        };
        let result_text = serde_json::to_value(&result).expect("result").to_string();
        assert!(result_text.contains("cancelled"));
        assert!(result_text.contains("skipped"));
        assert!(result_text.contains("errors"));
    }

    #[test]
    fn local_reply_serves_whole_ranges_suffix_head_and_refuses_unknown() {
        let scratch = Scratch::new();
        let song = scratch.dir.join("Song.wav");
        let bytes = tiny_audio(4, 1024);
        write(&song, &bytes);
        let io = FakeIo::default();
        let scopes = FakeScopes::default();
        let mut store = scratch.store();
        let source = store.add_file_source(file_desc(&song));
        store.refresh_source(&source.source_id, &io);
        let track_id = only_track(&store).id;
        let size = bytes.len() as u64;
        let header = |reply: &LocalReply, name: &str| {
            reply
                .headers
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        };

        let whole = local_reply(&mut store, &io, &scopes, &track_id, "GET", None);
        assert_eq!(whole.status, 200);
        assert_eq!(header(&whole, "Content-Type").as_deref(), Some("audio/wav"));
        assert_eq!(
            header(&whole, "Content-Length").as_deref(),
            Some(size.to_string().as_str())
        );
        assert_eq!(header(&whole, "Accept-Ranges").as_deref(), Some("bytes"));
        assert_eq!(whole.body, bytes);
        assert!(whole.describe.is_none());

        let part = local_reply(
            &mut store,
            &io,
            &scopes,
            &track_id,
            "GET",
            Some("bytes=0-3"),
        );
        assert_eq!(part.status, 206);
        assert_eq!(
            header(&part, "Content-Range").as_deref(),
            Some(format!("bytes 0-3/{size}").as_str())
        );
        assert_eq!(part.body, bytes[..4]);

        let suffix = local_reply(&mut store, &io, &scopes, &track_id, "GET", Some("bytes=-5"));
        assert_eq!(suffix.status, 206);
        assert_eq!(
            header(&suffix, "Content-Range").as_deref(),
            Some(format!("bytes {}-{}/{}", size - 5, size - 1, size).as_str())
        );
        assert_eq!(suffix.body, bytes[bytes.len() - 5..]);

        let impossible = local_reply(
            &mut store,
            &io,
            &scopes,
            &track_id,
            "GET",
            Some("bytes=99999-"),
        );
        assert_eq!(impossible.status, 416);
        assert_eq!(
            header(&impossible, "Content-Range").as_deref(),
            Some(format!("bytes */{size}").as_str())
        );
        assert!(impossible.body.is_empty());

        let head = local_reply(&mut store, &io, &scopes, &track_id, "HEAD", None);
        assert_eq!(head.status, 200);
        assert!(head.body.is_empty());
        assert_eq!(head.describe, Some(("audio/wav".to_string(), size)));

        let head_part = local_reply(
            &mut store,
            &io,
            &scopes,
            &track_id,
            "HEAD",
            Some("bytes=0-3"),
        );
        assert_eq!(head_part.status, 206);
        assert!(head_part.body.is_empty());
        assert_eq!(head_part.describe, Some(("audio/wav".to_string(), 4)));

        for bad_id in ["ll:does-not-exist", "../Song.wav", ""] {
            let unknown = local_reply(&mut store, &io, &scopes, bad_id, "GET", None);
            assert_eq!(unknown.status, 404, "{bad_id}");
            assert!(unknown.body.is_empty());
        }
        let refused_method = local_reply(&mut store, &io, &scopes, &track_id, "POST", None);
        assert_eq!(refused_method.status, 405);
    }

    #[test]
    fn upload_file_preflights_suffix_size_and_cloud_materialise_failure() {
        let scratch = Scratch::new();
        let scopes = FakeScopes::default();
        let mut store = scratch.store();
        let io = FakeIo::default();

        // Cloud placeholder whose download fails: refused with the materialise sentence.
        let cloud_dir = scratch.dir.join("Cloudy");
        let cloud_file = cloud_dir.join("Cloud.mp3");
        write(&cloud_file, &tagged_mp3());
        io.mark_cloud(&cloud_file);
        io.fail_materialize(&cloud_file);
        let folder = store.add_folder_source(folder_desc(&cloud_dir));
        store.refresh_source(&folder.source_id, &io);
        let cloud_id = only_track(&store).id;
        let mut catalog = LocalCatalog::new(&mut store, &io, &scopes);
        let refused_cloud = catalog.upload_file(&cloud_id).expect_err("materialise fails");
        assert_eq!(refused_cloud, "That file could not be downloaded.");
        assert_eq!(catalog.store.track(&cloud_id).expect("row").status, "cloud");

        // Unsupported suffix: refuse before reading.
        let notes_dir = scratch.dir.join("Notes");
        let note = notes_dir.join("Song.wav");
        write(&note, &tiny_audio(1, 32));
        let source = catalog.store.add_file_source(file_desc(&note));
        catalog.store.refresh_source(&source.source_id, &io);
        let notes_id = catalog
            .store
            .list()
            .tracks
            .into_iter()
            .find(|track| track.source_id == source.source_id)
            .expect("notes track")
            .id;
        let zip = notes_dir.join("Notes.zip");
        write(&zip, b"not audio at all but named like an archive");
        catalog.store.conn.execute(
            "UPDATE tracks SET relative_path = 'Notes.zip', suffix = 'zip' WHERE id = ?1",
            params![&notes_id],
        ).expect("patch row");
        let refused_suffix = catalog.upload_file(&notes_id).expect_err("zip is refused");
        assert!(refused_suffix.contains("one audio file"), "{refused_suffix}");

        // Oversized file: refuse from stat before reading its bytes.
        let big_dir = scratch.dir.join("Big");
        let big = big_dir.join("Big.wav");
        write(&big, &tiny_audio(2, 32));
        let source = catalog.store.add_file_source(file_desc(&big));
        catalog.store.refresh_source(&source.source_id, &io);
        let big_id = catalog
            .store
            .list()
            .tracks
            .into_iter()
            .find(|track| track.source_id == source.source_id)
            .expect("big track")
            .id;
        let handle = fs::OpenOptions::new().write(true).open(&big).expect("open");
        handle.set_len(20 * 1024 * 1024 + 1).expect("sparse");
        let refused_big = catalog.upload_file(&big_id).expect_err("oversize refused");
        assert!(refused_big.contains("limited to 20 MB"), "{refused_big}");

        // Ready audio returns its basename and exact bytes.
        let ready_dir = scratch.dir.join("Ready");
        let ready_file = ready_dir.join("Ready.wav");
        write(&ready_file, &tiny_audio(1, 32));
        let file = catalog.store.add_file_source(file_desc(&ready_file));
        catalog.store.refresh_source(&file.source_id, &io);
        let ready_id = catalog
            .store
            .list()
            .tracks
            .into_iter()
            .find(|track| track.source_id == file.source_id)
            .expect("ready track")
            .id;
        let (name, bytes) = catalog.upload_file(&ready_id).expect("upload bytes");
        assert_eq!(name, "Ready.wav");
        assert_eq!(bytes, tiny_audio(1, 32));
    }

    #[test]
    fn local_resolve_track_materialises_cloud_reports_missing_and_cover_is_data_url() {
        let scratch = Scratch::new();
        let music = scratch.dir.join("Music");
        let cloud_file = music.join("Cloud.mp3");
        let gone_file = music.join("Gone.wav");
        let mp3 = tagged_mp3();
        write(&cloud_file, &mp3);
        write(&gone_file, &tiny_audio(8, 2048));
        let io = FakeIo::default();
        io.mark_cloud(&cloud_file);
        let scopes = FakeScopes::default();
        let mut store = scratch.store();
        let folder = store.add_folder_source(folder_desc(&music));
        store.refresh_source(&folder.source_id, &io);
        let listing = store.list();
        assert_eq!(listing.tracks.len(), 2);
        let cloud_id = listing
            .tracks
            .iter()
            .find(|track| track.suffix == "mp3")
            .expect("cloud track")
            .id
            .clone();
        let gone_id = listing
            .tracks
            .iter()
            .find(|track| track.suffix == "wav")
            .expect("gone track")
            .id
            .clone();
        assert_eq!(store.track(&cloud_id).expect("row").status, "cloud");

        let mut catalog = LocalCatalog::new(&mut store, &io, &scopes);
        let not_ready = local_reply(catalog.store, &io, &scopes, &cloud_id, "GET", None);
        assert_eq!(not_ready.status, 404, "a cloud row is not served yet");

        let ready = catalog.resolve_track(&cloud_id).expect("materialise");
        assert_eq!(ready.status, "ready");
        assert_eq!(ready.title, "Fixture Title");
        assert_eq!(ready.artist, "Fixture Artist");
        let served = local_reply(
            catalog.store,
            &io,
            &scopes,
            &cloud_id,
            "GET",
            Some("bytes=0-3"),
        );
        assert_eq!(served.status, 206);
        assert_eq!(
            served
                .headers
                .iter()
                .find(|(key, _)| key == "Content-Range")
                .map(|(_, value)| value.as_str()),
            Some(format!("bytes 0-3/{}", mp3.len()).as_str())
        );
        assert_eq!(served.body, mp3[..4]);

        let cover = catalog
            .store
            .local_cover(&cloud_id)
            .expect("cover data url");
        assert!(cover.starts_with("data:image/png;base64,"), "{cover}");
        {
            use base64::Engine as _;
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(cover.split_once(',').expect("comma").1)
                .expect("base64");
            assert_eq!(decoded, png_bytes());
        }
        assert!(catalog.store.local_cover(&gone_id).is_none());

        fs::remove_file(&gone_file).expect("delete outside");
        let missing = catalog.resolve_track(&gone_id).expect_err("missing track");
        assert_eq!(missing, TRACK_MISSING_REASON);
        let row = catalog.store.track(&gone_id).expect("row");
        assert_eq!(row.status, "missing");
        assert_eq!(row.reason, TRACK_MISSING_REASON);
        let refused = local_reply(catalog.store, &io, &scopes, &gone_id, "GET", None);
        assert_eq!(refused.status, 404);
        assert!(refused.body.is_empty());
        assert_eq!(
            catalog.resolve_track(&gone_id).expect_err("still missing"),
            TRACK_MISSING_REASON
        );
        assert_eq!(
            catalog
                .resolve_track("ll:unknown")
                .expect_err("unknown track"),
            "That track is no longer in the library."
        );
    }
}

//! Device-local OpenSubsonic audio. Credentials stay in the native transport, and each
//! account gets a separate catalogue: a Subsonic ID only has meaning on its own server.
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};

use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::{
    accounts::Vault,
    subsonic::Failure,
    subsonic_url::{self as address, Registry},
};

const MAX_SONG_BYTES: u64 = 512 * 1024 * 1024;
static INDEX_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Entry {
    id: String,
    title: String,
    artist: String,
    album: String,
    duration: Option<f64>,
    bytes: u64,
    // Only the basename is persisted: iOS can relocate its app data directory on upgrade.
    file: String,
    #[serde(skip_deserializing, default)]
    path: String,
}

fn key(id: &str) -> String {
    format!("{:x}", Md5::digest(id.as_bytes()))
}

fn storage_error(error: io::Error) -> Failure {
    Failure::transport(format!("Could not access downloads — {error}"))
}

fn account_dir(base: &Path, id: &str) -> PathBuf {
    base.join("offline").join("v2").join(key(id))
}

fn offline_dir(app: &tauri::AppHandle, account: &str) -> Result<PathBuf, Failure> {
    if account.is_empty() || account.len() > 256 {
        return Err(Failure::config("Invalid download account"));
    }
    let base = app
        .path()
        .app_data_dir()
        .map_err(|_| Failure::config("No app data directory"))?;
    Ok(account_dir(&base, account))
}

fn manifest(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{}.json", key(id)))
}

fn read_entry(dir: &Path, file: &Path) -> Option<Entry> {
    let mut entry: Entry = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    if manifest(dir, &entry.id) != file
        || entry.bytes == 0
        || !entry.file.starts_with(&key(&entry.id))
        || !entry
            .file
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-')
    {
        return None;
    }
    let path = dir.join("audio").join(&entry.file);
    let metadata = fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() != entry.bytes {
        return None;
    }
    entry.path = path.to_string_lossy().into_owned();
    Some(entry)
}

fn entries(dir: &Path) -> Result<Vec<Entry>, Failure> {
    match fs::read_dir(dir) {
        Ok(rows) => Ok(rows
            .filter_map(Result::ok)
            .filter_map(|row| {
                let path = row.path();
                (path.extension().and_then(|ext| ext.to_str()) == Some("json"))
                    .then(|| read_entry(dir, &path))
                    .flatten()
            })
            .collect()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(storage_error(error)),
    }
}

struct PartialFile(PathBuf);
impl Drop for PartialFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // Never send the account credential to another origin when a server returns a redirect.
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(600))
            .user_agent(address::CLIENT_NAME)
            .build()
            .expect("offline HTTP client")
    })
}

fn extension(content_type: &str, prefix: &[u8]) -> Option<&'static str> {
    let kind = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !kind.is_empty() && kind != "application/octet-stream" && !kind.starts_with("audio/") {
        return None;
    }
    // Some compatible servers return octet-stream. Check common audio containers in that case.
    if prefix.starts_with(b"fLaC") {
        return Some("flac");
    }
    if prefix.starts_with(b"OggS") {
        return Some("ogg");
    }
    if prefix.starts_with(b"ID3") {
        return Some("mp3");
    }
    if prefix.starts_with(b"RIFF") && prefix.get(8..12) == Some(b"WAVE") {
        return Some("wav");
    }
    if prefix.get(4..8) == Some(b"ftyp") {
        return Some("m4a");
    }
    if prefix
        .iter()
        .copied()
        .find(|c| !c.is_ascii_whitespace())
        .is_some_and(|c| matches!(c, b'<' | b'{' | b'['))
    {
        return None;
    }
    match kind.as_str() {
        "audio/mpeg" | "audio/mp3" => Some("mp3"),
        "audio/mp4" | "audio/aacp" | "audio/x-m4a" | "audio/m4a" => Some("m4a"),
        "audio/aac" => Some("aac"),
        "audio/wav" | "audio/wave" | "audio/x-wav" => Some("wav"),
        "audio/flac" | "audio/x-flac" => Some("flac"),
        "audio/ogg" => Some("ogg"),
        "audio/opus" => Some("opus"),
        "audio/webm" => Some("webm"),
        _ => None,
    }
}

async fn save_response(
    dir: &Path,
    mut entry: Entry,
    mut response: reqwest::Response,
) -> Result<Entry, Failure> {
    if response.status() != reqwest::StatusCode::OK {
        return Err(Failure::http(
            response.status().as_u16(),
            format!(
                "The server did not send the full song (HTTP {})",
                response.status().as_u16()
            ),
        ));
    }
    let expected = response.content_length();
    if expected.is_some_and(|size| size > MAX_SONG_BYTES) {
        return Err(Failure::config(
            "This song exceeds the 512 MiB download limit",
        ));
    }
    let kind = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let next = |_: reqwest::Error| {
        Failure::transport("The download was interrupted. Try again when connected")
    };
    let mut first = Vec::new();
    while first.len() < 12 {
        let Some(chunk) = response.chunk().await.map_err(next)? else {
            break;
        };
        first.extend_from_slice(&chunk);
    }
    let ext = extension(&kind, &first)
        .filter(|_| !first.is_empty())
        .ok_or_else(|| Failure::config("The server did not return a supported audio file"))?;
    let audio_dir = dir.join("audio");
    fs::create_dir_all(&audio_dir).map_err(storage_error)?;
    let stem = format!("{}-{}", key(&entry.id), address::salt());
    // Keep incomplete files outside the asset allowlist.
    let part = PartialFile(dir.join(format!("{stem}.part")));
    let mut writer = fs::File::create(&part.0).map_err(storage_error)?;
    writer.write_all(&first).map_err(storage_error)?;
    entry.bytes = first.len() as u64;
    while let Some(chunk) = response.chunk().await.map_err(next)? {
        entry.bytes += chunk.len() as u64;
        if entry.bytes > MAX_SONG_BYTES {
            return Err(Failure::config(
                "This song exceeds the 512 MiB download limit",
            ));
        }
        writer.write_all(&chunk).map_err(storage_error)?;
    }
    if expected.is_some_and(|length| length != entry.bytes) {
        return Err(Failure::transport("The downloaded file is incomplete"));
    }
    writer.sync_all().map_err(storage_error)?;
    drop(writer);

    let _guard = INDEX_LOCK
        .lock()
        .map_err(|_| Failure::config("Downloads are unavailable"))?;
    let meta = manifest(dir, &entry.id);
    if let Some(already) = read_entry(dir, &meta) {
        return Ok(already);
    }
    entry.file = format!("{stem}.{ext}");
    let target = audio_dir.join(&entry.file);
    let index_part = PartialFile(dir.join(format!("{stem}.json.new")));
    fs::write(
        &index_part.0,
        serde_json::to_vec(&entry).map_err(|_| Failure::config("Cannot save track details"))?,
    )
    .map_err(storage_error)?;
    fs::rename(&part.0, &target).map_err(storage_error)?;
    if let Err(error) = fs::rename(&index_part.0, meta) {
        let _ = fs::remove_file(&target);
        return Err(storage_error(error));
    }
    entry.path = target.to_string_lossy().into_owned();
    Ok(entry)
}

#[tauri::command]
pub fn offline_available() -> bool {
    true
}

#[tauri::command(rename_all = "camelCase")]
pub fn offline_list(app: tauri::AppHandle, account_id: String) -> Result<Vec<Entry>, Failure> {
    entries(&offline_dir(&app, &account_id)?)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn offline_download(
    app: tauri::AppHandle,
    registry: tauri::State<'_, Registry>,
    vault: tauri::State<'_, Vault>,
    account_id: String,
    song_id: String,
    artist: String,
    title: String,
    album: String,
    duration: Option<f64>,
) -> Result<Entry, Failure> {
    let dir = offline_dir(&app, &account_id)?;
    let bound = registry
        .bound(&account_id)
        .ok_or_else(|| Failure::config("Reconnect before downloading"))?;
    if song_id.is_empty() || song_id.len() > 4096 {
        return Err(Failure::config("Invalid song ID"));
    }
    if let Some(entry) = read_entry(&dir, &manifest(&dir, &song_id)) {
        return Ok(entry);
    }
    let secret = vault
        .get(&account_id)
        .ok_or_else(|| Failure::config("The keychain has no password for that account"))?;
    let url = address::request_url(
        &bound,
        &secret,
        &address::salt(),
        "stream",
        &[("id".into(), song_id.clone())],
    );
    let response = client()
        .get(url)
        .send()
        .await
        .map_err(|_| Failure::transport("Could not connect to download this song"))?;
    save_response(
        &dir,
        Entry {
            id: song_id,
            title,
            artist,
            album,
            duration,
            bytes: 0,
            path: String::new(),
            file: String::new(),
        },
        response,
    )
    .await
}

fn remove_entry(dir: &Path, song_id: &str) -> Result<u64, Failure> {
    let file = manifest(dir, song_id);
    let Some(entry) = read_entry(dir, &file) else {
        return Ok(0);
    };
    fs::remove_file(&entry.path).map_err(storage_error)?;
    fs::remove_file(file).map_err(storage_error)?;
    Ok(entry.bytes)
}

#[tauri::command(rename_all = "camelCase")]
pub fn offline_delete(
    app: tauri::AppHandle,
    account_id: String,
    song_id: String,
) -> Result<bool, Failure> {
    let dir = offline_dir(&app, &account_id)?;
    let _guard = INDEX_LOCK
        .lock()
        .map_err(|_| Failure::config("Downloads are unavailable"))?;
    Ok(remove_entry(&dir, &song_id)? > 0)
}

#[tauri::command(rename_all = "camelCase")]
pub fn offline_clear(app: tauri::AppHandle, account_id: String) -> Result<u64, Failure> {
    let dir = offline_dir(&app, &account_id)?;
    let _guard = INDEX_LOCK
        .lock()
        .map_err(|_| Failure::config("Downloads are unavailable"))?;
    entries(&dir)?
        .iter()
        .try_fold(0, |total, entry| Ok(total + remove_entry(&dir, &entry.id)?))
}

#[cfg(test)]
mod tests;

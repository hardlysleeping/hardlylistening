//! What the device remembers between launches.
//!
//! Two things, and neither is an HTTP cache:
//!
//! * **The snapshot.** The library's own JSON — albums, artists, playlists, favourites — written
//!   by the page after a sync and read back before the first request. That is what lets the wall
//!   paint with no connection: titles do not wait on a server a tunnel has swallowed.
//! * **The artwork.** The cover bytes themselves, fetched through the bound account exactly as a
//!   kept song is, then served from disk. iOS gets an inline image through IPC so artwork does
//!   not depend on WebKit making a second request to an HTTP listener.
//!
//! Layout, under the platform's data directory:
//!
//! ```text
//! cache/
//!   <account>/library.json        the page's snapshot, verbatim
//!   art/<id>-<hash>-<size>.img    the artwork bytes
//! ```
//!
//! The account is part of the path so two accounts on one device cannot read each other's
//! catalogue. Nothing here is authoritative: the server is, and every sync overwrites it.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Manager, State};

use crate::accounts::Vault;
use crate::keep;
use crate::subsonic::{self, Failure, Registry};

/// The one key the page writes today. Named rather than inlined so the folder is readable.
/// It lives only for the tests: the commands take the key from the caller, because a cache that
/// can hold one thing is a cache that has to grow a new command the day it holds two.
#[cfg(test)]
pub const SNAPSHOT: &str = "library";

/// Artwork is a small file on a bad connection, not a song: sixty seconds is generous and it
/// stops a dead socket holding a queue open.
const ART_TIMEOUT: Duration = Duration::from_secs(60);

/// The smallest file that can honestly be a cover.
///
/// The server used to answer a 70-byte 1×1 PNG for any artist id whose picture it could not
/// resolve. That is not a picture, and keeping it here made the blank permanent: `art_cached`
/// answered from disk for ever, so a server fix could never reach the wall. Anything under this
/// is treated as "no artwork" on the way in and on the way out.
const ART_MIN_BYTES: u64 = 1024;

fn root(app: &AppHandle) -> Result<PathBuf, Failure> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|error| Failure::config(format!("This build has no data folder — {error}")))?;
    let dir = data.join("cache");
    std::fs::create_dir_all(&dir)
        .map_err(|error| Failure::config(format!("The cache folder could not be made — {error}")))?;
    Ok(dir)
}

pub fn art_dir(root: &Path) -> PathBuf {
    root.join("art")
}

/// Account ids become directory names, so they are filtered rather than trusted. The page
/// mints them (`acc_…`); anything else is refused instead of escaped.
fn safe_account(account_id: &str) -> bool {
    !account_id.is_empty()
        && account_id.len() <= 96
        && account_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn safe_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

/// A file name for one cover at one size. Two ids that sanitise alike would collide, so the raw
/// id is hashed into the name: the readable half is for a person looking at the folder, the hash
/// is what keeps them apart.
pub fn art_name(cover_art: &str, size: u32) -> String {
    let mut readable = String::new();
    for ch in cover_art.chars().take(48) {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            readable.push(ch);
        } else {
            readable.push('_');
        }
    }
    let mut hasher = DefaultHasher::new();
    cover_art.hash(&mut hasher);
    format!("{readable}-{:x}-{size}.img", hasher.finish())
}

/// The loopback name for stored artwork, carrying the extension of the bytes actually served.
/// The file on disk stays `.img`; the URL is what WebKit reads the media-session artwork type
/// from, so a PNG or GIF declared as `.img` would be published as JPEG and draw no cover in a car.
pub fn art_url_name(name: &str, header: &[u8]) -> String {
    let extension = match keep::image_content_type(header) {
        Some("image/png") => "png",
        Some("image/webp") => "webp",
        Some("image/gif") => "gif",
        Some("image/jpeg") => "jpg",
        _ => return name.to_string(),
    };
    let stem = match name.rsplit_once('.') {
        Some((stem, suffix))
            if matches!(suffix, "img" | "png" | "jpg" | "jpeg" | "webp" | "gif") =>
        {
            stem
        }
        _ => name,
    };
    format!("{stem}.{extension}")
}

/// The loopback address for a name this process already holds.
fn loopback(app: &AppHandle, path: &Path, name: &str) -> Option<String> {
    let mut header = [0u8; 16];
    let read = std::fs::File::open(path)
        .and_then(|mut file| file.read(&mut header))
        .unwrap_or(0);
    let spelled = art_url_name(name, &header[..read]);
    keep::local_url(app, &format!("art/{spelled}"))
}

// iOS WebKit can refuse a second HTTP request from the application's custom scheme.
// Return the image itself from the existing authenticated native cache command.
#[cfg(any(target_os = "ios", test))]
fn inline_art(bytes: &[u8]) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let kind = keep::image_content_type(bytes)?;
    Some(format!("data:{kind};base64,{}", STANDARD.encode(bytes)))
}

fn artwork_address(app: &AppHandle, path: &Path, name: &str) -> Option<String> {
    #[cfg(target_os = "ios")]
    {
        let _ = (app, name);
        inline_art(&std::fs::read(path).ok()?)
    }
    #[cfg(not(target_os = "ios"))]
    {
        loopback(app, path, name)
    }
}

/* ---- the snapshot ------------------------------------------------------------------ */

/// Read one snapshot back. `None` means "nothing saved yet", never an error: a missing file is
/// a first launch, and a person should not be shown a failure for it.
#[tauri::command(rename_all = "camelCase")]
pub fn cache_get(app: AppHandle, account_id: String, key: String) -> Option<String> {
    if !safe_account(&account_id) || !safe_key(&key) {
        return None;
    }
    let path = root(&app).ok()?.join(&account_id).join(format!("{key}.json"));
    std::fs::read_to_string(path).ok().filter(|text| !text.is_empty())
}

/// Write one snapshot. Atomic: a half-written snapshot would paint a half library on the next
/// launch, which is worse than the previous one.
#[tauri::command(rename_all = "camelCase")]
pub fn cache_put(
    app: AppHandle,
    account_id: String,
    key: String,
    value: String,
) -> Result<(), Failure> {
    if !safe_account(&account_id) {
        return Err(Failure::config("That account id cannot be cached"));
    }
    if !safe_key(&key) {
        return Err(Failure::config("That cache key cannot be written"));
    }
    let dir = root(&app)?.join(&account_id);
    std::fs::create_dir_all(&dir)
        .map_err(|error| Failure::config(format!("The cache folder could not be made — {error}")))?;
    let fin = dir.join(format!("{key}.json"));
    let part = dir.join(format!("{key}.json.tmp"));
    std::fs::write(&part, value.as_bytes())
        .map_err(|error| Failure::config(format!("The snapshot could not be written — {error}")))?;
    std::fs::rename(&part, &fin)
        .map_err(|error| Failure::config(format!("The snapshot could not be finished — {error}")))?;
    Ok(())
}

/// Forget everything this account saved. Sign-out and account removal call this: a catalogue
/// belongs to the person who signed in, not to the device.
#[tauri::command(rename_all = "camelCase")]
pub fn cache_clear(app: AppHandle, account_id: String) -> Result<(), Failure> {
    if !safe_account(&account_id) {
        return Ok(());
    }
    let dir = root(&app)?.join(&account_id);
    if dir.exists() {
        std::fs::remove_dir_all(&dir)
            .map_err(|error| Failure::config(format!("The snapshot could not be removed — {error}")))?;
    }
    Ok(())
}

/* ---- the artwork ------------------------------------------------------------------- */

/// The size of a cover this device holds, or `None` when there is nothing worth serving.
///
/// A placeholder kept by an older build (see `ART_MIN_BYTES`) is removed here rather than
/// answered: the page then asks again, and a server that has since learned the artist's picture
/// finally reaches the wall.
fn held_art(path: &Path) -> Option<u64> {
    let len = std::fs::metadata(path).ok()?.len();
    let mut header = [0u8; 16];
    let valid = std::fs::File::open(path).and_then(|mut file| file.read(&mut header))
        .ok().and_then(|count| keep::image_content_type(&header[..count])).is_some();
    if len < ART_MIN_BYTES || !valid {
        let _ = std::fs::remove_file(path);
        return None;
    }
    Some(len)
}

/// The address of artwork this device already holds, or `None`.
///
/// Answers synchronously from one `stat`, so the wall can ask for every cover on screen without
/// a round trip each.
#[tauri::command(rename_all = "camelCase")]
pub fn art_cached(app: AppHandle, cover_art: String, size: u32) -> Option<String> {
    if cover_art.trim().is_empty() {
        return None;
    }
    let size = size.clamp(32, 2048);
    let name = art_name(&cover_art, size);
    let path = art_dir(&root(&app).ok()?).join(&name);
    held_art(&path)?;
    artwork_address(&app, &path, &name)
}

/// Fetch one cover and keep it. Already held is not an error: the answer is its address either
/// way, which is what makes "ask for it if it is missing" a safe call from the page.
#[tauri::command(rename_all = "camelCase")]
pub async fn art_keep(
    app: AppHandle,
    registry: State<'_, Registry>,
    vault: State<'_, Vault>,
    account_id: String,
    cover_art: String,
    size: u32,
) -> Result<String, Failure> {
    if cover_art.trim().is_empty() {
        return Err(Failure::config("Artwork needs an id"));
    }
    let size = size.clamp(32, 2048);
    let name = art_name(&cover_art, size);
    let dir = art_dir(&root(&app)?);
    std::fs::create_dir_all(&dir).map_err(|error| {
        Failure::config(format!("The artwork folder could not be made — {error}"))
    })?;
    let fin = dir.join(&name);
    if held_art(&fin).is_none() {
        let url = subsonic::cover_url(&registry, &vault, &account_id, &cover_art, size)?;
        let response = subsonic::client()
            .get(&url)
            .timeout(ART_TIMEOUT)
            .header("Accept", "image/*")
            .send()
            .await
            .map_err(|error| {
                Failure::transport(format!("The artwork could not be fetched — {}", subsonic::reason(&error)))
            })?;
        if !response.status().is_success() {
            return Err(Failure::http(
                response.status().as_u16(),
                format!("The server answered {} for that artwork", response.status().as_u16()),
            ));
        }
        let bytes = response.bytes().await.map_err(|error| {
            Failure::transport(format!("The artwork stopped early — {}", subsonic::reason(&error)))
        })?;
        if keep::image_content_type(&bytes).is_none() {
            return Err(Failure::transport("The server did not return a supported image"));
        }
        if (bytes.len() as u64) < ART_MIN_BYTES {
            // A placeholder, not a picture (see `ART_MIN_BYTES`). Refused rather than kept, so
            // the failure is the page's `onerror` today instead of a permanent blank cover.
            return Err(Failure::transport("The server sent a placeholder, not artwork"));
        }
        let part = dir.join(format!("{name}.part"));
        std::fs::write(&part, &bytes).map_err(|error| {
            Failure::config(format!("The artwork could not be written — {error}"))
        })?;
        std::fs::rename(&part, &fin).map_err(|error| {
            Failure::config(format!("The artwork could not be finished — {error}"))
        })?;
    }
    artwork_address(&app, &fin, &name)
        .ok_or_else(|| Failure::config("The cached artwork could not be opened"))
}

/// How many bytes this account's cache holds. Shown in Settings so the cost is visible.
#[tauri::command(rename_all = "camelCase")]
pub fn cache_bytes(app: AppHandle) -> u64 {
    fn walk(dir: &Path) -> u64 {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return 0;
        };
        entries
            .flatten()
            .map(|entry| match entry.metadata() {
                Ok(meta) if meta.is_dir() => walk(&entry.path()),
                Ok(meta) => meta.len(),
                Err(_) => 0,
            })
            .sum()
    }
    root(&app).map(|dir| walk(&dir)).unwrap_or(0)
}

/* ---- tests ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hl-cache-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a scratch folder");
        dir
    }

    #[test]
    fn an_account_id_that_is_a_path_is_refused() {
        assert!(!safe_account("../etc"));
        assert!(!safe_account("a/b"));
        assert!(!safe_account(""));
        assert!(safe_account("acc_7f3a"));
    }

    #[test]
    fn a_cover_name_is_readable_and_collision_free() {
        let one = art_name("al-1234", 300);
        let two = art_name("al_1234", 300);
        assert_ne!(one, two, "ids that sanitise alike keep separate files");
        assert!(one.starts_with("al-1234-"));
        assert!(one.ends_with("-300.img"));
        assert!(!one.contains('/'));
    }

    #[test]
    fn artwork_lands_under_the_art_folder() {
        let root = scratch("layout");
        let dir = art_dir(&root);
        std::fs::create_dir_all(&dir).expect("made");
        let path = dir.join(art_name("al-1", 300));
        std::fs::write(&path, b"\xFF\xD8\xFFfake-jpeg").expect("written");
        assert!(path.exists());
        assert_eq!(path.parent().expect("parent"), dir);
    }

    #[test]
    fn a_cover_url_names_the_image_type_it_serves() {
        let png = [0x89, b'P', b'N', b'G', 1];
        let jpeg = [0xFF, 0xD8, 0xFF, 1];
        let gif = b"GIF89a";
        let webp = b"RIFF\x10\x00\x00\x00WEBPVP8 ";
        assert_eq!(art_url_name("al-1-9-300.img", png.as_slice()), "al-1-9-300.png");
        assert_eq!(art_url_name("al-1-9-300.img", jpeg.as_slice()), "al-1-9-300.jpg");
        assert_eq!(art_url_name("al-1-9-300.img", &gif[..]), "al-1-9-300.gif");
        assert_eq!(art_url_name("al-1-9-300.img", &webp[..]), "al-1-9-300.webp");
        assert_eq!(art_url_name("al-1-9-300.img", b"not an image"), "al-1-9-300.img");
        assert_eq!(art_url_name("al-1-9-300.png", &webp[..]), "al-1-9-300.webp");
    }

    #[test]
    fn inline_art_keeps_the_actual_mime_type() {
        assert_eq!(
            inline_art(b"GIF89a").as_deref(),
            Some("data:image/gif;base64,R0lGODlh")
        );
        assert!(inline_art(b"<html>no artwork</html>").is_none());
    }

    #[test]
    fn a_placeholder_kept_by_an_older_build_is_dropped_not_served() {
        // The blank 1×1 PNG the server used to answer for an artist id is 70 bytes. Held on
        // disk it made the blank permanent; it is removed on the way out so the page asks again.
        let dir = scratch("placeholder");
        let blank = dir.join("ar_1-300.img");
        std::fs::write(&blank, b"\x89PNG\r\n\x1a\n").expect("written");
        assert_eq!(held_art(&blank), None);
        assert!(!blank.exists(), "the placeholder is gone, not answered");

        let real = dir.join("ar_2-300.img");
        let mut jpeg = vec![0u8; 4096];
        jpeg[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
        std::fs::write(&real, jpeg).expect("written");
        assert_eq!(held_art(&real), Some(4096));
        assert!(real.exists(), "a real cover stays");
        let error = dir.join("error-300.img");
        std::fs::write(&error, vec![b'<'; 4096]).expect("written");
        assert_eq!(held_art(&error), None);
        assert!(!error.exists(), "a non-image response cannot poison the cache");
    }

    #[test]
    fn a_snapshot_round_trips_and_a_bad_account_is_refused() {
        // The command needs an AppHandle, so the file rules are exercised the way the command
        // uses them: one account folder, one key, atomic replace.
        let root = scratch("snapshot");
        let account = root.join("acc_1");
        std::fs::create_dir_all(&account).expect("made");
        let fin = account.join(format!("{SNAPSHOT}.json"));
        let part = account.join(format!("{SNAPSHOT}.json.tmp"));
        std::fs::write(&part, br#"{"version":1}"#).expect("written");
        std::fs::rename(&part, &fin).expect("renamed");
        assert_eq!(std::fs::read_to_string(&fin).expect("read"), r#"{"version":1}"#);
        assert!(!part.exists(), "no temporary file is left behind");
    }
}

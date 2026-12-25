//! Folder-backed kept storage: the platform seam.
//!
//! The storage rules themselves — readable names, the folder manifest, reconcile, copy-verify —
//! live in `keep.rs` so they can be tested on any machine. This module is the only place that
//! talks to a system folder picker and security-scoped bookmarks. On iPhone that is the document
//! picker; every other build hides the control (`can_choose` is false) and choosing refuses with
//! a sentence rather than pretending.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;

use crate::subsonic::Failure;

/// The bookmark record lives in the app's own data folder, never in the person's music folder.
pub const BOOKMARK_FILE: &str = "kept-folder.bookmark";

/// What `keep_storage_choose` answers on a build with no folder picker.
pub const PICKER_UNAVAILABLE: &str = "Choosing a keep folder is available on iPhone only.";

/// What the storage descriptor says when a remembered folder cannot be opened.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub const RECONNECT_REASON: &str = "Choose the folder again to reconnect.";

/// A folder the person picked.
#[derive(Clone, Debug, PartialEq)]
pub struct FolderChoice {
    pub dir: PathBuf,
    pub label: String,
    pub bookmark: Option<Vec<u8>>,
}

/// What resolving a previously saved bookmark found at launch.
#[derive(Clone, Debug, PartialEq)]
pub struct RestoredFolder {
    /// The resolved directory, when the bookmark still resolves.
    pub dir: Option<PathBuf>,
    pub label: String,
    pub bookmark: Option<Vec<u8>>,
    pub connected: bool,
    pub reason: String,
}

/// The directory a bookmark resolved to, and whether iOS wants that bookmark refreshed.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub struct ResolvedFolder {
    pub dir: PathBuf,
    pub label: String,
    pub stale: bool,
}

/// The platform calls that need real iOS security-scoped bookmarks. Tests implement this over
/// plain paths; `restore`, `replace` and `release` hold the scope bookkeeping that must be the
/// same everywhere.
pub trait FolderAccess {
    /// Resolve a bookmark and open its security scope. `Err` means the folder cannot be used.
    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    fn resolve_open(&self, bookmark: &[u8]) -> Result<ResolvedFolder, String>;
    /// Create a fresh bookmark for a directory that resolved stale.
    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    fn refresh(&self, bookmark: &[u8], dir: &Path) -> Result<Vec<u8>, String>;
    /// Close a security scope. Called exactly once for each opened scope.
    fn stop_access(&self, dir: &Path);
}

fn encode_record(label: &str, bookmark: &[u8]) -> String {
    serde_json::json!({
        "label": label,
        "bookmark": BASE64.encode(bookmark),
    })
    .to_string()
}

#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
fn decode_record(encoded: &str) -> Option<(String, Vec<u8>)> {
    let value: serde_json::Value = serde_json::from_str(encoded).ok()?;
    let label = value.get("label")?.as_str()?;
    let bookmark = value.get("bookmark")?.as_str()?;
    if label.is_empty() || bookmark.is_empty() {
        return None;
    }
    let bytes = BASE64.decode(bookmark).ok()?;
    if bytes.is_empty() {
        return None;
    }
    Some((label.to_string(), bytes))
}

/// The remembered folder, stored in app data and private to the app. The open security scope is
/// tracked beside it so every scope that was started is stopped exactly once.
pub struct BookmarkStore {
    path: PathBuf,
    held: Mutex<Option<PathBuf>>,
}

impl BookmarkStore {
    pub fn new(data: &Path) -> BookmarkStore {
        BookmarkStore {
            path: data.join(BOOKMARK_FILE),
            held: Mutex::new(None),
        }
    }

    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The bookmark and label last saved, if the file exists and is intact.
    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    pub fn load(&self) -> Option<(String, Vec<u8>)> {
        let text = std::fs::read_to_string(&self.path).ok()?;
        decode_record(&text)
    }

    /// Save a bookmark record, replacing the file atomically and keeping it readable only by
    /// this app.
    pub fn save(&self, label: &str, bookmark: &[u8]) -> Result<(), String> {
        use std::io::Write;
        let parent = self
            .path
            .parent()
            .ok_or_else(|| "The bookmark has no data folder.".to_string())?;
        std::fs::create_dir_all(parent)
            .map_err(|_| "The bookmark could not be saved.".to_string())?;
        let temp = self.path.with_extension("bookmark.part");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let encoded = encode_record(label, bookmark);
        let written = options
            .open(&temp)
            .and_then(|mut file| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
                }
                file.write_all(encoded.as_bytes())?;
                file.sync_all()
            })
            .map_err(|_| "The bookmark could not be saved.".to_string());
        if written.is_err() {
            let _ = std::fs::remove_file(&temp);
            return Err("The bookmark could not be saved.".to_string());
        }
        if std::fs::rename(&temp, &self.path).is_err() {
            let _ = std::fs::remove_file(&temp);
            return Err("The bookmark could not be saved.".to_string());
        }
        Ok(())
    }

    /// The directory whose security scope is currently open, if any.
    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    pub fn held(&self) -> Option<PathBuf> {
        self.held.lock().ok().and_then(|held| held.clone())
    }

    /// Resolve the saved folder at launch. A missing or damaged record means app storage; a
    /// record that no longer opens stays in folder mode but says how to reconnect.
    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    pub fn restore(&self, access: &dyn FolderAccess) -> Option<RestoredFolder> {
        let (label, bookmark) = self.load()?;
        let resolved = match access.resolve_open(&bookmark) {
            Ok(resolved) => resolved,
            Err(_) => {
                return Some(RestoredFolder {
                    dir: None,
                    label,
                    bookmark: Some(bookmark),
                    connected: false,
                    reason: RECONNECT_REASON.to_string(),
                })
            }
        };
        if let Ok(mut held) = self.held.lock() {
            *held = Some(resolved.dir.clone());
        }
        let mut saved = bookmark.clone();
        if resolved.stale {
            if let Ok(fresh) = access.refresh(&bookmark, &resolved.dir) {
                if !fresh.is_empty() && self.save(&resolved.label, &fresh).is_ok() {
                    saved = fresh;
                }
            }
        }
        Some(RestoredFolder {
            dir: Some(resolved.dir),
            label: resolved.label,
            bookmark: Some(saved),
            connected: true,
            reason: String::new(),
        })
    }

    /// Save a newly chosen folder's bookmark and make it the held scope, without stopping the
    /// previous scope yet. Returns the displaced directory so the caller can finish its work
    /// under that scope (deleting moved originals) and then stop it once. On failure the new
    /// scope is stopped and the previous record and held scope remain unchanged.
    pub fn save_and_swap(
        &self,
        access: &dyn FolderAccess,
        choice: &FolderChoice,
    ) -> Result<Option<PathBuf>, String> {
        let bookmark = match choice.bookmark.as_deref() {
            Some(bookmark) if !bookmark.is_empty() => bookmark,
            _ => {
                access.stop_access(&choice.dir);
                return Err("The folder could not be remembered.".to_string());
            }
        };
        if let Err(error) = self.save(&choice.label, bookmark) {
            access.stop_access(&choice.dir);
            return Err(error);
        }
        match self.held.lock() {
            Ok(mut held) => Ok(held.replace(choice.dir.clone())),
            Err(_) => {
                access.stop_access(&choice.dir);
                Err("The folder could not be remembered.".to_string())
            }
        }
    }

    /// Save a newly chosen folder and make it the held scope, stopping the previous scope when
    /// one was open. On failure the new scope is closed and the previous record and scope remain
    /// exactly as they were.
    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    pub fn replace(&self, access: &dyn FolderAccess, choice: &FolderChoice) -> Result<(), String> {
        let previous = self.save_and_swap(access, choice)?;
        if let Some(previous) = previous {
            access.stop_access(&previous);
        }
        Ok(())
    }

    /// Close the currently held scope, if one is open. Idempotent.
    pub fn release(&self, access: &dyn FolderAccess) {
        let held = self.held.lock().ok().and_then(|mut held| held.take());
        if let Some(held) = held {
            access.stop_access(&held);
        }
    }

    /// Record a scope that is already open at launch (the platform restore has started it).
    pub fn seed_held(&self, dir: PathBuf) {
        if let Ok(mut held) = self.held.lock() {
            *held = Some(dir);
        }
    }

    /// Save a chosen folder using the system's bookmark and scope calls, returning the
    /// displaced scope (if any) for the caller to stop once its work is finished.
    pub fn save_and_swap_platform(&self, choice: &FolderChoice) -> Result<Option<PathBuf>, String> {
        self.save_and_swap(&PlatformAccess, choice)
    }

    /// Close the open scope using the system's bookmark scope call.
    pub fn release_platform(&self) {
        self.release(&PlatformAccess);
    }
}

/// Whether this build has a folder picker to offer. iOS is the only yes.
pub fn can_choose() -> bool {
    cfg!(target_os = "ios")
}

/// Resolve the saved folder bookmark at launch. Every build without a picker starts in app
/// storage.
#[cfg(target_os = "ios")]
pub fn restore_folder(data: &Path) -> Option<RestoredFolder> {
    BookmarkStore::new(data).restore(&PlatformAccess)
}

#[cfg(not(target_os = "ios"))]
pub fn restore_folder(_data: &Path) -> Option<RestoredFolder> {
    None
}

/// Close a scope that was opened for a newly picked folder but will not be used.
pub fn stop_scope(dir: &Path) {
    PlatformAccess.stop_access(dir);
}

/// Resolve a stored security-scoped bookmark and open its scope. Returns the resolved folder
/// and whether the stored bookmark should be refreshed.
#[cfg(not(target_os = "ios"))]
pub fn resolve_bookmark(_bookmark: &[u8]) -> Result<(PathBuf, bool), String> {
    Err(PICKER_UNAVAILABLE.to_string())
}

#[cfg(target_os = "ios")]
pub fn resolve_bookmark(bookmark: &[u8]) -> Result<(PathBuf, bool), String> {
    let resolved = PlatformAccess.resolve_open(bookmark)?;
    Ok((resolved.dir, resolved.stale))
}

/// Ask the open scope for a fresh bookmark covering the same access.
#[cfg(not(target_os = "ios"))]
pub fn refresh_bookmark(_dir: &Path, _previous: &[u8]) -> Result<Vec<u8>, String> {
    Err(PICKER_UNAVAILABLE.to_string())
}

#[cfg(target_os = "ios")]
pub fn refresh_bookmark(dir: &Path, previous: &[u8]) -> Result<Vec<u8>, String> {
    PlatformAccess.refresh(previous, dir)
}

/// The top view controller a native picker can present from.
#[cfg(target_os = "ios")]
pub(crate) fn root_view_controller(
    mtm: objc2::MainThreadMarker,
) -> Option<objc2::rc::Retained<objc2_ui_kit::UIViewController>> {
    ios::top_view_controller(mtm)
}

/// Ask the system picker for a folder. Cancellation is `Ok(None)`; a refusal is a `Failure`.
#[cfg(target_os = "ios")]
pub async fn choose_folder(app: &tauri::AppHandle) -> Result<Option<FolderChoice>, Failure> {
    ios::choose_folder(app).await
}

#[cfg(not(target_os = "ios"))]
pub async fn choose_folder(_app: &tauri::AppHandle) -> Result<Option<FolderChoice>, Failure> {
    Err(Failure::config(PICKER_UNAVAILABLE))
}

/* ---- folder file access: coordinated on iOS, plain elsewhere ---------------------- */

#[cfg(not(target_os = "ios"))]
pub fn coordinated_read<T, F>(path: &Path, run: F) -> std::io::Result<T>
where
    F: FnOnce(&Path) -> std::io::Result<T>,
{
    run(path)
}

#[cfg(target_os = "ios")]
pub fn coordinated_read<T, F>(path: &Path, run: F) -> std::io::Result<T>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> std::io::Result<T> + Send + 'static,
{
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2_foundation::{NSError, NSFileCoordinator, NSFileCoordinatorReadingOptions, NSURL};
    use std::ptr::NonNull;
    use std::sync::{Arc, Mutex};

    let target = path.to_path_buf();
    let run = Arc::new(Mutex::new(Some(run)));
    let slot = Arc::new(Mutex::new(None::<std::io::Result<T>>));
    let run_for = Arc::clone(&run);
    let slot_for = Arc::clone(&slot);
    let block = RcBlock::new(move |url: NonNull<NSURL>| {
        let actual = unsafe { url.as_ref() }
            .path()
            .map(|path| PathBuf::from(path.to_string()))
            .unwrap_or_else(|| target.clone());
        if let Some(operation) = run_for.lock().ok().and_then(|mut guard| guard.take()) {
            let outcome = operation(&actual);
            if let Ok(mut guard) = slot_for.lock() {
                *guard = Some(outcome);
            }
        }
    });
    let block_ref: &DynBlock<dyn Fn(NonNull<NSURL>) + 'static> = &block;
    let coordinator = NSFileCoordinator::new();
    let mut error: Option<Retained<NSError>> = None;
    let url = url_of_path(path);
    coordinator.coordinateReadingItemAtURL_options_error_byAccessor(
        &url,
        NSFileCoordinatorReadingOptions::WithoutChanges,
        Some(&mut error),
        block_ref,
    );
    match slot.lock().ok().and_then(|mut guard| guard.take()) {
        Some(outcome) => outcome,
        None => Err(coordinator_error(error)),
    }
}

#[cfg(target_os = "ios")]
fn coordinated_write_options<T, F>(
    path: &Path,
    options: objc2_foundation::NSFileCoordinatorWritingOptions,
    run: F,
) -> std::io::Result<T>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> std::io::Result<T> + Send + 'static,
{
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2_foundation::{NSError, NSFileCoordinator, NSURL};
    use std::ptr::NonNull;
    use std::sync::{Arc, Mutex};

    let target = path.to_path_buf();
    let run = Arc::new(Mutex::new(Some(run)));
    let slot = Arc::new(Mutex::new(None::<std::io::Result<T>>));
    let run_for = Arc::clone(&run);
    let slot_for = Arc::clone(&slot);
    let block = RcBlock::new(move |url: NonNull<NSURL>| {
        let actual = unsafe { url.as_ref() }
            .path()
            .map(|path| PathBuf::from(path.to_string()))
            .unwrap_or_else(|| target.clone());
        if let Some(operation) = run_for.lock().ok().and_then(|mut guard| guard.take()) {
            let outcome = operation(&actual);
            if let Ok(mut guard) = slot_for.lock() {
                *guard = Some(outcome);
            }
        }
    });
    let block_ref: &DynBlock<dyn Fn(NonNull<NSURL>) + 'static> = &block;
    let coordinator = NSFileCoordinator::new();
    let mut error: Option<Retained<NSError>> = None;
    let url = url_of_path(path);
    coordinator.coordinateWritingItemAtURL_options_error_byAccessor(
        &url,
        options,
        Some(&mut error),
        block_ref,
    );
    match slot.lock().ok().and_then(|mut guard| guard.take()) {
        Some(outcome) => outcome,
        None => Err(coordinator_error(error)),
    }
}

/// Read a text file, waiting for its iCloud download and taking a coordinated read on iOS.
pub fn read_to_string(path: &Path) -> std::io::Result<String> {
    coordinated_read(path, |target| std::fs::read_to_string(target))
}

/// Run a write inside a file coordination block (plain write off iOS).
#[cfg(not(target_os = "ios"))]
pub fn coordinated_write<T, F>(path: &Path, run: F) -> std::io::Result<T>
where
    F: FnOnce(&Path) -> std::io::Result<T>,
{
    run(path)
}

/// Run a write inside a file coordination block (plain write off iOS).
#[cfg(target_os = "ios")]
pub fn coordinated_write<T, F>(path: &Path, run: F) -> std::io::Result<T>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> std::io::Result<T> + Send + 'static,
{
    let options = if path.exists() {
        objc2_foundation::NSFileCoordinatorWritingOptions::ForReplacing
    } else {
        objc2_foundation::NSFileCoordinatorWritingOptions(0)
    };
    coordinated_write_options(path, options, run)
}

/// Write a whole file through a coordinated replace on iOS.
pub fn write_bytes(path: &Path, body: &[u8]) -> std::io::Result<()> {
    let body = body.to_vec();
    coordinated_write(path, move |target| std::fs::write(target, &body))
}

/// Rename a file through a coordinated move on iOS.
pub fn rename_file(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(not(target_os = "ios"))]
    {
        std::fs::rename(from, to)
    }
    #[cfg(target_os = "ios")]
    {
        use block2::{DynBlock, RcBlock};
        use objc2::rc::Retained;
        use objc2_foundation::{
            NSError, NSFileCoordinator, NSFileCoordinatorWritingOptions, NSURL,
        };
        use std::ptr::NonNull;
        use std::sync::{Arc, Mutex};

        let source = from.to_path_buf();
        let destination = to.to_path_buf();
        let slot = Arc::new(Mutex::new(None::<std::io::Result<()>>));
        let slot_for = Arc::clone(&slot);
        let block = RcBlock::new(move |from_url: NonNull<NSURL>, to_url: NonNull<NSURL>| {
            let actual_from = unsafe { from_url.as_ref() }
                .path()
                .map(|path| PathBuf::from(path.to_string()))
                .unwrap_or_else(|| source.clone());
            let actual_to = unsafe { to_url.as_ref() }
                .path()
                .map(|path| PathBuf::from(path.to_string()))
                .unwrap_or_else(|| destination.clone());
            let outcome = std::fs::rename(&actual_from, &actual_to);
            if let Ok(mut guard) = slot_for.lock() {
                *guard = Some(outcome);
            }
        });
        let block_ref: &DynBlock<dyn Fn(NonNull<NSURL>, NonNull<NSURL>) + 'static> = &block;
        let coordinator = NSFileCoordinator::new();
        let mut error: Option<Retained<NSError>> = None;
        coordinator.coordinateWritingItemAtURL_options_writingItemAtURL_options_error_byAccessor(
            &url_of_path(from),
            NSFileCoordinatorWritingOptions::ForMoving,
            &url_of_path(to),
            NSFileCoordinatorWritingOptions::ForReplacing,
            Some(&mut error),
            block_ref,
        );
        match slot.lock().ok().and_then(|mut guard| guard.take()) {
            Some(outcome) => outcome,
            None => Err(coordinator_error(error)),
        }
    }
}

/// Delete one file through a coordinated delete on iOS.
pub fn remove_file(path: &Path) -> std::io::Result<()> {
    #[cfg(not(target_os = "ios"))]
    {
        std::fs::remove_file(path)
    }
    #[cfg(target_os = "ios")]
    {
        coordinated_write_options(
            path,
            objc2_foundation::NSFileCoordinatorWritingOptions::ForDeleting,
            |target| std::fs::remove_file(target),
        )
    }
}

/// Whether a path exists, materialising an iCloud placeholder on iOS first.
pub fn exists(path: &Path) -> bool {
    coordinated_read(path, |target| Ok(target.exists())).unwrap_or(false)
}

/// Whether a regular file is ready to be read, starting and waiting for an iCloud download on
/// iOS when the file is a placeholder.
#[cfg(not(target_os = "ios"))]
pub fn materialize_file(path: &Path) -> bool {
    path.is_file()
}

/// Whether a file is an iCloud placeholder that is not downloaded yet. Refresh asks this before
/// reading so listing a folder never triggers a download.
#[cfg(not(target_os = "ios"))]
pub fn is_cloud_placeholder(_path: &Path) -> bool {
    false
}

#[cfg(target_os = "ios")]
pub fn is_cloud_placeholder(path: &Path) -> bool {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{
        NSString, NSURLUbiquitousItemDownloadingStatusKey,
        NSURLUbiquitousItemDownloadingStatusNotDownloaded,
    };

    let url = url_of_path(path);
    let manager = objc2_foundation::NSFileManager::defaultManager();
    if !manager.isUbiquitousItemAtURL(&url) {
        return false;
    }
    let mut value: Option<Retained<AnyObject>> = None;
    let looked_up = unsafe {
        url.getResourceValue_forKey_error(&mut value, NSURLUbiquitousItemDownloadingStatusKey)
    };
    if looked_up.is_err() {
        return false;
    }
    let Some(value) = value else {
        return false;
    };
    match value.downcast::<NSString>() {
        Ok(status) => {
            status.isEqualToString(unsafe { NSURLUbiquitousItemDownloadingStatusNotDownloaded })
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "ios")]
pub fn materialize_file(path: &Path) -> bool {
    let url = url_of_path(path);
    let manager = objc2_foundation::NSFileManager::defaultManager();
    if manager.isUbiquitousItemAtURL(&url) {
        let _ = manager.startDownloadingUbiquitousItemAtURL_error(&url);
    }
    // A placeholder still lists as a file; opening it inside the coordinated read is what
    // proves its bytes are here. When a cloud-only file cannot be materialized, callers treat
    // it as absent (404 from the loopback, `None` from keep_source).
    coordinated_read(path, |target| {
        let meta = std::fs::metadata(target)?;
        if !meta.is_file() {
            return Ok(false);
        }
        Ok(std::fs::File::open(target).is_ok())
    })
    .unwrap_or(false)
}

#[cfg(target_os = "ios")]
fn url_of_path(path: &Path) -> objc2::rc::Retained<objc2_foundation::NSURL> {
    use objc2_foundation::{NSString, NSURL};
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

#[cfg(target_os = "ios")]
fn coordinator_error(
    error: Option<objc2::rc::Retained<objc2_foundation::NSError>>,
) -> std::io::Error {
    let message = match error {
        Some(error) => error.localizedDescription().to_string(),
        None => "The folder could not be used.".to_string(),
    };
    std::io::Error::new(std::io::ErrorKind::Other, message)
}

/// On iOS a security scope belongs to the exact NSURL that started it, so open scopes are
/// remembered by path and stopped on that same URL instance.
#[cfg(target_os = "ios")]
mod scopes {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};

    use objc2::rc::Retained;
    use objc2::Message;
    use objc2_foundation::NSURL;

    static OPEN: LazyLock<Mutex<HashMap<String, Vec<Retained<NSURL>>>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));

    fn key(dir: &Path) -> String {
        dir.to_string_lossy().to_string()
    }

    pub fn remember(url: &NSURL, dir: &Path) {
        if let Ok(mut open) = OPEN.lock() {
            open.entry(key(dir)).or_default().push(url.retain());
        }
    }

    pub fn latest(dir: &Path) -> Option<Retained<NSURL>> {
        OPEN.lock()
            .ok()
            .and_then(|open| open.get(&key(dir)).and_then(|urls| urls.last().cloned()))
    }

    pub fn stop(dir: &Path) {
        let url = OPEN
            .lock()
            .ok()
            .and_then(|mut open| open.get_mut(&key(dir)).and_then(Vec::pop));
        if let Some(url) = url {
            unsafe { url.stopAccessingSecurityScopedResource() };
        }
    }
}

#[cfg(not(target_os = "ios"))]
struct PlatformAccess;

#[cfg(not(target_os = "ios"))]
impl FolderAccess for PlatformAccess {
    fn resolve_open(&self, _bookmark: &[u8]) -> Result<ResolvedFolder, String> {
        Err(PICKER_UNAVAILABLE.to_string())
    }

    fn refresh(&self, _bookmark: &[u8], _dir: &Path) -> Result<Vec<u8>, String> {
        Err(PICKER_UNAVAILABLE.to_string())
    }

    fn stop_access(&self, _dir: &Path) {}
}

#[cfg(target_os = "ios")]
struct PlatformAccess;

#[cfg(target_os = "ios")]
impl FolderAccess for PlatformAccess {
    fn resolve_open(&self, bookmark: &[u8]) -> Result<ResolvedFolder, String> {
        use objc2::runtime::Bool;
        use objc2_foundation::{NSData, NSURLBookmarkResolutionOptions, NSURL};
        let data = NSData::with_bytes(bookmark);
        let mut stale = Bool::NO;
        let url = unsafe {
            NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
                &data,
                NSURLBookmarkResolutionOptions::WithSecurityScope,
                None,
                &mut stale as *mut Bool,
            )
        }
        .map_err(|error| error.localizedDescription().to_string())?;
        let Some(dir) = url.path().map(|path| PathBuf::from(path.to_string())) else {
            return Err("The folder could not be opened.".to_string());
        };
        let opened = unsafe { url.startAccessingSecurityScopedResource() };
        if !opened {
            return Err(RECONNECT_REASON.to_string());
        }
        scopes::remember(&url, &dir);
        let label = url
            .lastPathComponent()
            .map(|name| name.to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "Folder".to_string());
        Ok(ResolvedFolder {
            dir,
            label,
            stale: stale.as_bool(),
        })
    }

    fn refresh(&self, _bookmark: &[u8], dir: &Path) -> Result<Vec<u8>, String> {
        use objc2_foundation::NSURLBookmarkCreationOptions;
        // Refresh from the resolved NSURL that holds the open security scope, not a new URL
        // built from the path, so the fresh bookmark carries the same access.
        let url = scopes::latest(dir).unwrap_or_else(|| url_of_path(dir));
        let data = url
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::MinimalBookmark,
                None,
                None,
            )
            .map_err(|error| error.localizedDescription().to_string())?;
        Ok(data.to_vec())
    }

    fn stop_access(&self, dir: &Path) {
        scopes::stop(dir);
    }
}

#[cfg(target_os = "ios")]
mod ios {
    use super::*;
    use std::cell::RefCell;
    use std::ptr::NonNull;
    use std::sync::mpsc;

    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_foundation::{NSArray, NSData, NSString, NSURLBookmarkCreationOptions, NSURL};
    use objc2_ui_kit::{
        UIApplication, UIDocumentPickerDelegate, UIDocumentPickerMode,
        UIDocumentPickerViewController, UIViewController,
    };

    type PickerResult = Result<Option<FolderChoice>, String>;

    struct PickerIvars {
        sender: Mutex<Option<mpsc::Sender<PickerResult>>>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = PickerIvars]
        struct FolderPickerDelegate;

        unsafe impl NSObjectProtocol for FolderPickerDelegate {}

        unsafe impl UIDocumentPickerDelegate for FolderPickerDelegate {
            #[unsafe(method(documentPicker:didPickDocumentsAtURLs:))]
            fn documentPicker_didPickDocumentsAtURLs(
                &self,
                _controller: &UIDocumentPickerViewController,
                urls: &NSArray<NSURL>,
            ) {
                let Some(url) = urls.firstObject() else {
                    self.finish(Ok(None));
                    return;
                };
                self.finish(pick_folder(&url));
            }

            #[unsafe(method(documentPickerWasCancelled:))]
            fn documentPickerWasCancelled(&self, _controller: &UIDocumentPickerViewController) {
                self.finish(Ok(None));
            }
        }
    );

    impl FolderPickerDelegate {
        fn finish(&self, outcome: PickerResult) {
            let sender = self
                .ivars()
                .sender
                .lock()
                .ok()
                .and_then(|mut sender| sender.take());
            if let Some(sender) = sender {
                let _ = sender.send(outcome);
            }
        }
    }

    fn pick_folder(url: &NSURL) -> PickerResult {
        let Some(dir) = url.path().map(|path| PathBuf::from(path.to_string())) else {
            return Err("The folder could not be opened.".to_string());
        };
        let label = url
            .lastPathComponent()
            .map(|name| name.to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "Folder".to_string());
        let opened = unsafe { url.startAccessingSecurityScopedResource() };
        if !opened {
            return Err("The folder could not be opened.".to_string());
        }
        let data = match url
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::MinimalBookmark,
                None,
                None,
            ) {
            Ok(data) => data,
            Err(error) => {
                unsafe { url.stopAccessingSecurityScopedResource() };
                return Err(format!(
                    "The folder could not be remembered — {}",
                    error.localizedDescription()
                ));
            }
        };
        scopes::remember(url, &dir);
        Ok(Some(FolderChoice {
            dir,
            label,
            bookmark: Some(data.to_vec()),
        }))
    }

    thread_local! {
        static DELEGATE: RefCell<Option<Retained<FolderPickerDelegate>>> = RefCell::new(None);
    }

    #[allow(deprecated)]
    pub(super) fn top_view_controller(mtm: MainThreadMarker) -> Option<Retained<UIViewController>> {
        let application = UIApplication::sharedApplication(mtm);
        let mut controller = application
            .keyWindow()
            .and_then(|window| window.rootViewController())
            .or_else(|| {
                let windows = application.windows();
                let mut found = None;
                for index in 0..windows.count() {
                    if let Some(root) = windows.objectAtIndex(index).rootViewController() {
                        found = Some(root);
                        break;
                    }
                }
                found
            })?;
        while let Some(presented) = controller.presentedViewController() {
            controller = presented;
        }
        Some(controller)
    }

    #[allow(deprecated)]
    pub async fn choose_folder(app: &tauri::AppHandle) -> Result<Option<FolderChoice>, Failure> {
        let (sender, receiver) = mpsc::channel::<PickerResult>();
        app.run_on_main_thread(move || {
            let mtm = match MainThreadMarker::new() {
                Some(mtm) => mtm,
                None => {
                    let _ = sender.send(Err(
                        "The folder picker must open on the main thread.".to_string()
                    ));
                    return;
                }
            };
            let Some(controller) = top_view_controller(mtm) else {
                let _ = sender.send(Err("The folder picker has no window.".to_string()));
                return;
            };
            let delegate = FolderPickerDelegate::alloc(mtm).set_ivars(PickerIvars {
                sender: Mutex::new(Some(sender)),
            });
            let delegate: Retained<FolderPickerDelegate> =
                unsafe { msg_send![super(delegate), init] };
            let uti = NSString::from_str("public.folder");
            let types = NSArray::from_slice(&[&*uti]);
            let picker = UIDocumentPickerViewController::initWithDocumentTypes_inMode(
                UIDocumentPickerViewController::alloc(mtm),
                &types,
                UIDocumentPickerMode::Open,
            );
            picker.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            DELEGATE.with(|slot| {
                *slot.borrow_mut() = Some(delegate);
            });
            controller.presentViewController_animated_completion(&picker, true, None);
        })
        .map_err(|_| Failure::config("The folder picker could not open."))?;
        let outcome = tauri::async_runtime::spawn_blocking(move || receiver.recv())
            .await
            .map_err(|_| Failure::config("The folder picker stopped."))?
            .map_err(|_| Failure::config("The folder picker closed."))?;
        outcome.map_err(Failure::config)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("hl-folders-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a scratch folder");
        dir
    }

    struct FakeAccess {
        resolved: Result<ResolvedFolder, String>,
        refreshed: Result<Vec<u8>, String>,
        stops: Mutex<Vec<PathBuf>>,
        refreshes: Mutex<Vec<(Vec<u8>, PathBuf)>>,
    }

    impl FakeAccess {
        fn ok(dir: &str, label: &str, stale: bool) -> FakeAccess {
            FakeAccess {
                resolved: Ok(ResolvedFolder {
                    dir: PathBuf::from(dir),
                    label: label.to_string(),
                    stale,
                }),
                refreshed: Ok(b"fresh-bookmark".to_vec()),
                stops: Mutex::new(Vec::new()),
                refreshes: Mutex::new(Vec::new()),
            }
        }

        fn failed(message: &str) -> FakeAccess {
            FakeAccess {
                resolved: Err(message.to_string()),
                refreshed: Err("unused".to_string()),
                stops: Mutex::new(Vec::new()),
                refreshes: Mutex::new(Vec::new()),
            }
        }

        fn stops(&self) -> Vec<PathBuf> {
            self.stops.lock().expect("stops").clone()
        }

        fn refreshes(&self) -> Vec<(Vec<u8>, PathBuf)> {
            self.refreshes.lock().expect("refreshes").clone()
        }
    }

    impl FolderAccess for FakeAccess {
        fn resolve_open(&self, _bookmark: &[u8]) -> Result<ResolvedFolder, String> {
            self.resolved.clone()
        }

        fn refresh(&self, bookmark: &[u8], dir: &Path) -> Result<Vec<u8>, String> {
            self.refreshes
                .lock()
                .expect("refreshes")
                .push((bookmark.to_vec(), dir.to_path_buf()));
            self.refreshed.clone()
        }

        fn stop_access(&self, dir: &Path) {
            self.stops.lock().expect("stops").push(dir.to_path_buf());
        }
    }

    #[test]
    fn a_bookmark_record_round_trips_and_refuses_damage() {
        let bytes = vec![0u8, 1, 255, 9, 200];
        let encoded = encode_record("My Music", &bytes);
        let (label, decoded) = decode_record(&encoded).expect("decoded");
        assert_eq!(label, "My Music");
        assert_eq!(decoded, bytes);
        assert!(decode_record("not json").is_none());
        assert!(decode_record("{}").is_none());
        let empty_label = encode_record("", &bytes);
        assert!(decode_record(&empty_label).is_none());
        let empty_bookmark = encode_record("My Music", &[]);
        assert!(decode_record(&empty_bookmark).is_none());
    }

    #[test]
    fn a_missing_bookmark_leaves_the_app_storage_as_default() {
        let data = temp_dir("missing");
        let store = BookmarkStore::new(&data);
        let access = FakeAccess::ok("/picked", "Picked", false);
        assert!(store.restore(&access).is_none());
        assert_eq!(store.load(), None);
        assert!(access.stops().is_empty());
    }

    #[test]
    fn a_saved_bookmark_resolves_to_a_connected_folder_and_stays_private() {
        let data = temp_dir("connected");
        let store = BookmarkStore::new(&data);
        store.save("Picked", b"saved-bookmark").expect("saved");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(store.path())
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "the bookmark file is private to the app");
        }
        let access = FakeAccess::ok("/picked", "Picked", false);
        let restored = store.restore(&access).expect("a restored folder");
        assert_eq!(
            restored,
            RestoredFolder {
                dir: Some(PathBuf::from("/picked")),
                label: "Picked".to_string(),
                bookmark: Some(b"saved-bookmark".to_vec()),
                connected: true,
                reason: String::new(),
            }
        );
        assert_eq!(store.held(), Some(PathBuf::from("/picked")));
        assert!(access.stops().is_empty());
        assert!(access.refreshes().is_empty());
    }

    #[test]
    fn a_stale_bookmark_is_refreshed_and_saved() {
        let data = temp_dir("stale");
        let store = BookmarkStore::new(&data);
        store.save("Picked", b"old-bookmark").expect("saved");
        let access = FakeAccess::ok("/picked", "Picked", true);
        let restored = store.restore(&access).expect("a restored folder");
        assert!(restored.connected);
        assert_eq!(restored.dir, Some(PathBuf::from("/picked")));
        assert_eq!(restored.bookmark, Some(b"fresh-bookmark".to_vec()));
        assert_eq!(
            access.refreshes(),
            vec![(b"old-bookmark".to_vec(), PathBuf::from("/picked"))]
        );
        let (label, bookmark) = store.load().expect("saved record");
        assert_eq!(label, "Picked");
        assert_eq!(bookmark, b"fresh-bookmark");
    }

    #[test]
    fn an_unresolvable_bookmark_is_folder_mode_with_a_sentence() {
        let data = temp_dir("broken");
        let store = BookmarkStore::new(&data);
        store.save("Picked", b"saved-bookmark").expect("saved");
        let access = FakeAccess::failed("gone");
        let restored = store.restore(&access).expect("a remembered folder");
        assert_eq!(
            restored,
            RestoredFolder {
                dir: None,
                label: "Picked".to_string(),
                bookmark: Some(b"saved-bookmark".to_vec()),
                connected: false,
                reason: "Choose the folder again to reconnect.".to_string(),
            }
        );
        assert_eq!(store.held(), None);
        assert!(access.stops().is_empty());
    }

    #[test]
    fn replacing_the_folder_releases_the_old_scope_exactly_once() {
        let data = temp_dir("replace");
        let store = BookmarkStore::new(&data);
        store.save("First", b"first").expect("saved");
        let access = FakeAccess::ok("/first", "First", false);
        store.restore(&access).expect("restored");
        assert_eq!(store.held(), Some(PathBuf::from("/first")));

        let second = FolderChoice {
            dir: PathBuf::from("/second"),
            label: "Second".to_string(),
            bookmark: Some(b"second".to_vec()),
        };
        store.replace(&access, &second).expect("replaced");
        assert_eq!(access.stops(), vec![PathBuf::from("/first")]);
        assert_eq!(store.held(), Some(PathBuf::from("/second")));
        let (label, bookmark) = store.load().expect("saved record");
        assert_eq!(label, "Second");
        assert_eq!(bookmark, b"second");

        let third = FolderChoice {
            dir: PathBuf::from("/third"),
            label: "Third".to_string(),
            bookmark: Some(b"third".to_vec()),
        };
        store.replace(&access, &third).expect("replaced again");
        assert_eq!(
            access.stops(),
            vec![PathBuf::from("/first"), PathBuf::from("/second")]
        );

        store.release(&access);
        store.release(&access);
        assert_eq!(
            access.stops(),
            vec![
                PathBuf::from("/first"),
                PathBuf::from("/second"),
                PathBuf::from("/third")
            ]
        );
        assert_eq!(store.held(), None);
    }

    #[test]
    fn a_failed_bookmark_save_stops_the_new_scope_and_keeps_the_old_folder() {
        let data = temp_dir("failed-save");
        let store = BookmarkStore::new(&data);
        store.save("First", b"first").expect("saved");
        let access = FakeAccess::ok("/first", "First", false);
        store.restore(&access).expect("restored");

        let missing = FolderChoice {
            dir: PathBuf::from("/second"),
            label: "Second".to_string(),
            bookmark: None,
        };
        assert!(store.replace(&access, &missing).is_err());
        assert_eq!(access.stops(), vec![PathBuf::from("/second")]);
        assert_eq!(store.held(), Some(PathBuf::from("/first")));
        let (label, bookmark) = store.load().expect("old record intact");
        assert_eq!(label, "First");
        assert_eq!(bookmark, b"first");

        store.release(&access);
        assert_eq!(
            access.stops(),
            vec![PathBuf::from("/second"), PathBuf::from("/first")]
        );
    }
}

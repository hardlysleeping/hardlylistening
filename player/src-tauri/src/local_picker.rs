//! Native pickers and security-scoped access for the local library.
//!
//! A picker here returns Rust-owned [`PickedLocation`] values to the catalogue and never to the
//! page: the Tauri commands only hand back counts and display metadata. Desktop opens the
//! system dialog from Rust (`rfd`, XDG portal backend on Linux); iOS presents
//! `UIDocumentPickerViewController` on the main thread and stores a security-scoped bookmark.
//! Tests substitute a fake [`Picker`] and [`ScopeAccess`] so the add/refresh/remove rules are
//! exercised without a window.

use std::path::{Path, PathBuf};

use crate::local_library::{SourceKind, SourceRecord, SOURCE_MISSING_REASON};

/// The sentence shown when a build has no picker to offer (Android, browser preview).
pub const PICKER_UNAVAILABLE: &str = "Choosing files is available on iPhone and desktop only.";

/// One file or folder the picker returned. Rust-private: never serialized to the page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PickedLocation {
    pub label: String,
    pub path: Option<String>,
    pub bookmark: Option<Vec<u8>>,
    pub identity: String,
}

/// A source opened for this process: resolved path plus a refreshed bookmark when iOS reports
/// the stored one stale.
pub struct OpenedSource {
    pub path: PathBuf,
    pub bookmark: Option<Vec<u8>>,
}

/// The system picker. Cancellation is `Ok(None)`; a refusal is `Err(sentence)`.
pub trait Picker: Send + Sync {
    fn pick_files(&self) -> Result<Option<Vec<PickedLocation>>, String>;
    fn pick_folder(&self) -> Result<Option<PickedLocation>, String>;
}

/// Where a source's security scope is opened, refreshed and released.
pub trait ScopeAccess {
    fn open(&self, source: &SourceRecord) -> Result<OpenedSource, String>;
    fn release(&self, source: &SourceRecord);
}

/// Whether this build offers the local library (`local_status().available`).
pub fn available() -> bool {
    cfg!(target_os = "ios") || !cfg!(target_os = "android")
}

pub fn platform_name() -> &'static str {
    if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "android") {
        "android"
    } else {
        "desktop"
    }
}

/* ---- desktop ---------------------------------------------------------------------- */

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub struct DesktopPicker;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
const AUDIO_FILTER: &[&str] = &[
    "mp3", "m4a", "aac", "flac", "ogg", "opus", "wav", "aiff", "aif", "wma", "alac", "webm",
];

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn canonical_location(path: PathBuf) -> Result<PickedLocation, String> {
    let canon = std::fs::canonicalize(&path).map_err(|_| SOURCE_MISSING_REASON.to_string())?;
    let label = canon
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Audio")
        .to_string();
    let text = canon.to_string_lossy().into_owned();
    Ok(PickedLocation {
        label,
        path: Some(text.clone()),
        bookmark: None,
        identity: text,
    })
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
impl Picker for DesktopPicker {
    fn pick_files(&self) -> Result<Option<Vec<PickedLocation>>, String> {
        let picked = rfd::FileDialog::new()
            .set_title("Choose audio files")
            .add_filter("Audio", AUDIO_FILTER)
            .pick_files();
        match picked {
            None => Ok(None),
            Some(paths) => {
                let mut locations = Vec::new();
                for path in paths {
                    locations.push(canonical_location(path)?);
                }
                Ok(Some(locations))
            }
        }
    }

    fn pick_folder(&self) -> Result<Option<PickedLocation>, String> {
        match rfd::FileDialog::new()
            .set_title("Choose a music folder")
            .pick_folder()
        {
            None => Ok(None),
            Some(path) => canonical_location(path).map(Some),
        }
    }
}

#[cfg(not(target_os = "ios"))]
pub struct DesktopScopes;

#[cfg(not(target_os = "ios"))]
impl ScopeAccess for DesktopScopes {
    fn open(&self, source: &SourceRecord) -> Result<OpenedSource, String> {
        let path = source
            .path
            .as_deref()
            .map(PathBuf::from)
            .ok_or_else(|| SOURCE_MISSING_REASON.to_string())?;
        let exists = match source.kind {
            SourceKind::File => path.is_file(),
            SourceKind::Folder => path.is_dir(),
        };
        if exists {
            Ok(OpenedSource {
                path,
                bookmark: None,
            })
        } else {
            Err(SOURCE_MISSING_REASON.to_string())
        }
    }

    fn release(&self, _source: &SourceRecord) {}
}

/* ---- platform factories ----------------------------------------------------------- */

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub fn platform_picker(
    _app: &tauri::AppHandle,
) -> Result<Box<dyn Picker>, crate::subsonic::Failure> {
    Ok(Box::new(DesktopPicker))
}

#[cfg(target_os = "ios")]
pub fn platform_picker(
    app: &tauri::AppHandle,
) -> Result<Box<dyn Picker>, crate::subsonic::Failure> {
    Ok(Box::new(IosPicker { app: app.clone() }))
}

#[cfg(target_os = "android")]
pub fn platform_picker(
    _app: &tauri::AppHandle,
) -> Result<Box<dyn Picker>, crate::subsonic::Failure> {
    Err(crate::subsonic::Failure::config(PICKER_UNAVAILABLE))
}

pub fn platform_scopes() -> Box<dyn ScopeAccess> {
    #[cfg(target_os = "ios")]
    {
        Box::new(IosScopes)
    }
    #[cfg(not(target_os = "ios"))]
    {
        Box::new(DesktopScopes)
    }
}

pub fn platform_io() -> Box<dyn crate::local_library::FileIo> {
    #[cfg(target_os = "ios")]
    {
        Box::new(IosIo)
    }
    #[cfg(not(target_os = "ios"))]
    {
        Box::new(crate::local_library::StdIo)
    }
}

/* ---- iOS: device picker, bookmarks, coordinated reads ---------------------------- */

#[cfg(target_os = "ios")]
pub struct IosPicker {
    app: tauri::AppHandle,
}

#[cfg(target_os = "ios")]
impl Picker for IosPicker {
    fn pick_files(&self) -> Result<Option<Vec<PickedLocation>>, String> {
        ios::present(&self.app, ios::PickerMode::Files)
    }

    fn pick_folder(&self) -> Result<Option<PickedLocation>, String> {
        ios::present(&self.app, ios::PickerMode::Folder)
            .map(|picked| picked.and_then(|mut list| list.drain(..).next()))
    }
}

#[cfg(target_os = "ios")]
pub struct IosScopes;

#[cfg(target_os = "ios")]
impl ScopeAccess for IosScopes {
    fn open(&self, source: &SourceRecord) -> Result<OpenedSource, String> {
        if let Some(bookmark) = &source.bookmark {
            let (path, stale) = crate::folders::resolve_bookmark(bookmark)
                .map_err(|_| SOURCE_MISSING_REASON.to_string())?;
            let exists = match source.kind {
                SourceKind::File => path.is_file(),
                SourceKind::Folder => path.is_dir(),
            };
            if !exists {
                crate::folders::stop_scope(&path);
                return Err(SOURCE_MISSING_REASON.to_string());
            }
            let fresh = if stale {
                match crate::folders::refresh_bookmark(&path, bookmark) {
                    Ok(data) => Some(data),
                    Err(error) => {
                        crate::folders::stop_scope(&path);
                        return Err(error);
                    }
                }
            } else {
                None
            };
            Ok(OpenedSource {
                path,
                bookmark: fresh,
            })
        } else if let Some(path) = source.path.as_deref().map(PathBuf::from) {
            let exists = match source.kind {
                SourceKind::File => path.is_file(),
                SourceKind::Folder => path.is_dir(),
            };
            if exists {
                Ok(OpenedSource {
                    path,
                    bookmark: None,
                })
            } else {
                Err(SOURCE_MISSING_REASON.to_string())
            }
        } else {
            Err(SOURCE_MISSING_REASON.to_string())
        }
    }

    fn release(&self, source: &SourceRecord) {
        if let Some(path) = source.path.as_deref() {
            crate::folders::stop_scope(Path::new(path));
        }
    }
}

#[cfg(target_os = "ios")]
pub struct IosIo;

#[cfg(target_os = "ios")]
impl crate::local_library::FileIo for IosIo {
    fn resolve_source(&self, source: &SourceRecord) -> Result<(), String> {
        let path = source
            .path
            .as_deref()
            .ok_or_else(|| SOURCE_MISSING_REASON.to_string())?;
        let exists = match source.kind {
            SourceKind::File => Path::new(path).is_file(),
            SourceKind::Folder => Path::new(path).is_dir(),
        };
        if exists {
            Ok(())
        } else {
            Err(SOURCE_MISSING_REASON.to_string())
        }
    }

    fn list_folder(&self, source: &SourceRecord) -> Result<Vec<String>, String> {
        crate::local_library::StdIo.list_folder(source)
    }

    fn stat(
        &self,
        source: &SourceRecord,
        relative_path: &str,
    ) -> Result<crate::local_library::FileStat, String> {
        crate::local_library::StdIo.stat(source, relative_path)
    }

    fn read(&self, source: &SourceRecord, relative_path: &str) -> Result<Vec<u8>, String> {
        let path = crate::local_library::track_path(source, relative_path)?;
        crate::folders::coordinated_read(&path, |target| std::fs::read(target))
            .map_err(|error| error.to_string())
    }

    fn read_range(
        &self,
        source: &SourceRecord,
        relative_path: &str,
        offset: u64,
        length: u64,
    ) -> Result<Vec<u8>, String> {
        let path = crate::local_library::track_path(source, relative_path)?;
        crate::folders::coordinated_read(&path, move |target| {
            use std::io::{Read, Seek, SeekFrom};
            let mut file = std::fs::File::open(target)?;
            let len = file.metadata()?.len();
            if offset >= len || length == 0 {
                return Ok(Vec::new());
            }
            let want = length.min(len - offset) as usize;
            file.seek(SeekFrom::Start(offset))?;
            let mut buffer = vec![0u8; want];
            file.read_exact(&mut buffer)?;
            Ok(buffer)
        })
        .map_err(|error| error.to_string())
    }

    fn identity(&self, source: &SourceRecord, relative_path: &str) -> Result<String, String> {
        crate::local_library::StdIo.identity(source, relative_path)
    }

    fn is_cloud_placeholder(&self, source: &SourceRecord, relative_path: &str) -> bool {
        match crate::local_library::track_path(source, relative_path) {
            Ok(path) => crate::folders::is_cloud_placeholder(&path),
            Err(_) => false,
        }
    }

    fn materialize(&self, source: &SourceRecord, relative_path: &str) -> Result<(), String> {
        let path = crate::local_library::track_path(source, relative_path)?;
        if crate::folders::materialize_file(&path) {
            Ok(())
        } else {
            Err("That file could not be downloaded.".to_string())
        }
    }

    fn read_path(&self, path: &Path) -> Result<Vec<u8>, String> {
        let target = path.to_path_buf();
        crate::folders::coordinated_read(&target, |actual| std::fs::read(actual))
            .map_err(|error| error.to_string())
    }
}

#[cfg(target_os = "ios")]
mod ios {
    use super::*;
    use std::cell::RefCell;
    use std::sync::mpsc;

    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_foundation::{NSArray, NSString, NSURLBookmarkCreationOptions, NSURL};
    use objc2_ui_kit::{
        UIDocumentPickerDelegate, UIDocumentPickerMode, UIDocumentPickerViewController,
    };

    #[derive(Clone, Copy, PartialEq, Eq)]
    pub(super) enum PickerMode {
        Files,
        Folder,
    }

    type PickerResult = Result<Option<Vec<PickedLocation>>, String>;

    struct PickerIvars {
        sender: std::sync::Mutex<Option<mpsc::Sender<PickerResult>>>,
        mode: PickerMode,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = PickerIvars]
        struct LocalPickerDelegate;

        unsafe impl NSObjectProtocol for LocalPickerDelegate {}

        unsafe impl UIDocumentPickerDelegate for LocalPickerDelegate {
            #[unsafe(method(documentPicker:didPickDocumentsAtURLs:))]
            fn documentPicker_didPickDocumentsAtURLs(
                &self,
                _controller: &UIDocumentPickerViewController,
                urls: &NSArray<NSURL>,
            ) {
                match self.ivars().mode {
                    PickerMode::Folder => {
                        let Some(url) = urls.firstObject() else {
                            self.finish(Ok(None));
                            return;
                        };
                        self.finish(pick_url(&url).map(|location| Some(vec![location])));
                    }
                    PickerMode::Files => {
                        let mut locations = Vec::new();
                        for url in urls.iter() {
                            match pick_url(&url) {
                                Ok(location) => locations.push(location),
                                Err(error) => {
                                    self.finish(Err(error));
                                    return;
                                }
                            }
                        }
                        self.finish(Ok(Some(locations)));
                    }
                }
            }

            #[unsafe(method(documentPickerWasCancelled:))]
            fn documentPickerWasCancelled(&self, _controller: &UIDocumentPickerViewController) {
                self.finish(Ok(None));
            }
        }
    );

    impl LocalPickerDelegate {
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

    /// Read the picked URL's bookmark and stop the temporary access opened just to make it.
    /// The catalogue opens its own scope from the bookmark afterwards.
    fn pick_url(url: &NSURL) -> Result<PickedLocation, String> {
        let Some(path) = url.path().map(|path| PathBuf::from(path.to_string())) else {
            return Err("That file could not be opened.".to_string());
        };
        let label = url
            .lastPathComponent()
            .map(|name| name.to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "Audio".to_string());
        let opened = unsafe { url.startAccessingSecurityScopedResource() };
        if !opened {
            return Err("That file could not be opened.".to_string());
        }
        let bookmark = match url
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::MinimalBookmark,
                None,
                None,
            ) {
            Ok(data) => data.to_vec(),
            Err(error) => {
                unsafe { url.stopAccessingSecurityScopedResource() };
                return Err(format!(
                    "That file could not be remembered — {}",
                    error.localizedDescription()
                ));
            }
        };
        unsafe { url.stopAccessingSecurityScopedResource() };
        let identity = std::fs::canonicalize(&path)
            .map(|canon| canon.to_string_lossy().into_owned())
            .unwrap_or_else(|_| path.to_string_lossy().into_owned());
        Ok(PickedLocation {
            label,
            path: None,
            bookmark: Some(bookmark),
            identity,
        })
    }

    thread_local! {
        static DELEGATE: RefCell<Option<Retained<LocalPickerDelegate>>> = RefCell::new(None);
    }

    #[allow(deprecated)]
    pub(super) fn present(
        app: &tauri::AppHandle,
        mode: PickerMode,
    ) -> Result<Option<Vec<PickedLocation>>, String> {
        let (sender, receiver) = mpsc::channel::<PickerResult>();
        app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                let _ = sender.send(Err("The picker must open on the main thread.".to_string()));
                return;
            };
            let Some(controller) = crate::folders::root_view_controller(mtm) else {
                let _ = sender.send(Err("The picker has no window.".to_string()));
                return;
            };
            let delegate = LocalPickerDelegate::alloc(mtm).set_ivars(PickerIvars {
                sender: std::sync::Mutex::new(Some(sender)),
                mode,
            });
            let delegate: Retained<LocalPickerDelegate> =
                unsafe { msg_send![super(delegate), init] };
            let uti_name = match mode {
                PickerMode::Folder => "public.folder",
                PickerMode::Files => "public.audio",
            };
            let uti = NSString::from_str(uti_name);
            let types = NSArray::from_slice(&[&*uti]);
            let picker = UIDocumentPickerViewController::initWithDocumentTypes_inMode(
                UIDocumentPickerViewController::alloc(mtm),
                &types,
                UIDocumentPickerMode::Open,
            );
            picker.setAllowsMultipleSelection(mode == PickerMode::Files);
            picker.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            DELEGATE.with(|slot| {
                *slot.borrow_mut() = Some(delegate);
            });
            controller.presentViewController_animated_completion(&picker, true, None);
        })
        .map_err(|_| "The picker could not open.".to_string())?;
        receiver
            .recv()
            .map_err(|_| "The picker closed.".to_string())?
    }
}

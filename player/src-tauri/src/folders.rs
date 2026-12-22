//! Folder-backed kept storage: the platform seam.
//!
//! The storage rules themselves — readable names, the folder manifest, reconcile, copy-verify —
//! live in `keep.rs` so they can be tested on any machine. This module is the only place that
//! talks to a system folder picker and security-scoped bookmarks. On iPhone that is the document
//! picker; every other build hides the control (`can_choose` is false) and choosing refuses with
//! a sentence rather than pretending.

use std::path::{Path, PathBuf};

use crate::subsonic::Failure;

/// The bookmark record lives in the app's own data folder, never in the person's music folder.
pub const BOOKMARK_FILE: &str = "kept-folder.bookmark";

/// What `keep_storage_choose` answers on a build with no folder picker.
pub const PICKER_UNAVAILABLE: &str = "Choosing a keep folder is available on iPhone only.";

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

/// Whether this build has a folder picker to offer. iOS is the only yes.
pub fn can_choose() -> bool {
    cfg!(target_os = "ios")
}

/// Resolve the saved folder bookmark at launch. The platform implementation arrives with the
/// iOS picker; every build without it starts in app storage.
pub fn restore_folder(_data: &Path) -> Option<RestoredFolder> {
    None
}

/// Ask the system picker for a folder. Cancellation is `Ok(None)`; a refusal is a `Failure`.
/// The iOS document-picker implementation fills this in; elsewhere it answers with its sentence.
pub async fn choose_folder(_app: &tauri::AppHandle) -> Result<Option<FolderChoice>, Failure> {
    if can_choose() {
        return Err(Failure::config(
            "The folder picker is not available in this build.",
        ));
    }
    Err(Failure::config(PICKER_UNAVAILABLE))
}

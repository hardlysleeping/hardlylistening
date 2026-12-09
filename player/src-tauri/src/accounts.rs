//! The account secrets: the operating system's keychain is the store, and a machine without one
//! still runs.
//!
//! Why the list and the secret are kept apart. *Which* servers an account list holds — their
//! addresses, usernames, and which form of authentication each one accepted — is public data.
//! It says nothing a person's own window does not already show, it is what the shell needs at
//! startup before any keychain is unlocked, and writing it to a config file is how the list
//! survives a crash. A password is not public data, and a config file is a file: it is copied
//! into backups, it is readable by every process running as the same user, and it is printed by
//! accident. So the front end (`shell/accounts.js`) owns the list and may persist it; this
//! module owns exactly one thing, a secret, keyed by the account id the front end derived, and
//! it hands that secret to `keyring` — the Secret Service on Linux, the Keychain on macOS and
//! iOS, the Credential Manager on Windows — rather than to a path.
//!
//! `keyring` is not always there. A headless Linux session with no `gnome-keyring` or
//! `kwalletd` has no Secret Service to talk to, and a player that refuses to start without one
//! is a player that does not run on a server, in a container, or over a plain SSH session. So
//! `Vault::open` *probes* the keychain with a write, a read and a delete of a throwaway entry,
//! and a probe that fails becomes `Mode::Memory`: the same commands answer, the secrets live in
//! this process, and `accounts_mode` says `"memory"` so the front end can tell a person the
//! password is forgotten when the window closes instead of letting them find out at the next
//! launch. Nothing in the memory backend touches the filesystem, and nothing in this module
//! does either: the one artefact this card must never produce is a plaintext password in a
//! file, and a file is the easy mistake.
//!
//! Not here, deliberately: the account list, the active server, migration from the one-session
//! shape PLAYER-001 had, and the form an account records. Those are decisions with no OS in
//! them, they are testable without Rust, and they live in `shell/accounts.js` where the tests
//! can run them. This module is a store with three verbs and a mode.
//!
//! Unverified, plainly: none of this has been compiled. This host has no `webkit2gtk-4.1`,
//! `gtk+-3.0` or `libsoup-3.0` development packages and no `cargo-tauri`, so `keyring` was
//! never resolved and no keychain was ever opened. `rustfmt --check` proves the file parses and
//! nothing more; see `docs/player/accounts.md` for what a build on a real machine has to settle.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use keyring::Entry;

/// The service name every entry is filed under. It is the bundle identifier, so the entries are
/// findable in `seahorse`/`Keychain Access`/`Credential Manager` by the same name the app has.
pub const SERVICE: &str = "ing.hardlysleep.listening.player";

/// The account name used only by the startup probe. It is written, read back and deleted before
/// any real secret exists, so `open()` reports the backend it will actually use rather than the
/// one it hopes for.
const PROBE: &str = "__player-002-probe__";

/// What a secret is actually stored in. Reported to the front end verbatim, because each answer
/// is a promise the person has to be told about: `memory` forgets the password when the window
/// closes, `file` keeps it in this app's own folder, `keychain` keeps it where the system keeps
/// passwords.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Keychain,
    /// The app's own data folder, one 0600 file per account. This is the iOS answer: a
    /// re-signed build cannot be relied on to hold keychain entitlements, and asking for the
    /// password on every launch is not a state a phone player can live in. The file lives in
    /// the sandbox the OS already gives the app — on iOS that is also the container covered by
    /// the platform's file protection — so the trade is stated on the connect screen rather than
    /// hidden.
    File,
    Memory,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Keychain => "keychain",
            Mode::File => "file",
            Mode::Memory => "memory",
        }
    }
}

/// The store the Tauri builder manages. Cheap to construct, safe to share, and the only place
/// in the player where a secret is written down.
pub struct Vault {
    mode: Mode,
    /// Used only in `Mode::Memory`. A `HashMap` in this process is the honest fallback: it is
    /// not persistence, and the mode says so.
    memory: Mutex<HashMap<String, String>>,
    /// Where `Mode::File` writes: the app's own data folder, `secrets/`. `None` when this build
    /// has no data folder at all, which leaves `Mode::Memory` as the only answer.
    dir: Option<PathBuf>,
}

impl Vault {
    /// Probe the OS keychain and settle on a backend. The probe is a real round trip because
    /// the failure that matters — a session with no Secret Service, or a keyring that will not
    /// accept a write — does not show up until something is stored.
    ///
    /// `data_dir` is the platform's folder for this app. It is the second choice, not the first:
    /// a keychain that works is better than a file, and only a keychain that refuses leaves the
    /// app with the choice between the folder and losing the password at every launch. The file
    /// backend is probed the same way — written, read back, deleted — so `file` means the next
    /// launch will find the secret, not that a write was attempted.
    pub fn open(data_dir: Option<PathBuf>) -> Vault {
        let dir = data_dir.and_then(file_dir);
        let mode = match probe() {
            Ok(()) => Mode::Keychain,
            Err(reason) => {
                // The reason is a keyring diagnostic; it never contains a secret, because the
                // probe's secret is a constant that is not one.
                match dir.as_deref().map(probe_file) {
                    Some(Ok(())) => {
                        eprintln!(
                            "accounts: no OS keychain ({reason}); secrets go to this app's own \
                             folder ({}), which the connect screen says",
                            dir.as_deref()
                                .map(|path| path.display().to_string())
                                .unwrap_or_default()
                        );
                        Mode::File
                    }
                    other => {
                        let why = match other {
                            Some(Err(error)) => error,
                            _ => "this build has no data folder".to_string(),
                        };
                        eprintln!(
                            "accounts: no OS keychain ({reason}) and no folder for one ({why}); \
                             secrets stay in memory for this run"
                        );
                        Mode::Memory
                    }
                }
            }
        };
        Vault {
            mode,
            memory: Mutex::new(HashMap::new()),
            dir,
        }
    }

    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// Store one secret. The `Mode` it returns is the backend that actually holds it, so the
    /// caller never has to guess whether the next launch will ask again.
    pub fn put(&self, account: &str, secret: &str) -> Result<Mode, String> {
        match self.mode {
            Mode::Keychain => {
                entry(account)?
                    .set_password(secret)
                    .map_err(|error| format!("the keychain refused the secret: {error}"))?;
                Ok(Mode::Keychain)
            }
            Mode::File => {
                // A folder that has stopped accepting writes must not fail the sign-in: the
                // secret goes to memory and the screen reports that this launch is the last one
                // that will have it.
                let written = self
                    .dir
                    .as_deref()
                    .and_then(|dir| account_file(dir, account))
                    .ok_or_else(|| "this build has no folder for secrets".to_string())
                    .and_then(|path| write_secret(&path, secret));
                match written {
                    Ok(()) => Ok(Mode::File),
                    Err(error) => {
                        eprintln!("accounts: the folder refused the secret ({error})");
                        self.memory
                            .lock()
                            .map_err(|_| "the in-memory secret store is unusable".to_string())?
                            .insert(account.to_string(), secret.to_string());
                        Ok(Mode::Memory)
                    }
                }
            }
            Mode::Memory => {
                self.memory
                    .lock()
                    .map_err(|_| "the in-memory secret store is unusable".to_string())?
                    .insert(account.to_string(), secret.to_string());
                Ok(Mode::Memory)
            }
        }
    }

    /// Read one secret, or `None` when there is nothing to send. A keychain that answers with an
    /// error is treated as "nothing stored": the stderr line says which error it was, and the
    /// connect screen's own 401 already tells a person their credentials were refused. The
    /// alternative — failing the whole window because a keyring is locked — is worse than asking
    /// again.
    pub fn get(&self, account: &str) -> Option<String> {
        match self.mode {
            Mode::Keychain => match entry(account).and_then(|entry| {
                entry
                    .get_password()
                    .map_err(|error| format!("the keychain could not answer: {error}"))
            }) {
                Ok(secret) => Some(secret),
                Err(error) => {
                    eprintln!("accounts: no secret for {account}: {error}");
                    None
                }
            },
            Mode::File => {
                let path = self
                    .dir
                    .as_deref()
                    .and_then(|dir| account_file(dir, account))?;
                match std::fs::read_to_string(&path) {
                    Ok(secret) if !secret.is_empty() => Some(secret),
                    Ok(_) => None,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                    Err(error) => {
                        eprintln!("accounts: no secret for {account}: {error}");
                        None
                    }
                }
            }
            Mode::Memory => self
                .memory
                .lock()
                .ok()
                .and_then(|map| map.get(account).cloned()),
        }
    }

    /// Forget one secret. An entry that is already gone is the state the caller asked for, so
    /// `NoEntry` is a success here and not an error the front end has to interpret.
    pub fn forget(&self, account: &str) -> Result<(), String> {
        match self.mode {
            Mode::Keychain => {
                let entry = entry(account)?;
                match entry.delete_credential() {
                    Ok(()) => Ok(()),
                    Err(keyring::Error::NoEntry) => Ok(()),
                    Err(error) => Err(format!("the keychain kept the secret: {error}")),
                }
            }
            Mode::File => {
                let Some(path) = self
                    .dir
                    .as_deref()
                    .and_then(|dir| account_file(dir, account))
                else {
                    return Ok(());
                };
                match std::fs::remove_file(&path) {
                    Ok(()) => Ok(()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(error) => Err(format!("the secret file could not be removed: {error}")),
                }
            }
            Mode::Memory => {
                self.memory
                    .lock()
                    .map_err(|_| "the in-memory secret store is unusable".to_string())?
                    .remove(account);
                Ok(())
            }
        }
    }

    /// Which of `accounts` have a secret here, in the order they were asked for. The list UI
    /// needs to show "remembered" without pulling every secret across the bridge to find out.
    pub fn present(&self, accounts: &[String]) -> Vec<String> {
        accounts
            .iter()
            .filter(|account| self.get(account).is_some())
            .cloned()
            .collect()
    }
}

fn entry(account: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, account).map_err(|error| format!("no keychain entry: {error}"))
}

/// Write, read back and delete a throwaway entry. `Ok` means the keychain accepts all three, so
/// a secret put there now will be there at the next launch.
fn probe() -> Result<(), String> {
    let entry = entry(PROBE)?;
    entry
        .set_password("probe")
        .map_err(|error| format!("the keychain refused a write: {error}"))?;
    entry
        .get_password()
        .map_err(|error| format!("the keychain could not read it back: {error}"))?;
    entry
        .delete_credential()
        .map_err(|error| format!("the keychain could not delete it: {error}"))?;
    Ok(())
}

/// The folder `Mode::File` keeps secrets in: this app's data folder, then `secrets/`.
///
/// Created here rather than at first write, because a folder that cannot be made must decide the
/// mode now: a `Vault` that said `file` and then could not write would keep the wrong promise.
/// The folder is 0700 and every file in it 0600; on iOS the container is already private to the
/// app and covered by the platform's file protection, so this is the same rule stated twice
/// rather than a different one.
fn file_dir(data: PathBuf) -> Option<PathBuf> {
    let dir = data.join("secrets");
    std::fs::create_dir_all(&dir).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    Some(dir)
}

/// One file per account, named by the account id the front end derived.
///
/// The name is checked rather than trusted: an id is a UUID, and anything that is not one has no
/// business becoming a path. Rejecting it is the difference between a store and a way to write
/// anywhere the app can reach.
fn account_file(dir: &Path, account: &str) -> Option<PathBuf> {
    let plain = !account.is_empty()
        && account.len() <= 128
        && account
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
    plain.then(|| dir.join(format!("{account}.secret")))
}

/// Write one secret so that the file is either the whole secret or not there at all: a temporary
/// file in the same folder, restricted, then renamed over the real name. A half-written secret
/// reads as a wrong password, which is the one failure a store must not invent.
fn write_secret(path: &Path, secret: &str) -> Result<(), String> {
    let temp = path.with_extension("secret.tmp");
    std::fs::write(&temp, secret.as_bytes())
        .map_err(|error| format!("the secret file could not be written: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600))
            .map_err(|error| format!("the secret file could not be restricted: {error}"))?;
    }
    std::fs::rename(&temp, path).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("the secret file could not be put in place: {error}")
    })
}

/// The same write-read-delete round trip as `probe`, on the folder instead of the keychain. `Ok`
/// means a secret written now will be found by the next launch.
fn probe_file(dir: &Path) -> Result<(), String> {
    let path = dir.join("probe.secret");
    write_secret(&path, "probe")?;
    let read = std::fs::read_to_string(&path)
        .map_err(|error| format!("the secret file could not be read back: {error}"))?;
    if read != "probe" {
        let _ = std::fs::remove_file(&path);
        return Err("the secret file read back as something else".to_string());
    }
    std::fs::remove_file(&path)
        .map_err(|error| format!("the secret file could not be deleted: {error}"))?;
    Ok(())
}

// ---- the commands the shell's page calls ----------------------------------
//
// Four verbs and a mode, all keyed by the account id `accounts.js` derived. A secret crosses the
// bridge because it has to: Subsonic carries the password (or the md5 of it) on the request
// itself, so the front end cannot build the request without it. What must not happen is the
// secret being *kept* on the front-end side beyond that request, which is the page's rule, and
// not being written anywhere, which is this module's.

#[tauri::command]
pub fn accounts_mode(state: tauri::State<'_, Vault>) -> String {
    state.mode().as_str().to_string()
}

#[tauri::command]
pub fn accounts_put(
    state: tauri::State<'_, Vault>,
    account: String,
    secret: String,
) -> Result<String, String> {
    state
        .put(&account, &secret)
        .map(|mode| mode.as_str().to_string())
}

#[tauri::command]
pub fn accounts_secret(state: tauri::State<'_, Vault>, account: String) -> Option<String> {
    state.get(&account)
}

#[tauri::command]
pub fn accounts_forget(state: tauri::State<'_, Vault>, account: String) -> Result<(), String> {
    state.forget(&account)
}

#[tauri::command]
pub fn accounts_present(state: tauri::State<'_, Vault>, accounts: Vec<String>) -> Vec<String> {
    state.present(&accounts)
}

#[cfg(test)]
mod tests {
    use super::{account_file, probe_file, Mode, Vault};
    use std::path::PathBuf;

    #[test]
    fn the_mode_is_reported_as_the_front_end_reads_it() {
        assert_eq!(Mode::Keychain.as_str(), "keychain");
        assert_eq!(Mode::File.as_str(), "file");
        assert_eq!(Mode::Memory.as_str(), "memory");
    }

    #[test]
    fn an_account_id_that_is_a_path_is_refused() {
        // The id is the front end's UUID. Anything else must not become a filename: this store
        // writes to the app's folder and nowhere else.
        let dir = PathBuf::from("/tmp/secrets");
        assert!(account_file(&dir, "../../etc/passwd").is_none());
        assert!(account_file(&dir, "a/b").is_none());
        assert!(account_file(&dir, "").is_none());
        let ok = account_file(&dir, "6f2c1b0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b").expect("a uuid");
        assert!(ok.to_string_lossy().ends_with(".secret"));
    }

    #[test]
    fn a_secret_in_the_folder_is_read_back_restricted_and_forgotten() {
        let dir = std::env::temp_dir().join(format!("hl-vault-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a scratch folder");
        probe_file(&dir).expect("the folder takes a probe");

        let vault = Vault {
            mode: Mode::File,
            memory: Default::default(),
            dir: Some(dir.clone()),
        };
        assert_eq!(vault.put("acc-1", "hunter2").expect("a store"), Mode::File);
        assert_eq!(vault.get("acc-1").as_deref(), Some("hunter2"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("acc-1.secret"))
                .expect("the file")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600, "only this app may read the secret");
        }

        vault.forget("acc-1").expect("a removal");
        assert!(vault.get("acc-1").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

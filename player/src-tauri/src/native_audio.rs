//! Native audio: the commands the page calls when the platform has its own player.
//!
//! What is real, and tested on this machine:
//!
//! - the queue rules and argument contract in [`crate::native_queue`];
//! - the kept-first / local / stream resolver and address redaction in
//!   [`crate::native_source`], with active-account tracking in `subsonic_url::Registry`.
//!
//! What is not verified here: the Swift/AVFoundation bridge under `src-tauri/ios/`. This host
//! has no Xcode or Swift toolchain, so [`PLATFORM_PLAYER_PRESENT`] stays `false`,
//! `native_audio_available` answers `false`, and every build keeps using the WebView's own
//! `<audio>` until an Xcode build and a real iPhone run verify the bridge.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::accounts::Vault;
use crate::keep::SharedStorage;
use crate::local_library::LocalState;
use crate::native_queue::{
    checked_direction, checked_index, checked_queue, checked_seconds, checked_volume,
    event_payload, Event, PreloadWindow, Queue, Repeat, Step, TrackInfo, WindowPlanner,
};
use crate::native_source::{resolve_window, ResolvedSource, SourceKind};
use crate::native_window::{parse_track_info, resolve_artwork, window_payload};
use crate::subsonic::Failure;
use crate::subsonic::Registry;

/// The channel the page listens on. One name, both sides: `hl:native-audio`.
pub const NATIVE_AUDIO_EVENT: &str = "hl:native-audio";

/// Whether a platform player is compiled into this build.
///
/// `false` until the Swift bridge under `src-tauri/ios/` has been compiled by Xcode and verified
/// on an iPhone. A `true` here with no verified player behind it would stop the page using its
/// own audio and make every play button do nothing.
pub const PLATFORM_PLAYER_PRESENT: bool = false;

const NO_PLAYER: &str =
    "This build plays through its own WebView; the platform player arrives with the mobile build";

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Remember the app handle for platform callbacks (advancement, remote commands, audio
/// interruptions) that arrive from Swift rather than from a page command.
pub fn attach(app: AppHandle) {
    let _ = APP.set(app);
}

#[derive(Clone, Copy, Debug)]
struct Transport {
    playing: bool,
    position: f64,
    volume: f64,
    muted: bool,
}

/// The order, the preload window planner and the transport state. The page's copy is for
/// painting; this one is what a player obeys.
pub struct AudioState {
    queue: Mutex<Queue>,
    planner: Mutex<WindowPlanner>,
    transport: Mutex<Transport>,
    /// Display metadata by song id, sent by the page as plain fields and cover ids only.
    tracks: Mutex<HashMap<String, TrackInfo>>,
}

impl AudioState {
    pub fn new() -> AudioState {
        AudioState {
            queue: Mutex::new(Queue::new(Vec::new(), Repeat::Off)),
            planner: Mutex::new(WindowPlanner::new()),
            transport: Mutex::new(Transport {
                playing: false,
                position: 0.0,
                volume: 1.0,
                muted: false,
            }),
            tracks: Mutex::new(HashMap::new()),
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Queue>, Failure> {
        self.queue
            .lock()
            .map_err(|_| Failure::config("The audio queue is unusable"))
    }

    fn planner(&self) -> Result<std::sync::MutexGuard<'_, WindowPlanner>, Failure> {
        self.planner
            .lock()
            .map_err(|_| Failure::config("The preload planner is unusable"))
    }

    fn transport(&self) -> Result<std::sync::MutexGuard<'_, Transport>, Failure> {
        self.transport
            .lock()
            .map_err(|_| Failure::config("The transport state is unusable"))
    }

    fn tracks(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, TrackInfo>>, Failure> {
        self.tracks
            .lock()
            .map_err(|_| Failure::config("The track metadata is unusable"))
    }
}

/// Refuse, clearly, when there is no verified player to talk to.
fn require_player() -> Result<(), Failure> {
    if PLATFORM_PLAYER_PRESENT {
        Ok(())
    } else {
        Err(Failure::config(NO_PLAYER))
    }
}

fn emit(app: &AppHandle, event: &Event) {
    if let Ok(payload) = event_payload(event) {
        let _ = app.emit(NATIVE_AUDIO_EVENT, payload);
    }
}

/// Resolve the current item and at most the next three positions from the existing kept-copy
/// storage, local library, or Rust-built authenticated stream. Page-supplied data is ids only.
#[allow(clippy::too_many_arguments)]
fn resolve_current_window(
    app: &AppHandle,
    registry: &Registry,
    vault: &Vault,
    storage: &SharedStorage,
    local: &LocalState,
    queue: &Queue,
    planner: &mut WindowPlanner,
    keep_current: bool,
) -> Result<(PreloadWindow, Vec<ResolvedSource>), Failure> {
    resolve_window(
        queue,
        planner,
        keep_current,
        |id| crate::keep::kept_source_url(app, storage, id),
        |id| {
            crate::local_library::local_source_url(app, local, id)
                .map_err(|failure| failure.message)
        },
        |id| {
            let account = registry
                .active()
                .ok_or_else(|| "That account is not connected".to_string())?;
            crate::subsonic::stream_url(registry, vault, &account, id)
                .map_err(|failure| failure.message)
        },
    )
    .map_err(Failure::config)
}

#[allow(clippy::too_many_arguments)]
fn refresh_and_load(
    app: &AppHandle,
    state: &AudioState,
    registry: &Registry,
    vault: &Vault,
    storage: &SharedStorage,
    local: &LocalState,
    keep_current: bool,
    playing: bool,
) -> Result<(), Failure> {
    let (window, sources, queue_snapshot, position) = {
        let queue = state.lock()?;
        let mut planner = state.planner()?;
        let (window, sources) = resolve_current_window(
            app,
            registry,
            vault,
            storage,
            local,
            &queue,
            &mut planner,
            keep_current,
        )?;
        let transport = state.transport()?;
        (window, sources, queue.clone(), transport.position)
    };
    let tracks = state.tracks()?.clone();
    let payload = window_payload(
        &window,
        &sources,
        &queue_snapshot,
        &tracks,
        playing,
        position,
        |id, info, kind| {
            if kind == SourceKind::Local {
                return crate::local_library::local_cover_value(app, local, id);
            }
            let cover = info.and_then(|entry| entry.artwork.as_deref())?;
            resolve_artwork(
                |size| crate::cache::art_cached(app.clone(), cover.to_string(), size),
                || {
                    registry.active().and_then(|account| {
                        crate::subsonic::cover_url(registry, vault, &account, cover, 512).ok()
                    })
                },
            )
        },
    );
    platform::load(&payload).map_err(Failure::config)
}

/// Apply the queue/transport side of a remote command after Rust has already moved the queue.
#[allow(clippy::too_many_arguments)]
fn apply_native_effect(
    app: &AppHandle,
    state: &AudioState,
    registry: &Registry,
    vault: &Vault,
    storage: &SharedStorage,
    local: &LocalState,
    effect: crate::native_queue::RemoteEffect,
) {
    use crate::native_queue::RemoteEffect;
    match effect {
        RemoteEffect::Skip(Step::Next(index)) | RemoteEffect::Skip(Step::Repeat(index)) => {
            emit(app, &Event::Track { index });
            let _ = refresh_and_load(app, state, registry, vault, storage, local, false, true);
        }
        RemoteEffect::Skip(Step::Stop) => {
            emit(app, &Event::Ended);
            if let Ok(mut transport) = state.transport() {
                transport.playing = false;
                transport.position = 0.0;
            }
            let _ = platform::halt();
        }
        RemoteEffect::Seek(seconds) => {
            let _ = platform::seek(seconds);
        }
        RemoteEffect::Play => {
            if platform::resume().is_err() {
                let _ = refresh_and_load(app, state, registry, vault, storage, local, true, true);
            }
        }
        RemoteEffect::Pause => {
            let _ = platform::pause();
        }
        RemoteEffect::Toggle => {
            let playing = state.transport().map(|t| t.playing).unwrap_or(false);
            if playing {
                let _ = platform::pause();
            } else if platform::resume().is_err() {
                let _ = refresh_and_load(app, state, registry, vault, storage, local, true, true);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_platform_message(
    app: &AppHandle,
    state: &AudioState,
    registry: &Registry,
    vault: &Vault,
    storage: &SharedStorage,
    local: &LocalState,
    message: &Value,
) {
    let kind = message.get("kind").and_then(Value::as_str).unwrap_or("");
    match kind {
        "track" => {
            let Some(index) = message
                .get("index")
                .and_then(Value::as_u64)
                .map(|v| v as usize)
            else {
                return;
            };
            if let Ok(mut queue) = state.lock() {
                if queue.play(index).is_some() {
                    emit(app, &Event::Track { index });
                }
            }
            let _ = refresh_and_load(app, state, registry, vault, storage, local, false, true);
        }
        "ended" => {
            if let Ok(mut queue) = state.lock() {
                match queue.advance() {
                    Step::Next(index) => {
                        emit(app, &Event::Track { index });
                    }
                    Step::Repeat(index) => {
                        emit(app, &Event::Track { index });
                    }
                    Step::Stop => {
                        emit(app, &Event::Ended);
                        if let Ok(mut transport) = state.transport() {
                            transport.playing = false;
                            transport.position = 0.0;
                        }
                        let _ = platform::halt();
                        return;
                    }
                }
            }
            let _ = refresh_and_load(app, state, registry, vault, storage, local, false, true);
        }
        "position" => {
            let position = message
                .get("position")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let duration = message
                .get("duration")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            if let Ok(mut transport) = state.transport() {
                transport.position = position;
            }
            emit(app, &Event::Position { position, duration });
        }
        "playing" => {
            let playing = message
                .get("playing")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if let Ok(mut transport) = state.transport() {
                transport.playing = playing;
            }
            emit(app, &Event::Playing { playing });
        }
        "remote" => {
            let command = message.get("command").and_then(Value::as_str).unwrap_or("");
            let at = message.get("position").and_then(Value::as_f64);
            let Ok(parsed) = crate::native_queue::parse_remote_command(command, at) else {
                return;
            };
            let effect = {
                let mut queue = match state.lock() {
                    Ok(queue) => queue,
                    Err(_) => return,
                };
                match crate::native_queue::apply_remote(&mut queue, &parsed) {
                    Ok(effect) => effect,
                    Err(why) => {
                        emit(app, &Event::Error { message: why });
                        return;
                    }
                }
            };
            apply_native_effect(app, state, registry, vault, storage, local, effect);
        }
        "carplay" => {
            let command = match crate::carplay::parse_command(message) {
                Ok(command) => command,
                Err(why) => {
                    emit(app, &Event::Error { message: why });
                    return;
                }
            };
            let effect = {
                let mut queue = match state.lock() {
                    Ok(queue) => queue,
                    Err(_) => return,
                };
                match crate::carplay::apply_command(&mut queue, &command) {
                    Ok(effect) => effect,
                    Err(why) => {
                        emit(app, &Event::Error { message: why });
                        return;
                    }
                }
            };
            match effect {
                crate::carplay::CarPlayEffect::Remote(effect) => {
                    apply_native_effect(app, state, registry, vault, storage, local, effect);
                }
                crate::carplay::CarPlayEffect::Jump(index) => {
                    emit(app, &Event::Track { index });
                    if let Ok(mut transport) = state.transport() {
                        transport.playing = true;
                        transport.position = 0.0;
                    }
                    let _ =
                        refresh_and_load(app, state, registry, vault, storage, local, false, true);
                }
            }
        }
        "error" => {
            let message = message
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Playback failed");
            emit(
                app,
                &Event::Error {
                    message: message.to_string(),
                },
            );
            if let Ok(mut transport) = state.transport() {
                transport.playing = false;
                transport.position = 0.0;
            }
            let _ = platform::halt();
        }
        _ => {}
    }
}

/* ---- CarPlay Phase 2 native command/read channel (guarded scene only) ------------- */

/// Called from the guarded CarPlay scene delegate, never from the page. A row tap or transport
/// command updates the shared native queue and emits the same events the page already consumes.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn hl_native_carplay_command(message: *const std::ffi::c_char) -> i32 {
    use std::ffi::CStr;

    if message.is_null() {
        return 1;
    }
    let Ok(text) = unsafe { CStr::from_ptr(message) }.to_str() else {
        return 1;
    };
    let Ok(mut value) = serde_json::from_str::<Value>(text) else {
        return 1;
    };
    if crate::carplay::parse_command(&value).is_err() {
        return 1;
    }
    let Some(object) = value.as_object_mut() else {
        return 1;
    };
    object.insert("kind".to_string(), Value::String("carplay".to_string()));
    let Some(app) = APP.get() else {
        return 1;
    };
    use tauri::{Manager, State};
    let state = app.state::<AudioState>();
    let registry = app.state::<Registry>();
    let vault = app.state::<Vault>();
    let storage = app.state::<SharedStorage>();
    let local = app.state::<LocalState>();
    handle_platform_message(app, &state, &registry, &vault, &storage, &local, &value);
    0
}

/// Read the shared queue snapshot for CarPlay templates. The callback receives plain JSON
/// (display metadata and row indices only; no addresses or credentials) and must copy it before
/// returning.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn hl_native_carplay_snapshot(
    callback: Option<extern "C" fn(*const std::ffi::c_char)>,
) {
    use std::ffi::CString;

    let Some(callback) = callback else {
        return;
    };
    let Some(app) = APP.get() else {
        return;
    };
    use tauri::Manager;
    let state = app.state::<AudioState>();
    let (Ok(queue), Ok(tracks)) = (state.lock(), state.tracks()) else {
        return;
    };
    let (playing, position) = state
        .transport()
        .map(|transport| (transport.playing, transport.position))
        .unwrap_or((false, 0.0));
    let value = crate::carplay::snapshot_value(&queue, &tracks, playing, position);
    if let Ok(text) = serde_json::to_string(&value) {
        if let Ok(c_text) = CString::new(text) {
            callback(c_text.as_ptr());
        }
    }
}

/* ---- the commands the page calls ------------------------------------------------- */

#[tauri::command]
pub fn native_audio_available() -> bool {
    PLATFORM_PLAYER_PRESENT
}

/// Replace the order. `native_audio_play` is the explicit "start this one"; this says what exists.
#[tauri::command(rename_all = "camelCase")]
#[allow(clippy::too_many_arguments)]
pub fn native_audio_queue(
    app: AppHandle,
    state: State<'_, AudioState>,
    registry: State<'_, Registry>,
    vault: State<'_, Vault>,
    storage: State<'_, SharedStorage>,
    local: State<'_, LocalState>,
    ids: Vec<String>,
    repeat: String,
    tracks: Option<Vec<Value>>,
) -> Result<(), Failure> {
    let next = checked_queue(ids, &repeat).map_err(Failure::config)?;
    require_player()?;
    let repeat_new = next.repeat();
    let ids_new = next.ids().to_vec();
    {
        let mut queue = state.lock()?;
        queue.replace(ids_new, repeat_new);
    }
    {
        let mut store = state.tracks()?;
        store.clear();
        for entry in tracks.unwrap_or_default() {
            if let Some((id, info)) = parse_track_info(&entry) {
                store.insert(id, info);
            }
        }
    }
    refresh_and_load(
        &app, &state, &registry, &vault, &storage, &local, true, true,
    )
}

#[tauri::command(rename_all = "camelCase")]
#[allow(clippy::too_many_arguments)]
pub fn native_audio_play(
    app: AppHandle,
    state: State<'_, AudioState>,
    registry: State<'_, Registry>,
    vault: State<'_, Vault>,
    storage: State<'_, SharedStorage>,
    local: State<'_, LocalState>,
    index: usize,
) -> Result<(), Failure> {
    {
        let mut queue = state.lock()?;
        checked_index(&queue, index).map_err(Failure::config)?;
        queue.play(index);
        let mut transport = state.transport()?;
        transport.playing = true;
        transport.position = 0.0;
    }
    require_player()?;
    refresh_and_load(
        &app, &state, &registry, &vault, &storage, &local, false, true,
    )
}

#[tauri::command(rename_all = "camelCase")]
#[allow(clippy::too_many_arguments)]
pub fn native_audio_skip(
    app: AppHandle,
    state: State<'_, AudioState>,
    registry: State<'_, Registry>,
    vault: State<'_, Vault>,
    storage: State<'_, SharedStorage>,
    local: State<'_, LocalState>,
    direction: i32,
) -> Result<(), Failure> {
    let forward = checked_direction(direction).map_err(Failure::config)?;
    let step = {
        let mut queue = state.lock()?;
        queue.skip(forward)
    };
    require_player()?;
    match step {
        Step::Next(index) | Step::Repeat(index) => {
            emit(&app, &Event::Track { index });
            {
                let mut transport = state.transport()?;
                transport.playing = true;
                transport.position = 0.0;
            }
            refresh_and_load(
                &app, &state, &registry, &vault, &storage, &local, false, true,
            )
        }
        Step::Stop => {
            let _ = platform::halt();
            emit(&app, &Event::Ended);
            if let Ok(mut transport) = state.transport() {
                transport.playing = false;
                transport.position = 0.0;
            }
            Ok(())
        }
    }
}

#[tauri::command(rename_all = "camelCase")]
#[allow(clippy::too_many_arguments)]
pub fn native_audio_repeat(
    app: AppHandle,
    state: State<'_, AudioState>,
    registry: State<'_, Registry>,
    vault: State<'_, Vault>,
    storage: State<'_, SharedStorage>,
    local: State<'_, LocalState>,
    repeat: String,
) -> Result<(), Failure> {
    let mode = Repeat::parse(&repeat).map_err(Failure::config)?;
    {
        let mut queue = state.lock()?;
        queue.set_repeat(mode);
    }
    require_player()?;
    refresh_and_load(
        &app, &state, &registry, &vault, &storage, &local, true, true,
    )
}

#[tauri::command(rename_all = "camelCase")]
pub fn native_audio_resume(state: State<'_, AudioState>) -> Result<(), Failure> {
    require_player()?;
    platform::resume().map_err(Failure::config)?;
    state.transport()?.playing = true;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn native_audio_pause(state: State<'_, AudioState>) -> Result<(), Failure> {
    require_player()?;
    platform::pause().map_err(Failure::config)?;
    state.transport()?.playing = false;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn native_audio_seek(state: State<'_, AudioState>, seconds: f64) -> Result<(), Failure> {
    let seconds = checked_seconds(seconds).map_err(Failure::config)?;
    require_player()?;
    platform::seek(seconds).map_err(Failure::config)?;
    state.transport()?.position = seconds;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn native_audio_volume(state: State<'_, AudioState>, volume: f64) -> Result<(), Failure> {
    let volume = checked_volume(volume).map_err(Failure::config)?;
    require_player()?;
    platform::volume(volume).map_err(Failure::config)?;
    state.transport()?.volume = volume;
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub fn native_audio_mute(state: State<'_, AudioState>, muted: bool) -> Result<(), Failure> {
    require_player()?;
    platform::mute(muted).map_err(Failure::config)?;
    state.transport()?.muted = muted;
    Ok(())
}

/// Stop and forget the order: the page is closing, or a person signed out.
#[tauri::command(rename_all = "camelCase")]
pub fn native_audio_stop(state: State<'_, AudioState>) -> Result<(), Failure> {
    if let Ok(mut queue) = state.lock() {
        *queue = Queue::new(Vec::new(), Repeat::Off);
    }
    if let Ok(mut planner) = state.planner() {
        *planner = WindowPlanner::new();
    }
    if let Ok(mut transport) = state.transport() {
        transport.playing = false;
        transport.position = 0.0;
    }
    if let Ok(mut tracks) = state.tracks() {
        tracks.clear();
    }
    require_player()?;
    platform::stop().map_err(Failure::config)
}

/* ---- the platform bridge --------------------------------------------------------- */

#[cfg(target_os = "ios")]
mod platform {
    use std::ffi::{c_char, CStr, CString};

    use super::{handle_platform_message, APP};
    use serde_json::Value;

    type NativeCallback = extern "C" fn(*const c_char);

    extern "C" {
        fn hl_native_audio_configure(callback: NativeCallback) -> i32;
        fn hl_native_audio_load(json: *const c_char) -> i32;
        fn hl_native_audio_resume() -> i32;
        fn hl_native_audio_pause() -> i32;
        fn hl_native_audio_seek(seconds: f64) -> i32;
        fn hl_native_audio_volume(volume: f64) -> i32;
        fn hl_native_audio_mute(muted: i32) -> i32;
        fn hl_native_audio_halt() -> i32;
        fn hl_native_audio_stop() -> i32;
    }

    extern "C" fn receive(message: *const c_char) {
        if message.is_null() {
            return;
        }
        let Ok(text) = unsafe { CStr::from_ptr(message) }.to_str() else {
            return;
        };
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return;
        };
        let Some(app) = APP.get() else {
            return;
        };
        use tauri::{Manager, State};
        let state = app.state::<super::AudioState>();
        let registry = app.state::<super::Registry>();
        let vault = app.state::<super::Vault>();
        let storage = app.state::<super::SharedStorage>();
        let local = app.state::<super::LocalState>();
        handle_platform_message(app, &state, &registry, &vault, &storage, &local, &value);
    }

    fn configured() -> Result<(), String> {
        static READY: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        let ok = *READY.get_or_init(|| unsafe { hl_native_audio_configure(receive) } == 0);
        if ok {
            Ok(())
        } else {
            Err("The audio session could not be configured".to_string())
        }
    }

    fn status(code: i32, fallback: &str) -> Result<(), String> {
        if code == 0 {
            Ok(())
        } else {
            Err(fallback.to_string())
        }
    }

    pub fn load(payload: &Value) -> Result<(), String> {
        configured()?;
        let text = serde_json::to_string(payload)
            .map_err(|_| "The queue could not be described".to_string())?;
        let c = CString::new(text).map_err(|_| "The queue carried a nul byte".to_string())?;
        status(
            unsafe { hl_native_audio_load(c.as_ptr()) },
            "The player refused the queue",
        )
    }

    pub fn resume() -> Result<(), String> {
        configured()?;
        status(
            unsafe { hl_native_audio_resume() },
            "The player did not resume",
        )
    }

    pub fn pause() -> Result<(), String> {
        configured()?;
        status(
            unsafe { hl_native_audio_pause() },
            "The player did not pause",
        )
    }

    pub fn seek(seconds: f64) -> Result<(), String> {
        configured()?;
        status(
            unsafe { hl_native_audio_seek(seconds) },
            "The player did not seek",
        )
    }

    pub fn volume(volume: f64) -> Result<(), String> {
        configured()?;
        status(
            unsafe { hl_native_audio_volume(volume) },
            "The player refused the volume",
        )
    }

    pub fn mute(muted: bool) -> Result<(), String> {
        configured()?;
        status(
            unsafe { hl_native_audio_mute(if muted { 1 } else { 0 }) },
            "The player refused the mute",
        )
    }

    /// Clear the platform player's tag and loaded items without asking Rust again. Used when the
    /// queue ends, a skip runs past the end, or playback fails: the tag must not stay up.
    pub fn halt() -> Result<(), String> {
        configured()?;
        status(unsafe { hl_native_audio_halt() }, "The player did not stop")
    }

    pub fn stop() -> Result<(), String> {
        configured()?;
        status(unsafe { hl_native_audio_stop() }, "The player did not stop")
    }
}

#[cfg(not(target_os = "ios"))]
mod platform {
    use super::NO_PLAYER;
    use serde_json::Value;

    fn absent() -> Result<(), String> {
        Err(NO_PLAYER.to_string())
    }

    pub fn load(_payload: &Value) -> Result<(), String> {
        absent()
    }
    pub fn resume() -> Result<(), String> {
        absent()
    }
    pub fn pause() -> Result<(), String> {
        absent()
    }
    pub fn seek(_seconds: f64) -> Result<(), String> {
        absent()
    }
    pub fn volume(_volume: f64) -> Result<(), String> {
        absent()
    }
    pub fn mute(_muted: bool) -> Result<(), String> {
        absent()
    }
    pub fn halt() -> Result<(), String> {
        absent()
    }
    pub fn stop() -> Result<(), String> {
        absent()
    }
}

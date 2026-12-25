# Native audio: who owns the bytes, the queue and the lock screen

Card: **PLAYER-004**. Two engines implement `AudioEngine` (`player/ui/src/lib/player/engine.ts`):
the WebView's `<audio>`, and — on a phone — the platform's own player behind Rust.

The difference that matters is not where the sound comes from. It is that on a locked phone
**there is no JavaScript to call `advance()`**, so the queue has to belong to the player.

| | `WebAudioEngine` | `NativeAudioEngine` |
|---|---|---|
| `kind` | `web` | `native` |
| `ownsQueue` | `false` | `true` |
| who advances | the store, on `ended` | the platform player, which reports `track` |
| what the page states | one stream URL per track | ids, an order and plain display metadata, once |
| where a credential lives | in that URL | in Rust, and in the platform player's memory |
| who holds the lock-screen session | the WebView's `navigator.mediaSession`, claimed by `media.ts` | the platform, by construction |

The store follows this in four places (`player/ui/src/lib/player/store.svelte.ts`), and each has a
test in `src/lib/player/native.test.ts`:

- `#start` never calls `source()` on a queue-owning engine — it calls `playAt(index)`.
- `next()` / `previous()` are `skip(±1)`. The three-second "previous restarts" rule belongs to
  whoever owns the playhead, so the store does not apply it twice.
- `advance()` — wired to `ended` — only sets `playing = false`. A queue-owning player has already
  advanced by the time it says `ended`; that word means the order ran out.
- the `track` event **updates state only** (`#follow`). Issuing a `playAt` there would restart the
  track the person is hearing.

## The commands, and what crosses them

| page call | arguments | Rust |
|---|---|---|
| `native_audio_available` | — | `bool`; `false` on every build today |
| `native_audio_queue` | `ids: string[]`, `repeat`, `tracks: [{id, title, artist, album, albumArtist, duration, artwork}]` | replaces the order and display metadata; `artwork` is a cover id, never an address |
| `native_audio_play` | `index` | start that position |
| `native_audio_skip` | `direction: 1 \| -1` | next / previous |
| `native_audio_repeat` | `repeat` | change the mode without touching the order |
| `native_audio_resume` / `native_audio_pause` | — | transport |
| `native_audio_seek` | `seconds` | jump |
| `native_audio_volume` / `native_audio_mute` | `volume` / `muted` | level |
| `native_audio_stop` | — | stop and forget the order |

No command takes a URL, an address or a credential, on any platform. That is the same rule as
`docs/player/transport.md`, applied to audio: Rust resolves each id to a stream address when it
builds the platform queue, so **the credential-in-the-page that `<audio>` needs does not exist on
this path** — the remainder P2 left behind.

`setQueue` semantics, which is what makes a queue edit safe mid-playback: **the player keeps the
current item if it is still in the new order, and starts from the beginning otherwise.** `playAt`
is the explicit "start this one". Changing the order therefore costs the current track's playhead
position, and `toggleShuffle` accepting that restart is a recorded ruling, not an accident.

## The channel

One event, one name: `hl:native-audio`, with `kind` as the discriminator.

```json
{ "kind": "track", "index": 3 }
{ "kind": "position", "position": 12.5, "duration": 200.0 }
{ "kind": "playing", "playing": true }
{ "kind": "ended" }
{ "kind": "error", "message": "the file is gone" }
```

The shape is pinned from both sides: `Event` in `src-tauri/src/native_queue.rs` serialises to it
(and `event_payload` is the channel's only writer), and `native-engine.test.ts` asserts the page
reads exactly those fields.

## The rules, as data

`src-tauri/src/native_queue.rs` is pure — no Tauri, no socket, no device — and is tested by
`cargo test` on this machine. It holds the part a platform player must not invent:

- **off** at the last song: stop where it is.
- **all** at the last song: wrap to the first.
- **one** when a track ends: `Repeat(index)`, which on a real player is a seek to 0 and continue.
- **a manual skip moves on even under repeat-one.** Repeat is about the end of a file, not about a
  button.
- **back from the first song restarts it** rather than jumping to the end.
- an index outside the order, an empty queue, a non-finite seek, a volume above 1, a direction
  that is not ±1: refused, by `checked_*`, which the commands call before anything else.

## The lock screen, on the engine that is actually built

`player/ui/src/lib/player/media.ts` is the half of a lock screen the shell cannot supply: a tag,
a transport and a timeline, handed to `navigator.mediaSession`. It exists because the assembled
web app had one (`web/js/playback.js`) and the first-class client — which shares the host's
styles but not its scripts — had none, so a locked phone drew whatever the platform draws for an
unclaimed session: nothing, or a bare ±10 s bar.

`App.svelte` builds it once from the store's own state (`track`, `playing`, `position`,
`duration`, `cover`) and publishes on a single `$effect`. That is deliberate: the session is a
**picture of the player**, never a second player, so a press on a head unit takes the same path
as a press on the docked bar. Clearing on `track === null` is the sign-out case — the last
account's song must not stay on a lock screen a phone is no longer holding.

What it claims, and what it refuses:

| action | effect |
|---|---|
| `play` / `pause` | `player.toggle()`, and only when the intent differs — a platform that repeats a press does not start a track twice |
| `nexttrack` / `previoustrack` | `player.next()` / `player.previous()`, which carry the three-second rule on the browser engine |
| `seekto` | `player.seekTo(seekTime / duration)` — the store's only seek, so the lock screen timeline and the page cannot disagree |
| `seekbackward` / `seekforward` | **cleared (`null`), never claimed** — the same rule the assembled app learned: claiming either replaces the skip pair with ±10 s |

Two properties are taken from `docs/player/playback.md` because they were learned on a real drive
rather than from a specification:

- the tag is re-published **only** when the song or its artwork changes, and the transport is
  re-claimed on every track change, because WebKit drops handlers when a session goes inactive;
- the timeline is pushed at most once a second and never moves backwards without a jump larger
  than `POSITION_JITTER_SECONDS` — a car's elapsed clock must not tick backwards because
  `timeupdate` wobbled.

Artwork is the cover route the client already uses (`<server>/rest/getCoverArt.view?...&t=…`), so
it carries its own credential in the URL: iOS fetches media-session artwork **itself**, outside
the page's session, and a cookie-gated route would answer that fetch with a login redirect, which
a car draws as no image at all.

Nothing here schedules a timer. A suspended page runs no callbacks, so every decision is taken
when the store says something changed; a frozen and resumed page reports the truth instead of a
queue of stale decisions. Keeping the audio alive is the shell's job (`UIBackgroundModes`,
`AVAudioSession`) and is not something a script can promise.

`App.svelte` still builds `NowPlaying` for the browser and desktop engines. When
`useNativeAudioIfPresent` swaps in the queue-owning native engine, it calls `nowPlaying.handOff()`
once: `media.ts` clears the WebView tag and handlers, then refuses every later `claim`, `publish`,
`retag`, `clear` and `resume` call for the rest of the run. On that path Swift's
`MPNowPlayingInfoCenter` / `MPRemoteCommandCenter` is the only publisher; a suspended page can no
longer leave a competing `navigator.mediaSession` tag. The WebView, browser and desktop paths
keep the existing behaviour unchanged.

`PLATFORM_PLAYER_PRESENT = false` means the WebAudioEngine is still the engine every build runs,
so the page-owned session above is the whole lock-screen story today. The native bridge is ready
to own it (`MPNowPlayingInfoCenter` / `MediaSessionService`), and once the gate flips the page
hands its session over.

## What is compiled in, and what is not

`PLATFORM_PLAYER_PRESENT` in `src-tauri/src/native_audio.rs` is **`false`**. So
`native_audio_available` answers `false`, `useNativeAudioIfPresent` leaves the browser engine in
place, and every build plays exactly as it did before P3. The commands exist, check their
arguments, and otherwise refuse with a `config` failure that says why.

**Phase 1 Now Playing bridge source and CI wiring added; compiled by Codemagic build
`6b2e0bdc71905e5f04722126` (2026-12-25), not yet run on a phone.**
`src-tauri/ios/NativeAudioBridge.swift` owns the `AVAudioSession` (`playback`, Bluetooth A2DP), a
queue-owning `AVQueuePlayer` fed the bounded window (current + at most the next three items) from
Rust, `MPNowPlayingInfoCenter` metadata and `MPRemoteCommandCenter` forwarding for play, pause,
toggle, next, previous and position, plus interruption and route-loss handling.

Phase 1 fills in the system Now Playing screen (the built-in CarPlay/lock-screen screen that
needs no entitlement):

- metadata carries the content id, queue index/count, album artist, duration and attributed artist
  ("Kept" / "On this iPhone", the phone's own words); local and kept tracks use data-URL covers
  resolved in Rust, streams try the stored 512 cover, then 300, then the authenticated cover route;
- Swift decodes/fetches artwork off the main thread, publishes `MPMediaItemArtwork` at 512 px,
  suppresses failed or ≤1 px art, cancels stale requests and refreshes the tag only if the same
  song is still current;
- playback state comes from `AVQueuePlayer.timeControlStatus`, never the desired flag, so waiting
  or paused never reads as playing; `MPNowPlayingInfoCenter.playbackState` is set explicitly to
  playing/paused/stopped and the tag is cleared on halt, stop and unrecoverable failure;
- next is enabled only when the native queue has a forward move (last index with repeat off
  disables it), previous always has movement (restart or earlier), and neither
  skip-forward/skip-backward command is claimed;
- repeat-one sets `actionAtItemEnd = .pause` so AVQueuePlayer holds the item while the end
  observer seeks to 0 and plays it again; queue-window reloads keep the playing item and replace
  only the upcoming items;
- route loss pauses and reports paused, route swaps reactivate and resume only if actually
  playing, and interruption begin/end reports the real state.

`src-tauri/ios/configure-project.py` copies the bridge into the generated Xcode project and adds
`AVFoundation.framework` / `MediaPlayer.framework`; the `player-ios-unsigned` workflow runs that
script after `tauri ios init`. `build.rs` adds `-Wl,-undefined,dynamic_lookup` on iOS so the Rust
static library can call the Swift symbols.

**CarPlay Phase 2 skeleton is opt-in and not shipped by default.** `configure-project.py --carplay`
(no workflow passes it yet) copies `CarPlaySceneDelegate.swift` (itself wrapped in
`#if CARPLAY_SCENE`), adds the `CARPLAY_SCENE` Swift compilation condition, links
`CarPlay.framework` and writes the `CPTemplateApplicationSceneSessionRoleApplication` scene
manifest into the generated Info.plist. Without the flag the project has none of those, the scene
file is deleted from the generated bridge folder, and builds behave exactly as Phase 1. On iOS,
`native_audio.rs` exposes two C entry points for that guarded scene: `hl_native_carplay_command`
(parses `jump` or the same remote command names, moves the shared native queue, resolves the
window and emits the same page events) and `hl_native_carplay_snapshot` (plain JSON rows from the
owning queue and metadata; no addresses or credentials). No templates, no entitlement key and no
CarPlay UI exist yet; nothing here claims the CarPlay Audio entitlement is available.

The host-testable rules live in two pure modules:

- `src-tauri/src/native_window.rs` — parses page track metadata, centralises the artwork order
  (stored 512 → stored 300 → authenticated route; a 1×1 placeholder is never stored) and builds
  the bounded native window payload.
- `src-tauri/src/carplay.rs` — the CarPlay command/read contract: `jump` row taps, remote-command
  reuse, `QueueState`/`reconcile_on_resume` adoption after the page was suspended, and the
  metadata-only snapshot. CarPlay is a view of the one native queue, never a second player.

Both are included in the crate (`lib.rs`) and compiled standalone on this host.

This host still has no `swiftc` or `xcodebuild`; the Swift bridge compiles in the Codemagic
release build (`6b2e0bdc71905e5f04722126`, 2026-12-25, which produced the 0.7.0 IPA) but no
iPhone has run it. The Android platform side is still not written (same reason: no Kotlin/AGP
toolchain here). `PLATFORM_PLAYER_PRESENT` flips to `true` only after device checks pass, so it
remains `false` in 0.7.0.

### What the platform side must implement

1. **iOS (`gen/apple`, not committed):** Phase 1 bridge and the guarded Phase 2 scene skeleton
   are under `src-tauri/ios/`; Codemagic build `6b2e0bdc71905e5f04722126` compiled the Phase 1
   bridge and produced the 0.7.0 IPA, while real-device checks remain pending/waived at the
   developer's discretion. Only one Xcode/Codemagic build per gate is dispatched.
2. **Android (`gen/android`, not committed):** a `MediaSessionService` with `ExoPlayer`; a
   foreground service with `FOREGROUND_SERVICE_MEDIA_PLAYBACK`; a `MediaSession` with the queue as
   `MediaItem`s; `onMediaItemTransition` → `track`, `onPlaybackStateChanged(STATE_ENDED)` →
   `ended`; the same command table over JNI.
3. **Both:** resolve each id in Rust only (kept copy first, local library for `ll:…`, then
   authenticated stream), keep addresses in the platform player's memory only, and emit nothing
   but the five event shapes above.

### Resolver and preload window, proven as data

`src-tauri/src/native_source.rs` resolves each id in Rust: kept copy via the existing kept-copy
index and `materialize_file`, local-library track for `ll:…` ids (no stream fallback), otherwise
the authenticated stream from `Registry::active()` + `Vault`. `Registry` remembers the most
recently bound account and clears it on `forget`. URL/path-shaped ids are refused,
`checked_queue` accepts ids only, internal stream errors are replaced with one fixed sentence,
and `ResolvedSource`'s `Debug` redacts the address.

`native_queue.rs` now also plans the preload window: `preload_targets` (at most the next three;
none for repeat-one; wraps for repeat-all), `WindowPlanner` generation + `accepts` for stale
in-flight results, `Queue::replace` keeping the current song when it survives an edit, and pure
`now_playing` / `parse_remote_command` / `apply_remote` mapping. `resolve_window` resolves only
the current item plus at most three upcoming items per refresh.

Host evidence (standalone `rustc --test` because `cargo` stops at missing WebKitGTK packages):

- `native_queue.rs`: **23 tests** (15 existing + 8 new), pass.
- `native_source.rs`: **8 tests** — kept precedence, stream fallback, missing/malformed kept
  fallback, local-only `ll:` resolution, sanitised stream errors, refused address-like ids,
  redacted debug/JSON, bounded current+3 window — pass.
- `subsonic_url.rs`: **14 tests** (13 existing + active-account tracking), pass.
- `native_window.rs`: **4 tests** — track metadata parsing, 512 → 300 → route artwork order,
  bounded window payload with metadata/position/resolved art, and bad-duration/no-metadata
  filtering — pass.
- `carplay.rs`: **4 tests** — CarPlay jump while the page is hidden adopted on resume, phone
  queue edit reflected in the CarPlay snapshot, transport rules/bad input refused, and a snapshot
  without metadata using the id and no fake art — pass.
- standalone total across `native_queue.rs` + `native_source.rs` + `native_window.rs` +
  `carplay.rs`: **39 tests**, pass.
- `tests/test_player_store_safe.py`: **13 tests**, pass — including the Swift/CarPlay store-safe
  scan ("Kept" / "On this iPhone", banned machinery and acquisition phrases, planted negative
  control).
- `tests/test_player_shell.py`: pass — includes the guarded CarPlay project generator test
  (default Phase 1 shape, `--carplay` adds framework/condition/scene manifest, rerunning default
  removes them again).
- `player/ui`: `svelte-check` 0 errors / 0 warnings; full vitest run 36 files, 508 passed / 4
  skipped (67 tests across the media-session, native-engine, native-store and local store files
  in the targeted run); `vite build` rebuilt the tracked `player/ui/dist`.

### Not verified, and not verifiable here

- `native_audio.rs` and the iOS-only branches in `local_picker.rs`/`folders.rs` compiled for
  `aarch64-apple-ios` in Codemagic build `6b2e0bdc71905e5f04722126` (2026-12-25), after four
  compile errors were fixed in `e18172f`. This Linux host still cannot run `cargo check` (stops
  at `glib-sys`; Bazzite has no WebKitGTK/GTK development packages).
- The Swift bridge compiles in that Codemagic build and the 0.7.0 IPA carries the
  `NativeAudioPlayer` symbol, but it has not run on a phone; iPhone checks remain pending/waived.
  Not claimed: CarPlay dashboard support; only system-provided audio routing and Now Playing
  transport controls are in scope.

### What remains for the iPhone verification loop

1. Build done: Codemagic build `6b2e0bdc71905e5f04722126` (2026-12-25) compiled the Phase 1
   Swift bridge and produced the 0.7.0 IPA.
2. Install the IPA and verify (pending/waived at the developer's discretion): lock-screen
   controls and metadata, background advancement across at least the preloaded next three, kept
   playback in airplane mode, online stream fallback, repeat-one/repeat-all/skip parity, and
   Bluetooth/car transport on disconnect/reconnect.
3. Flip `PLATFORM_PLAYER_PRESENT` only after those pass; it remains `false` in 0.7.0.

## What is verified, and what is not

Phase 1/2 verification for the CarPlay pass is recorded under "What is compiled in, and what is
not" above (host tests plus the 2026-12-25 Codemagic compile; Swift runtime and the guarded
Phase 2 scene remain untested on a phone, and Phase 2 is not compiled by default). Earlier
baseline evidence:

- `player/ui`: 167 vitest tests. 17 pin this seam — the ids-and-order message, no URL in any
  message, `track` updating state without starting anything, `skip` delegation, `playAt` from Up
  Next, repeat without a re-push, `ended` stopping rather than advancing, shuffle re-pushing, a
  queue edit re-pushing, the browser path unchanged, a queue handed over on an engine swap, and
  the engine choice answering to `native_audio_available`. 16 pin the media session
  (`media.test.ts`): the claimed and refused actions, the tag and its artwork type, re-tagging
  only on a change, re-claiming on a track change, the three playback states, the one-second
  throttle, the high-water mark, a real backward seek, `seekto` → fraction, and inertness on a
  platform with no session at all.
- the media session was walked in **muted headless Chromium** against the silent-WAV scratch
  server (`player/ui/dist` on a static server): a played row produced
  `title/artist/album` equal to the page's own title line, artwork as `image/jpeg` at `512x512`,
  `playbackState: playing`, a timeline at ~1 s intervals; a synthesised `nexttrack` moved both
  the tag and `#pltitle`; `pause`/`play` reported `paused`/`playing`; `seekto {seekTime: 5}`
  moved the timeline to 5.99 s. Run twice — once with a recording fake in place of
  `navigator.mediaSession`, once against Chromium's **own** session object, which would throw on
  an action name a platform does not accept. Nothing reached the speakers (`--mute-audio`, and
  the fixture is 30 s of digital silence).
- `svelte-check` 0/0, `vite build`, and the three-surface visual parity harness — the engine
  swap does not move a pixel.
- `native_queue.rs`: 15 tests at P3; now 23 after the planning/preload/remote additions.
- `rustfmt --edition 2021 --check` clean on the new/rewritten Rust modules in this pass.

Not verified, and not verifiable here:

- `native_audio.rs` compiled for iOS in Codemagic build `6b2e0bdc71905e5f04722126` (2026-12-25);
  this Linux host still cannot run `cargo check` (stops at `glib-sys`; Bazzite has no
  WebKitGTK/GTK development packages). The logic it calls is in `native_queue.rs` /
  `native_source.rs`, which are compiled and tested standalone.
- Nothing has played on a phone. No lock screen, no background suspension, no Bluetooth, no
  Control Center. `PLATFORM_PLAYER_PRESENT = false` is the honest state of that.
- Whether `reqwest`'s address resolution for a queue build behaves the same on iOS and Android
  (the same open question P2 left).
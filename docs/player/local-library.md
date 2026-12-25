# The local library ("On this device")

The player can play audio files that already live on the device without signing in to any server.
The files stay where they are: the player catalogs references to them, serves them over its own
loopback listener while playing, and never copies, moves, renames or deletes them. Rust owns the
catalog, the pickers, security-scoped bookmarks and every path; the page receives only display
metadata, counts and a `ll:` track id.

It is separate from [`kept-copies.md`](kept-copies.md). A kept copy is fetched from a signed-in
server into app or chosen-folder storage by this app. The local library only reads files the
person already has in Files, iCloud Drive, an SD card or a desktop folder. "Upload" is available
only when a server account is connected and sends the original chosen file through the same
one-file import path the website uses.

The plan and design are `docs/superpowers/plans/2026-12-23-local-library.md` and
`docs/superpowers/specs/2026-12-23-local-library-design.md`.

## The catalog

`player/src-tauri/src/local_library.rs` opens `local-library.sqlite` in the app data folder
(`PRAGMA user_version = 1`, `foreign_keys = ON`, `journal_mode = DELETE`) and keeps cover caches in
a sibling `local-library` cache directory. Tests use a store-local path under `state/`.

Tables:

* `sources` — one chosen file or folder: `id`, `kind` (`file`/`folder`), `label`, `path`,
  `bookmark` (BLOB, iOS only), `identity`, `added_at`, `last_ok_at`.
* `tracks` — one row per physical file in a source: `id`, `source_id` (FK `ON DELETE CASCADE`),
  `relative_path`, tags (`title`, `artist`, `album`, `album_artist`, `track_number`, `disc_number`,
  `year`), `duration_ms`, `suffix`, `bytes`, `mtime_ms`, `content_key`, `cover_hash`, `status`
  (default `ready`), `reason`, `added_at`, `updated_at`, `identity_key`, with
  `UNIQUE(source_id, relative_path)`.
* `excluded` — a `(source_id, relative_path)` pair the person removed from a folder source, so a
  refresh does not add it back.

A refresh reconciles the catalog against the file system: new audio files are probed and added,
changed files are re-probed, unchanged rows stay, vanished rows become `missing`, and cloud
placeholders are recorded as `cloud` without being downloaded. Files from overlapping sources
are deduplicated by physical identity / content key; a source picked again with the same identity
is reused. Tombstones and reasons are honest sentences rather than empty errors:

* missing source: `"This location cannot be reached. Pick it again to reconnect."`
* missing file: `"That file is no longer on this device."`
* cloud placeholder: `"Not downloaded yet — play or upload to download"`
* missing artist fallback: `"Unknown Artist"`

## The command contract

Ten Tauri commands are registered in `player/src-tauri/src/lib.rs`. Every one takes only Tauri
handles plus an id (`trackId`, `sourceId`) or an account id; none accepts a path, URL, host,
origin, bookmark, secret or raw bytes. The page-facing structs `LocalTrack`, `LocalSourceInfo`,
`LocalListing`, `AddResult`, `ImportResult` and `LocalStatus` serialize display metadata and
counts only — no catalog path, bookmark or identity column.

| command | parameters | returns |
| --- | --- | --- |
| `local_status` | none | `{ available, platform }` |
| `local_list` | none | `{ tracks, sources }` |
| `local_add_files` | none (picker opens in Rust) | `{ cancelled, added, skipped, errors }` |
| `local_add_folder` | none (picker opens in Rust) | `{ cancelled, added, skipped, errors }` |
| `local_refresh` | none | refreshed `{ tracks, sources }` |
| `local_remove` | `trackId` | listing after forgetting that track reference |
| `local_remove_source` | `sourceId` | listing after forgetting that source and its tracks |
| `local_source` | `trackId` | loopback URL for playable audio, or a refusal sentence |
| `local_cover` | `trackId` | cached cover as a data URL, or `null` |
| `local_upload` | `accountId`, `trackId` | `ImportResult` from the server |

Removal forgets catalog rows and/or exclusions; it never touches the file on disk. A folder
refresh honours `excluded`, so removing a track from a folder source is what makes it stop
reappearing. Removing a source only removes the reference — the person's files remain in place.

`tests/test_player_store_safe.py` pins this contract: the exact ten command names and parameter
sets, their registration in `lib.rs`, the loopback URL marker, and the absence of private fields
on the page-facing shapes. `/rest/` endpoints are a separate allowlist in the same test;
`uploadHardlyImport` is the one route only Rust may name.

## Pickers and bookmarks

`player/src-tauri/src/local_picker.rs` owns both pickers and the fake-able `Picker` / scope
seams used by tests:

* **Desktop** — `rfd::FileDialog` for files or a folder. No bookmark is stored.
* **iPhone** — `UIDocumentPickerViewController` presented on the main thread for files and
  folders. The picked URL is turned into a security-scoped bookmark while its temporary access is
  open; the catalogue then opens its own scope from the bookmark. When iOS reports the bookmark
  stale, Rust refreshes it and stores the new bytes. The bookmark stays in SQLite and never
  crosses IPC. On platforms without a picker, both commands fail with
  `"Choosing files is available on iPhone and desktop only."`

Folder bookmarks follow the same record convention as kept-copy folder storage:
`kept-folder.bookmark` in the app data folder, mode 0600, JSON label plus base64 bookmark. Opening
a source holds its scope for the process lifetime, reused by the commands and the loopback
listener. Cloud placeholders under a source (`is_cloud_placeholder`) are catalogued as `cloud`
without fetching; playing or uploading materialises them first (`materialize`), and a failure
falls back to the status sentence rather than a silent empty track.

## Loopback playback and covers

No local file path reaches the page. `local_source` validates the track id, refuses cloud or
missing rows with the stored sentence, resolves the security scope, and hands back the listener's
own URL: `http://127.0.0.1:<port>/local/<trackId>`. The listener is shared with kept copies
(`keep.rs`) and answers `GET`/`HEAD` only. `local_reply` in `local_library.rs` serves whole files,
one `Range` (206), suffix ranges and `416` with `Content-Range: bytes */size`; it sends
`Content-Length`, `Accept-Ranges: bytes` and `Content-Range` as appropriate. Unknown or unsafe
ids are `404`. Covers are read from the app cache by `cover_hash` and returned as data URLs;
`local_cover` never reveals a path.

## Uploading a chosen file

`local_upload(accountId, trackId)` is the only path from the library to a server, and it exists
only when an account is connected. Rust looks up the bound account and keychain credential,
reads the original chosen file for that track, validates its basename/audio suffix and size
(`MAX_IMPORT_BYTES = 20 MB`, one audio file; extensions aiff, aac, aif, alac, flac, m4a, mp3, ogg,
opus, wav, webm, wma), and sends the exact bytes as JSON `{name, data: base64}` to the bound
account's `uploadHardlyImport` route. The response is parsed as the normal Subsonic envelope
carrying `hardlyImport` with `{imported, skipped, failed, files, errors, track_ids,
playlist_ids}` (response capped at 1 MB). Refusals are sentences, e.g. empty file, over-20 MB, or
a foldered/multiple selection.

The server side of the same contract is `listening.py` (POST + JSON required for
`uploadHardlyImport`), `subsonic.py` (`hardlyImport` extension, version 1) and
`library/import_upload.py` / `library/import_files.py` / `library/import_rules.py`: one shared
one-file import body with quota checks, content dedupe and attribution to the uploading member.
The website's upload route and the device route call that same code. The page never sees the
server address or credential.

## Standalone mode

`player/ui/src/lib/app/session.svelte.ts` remembers `"standalone"` under `hl:mode` in
`localStorage`. Connect can be skipped on iPhone/desktop when the local library is available
(`Connect.svelte` shows **On this device**); `enterStandalone()` sets the mode and
`leaveStandalone()` clears it so the Connect screen is shown again. In standalone mode the shell
opens on the local library surface (`LocalLibrary.svelte` / `lib/local/store.svelte.ts`), plays
`ll:` tracks through `PlayerStore.useLocalSource` with covers fetched via `local_cover`, and
suppresses server-only walls. The standalone choice survives relaunches; a saved server does not
override it, because leaving standalone is explicit.

The store (`lib/local/store.svelte.ts`) talks only to the ten commands, normalises received
shapes, preserves refusal reasons, and returns an unavailable state (never throws) without an
invoke bridge. The page's copy is in `lib/local/copy.ts`; store-safe vocabulary still bans
acquisition phrasing in that copy and in `player/ui/dist`.

## Verification status and device obligations

Measured on this tree (2026-12-23/24):

* `python3 -m unittest tests.test_player_store_safe -v` — **12 tests, OK**, including the
  ten-command id-only contract, the `/rest/` allowlist (with `uploadHardlyImport` Rust-only), the
  negative control and the ban on `uploadHardlyImport` in the built dist. The audited build is
  three files: `index.html`, `assets/index-CQu7ORo2.js`, `assets/index-UCfSYyyq.css`.
* Task 9 was verified with the targeted vitest set (7 files: 112 passed, 3 skipped), `npm run
  check` (0 errors, 0 warnings) and `npm run build`; the rebuilt `player/ui/dist` was committed
  with the UI in `20d1ba8`.
* The local library UI copy carries no banned acquisition words; no `downloadUrl`, `offline_*`,
  `/download` or private `/api/` route is present in `dist` beyond the two social reads.
* **0.7.0 release (2026-12-25):** Codemagic build `6b2e0bdc71905e5f04722126` compiled the Rust
  crate and the `cfg(target_os = "ios")` branches for `aarch64-apple-ios` (after `e18172f` fixed
  the picker/placeholder compile errors) and produced the published unsigned IPA
  `HardlyListeningPlayer-0.7.0-e18172f-unsigned.ipa` under `player-v0.7.0`; the dist at that
  release used `assets/index-BgdAi3fE.js` and `assets/index-DjuFLF7e.css`.
* **0.7.1 release (2026-12-25):** Codemagic build `6b2ec47e41f4fc21a7e7da66` compiled the Rust
  crate and iOS branches again and produced the published unsigned IPA
  `HardlyListeningPlayer-0.7.1-fbc4ac7-unsigned.ipa` under `player-v0.7.1`; current dist assets
  are `assets/index-C6NgjuO5.js` and `assets/index-CDp6qmxs.css`. This release also adds folder
  move progress (`hl:keep-storage` / `StorageProgress.svelte`) and the reconciled
  "separate from Downloads" and reinstall/reconnect copy.

Not verified here, and therefore device/runtime obligations before treating the feature as
shipped on iPhone:

* The iOS compile is proven by the 0.7.0 and 0.7.1 Codemagic builds; this Linux host still lacks
  WebKitGTK/GTK dev packages and the Tauri CLI, so a full local desktop build was not run here.
* On a real iPhone: the Files/iCloud document picker opens and returns audio files and folders;
  security-scoped bookmarks survive relaunch including stale refresh; a reinstall/re-pick
  reconnects through the surviving source; iCloud placeholders catalog as `cloud` and materialise
  on play/upload without downloading on refresh; loopback Range playback and seeking work in the
  WebView; and `local_upload` succeeds against a real server account while over-limit/unsupported
  files show the refusal sentence.
* On desktop: the `rfd` file/folder dialog works with the XDG portal backend and local playback
  serves over loopback.
* No device was attached during this work. The 0.7.0 and 0.7.1 IPAs are built and published;
  these device/runtime checks remain pending/waived at the developer's discretion.

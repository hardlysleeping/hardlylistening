# Kept copies

A phone on a bad connection cannot stream, so the player keeps the bytes it was already allowed to
play and plays them from an active storage location. The command layer is
`player/src-tauri/src/keep.rs` (with the iOS folder picker and bookmark in `folders.rs`); the
page's half is `player/ui/src/lib/keep/store.svelte.ts`; the player asks it first in
`player/ui/src/lib/player/store.svelte.ts` (`useLocalSource`).

`docs/player/store-safe.md` states the rule this does not break: **no address ever comes from the
page.** A keep command takes a song id; Rust resolves the origin from the bound account, exactly as
`subsonic_source` does. The page only ever learns words — mode, label, connected, canChoose, reason —
never a filesystem path, bookmark, or folder URL.

## The four decisions

| decision | why |
| --- | --- |
| the word is **kept**, not *downloaded* or *offline* | it is the host web UI's own word for the same idea (`.kept-badge`, "Kept on this device"), and `offline_*`/`downloadUrl`/`/download` stay banned by the store-safe gate so the removed P4 feature cannot return under a new name |
| the bytes come from `/rest/stream`, not `/rest/download` | a plain stream is what the play path already asks for, so a keep is the same request the speaker would have made; `/download` is refused even though the server implements it |
| playback is a **loopback URL** | an `<audio>` element needs a URL, not bytes. `http://127.0.0.1:<port>/<id>` is this process's own listener, so the page never learns a file path, no plugin is needed, and `tauri.conf.json`'s existing `media-src … http:` already allows it. `NSAllowsLocalNetworking` (already in the iOS plist) covers the ATS side |
| removal lives in the **Kept list**, not on a song row | a row's control is a one-tap fetch; the same cell also removing a copy would put a lost song one mis-tap away |

## Where kept songs live

Rust owns one active storage per app, shared through `SharedStorage`:

* **Inside the app** (`mode: "app"`, label `"Inside the app"`). This is the only location away from
  iPhone. The bytes and `index.json` live in the app's own data folder; deleting the app deletes
  them.
* **A folder the person chose** (`mode: "folder"`). On iPhone, Settings → Downloads shows the
  current location and offers **Choose folder…** / **Change folder…**, using the system Files folder
  picker for iCloud Drive or On My iPhone. The page receives only the storage descriptor
  `{mode, label, connected, canChoose, reason}`. The folder's files and manifest remain in Files,
  and its audio is playable in Files after the app is deleted.

The first keep on iPhone asks where songs should live before fetching; choosing Cancel leaves the
song unkept. Choosing **Inside the app** works for that session without remembering it as a folder.
A folder choice that is cancelled returns the current descriptor unchanged. On a platform without
the picker, `keep_storage_choose` fails with `PICKER_UNAVAILABLE` ("Choosing a keep folder is
available on iPhone only."). A remembered folder that can no longer be opened stays `mode: "folder"`
with `connected: false` and reason "Choose the folder again to reconnect."; the person re-picks the
folder once. `keep_storage_get` reads the descriptor, and `keep_storage_choose` returns the current
descriptor after a cancel.

## Folder layout, manifest, and reconciliation

In folder storage, each kept song is saved under a readable name:

`Artist - Title [id].ext`

`Unknown Artist` and `Untitled` are the fallbacks for missing metadata; control and path characters
are sanitised; the basename is capped at 200 bytes while preserving the trailing `[id].ext`. The
declared extension is restricted to the server's audio suffixes, and the id must pass `safe_id`
(max 96 characters, no path separators).

The hidden manifest `.hardlylistening-kept.json` lists one entry per song:

`{ id, file, title, artist, album, coverArt, suffix, bytes, keptAt }`

Inside-app storage keeps the older `index.json` shape. Both are written atomically through a hidden
`.part`/`.tmp` sibling, fsynced, then renamed. On iOS, file writes, renames and deletes use
Foundation coordinated file operations.

Folder reconciliation is conservative about files it does not own:

* `sync_folder` is the writing pass used before a folder operation: it drops manifest rows whose
  files are gone, keeps the remaining rows, and never invents entries from unrelated files.
* `read_folder` is the non-writing pass used by the loopback server on each request.
* A missing or corrupt manifest is recovered by `scan_recover` from well-formed `[id].ext` audio
  filenames only, with suffixes `mp3`, `m4a`, `aac`, `flac`, `ogg`, `opus`, `wav`, `webm`, `bin`.
  It does not absorb unrelated files.
* Cleanup removes only `.part` leftovers matching this app's own naming.
* `commit_folder_song` keeps an existing same-id file when the bytes match. When bytes differ it
  writes a new `.part` and replaces the destination; an old manifest-listed filename is removed
  only when the readable filename changed. Unrelated files are never deleted.
* Migrating inside-app storage into a folder stages copies and verifies their bytes before writing
  the destination manifest. A failure rolls back newly created destination files and restores the
  destination manifest, leaving the originals and old index untouched.
* Switching between folders migrates by the same staged path and removes only manifest-listed old
  files. Unrelated files in the old folder stay.
* Choosing the same folder just syncs it.

The switch ordering protects the person's existing copies: the bookmark record is saved and swapped
in memory as the commit point. If saving fails, the staged destination is rolled back and the old
scope stays active. On success the active storage becomes the folder, the old originals/index or
old manifest-listed files are removed, and the displaced previous security scope is stopped once.

## Bookmark rules

A chosen folder's security-scoped bookmark is stored in the app data directory as
`kept-folder.bookmark` (mode 0600). It is a JSON record `{"label": "...", "bookmark": "<base64>"}`,
written atomically via `kept-folder.bookmark.part` → fsync → rename.

The bookmark state machine is behind the `FolderAccess` trait so the non-iOS `cargo test` suite
exercises it with a fake:

* a saved bookmark that resolves gives a connected folder;
* a stale bookmark is refreshed and re-saved;
* a missing or corrupt bookmark file falls back to app storage;
* a bookmark that cannot resolve keeps folder mode with `connected: false` and the reconnect reason;
* replacing a folder releases the old security scope exactly once; releasing is idempotent;
* a failed bookmark save stops the new scope and keeps the old record and scope.

**Bookmarks are lost on reinstall.** The files and manifest remain in the chosen folder, and Files
still plays them. After reinstalling, the person picks the folder once to reconnect; the existing
files are then recognised by `sync_folder`.

## iCloud placeholders

A folder in iCloud Drive may contain placeholder files whose bytes are not on the device yet. When
the loopback server is asked for a kept song from folder storage, Rust requests the coordinated
download/materialization first and only serves it once the file has local bytes. If the file is
cloud-only and cannot be materialized, `keep_source` returns `None` and the player falls back to
the server stream instead of promising a local copy it cannot read. Artwork stays in the app's
artwork cache.

## Loopback serving

`keep_source` answers `http://127.0.0.1:<port>/<id>`. The listener resolves the active storage per
request. In folder mode it serves only basenames listed in the manifest, via an unguessable
capability URL with `Range` and `HEAD` support, the registered audio media types, and `404` for an
id not in the manifest. It never serves a path from the page and never serves an unrelated folder
file. A single-range request (`bytes=0-99`, `bytes=100-`, `bytes=-50`, clipped end) gets `206`
with the matching slice; an impossible range gets `416`; `parse_range` falls back to the whole file
when it cannot parse the range.

## Deletion and confirmation

Removal happens only from the Kept list (or its Clear action), opens an in-app confirmation dialog
with **Cancel** and a danger **Delete** or **Remove**, and only removes files listed in the active
storage's manifest. Unrelated files in a chosen folder are never deleted. The confirmation copy is:

* inside-app storage: "Remove 1 downloaded song from this device?" (plural "songs");
* chosen folder: "Delete 1 downloaded song from 「folder」? This removes the file from Files."
  (plural "songs");
* the dialog also states "Only downloaded songs are removed. This cannot be undone."

Deleting a kept song or clearing storage is destructive with **no undo** after the file is removed.

## What is real, and measured here

One deadline to name first: a fetch uses a fifteen-minute ceiling, not the shared client's
thirty-second timeout, because a 10 MB track at 100 KB/s would be killed at 30 s on exactly the
connection this feature is for.

The pure half and real sockets are covered by `cargo test --release` in `huibuild` (82 tests):

* inside-app index round-trips, one row per song, corrupt/missing file reads as an empty index;
* folder naming, manifest round-trip, corrupt-manifest recovery, reconcile dropping missing rows,
  recovery from `[id].ext` names, unrelated files kept, cleanup of our `.part` files, same-id
  commit and filename-change removal, staged migration with rollback on failure;
* safe ids and extensions, single-range `parse_range`, loopback `200`/`206`/`416`/`404` and
  HEAD over a real `TcpListener`;
* bookmark record encode/decode, atomic mode-0600 save, stale refresh, missing/corrupt fallback,
  reconnect failure state, replace/release scope discipline, failed-save rollback.

The page's half, in `player/ui` `npx vitest run` (30 files, 425 passed, 4 skipped at the last run):
the list is replaced from the index, held songs are never fetched twice, one refusal stops a run,
`sourceFor` is not asked about unheld songs, unreadable copies fall back to the stream, removal
does not re-read, progress ignores stragglers, and the player keeps **kept copy first**. Store tests
cover the storage descriptor, first-keep choice, folder cancel/failure preserving previous state,
deletion confirmation strings and delete/clear calls. `Settings.test.ts` covers the Downloads
section and prompts.

`tests/test_player_store_safe.py` (10 tests, OK) audits the built `player/ui/dist` and the sources
for the seven `keep_*` commands and the page-learns-words-not-paths boundary.

**0.7.1 release (2026-12-25):** Codemagic build `6b2ec47e41f4fc21a7e7da66` produced the published
unsigned IPA `HardlyListeningPlayer-0.7.1-fbc4ac7-unsigned.ipa` under `player-v0.7.1`. Kept-song
storage moves now emit `hl:keep-storage` progress through a shared `StorageProgress.svelte` bar in
Settings, the first-keep dialog and Downloads, with picker errors surfaced; Rust `keep::` tests (32)
cover the progress events. The reinstall/reconnect copy states that app-storage songs disappear with
the app while folder-kept files survive and are recognized again after choosing the folder under
Downloads; adding that folder under On this device does not restore Downloads. Device behavior
checks remain pending/waived at the developer's discretion.

## What is not verified, and why

* **The iOS picker, bookmark and folder paths have not been exercised on a device.** The non-iOS
  Rust tests cover the bookmark state machine, folder reconcile and loopback server; the
  `cfg(target_os = "ios")` picker/document-picker/security-scope/coordinated-IO code cannot be
  compiled on this Linux host (no Xcode SDK). It needs one authorized Codemagic release build and
  on-device verification that the Files folder picker opens iCloud Drive and On My iPhone, that the
  bookmark survives app relaunch, that files remain playable in Files after deleting the app, that
  re-picking after reinstall reconnects, and that iCloud placeholders materialize before serving.
* **The native engine is still absent** (`PLATFORM_PLAYER_PRESENT` is `false`), so a kept copy plays
  through the WebView's `<audio>` element. Background playback therefore rests on the iOS recipe's
  `UIBackgroundModes: [audio]`, not on a platform player.
* **No budget and no eviction.** A kept copy lives until it is removed; there is no size cap and
  nothing ages out. The Kept list prints the total so a person can see what it is costing, and that
  is the whole policy.
* **Downloads do not resume.** A fetch writes a `.part` and renames on success, so a killed fetch
  leaves a `.part` that is overwritten by the next attempt rather than continued.

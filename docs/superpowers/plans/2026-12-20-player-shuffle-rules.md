# Player Shuffle Rules Implementation Plan

> **Superseded in part (2026-12-24):** play history and queued favourites/playlist writes now
> persist in the per-account device snapshot (revision 1 optional `history` and `pending`
> fields), and a started non-local play is recorded locally whether or not the server scrobble
> succeeds. The current contract is in `docs/player.md` under "Play history and waiting writes
> live in the device snapshot"; the plan below is the record of the original shuffle-rules work.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add long-press / context-menu shuffle rules to the HardlyListening iPhone player, backed by the signed-in member’s own play history and a reusable server read.

**Architecture:** The HardlyListening server advertises the `hardlyHistory` OpenSubsonic extension and serves the device member’s newest play per track through an authenticated `/rest/getHardlyHistory.view` read. The player recognises that extension at connect, keeps a per-account in-memory history cache in `Library`, filters the already-resolved shuffle pool locally for a one-shot day/week/month window, and exposes the rules through the existing header Shuffle button and modal sheet.

**Tech Stack:** Python/SQLite/OpenSubsonic `listening.py` + `subsonic.py` + `stats.py`; Svelte 5 + TypeScript/Vitest + Tauri 2 iOS WebView; existing phone-smoke Playwright fixture; Codemagic unsigned iOS workflow.

**Spec:** `docs/superpowers/specs/2026-12-20-player-shuffle-rules-design.md`

## Global Constraints

- Tap on either header Shuffle button remains plain shuffle; rules are one-shot and never sticky or persisted.
- History is the device member’s own `listen_events` newest play per track; never accept a member parameter and never read another member’s history.
- Windows are trailing: day `86400`, week `604800`, month `2592000` seconds; exclude when `lastPlayed >= now - window`; future timestamps count as heard; never-played tracks are eligible.
- Effective `now` is server `asOf` plus elapsed local time since the read, clamped at `asOf` on backwards clock jumps.
- Online cache freshness is 10 minutes (`600000` ms); offline ignores freshness and uses the in-memory history from this run; fresh offline launch with no history disables rules with the offline reason.
- A successful local scrobble patches that song to effective now; a failed scrobble patches nothing; no cached history means nothing to patch.
- Plain Subsonic, old HardlyListening and offline-without-cache never silently plain-shuffle: rules are disabled with the reason in one shared place, and plain Shuffle stays available.
- No schema migration; no disk/localStorage persistence of play history; no server-side shuffle or per-window filter.
- Keep all existing element ids and click handlers; edit authoritative CSS (Shell’s own sheet block) only; rebuild and commit tracked `player/ui/dist` for every UI change.
- Run `node tests/visual/snap.cjs` after UI changes and inspect changed screenshots; no probe sweeps or repeated dispatch loops. One Codemagic build per release, one retry maximum.

## Review Focus

- Malformed `hardlyHistory`/`entry`, missing `asOf`, or corrupt individual rows: reject the response or ignore only the bad entry; never crash and never turn an unreadable answer into an empty history.
- Phone clock jumps backwards or server timestamps are in the future: windows start from server `asOf`, negative elapsed is clamped, and future plays count as heard.
- A chosen rule filters the pool to zero songs: keep the current queue untouched, name the rule in the message, suggest a wider window, and never fall back to plain shuffle.
- Scrobble failure, account switch, or offline launch with no cached history: failed scrobble does not exclude the song; old account history never leaks; offline without history disables rules rather than fetching.
- Long-press release, context-menu, and keyboard activation: the post-hold click is swallowed exactly once, a short click still plain-shuffles, `Shift+F10`/`ContextMenu` opens the sheet, and Escape returns focus to the shuffle button.

---

### Task 1: Server own-history read and `hardlyHistory` extension

**Files:**
- Modify: `subsonic.py` (`EXTENSIONS`, lines ~70–74)
- Modify: `stats.py` (new `own_history` next to `top_tracks`; `time` already imported)
- Modify: `listening.py` (add `import time`; route beside `getHardlyActivity`/`getHardlyMemberProfile`, lines ~341–370)
- Modify: `tests/test_capabilities.py`, `tests/test_listen_events_subsonic.py`
- Modify: `docs/player/social.md` (extension contract section)

**Interfaces:**
- Consumes: `listen_events(id, ts, member_id, track_id, source)`, `ListeningHTTP` fixture, `envelope(handler, params, payload)`.
- Produces: `stats.own_history(store, member_id: str, now: float | None = None) -> dict` returning `{"asOf": float, "entries": [{"id": str, "lastPlayed": float}]}` newest first; extension entry `{"name": "hardlyHistory", "versions": [1]}`; endpoint payload `{"hardlyHistory": {"asOf": float, "entry": [{"id": str, "lastPlayed": float}]}}`.

- [ ] **Step 1: Add failing server tests**

In `tests/test_capabilities.py` (class `Capabilities`), add:
```python
def test_history_extension_is_announced(self):
    self.assertIn({'name': 'hardlyHistory', 'versions': [1]}, self.caps()['subsonic']['extensions'])
```
In `tests/test_listen_events_subsonic.py` (class `SubsonicDatedPlays`), add:
- `test_history_returns_newest_play_per_own_track`: scrobble `self.ids[0]` and `self.ids[1]`; then directly set `listen_events.ts` to `1000.0` for `u1`/`self.ids[0]` and `2000.0` for `u1`/`self.ids[1]`; insert a `source='web'` row for `u1`/`self.ids[0]` at `1500.0`; insert member `u2` (`INSERT INTO members(id,email,role,display_name) VALUES('u2','other@example.com','member','Other')`) and a newer `listen_events` row for `u2`/`self.ids[2]` at `3000.0`. Call `hist = self.response('getHardlyHistory')['hardlyHistory']`; assert `hist['entry'] == [{'id': str(self.ids[1]), 'lastPlayed': 2000.0}, {'id': str(self.ids[0]), 'lastPlayed': 1500.0}]` (one row per track, newest wins across both sources, newest first, other member excluded) and `abs(hist['asOf'] - time.time()) < 5`.
- `test_history_is_empty_for_a_member_with_no_plays`: no scrobble → `hist['entry'] == []`, and `isinstance(hist['asOf'], float)` and finite.
- `test_history_requires_device_credentials_and_keeps_xml_valid`: unauthenticated `self.request('/rest/getHardlyHistory.view?f=json')` → `error.code == 40`; after scrobbling `self.ids[0]`, authenticated XML query (`u`, `p`, `f=xml`, `v=1.16.1`, `c=fixture`, same shape as the member-profile test) parses with namespace `http://subsonic.org/restapi`, `status='ok'`, `hardlyHistory` carrying `asOf`, and one `entry` child with `id=str(self.ids[0])`; revoke the device with `self.api('devices/revoke', {'id': self.device['username']})` and confirm the same device-auth request now returns code `40`.

- [ ] **Step 2: Run the server tests to verify they fail**

Run: `cd tests && python3 -m unittest test_capabilities test_listen_events_subsonic -v`
Expected: FAIL — extension absent / unknown endpoint instead of `hardlyHistory`.

- [ ] **Step 3: Implement the extension, read and route**

- `subsonic.py`: append `{'name': 'hardlyHistory', 'versions': [1]}` to `EXTENSIONS` (one source for `/api/v1/capabilities`).
- `stats.py`: implement `own_history(store, member_id: str, now: float | None = None) -> dict` with `store.lock`, querying `SELECT track_id, MAX(ts) AS last_played FROM listen_events WHERE member_id=? GROUP BY track_id ORDER BY last_played DESC, track_id ASC`. Return `{'asOf': float(time.time() if now is None else now), 'entries': [{'id': str(track_id), 'lastPlayed': float(last_played)} ...]}`.
- `listening.py`: add `import time`; after the `getHardlyMemberProfile` block and before catalogue resolution, add:
  ```python
  if endpoint == 'getHardlyHistory':
      import stats
      history = stats.own_history(store, uid)
      envelope(handler, params, {'hardlyHistory': {'asOf': history['asOf'], 'entry': history['entries']}})
      return
  ```
  No member/id parameter is read; auth and `DEVICE_REQUEST_BUDGET` already ran above.
- `docs/player/social.md`: add a `## Shuffle history` section documenting `hardlyHistory` v1, `/rest/getHardlyHistory.view`, own-device-member-only auth, payload shape, both play sources, and local/client filtering.

- [ ] **Step 4: Run the server tests to verify they pass**

Run: `cd tests && python3 -m unittest test_capabilities test_listen_events_subsonic -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add subsonic.py stats.py listening.py tests/test_capabilities.py tests/test_listen_events_subsonic.py docs/player/social.md
git commit -m "Add own play history read and hardlyHistory extension"
```

---

### Task 2: Player history contract, normalizer and pure shuffle rules

**Files:**
- Create: `player/ui/src/lib/hardly/history.ts`, `history.test.ts`
- Create: `player/ui/src/lib/hardly/shuffleRules.ts`, `shuffleRules.test.ts`
- Modify: `player/ui/src/lib/subsonic/capabilities.ts` (`EXTENSIONS` add `hardlyHistory: "hardlyHistory"`)
- Modify: `player/ui/src/lib/subsonic/client.ts` (`MusicServer` seam and `SubsonicClient`)
- Modify: `player/ui/src/lib/subsonic/client.test.ts`

**Interfaces:**
- Consumes: `isBag`, `list`, `num`, `text` from `lib/subsonic/normalize`; existing `SubsonicClient.ensureCapabilities()` / `#call(endpoint, params)` / `#info` / `#capabilities`.
- Produces:
  - `history.ts`: `PlayHistory { asOf: number; lastPlayed: Record<string, number> }`; `HistorySupport = "available" | "plain" | "outdated"`; `HistoryAvailability { state: HistorySupport | "offline"; reason: string }`; `HISTORY_REASONS`, `HISTORY_UPDATE_MESSAGE`, `HISTORY_INVALID_MESSAGE`, `normalizeHistory(value: unknown): PlayHistory`, `historyAvailability(cached: boolean, offline: boolean, support: HistorySupport): HistoryAvailability`, `historyNow(history: PlayHistory, fetchedAtMs: number, nowMs: number): number`, `applyHistoryPlay(history: PlayHistory, songId: string, atSeconds: number): PlayHistory`.
  - `shuffleRules.ts`: `ShuffleRule = "day" | "week" | "month"`; `SHUFFLE_RULE_IDS`; `RULE_WINDOWS`; `RULE_LABELS`; `RULE_PERIODS`; `filterUnheard<T extends { id: string }>(songs: readonly T[], rule: ShuffleRule, now: number, history: PlayHistory): T[]`; `ruleSuccessMessage(rule: ShuffleRule, count: number): string`; `ruleEmptyMessage(rule: ShuffleRule): string`.
  - `MusicServer`: optional `history?(): Promise<PlayHistory | null>` and `historySupport?(): HistorySupport`; `SubsonicClient` implements both.

Exact messages and labels:
- `HISTORY_REASONS = { plain: "Shuffle rules are not available on this server.", outdated: "Update the HardlyListening server to use shuffle rules.", offline: "Connect to the server to use shuffle rules." }`; `HISTORY_UPDATE_MESSAGE = HISTORY_REASONS.outdated`; `HISTORY_INVALID_MESSAGE = "The play history returned an invalid response."`.
- `RULE_LABELS = { day: "Not heard in the last day", week: "Not heard in the last week", month: "Not heard in the last month" }`; `RULE_PERIODS = { day: "last day", week: "last week", month: "last month" }`.
- `ruleSuccessMessage`: `` `Shuffling ${count} song${count === 1 ? "" : "s"} not heard in the ${RULE_PERIODS[rule]}` ``.
- `ruleEmptyMessage`: `` `Every song here was heard in the ${RULE_PERIODS[rule]}. Try a wider window.` ``.

- [ ] **Step 1: Add failing pure and client tests**

`history.test.ts` cases:
- valid `{asOf: 2000, entry: [{id: 1, lastPlayed: 1900.5}, {id: "2", lastPlayed: "1800"}]}` → `{asOf: 2000, lastPlayed: {"1": 1900.5, "2": 1800}}`; empty `entry: []` valid with empty map.
- malformed envelope (`null`, missing `asOf`, non-finite `asOf`, missing `entry`, non-array `entry`) throws `HISTORY_INVALID_MESSAGE`.
- corrupt individual entries (non-bag, missing/empty id, non-finite `lastPlayed`) ignored; duplicate id keeps the newest timestamp.
- `historyAvailability`: cached true + any support/offline → available with empty reason; cached false + offline → state `offline` with offline reason (even for plain/outdated); cached false + plain → plain reason; cached false + outdated → outdated reason; cached false + available online → available with empty reason.
- `historyNow({asOf: 1000, lastPlayed: {}}, 10_000, 15_000)` → `1005`; backwards `nowMs < fetchedAtMs` (e.g. `5_000`) → exactly `1000`.
- `applyHistoryPlay` keeps every other entry, sets/replaces the song’s timestamp, does not mutate input.

`shuffleRules.test.ts` cases:
- windows exact: day 86400, week 604800, month 2592000; a track with `lastPlayed === now - window` is excluded; one second older is eligible; future timestamp excluded; never-played eligible.
- order preserved and input array unmutated; empty pool returns `[]`.
- messages exact above for count 1 and 14, and each rule’s empty text.

`client.test.ts` cases:
- ping announces `hardlyHistory` (type `HardlyListening`) then `history()` calls `getHardlyHistory` with `{}` and normalizes; `historySupport()` is `"available"`.
- plain server (type `navidrome`, no extension): `history()` returns `null`, `historySupport()` `"plain"`, only `ping` reached.
- old `HardlyListening` without extension: `history()` rejects with `HISTORY_UPDATE_MESSAGE`, `historySupport()` `"outdated"`, no `getHardlyHistory` call.
- malformed `hardlyHistory` on an advertising server rejects with `HISTORY_INVALID_MESSAGE`.
- before any ping, `historySupport()` is `"plain"`.

- [ ] **Step 2: Run focused tests to verify they fail**

Run: `cd player/ui && npx vitest run src/lib/hardly/history.test.ts src/lib/hardly/shuffleRules.test.ts src/lib/subsonic/client.test.ts`
Expected: FAIL — modules/helpers/methods absent.

- [ ] **Step 3: Implement the helpers and client seam**

- `normalizeHistory`: require a bag with finite numeric `asOf` (`num(value["asOf"]) !== undefined`) and an array `entry`; otherwise `throw new Error(HISTORY_INVALID_MESSAGE)`. For each entry accept a bag with non-empty `text(entry["id"]).trim()` and finite `num(entry["lastPlayed"])`; ignore invalid ones; duplicate id keeps the max. Return `{ asOf, lastPlayed }`.
- `historyAvailability` applies precedence: cached → available with `reason: ""`; else offline → `{ state: "offline", reason: HISTORY_REASONS.offline }`; else plain/outdated → `{ state: support, reason: HISTORY_REASONS[support] }`; else `{ state: "available", reason: "" }`.
- `historyNow`: `history.asOf + Math.max(0, nowMs - fetchedAtMs) / 1000`.
- `SubsonicClient.historySupport()` is synchronous: `this.#capabilities?.has("hardlyHistory")` → `"available"`; else `this.#info?.type.toLowerCase() === "hardlylistening"` → `"outdated"`; else `"plain"`.
- `SubsonicClient.history()` awaits `ensureCapabilities()`; when unavailable, returns `null` for a non-HardlyListening type and throws `Error(HISTORY_UPDATE_MESSAGE)` for HardlyListening; when available calls `#call("getHardlyHistory", {})` and returns `normalizeHistory(envelope["hardlyHistory"])`.
- Add the two optional members to `MusicServer`; register `hardlyHistory` in `capabilities.ts`.

- [ ] **Step 4: Run focused tests to verify they pass**

Run: `cd player/ui && npx vitest run src/lib/hardly/history.test.ts src/lib/hardly/shuffleRules.test.ts src/lib/subsonic/client.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add player/ui/src/lib/hardly/history.ts player/ui/src/lib/hardly/history.test.ts player/ui/src/lib/hardly/shuffleRules.ts player/ui/src/lib/hardly/shuffleRules.test.ts player/ui/src/lib/subsonic/capabilities.ts player/ui/src/lib/subsonic/client.ts player/ui/src/lib/subsonic/client.test.ts
git commit -m "Add player history contract and pure shuffle rules"
```

---

### Task 3: Library history cache, availability and local-scrobble patch

**Files:**
- Modify: `player/ui/src/lib/library/store.svelte.ts`
- Modify: `player/ui/src/lib/library/store.test.ts`
- Modify: `player/ui/src/lib/player/store.svelte.ts`
- Modify: `player/ui/src/lib/player/store.test.ts`
- Modify: `player/ui/src/App.svelte` (after `player.useLikeHandler(...)`)

**Interfaces:**
- Consumes: Task 2 `PlayHistory`, `HistoryAvailability`, `historyAvailability`, `historyNow`, `applyHistoryPlay`, `HISTORY_REASONS`, `MusicServer.history/historySupport`.
- Produces:
  - `Library.HISTORY_FRESH_MS = 600000`; `HISTORY_CHANGED_MESSAGE = "The account changed before the play history arrived."`; `historyAvailability(offline = false): HistoryAvailability`; `async loadHistory(offline = false): Promise<{ history: PlayHistory; now: number }>`; `noteScrobble(songId: string): void`.
  - `PlayerStore.useScrobbleHandler(handler: (songId: string) => void): () => void`; scrobble success calls the handler with the started song id; failure calls nothing.
  - App wiring: `player.useScrobbleHandler((songId) => library.noteScrobble(songId))`.

- [ ] **Step 1: Add failing store tests**

In `library/store.test.ts` (new `describe("play history cache")`), extend the fake server with optional `historySupport` (default `"plain"`) and a counted `vi.fn` `history`; use `attach(server, { refresh: false })`; use `vi.useFakeTimers({ toFake: ["Date"] })` + `vi.setSystemTime` and `vi.useRealTimers()` in cleanup so promises/microtasks still run:
1. Availability never calls `history`: support `plain` → plain reason; `outdated` → update reason; offline without cache → offline reason; after a cached history exists, offline → available.
2. Cache reuse: first `loadHistory()` fetches once and returns `asOf`-anchored `now`; 9 minutes later a second call reuses cache (`history` called once) and `now` advanced by 540 seconds.
3. Online freshness: advance past 10 minutes → `loadHistory()` calls server again; a failed second read rejects with the error and does **not** return stale history.
4. Offline old cache and fresh offline: fetch once online, advance two hours, `loadHistory(true)` returns the cached history with `now` advanced by 7200 and no new server call; a fresh library attached to a server whose `history` was never called rejects `loadHistory(true)` with `HISTORY_REASONS.offline`.
5. In-flight dedupe + account switch/stale guard: two concurrent `loadHistory()` calls cause one `history` call; attaching a different server (and `detach()`) clears the cache; a deferred response from the previous account rejects with `HISTORY_CHANGED_MESSAGE` and does not repopulate the new cache (the new account’s `loadHistory()` calls the new server).
6. Local scrobble patch: after cache load, `noteScrobble("s-new")` sets that id to effective now so a week rule excludes it and preserves other entries; `noteScrobble` with no cache does nothing and a later `loadHistory()` still asks the server.

In `player/store.test.ts` (inside “listening activity”), add:
- successful `server.scrobble` resolving calls the registered `useScrobbleHandler` handler once with the started song id after the promise settles; rejecting `server.scrobble` never calls it; unregistering stops delivery.

- [ ] **Step 2: Run focused tests to verify they fail**

Run: `cd player/ui && npx vitest run src/lib/library/store.test.ts src/lib/player/store.test.ts`
Expected: FAIL — cache methods/handler absent.

- [ ] **Step 3: Implement the cache and hook**

In `Library` (alias the pure import, e.g. `historyAvailability as resolveHistoryAvailability`, to avoid shadowing the method):
- Private `#history: { data: PlayHistory; fetchedAt: number } | null = null`, `#historyRequest: { generation: number; promise: Promise<PlayHistory> } | null = null`; clear both in `#reset()` (attach/detach/account switch), never write to snapshot/localStorage.
- `historyAvailability(offline = false)`: support is `this.#server?.historySupport?.() ?? (this.#server?.history ? "available" : "plain")`; delegate to pure `resolveHistoryAvailability(this.#history !== null, offline, support)`.
- `loadHistory(offline = false)`: compute availability; if `state !== "available"` throw `new Error(availability.reason)`. Reuse cache when `offline || Date.now() - fetchedAt < HISTORY_FRESH_MS`, returning `{ history: data, now: historyNow(data, fetchedAt, Date.now()) }`. Otherwise dedupe: if `#historyRequest` matches the current `#generation`, await it; else capture `generation`/server and start `server.history()` (throw/return null handling: null or unavailable → error reason). After await, if `generation !== this.#generation` reject with `HISTORY_CHANGED_MESSAGE` and do not store; on success store `{ data, fetchedAt: Date.now() }` only when generation is current, clear `#historyRequest` when it is still this request, then return `{ history: data, now: historyNow(data, fetchedAt, Date.now()) }`. On failure clear the matching request and reject; the old stale cache stays untouched but is never returned as a fresh answer.
- `noteScrobble(songId)`: if `!this.#history` return; otherwise `const now = historyNow(this.#history.data, this.#history.fetchedAt, Date.now()); this.#history = { data: applyHistoryPlay(this.#history.data, songId, now), fetchedAt: this.#history.fetchedAt };`.

In `PlayerStore`:
- Add `#scrobbleHandler: ((songId: string) => void) | null = null` and `useScrobbleHandler` using the existing `useMilestoneHandler` pattern.
- In `#events.time`, capture `const songId = this.track.id` before the async call and replace the scrobble line with `void this.#server.scrobble(songId).then(() => this.#scrobbleHandler?.(songId)).catch(() => {});` so only a fulfilled scrobble patches and a later track change cannot patch the wrong song.

In `App.svelte`: add `player.useScrobbleHandler((songId) => library.noteScrobble(songId));` beside `useLikeHandler`.

- [ ] **Step 4: Run focused tests to verify they pass**

Run: `cd player/ui && npx vitest run src/lib/library/store.test.ts src/lib/player/store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add player/ui/src/lib/library/store.svelte.ts player/ui/src/lib/library/store.test.ts player/ui/src/lib/player/store.svelte.ts player/ui/src/lib/player/store.test.ts player/ui/src/App.svelte
git commit -m "Cache play history and patch it on local scrobbles"
```

---

### Task 4: Header Shuffle gesture, rules sheet and ruled shuffle in Shell

**Files:**
- Modify: `player/ui/src/components/Shell.svelte` (header button ~1373, dialog state/effect ~1075–1165, action-sheet markup ~1437+, shuffle logic ~394–526, Shell’s `.song-action-sheet` style block ~2261–2330)
- Modify: `player/ui/tools/phone-smoke.cjs` (fixture + bounded rules assertions)
- Modify: `docs/player.md` (header Shuffle behavior and rules)

**Interfaces:**
- Consumes: `library.historyAvailability(offline)`, `library.loadHistory(offline)`; Task 2 `ShuffleRule`, `SHUFFLE_RULE_IDS`, `RULE_LABELS`, `filterUnheard`, `ruleSuccessMessage`, `ruleEmptyMessage`, `HistoryAvailability`; existing `shuffled`, `say`, `shuffling`, `player.playQueue`, modal inert/focus effect and `handleDialogKeydown`.
- Produces: `type ShufflePool = { list: Song[]; local: boolean; empty: string; success: string }`; `finishShuffle(pool: ShufflePool, rule: ShuffleRule | undefined): Promise<void>`; `shuffleContext(rule?: ShuffleRule): Promise<void>`; state `shuffleRulesOpen`, `shuffleDialog`, `shuffleReturnFocus`, `shuffleAvailability`; gesture handlers; fixture endpoint + assertions.

Exact behavior:
- Constants `LONG_PRESS_MS = 500`, `LONG_PRESS_SLOP = 10`.
- One shared pointer/keyboard handler set on the rendered header Shuffle button (`id={mobileHeader ? "btn-shuffle-mobile" : "btn-shuffle"}`):
  - `onpointerdown`: ignore non-primary pointers and non-left mouse buttons; clear `swallowShuffleClick`; capture `button = event.currentTarget as HTMLElement`, starting coordinates; after 500 ms (`setTimeout`) if still held, fire `openShuffleRules(button)` and set `swallowShuffleClick = true`. A new pointerdown/keydown starts by clearing the flag.
  - `onpointermove`: cancel the timer when movement exceeds 10 px; `onpointerup`/`onpointercancel`/`onpointerleave`/`onblur` cancel the timer without opening.
  - `onclick`: if `swallowShuffleClick` (set by a hold or contextmenu) clear it and return; else `void shuffleContext()`.
  - `oncontextmenu`: `event.preventDefault()`; cancel any hold timer; open the sheet idempotently (`openShuffleRules(button)` returns early if already open or `shuffling`); set `swallowShuffleClick = true` so a touch-generated follow-up click cannot plain-shuffle.
  - `onkeydown`: clear `swallowShuffleClick`; when `(event.shiftKey && event.key === "F10") || event.key === "ContextMenu"` preventDefault and `openShuffleRules(event.currentTarget as HTMLElement)`.
  - Keep `id`, `title`, `aria-label={shuffleTitle}`, `disabled={shuffling}`; add an accessible-description hint (`aria-description="Long-press or right-click for shuffle rules"`) and append the hint to `title` without changing the shuffle label.
  - In Shell’s style block add `#btn-shuffle, #btn-shuffle-mobile { touch-action: manipulation; -webkit-touch-callout: none; user-select: none; }` so iOS does not raise its own callout/menu.
- `openShuffleRules(button)`: return early when `shuffleRulesOpen || shuffling`; set `shuffleAvailability = library.historyAvailability(offline || !navigator.onLine)` synchronously (no network read before the menu), `shuffleReturnFocus = button`, close other sheets, set `shuffleRulesOpen = true`.
- Rules sheet markup follows the existing scrim/backdrop/sheet structure: `.song-action-scrim` wrapper, `.song-action-backdrop` close button, `.song-action-sheet shuffle-rules` with `bind:this={shuffleDialog}`, `role="dialog" aria-modal="true" aria-label="Shuffle rules" tabindex="-1" onkeydown={handleDialogKeydown}`; heading `.song-action-heading` with title `Shuffle`, a small note `Applies to this shuffle only`, and close ×; then rows in order: `Shuffle`, `Not heard in the last day`, `Not heard in the last week`, `Not heard in the last month` (`RULE_LABELS`). When `shuffleAvailability.state !== "available"`, rule buttons are `disabled` and one `<p class="shuffle-reason" role="status">{shuffleAvailability.reason}</p>` appears; plain `Shuffle` stays enabled (disabled only while `shuffling`). Choosing plain closes the sheet and calls `void shuffleContext()`; choosing a rule closes and calls `void shuffleContext(rule)`.
- Modal integration: add `shuffleRulesOpen`, `shuffleDialog`, `shuffleReturnFocus`. Extend `handleDialogKeydown` so Escape closes `shuffleRulesOpen` first, then the picker, then the action sheet. Extend the modal `$effect`: `modalOpen = Boolean(actionSong || playlistPickerSongs || shuffleRulesOpen)`, dialog choice includes `shuffleRulesOpen ? shuffleDialog : ...`, restore target considers `shuffleReturnFocus` and clears it after returning focus. Backdrop/× use `shuffleRulesOpen = false`. Add within the existing sheet style block: `.shuffle-reason { margin: 2px 3px 0; color: var(--dim); font-size: 12px; }` and `.shuffle-rules > button:disabled { opacity: .45; }`.
- Refactor `shuffleContext(rule?: ShuffleRule)`: keep the `if (shuffling) return; shuffling = true; try { ... } finally { shuffling = false; }` guard. Resolve the active pool through the same branches/messages/local detection as today, producing a `ShufflePool` (`list`, `local`, `empty`, `success`) and call `await finishShuffle(pool, rule)` once instead of repeated play/toast branches. Preserve exact existing messages: collection `No songs in this playlist/album yet.` and success `Shuffling ${collection.name}`; artist empty messages; search-songs empty messages; search albums/artists/playlists `No playable tracks match this view.`; Downloads `No songs downloaded for offline shuffle yet.`; Liked messages; Songs `library.error || "No songs to shuffle yet."`; root/offline kept messages and the `offline && navigator.onLine → loadSongs(true)` transition.
- `finishShuffle(pool, rule)`: empty `pool.list` → `say(pool.empty)`; no rule → `await player.playQueue(shuffled(pool.list), 0); say(pool.success)`; ruled → `await library.loadHistory(pool.local)` (error → `say(error instanceof Error ? error.message : String(error))`, no queue change), `const list = filterUnheard(pool.list, rule, loaded.now, loaded.history)`, empty → `say(ruleEmptyMessage(rule))` without touching the queue, else `await player.playQueue(shuffled(list), 0); say(ruleSuccessMessage(rule, list.length))`.

- [ ] **Step 1: Update the phone-smoke fixture and add failing bounded assertions**

Fixture (`nativeFixture` in `tools/phone-smoke.cjs`):
- Songs are `s00, s01, s10, s11, s20, …, s51` (12 total). Default history marks every song except `s11` as played 3 days ago; `s11` is never played. When a page flag says all heard (e.g. `window.fixtureAllHeard` set by an earlier init script or a localStorage flag read after seeding), mark all 12 songs played 60 s ago. A `fixture.history` override (array of `{id, lastPlayed}`) may supply explicit entries.
- `ping` advertises `hardlyHistory` v1 along with `hardlyActivity` unless `localStorage.getItem("fixture.noHistory") === "1"`.
- Add `case "getHardlyHistory": payload = { hardlyHistory: { asOf: Date.now() / 1000, entry: readHistory() } }; break`.

Add `async function testShuffleRules(browser)` run once from `main()` after the existing loop (bounded pages, phone 390×844, default timeout, no sweeps):
1. Default fixture page: short tap `#btn-shuffle-mobile` → `#toast` shows `Shuffling 12 songs`, no `Shuffle rules` dialog, queue saved; then hold mouse down on the button ~650 ms and release → rules dialog open with the four row labels, the swallowed click does not reshuffle (saved queue unchanged), Escape closes and `document.activeElement.id === "btn-shuffle-mobile"`.
2. Same page: `Shift+F10` on the focused button opens the dialog, Escape closes; dispatching a cancelable `contextmenu` event on the button returns `false` (default prevented) and opens the dialog, then close.
3. Same page: hold and choose `Not heard in the last week` → toast `Shuffling 1 song not heard in the last week`; the saved queue contains only the `s11` song.
4. Fresh page with all 12 songs heard 60 s ago: short tap to establish a queue and snapshot `localStorage.getItem("hl.player.queue.v1")`; hold, choose `Not heard in the last week` → toast `Every song here was heard in the last week. Try a wider window.` and the saved queue is identical.
5. Fresh page with `fixture.noHistory=1`: ping omits `hardlyHistory`; hold opens the rules dialog with the three rule buttons disabled, plain `Shuffle` enabled, and the reason `Update the HardlyListening server to use shuffle rules.` visible; choosing plain closes the sheet and shuffles (toast `Shuffling 12 songs`).
Assert no `pageerror`s on each page.

- [ ] **Step 2: Build and run the smoke test to verify it fails**

Run: `cd player/ui && npm run build:only && node tools/phone-smoke.cjs`
Expected: FAIL — rules sheet/gesture absent.

- [ ] **Step 3: Implement the gesture, sheet and ruled pool helper in Shell; update `docs/player.md`**

Add the state/handlers, extend `handleDialogKeydown` Escape and the modal `$effect`, wire the header button events, add the modal markup, refactor `shuffleContext`/`finishShuffle`, and add the scoped CSS described above. Document the tap/long-press/right-click/keyboard behavior, one-shot rules, and unavailable reasons in `docs/player.md`.

- [ ] **Step 4: Verify the UI**

Run: `cd player/ui && npm run build && npm test && node tools/phone-smoke.cjs`
Expected: svelte-check 0 warnings/errors, all vitest pass, smoke assertions PASS for tap/hold/contextmenu/keyboard/Escape focus/filter/empty/unavailable.
Then from repo root run `node tests/visual/snap.cjs` and inspect every changed screenshot (currently shared web CSS is untouched, so expect no change).

- [ ] **Step 5: Commit**

```bash
git add player/ui/src/components/Shell.svelte player/ui/tools/phone-smoke.cjs docs/player.md player/ui/dist
git commit -m "Add long-press shuffle rules to the player header"
```

---

### Task 5: Version 0.5.0, server deploy, single IPA build and release asset

**Files:**
- Modify: `player/ui/src/lib/app/version.ts` (`APP_VERSION = "0.5.0"`, also fixes the stale `0.4.7`)
- Modify: `player/ui/package.json`, `player/ui/package-lock.json` (root and `packages[""]` version fields), `player/src-tauri/tauri.conf.json`
- Rebuild/commit: `player/ui/dist`
- Reuse `/tmp/hl-049-work/dispatch.py`, `/tmp/hl-049-work/watch.py` copied/updated for branch/version

**Interfaces:**
- Consumes: Task 1 server endpoint + extension; Task 4 built UI; existing Codemagic app `6afbead968ebe2f2ddbaf01b` workflow `player-ios-unsigned`, token `~/.config/codemagic/token`; GitHub release owner `hardlysleeping`, `gh` at `/home/linuxbrew/.linuxbrew/bin/gh`; Forgejo `origin` master → Coolify auto-deploy for `player.hardlysleep.ing`.
- Produces: deployed server advertising `hardlyHistory`, release `player-v0.5.0` with verified IPA asset, local IPA copy, updated receipts/obligations.

- [ ] **Step 1: Bump the version and verify the shell guard**

Set `0.5.0` in `player/ui/src/lib/app/version.ts`, `player/ui/package.json`, `player/ui/package-lock.json` (both version fields), and `player/src-tauri/tauri.conf.json`. Rebuild `player/ui/dist` with `cd player/ui && npm run build:only`.
Run: `cd tests && python3 -m unittest test_player_shell test_player_store_safe -v` → PASS (one version stamped everywhere).

- [ ] **Step 2: Commit and push the implementation branch; open the PR without disturbing PR #9**

Commit version + dist, then push `feat/player-shuffle-rules` to `origin` (Forgejo) and `github`, keeping PR #9 on `fix/player-library-layout-parity` untouched. Open the shuffle PR on GitHub with base `fix/player-library-layout-parity` while #9 is open (or `main` if #9 has merged). Commit only shuffle design/plan/source/dist files — leave unrelated untracked files alone.

- [ ] **Step 3: Deploy the server and verify read-only**

Land only Task 1’s server commit on Forgejo `master` without merging unrelated branch work: `git fetch origin`, branch from `origin/master`, `git cherry-pick <Task 1 commit>`, `git push origin HEAD:master`, switch back. Confirm the Coolify deployment queue row finishes clean (check `df -h /` and live build container if it sits `in_progress`). Read-only live probes:
- `GET https://player.hardlysleep.ing/api/v1/capabilities` lists `{"name": "hardlyHistory", "versions": [1]}`.
- Unauthenticated `GET https://player.hardlysleep.ing/rest/getHardlyHistory.view?f=json` returns `subsonic-response.error.code == 40`.
- Do not call the endpoint with real member credentials or write any test history to the live store.

- [ ] **Step 4: Dispatch exactly ONE Codemagic build and verify the IPA**

Copy/update `/tmp/hl-049-work/dispatch.py` branch to `feat/player-shuffle-rules` (pushed to GitHub) and `/tmp/hl-049-work/watch.py` expected version to `0.5.0`, then dispatch once (one retry only if a runner never arrives) and wait for completion. Download the artifact URL with `-L`. Verify: bundle id `ing.hardlysleep.listening.player`, version `0.5.0`, arm64, unsigned, `UIBackgroundModes` includes `audio`, `NSAllowsLocalNetworking` present, and embedded JS/CSS assets match tracked `player/ui/dist`; copy to `~/IPA/HardlyListeningPlayer-0.5.0-<sha7>-unsigned.ipa` with SHA-256 recorded.

- [ ] **Step 5: Publish the release asset and update follow-up records**

Publish GitHub release `player-v0.5.0` and upload the verified IPA using the 0.4.9 asset naming convention (`HardlyListeningPlayer-0.5.0-<sha7>-unsigned.ipa`, `gh release upload --clobber`; Publishing does not refresh the asset). Verify the public download (`curl -L`) matches the local SHA-256. Update the receipt under `/tmp/hl-049-work/` and record deploy/IPA obligations; keep on-device acceptance tracked unless a physical iPhone is attached.

- [ ] **Step 6: Final commit (if any receipt/version files remain)**

```bash
git add player/ui/src/lib/app/version.ts player/ui/package.json player/ui/package-lock.json player/src-tauri/tauri.conf.json player/ui/dist
git commit -m "Release player 0.5.0 with shuffle rules"
```

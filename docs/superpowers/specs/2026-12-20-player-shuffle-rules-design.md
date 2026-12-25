# Player shuffle rules — design

Status: approved (2026-12-20, Q26 A); Q24 A and Q25 A incorporated

> **Superseded in part (2026-12-24):** history now persists in the per-account device snapshot
> (revision 1 optional `history` / `pending`), offline plays record locally whether or not the
> server scrobble succeeds, and offline likes/playlist edits replay on reconnect. See
> `docs/player.md` under "Play history and waiting writes live in the device snapshot".

## Intent

Give the HardlyListening iPhone player a long-press on the header Shuffle button that opens a
small rules menu: plain Shuffle, plus “Not heard in the last day / week / month”. Rules use the
signed-in member’s own play history, so the player can leave out songs they have heard recently
without the website or another device being involved.

Q22 chose the history source: the HardlyListening server exposes the member’s own last-played
times, and the app filters the current shuffle pool locally. Q23 chose a one-shot rule: tapping
the header still plain-shuffles; choosing a rule from the menu applies it to that shuffle only.

## Goals

- Tap on either header Shuffle button (phone or desktop layout) behaves exactly as today.
- Long-press opens a sheet containing plain Shuffle and the three “Not heard…” rules.
- A chosen rule reshuffles whatever the header Shuffle would shuffle today: the active album,
  playlist, artist, search results, Downloads, Liked, Songs view, or the whole library.
- Rules work from the member’s own history recorded by both the website and the app.
- A plain Subsonic server, an older HardlyListening server, or an offline device with no history
  shows the rules unavailable with a reason. Plain Shuffle still works there.
- The response shape and extension are reusable by later rules without another server change.

## Non-goals / anti-goals

- No sticky rule mode: a rule is not remembered as the button default (Q23 A).
- No server-side shuffle or per-window filtering endpoint.
- No new rule types yet (year, never played, least-recently-played); the data model permits them.
- No change to the website DJ shuffle, the fullscreen player’s `#pfshuffle`, or the ghost Shuffle
  buttons in album/playlist detail. Only the header button’s long-press opens rules.
- No disk persistence of play history; no play history leaves the phone↔server relationship.
- No silent fallback: a rule that empties the pool, or whose history read fails, must say so and
  must not substitute a plain shuffle.
- Never read another member’s history, and never accept a member id parameter on the history read.

## Constraints

- Server: Python, SQLite, OpenSubsonic `/rest/` surface in `listening.py`/`subsonic.py`, read
  logic next to `stats.py`. `listen_events` already holds every dated play from both writers
  (`source='web'` and `source='subsonic'`) and is indexed by `(member_id, ts DESC)`. No schema
  migration is needed.
- “Heard” means a play row exists for that member and track: the app reports a scrobble once
  playback starts, and the website records the same kind of row. Deduplication is the existing
  history rule.
- Auth is the existing Subsonic device credential boundary and shared device-request budget.
- Player: Svelte 5 SPA in `player/ui`, typed `SubsonicClient`/`MusicServer` seam, per-account
  in-memory `Library` store, modal sheets already styled in `Shell.svelte`; the phone header
  and desktop header buttons share the shuffle handler. `player/ui/dist` is tracked and shipped
  in the IPA.
- The player is Tauri/iOS WebView: touch long-press must work without a native menu, and the
  page cannot bypass the existing transport seam.

## Approaches considered

### History source (Q22)

1. **Own-history read from HardlyListening + local filtering — chosen.** One authenticated read
   returns the member’s latest play per track. Any window (and later rules) can be computed on
   the device from the same answer. Costs a server deploy and a new extension, and the client
   must handle timestamps and cache lifetime.
2. **Reuse `stats`/`getHardlyMemberProfile`.** Rejected: those are ranked, limited and aggregated
   views; a truncated chart cannot prove a track was *not* played recently.
3. **Server filters by requested window (`days=1|7|30`).** Rejected: smaller payload, but each
   future rule becomes another server contract/parameter; Q22 picked a reusable read.
4. **Build history only from scrobbles this app remembers.** Rejected: misses website plays,
   older plays and other devices, so “not heard” would be wrong.

### Rule lifetime (Q23)

- **A. One-shot — chosen.** Tap stays plain Shuffle; picking a rule applies to that shuffle only.
  Predictable and preserves the existing tap behavior.
- **B. Sticky rule.** Rejected for now: the same button would sometimes mean a filtered shuffle,
  requiring persistent state and a visible active-rule indicator.

### Menu affordance

- **Long-press header Shuffle + `contextmenu` + keyboard together — chosen.** Matches the request,
  adds no chrome. Plain tap keeps its current meaning. The sheet reuses the existing song-action
  sheet pattern, scrim, focus trap and mobile bottom-sheet geometry.
- Making tap open the menu was rejected because it changes the existing one-tap shuffle.
- A separate visible chevron/button was rejected as extra chrome for a secondary action.

## Server contract

Advertise a new OpenSubsonic extension in `subsonic.EXTENSIONS`:

```json
{ "name": "hardlyHistory", "versions": [1] }
```

`/api/v1/capabilities` reports the same list through its existing reference, so there is one
source of truth.

Endpoint: `/rest/getHardlyHistory.view` (JSON or XML through the normal envelope).

- Authentication: existing device credentials only (`u` with `p` or salted `t`/`s`); the member
  is always the member bound to that device. No `id`/member parameter. Unauthenticated or
  revoked devices keep the standard failure (code 40).
- No required parameters beyond protocol/auth parameters. Rate limiting uses the existing
  device-request bucket.
- Read: for the device’s member only, one row per distinct track that member has played:
  the newest `ts` in `listen_events`, newest first. Return all such tracks (one per track, no
  per-play rows); the client intersects with the current shuffle pool. Requesting member has at
  most one row per track they played, so the payload stays bounded by their own played tracks.
- Response payload:

```json
{
  "hardlyHistory": {
    "asOf": 1766217600.0,
    "entry": [
      { "id": "42", "lastPlayed": 1766217500.5 },
      { "id": "17", "lastPlayed": 1766190000.0 }
    ]
  }
}
```

`id` is the track id as a string, matching Subsonic song ids. `lastPlayed` is the server epoch
seconds of that track’s newest play. `asOf` is the server’s epoch seconds at the read, so the
client can measure windows without trusting the phone clock to match the server. An empty
history is `entry: []` in JSON (and naturally no entry rows in XML).

Place the SQL read next to the other `listen_events` reads in `stats.py` (for example a
function returning `asOf` and the aggregated rows), and route the endpoint beside
`getHardlyActivity`/`getHardlyMemberProfile` before the catalogue request in `listening.py`.

## Player behavior

### Capability and availability

- The client recognises `hardlyHistory` from the capabilities it already reads at connect/ping.
  The menu checks availability without doing a network read first.
- Three unavailable reasons, phrased in one place so menu and errors agree:
  - plain Subsonic (no extension, server type not HardlyListening): rules are not available on
    this server;
  - a HardlyListening server that is too old to announce the extension: update the server;
  - offline with no cached history from this run: connect to the server.
- Plain Shuffle remains enabled in every case. When unavailable, the rule rows are visibly
  disabled and the sheet shows one short reason line; the same reason is used if a ruled shuffle
  is somehow attempted in that state.

### History read, cache and freshness

- Add a client method on the `SubsonicClient`/`MusicServer` seam that returns the normalised
  history (`asOf` plus a map from song id to last-played seconds), `null` when the server is not
  supported, and throws the server-update sentence for an old HardlyListening server. Malformed
  `hardlyHistory`/`entry` is an invalid-response error; malformed individual entries are ignored.
- Normalisation and the rule math are pure helpers with unit tests (alongside the existing
  `lib/hardly` normalisers and player/library helpers).
- The `Library` store owns the in-memory cache for the connected account: one response, cleared
  in reset/attach/detach and on account switch, with in-flight deduplication and stale-response
  protection like its other reads. It is not written to the device snapshot/localStorage.
- When a rule is chosen while online, reuse the cache if it was fetched in the last 10 minutes;
  otherwise fetch a fresh read. A failed refreshed read shows an error and does not shuffle with
  stale data.
- While offline, the 10-minute freshness rule does not apply: rules stay enabled using the last
  in-memory history from this run, even if older than 10 minutes. After a fresh app launch
  offline the cache is empty, so rules are disabled with the offline reason. Windows still
  advance using the elapsed-time anchor below (Q24 A).
- A successful scrobble from this player patches the cache: if history is cached for the
  connected account, that track's `lastPlayed` is set to the effective server time of the
  successful scrobble, so the song just played is immediately treated as heard and excluded by
  the chosen window. The rest of the cache is kept. A failed scrobble patches nothing; if no
  history is cached there is nothing to patch. The player-to-library hook lives in the existing
  PlayerStore/Library seam (Q25 A).
- Rules compute “now” from the server’s `asOf` plus elapsed local time since the read, clamped
  so a backwards clock jump does not fabricate negative age. This keeps day/week/month aligned
  with server timestamps.

### Rule semantics

- Trailing windows: last day = 24 hours, last week = 7 days, last month = 30 days. Day is a
  rolling 24 hours like the others, not the website chart’s local calendar day.
- A track is excluded when its `lastPlayed` is inside the chosen window (`lastPlayed >= now -
  window`); future timestamps count as heard. A track absent from history (never played by this
  member) is eligible, as is a track played before the window.
- Filtering happens after the same active-view pool resolution that plain `shuffleContext()`
  uses, so every existing shuffle context keeps parity. Do not mutate the source list; preserve
  order before the existing Fisher–Yates shuffle.
- If the filtered pool is empty, do not change the queue; show a clear message naming the rule
  and suggesting a wider window.
- On success, play the shuffled filtered queue (same `player.playQueue(..., 0)` path as today)
  and make the toast name the rule and count (for example “Shuffling 14 songs not heard in the
  last week”).
- Rules are one-shot and need no persistence across taps, reloads or accounts.

### Gesture and sheet

- Both header Shuffle buttons keep their existing click → plain shuffle. A hold starts a
  ~500 ms timer on pointer down; movement past a small slop (~8–10 px), pointer cancel/leave, or
  losing focus cancels it. When it fires, open the rules sheet and swallow exactly the click
  that follows that pointer sequence.
- `contextmenu` on the button is prevented and opens the same sheet (covers mouse right-click
  and the platform's long-press context event; opening is idempotent if the timer already
  fired). Keyboard `Shift+F10` / `ContextMenu` opens it too, so the rules are reachable without
  a pointer. Hint the gesture in the button's title/accessible description while keeping its
  existing shuffle label.
- The sheet is a modal dialog using the existing scrim/sheet styling and the existing focus
  trap/inert logic (extended to include this sheet). Backdrop, × and Escape close it; focus
  returns to the shuffle button. Rows:

```
Shuffle
────────
Shuffle
Not heard in the last day
Not heard in the last week
Not heard in the last month
```

- Selecting plain Shuffle closes the sheet and runs the existing plain shuffle. Selecting a
  rule closes the sheet and runs the ruled shuffle for the active view; while a shuffle/fetch
  is in flight, use the existing busy guard so double taps cannot start two queues.

## Files likely touched

- Server: `subsonic.py` (extension), `stats.py` (read), `listening.py` (authenticated route),
  `tests/test_listen_events_subsonic.py` (and the existing capabilities test guards the list).
- Player: `lib/subsonic` (client seam/types/capability check), `lib/hardly` (history normaliser),
  new pure shuffle-rule helper, `lib/library/store.svelte.ts` (history cache/availability and
  local-scrobble patch), `lib/player/store.svelte.ts` (scrobble success hook),
  `lib/app/session.svelte.ts` if capability/callback wiring is needed, `components/Shell.svelte`
  (header gesture, sheet, ruled `shuffleContext`), tests/phone-smoke fixture.
- Docs: `docs/player/social.md` or a small adjacent section for the extension contract, and the
  button behavior in `docs/player.md`.
- Version files for the next IPA release, rebuilt tracked `player/ui/dist`.

## Verification and release

- Python HTTP tests: extension advertised; authenticated own-history response includes both
  sources, one row per track with newest timestamp, excludes another member, handles empty
  history, rejects unauthenticated access with code 40; XML envelope remains valid.
- Vitest: client capability/history parsing and errors; pure filter windows/boundaries/never
  played/order/empty; cache reuse, online freshness, offline use of an old cache, account-switch
  reset, local-scrobble patch excluding the just-played track; availability reasons.
- UI proof in the existing phone-smoke fixture: tap still plain-shuffles; hold opens the sheet;
  choosing a rule filters the queue from fixture history and names the rule; unavailable state
  shows disabled rows/reason; Escape closes and returns focus. Use one bounded run, not repeated
  probe sweeps.
- `svelte-check` warning threshold 0/0 and the production UI build; commit the rebuilt tracked
  `player/ui/dist`.
- Server deploy first (Forgejo → Coolify), verify the serving revision advertises
  `hardlyHistory` and rejects unauthenticated `getHardlyHistory` with the normal code. Read-only
  probes only; no test writes to real member history.
- Build the new IPA once via the single Codemagic dispatch (one retry max), verify bundle id,
  version, arm64/unsigned, background audio/ATS and embedded assets match dist, then publish the
  release asset with matching SHA. On-device acceptance remains a tracked follow-up unless a
  device is attached.

## Builder check calls made already

- Cache reuse window: 10 minutes in memory while online; no disk persistence. Offline uses the
  last in-memory history from the run regardless of its age (Q24 A); rules are disabled only
  when no history was fetched this run.
- Local scrobbles: a successful app scrobble patches that track's `lastPlayed` in the cached
  history to effective now (Q25 A), so a just-played song is treated as heard immediately.
- Servers' `asOf` plus elapsed local time anchors windows.
- Version: next feature release 0.5.0 in the existing version locations (unless the repo's
  release convention dictates otherwise when the plan is written).
- Long-press threshold/timer (~500 ms, ~10 px) and exact English toast/reason wording are
  implementation details; preserve the rule names above.

## What is left to the builder

- Choose file/module names and integrate the pointer/keyboard gesture cleanly with Svelte
  lifecycle listeners and the existing modal focus/inert machinery.
- Decide the exact wording for success, empty-pool and unavailable reasons in the app's voice,
  keeping the rule labels and the update/plain/offline distinctions.
- Build the tests and choose the minimal fixture updates in `phone-smoke.cjs`.
- Determine the branch/PR stack relative to the still-open PR #9 without disturbing it.
- Execute server deploy, single IPA build, release asset and follow-up obligation recording.

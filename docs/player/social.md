# Community activity in the player

HardlyListening's community activity uses the same daily feed as the website, with pinned
boosts, per-member day cards, play/add/playlist counts, and expandable groups of entries.
The player filters the visible feed with its contextual search and refreshes while the Activity
tab is visible.

The server advertises the `hardlyActivity` OpenSubsonic extension (version 1). The player
then calls `/rest/getHardlyActivity.view` with its existing device credential and an optional
`limit` (default 80, range 1–200). The response uses the standard Subsonic JSON envelope,
with `hardlyActivity.entry` containing the rows returned by `social.service.feed`.
Authentication and rate limiting are the same as for other device requests. The website's
existing versioned feed endpoint and browser-session authentication remain available.

The client normalizes the feed using the shared social types in `src/lib/hardly/social.ts`.
It offers standard Subsonic now-playing activity on other Subsonic servers. An older
HardlyListening server prompts for a server update so the community feed can be loaded.
A server or network refusal is displayed with a retry action.

The legacy public-read capability probe and adapter remain available for local-mode server
reads. Those routes require a browser session when server accounts are enabled, so the
packaged player's community feed uses the authenticated device endpoint.

Selecting a member opens their website profile using the authenticated
`/rest/getHardlyMemberProfile.view` endpoint, with its member ID and listening period.

## Incognito listening

Incognito is an account-wide listening visibility setting. The server owns the value; it defaults
to off and the same value is shared by the website and the iPhone app. Turning it on changes how
plays recorded from that moment are stored and read — it never reclassifies older plays. Adds,
playlists and boosts stay public. The owner still sees their own incognito plays, marked with the
incognito icon (`incognitoIcon`, `aria-label="Incognito play"` on the website); other people do
not see them anywhere.

### Subsonic contract

The server advertises the `hardlyIncognito` OpenSubsonic extension (version 1). The player calls
`/rest/getHardlyIncognito.view` and `/rest/setHardlyIncognito.view` with its existing device
credential. The member is always the member bound to that device; no member parameter is accepted.

* `getHardlyIncognito` (no parameters) answers
  `{"hardlyIncognito": {"incognito": true|false}}` (standard JSON envelope, or XML).
* `setHardlyIncognito` takes `incognito` as `true`/`1`/`false`/`0`, case-insensitively. Invalid
  values answer `400` with `"incognito must be true or false"`. The response is
  `{"hardlyIncognito": {"incognito": true|false}}`.
* `getNowPlaying` entries carry `incognito: true|false` from the server-side state for the
  member's own Now Playing read. `nowplaying.put` derives visibility from the server-side incognito
  setting, never from a client payload; `nowplaying.get` returns nothing for a non-owner or
  anonymous reader of a private state, and public reads strip the `incognito` field.
* Subsonic `scrobble`/`reportPlayback` dated plays pass the member's incognito value to
  `activity.log_play` and `activity.record`. A `submission=false` notification writes no dated row.

### Browser contract

`/api/listening/incognito` is the unversioned member route (it is not part of `/api/v1`).
`GET` returns `{"incognito": true|false}` using the signed-in member (`limit` bucket `now`, 120);
`POST` requires CSRF, uses the `now-write` bucket (120), and accepts a JSON object whose only key
is `incognito` with a boolean value, answering `{"incognito": true|false}`. Other bodies answer
`400` with `"incognito must be true or false"`. Query keys `member`, `member_id`, `id`, `uid` or
`user` are refused with `400` `"Incognito is always the signed-in member"`. Authentication is the
browser session, and the route belongs to Library (`listening.py` → `incognito.py`).

### Visibility

| surface | other people | the owner |
| --- | --- | --- |
| Activity feed (`/api/v1/social/activity` is reader-auth and has no viewer, so it shows public rows only; Activity's browser service passes the viewer) | incognito listen rows hidden before the row limit; never read | own incognito listen rows shown, marked `incognito: true` / incognito icon on the website |
| Member profile history and stats | incognito plays excluded; summary uses public plays only | profile and stats include own incognito plays; owner track rows carry `incognito_plays` |
| Popular charts and listener counts | incognito excluded; `listeners` counts distinct public listeners | viewer's own incognito counted when a viewer is passed; `incognito_plays` only for the viewer and only when > 0 |
| Now Playing (`/rest/getNowPlaying.view`) | private state returns `None`; public read does not carry `incognito` | own state returned, with `incognito` |
| Adds, playlists, boosts | public | public |

Deduplication for listen rows includes incognito (`LISTEN_REPEAT` / `PLAY_DEDUPE`): an incognito
play and a public play within the dedupe window are distinct, and non-listen kinds always store
incognito `0`.

### Player and website toggle

The player shows the incognito toggle in Activity only when the server advertises
`hardlyIncognito`; plain Subsonic servers have no control. On an older HardlyListening server the
control is disabled with `"Update the HardlyListening server to use incognito listening."` Other
failure reasons are `"Incognito is not available on this server."` (plain Subsonic), `"Connect to
the server to use incognito listening."` (offline), `"The incognito setting returned an invalid
response."` (invalid server answer), and `"Could not save incognito setting."` (save failure).
The toggle is a `role="switch"` with `aria-checked` plus legacy `aria-pressed`, announces
`Saving…` while busy, and reads the server value when Activity opens rather than caching it as
truth.

The website Activity toggle (`#incognito-toggle`) uses the same `/api/listening/incognito`
contract and wording: `"On — only you see your plays."` / `"Off — your plays appear in
Activity."` An unreachable update server shows
`"Update the HardlyListening server to use incognito listening."` The toggle icons and owner-side
marking are display only; they never reclassify stored plays.

## Shuffle history

The server advertises the `hardlyHistory` OpenSubsonic extension (version 1). The player
then calls `/rest/getHardlyHistory.view` with its existing device credential and no
parameters. The response uses the standard Subsonic JSON envelope (or XML), with
`hardlyHistory.asOf` holding the server epoch seconds at the read and `hardlyHistory.entry`
holding `{id, lastPlayed}` rows: one per distinct track the device's member has played,
with the newest `ts` from `listen_events` across both website (`source='web'`) and Subsonic
(`source='subsonic'`) plays, newest first. Authentication is the device credential only:
the member is always the member bound to that device, and no member or id parameter is
read. Unauthenticated or revoked devices keep the standard code 40 failure, and rate
limiting uses the existing device-request bucket.

The player normalises the response in `src/lib/hardly/history.ts`. Filtering for the
day/week/month shuffle rules happens locally on the device against the current shuffle
pool, using trailing windows anchored to the server's `asOf` plus elapsed local time. The
same read can support later rules without another server change.
The profile uses the same server service and includes the listening history and statistics
shown on the site. The player requests JSON from both endpoints. Playback of profile tracks goes through
the ordinary scoped `getSong` and stream requests. The player reports a single scrobble once
playback has started. Dated Subsonic plays also appear in the community feed.

The activity extension is read-only. The player's library and playback actions continue to
use the existing member-scoped Subsonic endpoints.

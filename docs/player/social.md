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

"""What members did — the Feed's Activity tab.

Written at the moment something happens (a play, a download, a playlist edit, a
join, a rename). Plays are the noisy kind, so they are deduplicated on write and
**folded into a day card on read**: everything one member did between midnight and
midnight is a single collapsed card carrying per-kind counts (played 12 · added 3 ·
2 playlists) with every entry still inside it, revealed five at a time. An entry per
sitting made an evening of listening look like a dozen separate people in the feed.

Attribution comes from `member_items` (see library/quota.py), so a track's owner
is whoever claimed it directly, else whoever claimed the playlist it came in with.
"""

from __future__ import annotations

import time
import importlib

# The boost slot moved to `social/boosts.py` (SOCIAL-001). These names stay here because
# `activity.boost` is called from the queue, Subsonic and the web routes, and the top-level
# `activity` module is an alias of this one: a re-export keeps every old call site working
# and keeps the object identity a patch relies on.
from social.boosts import BOOST_TTL, active_boosts, boost, current_boost  # noqa: F401

LISTEN_GAP = 30 * 60        # listens by one member inside this window stack
LISTEN_REPEAT = 10 * 60     # the same track again this soon is not a new event
PLAY_DEDUPE = 30            # the same track this soon is one play, not two reports
KEEP = 4000                 # rows kept; the feed only reads the newest ~80

KIND_ADD = "add"
KIND_LISTEN = "listen"
KIND_JOIN = "join"
KIND_NAME = "name"
KIND_PLAYLIST_NEW = "playlist_new"
KIND_PLAYLIST_EDIT = "playlist_edit"
KIND_PLAYLIST_DELETE = "playlist_delete"


def record(store, kind: str, member_id: str = "", track_id: int = 0,
           playlist_id: int = 0, detail: str = "", commit: bool = True,
           incognito: int = 0) -> None:
    """Append one event. Silent: the feed must never break a write path."""
    try:
        now = time.time()
        private = int(bool(incognito)) if kind == KIND_LISTEN else 0
        with store.lock:
            if kind == KIND_LISTEN and member_id and track_id:
                last = store.conn.execute(
                    "SELECT ts, track_id, incognito FROM activity WHERE kind='listen' "
                    "AND member_id=? ORDER BY id DESC LIMIT 1", (member_id,)).fetchone()
                if (last and last["track_id"] == track_id
                        and int(last["incognito"] or 0) == private
                        and now - last["ts"] < LISTEN_REPEAT):
                    return
            store.conn.execute(
                "INSERT INTO activity(ts,member_id,kind,track_id,playlist_id,detail,incognito)"
                " VALUES(?,?,?,?,?,?,?)",
                (now, member_id or "", kind, int(track_id or 0), int(playlist_id or 0),
                 (detail or "")[:300], private))
            store.conn.execute(
                "DELETE FROM activity WHERE id < (SELECT MAX(id)-? FROM activity)", (KEEP,))
            if commit:
                store.conn.commit()
    except Exception:
        # Activity is a view of history, never a reason for a download or an edit
        # to fail.
        try:
            store.conn.rollback()
        except Exception:
            pass


def log_play(store, member_id: str, track_id: int, source: str = "web",
             now: float | None = None, incognito: int = 0) -> bool:
    """Append one dated play to `listen_events`, the history the stats read.

    Separate from `record()`: that one is the Feed (folded, deduped by the ten-minute
    rule, trimmed to 4000 rows), this one is evidence that must still be there in
    December. The only rule applied here is the double-report guard — a reload, a
    re-entered page or a client that sends a play twice inside half a minute is one
    play, not two. Returns whether a row was written.
    """
    if not member_id or not track_id:
        return False
    ts = time.time() if now is None else float(now)
    private = int(bool(incognito))
    try:
        with store.lock:
            last = store.conn.execute(
                "SELECT ts, incognito FROM listen_events WHERE member_id=? AND track_id=?"
                " ORDER BY ts DESC LIMIT 1", (member_id, int(track_id))).fetchone()
            if (last and int(last["incognito"] or 0) == private
                    and ts - last["ts"] < PLAY_DEDUPE):
                return False
            store.conn.execute(
                "INSERT INTO listen_events(ts,member_id,track_id,source,incognito)"
                " VALUES(?,?,?,?,?)",
                (ts, member_id, int(track_id), source, private))
            store.conn.commit()
            return True
    except Exception:
        # A missed play is not worth breaking playback, exactly like the feed.
        try:
            store.conn.rollback()
        except Exception:
            pass
        return False


def _track(store, track_id: int) -> dict:
    if not track_id:
        return {}
    row = store.conn.execute(
        "SELECT id, title, artist_name FROM tracks WHERE id=?", (track_id,)).fetchone()
    return dict(row) if row else {}


def _group_for(kind: str) -> str:
    """Which part of a day card an event belongs to."""
    if kind == KIND_LISTEN:
        return "listen"
    if kind == KIND_ADD:
        return "add"
    if kind in (KIND_PLAYLIST_NEW, KIND_PLAYLIST_EDIT, KIND_PLAYLIST_DELETE):
        return "playlist"
    return "other"


def day_key(ts: float) -> str:
    return time.strftime("%Y-%m-%d", time.localtime(ts))


def feed(store, limit: int = 80, now: float | None = None,
         viewer: str | None = None, include_shares: bool = False) -> list[dict]:
    """Active boosts first, then one card per member per day.

    A day card bundles everything that member did between midnight and midnight —
    plays, additions, playlist work, joins and renames — with a count per kind and
    the individual entries still inside it. One person listening all evening is a
    single line in the feed instead of an entry per sitting; the UI collapses the
    detail and reveals it five at a time. Cards are ordered by their newest event,
    so any new action lifts that member's card to the top.

    Incognito listens are visible only to their own member: `viewer` is the signed-in
    member id (or `None` for an anonymous reader), and the SQL filter runs before the
    row limit so day counts and ordering match what the viewer can see.

    With `include_shares=True` the feed switches to the share shape: live share pins
    first (newest first, outside `limit`), then day cards and non-pinned shares merged
    by `(ts, id)` descending and capped at `limit`. Legacy `song_boosts` rows are
    ignored in that shape; the default path stays exactly as it was.
    """
    boosts = [] if include_shares else active_boosts(store, limit, now)
    with store.lock:
        rows = [dict(r) for r in store.conn.execute(
            "SELECT a.*, m.display_name AS member_name, m.profile_icon AS member_icon,"
            " p.title AS playlist_title"
            " FROM activity a LEFT JOIN members m ON m.id=a.member_id"
            " LEFT JOIN playlists p ON p.id=a.playlist_id"
            " WHERE a.incognito=0 OR (a.member_id=? AND a.incognito=1)"
            " ORDER BY a.ts DESC, a.id DESC LIMIT ?",
            (viewer or "", int(limit) * 12)).fetchall()]
        buckets: dict[tuple, dict] = {}
        order: list[tuple] = []
        for row in rows:
            ts = row["ts"]
            key = (row["member_id"], day_key(ts))
            card = buckets.get(key)
            if card is None:
                card = {
                    "kind": "day", "member_id": row["member_id"],
                    "member": (row["member_name"] or "").strip() or "Someone",
                    "member_icon": row["member_icon"] or "",
                    "day": key[1], "ts": ts, "first_ts": ts,
                    "counts": {}, "groups": {"listen": [], "add": [],
                                             "playlist": [], "other": []},
                }
                buckets[key] = card
                order.append(key)
            card["first_ts"] = ts          # rows arrive newest-first
            group = _group_for(row["kind"])
            if group in ("listen", "add"):
                track = _track(store, row["track_id"])
                if not track:
                    continue
                entry = dict(track, ts=ts)
                if group == "listen" and row.get("incognito"):
                    entry["incognito"] = True
            elif group == "playlist":
                entry = {"ts": ts, "kind": row["kind"], "id": row["playlist_id"],
                         "title": row["playlist_title"] or row["detail"] or ""}
            else:
                entry = {"ts": ts, "kind": row["kind"], "detail": row["detail"] or ""}
            card["groups"][group].append(entry)
            card["counts"][group] = card["counts"].get(group, 0) + 1
        items = [buckets[k] for k in order][:max(1, int(limit))]
    if not include_shares:
        return boosts + items
    shares = importlib.import_module('social.activity_shares')
    pinned = shares.pins(store, limit, now)
    chronological = shares.recent(store, limit, now,
                                  exclude_ids=[item['id'] for item in pinned])
    merged = items + chronological
    merged.sort(key=lambda item: (item.get('ts') or 0, item.get('id') or 0), reverse=True)
    merged = merged[:max(1, int(limit))]
    summaries = shares.share_summaries(
        store, [item['id'] for item in pinned + chronological], viewer)
    for item in pinned + merged:
        if item.get('kind') == 'share':
            item['summary'] = summaries.get(str(item['id']), {
                'score': 0, 'up': 0, 'down': 0, 'vote': 0, 'comments': 0})
    return pinned + merged


def listen(store, member: dict | None, track_id: int) -> None:
    """A play, from the browser. Deduped; the stack happens at read time."""
    if not member or not track_id:
        return
    import incognito
    private = int(incognito.get(store, member["id"]))
    record(store, KIND_LISTEN, member_id=member["id"], track_id=track_id,
           incognito=private)
    # The feed's copy is folded and trimmed; the stats need their own dated row.
    log_play(store, member["id"], track_id, "web", incognito=private)

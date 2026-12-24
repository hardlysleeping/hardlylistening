"""Activity shares: lasting posts with a 24-hour pin per member.

A share is its own row (`activity_shares`), never folded into the day cards or trimmed with the
4000-row Activity log. Every share is a new post; the newest row for a member is that member's
single live pin while `pinned_until > now`, then it simply stays in the chronological feed.

Discussion about a share reuses the social comment/vote/like tables under `kind = 'share'`.
`social.service` is the entry point; this module owns the table and the queries.
"""
from __future__ import annotations

import importlib
import time

from security import Denied

TTL = 24 * 60 * 60


def schema(store):
    with store.lock:
        store.conn.executescript('''
        CREATE TABLE IF NOT EXISTS activity_shares (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          member_id TEXT NOT NULL,
          track_id INTEGER NOT NULL,
          ts REAL NOT NULL,
          pinned_until REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS activity_share_member
          ON activity_shares(member_id, id DESC);
        CREATE INDEX IF NOT EXISTS activity_share_ts
          ON activity_shares(ts DESC, id DESC);
        ''')
        store.conn.commit()


def share(store, member_id: str, track_id: int, now: float | None = None) -> dict:
    """Create one lasting share post; the newest share also becomes the member's pin."""
    if not member_id:
        raise Denied(401, 'Sign in to share a song')
    if type(track_id) is not int or track_id < 1:
        raise Denied(400, 'Positive track_id required')
    ts = time.time() if now is None else float(now)
    pinned_until = ts + TTL
    with store.lock:
        schema(store)
        importlib.import_module('social.comments').schema(store)
        track = store.conn.execute(
            'SELECT id, title, artist_name FROM tracks WHERE id=? AND deleted=0',
            (track_id,)).fetchone()
        if not track:
            raise Denied(404, 'Track not found')
        with store.conn:
            cur = store.conn.execute(
                'INSERT INTO activity_shares(member_id,track_id,ts,pinned_until)'
                ' VALUES(?,?,?,?)', (member_id, track_id, ts, pinned_until))
            share_id = cur.lastrowid
    return {'id': share_id, 'track_id': track_id, 'ts': ts, 'pinned_until': pinned_until,
            'track': {'id': track['id'], 'title': track['title'],
                      'artist_name': track['artist_name']}}


def _item(row, pinned: bool) -> dict:
    return {
        'kind': 'share', 'id': row['id'], 'ts': row['ts'], 'pinned': bool(pinned),
        'pinned_until': row['pinned_until'], 'member_id': row['member_id'],
        'member': (row['display_name'] or '').strip() or 'Someone',
        'member_icon': row['profile_icon'] or '',
        'track': {'id': row['track_id'], 'title': row['title'],
                  'artist_name': row['artist_name']},
    }


_PIN_QUERY = '''
    SELECT s.id, s.member_id, s.track_id, s.ts, s.pinned_until,
           m.display_name, m.profile_icon, t.title, t.artist_name
      FROM activity_shares s
      JOIN members m ON m.id = s.member_id
      JOIN tracks t ON t.id = s.track_id AND t.deleted = 0
     WHERE s.pinned_until > ?
       AND s.id = (
         SELECT s2.id FROM activity_shares s2
           JOIN tracks t2 ON t2.id = s2.track_id AND t2.deleted = 0
          WHERE s2.member_id = s.member_id AND s2.pinned_until > ?
          ORDER BY s2.id DESC LIMIT 1)
     ORDER BY s.ts DESC, s.id DESC LIMIT ?
'''


def pins(store, limit: int = 80, now: float | None = None) -> list[dict]:
    """Every member's live pin, newest first."""
    at = time.time() if now is None else float(now)
    with store.lock:
        schema(store)
        rows = store.conn.execute(
            _PIN_QUERY, (at, at, max(1, int(limit)))).fetchall()
    return [_item(row, True) for row in rows]


def recent(store, limit: int = 80, now: float | None = None,
           exclude_ids=()) -> list[dict]:
    """Chronological shares that are not already shown as a pin."""
    excluded = [int(i) for i in exclude_ids]
    with store.lock:
        schema(store)
        marks = ','.join('?' * len(excluded))
        where = f' AND s.id NOT IN ({marks})' if excluded else ''
        rows = store.conn.execute(
            'SELECT s.id, s.member_id, s.track_id, s.ts, s.pinned_until,'
            ' m.display_name, m.profile_icon, t.title, t.artist_name'
            ' FROM activity_shares s'
            ' JOIN members m ON m.id = s.member_id'
            ' JOIN tracks t ON t.id = s.track_id AND t.deleted = 0'
            ' WHERE 1=1' + where +
            ' ORDER BY s.ts DESC, s.id DESC LIMIT ?',
            (*excluded, max(1, int(limit)))).fetchall()
    return [_item(row, False) for row in rows]


def share_summaries(store, ids, viewer: str | None = None) -> dict:
    """One batch call for every share's score and comment count."""
    targets = [str(i) for i in ids]
    if not targets:
        return {}
    comments = importlib.import_module('social.comments')
    return comments.batch(store, 'share', targets, {'id': viewer or ''})


def current_pin(store, member_id: str, now: float | None = None) -> dict | None:
    """A member's live pin in the legacy Boost shape, or None."""
    at = time.time() if now is None else float(now)
    if not member_id:
        return None
    with store.lock:
        schema(store)
        row = store.conn.execute(
            'SELECT s.track_id, s.ts, s.pinned_until, t.title, t.artist_name'
            ' FROM activity_shares s'
            ' JOIN tracks t ON t.id = s.track_id AND t.deleted = 0'
            ' WHERE s.member_id = ? AND s.pinned_until > ?'
            ' ORDER BY s.id DESC LIMIT 1', (member_id, at)).fetchone()
    if not row:
        return None
    return {'track_id': row['track_id'], 'boosted_at': row['ts'],
            'expires_at': row['pinned_until'],
            'track': {'id': row['track_id'], 'title': row['title'],
                      'artist_name': row['artist_name']}}

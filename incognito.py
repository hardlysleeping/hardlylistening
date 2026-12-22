"""Account-wide incognito listening setting.

One row per member; the server reads it when a play is written, never from the client
payload, and every public read filters `incognito=1` rows to their owner.
"""
import time


def schema(store):
    with store.lock:
        store.conn.executescript('''
        CREATE TABLE IF NOT EXISTS listening_incognito (
          member_id TEXT PRIMARY KEY REFERENCES members(id),
          enabled INTEGER NOT NULL DEFAULT 0,
          updated REAL NOT NULL
        );
        ''')
        store.conn.commit()


def get(store, member_id):
    schema(store)
    try:
        with store.lock:
            row = store.conn.execute(
                'SELECT enabled FROM listening_incognito WHERE member_id=?',
                (member_id,)).fetchone()
    except Exception:
        try:
            store.conn.rollback()
        except Exception:
            pass
        return False
    return bool(row['enabled']) if row else False


def set(store, member_id, enabled):
    value = bool(enabled)
    schema(store)
    with store.lock:
        store.conn.execute(
            'INSERT OR REPLACE INTO listening_incognito (member_id, enabled, updated)'
            ' VALUES (?,?,?)', (member_id, int(value), time.time()))
        store.conn.commit()
    return value

"""Incognito listening: setting storage and write-time visibility flagging."""
import os
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path

import activity
import db
from db import Store
from security import Security


class Incognito(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR"))
        self.store = Store(Path(self.tmp.name) / "i.sqlite")
        Security().schema(self.store)
        with self.store.lock:
            self.store.conn.execute(
                "INSERT INTO members(id,email,role,display_name) VALUES('m-ann','','member','Ann')")
            self.store.conn.commit()

    def tearDown(self):
        self.store.conn.close()
        self.tmp.cleanup()

    def track(self, title):
        with self.store.lock:
            cur = self.store.conn.execute(
                "INSERT INTO tracks(provider,provider_track_id,title,artist_name,size,added)"
                " VALUES('soundcloud',?,?,'Artist',0,0)", (title, title))
            self.store.conn.commit()
            return cur.lastrowid

    def test_columns_exist_and_legacy_rows_migrate_to_public(self):
        columns = {r[1] for r in self.store.conn.execute("PRAGMA table_info(activity)")}
        self.assertIn("incognito", columns)
        columns = {r[1] for r in self.store.conn.execute("PRAGMA table_info(listen_events)")}
        self.assertIn("incognito", columns)
        legacy = sqlite3.connect(Path(self.tmp.name) / "legacy.sqlite")
        legacy.executescript(
            "CREATE TABLE members(id TEXT PRIMARY KEY);"
            "CREATE TABLE tracks(id INTEGER PRIMARY KEY);"
            "CREATE TABLE activity(id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL,"
            " member_id TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL,"
            " track_id INTEGER NOT NULL DEFAULT 0, playlist_id INTEGER NOT NULL DEFAULT 0,"
            " detail TEXT NOT NULL DEFAULT '');"
            "CREATE TABLE listen_events(id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL,"
            " member_id TEXT NOT NULL, track_id INTEGER NOT NULL,"
            " source TEXT NOT NULL DEFAULT 'web');")
        legacy.execute("INSERT INTO activity(ts,member_id,kind) VALUES(1,'m-ann','listen')")
        legacy.execute("INSERT INTO listen_events(ts,member_id,track_id) VALUES(1,'m-ann',1)")
        legacy.commit()
        db.migrate(legacy)
        self.assertEqual(legacy.execute("SELECT incognito FROM activity").fetchone()[0], 0)
        self.assertEqual(legacy.execute("SELECT incognito FROM listen_events").fetchone()[0], 0)
        legacy.close()

    def test_get_and_set_are_the_setting_and_default_off(self):
        import incognito
        self.assertFalse(incognito.get(self.store, "m-ann"))
        self.assertTrue(incognito.set(self.store, "m-ann", True))
        self.assertTrue(incognito.get(self.store, "m-ann"))
        self.assertFalse(incognito.set(self.store, "m-ann", False))
        self.assertFalse(incognito.get(self.store, "m-ann"))
        self.assertFalse(incognito.get(self.store, "missing-member"))

    def test_listen_events_dedupe_separates_visibility(self):
        tid = self.track("one")
        now = 5000.0
        self.assertTrue(activity.log_play(self.store, "m-ann", tid, "web", now=now, incognito=1))
        self.assertTrue(activity.log_play(self.store, "m-ann", tid, "web", now=now + 5, incognito=0))
        self.assertFalse(activity.log_play(self.store, "m-ann", tid, "web", now=now + 10, incognito=0))
        rows = self.store.conn.execute(
            "SELECT incognito FROM listen_events ORDER BY id").fetchall()
        self.assertEqual([r[0] for r in rows], [1, 0])

    def test_activity_listen_dedupe_separates_visibility(self):
        tid = self.track("two")
        activity.record(self.store, activity.KIND_LISTEN, member_id="m-ann",
                        track_id=tid, incognito=1)
        activity.record(self.store, activity.KIND_LISTEN, member_id="m-ann",
                        track_id=tid, incognito=0)
        activity.record(self.store, activity.KIND_LISTEN, member_id="m-ann",
                        track_id=tid, incognito=0)
        rows = self.store.conn.execute(
            "SELECT incognito FROM activity WHERE kind='listen' ORDER BY id").fetchall()
        self.assertEqual([r[0] for r in rows], [1, 0])

    def test_activity_listen_uses_the_member_setting_once(self):
        import incognito
        tid = self.track("three")
        incognito.set(self.store, "m-ann", True)
        activity.listen(self.store, {"id": "m-ann"}, tid)
        self.assertEqual(self.store.conn.execute(
            "SELECT incognito FROM activity WHERE kind='listen'").fetchone()[0], 1)
        self.assertEqual(self.store.conn.execute(
            "SELECT incognito FROM listen_events WHERE track_id=?", (tid,)).fetchone()[0], 1)

    def test_non_listen_events_stay_public(self):
        tid = self.track("four")
        activity.record(self.store, activity.KIND_ADD, member_id="m-ann",
                        track_id=tid, incognito=1)
        self.assertEqual(self.store.conn.execute(
            "SELECT incognito FROM activity WHERE kind='add'").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()

"""Activity shares: lasting posts, 24h pin per member, feed merge and discussion target."""
import importlib
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import activity
import incognito
import social
from db import Store
from security import Denied, Security
from social import activity_shares

_comments_mod = importlib.import_module('social.comments')


class Shares(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=os.environ["TMPDIR"])
        self.store = Store(Path(self.tmp.name) / "s.sqlite")
        Security().schema(self.store)
        social.schema(self.store)
        with self.store.lock:
            for uid, role, name, icon in (
                    ("m-ann", "member", "Ann", "headphones"),
                    ("m-bob", "member", "Bob", "star"),
                    ("m-boss", "admin", "Boss", "sun")):
                self.store.conn.execute(
                    "INSERT INTO members(id,email,role,display_name,profile_icon) VALUES(?,?,?,?,?)",
                    (uid, "", role, name, icon))
            self.store.conn.commit()
        self.ann = {"id": "m-ann", "role": "member"}
        self.bob = {"id": "m-bob", "role": "member"}
        self.boss = {"id": "m-boss", "role": "admin"}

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

    def test_share_creates_a_row_and_validates_input(self):
        tid = self.track("Song")
        result = activity_shares.share(self.store, 'm-ann', tid, now=1000.0)
        self.assertEqual(result, {
            'id': result['id'], 'track_id': tid, 'ts': 1000.0,
            'pinned_until': 1000.0 + activity_shares.TTL,
            'track': {'id': tid, 'title': 'Song', 'artist_name': 'Artist'},
        })
        self.assertIsInstance(result['id'], int)
        with self.store.lock:
            row = self.store.conn.execute(
                "SELECT member_id,track_id,ts,pinned_until FROM activity_shares WHERE id=?",
                (result['id'],)).fetchone()
        self.assertEqual(tuple(row), ('m-ann', tid, 1000.0, 1000.0 + activity_shares.TTL))

        with self.assertRaises(Denied) as error:
            activity_shares.share(self.store, 'm-ann', 9999, now=1)
        self.assertEqual(error.exception.code, 404)
        with self.assertRaises(Denied) as error:
            activity_shares.share(self.store, 'm-ann', True, now=1)
        self.assertEqual(error.exception.code, 400)
        with self.assertRaises(Denied) as error:
            activity_shares.share(self.store, 'm-ann', 0, now=1)
        self.assertEqual(error.exception.code, 400)
        with self.assertRaises(Denied) as error:
            activity_shares.share(self.store, '', tid, now=1)
        self.assertEqual(error.exception.code, 401)

        with self.store.lock:
            self.store.conn.execute("UPDATE tracks SET deleted=1.0 WHERE id=?", (tid,))
            self.store.conn.commit()
        with self.assertRaises(Denied) as error:
            activity_shares.share(self.store, 'm-ann', tid, now=1)
        self.assertEqual(error.exception.code, 404)

    def test_multiple_shares_make_one_pin_and_older_stays_in_feed(self):
        first, second = self.track("One"), self.track("Two")
        s1 = activity_shares.share(self.store, 'm-ann', first, now=1000.0)
        s2 = activity_shares.share(self.store, 'm-ann', second, now=2000.0)
        self.assertNotEqual(s1['id'], s2['id'])
        feed = activity.feed(self.store, now=3000.0, include_shares=True)
        shares = [i for i in feed if i['kind'] == 'share']
        self.assertEqual(shares[0]['id'], s2['id'])
        self.assertTrue(shares[0]['pinned'])
        self.assertEqual(shares[0]['pinned_until'], 2000.0 + activity_shares.TTL)
        self.assertEqual(shares[0]['member_id'], 'm-ann')
        self.assertEqual(shares[0]['member'], 'Ann')
        self.assertEqual(shares[0]['member_icon'], 'headphones')
        self.assertEqual(shares[0]['track'], {'id': second, 'title': 'Two', 'artist_name': 'Artist'})
        self.assertEqual(set(shares[0]['summary']),
                         {'score', 'up', 'down', 'vote', 'comments'})
        self.assertEqual(shares[1]['id'], s1['id'])
        self.assertFalse(shares[1]['pinned'])
        self.assertEqual([i['id'] for i in shares].count(s2['id']), 1,
                         "the pin is not repeated chronologically")

        # A second member's live pin sits alongside the first, newest pin first.
        third = self.track("Three")
        b = activity_shares.share(self.store, 'm-bob', third, now=2500.0)
        feed = activity.feed(self.store, now=3000.0, include_shares=True)
        self.assertEqual([i['id'] for i in feed if i.get('pinned')], [b['id'], s2['id']])
        self.assertEqual([i['id'] for i in activity_shares.pins(self.store, now=3000.0)],
                         [b['id'], s2['id']])

        # Once the pin window ends the same row simply moves into the chronological list,
        # while the newer member's pin is still live.
        expired = activity.feed(self.store, now=s2['pinned_until'], include_shares=True)
        self.assertEqual([i['id'] for i in expired if i.get('pinned')], [b['id']])
        self.assertEqual([i['id'] for i in expired
                          if i['kind'] == 'share' and not i['pinned']],
                         [s2['id'], s1['id']])
        self.assertEqual([i['id'] for i in activity_shares.pins(
            self.store, now=s2['pinned_until'])], [b['id']])

    def test_feed_merges_day_cards_and_unpinned_shares_by_time_and_caps_limit(self):
        first, second = self.track("Earlier"), self.track("Later")
        s1 = activity_shares.share(self.store, 'm-ann', first, now=900.0)
        s2 = activity_shares.share(self.store, 'm-ann', second, now=1600.0)
        activity.record(self.store, activity.KIND_JOIN, member_id='m-boss')
        with self.store.lock:
            self.store.conn.execute("UPDATE activity SET ts=1500.0 WHERE kind='join'")
            self.store.conn.commit()
        # Both pins expired, so the chronological merge decides the order.
        feed = activity.feed(self.store, now=2000.0 + activity_shares.TTL,
                             include_shares=True)
        self.assertEqual([i['kind'] for i in feed], ['share', 'day', 'share'])
        self.assertEqual([i['id'] if i['kind'] == 'share' else i['kind'] for i in feed],
                         [s2['id'], 'day', s1['id']])

        # A live pin is prepended outside the limit, and the chronological list is capped.
        third = self.track("Pin")
        pin = activity_shares.share(self.store, 'm-bob', third, now=3000.0)
        with self.store.lock:
            self.assertEqual(self.store.conn.execute(
                "SELECT COUNT(*) FROM activity_shares WHERE member_id='m-ann'").fetchone()[0], 2)
        capped = activity.feed(self.store, limit=1, now=3100.0, include_shares=True)
        self.assertEqual(len(capped), 2)
        self.assertEqual(capped[0]['id'], pin['id'])
        self.assertTrue(capped[0]['pinned'])
        self.assertFalse(any(i.get('pinned') for i in capped[1:]))

    def test_include_shares_false_keeps_old_boost_and_day_shape(self):
        tid = self.track("Boosted")
        start = 5000.0
        activity.boost(self.store, 'm-ann', tid, now=start)
        activity.record(self.store, activity.KIND_JOIN, member_id='m-bob')
        training = activity_shares.share(self.store, 'm-ann', tid, now=start + 10)
        old = activity.feed(self.store, now=start + 20)
        self.assertEqual([i['kind'] for i in old], ['boost', 'day'])
        self.assertNotIn(training['id'], [i.get('id') for i in old])
        self.assertEqual(old[0]['track'], {'id': tid, 'title': 'Boosted', 'artist_name': 'Artist'})

        new = activity.feed(self.store, now=start + 20, include_shares=True)
        self.assertFalse(any(i['kind'] == 'boost' for i in new),
                         "the new feed ignores legacy song_boosts rows")
        self.assertEqual(new[0]['kind'], 'share')
        self.assertEqual(new[0]['id'], training['id'])
        self.assertEqual(new[1]['kind'], 'day')

    def test_one_batch_call_and_viewer_vote_ignores_incognito(self):
        first, second = self.track("One"), self.track("Two")
        share = activity_shares.share(self.store, 'm-ann', first, now=1000.0)
        target = str(share['id'])
        social.vote(self.store, 'share', target, self.ann, 1)
        incognito.set(self.store, 'm-ann', True)
        s2 = activity_shares.share(self.store, 'm-bob', second, now=1200.0)
        social.vote(self.store, 'share', str(s2['id']), self.bob, -1)

        calls = []
        original = _comments_mod.batch

        def counted(store, kind, targets, member, latest=0):
            calls.append((kind, list(targets), member))
            return original(store, kind, targets, member, latest)

        with patch.object(_comments_mod, 'batch', counted):
            mine = activity.feed(self.store, now=1300.0, viewer='m-ann',
                                 include_shares=True)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], 'share')
        self.assertEqual(set(calls[0][1]), {str(share['id']), str(s2['id'])})
        self.assertEqual(calls[0][2], {'id': 'm-ann'})
        by_id = {i['id']: i for i in mine}
        self.assertEqual(by_id[share['id']]['summary']['vote'], 1,
                         "own vote returned even with incognito on")
        self.assertEqual(by_id[share['id']]['summary']['score'], 1)
        self.assertEqual(by_id[s2['id']]['summary']['vote'], 0)
        self.assertEqual(by_id[s2['id']]['summary']['score'], -1)

        anonymous = activity.feed(self.store, now=1300.0, include_shares=True)
        by_id = {i['id']: i for i in anonymous}
        self.assertEqual(by_id[share['id']]['summary']['vote'], 0)
        self.assertEqual(by_id[share['id']]['summary']['score'], 1)

    def test_share_discussion_comments_votes_likes_and_deleted_track(self):
        tid = self.track("Talk")
        share = activity_shares.share(self.store, 'm-ann', tid, now=1000.0)
        target = str(share['id'])
        self.assertEqual(social.comments(self.store, 'share', target, self.ann)['items'], [])

        # votes: set, switch, clear, invalid
        summary = social.vote(self.store, 'share', target, self.ann, 1)
        self.assertEqual(summary['score'], 1)
        self.assertEqual(summary['vote'], 1)
        summary = social.vote(self.store, 'share', target, self.bob, -1)
        self.assertEqual((summary['score'], summary['up'], summary['down']), (0, 1, 1))
        summary = social.vote(self.store, 'share', target, self.ann, -1)
        self.assertEqual((summary['score'], summary['vote']), (-2, -1))
        summary = social.vote(self.store, 'share', target, self.ann, 0)
        self.assertEqual((summary['score'], summary['vote']), (-1, 0))
        with self.assertRaises(Denied) as error:
            social.vote(self.store, 'share', target, self.ann, 2)
        self.assertEqual(error.exception.code, 400)
        with self.assertRaises(Denied) as error:
            social.vote(self.store, 'share', 'abc', self.ann, 1)
        self.assertEqual(error.exception.code, 400)
        with self.assertRaises(Denied) as error:
            social.vote(self.store, 'share', '9999', self.ann, 1)
        self.assertEqual(error.exception.code, 404)

        # comments: add, edit, ownership, admin delete, like toggle
        summary = social.comment(self.store, 'share', target, self.ann, body="hello")
        self.assertEqual(summary['comments'], 1)
        page = social.comments(self.store, 'share', target, self.ann)
        cid = page['items'][0]['id']
        self.assertEqual(page['items'][0]['body'], "hello")
        with self.assertRaises(Denied) as error:
            social.comment(self.store, 'share', target, self.bob, comment_id=cid, delete=True)
        self.assertEqual(error.exception.code, 403)
        social.comment(self.store, 'share', target, self.ann, body="edited", comment_id=cid)
        self.assertEqual(social.comments(self.store, 'share', target, self.ann)['items'][0]['body'],
                         "edited")
        liked = social.like(self.store, 'share', target, self.bob, cid)
        self.assertEqual(liked['comments'], 1)
        page = social.comments(self.store, 'share', target, self.bob)
        self.assertEqual((page['items'][0]['likes'], page['items'][0]['liked']), (1, True))
        social.like(self.store, 'share', target, self.bob, cid)
        page = social.comments(self.store, 'share', target, self.bob)
        self.assertEqual((page['items'][0]['likes'], page['items'][0]['liked']), (0, False))

        # soft-deleting the track hides the share and refuses new discussion
        with self.store.lock:
            self.store.conn.execute("UPDATE tracks SET deleted=2.0 WHERE id=?", (tid,))
            self.store.conn.commit()
        self.assertEqual([i for i in activity.feed(self.store, now=1100.0, include_shares=True)
                          if i['kind'] == 'share'], [])
        self.assertIsNone(activity_shares.current_pin(self.store, 'm-ann', now=1100.0))
        for call in (
                lambda: social.comments(self.store, 'share', target, self.ann),
                lambda: social.vote(self.store, 'share', target, self.ann, 1),
                lambda: social.comment(self.store, 'share', target, self.ann, body="x"),
                lambda: social.like(self.store, 'share', target, self.ann, cid)):
            with self.assertRaises(Denied) as error:
                call()
            self.assertEqual(error.exception.code, 404)

        # restoring brings the row and its existing discussion back unchanged
        with self.store.lock:
            self.store.conn.execute("UPDATE tracks SET deleted=0 WHERE id=?", (tid,))
            self.store.conn.commit()
        restored = activity.feed(self.store, now=1100.0, include_shares=True)
        self.assertEqual(restored[0]['id'], share['id'])
        self.assertEqual(restored[0]['summary']['comments'], 1)
        self.assertEqual(social.comments(self.store, 'share', target, self.ann)['items'][0]['body'],
                         "edited")
        social.comment(self.store, 'share', target, self.boss, comment_id=cid, delete=True)
        self.assertEqual(social.comments(self.store, 'share', target, self.ann)['comments'], 0)

    def test_current_pin_legacy_shape_and_expiry(self):
        tid = self.track("Pin")
        share = activity_shares.share(self.store, 'm-ann', tid, now=1000.0)
        pin = activity_shares.current_pin(self.store, 'm-ann', now=1500.0)
        self.assertEqual(pin, {
            'track_id': tid, 'boosted_at': 1000.0,
            'expires_at': share['pinned_until'],
            'track': {'id': tid, 'title': 'Pin', 'artist_name': 'Artist'},
        })
        self.assertIsNone(activity_shares.current_pin(self.store, 'm-ann',
                                                      now=share['pinned_until']))
        self.assertIsNone(activity_shares.current_pin(self.store, 'm-bob', now=1500.0))


class Wiring(unittest.TestCase):
    def test_service_delegates_shares_feed_opt_in_and_pin(self):
        from social import service
        store = object()
        with patch.object(service._activity_shares, 'share', return_value={}) as share:
            service.share(store, 'u1', 7, 5.0)
            share.assert_called_once_with(store, 'u1', 7, 5.0)
        with patch.object(service._activity_shares, 'pins', return_value=[]) as pins:
            service.pins(store, 10, 2.0)
            pins.assert_called_once_with(store, 10, 2.0)
        with patch.object(service._activity_shares, 'share_summaries', return_value={}) as sums:
            service.share_summaries(store, ['1'], 'u1')
            sums.assert_called_once_with(store, ['1'], 'u1')
        with patch.object(service._activity_shares, 'current_pin', return_value=None) as current:
            service.current_pin(store, 'u1', 5.0)
            current.assert_called_once_with(store, 'u1', 5.0)
        with patch.object(service._activity, 'feed', return_value=[]) as feed:
            service.feed(store, 40, 100.0, 'u1', True)
            feed.assert_called_once_with(store, 40, 100.0, 'u1', include_shares=True)


if __name__ == "__main__":
    unittest.main()

"""Share HTTP routes, Boost compatibility alias, opt-in feeds and capabilities."""
import json
import os
import unittest
from pathlib import Path

import test_security as security_tests


class ShareHTTP(unittest.TestCase):
    tearDown = security_tests.SecurityHTTP.tearDown
    request = security_tests.SecurityHTTP.request
    token = security_tests.SecurityHTTP.token
    user = security_tests.SecurityHTTP.user

    def setUp(self):
        security_tests.SecurityHTTP.setUp(self)
        self.store.set_settings({'root': str(Path(self.tmp.name) / 'media')})
        with self.store.lock:
            self.track_id = self.store.track('local', 'share-fixture', 'Shared song',
                                             artist_name='Artist', album='Album')
        self.headers = {'Authorization': 'Bearer fixture', 'Origin': 'https://music.example'}
        self.identity = self.user()

    def as_member(self, member='u1', role='member'):
        self.identity = {'id': member, 'email': member + '@example.com',
                         'email_confirmed_at': 'yes'}
        with self.store.lock:
            self.store.conn.execute(
                'INSERT OR REPLACE INTO members(id,email,role,display_name) VALUES(?,?,?,?)',
                (member, self.identity['email'], role, member))
            self.store.conn.commit()

    def post(self, path, payload=None, headers=None, method='POST'):
        h = dict(self.headers if headers is None else headers)
        body = None if payload is None else json.dumps(payload)
        status, extra, raw = self.request(path, method, h, body)
        return status, json.loads(raw) if raw else {}

    def test_share_route_member_auth_csrf_validation_and_method(self):
        # No session at all.
        status, _, _ = self.request('/api/share', 'POST',
                                    {'Origin': 'https://music.example'},
                                    json.dumps({'track_id': self.track_id}))
        self.assertEqual(status, 401)

        # Pending members are refused by the established member rule.
        self.as_member('pending', 'pending')
        self.assertEqual(self.post('/api/share', {'track_id': self.track_id})[0], 403)
        self.as_member('u1', 'member')

        # CSRF: an Origin that is not the public one is refused.
        evil = dict(self.headers, Origin='https://evil.example')
        self.assertEqual(self.post('/api/share', {'track_id': self.track_id},
                                   headers=evil)[0], 403)
        # Validation of the track id: missing/bad -> 400, unknown -> 404.
        for bad in ({}, {'track_id': None}, {'track_id': True},
                    {'track_id': '1'}, {'track_id': 0}):
            self.assertEqual(self.post('/api/share', bad)[0], 400, bad)
        self.assertEqual(self.post('/api/share', {'track_id': 99999})[0], 404)
        # Non-object payload is refused.
        status, _, raw = self.request('/api/share', 'POST', self.headers, '[]')
        self.assertEqual(status, 400)

        # Success answers {ok, share} and creates the row.
        status, body = self.post('/api/share', {'track_id': self.track_id})
        self.assertEqual(status, 200)
        self.assertIs(body['ok'], True)
        share = body['share']
        self.assertEqual(share['track_id'], self.track_id)
        self.assertEqual(share['track'], {'id': self.track_id, 'title': 'Shared song',
                                          'artist_name': 'Artist'})
        self.assertIsInstance(share['id'], int)
        self.assertGreater(share['pinned_until'], share['ts'])
        with self.store.lock:
            count = self.store.conn.execute(
                'SELECT COUNT(*) FROM activity_shares WHERE member_id=?',
                ('u1',)).fetchone()[0]
        self.assertEqual(count, 1)

        # GET is not a share read (the feed is /api/activity).
        self.assertEqual(self.post('/api/share', None, method='GET')[0], 405)

    def test_share_route_has_its_own_thirty_a_minute_bucket(self):
        self.sec.rates.clear()
        for _ in range(30):
            self.assertEqual(self.post('/api/share', {'track_id': self.track_id})[0], 200)
        status, body = self.post('/api/share', {'track_id': self.track_id})
        self.assertEqual(status, 429)
        self.assertIn('error', body)
        with self.store.lock:
            count = self.store.conn.execute(
                'SELECT COUNT(*) FROM activity_shares WHERE member_id=?', ('u1',)).fetchone()[0]
        self.assertEqual(count, 30)

    def test_boost_is_a_thin_delegate_to_the_share_write_and_live_pin_read(self):
        status, body = self.post('/api/boost', {'track_id': self.track_id})
        self.assertEqual(status, 200)
        self.assertIs(body['ok'], True)
        share = body['share']
        self.assertEqual(share['track_id'], self.track_id)
        self.assertEqual(body['boost'], {
            'track_id': self.track_id, 'boosted_at': share['ts'],
            'expires_at': share['pinned_until'], 'swapped': False,
            'already_active': False,
        })
        with self.store.lock:
            self.assertEqual(self.store.conn.execute(
                'SELECT COUNT(*) FROM activity_shares WHERE member_id=?',
                ('u1',)).fetchone()[0], 1)
            self.assertEqual(self.store.conn.execute(
                'SELECT COUNT(*) FROM song_boosts').fetchone()[0], 0,
                "the compatibility alias creates a real share, not a legacy boost row")

        status, body = self.post('/api/boost', None, method='GET')
        self.assertEqual(status, 200)
        self.assertEqual(body['boost'], {
            'track_id': self.track_id, 'boosted_at': share['ts'],
            'expires_at': share['pinned_until'],
            'track': {'id': self.track_id, 'title': 'Shared song', 'artist_name': 'Artist'},
        })
        # Another member sees no live pin.
        self.as_member('u2', 'member')
        self.assertIsNone(self.post('/api/boost', None, method='GET')[1]['boost'])
        self.as_member('u1', 'member')

        # Once the 24h window ends the legacy read is null.
        with self.store.lock:
            self.store.conn.execute(
                'UPDATE activity_shares SET pinned_until=0 WHERE member_id=?', ('u1',))
            self.store.conn.commit()
        self.assertIsNone(self.post('/api/boost', None, method='GET')[1]['boost'])

        evil = dict(self.headers, Origin='https://evil.example')
        self.assertEqual(self.post('/api/boost', {'track_id': self.track_id},
                                   headers=evil)[0], 403)

    def test_both_activity_routes_opt_in_to_shares_and_ignore_legacy_boosts(self):
        status, created = self.post('/api/share', {'track_id': self.track_id})
        self.assertEqual(status, 200)
        share_id = created['share']['id']
        with self.store.lock:
            self.store.conn.execute(
                'INSERT OR REPLACE INTO song_boosts(member_id,track_id,boosted_at,expires_at)'
                ' VALUES(?,?,?,?)', ('u1', self.track_id, 1.0, 4102444800.0))
            self.store.conn.commit()

        # Unversioned website read: old shape without shares=1.
        status, body = self.post('/api/activity?limit=80', None, method='GET')
        self.assertEqual(status, 200)
        self.assertEqual([item['kind'] for item in body['items']], ['boost'])

        # New shape with shares=1: live share pin and no legacy boost.
        status, body = self.post('/api/activity?limit=80&shares=1', None, method='GET')
        self.assertEqual(status, 200)
        self.assertEqual([item['kind'] for item in body['items']], ['share'])
        card = body['items'][0]
        self.assertEqual(card['id'], share_id)
        self.assertTrue(card['pinned'])
        self.assertEqual((card['member_id'], card['member']), ('u1', 'Friend'))
        self.assertEqual(card['track']['title'], 'Shared song')
        self.assertEqual(card['summary'], {'score': 0, 'up': 0, 'down': 0,
                                           'vote': 0, 'comments': 0})

        # Vote through the shared discussion route so viewer vote is observable.
        status, summary = self.post(f'/api/social/share/{share_id}/vote', {'value': 1})
        self.assertEqual(status, 200)
        self.assertEqual((summary['score'], summary['vote']), (1, 1))

        # Versioned read: opt-in with shares=1 only.
        status, old = self.post('/api/v1/social/activity?limit=5', None, method='GET')
        self.assertEqual(status, 200)
        self.assertEqual(old['api'], 'v1')
        self.assertEqual(old['resource'], 'social.activity')
        self.assertEqual([item['kind'] for item in old['data']], ['boost'])
        status, new = self.post('/api/v1/social/activity?limit=5&shares=1', None,
                                method='GET')
        self.assertEqual(status, 200)
        self.assertEqual(new['count'], 1)
        self.assertEqual(new['data'][0]['id'], share_id)
        self.assertEqual(new['data'][0]['summary']['vote'], 1)

    def test_social_routes_accept_share_as_a_discussion_target(self):
        status, created = self.post('/api/share', {'track_id': self.track_id})
        share_id = created['share']['id']

        status, page = self.post(f'/api/social/share/{share_id}', None, method='GET')
        self.assertEqual(status, 200)
        self.assertEqual(page['items'], [])
        self.assertEqual(page['comments'], 0)

        status, summary = self.post(f'/api/social/share/{share_id}/comments',
                                    {'body': 'hello'})
        self.assertEqual(status, 200)
        self.assertEqual(summary['comments'], 1)

        status, page = self.post(f'/api/social/share/{share_id}', None, method='GET')
        self.assertEqual(status, 200)
        self.assertEqual([item['body'] for item in page['items']], ['hello'])
        comment_id = page['items'][0]['id']
        self.assertTrue(page['items'][0]['can_edit'])

        status, summary = self.post(f'/api/social/share/{share_id}/vote', {'value': -1})
        self.assertEqual(status, 200)
        self.assertEqual((summary['score'], summary['down'], summary['vote']), (-1, 1, -1))
        status, summary = self.post(f'/api/social/share/{share_id}/vote', {'value': 0})
        self.assertEqual(status, 200)
        self.assertEqual((summary['score'], summary['vote']), (0, 0))

        status, summary = self.post(f'/api/social/share/{share_id}/like/{comment_id}', {})
        self.assertEqual(status, 200)
        self.assertEqual(summary['comments'], 1)
        status, page = self.post(f'/api/social/share/{share_id}', None, method='GET')
        self.assertEqual((page['items'][0]['likes'], page['items'][0]['liked']), (1, True))

        self.assertEqual(self.post('/api/social/share/999999', None, method='GET')[0], 404)
        self.assertEqual(self.post('/api/social/share/abc/comments',
                                   {'body': 'x'})[0], 400)

    def test_capabilities_advertise_shares_and_hardlyshare_extension(self):
        status, body = self.post('/api/v1/capabilities', None, method='GET',
                                 headers={})
        self.assertEqual(status, 200)
        self.assertIs(body['features']['social']['shares'], True)
        self.assertIs(body['features']['social']['comments'], True)
        self.assertIs(body['features']['social']['activity'], True)
        self.assertIn({'name': 'hardlyShare', 'versions': [1]},
                      body['subsonic']['extensions'])


if __name__ == '__main__':
    unittest.main()

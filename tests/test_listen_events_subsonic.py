"""Subsonic scrobbles in the dated history, over the same HTTP fixture as the rest.

Kept apart from `test_subsonic_extra.py` only because that suite is the general endpoint
contract; this is the stats' write path.
"""
import json
import math
import time
import unittest
import xml.etree.ElementTree as ET
from urllib.parse import urlencode

from test_listening import ListeningHTTP


class SubsonicDatedPlays(unittest.TestCase):
    setUp = ListeningHTTP.setUp
    tearDown = ListeningHTTP.tearDown
    request = ListeningHTTP.request
    rest = ListeningHTTP.rest
    response = ListeningHTTP.response
    save = ListeningHTTP.save
    user = ListeningHTTP.user
    api = ListeningHTTP.api
    token = ListeningHTTP.token

    def setUp(self):
        ListeningHTTP.setUp(self)
        for track_id in self.ids:
            self.save('track', track_id)

    def dated(self):
        with self.store.lock:
            return [dict(r) for r in self.store.conn.execute(
                'SELECT member_id,track_id,source FROM listen_events ORDER BY id')]

    def test_a_finished_play_is_dated(self):
        self.assertEqual(self.response('scrobble', id=self.ids[0])['status'], 'ok')
        rows = self.dated()
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]['track_id'], rows[0]['source']), (self.ids[0], 'subsonic'))

    def test_a_now_playing_note_is_not_a_play(self):
        # submission=false is the client saying "this started", not "this played"; it still
        # counts in the lifetime totals, but it must not fill the history with half-plays.
        self.response('scrobble', id=self.ids[0], submission='false')
        self.assertEqual(self.dated(), [])
        self.response('scrobble', id=self.ids[1])
        self.assertEqual([r['track_id'] for r in self.dated()], [self.ids[1]])

    def test_a_double_report_from_one_client_is_one_play(self):
        self.response('scrobble', id=self.ids[0])
        self.response('scrobble', id=self.ids[0])
        self.assertEqual(len(self.dated()), 1)

    def test_history_returns_newest_play_per_own_track(self):
        self.response('scrobble', id=self.ids[0])
        self.response('scrobble', id=self.ids[1])
        with self.store.lock:
            conn = self.store.conn
            conn.execute('UPDATE listen_events SET ts=? WHERE member_id=? AND track_id=?',
                         (1000.0, 'u1', self.ids[0]))
            conn.execute('UPDATE listen_events SET ts=? WHERE member_id=? AND track_id=?',
                         (2000.0, 'u1', self.ids[1]))
            conn.execute('INSERT INTO listen_events(ts, member_id, track_id, source) VALUES(?,?,?,?)',
                         (1500.0, 'u1', self.ids[0], 'web'))
            conn.execute("INSERT INTO members(id,email,role,display_name) VALUES('u2','other@example.com','member','Other')")
            conn.execute('INSERT INTO listen_events(ts, member_id, track_id, source) VALUES(?,?,?,?)',
                         (3000.0, 'u2', self.ids[2], 'subsonic'))
            conn.commit()
        hist = self.response('getHardlyHistory')['hardlyHistory']
        self.assertEqual(hist['entry'], [
            {'id': str(self.ids[1]), 'lastPlayed': 2000.0},
            {'id': str(self.ids[0]), 'lastPlayed': 1500.0},
        ])
        self.assertLess(abs(hist['asOf'] - time.time()), 5)

    def test_history_is_empty_for_a_member_with_no_plays(self):
        hist = self.response('getHardlyHistory')['hardlyHistory']
        self.assertEqual(hist['entry'], [])
        self.assertIsInstance(hist['asOf'], float)
        self.assertTrue(math.isfinite(hist['asOf']))

    def test_history_requires_device_credentials_and_keeps_xml_valid(self):
        _, _, raw = self.request('/rest/getHardlyHistory.view?f=json')
        self.assertEqual(json.loads(raw)['subsonic-response']['error']['code'], 40)
        self.response('scrobble', id=self.ids[0])
        query = urlencode({'u': self.device['username'], 'p': self.device['password'],
                           'f': 'xml', 'v': '1.16.1', 'c': 'fixture'})
        _, _, raw = self.request('/rest/getHardlyHistory.view?' + query)
        root = ET.fromstring(raw)
        self.assertEqual(root.attrib['status'], 'ok')
        ns = '{http://subsonic.org/restapi}'
        history = root.find(ns + 'hardlyHistory')
        self.assertIsNotNone(history)
        self.assertTrue(float(history.attrib['asOf']) > 0)
        entries = history.findall(ns + 'entry')
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0].attrib['id'], str(self.ids[0]))
        self.assertIn('lastPlayed', entries[0].attrib)
        self.api('devices/revoke', {'id': self.device['username']})
        _, _, raw = self.request('/rest/getHardlyHistory.view?' + query)
        denied = ET.fromstring(raw)
        self.assertEqual(denied.attrib['status'], 'failed')
        self.assertEqual(denied.find(ns + 'error').attrib['code'], '40')

    def test_activity_matches_member_feed_and_requires_a_valid_device(self):
        from social import service
        self.response('scrobble', id=self.ids[0])
        # A second member's play belongs in the shared activity feed.
        self.store.conn.execute("INSERT INTO members(id,email,role,display_name) VALUES('u2','other@example.com','member','Other')")
        self.store.conn.commit()
        service.listen(self.store, {'id': 'u2'}, self.ids[1])
        actual = self.response('getHardlyActivity', limit=80)
        self.assertEqual(actual['status'], 'ok')
        self.assertEqual(actual['hardlyActivity']['entry'], service.feed(self.store, 80))
        self.assertTrue({'u1', 'u2'}.issubset({row['member_id'] for row in actual['hardlyActivity']['entry']}))
        self.assertEqual(self.response('getHardlyActivity', limit=201)['status'], 'failed')
        _, _, raw = self.request('/rest/getHardlyActivity.view?f=json')
        self.assertEqual(json.loads(raw)['subsonic-response']['error']['code'], 40)

    def test_member_profile_is_authenticated_and_uses_the_website_profile(self):
        self.response('scrobble', id=self.ids[0])
        expected = json.loads(self.request('/api/member/u1', headers=self.headers)[2])
        actual = self.response('getHardlyMemberProfile', id='u1')['hardlyMemberProfile']
        self.assertEqual(actual['member'], expected['member'])
        self.assertEqual(actual['counts'], expected['counts'])
        self.assertEqual(actual['listens'], expected['listens'])
        self.assertEqual(actual['stats']['top_tracks'], expected['stats']['top_tracks'])
        self.assertEqual(actual['stats']['period'], 'week')
        monthly = self.response('getHardlyMemberProfile', id='u1', period='month')['hardlyMemberProfile']
        self.assertEqual(monthly['stats']['period'], 'month')
        self.assertNotIn('email', actual['member'])
        self.assertEqual(self.response('getHardlyMemberProfile', id='unknown')['error']['code'], 70)
        self.assertEqual(self.response('getHardlyMemberProfile', id='u1', period='invalid')['status'], 'failed')
        _, _, raw = self.request('/rest/getHardlyMemberProfile.view?id=u1&f=json')
        self.assertEqual(json.loads(raw)['subsonic-response']['error']['code'], 40)
        query = urlencode({'u': self.device['username'], 'p': self.device['password'], 'id': 'u1',
                           'f': 'xml', 'v': '1.16.1', 'c': 'fixture'})
        _, _, raw = self.request('/rest/getHardlyMemberProfile.view?' + query)
        root = ET.fromstring(raw)
        self.assertEqual(root.attrib['status'], 'ok')
        self.assertEqual(root.find('{http://subsonic.org/restapi}hardlyMemberProfile').find(
            '{http://subsonic.org/restapi}member').attrib['id'], 'u1')

"""Subsonic scrobbles in the dated history, over the same HTTP fixture as the rest.

Kept apart from `test_subsonic_extra.py` only because that suite is the general endpoint
contract; this is the stats' write path.
"""
import json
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

"""Incognito over the Subsonic device boundary and viewer-aware HTTP reads.

The toggle is one server-side setting per member. A device can read and write it through
`getHardlyIncognito`/`setHardlyIncognito` and the browser endpoint shares the same value;
every community read takes the viewer from the authenticated device or browser session so
incognito plays stay private to their owner and are marked only for that owner.
"""
import json
import unittest
from urllib.parse import urlencode
import xml.etree.ElementTree as ET

from test_listening import ListeningHTTP

NS = '{http://subsonic.org/restapi}'


class IncognitoSubsonic(unittest.TestCase):
    setUp = ListeningHTTP.setUp
    tearDown = ListeningHTTP.tearDown
    request = ListeningHTTP.request
    token = ListeningHTTP.token
    user = ListeningHTTP.user
    api = ListeningHTTP.api
    rest = ListeningHTTP.rest
    response = ListeningHTTP.response
    save = ListeningHTTP.save

    def second_member(self):
        with self.store.lock:
            self.store.conn.execute(
                "INSERT OR REPLACE INTO members(id,email,role,display_name)"
                " VALUES('u2','two@example.com','member','Two')")
            self.store.conn.commit()
        headers = {'Cookie': self.token('u2'), 'Origin': 'https://music.example'}
        device = self.api('devices', {'label': 'Second phone'}, headers)[1]
        for track_id in self.ids:
            self.assertEqual(self.api('saves', {'kind': 'track', 'id': track_id,
                                                 'saved': True}, headers)[0], 200)
        return headers, device

    def test_subsonic_toggle_persists_and_shares_the_browser_setting(self):
        self.assertEqual(self.response('getHardlyIncognito')['hardlyIncognito'],
                         {'incognito': False})
        self.assertEqual(self.response('setHardlyIncognito', incognito='true')
                         ['hardlyIncognito'], {'incognito': True})
        self.assertEqual(self.api('incognito'), (200, {'incognito': True}))
        self.assertEqual(self.response('getHardlyIncognito')['hardlyIncognito'],
                         {'incognito': True})
        self.assertEqual(self.response('setHardlyIncognito', incognito='0')
                         ['hardlyIncognito'], {'incognito': False})
        self.assertEqual(self.api('incognito', {'incognito': True}),
                         (200, {'incognito': True}))
        self.assertEqual(self.response('getHardlyIncognito')['hardlyIncognito'],
                         {'incognito': True})

    def test_subsonic_toggle_auth_xml_and_bad_values(self):
        for endpoint in ('getHardlyIncognito', 'setHardlyIncognito'):
            query = '?f=json' + ('&incognito=true' if endpoint == 'setHardlyIncognito' else '')
            _, _, raw = self.request('/rest/' + endpoint + '.view' + query)
            self.assertEqual(json.loads(raw)['subsonic-response']['error']['code'], 40)
        bad = self.response('setHardlyIncognito', incognito='maybe')
        self.assertEqual(bad['status'], 'failed')
        self.assertEqual(bad['error']['code'], 10)
        self.assertFalse(self.response('getHardlyIncognito')['hardlyIncognito']['incognito'])

        query = urlencode({'u': self.device['username'], 'p': self.device['password'],
                           'f': 'xml', 'v': '1.16.1', 'c': 'fixture'})
        _, _, raw = self.request('/rest/setHardlyIncognito.view?' + query + '&incognito=true')
        root = ET.fromstring(raw)
        self.assertEqual(root.attrib['status'], 'ok')
        node = root.find(NS + 'hardlyIncognito')
        self.assertIsNotNone(node)
        self.assertEqual(node.attrib['incognito'], 'true')
        _, _, raw = self.request('/rest/getHardlyIncognito.view?' + query)
        root = ET.fromstring(raw)
        self.assertEqual(root.attrib['status'], 'ok')
        self.assertEqual(root.find(NS + 'hardlyIncognito').attrib['incognito'], 'true')

    def test_device_reads_hide_another_members_incognito_and_show_own(self):
        other_headers, u2_device = self.second_member()
        for track_id in self.ids:
            self.save('track', track_id)
        # u1: one incognito play (track 0), then one public play (track 1).
        self.response('setHardlyIncognito', incognito='true')
        self.response('scrobble', id=self.ids[0])
        self.response('setHardlyIncognito', incognito='false')
        self.response('scrobble', id=self.ids[1])
        # u2: one incognito play (track 2), then one public play (track 1).
        self.response('setHardlyIncognito', device=u2_device, incognito='true')
        self.response('scrobble', device=u2_device, id=self.ids[2])
        self.response('setHardlyIncognito', device=u2_device, incognito='false')
        self.response('scrobble', device=u2_device, id=self.ids[1])

        def cards(body):
            return {card['member_id']: card for card in body['hardlyActivity']['entry']
                    if card.get('kind') == 'day'}

        u1_view = cards(self.response('getHardlyActivity', limit=80))
        self.assertEqual(u1_view['u1']['counts']['listen'], 2)
        self.assertEqual(
            {e['id']: e.get('incognito', False) for e in u1_view['u1']['groups']['listen']},
            {self.ids[0]: True, self.ids[1]: False})
        # u1 cannot see u2's incognito play, only the public one.
        self.assertEqual(u1_view['u2']['counts']['listen'], 1)
        self.assertEqual([e['id'] for e in u1_view['u2']['groups']['listen']],
                         [self.ids[1]])

        u2_view = cards(self.response('getHardlyActivity', device=u2_device, limit=80))
        self.assertEqual(u2_view['u2']['counts']['listen'], 2)
        self.assertEqual(
            {e['id']: e.get('incognito', False) for e in u2_view['u2']['groups']['listen']},
            {self.ids[2]: True, self.ids[1]: False})
        self.assertEqual(u2_view['u1']['counts']['listen'], 1)
        self.assertEqual([e['id'] for e in u2_view['u1']['groups']['listen']],
                         [self.ids[1]])

        # Member profile: own history includes the incognito play and marks it; others do not.
        own = self.response('getHardlyMemberProfile', id='u1', period='month')['hardlyMemberProfile']
        self.assertEqual(own['counts']['listens'], 2)
        own_listens = {row['id']: row for row in own['listens']}
        self.assertEqual(own_listens[self.ids[0]]['incognito_plays'], 1)
        self.assertEqual(own_listens[self.ids[1]]['incognito_plays'], 0)
        own_tracks = {row['id']: row for row in own['stats']['top_tracks']}
        self.assertEqual(own_tracks[self.ids[0]].get('incognito_plays'), 1)
        self.assertNotIn('incognito_plays', own_tracks[self.ids[1]])

        other = self.response('getHardlyMemberProfile', device=u2_device, id='u1',
                              period='month')['hardlyMemberProfile']
        self.assertEqual(other['counts']['listens'], 1)
        other_listens = {row['id']: row for row in other['listens']}
        self.assertEqual(set(other_listens), {self.ids[1]})
        self.assertNotIn('incognito_plays', other_listens[self.ids[1]])
        other_tracks = {row['id']: row for row in other['stats']['top_tracks']}
        self.assertEqual(set(other_tracks), {self.ids[1]})
        self.assertFalse(any('incognito_plays' in row for row in other_tracks.values()))

        # Own history is still own-only and includes own incognito plays.
        self.assertEqual({e['id'] for e in self.response('getHardlyHistory')['hardlyHistory']['entry']},
                         {str(self.ids[0]), str(self.ids[1])})
        self.assertEqual({e['id'] for e in self.response('getHardlyHistory', device=u2_device)
                          ['hardlyHistory']['entry']},
                         {str(self.ids[1]), str(self.ids[2])})

    def test_browser_reads_pass_the_signed_in_viewer(self):
        other_headers, _ = self.second_member()
        for track_id in self.ids:
            self.save('track', track_id)
        self.response('setHardlyIncognito', incognito='true')
        self.response('scrobble', id=self.ids[0])
        self.response('setHardlyIncognito', incognito='false')
        self.response('scrobble', id=self.ids[1])
        # u2's incognito play with u2's own device; the browser session below is u2.
        u2_device = self.api('devices', {'label': 'Second phone'}, other_headers)[1]
        self.response('setHardlyIncognito', device=u2_device, incognito='true')
        self.response('scrobble', device=u2_device, id=self.ids[2])
        self.response('setHardlyIncognito', device=u2_device, incognito='false')
        self.response('scrobble', device=u2_device, id=self.ids[1])

        def get(path, headers=None):
            code, _, raw = self.request(path, headers=headers or self.headers)
            self.assertEqual(code, 200, raw)
            return json.loads(raw)

        # /api/activity
        u1_feed = {c['member_id']: c for c in get('/api/activity')['items']
                   if c.get('kind') == 'day'}
        self.assertEqual(u1_feed['u1']['counts']['listen'], 2)
        self.assertEqual(u1_feed['u2']['counts']['listen'], 1)
        self.assertEqual([e['id'] for e in u1_feed['u2']['groups']['listen']], [self.ids[1]])
        u2_feed = {c['member_id']: c for c in get('/api/activity', other_headers)['items']
                   if c.get('kind') == 'day'}
        self.assertEqual(u2_feed['u2']['counts']['listen'], 2)
        self.assertTrue(next(e for e in u2_feed['u2']['groups']['listen']
                             if e['id'] == self.ids[2]).get('incognito'))

        # /api/member/<id>: owner sees incognito_plays; another viewer sees only public rows.
        own_profile = get('/api/member/u1')
        self.assertEqual(own_profile['counts']['listens'], 2)
        own_rows = {r['id']: r for r in own_profile['listens']}
        self.assertEqual(own_rows[self.ids[0]]['incognito_plays'], 1)
        other_profile = get('/api/member/u1', other_headers)
        self.assertEqual(other_profile['counts']['listens'], 1)
        self.assertEqual([r['id'] for r in other_profile['listens']], [self.ids[1]])
        self.assertNotIn('incognito_plays', other_profile['listens'][0])

        # /api/popular: public plus the viewer's own incognito only.
        u1_popular = {r['title']: r for r in get('/api/popular?period=day')['items']}
        self.assertIn('Song 0', u1_popular)
        self.assertNotIn('Song 2', u1_popular)
        self.assertEqual(u1_popular['Song 0']['incognito_plays'], 1)
        self.assertEqual(u1_popular['Song 1']['plays'], 2)
        self.assertNotIn('incognito_plays', u1_popular['Song 1'])
        u2_popular = {r['title']: r
                      for r in get('/api/popular?period=day', other_headers)['items']}
        self.assertIn('Song 2', u2_popular)
        self.assertNotIn('Song 0', u2_popular)
        self.assertEqual(u2_popular['Song 2']['incognito_plays'], 1)

        # /api/stats/<member>: same viewer rule, own plays included and marked.
        own_stats = get('/api/stats/u1?period=week')
        self.assertEqual(own_stats['totals']['plays'], 2)
        own_top = {r['title']: r for r in own_stats['top_tracks']}
        self.assertEqual(own_top['Song 0'].get('incognito_plays'), 1)
        self.assertNotIn('incognito_plays', own_top['Song 1'])
        other_stats = get('/api/stats/u1?period=week', other_headers)
        self.assertEqual(other_stats['totals']['plays'], 1)
        self.assertEqual([r['title'] for r in other_stats['top_tracks']], ['Song 1'])
        self.assertNotIn('incognito_plays', other_stats['top_tracks'][0])


if __name__ == '__main__':
    unittest.main()

"""Device boundary for Activity shares: version=2 feed, share writes, threads, 32 KB path cap."""
import json
import unittest
from urllib.parse import urlencode

import test_listening as listening_tests


class DeviceShares(unittest.TestCase):
    setUp = listening_tests.ListeningHTTP.setUp
    tearDown = listening_tests.ListeningHTTP.tearDown
    request = listening_tests.ListeningHTTP.request
    token = listening_tests.ListeningHTTP.token
    user = listening_tests.ListeningHTTP.user
    api = listening_tests.ListeningHTTP.api
    rest = listening_tests.ListeningHTTP.rest
    response = listening_tests.ListeningHTTP.response
    save = listening_tests.ListeningHTTP.save

    def share(self, track_id=None, device=None):
        body = self.response('createHardlyShare', id=self.ids[0] if track_id is None else track_id,
                             **({'device': device} if device is not None else {}))
        self.assertEqual(body['status'], 'ok', body)
        return body['hardlyShare']

    def second_device(self):
        with self.store.lock:
            self.store.conn.execute(
                "INSERT OR REPLACE INTO members(id,email,role,display_name)"
                " VALUES('u2','two@example.com','member','Two')")
            self.store.conn.commit()
        headers = {'Cookie': self.token('u2'), 'Origin': 'https://music.example'}
        return self.api('devices', {'label': 'Second phone'}, headers)[1]

    def test_activity_version_two_opts_into_shares_and_bad_version_stays_old(self):
        before = self.response('getHardlyActivity', limit=80)
        self.assertEqual(before['status'], 'ok')
        self.assertFalse([item for item in before['hardlyActivity']['entry']
                          if item.get('kind') == 'share'])

        created = self.share(self.ids[0])

        old = self.response('getHardlyActivity', limit=80)
        self.assertEqual(old['status'], 'ok')
        self.assertFalse([item for item in old['hardlyActivity']['entry']
                          if item.get('kind') == 'share'])

        new = self.response('getHardlyActivity', limit=80, version='2')
        self.assertEqual(new['status'], 'ok')
        items = new['hardlyActivity']['entry']
        shares = [item for item in items if item.get('kind') == 'share']
        self.assertEqual([item['id'] for item in shares], [created['id']])
        card = shares[0]
        self.assertTrue(card['pinned'])
        self.assertEqual(card['track'], {'id': self.ids[0], 'title': 'Song 0',
                                         'artist_name': 'Artist 0'})
        self.assertEqual(card['summary'], {'score': 0, 'up': 0, 'down': 0,
                                           'vote': 0, 'comments': 0})

        for bad in ('1', '3', 'abc'):
            body = self.response('getHardlyActivity', limit=80, version=bad)
            self.assertEqual(body['status'], 'ok', bad)
            self.assertFalse([item for item in body['hardlyActivity']['entry']
                              if item.get('kind') == 'share'], bad)

        # The device is the viewer: its own vote comes back in the share summary.
        voted = self.response('voteHardlyShare', id=created['id'], value=1)['hardlyShare']
        self.assertEqual(voted['summary']['vote'], 1)
        again = self.response('getHardlyActivity', limit=80, version='2')
        card = [item for item in again['hardlyActivity']['entry']
                if item.get('kind') == 'share'][0]
        self.assertEqual((card['summary']['score'], card['summary']['vote']), (1, 1))

    def test_long_comment_and_request_line_cap(self):
        share = self.share(self.ids[0])
        text = '\u6f22' * 2000
        body = self.response('commentHardlyShare', id=share['id'], body=text)
        self.assertEqual(body['status'], 'ok', body)
        self.assertEqual(body['hardlyShare']['id'], share['id'])
        self.assertEqual(body['hardlyShare']['summary']['comments'], 1)
        thread = self.response('getHardlyShare', id=share['id'])
        self.assertEqual(thread['hardlyShare']['items'][0]['body'], text)

        # The request line itself may reach 32768 bytes; past that it is refused.
        args = dict(u=self.device['username'], p=self.device['password'], f='json',
                    v='1.16.1', c='fixture', id=share['id'], body='\u6f22' * 4000)
        query = '/rest/commentHardlyShare.view?' + urlencode(args)
        self.assertGreater(len(query), 32768)
        code, _, raw = self.request(query)
        refused = json.loads(raw)['subsonic-response']
        self.assertEqual(code, 200)
        self.assertEqual(refused['status'], 'failed')
        self.assertEqual(refused['error']['code'], 10)
        self.assertIn('Request too long', refused['error']['message'])
        self.assertEqual(self.response('getHardlyShare', id=share['id'])
                         ['hardlyShare']['summary']['comments'], 1)

        # Form POSTs keep their 16384-byte cap.
        form = urlencode(dict(u=self.device['username'], p=self.device['password'],
                              v='1.16.1', c='fixture', id=share['id'], body='x' * 17000))
        code, _, raw = self.request(
            '/rest/commentHardlyShare.view?f=json', 'POST',
            {'Content-Type': 'application/x-www-form-urlencoded'}, form)
        refused = json.loads(raw)['subsonic-response']
        self.assertEqual(code, 200)
        self.assertEqual(refused['status'], 'failed')
        self.assertEqual(refused['error']['code'], 10)
        self.assertIn('Request too long', refused['error']['message'])

    def test_share_create_read_vote_comment_and_like_flow(self):
        created = self.share(self.ids[1])
        self.assertIsInstance(created['id'], int)
        self.assertAlmostEqual(created['pinned_until'] - created['ts'], 86400, places=3)
        self.assertEqual(created['track'], {'id': self.ids[1], 'title': 'Song 1',
                                            'artist_name': 'Artist 1'})
        self.assertEqual(created['summary'], {'score': 0, 'up': 0, 'down': 0,
                                              'vote': 0, 'comments': 0, 'voters': []})
        share_id = created['id']

        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        self.assertEqual(page['id'], share_id)
        self.assertEqual(page['items'], [])
        self.assertIsNone(page['next_after'])
        self.assertEqual((page['summary']['score'], page['summary']['comments']), (0, 0))

        # Votes switch and clear.
        vote = self.response('voteHardlyShare', id=share_id, value=1)['hardlyShare']
        self.assertEqual(vote['id'], share_id)
        self.assertEqual((vote['summary']['score'], vote['summary']['up'],
                          vote['summary']['down'], vote['summary']['vote']), (1, 1, 0, 1))
        vote = self.response('voteHardlyShare', id=share_id, value=-1)['hardlyShare']
        self.assertEqual((vote['summary']['score'], vote['summary']['up'],
                          vote['summary']['down'], vote['summary']['vote']), (-1, 0, 1, -1))
        vote = self.response('voteHardlyShare', id=share_id, value=0)['hardlyShare']
        self.assertEqual((vote['summary']['score'], vote['summary']['vote']), (0, 0))
        for bad in (2, -2, 'abc', '1.5', None):
            params = {'id': share_id} if bad is None else {'id': share_id, 'value': bad}
            body = self.response('voteHardlyShare', **params)
            self.assertEqual(body['status'], 'failed', bad)
            self.assertIn('Vote must be -1, 0 or 1', body['error']['message'])

        # Comment add, edit, like toggle and delete.
        added = self.response('commentHardlyShare', id=share_id, body='hello')['hardlyShare']
        self.assertEqual((added['id'], added['summary']['comments']), (share_id, 1))
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        first = page['items'][0]
        self.assertEqual(first['body'], 'hello')
        self.assertEqual(first['member_id'], 'u1')
        self.assertTrue(first['can_edit'])
        self.assertEqual((first['likes'], first['liked']), (0, False))

        edited = self.response('commentHardlyShare', id=share_id, commentId=first['id'],
                               body='fixed')['hardlyShare']
        self.assertEqual(edited['summary']['comments'], 1)
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        self.assertEqual(page['items'][0]['body'], 'fixed')

        second = self.response('commentHardlyShare', id=share_id, body='second')
        self.assertEqual(second['hardlyShare']['summary']['comments'], 2)
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        second_id = page['items'][1]['id']

        liked = self.response('likeHardlyShareComment', id=share_id,
                              commentId=first['id'])['hardlyShare']
        self.assertEqual((liked['id'], liked['summary']['comments']), (share_id, 2))
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        self.assertEqual((page['items'][0]['likes'], page['items'][0]['liked']), (1, True))
        self.response('likeHardlyShareComment', id=share_id, commentId=first['id'])
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        self.assertEqual((page['items'][0]['likes'], page['items'][0]['liked']), (0, False))

        deleted = self.response('commentHardlyShare', id=share_id, commentId=second_id,
                                delete='true')['hardlyShare']
        self.assertEqual(deleted['summary']['comments'], 1)
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        self.assertEqual([item['id'] for item in page['items']], [first['id']])

        # A third comment goes through delete=1 as well.
        self.response('commentHardlyShare', id=share_id, body='third')
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        third_id = page['items'][-1]['id']
        deleted = self.response('commentHardlyShare', id=share_id, commentId=third_id,
                                delete='1')['hardlyShare']
        self.assertEqual(deleted['summary']['comments'], 1)

        # Length limit and comment lookup refusal.
        too_long = self.response('commentHardlyShare', id=share_id, body='x' * 2001)
        self.assertEqual(too_long['status'], 'failed')
        self.assertIn('1\u20132000', too_long['error']['message'])
        empty = self.response('commentHardlyShare', id=share_id, body='   ')
        self.assertEqual(empty['status'], 'failed')
        missing = self.response('likeHardlyShareComment', id=share_id, commentId=999999)
        self.assertEqual(missing['status'], 'failed')
        self.assertEqual(missing['error']['code'], 70)

    def test_another_member_cannot_moderate_and_bad_ids_are_refused(self):
        u2_device = self.second_device()
        share = self.share(self.ids[0])
        share_id = share['id']
        added = self.response('commentHardlyShare', id=share_id, body='mine')['hardlyShare']
        page = self.response('getHardlyShare', id=share_id)['hardlyShare']
        comment_id = page['items'][0]['id']

        refused = self.response('commentHardlyShare', device=u2_device, id=share_id,
                                commentId=comment_id, body='hijack')
        self.assertEqual(refused['status'], 'failed')
        self.assertEqual(refused['error']['code'], 40)
        self.assertIn('author or administrator', refused['error']['message'])
        refused = self.response('commentHardlyShare', device=u2_device, id=share_id,
                                commentId=comment_id, delete='true')
        self.assertEqual(refused['status'], 'failed')
        self.assertEqual(refused['error']['code'], 40)

        # Another member may add and edit their own comment, vote, and like.
        mine = self.response('commentHardlyShare', device=u2_device, id=share_id,
                             body='u2 says')['hardlyShare']
        self.assertEqual(mine['summary']['comments'], 2)
        page = self.response('getHardlyShare', device=u2_device, id=share_id)['hardlyShare']
        own = [item for item in page['items'] if item['member_id'] == 'u2'][0]
        self.assertTrue(own['can_edit'])
        other = [item for item in page['items'] if item['member_id'] == 'u1'][0]
        self.assertFalse(other['can_edit'])
        edited = self.response('commentHardlyShare', device=u2_device, id=share_id,
                               commentId=own['id'], body='u2 fixed')
        self.assertEqual(edited['status'], 'ok')
        voted = self.response('voteHardlyShare', device=u2_device, id=share_id, value=1)
        self.assertEqual((voted['hardlyShare']['summary']['score'],
                          voted['hardlyShare']['summary']['vote']), (1, 1))
        liked = self.response('likeHardlyShareComment', device=u2_device, id=share_id,
                              commentId=other['id'])
        self.assertEqual(liked['status'], 'ok')

        # Invalid and unknown ids all answer the Subsonic failed envelope.
        for endpoint, params in (
                ('createHardlyShare', {}),
                ('createHardlyShare', {'id': 'abc'}),
                ('createHardlyShare', {'id': 0}),
                ('createHardlyShare', {'id': 999999}),
                ('getHardlyShare', {}),
                ('getHardlyShare', {'id': 'abc'}),
                ('getHardlyShare', {'id': 999999}),
                ('voteHardlyShare', {'id': 999999, 'value': 1}),
                ('commentHardlyShare', {'id': 999999, 'body': 'x'}),
                ('likeHardlyShareComment', {'id': share_id}),
                ('getHardlyShare', {'id': share_id, 'after': 'abc'})):
            body = self.response(endpoint, **params)
            self.assertEqual(body['status'], 'failed', (endpoint, params))
            self.assertIn('error', body)
            self.assertIn('code', body['error'])

    def test_deleted_track_shares_are_refused(self):
        share = self.share(self.ids[2])
        with self.store.lock:
            self.store.conn.execute('UPDATE tracks SET deleted=1 WHERE id=?', (self.ids[2],))
            self.store.conn.commit()
        for endpoint, params in (
                ('getHardlyShare', {'id': share['id']}),
                ('voteHardlyShare', {'id': share['id'], 'value': 1}),
                ('commentHardlyShare', {'id': share['id'], 'body': 'x'}),
                ('createHardlyShare', {'id': self.ids[2]})):
            body = self.response(endpoint, **params)
            self.assertEqual(body['status'], 'failed', (endpoint, params))
            self.assertEqual(body['error']['code'], 70, (endpoint, body))
        feed = self.response('getHardlyActivity', limit=80, version='2')
        self.assertFalse([item for item in feed['hardlyActivity']['entry']
                          if item.get('kind') == 'share' and item['id'] == share['id']])

    def test_writes_have_their_own_thirty_a_minute_bucket_and_reads_do_not_spend_it(self):
        share = self.share(self.ids[0])
        self.sec.rates.clear()
        key = (self.device['username'], 'device-social')
        for _ in range(35):
            body = self.response('getHardlyShare', id=share['id'])
            self.assertEqual(body['status'], 'ok')
        self.assertNotIn(key, self.sec.rates)

        for _ in range(30):
            body = self.response('createHardlyShare', id=self.ids[0])
            self.assertEqual(body['status'], 'ok', body)
        refused = self.response('createHardlyShare', id=self.ids[0])
        self.assertEqual(refused['status'], 'failed')
        self.assertEqual(refused['error']['message'], 'Rate limit exceeded')
        self.assertIn('retryAfter', refused['error'])

        # Reads still answer once the write bucket is spent.
        self.assertEqual(self.response('getHardlyShare', id=share['id'])['status'], 'ok')


if __name__ == '__main__':
    unittest.main()

"""Isolated HTTP fixtures; generated WAV bytes, never audible playback/live boot."""
import hashlib
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
import wave
import xml.etree.ElementTree as ET
import test_security as harness


class ListeningHTTP(unittest.TestCase):
    tearDown = harness.SecurityHTTP.tearDown
    request = harness.SecurityHTTP.request
    token = harness.SecurityHTTP.token
    user = harness.SecurityHTTP.user

    def setUp(self):
        harness.SecurityHTTP.setUp(self)
        root = Path(self.tmp.name) / 'music'
        root.mkdir()
        self.store.set_settings({'root': str(root)})
        buffer = io.BytesIO()
        with wave.open(buffer, 'wb') as w:
            w.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
            w.writeframes(b'\x00\x00' * 8000)
        self.media = buffer.getvalue()
        path = root / 'fixture.wav'
        path.write_bytes(self.media)
        self.ids = [self.store.track('local', str(i), 'Song '+str(i), artist_name='Artist '+str(i), album='Album', source_url='https://secret.example/acquire') for i in range(3)]
        with self.store.lock:
            self.store.conn.execute('UPDATE tracks SET file=?,duration=1', (str(path),))
            self.store.conn.commit()
        self.identity = self.user('admin')
        self.pid = self.store.playlist('Set', 'local', 'https://secret.example/set')
        self.store.conn.execute('INSERT INTO member_playlists (playlist_id,member_id) VALUES(?,?)',
                                (self.pid, self.identity['id']))
        self.store.add_to_playlist(self.pid, self.ids[1], 0)
        self.headers = {'Authorization': 'Bearer fixture', 'Origin': 'https://music.example'}

        self.device = self.api('devices', {'label': 'Phone'})[1]

    def api(self, path, data=None, headers=None):
        code, _, raw = self.request('/api/listening/'+path, 'GET' if data is None else 'POST', self.headers if headers is None else headers, None if data is None else json.dumps(data))
        return code, json.loads(raw)

    def rest(self, endpoint, device=None, **params):
        device = device or self.device
        args = dict(u=device['username'], p=device['password'], f='json', v='1.16.1', c='fixture', **params)
        code, headers, raw = self.request('/rest/'+endpoint+'.view?'+urlencode(args))
        return code, headers, raw

    def response(self, endpoint, **params):
        return json.loads(self.rest(endpoint, **params)[2])['subsonic-response']

    def save(self, kind, identity, saved=True):
        self.assertEqual(self.api('saves', {'kind': kind, 'id': identity, 'saved': saved})[0], 200)

    def test_ui_and_theme_are_routed_and_persist(self):
        """The paths the page saves its view pointer and colours to.

        Both were handled by `preferences.browser` but missing from the forward list in
        `listening.browser`, so every navigation and every theme save answered 404: the
        theme dialog reported a failure and the view was only ever kept in sessionStorage.
        Nothing tested the wiring, which is how it went unnoticed.
        """
        code, body = self.api('ui', {'view': 'library', 'libview': 'albums'})
        self.assertEqual((code, body['state']['view']), (200, 'library'))
        # A partial write keeps the keys it did not send.
        self.assertEqual(self.api('ui', {'pins': 1})[1]['state'],
                         {'view': 'library', 'libview': 'albums', 'pins': 1})
        code, body = self.api('ui')
        self.assertEqual((code, body['state']['view'], body['state']['pins']), (200, 'library', 1))
        self.assertEqual(self.api('ui', {'nope': 1})[0], 400)

        theme = {'base': '#101014', 'accent': '#58d3a8', 'trim': '#343641', 'accent_art': False}
        self.assertEqual(self.api('theme', theme)[0], 200)
        self.assertEqual(self.api('theme')[1]['theme'], {**theme, 'accent_art': False})
        self.assertEqual(self.api('theme', {'base': 'red'})[0], 400)
        art_theme = dict(theme, accent_art=True)
        self.assertEqual(self.api('theme', art_theme)[0], 200)
        self.assertEqual(self.api('theme')[1]['theme'], art_theme)
        self.assertEqual(self.api('theme', dict(theme, accent_art='yes'))[0], 400)

    def test_scope_snapshot_guessed_ids_and_no_admin_bypass(self):
        self.assertEqual(self.response('search3')['searchResult3']['song'], [])
        self.save('track', self.ids[0])
        self.save('playlist', self.pid)
        self.store.add_to_playlist(self.pid, self.ids[2], 1)
        saved = self.api('saves')[1]
        self.assertEqual(saved['tracks'], [self.ids[0]])
        self.assertEqual(saved['playlists'], [self.pid])
        self.assertEqual(saved['playlist_tracks'], [{'playlist_id': self.pid, 'track_id': self.ids[1], 'position': 0}])
        songs = self.response('search3')['searchResult3']['song']
        self.assertEqual({s['id'] for s in songs}, set(map(str, self.ids[:2])))
        for endpoint in ('getSong', 'stream', 'download'):
            self.assertEqual(self.response(endpoint, id=self.ids[2])['error']['code'], 70)
        self.assertEqual(self.response('getPlaylist', id=self.pid)['playlist']['songCount'], 1)
        raw = self.rest('search3')[2]
        for secret in (self.tmp.name, 'source_url', 'https://secret', 'logs', 'file'):
            self.assertNotIn(secret.encode(), raw)
        self.save('playlist', self.pid, False)
        self.assertEqual(self.response('getSong', id=self.ids[1])['status'], 'failed')
        self.assertEqual(self.store.conn.execute('SELECT count(*) FROM playlist_tracks').fetchone()[0], 2)
        self.assertEqual(self.store.conn.execute('SELECT count(*) FROM tracks').fetchone()[0], 3)

    def test_personal_folders_are_member_scoped_and_link_canonical_tracks(self):
        code, root = self.api('folders', {'action': 'create', 'name': 'Mood sets'})
        self.assertEqual(code, 200, root)
        root_id = root['id']
        code, child = self.api('folders', {'action': 'create', 'name': 'Late night', 'parent_id': root_id})
        self.assertEqual(code, 200, child)
        child_id = child['id']
        self.assertEqual(self.api('folders', {'action': 'create', 'name': 'mood sets'})[0], 409)
        self.assertEqual(self.api('folders', {'action': 'add_track', 'folder_id': child_id, 'track_id': self.ids[0]})[0], 200)
        listing = self.api('folders')[1]['folders']
        self.assertEqual([(f['id'], f['parent_id'], f['name']) for f in listing],
                         [(root_id, None, 'Mood sets'), (child_id, root_id, 'Late night')])
        self.assertEqual(self.api('folders', {'action': 'rename', 'folder_id': root_id, 'name': 'Listening moods'})[0], 200)
        saves = self.api('saves')[1]
        self.assertEqual(saves['folder_tracks'], [{'folder_id': child_id, 'track_id': self.ids[0], 'position': 0}])
        import listening
        self.assertEqual([r['id'] for r in listening.catalog(self.store, 'u1')], [self.ids[0]])
        self.assertEqual(self.api('folders', {'action': 'remove_track', 'folder_id': child_id, 'track_id': self.ids[0]})[0], 200)
        self.assertEqual(listening.catalog(self.store, 'u1'), [])
        self.assertEqual(self.api('folders', {'action': 'add_track', 'folder_id': child_id, 'track_id': self.ids[0]})[0], 200)

        self.store.conn.execute("INSERT INTO members(id,email,role,display_name) VALUES('u2','other@example.com','member','Other')")
        self.store.conn.commit()
        self.identity = {'id': 'u2', 'email': 'other@example.com'}
        self.assertEqual(self.api('folders')[1]['folders'], [])
        self.assertEqual(self.api('folders', {'action': 'rename', 'folder_id': root_id, 'name': 'stolen'})[0], 404)
        self.assertEqual(self.api('folders', {'action': 'add_track', 'folder_id': child_id, 'track_id': self.ids[0]})[0], 404)
        self.assertEqual(listening.catalog(self.store, 'u2'), [])

        self.identity = {'id': 'u1', 'email': 'friend@example.com'}
        self.assertEqual(self.api('folders', {'action': 'delete', 'folder_id': root_id})[0], 200)
        self.assertEqual(self.api('folders')[1]['folders'], [])
        self.assertEqual(self.store.conn.execute('SELECT count(*) FROM listening_folder_tracks WHERE member_id=\'u1\'').fetchone()[0], 0)
        self.assertEqual(self.store.conn.execute('SELECT count(*) FROM tracks WHERE id=?', (self.ids[0],)).fetchone()[0], 1)
        self.assertTrue(Path(self.store.conn.execute('SELECT file FROM tracks WHERE id=?', (self.ids[0],)).fetchone()[0]).is_file())

    def test_strict_music_folder_decoding(self):
        folder = self.response('getMusicFolders')['musicFolders']['musicFolder'][0]
        self.assertIs(type(folder['id']), int)
        self.assertEqual(folder['id'], 1)
        self.assertEqual(self.response('getUser')['user']['folder'], [1])
        q = urlencode(dict(u=self.device['username'], p=self.device['password']))
        for method, tag in [('getMusicFolders', 'musicFolder'), ('getUser', 'folder')]:
            root = ET.fromstring(self.request('/rest/' + method + '?' + q)[2])
            node = root.find('.//{http://subsonic.org/restapi}' + tag)
            self.assertEqual(node.get('id') if method == 'getMusicFolders' else node.text, '1')

    def test_strict_album_decoding(self):
        self.save('track', self.ids[0])
        song = self.response('getSong', id=self.ids[0])['song']
        for album in (self.response('getAlbumList2', type='newest')['albumList2']['album'][0],
                      self.response('getAlbum', id=song['albumId'])['album'],
                      self.response('getArtist', id=song['artistId'])['artist']['album'][0],
                      self.response('search3', query='Album')['searchResult3']['album'][0]):
            self.assertEqual(album['created'], song['created'])
            self.assertIs(type(album['duration']), int)

    def test_strict_playlist_decoding(self):
        self.save('playlist', self.pid)
        rows = self.response('getPlaylists')['playlists']['playlist']
        self.assertTrue(any(p['id'] == 'favorites' for p in rows))
        rows.append(self.response('createPlaylist', name='Test list')['playlist'])
        for row in rows:
            detail = self.response('getPlaylist', id=row['id'])['playlist']
            for field in ('created', 'changed'):
                self.assertRegex(row[field], r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$')
                self.assertEqual(row[field], detail[field])
            self.assertIsInstance(row['id'], str)

    def test_json_xml_core_and_range(self):
        self.save('track', self.ids[0])
        self.save('playlist', self.pid)
        for endpoint in ('ping', 'getLicense', 'getMusicFolders', 'getArtists', 'getPlaylists', 'search3', 'getAlbumList2'):
            self.assertEqual(self.response(endpoint)['status'], 'ok', endpoint)
        s = self.response('getSong', id=self.ids[0])['song']
        self.assertEqual(self.response('getArtist', id=s['artistId'])['artist']['albumCount'], 1)
        self.assertEqual(self.response('getAlbum', id=s['albumId'])['album']['songCount'], 1)
        q = urlencode(dict(u=self.device['username'], p=self.device['password'], id=self.ids[0]))
        code, headers, raw = self.request('/rest/getSong.view?'+q)
        root = ET.fromstring(raw)
        self.assertEqual(root.attrib['status'], 'ok')
        self.assertEqual(root.find('{http://subsonic.org/restapi}song').attrib['id'], str(self.ids[0]))
        for endpoint in ('stream', 'download'):
            code, headers, raw = self.request('/rest/'+endpoint+'.view?'+q, headers={'Range': 'bytes=4-19'})
            self.assertEqual(code, 206)
            self.assertEqual(raw, self.media[4:20])
            self.assertEqual(headers['Content-Range'], f'bytes 4-19/{len(self.media)}')
        self.assertEqual(self.rest('download', id=self.ids[0])[2], self.media)
        self.assertEqual(self.response('getAlbumList2', size='bad')['status'], 'failed')
        self.assertEqual(self.response('getCoverArt', id='http://127.0.0.1')['error']['code'], 70)

    def test_two_users_revocation_and_membership_rechecked(self):
        self.save('track', self.ids[0])
        first = self.device
        self.identity = dict(self.identity, id='second', email='second@example.com')

        self.sec.schema(self.store)
        self.store.conn.execute("INSERT INTO members(id,email,role) VALUES('second','','pending')")
        self.store.conn.commit()
        with self.assertRaises(harness.Denied):
            self.sec.member(self.store, self.identity)
        self.store.conn.execute("UPDATE members SET role='member' WHERE id='second'")
        self.store.conn.commit()
        second = self.api('devices', {'label': 'Other'})[1]
        self.assertEqual(self.api('saves')[1], {'tracks': [], 'playlists': [], 'playlist_tracks': [], 'folder_tracks': []})
        self.assertEqual(json.loads(self.rest('search3', device=second)[2])['subsonic-response']['searchResult3']['song'], [])
        self.api('devices/revoke', {'id': first['username']})
        self.assertEqual(self.response('ping')['status'], 'ok')
        self.api('devices/revoke', {'id': second['username']})
        self.assertEqual(json.loads(self.rest('ping', device=second)[2])['subsonic-response']['error']['code'], 40)
        for role in ('pending', 'blocked'):
            self.store.conn.execute('UPDATE members SET role=? WHERE id=?', (role, 'u1'))
            self.store.conn.commit()
            self.assertEqual(self.response('ping')['error']['code'], 40)
        digest = self.store.conn.execute('SELECT digest FROM listening_devices WHERE id=?', (first['username'],)).fetchone()[0]
        self.assertEqual(digest, hashlib.sha256(first['password'].encode()).hexdigest())
        self.assertNotIn('password', self.api('devices')[1])

    def test_unavailable_media_filters_and_credentials_never_logged(self):
        from contextlib import redirect_stdout
        self.save('track', self.ids[0])
        self.save('playlist', self.pid)
        full = self.response('getSong', id=self.ids[0])['song']
        other = self.response('getSong', id=self.ids[1])['song']
        self.save('playlist', self.pid, False)
        for endpoint, identity in [('getArtist', other['artistId']), ('getAlbum', other['albumId']), ('getPlaylist', self.pid)]:
            self.assertEqual(self.response(endpoint, id=identity)['error']['code'], 70)
        output = io.StringIO()
        with redirect_stdout(output):
            self.response('ping')
            self.rest('ping', device={'username': self.device['username'], 'password': 'wrong-secret'})
        self.assertNotIn(self.device['password'], output.getvalue())
        self.assertNotIn('wrong-secret', output.getvalue())
        self.assertEqual(self.response('search3', songCount=0)['searchResult3']['song'], [])
        for filename in ('', str(Path(self.tmp.name)/'outside.wav')):
            Path(self.tmp.name, 'outside.wav').write_bytes(self.media)
            self.store.conn.execute('UPDATE tracks SET file=? WHERE id=?', (filename, self.ids[0]))
            self.store.conn.commit()
            self.assertEqual(self.response('stream', id=self.ids[0])['error']['code'], 70)
        # Device secrets are not accepted as email sessions; listing omits digest.
        listing = self.api('devices')[1]
        self.assertNotIn('digest', str(listing))
        self.assertNotIn(self.device['password'], str(listing))
        self.assertEqual(self.response('ping', device=dict(self.device, password='enc:'+self.device['password'].encode().hex()))['status'], 'ok')

    def test_a_device_password_can_be_read_back(self):
        """Creation used to be the only sight of a device password.

        The secret is stored recoverably on purpose — token authentication is md5(secret + salt),
        so the server has to hold it to verify anything — which means "shown once, then lost" was
        a property of the screen, not of the storage. It left a person holding a device they could
        not sign in with and no way back except a new device.
        """
        code, data = self.api('devices/secret', {'id': self.device['username']})
        self.assertEqual(code, 200, data)
        self.assertEqual(data['username'], self.device['username'])
        self.assertEqual(data['password'], self.device['password'])
        self.assertFalse(data['revoked'])
        self.assertTrue(data['token_auth'])

        # Someone else's id is not theirs to read, and a row that predates stored secrets says so
        # instead of answering with an empty password.
        self.assertEqual(self.api('devices/secret', {'id': 'hl_not_mine'})[0], 404)
        with self.store.lock:
            self.store.conn.execute('UPDATE listening_devices SET token_secret=NULL WHERE id=?',
                                    (self.device['username'],))
            self.store.conn.commit()
        code, data = self.api('devices/secret', {'id': self.device['username']})
        self.assertEqual(code, 409, data)
        self.assertIn('Create a new connection', data['error'])

    def test_rest_answers_a_player_that_is_a_page(self):
        """A Subsonic client inside a WebView is a page, and a page cannot read a cross-origin
        answer without a policy that allows it.

        This is not a nicety: `/rest/` answered with no `Access-Control-Allow-Origin` at all, so
        the browser refused the response and the app reported "could not reach" about a server
        that was answering. The wildcard is safe on this surface because it authenticates from
        the query string (`u` with `p` or a salted `t`), never from a cookie, and the allowance is
        scoped to `/rest/` so the cookie-authenticated `/api/` cannot inherit it.
        """
        code, headers, _ = self.rest('ping')
        self.assertEqual(code, 200)
        allowed = {k.lower(): v for k, v in headers.items()}
        self.assertEqual(allowed.get('access-control-allow-origin'), '*')
        self.assertIn('GET', allowed.get('access-control-allow-methods', ''))
        self.assertIn('Accept', allowed.get('access-control-allow-headers', ''))

        # A preflight carries no credential and asks nothing about the library, so it is answered
        # without one.
        code, headers, raw = self.request('/rest/ping.view', 'OPTIONS')
        self.assertEqual(code, 204)
        self.assertEqual(raw, b'')
        self.assertEqual({k.lower(): v for k, v in headers.items()}
                         .get('access-control-allow-origin'), '*')

        # And the cookie-authenticated surface stays cross-origin unreadable.
        code, headers, _ = self.request('/api/listening/devices')
        self.assertNotIn('access-control-allow-origin', {k.lower() for k in headers})

    def test_browser_auth_csrf_local_mode_device_is_not_browser_session(self):
        for mode in ('0', '1'):
            os.environ['HARDLYLISTENING_AUTH_REQUIRED'] = mode
            self.assertEqual(self.api('devices', headers={})[0], 401)
            self.assertEqual(self.api('saves', {'kind': 'track', 'id': self.ids[0], 'saved': True}, headers={'Authorization': 'Bearer fixture'})[0], 403)
            self.assertEqual(self.response('ping')['status'], 'ok')
        with patch.object(self.sec, 'authenticate', side_effect=harness.Denied(401, 'Invalid session')):
            self.assertEqual(self.request('/api/listening/devices', headers={'Authorization': 'Bearer '+self.device['password']})[0], 401)
        self.assertEqual(self.request('/rest/ping.view?f=json')[0], 200)
        self.assertEqual(json.loads(self.request('/rest/ping.view?f=json')[2])['subsonic-response']['error']['code'], 40)
        q = urlencode(dict(u=self.device['username'], p=self.device['password'], f='json'))
        code, _, raw = self.request('/rest/ping.view', 'POST', {'Content-Type': 'application/x-www-form-urlencoded'}, q)
        self.assertEqual(json.loads(raw)['subsonic-response']['status'], 'ok')

    def second_member_headers(self, uid='u2'):
        with self.store.lock:
            self.store.conn.execute(
                "INSERT OR REPLACE INTO members(id,email,role,display_name) VALUES(?,?,'member','Two')",
                (uid, uid + '@example.com'))
            self.store.conn.commit()
        return {'Cookie': self.token(uid), 'Origin': 'https://music.example'}

    def test_incognito_toggle_defaults_persists_and_is_member_scoped(self):
        self.assertEqual(self.api('incognito'), (200, {'incognito': False}))
        self.assertEqual(self.api('incognito', {'incognito': True}),
                         (200, {'incognito': True}))
        self.assertEqual(self.api('incognito'), (200, {'incognito': True}))
        other = self.second_member_headers()
        self.assertEqual(self.api('incognito', None, other), (200, {'incognito': False}))
        self.assertEqual(self.api('incognito', {'incognito': True}, other),
                         (200, {'incognito': True}))
        # Turning it on for the second member does not change the first.
        self.assertEqual(self.api('incognito'), (200, {'incognito': True}))
        self.assertEqual(self.api('incognito', {'incognito': False}),
                         (200, {'incognito': False}))
        self.assertEqual(self.api('incognito', None, other), (200, {'incognito': True}))

    def test_incognito_toggle_requires_auth_csrf_and_strict_bool(self):
        self.assertEqual(self.api('incognito', headers={})[0], 401)
        self.assertEqual(self.api('incognito', {'incognito': True}, headers={})[0], 401)
        code, _ = self.api('incognito', {'incognito': True},
                           {'Authorization': 'Bearer fixture', 'Origin': 'https://evil.example'})
        self.assertEqual(code, 403)
        code, _ = self.api('incognito', {'incognito': True},
                           {'Authorization': 'Bearer fixture'})
        self.assertEqual(code, 403)
        for body in ({}, {'incognito': 1}, {'incognito': 'true'}, {'incognito': None},
                     {'incognito': True, 'member': 'u2'}):
            self.assertEqual(self.api('incognito', body)[0], 400, body)
        self.assertEqual(self.api('incognito')[1], {'incognito': False})
        # A member id in the query is refused; the setting always belongs to the caller.
        for query in ('?member=u2', '?member_id=u2', '?id=u2', '?uid=u2', '?user=u2'):
            self.assertEqual(self.api('incognito' + query)[0], 400, query)

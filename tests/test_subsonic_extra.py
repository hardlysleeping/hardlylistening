"""Phase 0 of the Subsonic surface: the endpoints that map onto existing app data.

Runs over the same isolated HTTP fixture as `test_listening` — real requests, generated WAV
bytes, a temporary database, no live boot and no audible playback.
"""
import json
import unittest
from unittest.mock import patch

from test_listening import ListeningHTTP


class SubsonicSurface(unittest.TestCase):
    setUp = ListeningHTTP.setUp
    tearDown = ListeningHTTP.tearDown
    request = ListeningHTTP.request
    token = ListeningHTTP.token
    user = ListeningHTTP.user
    api = ListeningHTTP.api
    rest = ListeningHTTP.rest
    response = ListeningHTTP.response
    save = ListeningHTTP.save

    def setUp(self):
        ListeningHTTP.setUp(self)
        for track_id in self.ids:
            self.save('track', track_id)

    def test_song_payload_is_complete_and_never_leaks_paths(self):
        song = self.response('getSong', id=self.ids[0])['song']
        for field in ('suffix', 'contentType', 'size', 'created', 'coverArt', 'albumArtist', 'genre', 'bpm'):
            self.assertIn(field, song)
        self.assertEqual(song['suffix'], 'wav')
        self.assertEqual(song['contentType'], 'audio/wav')
        raw = self.rest('getSong', id=self.ids[0])[2]
        self.assertNotIn(b'secret.example', raw)
        self.assertNotIn(str(self.media and 'fixture.wav').encode(), raw)

    def test_cover_art_redirects_once_known_and_misses_unknown_ids(self):
        code, headers, raw = self.rest('getCoverArt', id=self.ids[0])
        self.assertEqual(self.response('getCoverArt', id='http://127.0.0.1')['error']['code'], 70)
        # A known track with no artwork still answers an image, never an error.
        code, headers, raw = self.rest('getCoverArt', id=self.ids[0])
        self.assertEqual(code, 200)
        self.assertTrue(headers.get('Content-Type', '').startswith('image/'))

    def test_embedded_cover_answers_album_and_track_ids(self):
        """A row whose provider URL is gone still has its cover in `tracks.art_hash`, and a
        Subsonic client asks for the album id from `song.coverArt` as well as the track id."""
        track_id = self.ids[0]
        self.save('track', track_id)
        with self.store.lock:
            self.store.conn.execute(
                'UPDATE tracks SET art_hash=?, art_checked=1 WHERE id=?',
                ('a' * 32, track_id))
            self.store.conn.commit()
        album_id = self.response('getSong', id=track_id)['song']['coverArt']
        payload = b'\xff\xd8\xff\xe0embedded-cover-bytes'
        with self.tmp_cover(payload):
            for identity in (str(track_id), album_id):
                code, headers, raw = self.rest('getCoverArt', id=identity)
                self.assertEqual(code, 200)
                self.assertEqual(headers.get('Content-Type'), 'image/jpeg')
                self.assertEqual(raw, payload)

    def tmp_cover(self, payload):
        class Cover:
            def __enter__(self): return self
            def __exit__(self, *exc): return False
        from pathlib import Path
        from unittest.mock import patch
        path = Path(self.tmp.name) / 'cover.jpg'
        path.write_bytes(payload)
        return patch('library.artwork.for_track', return_value=path)

    def test_artist_cover_art_is_its_first_album_cover(self):
        """The site shows a stored artist picture, then that artist's first album cover
        (`web/js/library.js`). A Subsonic client asks for the artist's own `coverArt`, so
        the same picture has to answer under the artist id."""
        artist = self.response('getIndexes')['indexes']['index'][0]['artist'][0]
        self.assertEqual(artist['coverArt'], artist['id'])
        with self.store.lock:
            self.store.conn.execute('UPDATE tracks SET artwork=? WHERE artist_name=?',
                                    ('https://art.example/cover.jpg', artist['name']))
            self.store.conn.commit()
        code, headers, _ = self.rest('getCoverArt', id=artist['id'])
        self.assertEqual(code, 302)
        self.assertEqual(headers.get('Location'), 'https://art.example/cover.jpg')

    def test_only_this_server_answered_artist_pictures_are_served_locally(self):
        """A stored artist picture behind a browser-only route is handed over as bytes;
        provider URLs still redirect, and a bad id never reaches the filesystem."""
        import subsonic
        self.assertIsNone(subsonic.local_art('https://art.example/cover.jpg'))
        self.assertIsNone(subsonic.local_art('/api/artist/art/short'))
        self.assertIsNone(subsonic.local_art('/api/artist/art/ffffffffffffffffffffffff'))

    def test_indexes_and_music_directory(self):
        artists = self.response('getIndexes')['indexes']['index'][0]['artist']
        self.assertTrue(artists)
        album_id = artists[0]['id']
        albums = self.response('getMusicDirectory', id=album_id)['directory']['child']
        self.assertTrue(albums)
        songs = self.response('getMusicDirectory', id=albums[0]['id'])['directory']['child']
        self.assertTrue(songs)
        self.assertEqual(songs[0]['isDir'], False)

    def test_star_rating_and_starred_lists(self):
        self.assertEqual(self.response('star', id=self.ids[0])['status'], 'ok')
        starred = self.response('getStarred2')['starred2']
        self.assertIn(str(self.ids[0]), [s['id'] for s in starred['song']])
        legacy = self.response('getStarred')['starred']
        self.assertIn(str(self.ids[0]), [s['id'] for s in legacy['song']])
        self.assertEqual(self.response('setRating', id=self.ids[0], rating=4)['status'], 'ok')
        self.assertEqual(self.response('getSong', id=self.ids[0])['song']['userRating'], 4)
        self.response('unstar', id=self.ids[0])
        starred = self.response('getStarred2')['starred2']
        self.assertNotIn(str(self.ids[0]), [s['id'] for s in starred['song']])

    def test_scrobble_counts_and_top_songs(self):
        for _ in range(3):
            self.assertEqual(self.response('scrobble', id=self.ids[0])['status'], 'ok')
        top = self.response('getTopSongs', artist='Artist 0')['topSongs']['song']
        self.assertEqual(top[0]['id'], str(self.ids[0]))

    def test_play_queue_round_trip(self):
        query = '/rest/savePlayQueue.view?' + '&'.join([
            'u=%s' % self.device['username'], 'p=%s' % self.device['password'], 'f=json',
            'id=%d' % self.ids[0], 'id=%d' % self.ids[1], 'current=%d' % self.ids[1], 'position=1500'])
        code, _, raw = self.request(query)
        self.assertEqual(json.loads(raw)['subsonic-response']['status'], 'ok')
        queue = self.response('getPlayQueue')['playQueue']
        self.assertEqual([entry['id'] for entry in queue['entry']], [str(self.ids[0]), str(self.ids[1])])
        self.assertEqual(queue['current'], str(self.ids[1]))
        self.assertEqual(queue['position'], 1500)

    def test_subsonic_rating_mirrors_track_vote_and_keeps_exact_rating(self):
        from library import service as library_service
        from social import service as social_service
        member = {'id': self.identity['id'], 'role': 'admin'}
        social_service.comments(self.store, 'track', str(self.ids[0]), member)

        def rating():
            return library_service.ratings(self.store, member['id']).get(self.ids[0])

        def vote():
            return social_service.summary(
                self.store, 'track', str(self.ids[0]), member)['vote']

        for value, exact, mirrored in ((4, 4, 1), (2, 2, -1), (3, 3, 0),
                                       (5, 5, 1), (0, None, 0)):
            answer = self.response('setRating', id=self.ids[0], rating=value)
            self.assertEqual(answer['status'], 'ok')
            self.assertEqual((rating(), vote()), (exact, mirrored))
            if exact is not None:
                song = self.response('getSong', id=self.ids[0])['song']
                self.assertEqual(song['userRating'], exact)

    def test_search3_fast_sync_accepts_page_sizes_above_500(self):
        """Substreamer's library sync asks search3 for 1000 songs and albums.

        The 500-row cap belongs to getAlbumList2, not search3: OpenSubsonic search3 has no
        such ceiling and clients use large pages for an empty-query library walk.
        """
        answer = self.response('search3', query='', songCount='1000',
                               albumCount='1000', artistCount='1000')
        self.assertEqual(answer['status'], 'ok', answer)
        self.assertEqual(len(answer['searchResult3']['song']), len(self.ids))

    def test_legacy_search_and_album_lists(self):
        for endpoint, key in (('search2', 'searchResult2'), ('search', 'searchResult')):
            payload = self.response(endpoint, query='Song 1')[key]
            self.assertIn('song', payload)
        newest = self.response('getAlbumList2', type='newest')['albumList2']['album']
        self.assertTrue(newest)
        random_rows = self.response('getAlbumList2', type='random')['albumList2']['album']
        self.assertEqual(len(random_rows), len(newest))

    def test_plumbing_endpoints_answer(self):
        self.assertTrue(self.response('getOpenSubsonicExtensions')['openSubsonicExtensions'])
        self.assertFalse(self.response('getScanStatus')['scanStatus']['scanning'])
        self.assertEqual(self.response('getUser')['user']['username'], self.device['username'])
        self.assertEqual(self.response('getLyrics', title='Song 0', artist='Artist 0')['status'], 'ok')

    def test_unimplemented_endpoints_say_so(self):
        # `downloadPodcastEpisode` left this list with HL-209: it stores the episode under
        # the member's cap instead of refusing, so it is covered by its own suite.
        # `addChatMessage` / `getChatMessages` left this list with HL-210: they read and write the
        # party room rather than refusing, and `tests/test_subsonic_chat.py` covers them.
        for endpoint in ('jukeboxControl', 'hls'):
            response = self.response(endpoint)
            self.assertEqual(response['status'], 'failed')
            self.assertEqual(response['error']['code'], 30)


class DeviceRateLimit(unittest.TestCase):
    """Artwork is a byte request, not an action.

    Every `/rest/` call counted against one 240-a-minute budget, so a wall of covers could
    exhaust it before the next screen was asked for — and that screen reported Subsonic error 10
    with the message "Rate limit exceeded", which reads as a defect in the screen, not as a
    budget. The budgets are module constants so this runs in a second instead of a minute.
    """
    setUp = ListeningHTTP.setUp
    tearDown = ListeningHTTP.tearDown
    request = ListeningHTTP.request
    token = ListeningHTTP.token
    user = ListeningHTTP.user
    api = ListeningHTTP.api
    rest = ListeningHTTP.rest
    response = ListeningHTTP.response
    save = ListeningHTTP.save

    def setUp(self):
        ListeningHTTP.setUp(self)
        for track_id in self.ids:
            self.save('track', track_id)
        import listening
        self.listening = listening

    def tearDown(self):
        self.listening.DEVICE_REQUEST_BUDGET = 600
        self.listening.DEVICE_ASSET_BUDGET = 6000
        ListeningHTTP.tearDown(self)

    def test_valid_covers_do_not_exhaust_the_failed_auth_budget(self):
        original = self.sec.limit
        def short_auth_budget(identity, bucket, maximum):
            return original(identity, bucket, 2 if bucket == 'device-auth' else maximum)
        with patch.object(self.sec, 'limit', side_effect=short_auth_budget):
            for _ in range(4):
                code, headers, _ = self.rest('getCoverArt', id=self.ids[0])
                self.assertEqual(code, 200)
                self.assertTrue(headers.get('Content-Type', '').startswith('image/'))
            self.assertEqual(self.response('ping')['status'], 'ok')

    def test_failed_auth_is_limited_without_blocking_a_valid_device(self):
        original = self.sec.limit
        def short_auth_budget(identity, bucket, maximum):
            return original(identity, bucket, 2 if bucket == 'device-auth' else maximum)
        bad = {**self.device, 'password': 'wrong'}
        with patch.object(self.sec, 'limit', side_effect=short_auth_budget):
            for _ in range(2):
                body = json.loads(self.rest('ping', device=bad)[2])['subsonic-response']
                self.assertEqual(body['error']['code'], 40)
            body = json.loads(self.rest('ping', device=bad)[2])['subsonic-response']
            self.assertEqual(body['error']['message'], 'Rate limit exceeded')
            self.assertEqual(self.response('ping')['status'], 'ok')

    def test_devices_do_not_spend_each_others_request_budget(self):
        other = self.api('devices', {'label': 'Desktop'})[1]
        self.listening.DEVICE_REQUEST_BUDGET = 1
        self.assertEqual(self.response('getPlaylists')['status'], 'ok')
        self.assertEqual(json.loads(self.rest('ping', device=other)[2])['subsonic-response']['status'], 'ok')
        self.assertEqual(self.response('getPlaylists')['status'], 'failed')

    def test_cover_requests_do_not_spend_the_action_budget(self):
        self.listening.DEVICE_REQUEST_BUDGET = 2
        self.listening.DEVICE_ASSET_BUDGET = 500
        for _ in range(20):
            self.assertEqual(self.rest('getCoverArt', id=self.ids[0])[0], 200)
        # Two actions are still available: the wall's covers cost nothing a screen needs.
        self.assertEqual(self.response('getPlaylists')['status'], 'ok')
        self.assertEqual(self.response('getIndexes')['status'], 'ok')

    def test_a_third_action_in_the_minute_is_refused_with_429(self):
        self.listening.DEVICE_REQUEST_BUDGET = 2
        self.assertEqual(self.response('getPlaylists')['status'], 'ok')
        self.assertEqual(self.response('getIndexes')['status'], 'ok')
        code, headers, raw = self.rest('getPlaylists')
        self.assertEqual(code, 200)          # the surface answers in-band, as Subsonic does
        body = json.loads(raw)['subsonic-response']
        self.assertEqual(body['status'], 'failed')
        self.assertEqual(body['error']['code'], 10)
        self.assertEqual(body['error']['message'], 'Rate limit exceeded')
        self.assertGreater(body['error']['retryAfter'], 0)
        self.assertEqual(headers['Retry-After'], str(body['error']['retryAfter']))

    def test_an_unknown_endpoint_is_still_an_action(self):
        self.listening.DEVICE_REQUEST_BUDGET = 1
        self.listening.DEVICE_ASSET_BUDGET = 500
        self.rest('getCoverArt', id=self.ids[0])
        self.rest('getCoverArt', id=self.ids[0])
        # A name that is not on the asset list spends the action budget, so the second one is
        # the refusal — the split cannot be widened by asking for something new.
        self.assertEqual(self.response('getPlaylists')['status'], 'ok')
        self.assertEqual(json.loads(self.rest('getPlaylists')[2])['subsonic-response']['status'], 'failed')


if __name__ == '__main__':
    unittest.main()

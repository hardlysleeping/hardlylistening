"""The player-facing surface: device sessions and the read-only Subsonic subset.

The saved scope and the folder tree moved into the Library package (LIB-001): `library/saves.py`,
`library/folders.py` and `library/playlists.py` hold the rules, `library/api.py` the two HTTP
adapters, and this module keeps what is genuinely the surface — device credentials, the request
routing and the `/rest/` XML/JSON envelope. The names below stay importable because the queue and
`server.py` call them (`want_playlist`, `deliver_track`, `forget_track`).

Device secrets are random, returned once and SHA256-hashed at rest. This milestone supports
password authentication (p), not legacy MD5 salt/token auth. No acquisition or network IO.
"""
import hashlib
import hmac
import json
import secrets
import re
import time
import xml.etree.ElementTree as ET
from urllib.parse import parse_qs, urlparse
from security import SECURITY, Denied
from library import folders as library_folders
from library import playback, saves as library_saves, service
from library.import_rules import MAX_IMPORT_BYTES

#: JSON upload bodies carry base64 (4/3 the raw bytes) plus the `name` field and envelope.
IMPORT_JSON_CAP = -(-MAX_IMPORT_BYTES // 3) * 4 + 65536


# How many `/rest/` requests one device may make in a minute, split by what a request is.
#
# Artwork and audio are bytes, not actions: a wall of covers is one request per cover, a player
# warms the next song ahead of the press, and a seek is another request on the same stream. A
# single library screen could therefore spend the whole action budget before a person reached
# their playlists, and the refusal arrived as Subsonic error 10 ("Rate limit exceeded") on a
# screen that had done nothing wrong. The cookie surface has drawn this line since it grew a
# budget (`ASSET_BUDGET` in `security.py`, 6000 for `/artwork/` and audio); this is the same
# line. Metadata gets 600 requests per device, matching the browser action budget and
# leaving room for the player's bounded 400-page background sync plus interactive browsing.
# Module-level so a test can lower them without waiting a minute.
DEVICE_REQUEST_BUDGET = 600
DEVICE_ASSET_BUDGET = 6000
DEVICE_ASSET_ENDPOINTS = frozenset({
    'getCoverArt', 'getAvatar', 'stream', 'download', 'streamPodcastEpisode', 'getTranscodeStream',
})


def schema(store, security):
    security.schema(store)
    library_saves.schema(store)
    library_folders.schema(store)
    with store.lock:
        store.conn.executescript('''
        CREATE TABLE IF NOT EXISTS listening_devices (
          id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id),
          label TEXT NOT NULL, digest TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
          -- Subsonic's MD5 token auth sends md5(password + salt), which cannot be checked
          -- against `digest`: a SHA-256 cannot be turned back into the password. Devices
          -- created from now on also keep the secret in the Subsonic `enc:` hex form so a
          -- token-only client can connect. NULL means password auth only; see SECURITY.md.
          token_secret TEXT,
          created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        ''')
        # Devices that predate token auth keep a NULL secret and stay password-only.
        columns = {r[1] for r in store.conn.execute('PRAGMA table_info(listening_devices)')}
        if 'token_secret' not in columns:
            store.conn.execute('ALTER TABLE listening_devices ADD COLUMN token_secret TEXT')
        store.conn.commit()


def want_playlist(store, member_id: str, playlist_id: int) -> int:
    """Downloading from the Feed also puts the release in the library (`library/saves.py`)."""
    return library_saves.want_playlist(store, member_id, playlist_id)


def deliver_track(store, track_id: int) -> int:
    """The queue wrote this track: hand it to everyone who pressed Download."""
    return library_saves.deliver_track(store, track_id)


def forget_track(store, track_id: int) -> None:
    """The download ended without a file; drop the promise rather than save it."""
    return library_saves.forget_track(store, track_id)


def browser(handler, store, security):
    if handler.command == 'POST':
        handler.close_connection = True
    path_now = urlparse(handler.path).path
    if path_now == '/api/listening/now':
        import nowplaying
        return nowplaying.dispatch(handler, store, security)
    if path_now == '/api/listening/incognito':
        import incognito
        query = parse_qs(urlparse(handler.path).query)
        if set(query) & {'member', 'member_id', 'id', 'uid', 'user'}:
            raise Denied(400, 'Incognito is always the signed-in member')
        member = security.authenticate(handler, store)
        uid = member['id']
        if handler.command == 'GET':
            security.limit(uid, 'now', 120)
            handler.json({'incognito': incognito.get(store, uid)})
            return
        if handler.command != 'POST':
            raise Denied(405, 'Method not allowed')
        security.csrf(handler)
        security.limit(uid, 'now-write', 120)
        body = handler.body()
        if not isinstance(body, dict) or set(body) != {'incognito'} \
                or type(body['incognito']) is not bool:
            raise Denied(400, 'incognito must be true or false')
        handler.json({'incognito': incognito.set(store, uid, body['incognito'])})
        return
    if urlparse(handler.path).path.startswith('/api/listening/preferences') \
            or urlparse(handler.path).path in ('/api/listening/pin-order', '/api/listening/eq',
                                               '/api/listening/playback',
                                               '/api/listening/ui', '/api/listening/theme',
                                               '/api/listening/cues'):
        # `ui` and `theme` are handled by preferences.browser too, and were missing from this
        # list: the page saved its view pointer and its colours into a 404 on every navigation
        # and every theme save, so the theme dialog reported a failure and nothing persisted
        # beyond sessionStorage. A path added to preferences.browser belongs here as well.
        import preferences
        return preferences.browser(handler, store, security)
    schema(store, security)
    member = security.authenticate(handler, store)
    handler.member = member
    uid = member['id']
    path = urlparse(handler.path).path
    if path == '/api/listening/export.zip':
        if handler.command != 'GET':
            raise Denied(405, 'Method not allowed')
        import os
        from urllib.parse import quote as _quote
        import zip_export
        security.limit(uid, 'export-zip', 6)
        raw = (parse_qs(urlparse(handler.path).query).get('playlist') or [''])[0]
        playlist_id = int(raw) if raw.isdigit() else None
        try:
            archive, name, count = zip_export.build(store, uid, playlist_id)
        except ValueError as error:
            raise Denied(400, str(error))
        size = os.path.getsize(archive)
        handler.send_response(200)
        handler.send_header('Content-Type', 'application/zip')
        handler.send_header('Content-Disposition',
                            'attachment; filename="export.zip"; filename*=UTF-8\'\'' + _quote(name, safe=''))
        handler.send_header('Content-Length', str(size))
        handler.send_header('Cache-Control', 'no-store')
        handler.send_header('X-Content-Type-Options', 'nosniff')
        handler.end_headers()
        try:
            with open(archive, 'rb') as source:
                while True:
                    chunk = source.read(256 * 1024)
                    if not chunk:
                        break
                    handler.wfile.write(chunk)
        finally:
            try:
                os.unlink(archive)
            except OSError:
                pass
        handler.close_connection = True
        return
    if path in ('/api/listening/saves', '/api/listening/folders'):
        from library import api as library_api
        call = library_api.saves if path.endswith('/saves') else library_api.folders
        return call(handler, store, security)
    with store.lock:
        if handler.command == 'GET':
            if path == '/api/listening/devices':
                rows = [dict(r) for r in store.conn.execute(
                    'SELECT id,label,revoked,created FROM listening_devices WHERE member_id=? ORDER BY created,id', (uid,))]
                handler.json({'devices': rows})
            else:
                raise Denied(404, 'No such endpoint')
            return
        if handler.command != 'POST':
            raise Denied(405, 'Method not allowed')
        security.limit(uid, 'listening-write', 30)
        body = handler.body()
        if not isinstance(body, dict):
            raise Denied(400, 'Object required')
        if path == '/api/listening/devices':
            label = body.get('label', 'Player')
            if not isinstance(label, str) or not 1 <= len(label.strip()) <= 80:
                raise Denied(400, 'Label must be 1–80 characters')
            if store.conn.execute('SELECT count(*) FROM listening_devices WHERE member_id=? AND revoked=0', (uid,)).fetchone()[0] >= 20:
                raise Denied(400, 'Revoke an existing device first')
            identity, password = 'hl_' + secrets.token_hex(16), secrets.token_urlsafe(32)
            store.conn.execute('INSERT INTO listening_devices(id,member_id,label,digest,token_secret) VALUES(?,?,?,?,?)',
                               (identity, uid, label.strip(), hashlib.sha256(password.encode()).hexdigest(),
                                password.encode().hex()))
            store.conn.commit()
            handler.json({'username': identity, 'password': password, 'token_auth': True})
            return
        if path == '/api/listening/devices/secret':
            # The password a device signs in with. It is stored recoverably on purpose, because
            # token authentication is md5(secret + salt) and the server has to hold the secret to
            # verify it — so "shown once, then lost" was a property of the screen, not of the
            # storage. Reading it back is the owner's own credential: the session is what says so.
            device_id = str(body.get('id', ''))
            row = store.conn.execute(
                'SELECT id,token_secret,revoked FROM listening_devices WHERE id=? AND member_id=?',
                (device_id, uid)).fetchone()
            if not row:
                raise Denied(404, 'No such connection')
            if not row['token_secret']:
                raise Denied(409, 'That connection was made before passwords were stored. '
                                  'Create a new connection instead.')
            try:
                secret = bytes.fromhex(row['token_secret']).decode()
            except (ValueError, UnicodeError):
                raise Denied(409, 'That connection\'s password cannot be read back. Create a new one.')
            handler.json({'username': row['id'], 'password': secret, 'token_auth': True,
                          'revoked': bool(row['revoked'])})
            return
        if path == '/api/listening/devices/revoke':
            store.conn.execute('UPDATE listening_devices SET revoked=1 WHERE id=? AND member_id=?', (str(body.get('id', '')), uid))
        else:
            raise Denied(404, 'No such endpoint')
        store.conn.commit()
    handler.json({'ok': True})


def catalog(store, uid):
    """Kept as a name for callers; the query itself belongs to the library service."""
    return service.catalog(store, uid)


def key(prefix, *values):
    return prefix + hashlib.sha256(json.dumps(values, ensure_ascii=True).encode()).hexdigest()


def song(t):
    return {'id': str(t['id']), 'title': t['title'], 'artist': t['artist_name'], 'album': t['album'],
            'artistId': key('ar_', t['artist_name']), 'albumId': key('al_', t['artist_name'], t['album']),
            'isDir': False, 'duration': int(t['duration'] or 0), 'track': t['track_number'] or 0,
            'type': 'music'}


def lyrics_for(store, track_id):
    """Raw lyrics payload for a track id: {'text', 'lines', ...}; empty when unavailable."""
    try:
        import lyrics
        return lyrics.get(store, track_id) or {}
    except Exception:
        return {}


def envelope(handler, params, payload=None, error=None, retry_after=None):
    import subsonic
    data = {'status': 'failed' if error else 'ok', 'version': subsonic.PROTOCOL_VERSION,
            'type': subsonic.SERVER_TYPE, 'serverVersion': subsonic.SERVER_VERSION,
            'openSubsonic': True}
    data.update({'error': {'code': error[0], 'message': error[1]}} if error else (payload or {}))
    headers = {'Retry-After': str(retry_after)} if retry_after is not None else None
    if error and retry_after is not None:
        data['error']['retryAfter'] = retry_after
    # A request can be refused before its parameters are parsed, so the error still has to
    # honour the format the client asked for in the query string.
    fmt = params.get('f') or (parse_qs(urlparse(handler.path).query).get('f') or ['xml'])[0]
    if fmt == 'json':
        handler._send(200, json.dumps({'subsonic-response': data}).encode(), 'application/json', extra_headers=headers)
    else:
        root = ET.Element('subsonic-response', xmlns='http://subsonic.org/restapi')
        def add(node, value):
            for k, v in value.items():
                if isinstance(v, list):
                    for item in v:
                        child = ET.SubElement(node, k)
                        if isinstance(item, dict):
                            add(child, item)
                        else:
                            child.text = str(item)
                elif isinstance(v, dict):
                    add(ET.SubElement(node, k), v)
                else:
                    node.set(k, str(v).lower() if isinstance(v, bool) else str(v))
        add(root, data)
        handler._send(200, ET.tostring(root, encoding='utf-8', xml_declaration=True), 'application/xml; charset=utf-8', extra_headers=headers)


def rest(handler, store, security):
    params = {}
    if handler.command == 'OPTIONS':
        # A CORS preflight carries no credentials and answers no question about the library, so
        # it is not authentication. `end_headers` has already attached the policy that allows it.
        handler.send_response(204)
        handler.send_header('Content-Length', '0')
        handler.end_headers()
        return
    try:
        if len(handler.path) > 32768:
            raise Denied(400, 'Request too long')
        query = parse_qs(urlparse(handler.path).query, keep_blank_values=True, max_num_fields=60)
        endpoint = urlparse(handler.path).path.removeprefix('/rest/').removesuffix('.view')
        client_info = None
        json_body = None
        if handler.command == 'POST':
            handler.close_connection = True
            length = int(handler.headers.get('Content-Length', '0'))
            encoding = handler.headers.get('Content-Type', '').split(';')[0]
            if encoding == 'application/json':
                # The transcoding extension carries the client's playback capabilities in a
                # JSON body; the import extension carries one base64 file. Every other POST
                # here stays a form.
                if endpoint not in ('getTranscodeDecision', 'uploadHardlyImport'):
                    raise Denied(400, 'A JSON body is only read by getTranscodeDecision'
                                     ' and uploadHardlyImport')
                cap = 65536 if endpoint == 'getTranscodeDecision' else IMPORT_JSON_CAP
                if length > cap:
                    raise Denied(400, 'Request too long')
                try:
                    parsed = json.loads(handler.rfile.read(length).decode() or '{}')
                except (ValueError, UnicodeError):
                    raise Denied(400, 'Invalid JSON body')
                if not isinstance(parsed, dict):
                    raise Denied(400, 'Invalid JSON body')
                json_body = parsed
                if endpoint == 'getTranscodeDecision':
                    client_info = parsed
            else:
                if length > 16384:
                    raise Denied(400, 'Request too long')
                if encoding != 'application/x-www-form-urlencoded':
                    raise Denied(400, 'Form encoding required')
                raw = handler.rfile.read(length)
                form = parse_qs(raw.decode(), keep_blank_values=True, max_num_fields=60)
                if set(form) & set(query):
                    raise Denied(400, 'Duplicate parameter')
                query.update(form)
        # Subsonic repeats `id` / `songId` for multi-item operations (star, scrobble, queue),
        # and the playlist write parameters are repeatable by definition.
        repeated = {'id', 'songId', 'albumId', 'artistId', 'songIdToAdd', 'songIndexToRemove'}
        if any(len(v) != 1 for k, v in query.items() if k not in repeated):
            raise Denied(400, 'Duplicate parameter')
        params = {k: v[0] for k, v in query.items()}
        multi = {k: v for k, v in query.items() if len(v) > 1}
        if params.get('f', 'xml') not in ('xml', 'json'):
            raise Denied(400, 'Unsupported response format')
        if endpoint == 'getTranscodeDecision' and handler.command != 'POST':
            raise Denied(400, 'getTranscodeDecision requires POST with a JSON client profile')
        if endpoint == 'uploadHardlyImport' and handler.command != 'POST':
            raise Denied(400, 'uploadHardlyImport requires POST with a JSON file body')
        schema(store, security)
        with store.lock:
            device = store.conn.execute('''SELECT d.*,m.role FROM listening_devices d JOIN members m ON m.id=d.member_id
              WHERE d.id=?''', (params.get('u', ''),)).fetchone()
            password = params.get('p', '')
            if password.startswith('enc:'):
                password = bytes.fromhex(password[4:]).decode()
            authorised = False
            if device and password:
                authorised = hmac.compare_digest(
                    device['digest'], hashlib.sha256(password.encode()).hexdigest())
            if not authorised:
                # Subsonic token auth: t = md5(password + s). Only a device that kept its
                # secret in `token_secret` can answer that; older rows stay password-only.
                token, salt = params.get('t', ''), params.get('s', '')
                secret = device['token_secret'] if device else None
                if token and salt and secret:
                    try:
                        expected = hashlib.md5(bytes.fromhex(secret) + salt.encode()).hexdigest()
                    except ValueError:
                        expected = ''
                    authorised = hmac.compare_digest(expected, token.lower())
            if (not device or device['revoked'] or device['role'] not in ('member', 'admin')
                    or not authorised):
                # Only failed credentials spend this shared IP budget. Charging every
                # successful cover/stream here silently capped all devices at 300/min.
                security.limit(security.client_ip(handler), 'device-auth', 300)
                raise Denied(401, 'Invalid device credentials')
            uid = device['member_id']
            if endpoint in DEVICE_ASSET_ENDPOINTS:
                security.limit(device['id'], 'device-assets', DEVICE_ASSET_BUDGET)
            else:
                security.limit(device['id'], 'device-requests', DEVICE_REQUEST_BUDGET)
            # The website's member-only community feed, through the same authenticated
            # device boundary as the catalogue. No browser session or public read is needed.
            if endpoint == 'getHardlyActivity':
                from social import service as social_service
                limit = int(params.get('limit', 80))
                if not 1 <= limit <= 200:
                    raise Denied(400, 'Invalid activity limit')
                envelope(handler, params, {
                    'hardlyActivity': {'entry': social_service.feed(
                        store, limit, viewer=uid,
                        include_shares=params.get('version') == '2')}})
                return
            if endpoint in ('createHardlyShare', 'getHardlyShare', 'voteHardlyShare',
                            'commentHardlyShare', 'likeHardlyShareComment'):
                from social import service as social_service
                member = {'id': uid, 'role': device['role']}

                def whole(name, message):
                    try:
                        return int(params.get(name))
                    except (TypeError, ValueError):
                        raise Denied(400, message)

                def share_answer(payload):
                    envelope(handler, params, {'hardlyShare': payload})

                if endpoint == 'createHardlyShare':
                    security.limit(device['id'], 'device-social', 30)
                    share = social_service.share(
                        store, uid, whole('id', 'Positive track_id required'))
                    summary = social_service.summary(store, 'share', str(share['id']), member)
                    share_answer({'id': share['id'], 'ts': share['ts'],
                                  'pinned_until': share['pinned_until'],
                                  'track': share['track'], 'summary': summary})
                    return
                share_id = whole('id', 'Invalid share identifier')
                if endpoint == 'getHardlyShare':
                    after = params.get('after')
                    after = 0 if after in (None, '') else whole(
                        'after', 'Invalid pagination cursor')
                    if after < 0:
                        raise Denied(400, 'Invalid pagination cursor')
                    page = social_service.comments(store, 'share', str(share_id), member,
                                                   after)
                    summary = {key: page[key] for key in ('score', 'up', 'down', 'vote',
                                                          'comments', 'voters')}
                    share_answer({'id': share_id, 'summary': summary, 'items': page['items'],
                                  'next_after': page['next_after']})
                    return
                if endpoint == 'voteHardlyShare':
                    security.limit(device['id'], 'device-social', 30)
                    try:
                        value = int(params.get('value'))
                    except (TypeError, ValueError):
                        raise Denied(400, 'Vote must be -1, 0 or 1')
                    summary = social_service.vote(store, 'share', str(share_id), member, value)
                    share_answer({'id': share_id, 'summary': summary})
                    return
                if endpoint == 'commentHardlyShare':
                    security.limit(device['id'], 'device-social', 30)
                    comment_id = params.get('commentId')
                    comment_id = None if comment_id in (None, '') else whole(
                        'commentId', 'Invalid comment identifier')
                    delete = str(params.get('delete', '')).lower() in ('true', '1')
                    summary = social_service.comment(store, 'share', str(share_id), member,
                                                     body=params.get('body'),
                                                     comment_id=comment_id, delete=delete)
                    share_answer({'id': share_id, 'summary': summary})
                    return
                security.limit(device['id'], 'device-social', 30)
                comment_id = whole('commentId', 'Comment id required')
                summary = social_service.like(store, 'share', str(share_id), member,
                                              comment_id)
                share_answer({'id': share_id, 'summary': summary})
                return
            if endpoint == 'getHardlyMemberProfile':
                from social import service as social_service
                import stats
                target = params.get('id', '')
                period = params.get('period', 'week')
                if not target or len(target) > 64:
                    raise Denied(404, 'Unknown member')
                if period not in stats.PERIODS:
                    raise Denied(400, 'Invalid listening period')
                profile = social_service.profile(store, target, viewer=uid)
                if profile is None:
                    raise Denied(404, 'Unknown member')
                if period != 'week':
                    profile['stats'] = stats.summary(store, target, period, viewer=uid)
                if profile['stats'] is not None:
                    # The profile page shows a subset of the statistics response. In particular,
                    # the yearly playlist selector is outside the profile and years is a scalar
                    # array, which the Subsonic XML envelope cannot represent.
                    fields = ('period', 'totals', 'top_tracks', 'top_artists', 'top_albums',
                              'favourite_artist', 'day_histogram', 'streak', 'new_artists',
                              'busiest_day', 'empty')
                    profile['stats'] = {field: profile['stats'][field] for field in fields}
                envelope(handler, params, {'hardlyMemberProfile': profile})
                return
            if endpoint == 'getHardlyHistory':
                import stats
                history = stats.own_history(store, uid)
                envelope(handler, params, {'hardlyHistory': {'asOf': history['asOf'],
                                                             'entry': history['entries']}})
                return
            if endpoint == 'getHardlyIncognito':
                import incognito
                envelope(handler, params, {
                    'hardlyIncognito': {'incognito': incognito.get(store, uid)}})
                return
            if endpoint == 'setHardlyIncognito':
                import incognito
                raw = str(params.get('incognito', '')).strip().lower()
                if raw in ('true', '1'):
                    wanted = True
                elif raw in ('false', '0'):
                    wanted = False
                else:
                    raise Denied(400, 'incognito must be true or false')
                envelope(handler, params, {
                    'hardlyIncognito': {'incognito': incognito.set(store, uid, wanted)}})
                return
            if endpoint == 'uploadHardlyImport':
                if handler.command != 'POST' or json_body is None:
                    raise Denied(400, 'uploadHardlyImport requires POST with a JSON file body')
                from library import import_upload
                from httpd.runtime import queue as live_queue
                active_queue = live_queue()
                try:
                    result = import_upload.upload(
                        store, {'id': uid, 'role': device['role']},
                        json_body.get('name'), json_body.get('data'),
                        claim=lambda kind, target, member_id: security.claim(
                            store, kind, target, member_id),
                        wake=active_queue.wake if active_queue is not None else None)
                except ValueError as error:
                    raise Denied(400, str(error))
                envelope(handler, params, {'hardlyImport': result})
                return
            import subsonic
            import nowplaying
            tracks = catalog(store, uid)
            try:
                import genres
                genres.annotate(store, tracks)
            except Exception:
                pass
            import subsonic as _subsonic
            _subsonic.schema(store)
            starred = service.starred(store, uid)
            ratings = service.ratings(store, uid)
            bookmarks = service.bookmarks(store, uid)
            songs, albums, artists, artwork = [], {}, {}, {}
            for t in tracks:
                t['albumId'] = key('al_', t.get('artist_name') or '', t.get('album') or '')
                t['artistId'] = key('ar_', t.get('artist_name') or '')
                s = subsonic.song(t, starred, ratings, bookmarks)
                songs.append(s)
                a = albums.setdefault(s['albumId'], {'id': s['albumId'], 'name': s['album'] or 'Unknown album',
                                                     'artist': s['artist'], 'artistId': s['artistId'],
                                                     'songCount': 0, 'duration': 0, 'created': s['created'],
                                                     'coverArt': s['albumId']})
                # Only the member's visible songs determine the first album date.
                a['created'] = min(a['created'], s['created'])
                a['songCount'] += 1
                a['duration'] += s['duration']
                if t.get('artwork') and s['albumId'] not in artwork:
                    artwork[s['albumId']] = t['artwork']
                artists.setdefault(s['artistId'], {'id': s['artistId'], 'name': s['artist'],
                                                   'albumCount': 0, 'coverArt': s['artistId']})
            for a in albums.values():
                artists[a['artistId']]['albumCount'] += 1
            # Artist pictures, in the site's own order: the stored picture first, then that
            # artist's first album cover (`web/js/library.js` — `artistArt[key] || art`).
            # A Subsonic client asks for an artist's `coverArt`, which is the artist id, so
            # the picture is filed under that id for `getCoverArt` to find.
            from library import artist_art
            stored_art = store.artist_art_map()
            for artist_id, artist in artists.items():
                pictured = stored_art.get(artist_art.name_key(artist['name']), '')
                if not pictured:
                    pictured = next((artwork[a['id']] for a in albums.values()
                                     if a['artistId'] == artist_id and a['id'] in artwork), '')
                if pictured:
                    artwork[artist_id] = pictured
            import preferences
            preferences.schema(store)
            playlists = service.playlists(store, uid, include_added=True)
            links = service.playlist_tracks(store, uid)
            favorites = service.favorites(store, uid)
            playlists.append({'id': preferences.FAVORITES_ID, 'title': 'Favorites'})
        def find(rows):
            result = next((r for r in rows if str(r['id']) == params.get('id', '')), None)
            if result is None:
                raise Denied(404, 'Not found')
            return dict(result)
        def page(rows, count='size', offset='offset', default=20):
            n, start_at = int(params.get(count, default)), int(params.get(offset, 0))
            if not 0 <= n <= 500 or not 0 <= start_at <= 1000000:
                raise Denied(400, 'Invalid pagination')
            return rows[start_at:start_at + n]
        def playlist(row, entries):
            by_id = {s['id']: s for s in entries}
            chosen = ([by_id[str(t['id'])] for t in favorites if str(t['id']) in by_id]
                      if row['id'] == preferences.FAVORITES_ID else
                      [by_id[str(link['track_id'])] for link in links
                       if link['playlist_id'] == row['id'] and str(link['track_id']) in by_id])
            return ({**subsonic.playlist_metadata(row, row.get('added')),
                     'songCount': len(chosen), 'duration': sum(s['duration'] for s in chosen)}, chosen)
        if endpoint in ('stream', 'download'):
            selected = find(tracks)
            if not playback.available(store, selected['id']):
                raise Denied(404, 'Media unavailable')
            # A `format` on a plain stream is the client asking for a re-encode: classic
            # Subsonic clients never call the decision endpoint. `download` always hands over
            # the stored file — a download is the file, not a rendition of it.
            wanted = params.get('format', '') if endpoint == 'stream' else ''
            if wanted.lower() in ('raw', 'original'):
                wanted = ''
            ceiling = params.get('maxBitRate', '0')
            target = subsonic.transcode_target(None, wanted, ceiling) if wanted else None
            if wanted and target is None:
                raise Denied(430, 'This server cannot encode %s' % wanted)
            if target and subsonic.should_encode(selected, target, ceiling):
                encoded = subsonic.encode(store, selected['id'], target)
                if encoded is None:
                    raise Denied(404, 'Media unavailable')
                handler.stream_path(encoded, subsonic.MUSIC_TYPES.get(target['suffix'], 'audio/mpeg'))
                return
            handler.stream_audio(selected['id'])
            return
        if endpoint == 'streamPodcastEpisode':
            # Only a kept copy is served here: the original enclosure is already handed to
            # the client as `streamUrl`, so the reason to ask this server is that it holds it.
            import podcasts
            held, kind = podcasts.held_file(store, uid, params.get('id', ''))
            handler.stream_path(held, kind)
            return
        if endpoint == 'getTranscodeStream':
            # Two kinds of decision lead here: direct play, which serves the stored file byte
            # for byte, and a re-encode, which is produced on demand and then served with the
            # same Range rules. Range seeking is the player's job either way.
            if params.get('mediaType') != 'song':
                raise Denied(430, 'Only song media is served by this server')
            try:
                offset = int(params.get('offset') or 0)
            except ValueError:
                raise Denied(400, 'Invalid offset')
            if offset > 0:
                raise Denied(430, 'Seek with HTTP Range on the stream, not with an offset')
            resolved = subsonic.resolve_transcode_params(params.get('transcodeParams'), uid)
            if resolved is None or str(resolved[0]) != params.get('mediaId', ''):
                raise Denied(400, 'transcodeParams is unknown, expired, or for another track')
            track_id, target = resolved
            selected = next((dict(t) for t in tracks if t['id'] == track_id), None)
            if selected is None or not playback.available(store, track_id):
                raise Denied(404, 'Media unavailable')
            if target is None:
                handler.stream_audio(track_id)
                return
            encoded = subsonic.encode(store, track_id, target)
            if encoded is None:
                raise Denied(404, 'Media unavailable')
            handler.stream_path(encoded, subsonic.MUSIC_TYPES.get(target['suffix'], 'audio/mpeg'))
            return
        payload = subsonic.handle(endpoint, params, multi, {
            'store': store, 'uid': uid, 'username': params.get('u', ''), 'role': device['role'],
            'handler': handler, 'security': security, 'client': client_info,
            'tracks': tracks, 'songs': songs, 'albums': albums, 'artists': artists,
            'favorites': favorites, 'playlists': playlists, 'links': links, 'art': artwork,
            'find': find, 'page': page, 'playlist': playlist,
            'device_label': device['label'],
            'now': lambda: nowplaying.get(store, uid, viewer=uid),
            'lyrics': lambda track_id: lyrics_for(store, track_id)})
        if payload is not None:
            envelope(handler, params, payload)
    except Denied as exc:
        code = 40 if exc.code in (401, 403) else 70 if exc.code == 404 else 30 if exc.code == 430 else 10
        envelope(handler, params, error=(code, exc.message), retry_after=exc.retry_after)
    except (ValueError, UnicodeError):
        envelope(handler, params, error=(10, 'Invalid parameters'))
    except OSError:
        envelope(handler, params, error=(70, 'Media unavailable'))

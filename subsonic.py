"""The Subsonic / OpenSubsonic surface, scoped to one device's member.

`listening.rest()` authenticates the device, builds that member's catalogue and hands the
endpoint here. Everything that maps onto real app data is implemented; the subsystems this
app has no equivalent for (jukebox, sonic analysis, podcast downloads, user administration)
answer Subsonic error 30 with a plain message, never a silent lie. Chat is mapped onto the party
room's own timeline (HL-210), which is why it answers 30 only when the member is in no room.

Transcoding is answered as the OpenSubsonic extension #1 requires, and it is real: the
library keeps one canonical file per track, and a client that cannot play it as it is gets
the file encoded through ffmpeg to a format its own `transcodingProfiles` named (MP3 when the
client names none, which is the Subsonic baseline). `getTranscodeStream` serves those bytes
with Range support, from an encode cached by the source file's size and mtime. `hls` stays
unimplemented, because there is nothing to segment.
"""
from __future__ import annotations

import base64
import os
import random
import re
import secrets
import subprocess
import time

from paths import ARTIST_ART_DIR, CACHE_DIR
from security import Denied

#: Encodes produced for clients that cannot play the stored file. Bounded and pruned by
#: `_trim`; tests point this at a temporary directory.
CACHE = CACHE_DIR / 'transcode'

BLANK_PNG = base64.b64decode(
    b'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==')

#: Where the server's own artist pictures live, as the site writes them
#: (`httpd/get.py` answers this route to a signed-in browser only).
LOCAL_ART_PREFIX = '/api/artist/art/'


def embedded_cover(store, tracks, identity, direct=None):
    """The bytes of a cover kept in the store (`tracks.art_hash`), as a last resort.

    `getCoverArt` is asked by track id and by an album's id (`song.coverArt`). A row whose
    provider URL is missing or dead still has its picture in the files themselves, and the
    album answers with the first song whose cover has already been extracted. Rows already
    checked with no digest are skipped rather than re-probed.
    """
    if store is None:
        return None
    if direct is not None and str(direct.get('id')) == identity:
        candidates = [direct]
    else:
        candidates = [t for t in tracks if str(t.get('albumId') or '') == identity]
        candidates.sort(key=lambda t: 0 if t.get('art_hash') else 1)
    for track in candidates:
        if not track.get('art_hash') and track.get('art_checked'):
            continue
        value = str(track.get('id', ''))
        if not value.isdigit():
            continue
        try:
            from library import artwork
            image = artwork.for_track(store, int(value))
            if image is None or not image.is_file():
                continue
            return image.read_bytes()
        except (OSError, ValueError):
            continue
    return None


def local_art(url):
    """The bytes of a picture this server stores itself, or `None` for anything else.

    A stored artist picture has two shapes: a provider URL (SoundCloud, Apple Music) that a
    client can redirect to, and `/api/artist/art/<digest>`, which is a file in
    `ARTIST_ART_DIR` behind a route that requires a browser session. A Subsonic client has
    no cookie, so those bytes are handed over here instead of redirecting it at a door it
    cannot open.
    """
    if not str(url or '').startswith(LOCAL_ART_PREFIX):
        return None
    digest = url[len(LOCAL_ART_PREFIX):]
    if not re.fullmatch(r'[a-f0-9]{24}', digest or ''):
        return None
    for suffix, ctype in (('png', 'image/png'), ('jpg', 'image/jpeg'), ('jpeg', 'image/jpeg'),
                          ('gif', 'image/gif'), ('webp', 'image/webp')):
        target = ARTIST_ART_DIR / ('%s.%s' % (digest, suffix))
        if target.is_file():
            return target.read_bytes(), ctype
    return None

MUSIC_TYPES = {'mp3': 'audio/mpeg', 'm4a': 'audio/mp4', 'aac': 'audio/aac', 'flac': 'audio/flac',
               'ogg': 'audio/ogg', 'opus': 'audio/ogg', 'wav': 'audio/wav', 'aiff': 'audio/aiff',
               'aif': 'audio/aiff', 'wma': 'audio/x-ms-wma', 'alac': 'audio/mp4', 'webm': 'audio/webm'}

#: What a client is told before it asks for anything. One place, so the envelope, the
#: extension list and `/api/v1/capabilities` cannot describe different servers.
PROTOCOL_VERSION = '1.16.1'
SERVER_VERSION = 'scoped-1'
SERVER_TYPE = 'HardlyListening'
EXTENSIONS = [{'name': 'formPost', 'versions': [1]},
              {'name': 'songLyrics', 'versions': [1]},
              {'name': 'transcoding', 'versions': [1]},
              {'name': 'hardlyActivity', 'versions': [1]},
              {'name': 'hardlyHistory', 'versions': [1]},
              {'name': 'hardlyIncognito', 'versions': [1]},
              {'name': 'hardlyImport', 'versions': [1]},
              {'name': 'hardlyShare', 'versions': [1]}]


def extensions():
    from library import concerts
    return EXTENSIONS + ([{'name': 'hardlyConcerts', 'versions': [1]}] if concerts.available() else [])

NOT_IMPLEMENTED = {
    'hls',
    'getVideos', 'getVideoInfo', 'getCaptions',
    'changePassword', 'createUser', 'updateUser', 'deleteUser', 'tokenInfo',
}

#: How many songs a similarity answer carries when the client does not say.
SIMILAR_DEFAULT = 20
SIMILAR_MAX = 100


def schema(store):
    """Kept as the name the Subsonic entry point calls; the tables belong to the library."""
    from library import service
    service.schema(store)


def iso(seconds):
    value = float(seconds or 0)
    if value <= 0:
        return '1970-01-01T00:00:00.000Z'
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(value))


def playlist_metadata(row, added):
    # Subsonic requires both dates. The catalogue stores only creation time.
    # Use the existing epoch fallback for virtual playlists without a stored row.
    created = iso(added)
    return {'id': str(row['id']), 'name': row['title'], 'public': False,
            'created': created, 'changed': created}


def genre_of(track):
    tags = track.get('genres')
    if isinstance(tags, list) and tags:
        return tags[0]
    return track.get('genre') or ''


def song(t, starred=(), ratings=None, bookmarks=None):
    path = t.get('file') or ''
    name = path.rsplit('/', 1)[-1]
    suffix = name.rsplit('.', 1)[-1].lower() if '.' in name else 'mp3'
    album_id = str(t.get('albumId') or '')
    track_id = int(t['id'])
    data = {
        'id': str(track_id), 'parent': album_id, 'isDir': False, 'title': t.get('title') or '',
        'album': t.get('album') or '', 'artist': t.get('artist_name') or '',
        'albumArtist': t.get('artist_name') or '',
        'artistId': t.get('artistId') or '', 'albumId': album_id,
        'coverArt': album_id, 'duration': int(t.get('duration') or 0),
        'track': int(t.get('track_number') or 0), 'discNumber': int(t.get('disc') or 0),
        'suffix': suffix, 'contentType': MUSIC_TYPES.get(suffix, 'audio/mpeg'),
        'size': int(t.get('size') or 0), 'created': iso(t.get('added')),
        'type': 'music', 'bpm': int(t.get('bpm') or 0), 'genre': genre_of(t),
    }
    if track_id in starred:
        data['starred'] = iso(t.get('added'))
    if ratings and track_id in ratings:
        data['userRating'] = ratings[track_id]
    if bookmarks and track_id in bookmarks:
        data['bookmarkPosition'] = int(bookmarks[track_id])
    return data


# ---- transcoding extension (OpenSubsonic #1) -------------------------------
# One entry per stored suffix: the container a client would name, and every codec the file
# may contain. `.m4a` is the only ambiguous one — aac is what provider downloads produce,
# alac is possible — and either is accepted, because refusing every m4a for an unprovable
# codec would be worse than the rare wrong guess.
STREAM_FORMATS = {
    'mp3': ('mp3', ('mp3',)),
    'm4a': ('mp4', ('aac', 'alac')),
    'mp4': ('mp4', ('aac', 'alac')),
    'aac': ('aac', ('aac',)),
    'flac': ('flac', ('flac',)),
    'ogg': ('ogg', ('vorbis', 'opus')),
    'opus': ('ogg', ('opus',)),
    'webm': ('webm', ('opus', 'vorbis')),
    'wav': ('wav', ('pcm', 'wav')),
    'aiff': ('aiff', ('pcm', 'aiff')),
    'aif': ('aiff', ('pcm', 'aiff')),
    'wma': ('asf', ('wmav2', 'wma')),
}

# Clients name the same container differently, especially for Opus: the file is an Ogg
# container but a player's direct-play list often says "opus", and an mp4 audio file is
# "m4a" to some. A refusal on the name alone would be wrong, so aliases match together.
CONTAINER_ALIASES = {
    'mp4': {'mp4', 'm4a', 'm4b'},
    'ogg': {'ogg', 'opus'},
    'asf': {'asf', 'wma'},
    'aiff': {'aiff', 'aif'},
}

#: What this server can actually encode, keyed by the codec a client names. MP3 is the
#: Subsonic baseline every client plays; Opus and AAC are here because modern clients ask for
#: them. `container` is what a ClientInfo profile calls it, `suffix` what the cache file gets.
TRANSCODE_TARGETS = {
    'mp3': {'suffix': 'mp3', 'container': 'mp3', 'codec': 'mp3', 'encoder': 'libmp3lame', 'bitrate': 192},
    'opus': {'suffix': 'ogg', 'container': 'ogg', 'codec': 'opus', 'encoder': 'libopus', 'bitrate': 160},
    'aac': {'suffix': 'm4a', 'container': 'mp4', 'codec': 'aac', 'encoder': 'aac', 'bitrate': 192},
}
DEFAULT_TRANSCODE = 'mp3'
#: A client's `format` on a plain stream is the file suffix; map the ones that differ.
_FORMAT_CODECS = {'mp3': 'mp3', 'ogg': 'opus', 'opus': 'opus', 'm4a': 'aac', 'mp4': 'aac', 'aac': 'aac'}
TRANSCODE_TIMEOUT = 90
TRANSCODE_CACHE_FILES = 400
TRANSCODE_CACHE_AGE = 7 * 24 * 3600

TRANSCODE_TTL = 30 * 60
_TRANSCODE_PARAMS = {}


def _int(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _capped(target, limit):
    """A target with its bitrate lowered to what the client allows, never raised."""
    result = dict(target)
    if limit and 0 < int(limit) < result['bitrate']:
        result['bitrate'] = int(limit)
    return result


def transcode_target(client, requested='', max_bitrate=0):
    """What this server would encode for a client, or None when it cannot honour it.

    `requested` is a `format` on a plain stream call; `max_bitrate` is its kbps. Otherwise the
    client's own `transcodingProfiles` are consulted in order. No list at all means an older
    client that expects the Subsonic default, MP3. A list that names only formats this server
    cannot encode is an honest refusal: handing back audio the client said it cannot play is
    worse than a stated reason.
    """
    client = client if isinstance(client, dict) else {}
    limit = _int(max_bitrate) or (_int(client.get('maxAudioBitrate')) // 1000)
    wanted = str(requested or '').strip().lower()
    if wanted and wanted not in ('raw', 'original'):
        codec = _FORMAT_CODECS.get(wanted, wanted)
        target = TRANSCODE_TARGETS.get(codec)
        return _capped(target, limit) if target else None
    profiles = [p for p in (client.get('transcodingProfiles') or []) if isinstance(p, dict)]
    if not profiles:
        return _capped(TRANSCODE_TARGETS[DEFAULT_TRANSCODE], limit)
    for profile in profiles:
        if str(profile.get('protocol') or 'http').lower() not in ('', 'http'):
            continue
        codec = str(profile.get('audioCodec') or '').lower()
        container = str(profile.get('container') or '').lower()
        target = TRANSCODE_TARGETS.get(codec)
        if target is None and container in ('mp4', 'm4a'):
            target = TRANSCODE_TARGETS['aac']           # a profile names the container only
        if target is not None:
            own = _int(profile.get('maxAudioBitrate')) // 1000
            return _capped(target, own or limit)
    return None


def should_encode(track, target, max_bitrate=0):
    """Whether the stored file has to be re-encoded to satisfy this target.

    Same suffix and no bitrate ceiling is the stored file verbatim; a client asking for a
    lower bitrate than the file carries still wants a re-encode.
    """
    path = track.get('file') or ''
    suffix = path.rsplit('.', 1)[-1].lower() if '.' in path else ''
    if suffix != target['suffix']:
        return True
    stored = stored_format(track)[3] // 1000
    return bool(_int(max_bitrate)) and stored > _int(max_bitrate)


def issue_transcode_params(uid, track_id, target=None):
    """An opaque token tying a decision to one member, one track and one target format.

    Kept in memory for half an hour, which the extension explicitly allows. A restart
    invalidates outstanding decisions; the client simply asks again. `target` is None for a
    direct-play decision, meaning the stream is the stored bytes.
    """
    now = time.time()
    if len(_TRANSCODE_PARAMS) > 1000:
        for token in [t for t, entry in _TRANSCODE_PARAMS.items() if entry[3] < now]:
            _TRANSCODE_PARAMS.pop(token, None)
    token = secrets.token_urlsafe(24)
    _TRANSCODE_PARAMS[token] = (uid, int(track_id), target, now + TRANSCODE_TTL)
    return token


def resolve_transcode_params(token, uid):
    """(track id, target) a token was issued for, or None when it is unknown, expired or
    another member's."""
    entry = _TRANSCODE_PARAMS.get(str(token or ''))
    if not entry:
        return None
    owner, track_id, target, expiry = entry
    if expiry < time.time() or owner != uid:
        return None
    return track_id, target


def _cache_folder():
    folder = CACHE
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _trim(folder):
    """Keep the cache bounded: stale encodes go first, then the oldest past the ceiling."""
    try:
        files = sorted(folder.glob('*'), key=lambda path: path.stat().st_mtime)
    except OSError:
        return
    cutoff = time.time() - TRANSCODE_CACHE_AGE
    for index, path in enumerate(files):
        try:
            stale = path.stat().st_mtime < cutoff
        except OSError:
            continue
        if stale or len(files) - index > TRANSCODE_CACHE_FILES:
            try:
                path.unlink()
            except OSError:
                pass


def encode(store, track_id, target):
    """The transcoded file for one track and one target, or None when ffmpeg could not.

    Cached by the source file's size and mtime, so seeking through an album does not
    re-encode the same song on every Range request, and a replaced file is not served from
    the old encode.

    A track whose canonical file is gone is not refused: the object is materialised into the
    delivery workspace for the length of the encode and released afterwards, which is the same
    answer the client would get if the file were still here.
    """
    from library import playback, storage
    source = playback.resolve(store, int(track_id))
    under = None
    key = ''
    if source is None:
        try:
            track = store.track_by_id(int(track_id))
            key = storage.key_for(store, (track or {}).get('file') or '')
            under = storage.materialize(store, key)
        except (storage.StorageError, OSError):
            return None
        source = under
    # A workspace copy is written fresh every time, so its mtime is not a version: the digest the
    # upload recorded is, and without one the cache key falls back to mtime and size.
    stamp = storage.recorded_object(store, key)[1] if under is not None else ''
    try:
        return _encode_file(store, track_id, source, target, stamp)
    finally:
        if under is not None:
            storage.release(under)


def _encode_file(store, track_id, source, target, stamp=''):
    try:
        stat = source.stat()
    except OSError:
        return None
    folder = _cache_folder()
    signature = stamp or f"{int(stat.st_mtime)}-{stat.st_size}"
    key = (f"{int(track_id)}-{signature}"
           f"-{target['codec']}-{target['bitrate']}k")
    output = folder / f"{key}.{target['suffix']}"
    if output.is_file() and output.stat().st_size > 0:
        return output
    temp = output.with_name(f"{output.stem}.part.{target['suffix']}")
    command = ['ffmpeg', '-v', 'error', '-y', '-i', str(source), '-map', '0:a:0', '-vn',
               '-c:a', target['encoder'], '-b:a', f"{target['bitrate']}k"]
    if target['codec'] == 'opus':
        command += ['-vbr', 'on']
    if target['suffix'] == 'm4a':
        command += ['-movflags', '+faststart']
    command.append(str(temp))
    try:
        done = subprocess.run(command, capture_output=True, timeout=TRANSCODE_TIMEOUT)
    except (OSError, subprocess.SubprocessError):
        temp.unlink(missing_ok=True)
        return None
    if done.returncode != 0:
        temp.unlink(missing_ok=True)
        return None
    try:
        if temp.stat().st_size == 0:
            temp.unlink(missing_ok=True)
            return None
        os.replace(temp, output)
    except OSError:
        temp.unlink(missing_ok=True)
        return None
    _trim(folder)
    return output


def transcode_decision(track, client, uid):
    playable, reasons = can_direct_play(track, client)
    decision = {'canDirectPlay': playable, 'canTranscode': False,
                'sourceStream': stream_details(track)}
    if reasons:
        decision['transcodeReason'] = reasons
    if playable:
        decision['transcodeParams'] = issue_transcode_params(uid, track['id'])
        return {'transcodeDecision': decision}
    target = transcode_target(client)
    if target is None:
        decision['errorReason'] = ('This server cannot encode a profile the client offers, '
                                   'and none of its direct-play profiles accept the stored file.')
        return {'transcodeDecision': decision}
    decision['canTranscode'] = True
    decision['transcodeParams'] = issue_transcode_params(uid, track['id'], target)
    return {'transcodeDecision': decision}


def stored_format(track):
    """(suffix, container, accepted codecs, average bitrate) for the file on disk.

    Channel count and sample rate are not probed: the catalogue stores no such columns and
    a probe per decision is not worth a subprocess, so they are left out rather than
    guessed.
    """
    path = track.get('file') or ''
    suffix = path.rsplit('.', 1)[-1].lower() if '.' in path else 'mp3'
    container, codecs = STREAM_FORMATS.get(suffix, (suffix, (suffix,)))
    size, seconds = _int(track.get('size')), float(track.get('duration') or 0)
    bitrate = int(round(size * 8 / seconds)) if size > 0 and seconds > 0 else 0
    return suffix, container, codecs, bitrate


def stream_details(track):
    _, container, codecs, bitrate = stored_format(track)
    details = {'protocol': 'http', 'container': container, 'codec': codecs[0]}
    if bitrate:
        details['audioBitrate'] = bitrate
    return details


def _limitations_met(limitations, bitrate):
    """A required limitation must be provable from the stored file; an optional one is a
    preference and is ignored. Only the average bitrate is known, so a required channel,
    sample-rate or bit-depth limitation cannot be confirmed and fails the profile."""
    for limit in limitations:
        if not isinstance(limit, dict) or not limit.get('required'):
            continue
        if limit.get('name') != 'audioBitrate' or not bitrate:
            return False
        values = limit.get('values') or []
        target = _int(values[0]) if isinstance(values, list) and values else 0
        if not target:
            return False
        comparison = str(limit.get('comparison') or '')
        if comparison == 'LessThanEqual' and bitrate > target:
            return False
        if comparison == 'GreaterThanEqual' and bitrate < target:
            return False
        if comparison == 'Equals' and bitrate != target:
            return False
        if comparison == 'NotEquals' and bitrate == target:
            return False
        if comparison not in ('LessThanEqual', 'GreaterThanEqual', 'Equals', 'NotEquals'):
            return False
    return True


def can_direct_play(track, client):
    """(playable, reasons) for one ClientInfo payload against the stored file.

    Reasons carry one entry per direct-play profile that was refused, as the spec asks.
    """
    if not isinstance(client, dict):
        return False, ['NoClientInfo']
    _, container, codecs, bitrate = stored_format(track)
    profiles = [p for p in (client.get('directPlayProfiles') or []) if isinstance(p, dict)]
    if not profiles:
        return False, ['NoDirectPlayProfile']
    max_bitrate = _int(client.get('maxAudioBitrate'))
    limits = []
    for profile in client.get('codecProfiles') or []:
        if isinstance(profile, dict) and str(profile.get('name') or '').lower() in codecs:
            limits.extend(profile.get('limitations') or [])
    reasons = []
    for index, profile in enumerate(profiles, 1):
        containers = {str(c).lower() for c in profile.get('containers') or []}
        accepted = {str(c).lower() for c in profile.get('audioCodecs') or []}
        protocols = {str(p).lower() for p in profile.get('protocols') or []}
        channels = _int(profile.get('maxAudioChannels'))
        names = {container.lower()} | CONTAINER_ALIASES.get(container.lower(), set())
        if containers and not (containers & names):
            reasons.append('Profile%dContainerNotSupported' % index)
        elif accepted and not (accepted & set(codecs)):
            reasons.append('Profile%dAudioCodecNotSupported' % index)
        elif protocols and 'http' not in protocols:
            reasons.append('Profile%dProtocolNotSupported' % index)
        elif channels and channels < 2:
            # A mono-only sink cannot be confirmed without probing the file.
            reasons.append('Profile%dAudioChannelsUnknown' % index)
        elif max_bitrate and bitrate > max_bitrate:
            reasons.append('Profile%dAudioBitrateTooHigh' % index)
        elif not _limitations_met(limits, bitrate):
            reasons.append('Profile%dCodecLimitationNotMet' % index)
        else:
            return True, []
    return False, reasons


def handle(endpoint, params, multi, ctx):
    """Return a payload dict; write and return None when the response is bytes or a redirect."""
    store, uid, handler = ctx['store'], ctx['uid'], ctx['handler']
    songs, albums, artists, tracks = ctx['songs'], ctx['albums'], ctx['artists'], ctx['tracks']
    page, find, playlist_of = ctx['page'], ctx['find'], ctx['playlist']
    identity = params.get('id', '')
    if endpoint == 'getHardlyConcerts':
        from library import concerts
        ctx['security'].limit(uid, 'concerts', 20)
        return {'hardlyConcerts': concerts.for_listener(
            params.get('mode', 'library'), params.get('artist', ''), params.get('location', ''), tracks)}
    schema(store)
    import podcasts
    import radio
    radio.schema(store)
    podcasts.schema(store)

    def ids_of(key):
        return multi.get(key) or ([params[key]] if params.get(key) else [])

    def track_ids_of(key):
        """Canonical track ids from a repeatable song parameter, refusing what is not one."""
        chosen = []
        for raw in ids_of(key):
            try:
                chosen.append(int(raw))
            except ValueError:
                raise Denied(404, 'No such song')
        return chosen

    def playlist_summary(row):
        """One canonical playlist row in the shape `getPlaylists` already answers with.

        The durations are summed from the tracks table, not from this request's catalogue
        snapshot: the snapshot was built before this write, so a song added by this very call is
        missing from it and the answer would report a duration the playlist does not have.
        """
        chosen = row['track_ids']
        total = 0
        with store.lock:
            for start in range(0, len(chosen), 500):
                batch = chosen[start:start + 500]
                total += store.conn.execute(
                    'SELECT COALESCE(SUM(duration),0) FROM tracks WHERE id IN ('
                    + ','.join('?' for _ in batch) + ')', batch).fetchone()[0] or 0
            added = store.conn.execute('SELECT added FROM playlists WHERE id=?', (row['id'],)).fetchone()[0]
        return {**playlist_metadata(row, added), 'songCount': len(chosen), 'duration': int(total)}

    # The catalogue questions belong to the library service, so this surface and the web
    # API cannot drift apart about what a member has starred or how often they played it.
    from library import service
    starred = service.starred(store, uid)
    ratings = service.ratings(store, uid)
    plays = service.plays(store, uid)
    album_added = service.album_added(store)

    # ---- core -------------------------------------------------------------
    if endpoint == 'ping':
        return {}
    if endpoint == 'getLicense':
        return {'license': {'valid': True}}
    if endpoint == 'getMusicFolders':
        return {'musicFolders': {'musicFolder': [{'id': 1, 'name': 'Saved music'}]}}
    if endpoint == 'getArtists':
        return {'artists': {'ignoredArticles': '', 'index': [{'name': 'Saved', 'artist': list(artists.values())}]}}
    if endpoint == 'getIndexes':
        return {'indexes': {'ignoredArticles': '', 'lastModified': int(time.time() * 1000),
                            'index': [{'name': 'Saved', 'artist': list(artists.values())}]}}
    if endpoint == 'getArtist':
        row = find(list(artists.values()))
        row['album'] = [a for a in albums.values() if a['artistId'] == identity]
        return {'artist': row}
    if endpoint == 'getAlbum':
        row = find(list(albums.values()))
        row['song'] = [s for s in songs if s['albumId'] == identity]
        return {'album': row}
    if endpoint == 'getSong':
        return {'song': find(songs)}
    if endpoint == 'getPlaylists':
        return {'playlists': {'playlist': [playlist_of(p, songs)[0] for p in ctx['playlists']]}}
    if endpoint == 'getPlaylist':
        row, entries = playlist_of(find(ctx['playlists']), songs)
        row['entry'] = entries
        return {'playlist': row}

    # ---- playlist writes ---------------------------------------------------
    # A playlist made from a client is the same playlist the web editor writes: the canonical
    # `playlists`/`playlist_tracks` rows behind `/api/playlists`, then saved into this member's
    # listening scope, which is the set `getPlaylists` above lists. Writing anywhere else would
    # give a phone a private list the web app never shows.
    if endpoint in ('createPlaylist', 'updatePlaylist'):
        from library import playlists as library_playlists
        from library import saves as library_saves
        import activity

    if endpoint == 'createPlaylist':
        result = library_playlists.write(store, uid, None,
                                         library_playlists.title(params.get('name', '')),
                                         track_ids_of('songId'))
        # Saving it is what puts it in this member's `getPlaylists`, and the snapshot is taken
        # now so a later catalogue addition cannot widen the member's copy.
        library_saves.set_saved(store, uid, 'playlist', result['playlist']['id'], True)
        activity.record(store, activity.KIND_PLAYLIST_NEW, member_id=uid,
                        playlist_id=result['playlist']['id'], detail=result['playlist']['title'])
        return {'playlist': playlist_summary(result['playlist'])}

    if endpoint == 'updatePlaylist':
        raw_pid = params.get('playlistId', '')
        if not raw_pid.isdigit():
            # A playlist this surface lists but does not own as a row — the Favorites set is
            # computed from the member's stars — is refused for what it is.
            if any(str(p['id']) == raw_pid for p in ctx['playlists']):
                raise Denied(403, 'That playlist is computed and cannot be edited')
            raise Denied(400, 'playlistId must be a playlist id')
        pid = int(raw_pid)
        rows = library_playlists.listing(store, uid, pid)
        if not rows:
            raise Denied(404, 'No such playlist')
        before = rows[0]['track_ids']
        # A playlist here is a title and a membership, not a comment. Accepting a comment and
        # dropping it would be a silent lie, so it is refused by name.
        if params.get('comment'):
            raise Denied(400, 'This server does not store playlist comments')
        dropped = set()
        for raw in ids_of('songIndexToRemove'):
            try:
                position = int(raw)
            except ValueError:
                raise Denied(400, 'songIndexToRemove must be a position in the playlist')
            if not 0 <= position < len(before):
                raise Denied(400, 'No song at that position')
            dropped.add(position)
        adds = track_ids_of('songIdToAdd')
        for track_id in adds:
            if track_id in before:
                raise Denied(400, 'That song is already in the playlist')
        membership = [t for i, t in enumerate(before) if i not in dropped] + adds
        name = library_playlists.title(params['name']) if params.get('name') else None
        if name is None and not dropped and not adds:
            raise Denied(400, 'Nothing to change')
        # `before` is the membership this caller just read, which is exactly what the canonical
        # writer's optimistic check wants: a concurrent edit is refused rather than overwritten.
        result = library_playlists.write(store, uid, pid, name, membership, before)
        # The member's snapshot is what `getPlaylist` served them a moment ago. An edit they
        # just made is not a catalogue addition, so it follows immediately instead of waiting
        # for them to save the playlist again.
        library_saves.resync_playlist(store, uid, pid)
        activity.record(store, activity.KIND_PLAYLIST_EDIT, member_id=uid, playlist_id=pid,
                        detail=name or result['playlist']['title'])
        return {'playlist': playlist_summary(result['playlist'])}
    if endpoint in ('search', 'search2', 'search3'):
        term = params.get('query', '').casefold()
        key = {'search': 'searchResult', 'search2': 'searchResult2', 'search3': 'searchResult3'}[endpoint]
        return {key: {
            'song': page([s for s in songs if term in s['title'].casefold()], 'songCount', 'songOffset'),
            'album': page([a for a in albums.values() if term in a['name'].casefold()], 'albumCount', 'albumOffset'),
            'artist': page([a for a in artists.values() if term in a['name'].casefold()], 'artistCount', 'artistOffset')}}

    # ---- transcoding extension (OpenSubsonic #1) --------------------------
    if endpoint == 'getTranscodeDecision':
        if params.get('mediaType') != 'song':
            raise Denied(430, 'This server only decides on song media')
        track = next((dict(t) for t in tracks if str(t.get('id')) == params.get('mediaId', '')), None)
        if track is None:
            raise Denied(404, 'Not found')
        return transcode_decision(track, ctx.get('client'), uid)

    # ---- artwork ----------------------------------------------------------
    if endpoint == 'getCoverArt':
        art = ctx['art'].get(identity)
        track = next((t for t in tracks if str(t.get('id')) == identity), None)
        if not art and track is not None:
            art = track.get('artwork')
        elif not art:
            found = next((s for s in songs if s['id'] == identity), None)
            if found is not None:
                art = ctx['art'].get(found['albumId'])
        # Covers extracted from the files themselves (`tracks.art_hash`) are served by this
        # server, so a row whose provider URL is missing or dead still answers real bytes —
        # and an album's id (`coverArt`) finds its first stored cover. Prefer the stored
        # copy when one exists; only probe the file when there is no provider URL to redirect.
        stored_track = next((t for t in tracks if str(t.get('albumId') or '') == identity
                             and t.get('art_hash')), None)
        prefer_embedded = bool(track and track.get('art_hash')) or stored_track is not None or not art
        embedded = embedded_cover(ctx.get('store'), tracks, identity, track) if prefer_embedded else None
        if embedded is not None:
            handler._send(200, embedded, 'image/jpeg')
            return None
        if art:
            stored = local_art(art)
            if stored is not None:
                handler._send(200, stored[0], stored[1])
                return None
            handler.send_response(302)
            handler.send_header('Location', art)
            handler.send_header('Cache-Control', 'public, max-age=86400')
            handler.send_header('Content-Length', '0')
            handler.end_headers()
            return None
        # An id that is not in this member's catalogue is a miss, not an empty image.
        known = (identity in albums or identity in artists
                 or any(s['id'] == identity for s in songs)
                 or any(str(t.get('id')) == identity for t in tracks))
        if not known:
            raise Denied(404, 'Not found')
        handler._send(200, BLANK_PNG, 'image/png')
        return None
    if endpoint == 'getAvatar':
        handler.send_response(302)
        handler.send_header('Location', '/icon-192.png')
        handler.send_header('Content-Length', '0')
        handler.end_headers()
        return None

    # ---- directories ------------------------------------------------------
    if endpoint == 'getMusicDirectory':
        if identity in ('', '1'):
            rows = [dict(a, isDir=True, title=a['name'], parent='1') for a in albums.values()]
            name = 'Saved music'
        elif identity in artists:
            rows = [dict(a, isDir=True, title=a['name'], parent=identity)
                    for a in albums.values() if a['artistId'] == identity]
            name = artists[identity]['name']
        elif identity in albums:
            rows = [dict(s, parent=identity) for s in songs if s['albumId'] == identity]
            name = albums[identity]['name']
        else:
            raise Denied(404, 'Not found')
        return {'directory': {'id': identity or '1', 'name': name, 'child': rows}}

    # ---- album lists ------------------------------------------------------
    if endpoint in ('getAlbumList', 'getAlbumList2'):
        sort = params.get('type', 'alphabeticalByName')
        rows = list(albums.values())
        wanted = params.get('genre', '').casefold()
        if wanted:
            keep = {s['albumId'] for s, t in zip(songs, tracks) if genre_of(t).casefold() == wanted}
            rows = [a for a in rows if a['id'] in keep]
        if sort == 'alphabeticalByName':
            rows.sort(key=lambda a: a['name'].casefold())
        elif sort == 'alphabeticalByArtist':
            rows.sort(key=lambda a: (a['artist'].casefold(), a['name'].casefold()))
        elif sort in ('newest', 'recent'):
            rows.sort(key=lambda a: album_added.get((a['artist'], a['name']), 0), reverse=True)
        elif sort == 'random':
            random.shuffle(rows)
        elif sort == 'frequent':
            def weight(album):
                return sum(plays.get(int(s['id']), (0, 0))[0] for s in songs if s['albumId'] == album['id'])
            rows.sort(key=weight, reverse=True)
        elif sort in ('highest', 'byYear'):
            rows.sort(key=lambda a: a['name'].casefold())
        elif sort == 'byGenre':
            if not wanted:
                raise Denied(400, 'genre is required for byGenre')
            rows.sort(key=lambda a: a['name'].casefold())
        else:
            raise Denied(400, 'Unsupported album list type')
        key = 'albumList2' if endpoint == 'getAlbumList2' else 'albumList'
        return {key: {'album': page(rows)}}

    # ---- genres -----------------------------------------------------------
    if endpoint in ('getGenres', 'getSongsByGenre'):
        counts = {}
        for track in tracks:
            tag = genre_of(track)
            if tag:
                counts[tag] = counts.get(tag, 0) + 1
        if endpoint == 'getGenres':
            return {'genres': {'genre': [{'songCount': n, 'albumCount': 0, 'value': tag}
                                         for tag, n in sorted(counts.items())]}}
        wanted = params.get('genre', '').casefold()
        rows = [s for s, t in zip(songs, tracks) if genre_of(t).casefold() == wanted]
        return {'songsByGenre': {'song': page(rows)}}
    if endpoint == 'getRandomSongs':
        pool = list(songs)
        random.shuffle(pool)
        try:
            size = max(1, min(int(params.get('size', 10)), 500))
        except ValueError:
            size = 10
        return {'randomSongs': {'song': pool[:size]}}

    # ---- stars, ratings, plays -------------------------------------------
    if endpoint in ('star', 'unstar'):
        handler.close_connection = True
        on = endpoint == 'star'
        for value in ids_of('id'):
            try:
                track_id = int(value)
            except ValueError:
                continue
            service.star(store, uid, track_id, on)
        for value in ids_of('albumId'):
            album = albums.get(value)
            if not album:
                continue
            service.like_album(store, uid, album.get('key') or value, on)
        return {}
    if endpoint in ('getStarred', 'getStarred2'):
        starred_songs = [s for s in songs if int(s['id']) in starred]
        album_ids = {s['albumId'] for s in starred_songs}
        artist_ids = {s['artistId'] for s in starred_songs}
        return {('starred2' if endpoint == 'getStarred2' else 'starred'): {
            'song': starred_songs,
            'album': [a for a in albums.values() if a['id'] in album_ids],
            'artist': [a for a in artists.values() if a['id'] in artist_ids]}}
    if endpoint == 'setRating':
        try:
            track_id = int(identity)
            rating = max(0, min(int(params.get('rating', 0)), 5))
        except ValueError:
            raise Denied(400, 'Invalid rating')
        service.rate(store, uid, track_id, rating)
        return {}
    if endpoint in ('scrobble', 'reportPlayback'):
        now = time.time()
        # `submission=false` is a "now playing" notification, not a finished play: the
        # totals below keep counting it (that is what getTopSongs/frequent read), but it
        # must not put a second dated row in the stats history.
        dated = str(params.get('submission', 'true')).lower() not in ('false', '0')
        import activity
        import incognito
        private = int(incognito.get(store, uid))
        for value in ids_of('id'):
            try:
                track_id = int(value)
            except ValueError:
                continue
            if not any(song['id'] == str(track_id) for song in songs):
                continue
            service.record_play(store, uid, track_id, when=now)
            if dated and activity.log_play(store, uid, track_id, 'subsonic', now,
                                           incognito=private):
                activity.record(store, activity.KIND_LISTEN, member_id=uid,
                                track_id=track_id, incognito=private)
        return {}
    if endpoint == 'getTopSongs':
        artist = params.get('artist', '').casefold()
        pool = [s for s in songs if s['artist'].casefold() == artist]
        pool.sort(key=lambda s: plays.get(int(s['id']), (0, 0))[0], reverse=True)
        return {'topSongs': {'song': page(pool)}}

    # ---- play queue -------------------------------------------------------
    if endpoint in ('savePlayQueue', 'savePlayQueueByIndex'):
        handler.close_connection = True
        queue = [int(v) for v in ids_of('id') if str(v).isdigit()]
        try:
            current = int(params.get('current') or (queue[0] if queue else 0) or 0)
            position = float(params.get('position') or 0) / 1000.0
        except ValueError:
            current, position = 0, 0.0
        import nowplaying
        nowplaying.put(store, uid, {'id': current or None, 'queue': queue, 'time': max(0.0, position)})
        return {}
    if endpoint in ('getPlayQueue', 'getPlayQueueByIndex'):
        import nowplaying
        state = nowplaying.get(store, uid, viewer=uid) or {}
        entry = [s for track_id in state.get('queue') or [] for s in songs if s['id'] == str(track_id)]
        current = next((s for s in songs if s['id'] == str(state.get('id') or '')), None)
        return {'playQueue': {'current': current['id'] if current else '',
                              'position': int(float(state.get('time') or 0) * 1000),
                              'username': uid, 'changed': iso(state.get('updated')),
                              'entry': entry}}

    if endpoint == 'getNowPlaying':
        # The position comes from the member's own saved state (`listening_now`), which the
        # web player writes as it plays: one row per member, so the most recent writer wins.
        # This surface only reports that state — nothing plays on the server — so `minutesAgo`
        # is the age of the last write and is reported rather than hidden. The player fields
        # name the device this request authenticated as, since that is this app's Subsonic
        # user. A track the member no longer has in scope is not described, rather than
        # named with fields the scope forbids.
        state = ctx.get('now')() or {}
        current = next((s for s in songs if s['id'] == str(state.get('id') or '')), None)
        entry = []
        if current is not None:
            updated = float(state.get('updated') or 0)
            item = dict(current)
            item.update({'username': ctx.get('username') or uid,
                         'minutesAgo': max(0, int((time.time() - updated) // 60)) if updated else 0,
                         'playerId': ctx.get('username') or uid,
                         'playerName': ctx.get('device_label') or 'HardlyListening',
                         'incognito': bool(state.get('incognito'))})
            entry.append(item)
        return {'nowPlaying': {'entry': entry}}

    # ---- bookmarks (Phase 1) ----------------------------------------------
    if endpoint == 'getBookmarks':
        out = []
        rows = service.bookmark_rows(store, uid)
        by_id = {s['id']: s for s in songs}
        for row in rows:
            entry = by_id.get(str(row['track_id']))
            if entry is None:
                continue                      # track left this member's catalogue
            out.append({'entry': entry, 'position': int(row['position_ms']),
                        'username': ctx.get('username') or uid,
                        'comment': row['comment'] or '', 'created': iso(row['created']),
                        'changed': iso(row['updated'])})
        return {'bookmarks': {'bookmark': out}}
    if endpoint == 'createBookmark':
        entry = find(songs)
        try:
            position = int(params.get('position') or 0)
        except ValueError:
            raise Denied(400, 'position must be milliseconds')
        if position < 0:
            raise Denied(400, 'position must not be negative')
        comment = params.get('comment', '')
        if not isinstance(comment, str) or len(comment) > 500:
            raise Denied(400, 'comment may be at most 500 characters')
        service.save_bookmark(store, uid, int(entry['id']), position, comment.strip())
        return {}
    if endpoint == 'deleteBookmark':
        try:
            track_id = int(identity)
        except ValueError:
            raise Denied(400, 'Invalid bookmark id')
        service.remove_bookmark(store, uid, track_id)
        return {}

    # ---- public shares (Phase 2) ------------------------------------------
    if endpoint == 'createShare':
        import shares
        kind = (params.get('kind') or '').strip().lower()
        target = identity
        if kind not in ('track', 'album', 'playlist'):
            if target in albums:
                kind = 'album'
            elif any(s['id'] == target for s in songs):
                kind = 'track'
            elif any(str(p['id']) == target for p in ctx['playlists']):
                kind = 'playlist'
            else:
                raise Denied(404, 'Not found')
        if kind == 'track' and not any(s['id'] == target for s in songs):
            raise Denied(404, 'Not found')
        if kind == 'album' and target not in albums:
            raise Denied(404, 'Not found')
        if kind == 'playlist' and not any(str(p['id']) == target for p in ctx['playlists']):
            raise Denied(404, 'Not found')
        shares.create(store, {'id': uid, 'role': ctx.get('role', 'member')}, kind, target,
                      note=params.get('description') or params.get('note') or '',
                      expires=params.get('expires'), security=ctx.get('security'))
        return {}
    if endpoint == 'getShares':
        import shares
        with store.lock:
            rows = [dict(r) for r in store.conn.execute(
                'SELECT * FROM listening_shares WHERE member_id=? ORDER BY created DESC,id DESC',
                (uid,))]
        by_id = {s['id']: s for s in songs}
        out = []
        for row in rows:
            entries = [by_id[str(t['id'])] for t in shares.tracks_for(store, row)
                       if str(t['id']) in by_id]
            # `url` is part of the getShares payload, and now it is true: the token is
            # kept with the row (HL-207). A share made before that has no URL to show.
            token = row.get('token') or ''
            out.append({'id': str(row['id']), 'description': row['note'] or '',
                        'username': ctx.get('username') or uid,
                        'url': shares.public_url(ctx.get('security'), token) if token else '',
                        'created': iso(row['created']), 'expires': iso(row['expires']),
                        'visitCount': int(row['hits']), 'entry': entries})
        return {'shares': {'share': out}}
    if endpoint in ('updateShare', 'deleteShare'):
        import shares
        try:
            share_id = int(identity)
        except ValueError:
            raise Denied(400, 'Invalid share id')
        member = {'id': uid, 'role': ctx.get('role', 'member')}
        if endpoint == 'deleteShare':
            shares.delete(store, member, share_id)
        else:
            shares.update(store, member, share_id,
                          note=params.get('description') if 'description' in params else None,
                          expires=params.get('expires'))
        return {}

    # ---- internet radio (Phase 3) -----------------------------------------
    if endpoint == 'getInternetRadioStations':
        return radio.list_stations(store, uid)
    if endpoint == 'createInternetRadioStation':
        radio.create(store, uid, params)
        return {}
    if endpoint == 'updateInternetRadioStation':
        radio.update(store, uid, identity, params)
        return {}
    if endpoint == 'deleteInternetRadioStation':
        radio.delete(store, uid, identity)
        return {}

    # ---- podcasts (Phase 4) -----------------------------------------------
    if endpoint == 'createPodcastChannel':
        # `keepNewest`/`keepDays` are this server's own extension (HL-234): non-standard
        # parameters a Subsonic client ignores unless it knows them, and the only place a
        # channel's retention can be chosen. Omitted, the server default applies.
        podcasts.create_channel(store, uid, params.get('url') or identity,
                                seed=params.get('title') or '',
                                keep_newest=params.get('keepNewest'),
                                keep_days=params.get('keepDays'))
        return {}
    if endpoint == 'getPodcasts':
        return podcasts.get_podcasts(store, uid, params)
    if endpoint == 'getNewestPodcasts':
        return podcasts.newest(store, uid, params)
    if endpoint == 'getPodcastEpisode':
        return podcasts.get_episode(store, uid, identity)
    if endpoint == 'refreshPodcasts':
        podcasts.refresh(store, uid, params.get('id') or '')
        return {}
    if endpoint == 'deletePodcastChannel':
        podcasts.delete_channel(store, uid, identity)
        return {}
    if endpoint == 'deletePodcastEpisode':
        podcasts.delete_episode(store, uid, identity)
        return {}
    if endpoint == 'downloadPodcastEpisode':
        # Bounded by the member's 5 GB budget; a full budget is a refusal with the numbers,
        # never a silent delete of someone else's file (HL-209).
        return {'podcastEpisode': podcasts.download_episode(store, uid, identity)}

    # ---- sonic: neighbours and a path (Phase 4, HL-205) -------------------
    # The vectors and the walk belong to `library.sonic`; this layer only answers in songs
    # the member can actually see, which is the same filter every other read goes through.
    # `library.sonic` is the one numpy importer, so it is imported here rather than at the
    # top of the function: the rest of this surface stays stdlib-only.
    if endpoint in ('getSimilarSongs', 'getSimilarSongs2', 'getSonicSimilarTracks',
                    'findSonicPath'):
        from library import sonic
        sonic.schema(store)
    if endpoint in ('getSimilarSongs', 'getSimilarSongs2', 'getSonicSimilarTracks'):
        wanted = params.get('id', '')
        track = next((dict(t) for t in tracks if str(t.get('id')) == wanted), None)
        if track is None:
            raise Denied(404, 'Not found')
        try:
            limit = int(params.get('count') or SIMILAR_DEFAULT)
        except (TypeError, ValueError):
            raise Denied(400, 'count must be an integer')
        limit = max(1, min(limit, SIMILAR_MAX))
        rows = sonic.similar(store, track['id'], limit=limit)
        visible = {int(row['id']) for row in rows}
        by_id = {int(item['id']): item for item in songs}
        chosen = [by_id[track_id] for track_id in
                  [row['id'] for row in rows] if track_id in visible and track_id in by_id]
        key = {'getSimilarSongs': 'similarSongs', 'getSimilarSongs2': 'similarSongs2',
               'getSonicSimilarTracks': 'sonicSimilarTracks'}[endpoint]
        return {key: {'song': chosen}}

    if endpoint == 'findSonicPath':
        starts, ends = params.get('startId', ''), params.get('endId', '')
        first = next((dict(t) for t in tracks if str(t.get('id')) == starts), None)
        last = next((dict(t) for t in tracks if str(t.get('id')) == ends), None)
        if first is None or last is None:
            raise Denied(404, 'Not found')
        try:
            walk = sonic.path(store, first['id'], last['id'],
                              hops=max(1, min(int(params.get('hops') or 8), 50)))
        except ValueError:
            # A track with no fingerprint is not a path of zero songs.
            raise Denied(404, 'One of those songs has not been analysed yet')
        by_id = {int(item['id']): item for item in songs}
        return {'sonicPath': {'song': [by_id[track_id] for track_id in walk
                                       if track_id in by_id]}}

    # ---- info, lyrics, plumbing ------------------------------------------
    if endpoint in ('getArtistInfo', 'getArtistInfo2', 'getAlbumInfo', 'getAlbumInfo2'):
        key = {'getArtistInfo': 'artistInfo', 'getArtistInfo2': 'artistInfo2',
               'getAlbumInfo': 'albumInfo', 'getAlbumInfo2': 'albumInfo2'}[endpoint]
        return {key: {'biography': '', 'musicBrainzId': '', 'smallImageUrl': '', 'mediumImageUrl': '',
                      'largeImageUrl': '', 'similarArtist': [], 'notes': ''}}
    if endpoint == 'getLyrics':
        title = params.get('title', '').casefold()
        artist = params.get('artist', '').casefold()
        track = next((s for s in songs if s['title'].casefold() == title
                      and (not artist or s['artist'].casefold() == artist)), None)
        if not track:
            return {'lyrics': {}}
        data = ctx['lyrics'](int(track['id'])) or {}
        return {'lyrics': {'artist': track['artist'], 'title': track['title'],
                           'value': data.get('text') or ''}}
    if endpoint == 'getLyricsBySongId':
        track = next((s for s in songs if s['id'] == identity), None)
        data = ctx['lyrics'](int(identity)) or {}
        lines = [{'value': entry.get('text') or '', 'start': int(entry.get('time') or 0)}
                 for entry in data.get('lines') or [] if isinstance(entry, dict)]
        if not lines and data.get('text'):
            lines = [{'value': line} for line in data['text'].splitlines() if line.strip()]
        return {'lyricsList': {'structuredLyrics': [{
            'displayArtist': track['artist'] if track else '',
            'displayTitle': track['title'] if track else '',
            'synced': bool(data.get('lines')), 'line': lines}]}}
    if endpoint in ('getSimilarSongs', 'getSimilarSongs2'):
        track = next((s for s in songs if s['id'] == identity), None)
        pool = [s for s in songs if track and s['artist'] == track['artist'] and s['id'] != identity]
        if not pool:
            pool = list(songs)
        random.shuffle(pool)
        key = 'getSimilarSongs2' if endpoint == 'getSimilarSongs2' else 'getSimilarSongs'
        return {key: {'song': page(pool)}}
    if endpoint == 'getOpenSubsonicExtensions':
        return {'openSubsonicExtensions': extensions()}
    if endpoint in ('getScanStatus', 'startScan'):
        return {'scanStatus': {'scanning': False, 'count': len(tracks), 'folderCount': 1,
                               'lastScan': iso(time.time())}}
    if endpoint in ('getUsers', 'getUser'):
        member = {'username': ctx.get('username') or uid, 'email': '', 'scrobblingEnabled': True, 'adminRole': False,
                  'settingsRole': False, 'downloadRole': True, 'uploadRole': False,
                  'playlistRole': True, 'coverArtRole': True, 'commentRole': False,
                  'podcastRole': False, 'streamRole': True, 'jukeboxRole': False,
                  'shareRole': False, 'videoConversionRole': False, 'folder': [1]}
        return {'users': {'user': [member]}} if endpoint == 'getUsers' else {'user': member}

    # ---- the party room's chat (HL-210) -------------------------------------------------
    # Subsonic chat is the room timeline, not Discuss (`social_comments`): a room's chatter must
    # not land on a song page, and a guest's 24-hour identity must not enter a member's Activity
    # log. There is no second store — these two endpoints read and write `party_chat`.
    if endpoint in ('addChatMessage', 'getChatMessages'):
        import party
        party.schema(store)
        actor = 'm:' + uid
        pid = party.room_for(store, actor)
        if endpoint == 'getChatMessages':
            if not pid:
                return {'chatMessages': {'chatMessage': []}}
            since = _int(params.get('since')) / 1000.0
            return {'chatMessages': {'chatMessage': [
                {'username': row['display_name'], 'time': int(row['created'] * 1000),
                 'message': row['body']} for row in party.messages(store, pid, since)]}}
        if not pid:
            # No room to post to: error 30, the same answer as an unimplemented feature,
            # rather than inventing a room or writing to a store the room does not own.
            raise Denied(430, 'Join a party before sending a message')
        # The submitted `username` is ignored on purpose: the author is the authenticated
        # member, so a client cannot post as somebody else.
        party.chat(store, pid, actor, {'body': params.get('message', '')})
        return {}

    # ---- the room's deck (HL-204) --------------------------------------------------------
    # Subsonic's jukebox is the room's single deck seen as a playlist. The lease decides which
    # device makes sound (`control('claim')`); these commands steer it, so a phone never becomes
    # a second speaker. Membership is required, and a member reaches only their own room.
    if endpoint == 'jukeboxControl':
        import party
        party.schema(store)
        pid = party.control_room(store, uid)
        if not pid:
            raise Denied(430, 'Join or create a party before controlling its deck')
        ids = multi.get('id') or ([params['id']] if params.get('id') else [])
        result = party.jukebox(store, pid, {'id': uid, 'role': ctx.get('role') or 'member'},
                               params.get('action', ''), ids=ids,
                               index=_int(params.get('index')), gain=_float(params.get('gain')))
        if params.get('action') == 'get':
            by_id = {str(song['id']): song for song in songs}
            entries = [by_id[str(tid)] for tid in result['tracks'] if str(tid) in by_id]
            return {'jukeboxPlaylist': dict(result['status'], entry=entries)}
        return {'jukeboxStatus': result['status']}

    if endpoint in NOT_IMPLEMENTED:
        raise Denied(430, 'This server does not implement %s' % endpoint)
    raise Denied(404, 'Unsupported endpoint')

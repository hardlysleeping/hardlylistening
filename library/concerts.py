"""Read-only concert discovery; no member identifiers leave this server."""
import json
import math
import os
import re
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from urllib.parse import urlencode, urlsplit
from urllib.request import urlopen
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from security import Denied

_DISCOVERY = 'https://app.ticketmaster.com/discovery/v2/'
_GEOCODER = 'https://geocoding-api.open-meteo.com/v1/search'
_TICKET_DOMAINS = ('ticketmaster.com', 'ticketmaster.ca', 'ticketmaster.co.uk',
                   'ticketmaster.ie', 'ticketmaster.de', 'ticketmaster.fr',
                   'ticketmaster.es', 'ticketmaster.nl', 'ticketmaster.se',
                   'ticketmaster.com.au', 'ticketmaster.co.nz', 'ticketmaster.com.mx',
                   'universe.com', 'frontgatetickets.com')
_request_lock = threading.Lock()
_last_request = 0.0


def available():
    return bool(os.environ.get('HARDLYLISTENING_TICKETMASTER_KEY', '').strip())


def _name(value):
    return ' '.join(unicodedata.normalize('NFKC', value or '').casefold().split())


@lru_cache(maxsize=16)
def _download(url, window):
    # A fixed TTL bucket bounds stale listings and the cache keeps only successful reads.
    global _last_request
    try:
        if url.startswith(_DISCOVERY):
            with _request_lock:
                delay = 0.51 - (time.monotonic() - _last_request)
                if delay > 0:
                    time.sleep(delay)
                _last_request = time.monotonic()
                with urlopen(url, timeout=6) as reply:
                    return json.loads(reply.read(8 * 1024 * 1024))
        with urlopen(url, timeout=6) as reply:
            return json.loads(reply.read(512 * 1024))
    except (OSError, ValueError):
        raise Denied(503, 'Concert lookup is temporarily unavailable.') from None


def _ticketmaster(resource, **params):
    key = os.environ.get('HARDLYLISTENING_TICKETMASTER_KEY', '').strip()
    if not key:
        raise Denied(503, 'Concerts are not configured on this server.')
    query = urlencode({**params, 'apikey': key})
    data = _download(f'{_DISCOVERY}{resource}.json?{query}', int(time.time() // 900))
    if not isinstance(data, dict) or not ({'page', '_embedded'} & data.keys()):
        raise Denied(503, 'Ticketmaster returned an invalid response.')
    return data


def _location(value):
    if not 2 <= len(value) <= 80:
        raise Denied(400, 'Enter a US ZIP code or a city and state.')
    city, _, state = map(str.strip, value.partition(','))
    if not city:
        raise Denied(400, 'Enter a US ZIP code or a city and state.')
    query = urlencode({'name': city, 'countryCode': 'US', 'count': 20})
    data = _download(f'{_GEOCODER}?{query}', int(time.time() // 86400))
    if not isinstance(data, dict) or data.get('error'):
        raise Denied(503, 'Location lookup is temporarily unavailable.')
    rows = [row for row in data.get('results', []) if row.get('country_code') == 'US']
    if not re.fullmatch(r'\d{5}', city):
        rows = [row for row in rows if _name(row.get('name')) == _name(city)]
        if state:
            # The geocoder returns full state names in admin1.
            from library.us_states import state_name
            rows = [row for row in rows if _name(row.get('admin1')) == _name(state_name(state))]
        if len({row.get('admin1') for row in rows}) > 1:
            raise Denied(400, 'More than one city matches. Add the state or use a ZIP code.')
    if not rows:
        raise Denied(400, 'Location not found. Try a US ZIP code or city and state.')
    row = rows[0]
    return row['latitude'], row['longitude'], ', '.join(filter(None, [row.get('name'), row.get('admin1')]))


def _geohash(lat, lon):
    bounds = [[-180., 180.], [-90., 90.]]
    result = ''
    digit = 0
    for bit in range(35):
        axis = bit % 2
        band = bounds[axis]
        mid = (band[0] + band[1]) / 2
        high = (lon, lat)[axis] >= mid
        band[0 if high else 1] = mid
        digit = digit * 2 + high
        if bit % 5 == 4:
            result += '0123456789bcdefghjkmnpqrstuvwxyz'[digit]
            digit = 0
    return result


def _distance(origin, venue):
    if origin is None:
        return None
    try:
        coordinates = venue['location']
        lat1, lon1 = map(math.radians, origin)
        lat2 = math.radians(float(coordinates['latitude']))
        lon2 = math.radians(float(coordinates['longitude']))
        arc = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
        return 3959 * 2 * math.asin(min(1, math.sqrt(arc)))
    except (KeyError, TypeError, ValueError):
        return None


def _event(row, now, origin=None):
    dates = row.get('dates') or {}
    start = dates.get('start') or {}
    embedded = row.get('_embedded') or {}
    venue = next(iter(embedded.get('venues') or []), {})
    url = row.get('url') or ''
    try:
        parsed = urlsplit(url)
        if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password:
            return None
        if not any(parsed.hostname == domain or parsed.hostname.endswith('.' + domain)
                   for domain in _TICKET_DOMAINS):
            return None
        local = date.fromisoformat(start.get('localDate') or '')
        try:
            zone = ZoneInfo(dates.get('timezone') or venue.get('timezone') or 'UTC')
        except (ValueError, ZoneInfoNotFoundError):
            zone = timezone.utc
        days = (local - now.astimezone(zone).date()).days
        if days < 0 or start.get('dateTBA') or start.get('dateTBD'):
            return None
        instant = start.get('dateTime')
        if instant and datetime.fromisoformat(instant.replace('Z', '+00:00')) < now:
            return None
        distance = float(row['distance']) if row.get('distance') is not None else _distance(origin, venue)
    except (TypeError, ValueError):
        return None
    if not row.get('id') or not row.get('name'):
        return None
    return {
        'id': row['id'], 'name': row['name'], 'url': url,
        'venue': venue.get('name') or '', 'city': (venue.get('city') or {}).get('name') or '',
        'region': (venue.get('state') or {}).get('stateCode') or (venue.get('country') or {}).get('countryCode') or '',
        'localDate': local.isoformat(), 'localTime': (start.get('localTime') or '')[:5] if not start.get('timeTBA') else '',
        'daysAway': days, 'distanceMiles': round(distance) if distance is not None and math.isfinite(distance) and distance >= 0 else None,
        'status': (dates.get('status') or {}).get('code') or '',
    }


def _events(matches=None, days=None, origin=None, **filters):
    now = datetime.now(timezone.utc)
    # Exact timestamps would defeat caching for every new request.
    window = now.replace(minute=(now.minute // 15) * 15, second=0, microsecond=0)
    params = {'startDateTime': window.strftime('%Y-%m-%dT%H:%M:%SZ'),
              'sort': 'date,asc', 'classificationName': 'music', 'size': 200,
              'source': 'ticketmaster,universe,frontgate', **filters}
    if days is not None:
        params['endDateTime'] = (window + timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%SZ')
    entries = {}
    for page in range(5):  # Discovery doesn't expose results beyond the first 1,000.
        data = _ticketmaster('events', page=page, **params)
        for row in (data.get('_embedded') or {}).get('events', []):
            attractions = (row.get('_embedded') or {}).get('attractions', [])
            if matches is not None and not any(matches(item) for item in attractions):
                continue
            result = _event(row, now, origin)
            if result:
                entries.setdefault(result['id'], result)
        if page + 1 >= (data.get('page') or {}).get('totalPages', 1):
            break
    return sorted(entries.values(), key=lambda row: (row['localDate'], row['localTime'] or '99:99', row['id']))


def _artist_overrides():
    try:
        configured = json.loads(os.environ.get('HARDLYLISTENING_TICKETMASTER_ARTISTS', '{}'))
    except ValueError:
        return {}
    return {_name(name): id for name, id in configured.items() if isinstance(id, str) and id} if isinstance(configured, dict) else {}


def _artist_id(artist, overrides=None):
    """The one verified Ticketmaster attraction, or None for an ambiguous name."""
    name = _name(artist)
    overrides = _artist_overrides() if overrides is None else overrides
    if name in overrides:
        return overrides[name]
    data = _ticketmaster('attractions', keyword=artist, classificationName='music', size=100)
    attractions = (data.get('_embedded') or {}).get('attractions', [])
    candidates = {row.get('id') for row in attractions if _name(row.get('name')) == name
                  and any((item.get('segment') or {}).get('name') == 'Music'
                          for item in row.get('classifications', []))}
    candidates.discard(None)
    if len(candidates) != 1 or (data.get('page') or {}).get('totalPages', 1) > 1:
        return None
    return candidates.pop()


def artist_events(artist):
    if not 1 <= len(artist.strip()) <= 150:
        raise Denied(400, 'Invalid artist.')
    id = _artist_id(artist)
    if not id:
        return []
    return _events(lambda item: item.get('id') == id, attractionId=id)


def nearby_events(location, artists=None):
    lat, lon, label = _location(location.strip())
    overrides = _artist_overrides()
    names = None if artists is None else {_name(name) for name in artists if name}
    verified = {}

    def matches(item):
        name = _name(item.get('name'))
        if names is not None and name not in names:
            return False
        if name not in verified:
            verified[name] = _artist_id(item.get('name') or '', overrides)
        return verified[name] is not None and item.get('id') == verified[name]

    events = [] if names == set() else _events(
        None if names is None else matches, days=90, origin=(lat, lon), countryCode='US',
        geoPoint=_geohash(lat, lon), radius=100, unit='miles')
    return {'location': label, 'radiusMiles': 100, 'events': events}


def for_listener(mode, artist, location, tracks):
    if not available():
        raise Denied(503, 'Concerts are not configured on this server.')
    if mode == 'artist':
        return {'events': artist_events(artist)}
    if mode not in ('library', 'nearby'):
        raise Denied(400, 'Invalid concert view.')
    artists = {row.get('artist_name') for row in tracks} if mode == 'library' else None
    return nearby_events(location, artists)

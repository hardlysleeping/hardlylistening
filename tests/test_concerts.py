import json
import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from library import concerts
import test_listening as harness


def event(id, date, artist='Example', status='onsale'):
    return {
        'id': id, 'name': 'Example Live', 'url': 'https://www.ticketmaster.com/event/' + id,
        'dates': {'start': {'localDate': date, 'localTime': '21:00:00',
                            'dateTime': date + 'T21:00:00Z'}, 'status': {'code': status}},
        '_embedded': {'attractions': [{'id': 'a1', 'name': artist}],
                      'venues': [{'name': 'The Hall', 'city': {'name': 'Fresno'},
                                  'state': {'stateCode': 'CA'}}]},
    }


class Concerts(unittest.TestCase):
    def test_artist_requires_unambiguous_music_identity(self):
        classification = [{'segment': {'name': 'Music'}}]
        matches = [{'id': id, 'name': 'RIOT', 'classifications': classification}
                   for id in ('a1', 'a2')]
        with patch.object(concerts, '_ticketmaster', return_value={'_embedded': {'attractions': matches}}):
            self.assertEqual(concerts.artist_events('RIOT'), [])

    def test_nearby_filters_by_library_and_sorts_with_distance(self):
        shows = [event('later', '2030-01-04', status='offsale'), event('first', '2030-01-02'),
                 event('other', '2030-01-03', 'Different')]
        shows[0]['distance'] = 18.3
        artist = {'id': 'a1', 'name': 'Example',
                  'classifications': [{'segment': {'name': 'Music'}}]}
        def ticketmaster(resource, **params):
            return {'_embedded': {'events': shows} if resource == 'events' else {'attractions': [artist]}}
        with patch.object(concerts, '_location', return_value=(36.7, -119.8, 'Fresno, CA')), \
             patch.object(concerts, '_ticketmaster', side_effect=ticketmaster):
            result = concerts.nearby_events('Fresno, CA', {'Example'})
        self.assertEqual([row['id'] for row in result['events']], ['first', 'later'])
        self.assertEqual(result['events'][1]['distanceMiles'], 18)
        self.assertEqual(result['events'][1]['status'], 'offsale')
        self.assertEqual(result['events'][0]['localTime'], '21:00')

    def test_library_filter_omits_ambiguous_same_name_artist(self):
        shows = [event('wrong', '2030-01-02')]
        matches = [{'id': id, 'name': 'Example',
                    'classifications': [{'segment': {'name': 'Music'}}]} for id in ('a1', 'a2')]
        def ticketmaster(resource, **params):
            return {'_embedded': {'events': shows} if resource == 'events' else {'attractions': matches}}
        with patch.object(concerts, '_location', return_value=(36.7, -119.8, 'Fresno, CA')), \
             patch.object(concerts, '_ticketmaster', side_effect=ticketmaster):
            result = concerts.nearby_events('Fresno, CA', {'Example'})
        self.assertEqual(result['events'], [])

    def test_location_accepts_zip_and_selects_qualified_city(self):
        rows = [{'name': 'Fresno', 'country_code': 'US', 'admin1': 'California',
                 'latitude': 36.7378, 'longitude': -119.7871},
                {'name': 'Fresno', 'country_code': 'US', 'admin1': 'Texas',
                 'latitude': 29.7604, 'longitude': -95.3698}]
        with patch.object(concerts, '_download', return_value={'results': rows}):
            self.assertEqual(concerts._location('Fresno, CA')[:2], (36.7378, -119.7871))
            self.assertEqual(concerts._location('Fresno, California')[2], 'Fresno, California')
            from security import Denied
            with self.assertRaises(Denied):
                concerts._location('Fresno')
        with patch.object(concerts, '_download', return_value={'results': [
                {'name': 'Beverly Hills', 'country_code': 'US', 'admin1': 'California',
                 'latitude': 34.0901, 'longitude': -118.4065}]}):
            self.assertEqual(concerts._location('90210')[2], 'Beverly Hills, California')

    def test_event_day_is_local_and_expired_show_is_dropped(self):
        from datetime import timedelta
        show = event('local', '2027-01-01')
        show['dates']['timezone'] = 'America/Los_Angeles'
        show['dates']['start']['dateTime'] = '2027-01-02T07:30:00Z'  # Jan 1, 11:30 pm in Los Angeles
        self.assertEqual(concerts._event(show, datetime(2027, 1, 1, 6, 0, tzinfo=timezone.utc))['daysAway'], 1)
        self.assertEqual(concerts._event(show, datetime(2027, 1, 1, 20, 0, tzinfo=timezone.utc))['daysAway'], 0)
        row = event('past', '2026-12-31')
        self.assertIsNone(concerts._event(row, datetime(2027, 1, 2, 0, 0, tzinfo=timezone.utc)))

    def test_rejects_untrusted_ticket_link(self):
        row = event('test', '2030-01-02')
        for url in ('javascript:alert(1)', 'https://ticketmaster.com.example.org/'):
            row['url'] = url
            self.assertIsNone(concerts._event(row, datetime.now(timezone.utc)))


class ConcertHTTP(unittest.TestCase):
    setUp = harness.ListeningHTTP.setUp
    tearDown = harness.ListeningHTTP.tearDown
    request = harness.ListeningHTTP.request
    token = harness.ListeningHTTP.token
    user = harness.ListeningHTTP.user
    api = harness.ListeningHTTP.api
    rest = harness.ListeningHTTP.rest
    response = harness.ListeningHTTP.response
    save = harness.ListeningHTTP.save

    def test_website_and_device_share_one_authenticated_lookup(self):
        route = '/api/v1/discovery/concerts?mode=artist&artist=Example'
        answer = {'events': [{'id': 'fixture-show'}]}
        with patch.dict(os.environ, {'HARDLYLISTENING_TICKETMASTER_KEY': 'fixture-only'}), \
             patch.object(concerts, 'artist_events', return_value=answer['events']) as lookup:
            self.assertEqual(self.request(route)[0], 401)
            lookup.assert_not_called()
            code, _, body = self.request(route, headers={'Cookie': self.token()})
            self.assertEqual(code, 200)
            self.assertEqual(json.loads(body)['data'], answer)
            device = self.response('getHardlyConcerts', mode='artist', artist='Example')
            self.assertEqual(device['hardlyConcerts'], answer)
            self.assertEqual(lookup.call_count, 2)
            extensions = self.response('getOpenSubsonicExtensions')['openSubsonicExtensions']
            self.assertIn({'name': 'hardlyConcerts', 'versions': [1]}, extensions)

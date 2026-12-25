"""Device uploadHardlyImport: the player's one-file import over /rest/."""
import base64
import io
import json
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

from test_listening import ListeningHTTP


def wav_bytes(seconds=3):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(1)
        audio.setframerate(8000)
        audio.writeframes(b"\x80" * (8000 * seconds))
    return buffer.getvalue()


class DeviceImport(unittest.TestCase):
    setUp = ListeningHTTP.setUp
    tearDown = ListeningHTTP.tearDown
    request = ListeningHTTP.request
    api = ListeningHTTP.api
    rest = ListeningHTTP.rest
    response = ListeningHTTP.response
    token = ListeningHTTP.token
    user = ListeningHTTP.user

    def member_device(self):
        with self.store.lock:
            self.store.conn.execute(
                "INSERT OR REPLACE INTO members(id,email,role,display_name)"
                " VALUES('m2','two@example.com','member','Two')")
            self.store.conn.commit()
        headers = {'Cookie': self.token('m2'), 'Origin': 'https://music.example'}
        return self.api('devices', {'label': 'Member phone'}, headers)[1]

    def upload_url(self, device=None, extra=None):
        device = device or self.device
        args = dict(u=device['username'], p=device['password'], f='json',
                    v='1.16.1', c='fixture')
        args.update(extra or {})
        return '/rest/uploadHardlyImport.view?' + urlencode(args)

    def upload(self, payload=None, device=None, extra=None, body=None,
               content_type='application/json'):
        headers = {'Content-Type': content_type} if content_type else {}
        code, _, raw = self.request(
            self.upload_url(device, extra), 'POST', headers,
            json.dumps(payload) if body is None and payload is not None else body)
        return code, json.loads(raw)['subsonic-response']

    def test_capability_is_announced(self):
        extensions = self.response('getOpenSubsonicExtensions')['openSubsonicExtensions']
        self.assertIn({'name': 'hardlyImport', 'versions': [1]}, extensions)

    def test_json_post_imports_claims_and_keeps_one_copy(self):
        root = Path(self.store.setting('root'))
        before = sorted(root.rglob('*.wav'))
        raw = wav_bytes()
        data = 'data:audio/wav;base64,' + base64.b64encode(raw).decode()
        code, body = self.upload({'name': 'a.wav', 'data': data})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['status'], 'ok', body)
        result = body['hardlyImport']
        self.assertEqual(result['imported'], 1, result)
        self.assertEqual(result['failed'], 0, result)
        self.assertEqual(len(result['track_ids']), 1, result)
        self.assertEqual(len(result['playlist_ids']), 1, result)
        with self.store.lock:
            row = self.store.conn.execute(
                "SELECT id,file,size,source_url FROM tracks WHERE id=?",
                (result['track_ids'][0],)).fetchone()
            track_claim = self.store.conn.execute(
                "SELECT member_id FROM member_items WHERE kind='track' AND target_id=?",
                (result['track_ids'][0],)).fetchone()
            playlist_claim = self.store.conn.execute(
                "SELECT member_id FROM member_items WHERE kind='playlist' AND target_id=?",
                (result['playlist_ids'][0],)).fetchone()
        self.assertEqual(row['size'], len(raw))
        self.assertEqual(Path(row['file']).read_bytes(), raw)
        self.assertTrue(Path(row['file']).resolve().is_relative_to(root.resolve()))
        self.assertFalse(Path(row['source_url']).exists(), 'temp upload copy must be gone')
        self.assertEqual(sorted(root.rglob('*.wav')), sorted(before + [Path(row['file'])]))
        self.assertEqual(track_claim['member_id'], self.identity['id'])
        self.assertEqual(playlist_claim['member_id'], self.identity['id'])

    def test_duplicate_content_is_skipped(self):
        raw = wav_bytes()
        payload = {'name': 'a.wav', 'data': base64.b64encode(raw).decode()}
        first = self.upload(payload)[1]['hardlyImport']
        second = self.upload(payload)[1]['hardlyImport']
        self.assertEqual((first['imported'], second['imported']), (1, 0))
        self.assertEqual(second['skipped'], 1, second)
        self.assertEqual(second['failed'], 0, second)

    def test_refusals_carry_the_shared_sentences(self):
        wrong = self.upload({'name': 'cover.jpg',
                             'data': 'data:image/jpeg;base64,' + base64.b64encode(b'x').decode()})[1]
        self.assertEqual(wrong['status'], 'failed')
        self.assertEqual(wrong['error']['code'], 10)
        self.assertIn('one audio file at a time', wrong['error']['message'])

        empty = self.upload({'name': 'empty.wav', 'data': 'data:audio/wav;base64,'})[1]
        self.assertEqual(empty['status'], 'failed')
        self.assertIn('empty', empty['error']['message'])

        with patch('library.import_rules.MAX_IMPORT_BYTES', 1024):
            over = self.upload({'name': 'long.wav',
                                'data': base64.b64encode(wav_bytes(1)).decode()})[1]
        self.assertEqual(over['status'], 'failed')
        self.assertIn('limited to', over['error']['message'])

        missing = self.upload({'name': 'a.wav'})[1]
        self.assertEqual(missing['status'], 'failed')
        self.assertIn('no file data', missing['error']['message'])

    def test_member_quota_refuses_and_admin_is_exempt(self):
        self.store.set_settings({'member_quota_gb': '0.000001'})
        member = self.member_device()
        before = self.store.conn.execute(
            "SELECT count(*) FROM tracks").fetchone()[0]
        refused = self.upload(
            {'name': 'a.wav', 'data': base64.b64encode(wav_bytes()).decode()},
            device=member)[1]
        self.assertEqual(refused['status'], 'failed')
        self.assertIn('storage allowance reached', refused['error']['message'])
        self.assertEqual(self.store.conn.execute(
            "SELECT count(*) FROM tracks").fetchone()[0], before)

        allowed = self.upload(
            {'name': 'a.wav', 'data': base64.b64encode(wav_bytes()).decode()})[1]
        self.assertEqual(allowed['status'], 'ok', allowed)
        self.assertEqual(allowed['hardlyImport']['imported'], 1)

    def test_oversized_content_length_is_rejected_before_body_read(self):
        import library.import_rules as rules
        cap = -(-rules.MAX_IMPORT_BYTES // 3) * 4 + 65536
        code, _, raw = self.request(
            self.upload_url(), 'POST',
            {'Content-Type': 'application/json', 'Content-Length': str(cap + 1)}, b'')
        body = json.loads(raw)['subsonic-response']
        self.assertEqual(code, 200, body)
        self.assertEqual(body['status'], 'failed')
        self.assertEqual(body['error']['code'], 10)
        self.assertIn('Request too long', body['error']['message'])

    def test_method_and_body_shape_refusals(self):
        raw = base64.b64encode(b'x').decode()
        # GET with a JSON content type.
        code, _, response = self.request(
            self.upload_url(), 'GET', {'Content-Type': 'application/json'})
        get_body = json.loads(response)['subsonic-response']
        self.assertEqual(get_body['error']['code'], 10)
        self.assertIn('uploadHardlyImport requires POST with a JSON file body',
                      get_body['error']['message'])
        # Form-encoded POST body.
        form = urlencode({'name': 'a.wav', 'data': raw})
        _, form_body = self.upload(body=form, content_type='application/x-www-form-urlencoded')
        self.assertEqual(form_body['status'], 'failed')
        self.assertIn('requires POST with a JSON file body', form_body['error']['message'])
        # JSON body to another endpoint keeps being refused, naming both readers.
        args = dict(u=self.device['username'], p=self.device['password'], f='json')
        _, _, other_raw = self.request(
            '/rest/ping.view?' + urlencode(args), 'POST',
            {'Content-Type': 'application/json'}, json.dumps({'x': 1}))
        other = json.loads(other_raw)['subsonic-response']
        self.assertEqual(other['status'], 'failed')
        self.assertIn('A JSON body is only read by getTranscodeDecision and uploadHardlyImport',
                      other['error']['message'])

    def test_member_id_parameters_cannot_escalate(self):
        member = self.member_device()
        body = self.upload({
            'name': 'a.wav', 'data': base64.b64encode(wav_bytes()).decode(),
            'member_id': 'u1', 'member': 'u1', 'uid': 'u1'},
            device=member,
            extra={'member_id': 'u1', 'member': 'u1'})[1]
        self.assertEqual(body['status'], 'ok', body)
        result = body['hardlyImport']
        with self.store.lock:
            track_claim = self.store.conn.execute(
                "SELECT member_id FROM member_items WHERE kind='track' AND target_id=?",
                (result['track_ids'][0],)).fetchone()
            playlist_claim = self.store.conn.execute(
                "SELECT member_id FROM member_items WHERE kind='playlist' AND target_id=?",
                (result['playlist_ids'][0],)).fetchone()
        self.assertEqual(track_claim['member_id'], 'm2')
        self.assertEqual(playlist_claim['member_id'], 'm2')


if __name__ == '__main__':
    unittest.main()

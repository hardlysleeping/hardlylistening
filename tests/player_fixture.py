"""Isolated real Subsonic server for built-player integration. No production data or services."""
import json,sys
from test_listening import ListeningHTTP
fixture=ListeningHTTP();fixture.setUp()
try:
    for track_id in fixture.ids:fixture.save('track',track_id)
    fixture.save('playlist',fixture.pid)
    print(json.dumps({'port':fixture.http.server_address[1],'device':fixture.device,'cookie':fixture.token(fixture.identity['id'])}),flush=True)
    for line in sys.stdin:
        command=json.loads(line)
        if command['action']=='stop':break
        if command['action']=='add_playlist':
            pid=fixture.store.playlist('Fresh playlist','local','https://fixture.invalid/new')
            fixture.store.add_to_playlist(pid,fixture.ids[2],0)
            fixture.save('playlist',pid)
            print(json.dumps({'id':str(pid)}),flush=True)
finally:
    fixture.tearDown()

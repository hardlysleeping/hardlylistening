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
        if command['action']=='seed_playlist_order':
            fixture.store.add_to_playlist(fixture.pid,fixture.ids[0],1)
            fixture.store.add_to_playlist(fixture.pid,fixture.ids[2],2)
            fixture.save('playlist',fixture.pid)
            entries=fixture.response('getPlaylist',id=fixture.pid)['playlist']['entry']
            print(json.dumps({'ids':[row['id'] for row in entries]}),flush=True)
        elif command['action']=='playlist_order':
            entries=fixture.response('getPlaylist',id=fixture.pid)['playlist']['entry']
            print(json.dumps({'ids':[row['id'] for row in entries]}),flush=True)
        if command['action']=='add_playlist':
            pid=fixture.store.playlist('Fresh playlist','local','https://fixture.invalid/new')
            with fixture.store.lock:
                fixture.store.conn.execute('INSERT INTO member_playlists (playlist_id,member_id) VALUES(?,?)',(pid,fixture.identity['id']))
                fixture.store.conn.commit()
            fixture.store.add_to_playlist(pid,fixture.ids[2],0)
            fixture.save('playlist',pid)
            print(json.dumps({'id':str(pid)}),flush=True)
finally:
    fixture.tearDown()

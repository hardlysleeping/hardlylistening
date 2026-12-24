"""The one-file import shared by the website upload route and the device route."""
from __future__ import annotations

import base64
import tempfile
from pathlib import Path


def upload(store, member, name: str, data: str, *, claim=None, wake=None) -> dict:
    name = (name or "upload").split("/")[-1]
    if not data:
        raise ValueError("no file data")
    from library import import_rules
    import_rules.check_name(name)
    raw = base64.b64decode(data.split(",")[-1])
    import_rules.check_size(len(raw))
    from library import quota
    blocked = quota.refuse(store, member, len(raw))
    if blocked:
        raise ValueError(blocked)
    from library import import_files
    with tempfile.TemporaryDirectory() as tmp:
        temp = Path(tmp) / name
        temp.write_bytes(raw)
        result = import_files.import_paths(store, [str(temp)], copy=True)
    if claim and member:
        for track_id in result.get("track_ids") or []:
            claim("track", track_id, member["id"])
        for playlist_id in result.get("playlist_ids") or []:
            claim("playlist", playlist_id, member["id"])
    if wake:
        wake()
    return result

"""Derive the West 89 clothing-aware readers from the immutable session 009 files.

Returns image destinations and bytes. No files are written and no worker is started.
The caller must pin the two reader files and the separate spectator file in the
child release, leaving the parent release's hashes unchanged.
"""

from hashlib import sha256
from pathlib import Path


def _source(path: Path, digest: str) -> bytes:
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected West 89 parent file: {path.name}")
    return data


def _replace(data: bytes, old: bytes, new: bytes) -> bytes:
    if data.count(old) != 1:
        raise ValueError("Expected a unique West 89 reader anchor")
    return data.replace(old, new)


def overrides(west_root: Path) -> dict[str, bytes]:
    previous = west_root / "checkpoint89"
    projection = _source(
        previous / "reader/projection.py",
        "d9d3f50df674f2fd09d3a02b3c616748088c7bf88894582d25f656085568c17d",
    )
    public = _source(
        west_root / "incident89/handoff/app/reader/export/public.mjs",
        "bfaa66678599d2becb7a464e236f75e319ef697b2b67d3ba6f20bddd29032b16",
    )
    screen = _source(
        previous / "screen/source89.py",
        "811efb407117ef8925c4f7bb260af60a0458fb0d60310523dacfb0a8bb7a1eec",
    )

    # Never put a malformed clothing argument, even as a string, in the public log.
    # Keep the action and mark its payload withheld so later turns can still publish.
    projection = _replace(
        projection, b"'jump':(),'think':(),", b"'jump':(),'think':(),'wear':(),'undress':('slot',),"
    )
    projection = _replace(
        projection,
        b"    if name=='use_on_person':",
        b"""    if name in ('wear','undress'):
        slot=a.get('slot')
        if name=='undress' and set(a)=={'slot'} and type(slot) is int and 0<=slot<=5:
            return dict(name=name,arguments={'slot':slot},hidden=False)
        return dict(name=name,arguments={},hidden=name!='wear' or bool(a))
    if name=='use_on_person':""",
    )
    # Do not allow a slot on unrelated actions or accept unrelated parameters
    # on clothing actions. Recheck the projected shape at the serialization boundary.
    public = _replace(
        public,
        b"    for(const [k,v] of Object.entries(tr.call.args)){",
        b"""    if(tr.call.name==='wear'||tr.call.name==='undress'){
      if(tr.call.name==='wear'||m.hidden)assert.deepEqual(tr.call.args,{});
      else{
        assert.deepEqual(Object.keys(tr.call.args),['slot']);
        const {slot}=tr.call.args;
        assert(Number.isInteger(slot)&&slot>=0&&slot<=5);
      }
    }else for(const [k,v] of Object.entries(tr.call.args)){""",
    )
    # The spectator conveys the public verb only, never raw arguments or notes.
    screen = _replace(screen, b"pick_up_baby emote wait", b"pick_up_baby emote wait wear undress")
    return {
        "/opt/reader/projection.py": projection,
        "/opt/reader/public.mjs": public,
        "/opt/screen/source89.py": screen,
    }

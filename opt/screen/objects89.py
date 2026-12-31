"""Public, read-only OHOL object names and native first-craft records for West 89.

objects89.json is GameData.allNames() from the exact frozen West 89 client.
Regenerate from incident89/handoff/app/client/frozen with Node 24 using

    env -i PATH="$PATH" OHOL_NO_DOTENV=1 OHOL_SETTING_mtsObjectTimerMultiplier=2 \
      node --experimental-transform-types --input-type=module \
      -e 'import {GameData} from "./agents/src/game/gameData.ts"; console.log(JSON.stringify(new GameData().allNames()))'

The game controller persists its own InventionLog across sessions. No map
sightings, player statements, decisions or private histories are examined.
"""
import hashlib
import json
import re
from pathlib import Path

ROOT = Path('/output/v38-89-west/runs/v38-89-west')
SOURCE = 'v38-89-west-r1-my6j8hi7'
PUBLIC = 'pilot-v38-89-west'
CATALOG_SHA = 'fc84b8d35306bdce829b2cef69bd21c190cc5fcdd01e80db7e53e87716157857'


class Objects:
    def __init__(self, root=ROOT):
        raw = Path(__file__).with_name('objects89.json').read_bytes()
        if hashlib.sha256(raw).hexdigest() != CATALOG_SHA:
            raise ValueError('Unexpected West 89 object catalogue')
        self.names = json.loads(raw)
        self._file = Path(root) / 'logs' / 'inventions.jsonl'
        self._key = None
        self._entries = ()

    def _entry(self, row):
        if not isinstance(row, dict) or row.get('runId') != SOURCE:
            return None
        oid, t = row.get('objectId'), row.get('t')
        if type(oid) is not int or type(t) is not int or t <= 0:
            return None
        item = self.names.get(str(oid))
        if not item or row.get('item') != item:
            return None
        life = row.get('lifeId')
        if life is not None:
            if not isinstance(life, str) or not life.startswith(SOURCE + ':'):
                return None
            pid = life[len(SOURCE) + 1:]
            if not re.fullmatch('[1-9][0-9]{0,8}', pid):
                return None
            life = PUBLIC + ':' + pid
        name = row.get('name')
        if not isinstance(name, str) or not re.fullmatch('[A-Z][A-Z ]{0,39}', name):
            name = None
        return dict(item=item, objectId=oid, t=t, runId=PUBLIC, name=name, lifeId=life)

    def _read(self):
        # The native log is append-only and at most one row per object. Never
        # publish a torn last row. Restrict this reader to one small file.
        path = self._file
        stat = path.stat()
        if path.is_symlink() or not path.is_file() or stat.st_size > 8 * 1024**2:
            return ()
        key = (stat.st_ino, stat.st_size, stat.st_mtime_ns)
        if key != self._key:
            entries = {}
            with path.open('rb') as stream:
                for line in stream:
                    if not line.endswith(b'\n') or len(line) > 1024:
                        continue
                    try:
                        row = self._entry(json.loads(line))
                    except (ValueError, RecursionError):
                        continue
                    if row:
                        entries.setdefault(row['objectId'], row)
            self._entries = tuple(sorted(entries.values(), key=lambda x: x['t'], reverse=True))
            self._key = key
        return self._entries

    def inventions(self, frame):
        """Newest 200 real inventions at or before the latest position's ms time."""
        now = frame.get('now') if isinstance(frame, dict) else getattr(frame, 'now', None)
        if type(now) not in (int, float) or not 0 < now < 2**53:
            return []
        try:
            rows = self._read()
        except OSError:
            return []
        return [row.copy() for row in rows if row['t'] <= now][:200]

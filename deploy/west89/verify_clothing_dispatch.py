"""Exercise the serialized successor with read-only inputs and an in-memory controller."""
from pathlib import Path
import subprocess
import sys
import tempfile

import modal
from modal._serialization import serialize
from roll_clothing import b, previous, release, kernel, verified, KEY, PARENT

if __name__ == "__main__":
    c = modal.Dict.from_name(b.SERIES)
    ancestors = previous.lineage(c) + (PARENT,)
    early = None
    saved = None
    if sys.argv[1:] == ['--early']:
        import early_clothing as e
        import test_early_clothing as fixtures
        e.original_files()
        proposal = e.CHILD
        saved = fixtures.saved()
        early = e.data_for(saved, 'c'*64)[0]
    else:
        proposal = verified(release.manifest(release.changes()))
    run = previous.with_observer(kernel(ancestors, proposal, early), proposal["spectator"])
    # Deserialize away from the project. Never call the live controller.
    with tempfile.TemporaryDirectory() as folder:
        payload = Path(folder) / "payload"
        payload.write_bytes(serialize((run, ancestors, proposal, KEY, b.STAMP, early, saved)))
        subprocess.run([sys.executable, "-I", "-B", "-c", """
import hashlib, json, sys, types, pickle
from pathlib import Path
from unittest.mock import patch
import modal

run, ancestors, proposal, key, stamp, early, saved = pickle.loads(Path('payload').read_bytes())
def digest(doc):
    return hashlib.sha256(json.dumps(doc,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
class Store(dict):
    def put(self, k, v, skip_if_exists=False):
        assert skip_if_exists
        if k in self: return False
        self[k] = v
        return True

data = Store(zip(['handoff89:v2','handoff89:reader-v1','handoff89:transfer-v1',
                  'handoff89:reconnect-v1',key], (*ancestors,proposal)))
seen = []
mock = types.SimpleNamespace(STAMP=stamp,SERIES="mock",RELEASE="handoff89:reconnect-v1",digest=digest,
    SEALED=ancestors[0]["source"],TRANSFER=ancestors[2]["version"],
    error=lambda *a: seen.append('error'),active=lambda n,s: seen.append((n,s)))
sys.modules["bridge"] = mock
sys.modules["broadcaster89"] = types.SimpleNamespace(observe=lambda n:seen.append(("camera",n)))
files = {**proposal['files'],**proposal['spectator']}
if early:
    data['handoff89:early-clothing-v1'] = early
    data['clothing89:pause'] = early['intent']
    data['s009:job'] = early['intent']['job']
    data['s009:status'] = saved
    files.update(early['files'])
sha = hashlib.sha256
with patch.object(modal.Dict,"from_name",return_value=data), patch.object(Path,"read_bytes",lambda p:str(p)), \
     patch.object(hashlib,"sha256",lambda arg:types.SimpleNamespace(hexdigest=lambda:files[arg]) if isinstance(arg,str) else sha(arg)):
    run(10,stamp)
    assert seen == [('camera',10), (10,stamp)] and data['s010:clothing-release']==proposal['version']
    if early:
        assert data['s010:early-clothing-release']==early['version']
    run(11,stamp)
    assert seen[-2:]==[('camera',11),(11,stamp)]
    files['/opt/client/client.sha256']='wrong'
    try: run(12,stamp)
    except RuntimeError: pass
    else: raise AssertionError('Bad client accepted')
    assert seen[-1]=='error' and 's012:clothing-release' not in data
print("Successor accepts the release, keeps the camera and rejects a mismatched client.")
"""], cwd=folder, check=True)

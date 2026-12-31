"""A narrow release on top of transfer-v1. No change to turns or the live rules."""
from pathlib import Path
import hashlib, json
D=Path(__file__).resolve().parent
C=D.parent/'incident89/handoff/app/client'
A='frozen/agents/src/rewind/archive.ts'
def sha(data): return hashlib.sha256(data).hexdigest()
def one(data,old,new):
    assert data.count(old)==1
    return data.replace(old,new)
def derived():
    original={n:(C/n).read_bytes() for n in (A,'frozen.sha256','release.json','client.sha256')}
    assert sha(original['client.sha256'])=='df5b3588181a9b6d7d3abc60fde7aa83013e56e7b84287fe87c091c1749a4233'
    def replace(data,key,changed):
        return one(data,sha(original[key]).encode(),sha(changed).encode())
    archive=one(original[A],b'const maxBytes = 512 * 1024 ** 2;',b'const maxBytes = 1536 * 1024 ** 2;')
    frozen=replace(original['frozen.sha256'],A,archive)
    release=replace(original['release.json'],'frozen.sha256',frozen)
    client=replace(replace(original['client.sha256'],'frozen.sha256',frozen),'release.json',release)
    return {A:archive,'frozen.sha256':frozen,'release.json':release,'client.sha256':client}
def overrides():
    result={}
    for name,data in derived().items():
        path=D/'delta'/name
        assert path.read_bytes()==data
        result['/opt/client/'+name]=path
    return result
if __name__=='__main__':
    for name,data in derived().items():
        path=D/'delta'/name
        path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        with path.open('xb') as f:f.write(data)
    print({k:sha(v.read_bytes()) for k,v in overrides().items()})

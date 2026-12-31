"""Fast West 89 state transfer. Keep the ordinary full backup as the source of truth."""
from pathlib import Path
import hashlib, gzip, json, os, re, shutil, tarfile, tempfile, time

GAME = 'v38-89-west'
LIMIT = 350 * 2**30
STREAM = 512 * 1024
BULK = re.compile(r'v38-89-west/runs/v38-89-west/logs/v38-89-west-r1-[0-9a-z]+-[^/]+/llm(?:\.[0-9]{8}T[0-9]{6}Z)?\.jsonl(?:\.gz)?')

def bulk(name):
    return BULK.fullmatch(name) is not None and '..' not in name.split('/')

def inventory(game):
    for folder, dirs, files in os.walk(game):
        d = Path(folder)
        # The game requires an empty checkpoint directory on admission.
        # Leave old rollback replicas in the complete archive only.
        if d == game and "checkpoints" in dirs:
            dirs.remove("checkpoints")
        dirs[:] = [n for n in sorted(dirs) if not (d/n).is_symlink() and not n.startswith('.pending-')]
        for name in sorted(files):
            p = d/name
            if p.is_symlink() or not p.is_file() or p.name.endswith('.tmp'):
                continue
            yield str(p.relative_to(game.parent)), p

def capsule(game, output, source):
    """Run only on a stopped and sealed tree. No compaction of native or agent state."""
    assert game.name==GAME and re.fullmatch('[0-9a-f]{64}', source)
    out=output/'resume.tar.gz'
    tmp=output/'resume.writing'
    files=original=0
    with tempfile.TemporaryFile() as scratch:
        with tarfile.open(fileobj=scratch, mode='w:gz', compresslevel=1, dereference=True) as tar:
            for name,path in inventory(game):
                if bulk(name):
                    files+=1
                    original+=path.stat().st_size
                else:
                    tar.add(path, arcname=name, recursive=False)
        assert files and original>0
        size=scratch.tell()
        scratch.seek(0)
        sig=hashlib.sha256()
        with tmp.open('wb') as dest:
            while data:=scratch.read(STREAM):
                sig.update(data)
                dest.write(data)
        assert tmp.stat().st_size==size
    os.replace(tmp,out)
    return dict(version=1, source=source, sha=sig.hexdigest(), bytes=size, deferred=files, deferredBytes=original)

def select(full, source, receipt):
    """Use only the sidecar attested in the same committed receipt as the archive."""
    if not receipt:
        return full,source
    try:
        assert receipt['version']==1 and receipt['source']==source
        p=full.with_name('resume.tar.gz')
        assert p.resolve()==p and p.is_file() and 0<p.stat().st_size==receipt['bytes']<130*2**30
        assert 0<receipt['deferred']<=600000 and 0<receipt['deferredBytes']<LIMIT
        with p.open('rb') as f:
            assert hashlib.file_digest(f,'sha256').hexdigest()==receipt['sha']
        return p,receipt['sha']
    except (OSError,AssertionError,KeyError,TypeError):
        print('Resume sidecar unavailable. Requiring full archive validation.',flush=True)
        return full,source

class Source:
    def __init__(self,raw):
        self.raw=raw
        self.sig=hashlib.sha256()
    def read(self,n):
        data=self.raw.read(n)
        self.sig.update(data)
        return data

def stream_archive(src, expected, consume):
    """Consume the whole gzip stream and check both trailer and compressed SHA."""
    with src.open('rb',buffering=STREAM) as raw:
        reader=Source(raw)
        with gzip.GzipFile(fileobj=reader,mode='rb') as decoded:
            with tarfile.open(fileobj=decoded,mode='r|',bufsize=STREAM) as tar:
                consume(tar)
            while decoded.read(STREAM): pass
        assert reader.sig.hexdigest()==expected, 'private archive checksum'

def hydrate(game, full, source, receipt):
    """Fill only immutable inference files under the previous event directories.
    Do not overlay world, state, active calls, payments, or any live path.
    The controller blocks readers and backups until this function succeeds.
    """
    assert game.resolve()==game and game.name==GAME
    assert receipt['source']==source
    root=game/'runs'/GAME
    allowed={Path(json.loads(p.read_bytes())['eventsDir']).name
             for p in (root/'segments').glob('*/final.json')}
    prior=json.loads((game/'resumed.json').read_bytes())
    assert prior['source']==source
    seam=prior['round']
    if not (root/'segments'/str(seam)/'final.json').is_file():
        status=json.loads((root/'final.json').read_bytes())
        assert status['turn']==seam
        allowed.add(Path(status['eventsDir']).name)
    else:
        allowed.add(Path(json.loads((root/'segments'/str(seam)/'final.json').read_bytes())['eventsDir']).name)
    start=time.monotonic()
    with tempfile.TemporaryDirectory(dir=game.parent) as tmp:
        staged={}
        def unpack(tar):
            size=0
            for member in tar:
                if not bulk(member.name): continue
                path=game.parent/member.name
                assert member.isfile() and member.size>=0
                assert path.parent.name in allowed and path.parent.parent==root/'logs'
                assert path.parent.is_dir() and path.resolve()==path and not path.exists() and path not in staged
                size+=member.size
                assert size<=receipt['deferredBytes'] and len(staged)<receipt['deferred']
                if len(staged)%32==0:
                    assert shutil.disk_usage(tmp).free>32*2**30
                target=Path(tmp)/str(len(staged))
                with tar.extractfile(member) as body, target.open('xb') as out:
                    shutil.copyfileobj(body,out,length=STREAM)
                assert target.stat().st_size==member.size
                os.utime(target,(member.mtime,member.mtime))
                staged[path]=target
            assert len(staged)==receipt['deferred'] and size==receipt['deferredBytes']
        stream_archive(full,source,unpack)
        for path,target in staged.items():
            # Link atomically without ever replacing a possibly live file.
            os.link(target,path)
        return dict(files=len(staged),bytes=receipt['deferredBytes'],seconds=round(time.monotonic()-start,2))

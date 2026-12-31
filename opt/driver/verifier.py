"""Run on an isolated keyless worker, with both original archives mounted read-only."""
from pathlib import Path
import sys,os,time,hashlib,json,subprocess,re,shutil,concurrent.futures
import modal
sys.path[:0]=['/opt/reader','/opt/guard','/opt/driver']
import bridge as b,export,clone,capsule
g=b.GAME
mirror=Path('/mirror')/g
src=Path('/series/s008')/g/'complete.tar.gz'
parent=Path('/series/s007r1')/g/'complete.tar.gz'
oldfinal='d069bbd0b218f2ecb87a5d78fc1fea4d57700c010a39fabf9c22fcd48044b025'
prior=Path('/tmp')/('public-prefix-'+oldfinal)
final_sha='4a91faa3f63b5c6e7f78a3329512f0e2355a3361bb8a31a438ff3b5c92b60dc1'
def sha(blob):return hashlib.sha256(blob).hexdigest()
def read(path):return json.loads(path.read_bytes())
def native(sig):
    os.environ['RL']='/output'
    info=clone.clone(g,sig,src=src,seconds=600,mock=True)
    assert info['round']==60448 and info['source']==sig and not info['extinct'] and not info['deferred']
    assert info['olderTurns']==[46366,32105,23541,14291,11027,6911,4268]
    root=Path('/output')/g/'runs'/g
    assert sha((root/'final.json').read_bytes())==final_sha
    env=dict(PATH=os.environ['PATH'],HOME='/opt/client',LANG='C')
    for opt in [('--check',),('600','--mock')]:
        result=subprocess.run(['/bin/bash','run.sh',g,*opt],cwd='/opt/client',env=env,text=True,capture_output=True,timeout=1300)
        if result.returncode:
            print('Mock failed',opt,re.findall(r'(?:pilot[.]mts|restore[.]mjs):[0-9]+:[0-9]+',result.stderr)[-8:],flush=True)
            raise RuntimeError('mock admission')
    final=read(root/'final.json')
    rec=read(root/'reconnected.json')
    assert rec['verified'] and not rec.get('founderBirths') and len(set(rec['restored']))==24
    assert rec['turn']==60448 and rec['finalSHA']==final_sha
    assert final['checkpoint']['admitted'] and final['stopReason']=='mock-complete' and final['mock'] and not final['failed'] and final['turn']>60448 and final['calls']['reportedCostUsd']==0
    assert final['cleanTurn']==final['turn'] and final['cleanTurn']%10==0
    manifest=Path('/output')/g/'checkpoints'/final['runId']/('round-%08d'%final['cleanTurn'])/'manifest.json'
    assert manifest.with_suffix('.sha256').read_text().strip()==sha(manifest.read_bytes())
    size=sum(f['size'] for f in read(manifest)['entries'])
    assert 512*1024**2 < size <= 1536*1024**2
    print('Verified large round archive',size,'bytes',flush=True)
    print('Native rehearsal restored all 24 and advanced to',final['turn'],flush=True)
    return final['turn']
# Only in the isolated restore rehearsal. Readers parse sealed copies as each
# file closes. The real exporter must still check every identity, game event
# and transition after both full-archive digests have been validated.
PREWARM = """
import sys,json,os
from pathlib import Path
sys.path.insert(0,'/opt/reader')
import llmcache
def warm(p):
    assert p.is_file() and p.resolve()==p and p.stat().st_nlink==1
    with p.open('rb') as f:
        st=os.fstat(f.fileno())
        def records():
            for line in f:
                assert line.endswith(b'\\n')
                yield json.loads(line)
        for row in llmcache.read_closed(p,st,f,records):
            assert type(row) is dict
for raw in sys.stdin.buffer:
    warm(Path(json.loads(raw)))
"""
def mirror_with_index(sig):
    pool=[]
    seen=set()
    def queue(p):
        if p.parent.parent != mirror/'runs'/g/'logs' or not p.parent.name.startswith(g+'-'):return
        if not (p.name.startswith('llm.') and p.name.endswith('.jsonl')):return
        assert p not in seen and p.is_file()
        pipe=pool[len(seen)%len(pool)].stdin
        seen.add(p)
        pipe.write(json.dumps(str(p)).encode()+b'\n')
        pipe.flush()
    try:
        for _ in range(5):
            pool.append(subprocess.Popen([sys.executable,'-BI','-c',PREWARM],
                stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL))
        extract(src,sig,False,queue)
    finally:
        for process in pool:
            try:process.stdin.close()
            except BrokenPipeError:pass
        for process in pool:
            assert process.wait(timeout=1800)==0
    print('Read immutable log rotations in parallel',len(seen),flush=True)

def extract(file,pin,previous,closed=None):
    assert file.with_name('complete.sha256').read_text().split()==[pin,'complete.tar.gz']
    dest=prior if previous else mirror
    dest.mkdir(mode=0o700,parents=True,exist_ok=False)
    def unpack(tar):
        size=0
        for i,entry in enumerate(tar):
            name=entry.name
            assert name.startswith(g+'/') and entry.isfile() and entry.size>=0 and i<600000
            assert all(k not in ('','.','..') for k in name.split('/'))
            if previous:
                if not name.startswith(g+'/verified-index/'):continue
                path=dest/Path(name).name
                assert path.name=='done' or export.PATTERN.fullmatch(path.name)
            else:
                if name.startswith(g+'/checkpoints/'):continue
                path=dest.parent/name
            size+=entry.size
            assert path.resolve()==path and dest in path.parents and size<350*2**30
            path.parent.mkdir(parents=True,exist_ok=True)
            with tar.extractfile(entry) as inp,path.open('xb') as out:
                shutil.copyfileobj(inp,out,length=524288)
            assert path.stat().st_size==entry.size
            if closed:closed(path)
    capsule.stream_archive(file,pin,unpack)
    if previous:
        index,report=read(prior/'done')
        assert index['round']==report['round']==46366 and index['phase']=='finished' and not report['fixture']
        assert set(index['fileDigests'])=={p.name for p in prior.glob('*.bin')}
        for name,digest in index['fileDigests'].items():
            assert export.PATTERN.fullmatch(name) and sha((prior/name).read_bytes())==digest
    else:
        root=dest/'runs'/g
        assert sha((root/'final.json').read_bytes())==final_sha
        assert sha((root/'segments/46366/final.json').read_bytes())==oldfinal
        assert read(root/'final.json')['checkpoint']['finalSHA']==oldfinal
    print('Verified',file.parent.parent.name,flush=True)
def idle(c,h):
    assert c.get('s008:status')==h and not b.stopped(c) and not c.get('failure')
    for k in ('status','claim','claimed','job','dispatch','dispatch-uncertain'):
        assert c.get('s009:'+k) is None
    stats=modal.Function.from_name(b.NAME,'active').get_current_stats()
    assert not stats.num_running_inputs and not stats.backlog
def verify():
    os.umask(0o077)
    assert __debug__ and 'OPENROUTER_API_KEY' not in os.environ and 'OHOL_AUTHORIZE_PAID_PILOT' not in os.environ
    c=modal.Dict.from_name(b.SERIES)
    feed=modal.Dict.from_name(b.FEED)
    arm=b.preflight(c)
    assert arm['native']==sha(Path('/opt/ohol/OneLife/server/OneLifeServer').read_bytes())==b.NATIVE
    h=c.get('s008:status')
    idle(c,h)
    assert h['births']==943 and h['alive']==24 and h['deaths']==919 and h['turn']==60448
    assert src.stat().st_size==h['backup']['bytes'] and shutil.disk_usage('/').free>230*2**30
    sig=h['backup']['sha']
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        earlier=pool.submit(extract,parent,b.S007,True)
        current=pool.submit(mirror_with_index,sig)
        rehearsal=pool.submit(native,sig)
        earlier.result();current.result()
        print('Starting corrected replay',flush=True)
        p=subprocess.run([sys.executable,'-BI','/opt/reader/export.py',g,'/mirror','/public'],cwd='/opt/reader',capture_output=True,timeout=7600)
        if p.returncode:
            lines=re.findall(rb'Snapshot held[.] \w+ [\w.]+ \d+',p.stderr)
            print('Projection failed',lines[-1:] if lines else len(p.stderr),flush=True)
            raise RuntimeError('projection failure')
        report=json.loads(p.stdout)
        mockTurn=rehearsal.result()
    assert report['round']==60448 and report['pilot']==g and report['mode']=='relay' and not report['fixture']
    assert report['segments']==8
    directory=Path('/public')/g
    raw=(directory/'agents.json').read_bytes()
    idx=json.loads(raw,object_pairs_hook=export.unique)
    assert idx['round']==60448 and idx['phase']=='finished' and idx['run']=='pilot-'+g
    assert len(idx['agents'])==943 and sum(a['alive']for a in idx['agents'])==24
    assert idx['lastSeq']+1==report['rows']==sum(p['turns'] for p in idx['agents'])
    assert set(idx['fileDigests'])=={a['agent']+'.bin' for a in idx['agents']}
    for name,pin in idx['fileDigests'].items():
        assert export.PATTERN.fullmatch(name) and sha((directory/name).read_bytes())==pin
    # The original UI reads the roster last, after every public blob is stored.
    previous=feed.get(g+'/agents.json')
    old=json.loads(previous)
    assert old['run']==idx['run']
    assert (old['phase']=='started' and old['round']==h['exported']) or previous==raw
    assert old['lastSeq']<=idx['lastSeq']
    assert all(k in idx['fileDigests']for k in old['fileDigests'])
    idle(c,h)
    assert b.preflight(c)==arm
    fresh=[]
    for name,pin in idx['fileDigests'].items():
        if old['fileDigests'].get(name)!=pin:fresh.append(name)
    def install(name):
        key=g+'/'+name
        payload=(directory/name).read_bytes()
        assert payload[:2]==b'\x1f\x8b' and sha(payload)==idx['fileDigests'][name]
        feed.put(key,payload)
        assert sha(feed.get(key))==idx['fileDigests'][name]
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(install,fresh))
    idle(c,h)
    assert feed.get(g+'/agents.json')==previous
    feed.put(g+'/agents.json',raw)
    assert b.roster(h)==raw
    print('Verified terminal publication',idx['round'],report['rows'],len(fresh),flush=True)
    return dict(verified=True,published=True,source=sig,bytes=src.stat().st_size,native=b.NATIVE,turn=60448,reconnected=24,alive=24,mockTurn=mockTurn,roster=sha(raw),slot='s008',cost=0)

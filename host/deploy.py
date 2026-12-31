"""Deploy the validated reader patch on the existing dispatcher. Never submit a game."""
import sys,os,time,hashlib,json,subprocess
from pathlib import Path
import modal
import stage,bridge as b,promote
if not __debug__:raise RuntimeError('checks required')
D=stage.D
orig=json.loads((stage.F/'rolled.json').read_bytes())
ADMISSION='664f6926b648b375d9c40d79574c107c8b26122c53b49d3df5ccf31dfbbb1e82'
READER='988c1e8dfb2ca13ba53d3b0789ecd1fbec0ef3fecbdfeef52f0588e5f03bc68b'
PREFIX='/opt/driver/prefix.py'
VIEW=D/'screen'
OBSERVERS=('feed89.py','director89.py','source89.py','objects89.json','objects89.py','broadcaster89.py','history89.py','codec89.py','survey89.py','sender89.py','terrain008.json.gz')
def cameras():
    return {'/opt/screen/'+item:stage.sha(VIEW/item) for item in OBSERVERS}
def with_observer(base,files):
    # Never let a spectator incident abort play or modify the launch arguments.
    def run(n,s):
        from pathlib import Path
        import hashlib,sys
        stop=None
        try:
            assert __debug__ and type(n)==int and n>=9
            for path,digest in files.items():
                f=Path(path)
                assert f.resolve()==f and hashlib.sha256(f.read_bytes()).hexdigest()==digest
            sys.path.append('/opt/screen')
            import broadcaster89
            stop=broadcaster89.observe(n)
        except Exception as exc:
            print('Spectator inactive',type(exc).__name__,flush=True)
        try:
            return base(n,s)
        finally:
            if stop is not None:
                stop.set()
    return run

def pins():
    files=stage.digest()
    assert set(files)==set(stage.base['files'])|{'/opt/driver/verifier.py'}|set(stage.checkpoint.overrides())
    assert {k for k,v in stage.base['files'].items() if files[k]!=v}=={'/opt/driver/bridge.py','/opt/reader/projection.py','/opt/client/client.sha256'}
    assert files['/opt/client/client.sha256']=='b8180789abd553d0ade104b44e2a447ab3245c4acde99a7551253276506c652a'
    files[PREFIX]=stage.sha(D/'prefix.py')
    return files

def lineage(c):
    prior=c.get('handoff89:v2'); reader=c.get('handoff89:reader-v1')
    assert prior['version']==reader['parent']==ADMISSION and prior['parent']==b.STAMP
    assert reader['version']==stage.base['parent']==READER
    assert prior['verified'] and prior['cost']==0 and prior['source']==b.SEALED
    assert c.get('handoff89:transfer-v1')==stage.base and stage.base['version']==b.TRANSFER
    assert c.get('s008:admission-release')==ADMISSION and c.get('s008:reader-release')==READER
    return prior,reader,stage.base

def release(c):
    job=json.loads((D/'verifier-job.json').read_bytes())
    assert job['files']==stage.digest()
    proof=json.loads((D/'proof.json').read_bytes())
    assert modal.FunctionCall.from_id(job['worker']).get(timeout=0)==proof
    assert proof['cost']==0 and proof['slot']=='s008'
    marker=dict(firstSlot=9,parent=b.TRANSFER,files=pins(),spectator=cameras(),script=stage.sha(D/'deploy.py'),
        worker=job['worker'],proof=stage.sha(D/'proof.json'),verified=True,cost=0,source=proof['source'])
    marker['version']=b.digest(marker)
    plan=dict(status=c.get('s008:status'),progress=c.get('progress'),latest=c.get('latest'),
              error=c.get('recovery89:error'),proof={k:proof[k] for k in promote.FIELDS},
              worker=job['worker'],version=marker['version'],at=time.time())
    promote.verify_public_and_seal(plan)
    return (*lineage(c),marker)

def kernel(prior,reader,transfer,patch):
    def run(n,s):
        import hashlib,sys,modal
        from pathlib import Path
        sys.path.insert(0,'/opt/driver')
        import bridge
        c=modal.Dict.from_name(bridge.SERIES)
        try:
            assert __debug__ and type(n)==int and n>=patch['firstSlot']==transfer['firstSlot']==9
            assert c.get('handoff89:v2')==prior and c.get('handoff89:reader-v1')==reader
            assert c.get('handoff89:transfer-v1')==transfer and c.get(bridge.RELEASE)==patch
            assert s==prior['parent']==bridge.STAMP and reader['parent']==prior['version']
            assert transfer['parent']==reader['version'] and patch['parent']==transfer['version']==bridge.TRANSFER
            assert prior['source']==bridge.SEALED
            for x in (prior,transfer,patch):assert x['verified'] is True and x['cost']==0
            assert bridge.digest({k:v for k,v in patch.items() if k!='version'})==patch['version']
            for target,pin in patch['files'].items():
                p=Path(target)
                assert p.resolve()==p and hashlib.sha256(p.read_bytes()).hexdigest()==pin
            for target,pin in transfer['files'].items():
                if target=='/opt/client/client.sha256':
                    assert pin=='df5b3588181a9b6d7d3abc60fde7aa83013e56e7b84287fe87c091c1749a4233'
                    assert patch['files'][target]=='b8180789abd553d0ade104b44e2a447ab3245c4acde99a7551253276506c652a'
                elif target not in ('/opt/driver/bridge.py','/opt/reader/projection.py'):
                    assert patch['files'][target]==pin
            for item,release in [('admission',prior),('reader',reader),('transfer',transfer),('reconnect',patch)]:
                name='s%03d:%s-release'%(n,item)
                if not c.put(name,release['version'],skip_if_exists=True):assert c.get(name)==release['version']
            if n==9 and not bridge.stopped(c) and not c.get('s009:claim'):
                assert bridge.unhandled_error(c) is None and not c.get('failure')
                plan=c.get(bridge.PLAN)
                assert plan['worker']==patch['worker'] and plan['proof']['source']==patch['source']
                assert c.get('s009:dispatch')['stamp']==s
                import prefix
                print('Checked original publication',prefix.prime(c),flush=True)
        except Exception as exc:
            bridge.error(c,'s%03d'%n,exc)
            raise RuntimeError('West 89 reconnect release verification failed') from None
        return bridge.active(n,s)
    return run

def safe(c,expected):
    promote.guard(c)
    assert c.get(b.PLAN) is None and c.get(b.RESOLVED) is None and c.get(b.RELEASE)==expected
    arm=b.preflight(c)
    assert arm['app']==orig['app']==modal.App.lookup(b.NAME,create_if_missing=False).app_id
    assert arm['function']==orig['function']
    for name in (b.NAME,b.LEGACY,'ohol-west89-ongoing'):
        fn=modal.Function.from_name(name,'active').hydrate()
        if name==b.NAME:assert fn.object_id==arm['function']
        s=fn.get_current_stats()
        assert not s.num_running_inputs and not s.backlog
    assert not (D/'rolled.json').exists()

def test():
    pins(); cameras()
    for name in ('test_reconnect.py','test_prefix.py','test_deploy.py','test_screen.py','patrol/test_patrol.py','inspector/test_observers.py'):
        p=D/name
        subprocess.run([sys.executable,'-B',str(p)],cwd=p.parent,check=True)
    print('Reader, replay, dispatch and observer test suites passed',flush=True)

def main(mode):
    os.umask(0o077)
    assert mode in ('test','check','apply')
    test()
    if mode=='test':return
    c=modal.Dict.from_name(b.SERIES)
    safe(c,None)
    versions=release(c)
    patch=versions[-1]
    print('Verified patch',patch['version'],flush=True)
    if mode=='check':return
    sys.path.insert(0,str(D.parents[1]/'v38-proxy'))
    import check
    assert check.available()>1
    auth=modal.Secret.from_dict({'OPENROUTER_API_KEY':check.key()})
    app=modal.App(b.NAME,include_source=False)
    image=stage.image().add_local_file(D/'prefix.py',PREFIX,copy=True)
    image=image.add_local_dir(D/'screen','/opt/screen',copy=True)
    assert {f.name for f in (D/'screen').iterdir()}==set(OBSERVERS)
    for name in OBSERVERS:assert stage.sha(D/'screen'/name)==patch['spectator']['/opt/screen/'+name]
    vol=modal.Volume.from_name(b.SERIES)
    fn=app.function(image=image,cpu=(1.25,5),memory=(6144,45056),timeout=72500,serialized=True,
        nonpreemptible=True,max_containers=1,single_use_containers=True,retries=0,
        volumes={'/series':vol},secrets=[auth],name='active')(with_observer(kernel(*versions),patch['spectator']))
    assert release(c)==versions
    safe(c,None)
    assert c.put(b.RELEASE,patch,skip_if_exists=True)
    with modal.enable_output():app.deploy(strategy='rolling')
    assert app.app_id==orig['app'] and fn.object_id==orig['function']
    safe(c,patch)
    assert release(c)==versions
    with (D/'rolled.json').open('x') as out:
        json.dump(dict(app=app.app_id,function=fn.object_id,release=patch,at=time.time()),out,indent=2)
    print('Deployed. No game dispatched.',flush=True)
if __name__=='__main__':main(sys.argv[1])

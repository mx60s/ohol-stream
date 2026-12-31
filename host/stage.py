"""Read-only sealed snapshots, no API key. This worker has no launch path."""
import hashlib, json, time, sys, os, modal
from pathlib import Path
import bridge as b
D=Path(__file__).resolve().parent
H=D.parent/'incident89/handoff'
F=D.parent/'fast89'
sys.path.append(str(H))
import demo,checkpoint
base=json.loads((F/'rolled.json').read_bytes())['release']
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def files():
    assert base['version']==b.TRANSFER
    mapping={'/opt/guard/'+k:F/k for k in ('clone.py','capsule.py','staged.py','controller.py')}
    mapping.update({'/opt/driver/bridge.py':H/'bridge.py','/opt/reader/projection.py':F/'reader/projection.py',
                    '/opt/reader/llmcache.py':F/'reader/llmcache.py'})
    for target,pin in base['files'].items():
        p=mapping[target] if target in mapping else H/'app'/target[5:]
        assert sha(p)==pin
    mapping['/opt/reader/projection.py']=D/'reader/projection.py'
    mapping['/opt/driver/bridge.py']=D/'bridge.py'
    mapping['/opt/driver/verifier.py']=D/'verifier.py'
    mapping.update(checkpoint.overrides())
    return mapping
def image():
    im=demo.image()
    for target,local in files().items():
        im=im.add_local_file(local,target,copy=True)
    return im
def digest():
    return {**base['files'],**{t:sha(p)for t,p in files().items()}}
def run(pins):
    from pathlib import Path
    import sys,hashlib,os
    assert __debug__ and 'OPENROUTER_API_KEY' not in os.environ
    for k,v in pins.items():assert hashlib.sha256(Path(k).read_bytes()).hexdigest()==v
    sys.path.insert(0,'/opt/driver')
    import verifier
    return verifier.verify()
def ready(c):
    h=c.get('s008:status')
    assert c.get('s008:job')==b.EIGHT and h['turn']==60448 and h['stopReason']=='deadline'
    assert not b.stopped(c) and not c.get('failure') and not c.get('s009:dispatch')
    assert c.get('handoff89:transfer-v1')==base
    status=modal.Function.from_name(b.NAME,'active').get_current_stats()
    if not h['committed']:
        assert h['alive']==24 and h['exported']==55042 and not c.get('recovery89:error')
        assert status.num_running_inputs==1 and not status.backlog
        return False
    if status.num_running_inputs or status.backlog:return False
    b.preflight(c)
    return True
def original_failed(c):
    # This exact keyless verifier must have exited before publication.
    import deploy
    path=D.parent/'reconnect89'
    old=json.loads((path/'verifier-job.json').read_bytes())
    assert old['worker']=='fc-01MB6QXH4M7WCJJREAZBB19VDZ'
    assert not any((path/n).exists() for n in ('proof.json','rolled.json'))
    try:
        modal.FunctionCall.from_id(old['worker']).get(timeout=0)
    except RuntimeError as exc:
        if str(exc)!='mock admission': raise
    else: raise RuntimeError('Prior result was successful. Do not submit.')
    if not (D/"verifier-job.json").exists():assert json.loads(modal.Dict.from_name(b.FEED).get(b.GAME+'/agents.json'))['round']==55042
    deploy.safe(c,None)
def launch():
    os.umask(0o077)
    meta=D/'verifier-job.json'
    assert __debug__ and not meta.exists() and not (D/'proof.json').exists()
    c=modal.Dict.from_name(b.SERIES)
    original_failed(c)
    d=digest()
    assert 'Validated 14079 frames' in (D/'probe.log').read_text()
    start=time.monotonic()
    while not ready(c):
        print('Waiting on original archive commit',round(time.monotonic()-start),'s',flush=True)
        assert time.monotonic()-start<11500
        time.sleep(60)
    assert digest()==d and not meta.exists()
    print('Ready to verify',c.get('s008:status')['backup']['bytes'],flush=True)
    app=modal.App('ohol-west89-checkpoint-rehearsal',include_source=False)
    vol=modal.Volume.from_name(b.SERIES).with_mount_options(read_only=True)
    verifier=app.function(image=image(),cpu=(7,10),memory=(8192,48640),timeout=11200,
        nonpreemptible=True,max_containers=1,single_use_containers=True,retries=0,serialized=True,
        volumes={'/series':vol},name='verify')(run)
    with modal.enable_output(),app.run(detach=True):
        assert digest()==d and ready(c)
        original_failed(c)
        job=verifier.spawn(d)
        with meta.open('x') as out:json.dump(dict(worker=job.object_id,files=d),out,indent=2)
        print('Verifier',job.object_id,flush=True)
        data=job.get(timeout=11200)
        assert data['verified'] and data['cost']==0 and data['published'] and data['turn']==60448
        with (D/'proof.json').open('x')as out:json.dump(data,out,indent=2)
        print(data,flush=True)
if __name__=='__main__':launch()

"""Admit only West 89's requested act-boundary save into session 010.

No edits to the predecessor, its clock, any claim or the owner stop flags.
The stock loader still checks the archive, lineage and native identity. Later
handoffs still require the regular deadline and the same admission checks.
"""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import time
import modal

import clothing_release as r
from clothing_release import b, previous, stage, KEY, JOB, OUT, WEST, PREDECESSOR
from pause_for_clothing import PAUSE
from roll_clothing import kernel

if not __debug__:
    raise RuntimeError('Checks must be enabled')
ADDENDUM = 'handoff89:early-clothing-v1'
CLOTHING = json.loads((r.HERE/'clothing-release.json').read_bytes())
CHILD = json.loads((OUT/'rolled.json').read_bytes())['release']
INTENT = json.loads((OUT/'pause.json').read_bytes())
TURN = 61916
FINAL = 'ce9c81f55cd07fef0e9b66773c310a924ef5e98aceb1db1664b381ee9257f322'
BRIDGE = '/opt/driver/bridge.py'
CLONE = '/opt/guard/clone.py'
RECEIPT = OUT/'early-release.json'
STARTED = OUT/'early-job.json'
APPROVED = OUT/'early-plan.json'


def original_files():
    assert CHILD['parent'] == r.PARENT['version']
    assert CLOTHING['version'] == CHILD['version'] == INTENT['version']
    assert CHILD['version'] == b.digest({k:v for k,v in CHILD.items() if k!='version'})
    assert CHILD['proof']==stage.sha(OUT/'checked.json')
    # A parallel refactor can change the working tree. Select the exact tested commit.
    repo = r.REPO
    with tempfile.TemporaryDirectory() as temp:
        try:
            r.REPO = Path(temp)
            for name in (*r.CHANGES, *r.TESTS):
                path = 'agents/src/'+name
                data = subprocess.check_output(['git','show',CLOTHING['sourceCommit']+':'+path],cwd=repo)
                p = r.REPO/path
                p.parent.mkdir(exist_ok=True,parents=True)
                p.write_bytes(data)
            files = r.changes()
            spec = r.manifest(files)
            assert spec == json.loads((OUT/'checked.json').read_bytes())['spec']
            assert all(CHILD[k]==v for k,v in spec.items())
            return files
        finally:
            r.REPO = repo


def overrides(source, receipt):
    assert len(source) == len(receipt) == 64 and all(c in '0123456789abcdef' for c in source+receipt)
    bridge = (r.BASE/'bridge.py').read_bytes()
    clone = (stage.F/'clone.py').read_bytes()
    assert r.digest(bridge)==CHILD['files'][BRIDGE] and r.digest(clone)==CHILD['files'][CLONE]
    once = stage.checkpoint.one
    bridge = once(bridge, b"        assert successor(prior) and prior==c.get('latest') and prior['slot']==prev",
        f"""        assert prior==c.get('latest') and prior['slot']==prev
        if n==10:
            assert valid(prior) and prior['seam']==60448 and prior['turn']=={TURN}
            assert prior['stopReason']=='budget-stop' and prior['headroomStop'] and prior['halt']=='finished'
            assert prior['alive']==24 and prior['complete'] and not prior['more']
            assert prior['backup']['sha']=='{source}' and digest(prior)=='{receipt}'
            assert c.get('s009:job')=='{JOB}' and digest(c.get('{PAUSE}'))=='{b.digest(INTENT)}'
        else:
            assert successor(prior)""".encode())
    bridge = once(bridge, b"            assert c.get(physical(prev)+':claim')['stamp']==stamp and prior['more'] and not prior['complete']",
        b"""            assert c.get(physical(prev)+':claim')['stamp']==stamp
            if n!=10:assert prior['more'] and not prior['complete']""")
    clone = once(clone,b"    assert prior['turn'] >= 23541 and prior['stopReason']=='deadline' and not prior['failed']",
        f"""    assert prior['turn'] >= 23541 and not prior['failed']
    if sig=='{source}':
        assert prior['stopReason']=='budget-stop' and prior['turn']=={TURN} and prior['alive']==24
        assert hashlib.sha256((dest/'final.json').read_bytes()).hexdigest()=='{FINAL}'
    else:
        assert prior['stopReason']=='deadline'""".encode())
    for path, data in ((BRIDGE,bridge),(CLONE,clone)):
        compile(data,path,'exec')
    return {BRIDGE:bridge, CLONE:clone}


def verify_status(h):
    assert b.valid(h) and h['complete'] is True and h['more'] is False
    assert h['slot']==h['physical']=='s009' and h['seam']==60448
    assert h['turn']==TURN and (h['births'],h['deaths'],h['alive'])==(967,943,24)
    assert h['headroomStop'] and h['stopReason']=='budget-stop' and h['halt']=='finished'
    assert h['startedAt']==1798747412273 and h['now']==1798752778378
    assert h['now']/1000 > INTENT['at'] and INTENT['turn']<=TURN
    assert h['used'] < 119 and not h['failed'] and h['pending']==0
    assert h['transfer'].get('historyFailure') is None


def data_for(h, roster):
    verify_status(h)
    source, receipt = h['backup']['sha'], b.digest(h)
    overlay = overrides(source,receipt)
    marker = dict(parent=CHILD['version'],source=source,receipt=receipt,intent=INTENT,
                  roster=roster,turn=TURN,final=FINAL,firstSlot=10,verified=True,cost=0,
                  script=stage.sha(Path(__file__)),kernel=stage.sha(r.HERE/'roll_clothing.py'),
                  files={k:r.digest(v) for k,v in overlay.items()})
    marker['version']=b.digest(marker)
    return marker,overlay


def assert_idle(c, expected):
    arm = b.registered(c,b.STAMP)
    assert not b.stopped(c) and not c.get('failure')
    assert c.get(KEY)==CHILD and c.get(b.RELEASE)==r.PARENT and c.get(ADDENDUM)==expected
    assert c.get(PAUSE)==INTENT and c.get('s009:job')==JOB==INTENT['job']
    assert c.get('s009:claimed')['hash']==b.NATIVE and c.get('s009:claim')['stamp']==b.STAMP
    assert arm['app']==PREDECESSOR['app']==modal.App.lookup(b.NAME,create_if_missing=False).app_id
    assert arm['function']==PREDECESSOR['function']==modal.Function.from_name(b.NAME,'active').hydrate().object_id
    for name in (b.NAME, b.LEGACY, 'ohol-west89-ongoing'):
        s = modal.Function.from_name(name,'active').get_current_stats()
        assert not s.num_running_inputs and not s.backlog
    for suffix in ('claim','claimed','job','status','dispatch','dispatch-uncertain','startup-failure',
                   'unverified','owner-close','admission-release','clothing-release','early-clothing-release'):
        assert c.get('s010:'+suffix) is None, suffix
    h = c.get('s009:status')
    verify_status(h)
    p = c.get('progress')
    assert p['slot']=='s009' and p['healthy'] and p['finished'] and p['reason']=='budget-stop'
    assert c.get('latest')==h and c.get('s008:status')['cumulativeMicro']+round(h['used']*1e6)==h['cumulativeMicro']==p['micro']
    roster=r.digest(b.roster(h))
    assert not b.stopped(c)
    return arm,h,roster


def verify_seal(h):
    vol=modal.Volume.from_name(b.SERIES)
    prefix='s009/'+b.GAME+'/'
    assert b''.join(vol.read_file(prefix+'complete.sha256')).decode().split()==[h['backup']['sha'],'complete.tar.gz']
    sizes={Path(row.path).name:row.size for row in vol.listdir(prefix)}
    assert sizes['complete.tar.gz']==h['backup']['bytes']
    fast=h['backup'].get('resume')
    if fast:
        assert fast['source']==h['backup']['sha'] and sizes['resume.tar.gz']==fast['bytes']>0
    print('Sealed save',h['turn'],h['alive'],h['backup']['bytes'],'fast transfer',bool(fast),flush=True)


def preserve_done(c):
    job=c.get('archive-job')
    assert job and job!='fc-01MB31DQKTKNTZHWEHYE74X8YC'
    result=modal.FunctionCall.from_id(job).get(timeout=0)
    assert result==[b.GAME]
    return job


def deploy(c):
    assert not RECEIPT.exists() and not APPROVED.exists()
    files=original_files()
    arm,h,roster=assert_idle(c,None)
    verify_seal(h)
    marker,delta=data_for(h,roster)
    ancestors=previous.lineage(c)+(r.PARENT,)
    active=previous.with_observer(kernel(ancestors,CHILD,marker),CHILD['spectator'])
    sys.path.insert(0,str(WEST.parent/'v38-proxy'))
    import check
    assert check.available()>1
    secret=modal.Secret.from_dict({'OPENROUTER_API_KEY':check.key()})
    app=modal.App(b.NAME,include_source=False)
    with tempfile.TemporaryDirectory() as tmp:
        image=r.image(tmp,{**files,**delta})
        volume=modal.Volume.from_name(b.SERIES)
        fn=app.function(image=image,cpu=(1.25,5),memory=(6144,45056),timeout=72500,
            serialized=True,nonpreemptible=True,max_containers=1,single_use_containers=True,retries=0,
            volumes={'/series':volume},secrets=[secret],name='active')(active)
        assert data_for(h,roster)==(marker,delta) and assert_idle(c,None)==(arm,h,roster)
        with APPROVED.open('x') as f:json.dump(marker,f,indent=2)
        assert c.put(ADDENDUM,marker,skip_if_exists=True)
        with modal.enable_output():app.deploy(strategy='rolling')
        assert app.app_id==arm['app'] and fn.object_id==arm['function']
    assert assert_idle(c,marker)==(arm,h,roster)
    with RECEIPT.open('x') as f:json.dump(dict(at=time.time(),app=app.app_id,function=fn.object_id,release=marker),f,indent=2)
    print('Updated dispatcher. No submission yet.',flush=True)


def resume(c):
    assert not STARTED.exists()
    prior=json.loads(RECEIPT.read_bytes())
    marker=prior['release']
    arm,h,roster=assert_idle(c,marker)
    assert prior['app']==arm['app'] and prior['function']==arm['function']
    assert marker==json.loads(APPROVED.read_bytes())==data_for(h,roster)[0]
    verify_seal(h)
    saved=preserve_done(c)
    sys.path.insert(0,str(WEST.parent/'v38-proxy'))
    import check
    assert check.available()>1 and not b.stopped(c)
    job=b.spawn(c,10,arm)
    with STARTED.open('x') as f:json.dump(dict(at=time.time(),job=job,archive=saved,turn=TURN),f,indent=2)
    print('Handoff',job,flush=True)


if __name__=='__main__':
    os.umask(0o077)
    c=modal.Dict.from_name(b.SERIES)
    {'deploy':deploy,'resume':resume}[sys.argv[1]](c)

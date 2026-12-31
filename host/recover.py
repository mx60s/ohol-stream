"""Only follow up a confirmed failed s008 keyless rehearsal, using the original full save.
No submission if the first verifier succeeded, was cancelled or is still running.
No redeploy or new dispatch if a receipt is missing during an uncertain step.
"""
from pathlib import Path
import sys,time,json,os,fcntl,modal
import stage,deploy,bridge as b
from follow import D,step,seal

def recover(resume=False):
    assert __debug__ and Path.cwd()==D
    guard=(D/'recover.lock').open('a')
    fcntl.flock(guard,fcntl.LOCK_EX|fcntl.LOCK_NB)
    c=modal.Dict.from_name(b.SERIES)
    assert not (D/'rolled.json').exists()
    deploy.safe(c,None)
    assert stage.ready(c)
    token=seal()
    marker=D/'recovery-start.json'
    if not resume:
        assert not (D/'verifier-job.json').exists() and not (D/'proof.json').exists()
        with marker.open('x') as file:json.dump(dict(pin=token,at=time.time(),pid=os.getpid()),file)
        old=json.loads((D.parent/'reconnect89'/'verifier-job.json').read_bytes())
        assert old['worker']=='fc-01MB6QXH4M7WCJJREAZBB19VDZ'
        print('Waiting on previously submitted verifier. No changes until failure is confirmed.',time.asctime(),flush=True)
        try:modal.FunctionCall.from_id(old['worker']).get(timeout=7000)
        except RuntimeError as exc:
            if str(exc)!='mock admission': raise
        else:raise RuntimeError('Existing verifier completed successfully, no action.')
        print('Prior mock failed. Checking for idle writers and unchanged public head.',time.asctime(),flush=True)
        assert seal()==token
        step('stage.py')
    else:
        assert json.loads(marker.read_bytes())['pin']==token
        stage.original_failed(c)
        job=json.loads((D/'verifier-job.json').read_bytes())
        assert job['files']==stage.digest()
        data=modal.FunctionCall.from_id(job['worker']).get(timeout=11200)
        assert data['published'] and data['verified'] and data['turn']==60448 and data['cost']==0
        file=D/'proof.json'
        if file.exists():assert json.loads(file.read_bytes())==data
        else:
            with file.open('x') as out:json.dump(data,out,indent=2)
    print('Proof available, running standard pinned deployment and single dispatch',time.asctime(),flush=True)
    time.sleep(2)
    assert seal()==token
    step('deploy.py','check')
    assert seal()==token
    step('deploy.py','apply')
    worker=json.loads((D/'verifier-job.json').read_bytes())['worker']
    version=json.loads((D/'rolled.json').read_bytes())['release']['version']
    step('promote.py','check',worker,version)
    assert seal()==token
    step('promote.py','apply',worker,version)
    assert c.get('s009:job') and not c.get('s009:dispatch-uncertain')
    assert not b.stopped(c) and b.unhandled_error(c) is None
    step('../ongoing/refresh.py','s008',required=False)
    first=time.monotonic()
    while time.monotonic()-first<8000:
        assert not b.stopped(c) and not c.get('failure') and b.unhandled_error(c) is None
        h=c.get('s009:status') or {}
        if h.get('phase')=='playing' and h['turn']>60448 and h['verified']>0:break
        assert not h.get('failed') and not h.get('halt') and not c.get('s009:startup-failure')
        time.sleep(25)
    else:raise TimeoutError('Check ongoing load. Never resubmit.')
    print('Game playing',h['turn'],h['alive'],time.asctime(),flush=True)
    assert seal()==token
    step('patrol/deploy_patrol.py','ready')
    step('patrol/deploy_patrol.py','launch')
    print('One verified writer and its cloud observer',time.asctime(),flush=True)
if __name__=='__main__':
    assert __debug__ and sys.argv[1:] in [['wait'],['reattach']]
    recover(sys.argv[1]=='reattach')

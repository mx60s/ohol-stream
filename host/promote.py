"""One-time West 89 s008 publication repair. This file does not deploy code.

Run with the project Modal Python from this folder, using the same arguments
for both commands. Never call the active function by hand.

    python -B promote.py check fc-VERIFIER_JOB RECONNECT_RELEASE_SHA
    python -B promote.py apply fc-VERIFIER_JOB RECONNECT_RELEASE_SHA

The separate, completed verifier must already have published the verified
reader. Its returned dict supplies source, bytes, roster, native, alive,
turn, reconnected, mockTurn, verified and published. The new writer release
must be installed and recorded at handoff89:reconnect-v1. Neither an archive
filename alone nor a local copy of a verifier's response can authorize play.

check is read-only. apply preserves the original error and three prior records,
updates publication bookkeeping, acknowledges only this incident, then uses
the existing single-dispatch protocol for s009. A partial bookkeeping update
can resume with the same arguments. Any dispatch receipt or ambiguity blocks
resubmission, including a missing reply from the platform.
"""
import hashlib
import json
from pathlib import Path
import re
import sys
import time
import modal
import bridge as b

if not __debug__:
    raise RuntimeError('Assertions required')

FIELDS='source bytes roster native alive turn reconnected mockTurn verified published'.split()
NEXT='s009'
RESERVED='dispatch dispatch-uncertain job claimed claim status startup-failure admission-release reader-release transfer-release reconnect-release'.split()


def guard(c):
    assert not b.stopped(c) and not c.get('failure') and c.get(b.POST_ERROR) is None
    assert not c.get('s008:owner-close') and not c.get('s009:owner-close')
    assert all(c.get(NEXT+':'+k) is None for k in RESERVED), 'Existing or uncertain s009. Do not resubmit.'


def idle(c, version):
    guard(c)
    release=c.get(b.RELEASE)
    assert release['version']==version and release['firstSlot']==9 and release['parent']==b.TRANSFER
    assert hashlib.sha256(Path(b.__file__).read_bytes()).hexdigest()==release['files']['/opt/driver/bridge.py']
    arm=c.get('recovery89:armed')
    assert arm['stamp']==b.STAMP
    assert modal.App.lookup(b.NAME,create_if_missing=False).app_id==arm['app']
    for name in (b.NAME,b.LEGACY,'ohol-west89-ongoing'):
        worker=modal.Function.from_name(name,'active').hydrate()
        if name==b.NAME:
            assert worker.object_id==arm['function']
        stats=worker.get_current_stats()
        assert stats.num_running_inputs==0 and stats.backlog==0, 'Writer active or queued'


def verify_public_and_seal(plan):
    h=b.validate_plan(plan)
    raw=b.roster(h)
    assert hashlib.sha256(raw).hexdigest()==plan['proof']['roster']
    idx=json.loads(raw)
    assert sum(a['turns'] for a in idx['agents'])==idx['lastSeq']+1
    assert {a['agent']+'.bin' for a in idx['agents']}==set(idx['fileDigests'])
    assert len(idx['fileDigests'])==h['births']
    volume=modal.Volume.from_name(b.SERIES)
    root='s008/'+b.GAME+'/'
    entry,=volume.listdir(root+'complete.tar.gz')
    assert entry.size==h['backup']['bytes']
    assert b''.join(volume.read_file(root+'complete.sha256')).decode().split()==[h['backup']['sha'],'complete.tar.gz']
    return h


def prepare(c,worker,version,proof):
    assert re.fullmatch(r'fc-[A-Za-z0-9]+',worker) and re.fullmatch('[a-f0-9]{64}',version)
    idle(c,version)
    evidence={k:proof[k] for k in FIELDS}
    assert proof.get('cost',0)==0 and proof.get('slot','s008')=='s008'
    plan=c.get(b.PLAN)
    if plan is None:
        assert c.get(b.RESOLVED) is None
        b.preflight(c)
        plan=dict(worker=worker,version=version,proof=evidence,at=time.time(),
                  status=c.get('s008:status'),progress=c.get('progress'),
                  latest=c.get('latest'),error=c.get('recovery89:error'))
    assert (plan['worker'],plan['version'],plan['proof'])==(worker,version,evidence)
    assert c.get('recovery89:error')==plan['error'] and c.get('s008:job')==b.EIGHT
    assert c.get(b.RESOLVED) in (None,b.digest(plan))
    h=verify_public_and_seal(plan)
    progress=dict(plan['progress'],at=plan['at'],healthy=True,finished=False)
    changes=[('s008:status',plan['status'],h),('latest',plan['latest'],h),('progress',plan['progress'],progress)]
    for key,old,new in changes:
        assert c.get(key) in (old,new), 'Unexpected change to '+key
    assert c.get('s008:claimed')['hash']==b.NATIVE and c.get('s008:claim')['stamp']==b.STAMP
    assert c.get('s008:dispatch')['stamp']==b.STAMP and c.get('s008:startup-failure') is None
    previous=c.get('s007:status')
    assert b.successor(previous) and previous['turn']==h['seam'] and previous['backup']['sha']==b.S007
    assert h['cumulativeMicro']==previous['cumulativeMicro']+round(h['used']*1e6)
    return plan,changes


def promote(c,worker,version,proof,*,apply=False):
    plan,changes=prepare(c,worker,version,proof)
    if not apply:
        return dict(verified=True,slot='s008',turn=60448,alive=24,submitted=False)
    guard(c)
    if not c.put(b.PLAN,plan,skip_if_exists=True):
        assert c.get(b.PLAN)==plan
    for key,old,new in changes:
        guard(c)
        assert c.get('recovery89:error')==plan['error']
        value=c.get(key)
        if value!=new:
            assert value==old and c.get(b.RESOLVED) is None
            c.put(key,new)
    idle(c,version)
    assert all(c.get(key)==new for key,old,new in changes)
    assert c.get(b.PLAN)==plan and c.get('recovery89:error')==plan['error']
    verify_public_and_seal(plan)
    guard(c)
    if not c.put(b.RESOLVED,b.digest(plan),skip_if_exists=True):
        assert c.get(b.RESOLVED)==b.digest(plan)
    arm=b.registered(c,b.STAMP)
    guard(c)
    assert c.get('latest')==c.get('s008:status')==b.corrected(plan['status'])
    result=b.spawn(c,9,arm)
    return dict(slot=NEXT,result=result,confirmed=isinstance(result,str) and result.startswith('fc-'))


def main(argv):
    mode,worker,version=argv
    assert mode in ('check','apply') and re.fullmatch(r'fc-[A-Za-z0-9]+',worker)
    proof=modal.FunctionCall.from_id(worker).get(timeout=0)
    c=modal.Dict.from_name(b.SERIES)
    print(json.dumps(promote(c,worker,version,proof,apply=mode=='apply')),flush=True)


if __name__=='__main__':
    main(sys.argv[1:])

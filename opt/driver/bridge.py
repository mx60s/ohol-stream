"""West 89 continuation. This module has no entry point to start a new world."""
from pathlib import Path
import hashlib,json,time,traceback,re
import modal
SERIES='ohol-west89-continuations'
GAME='v38-89-west'
NAME='ohol-west89-recovery'
LEGACY='ohol-west89-resume1214'
FEED='ohol-west-harvest-public-study89'
ARCHIVE='ohol-west89-recovery-archive'
MODEL='deepseek/deepseek-v4.1-flash-1214'
NATIVE='1ebc79df6249f4dd75a955872798accf273046285d43e04a307e85b833a4915d'
S005='686c336e21f740423e1d39528025be1a9ea46bb19eea9057c43041d22d61df84'
S006_JOB='fc-01MB25D2W8B6ZW3S16M9ZGM747'
PREVIOUS='91da7c266bda34025c726da9de6c5c5c0ff683e834efd135ab9d545724f2203f'
SECONDS=43200
def stopped(c):
    return bool(c.get('STOP') or c.get(GAME+':stop'))
def valid(h):
    backup=h.get('backup') or {}
    return (isinstance(backup.get('sha'),str) and re.fullmatch(r'[a-f0-9]{64}',backup['sha']) is not None
      and type(backup.get('bytes')) is int and 0<backup['bytes']<130*2**30 and h.get('id')==GAME and h.get('model')==MODEL and h.get('phase')=='stopped'
      and h.get('failed') is False and h.get('committed') is True and h.get('pending')==0
      and h['backup']['name']=='complete' and h['turn']==h['exported']>h['seam']
      and 0<=h['alive']==h['births']-h['deaths']<=24 and h['calls']['missingCost']==0)
def successor(h):
    return bool(valid(h) and not h.get('headroomStop') and h['alive']>0 and h['stopReason']=='deadline' and h['halt'] in ('finished','deadline'))
ORIGINAL='927f7952730f53021fde7e6ffbb97ae7cefaa2d9a3a52e7c748b85e8685ed05d'
SEALED='8493b5fcd8bb4f2f6e2e0b67c87740fac73e6c51b632b841352bf8163add157f'
ABORTED='187050f75fc07001e777d62bf28d0d03a7622f052f7f4be5b330582b4da51279'
ROSTER='dc514cd2eb549ddc44b254d9a979c332b219167a19b08432318ef816d1adf64c'
FIRST='fc-01MB31HKH3B9HQJWA4ZYCQQSX2'
EIGHT='fc-01MB5820DQEXMWT26FYHMM6CCT'
STAMP='c051737afa7e5b3ea501f98fdfb420180d07a861f7e28dee22070f5feac0250f'
TRANSFER='15fb9c529663566b9d89503e15af0067bcbcee88fc6c16626d25f9eace52be00'
S007='14ff008e13b5fb623242d6839e285716895678a4fbdb49eba25aed2488f88025'
RELEASE='handoff89:reconnect-v1'
PLAN='handoff89:s008-plan-v1'
RESOLVED='handoff89:s008-resolved-v1'
POST_ERROR='recovery89:post-error'

def digest(plan):
    return hashlib.sha256(json.dumps(plan,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()

def corrected(old):
    # Only publication failed. The saved clock, population, cost and original
    # archive receipt must be identical after reviewing the finished export.
    return dict(old,exported=60448,more=True,complete=False)

def validate_end(old,progress,error):
    assert __debug__ and set(error)=={'slot','module','line','kind','at'}
    assert (error['slot'],error['module'],error['line'],error['kind'])==('s008','bridge.py',179,'ValueError')
    assert old['slot']==old['physical']==progress['slot']=='s008'
    assert old['turn']==60448 and old['seam']==46366 and old['alive']==24
    assert old['seam']<=old['exported']<old['turn'] and old['cohort']==1
    assert old['more'] is old['complete'] is False and successor(corrected(old))
    assert old['headroomStop'] is False and old['attempts']>=old['verified']>0 and 0<old['used']<=120
    assert progress['finished'] is True and progress['healthy'] is False
    assert progress['micro']==old['cumulativeMicro'] and progress['reason']==old['stopReason']
    assert progress['halt']==old['halt'] and error['at']>=progress['at']>=old['at']>0

def validate_plan(plan):
    """Pure evidence check shared by the promoter, future writers and patrol."""
    old=plan['status']
    validate_end(old,plan['progress'],plan['error'])
    proof=plan['proof']
    assert proof['verified'] is proof['published'] is True
    assert proof['turn']==old['turn']<proof['mockTurn'] and type(proof['mockTurn']) is int
    assert proof['reconnected']==proof['alive']==old['alive'] and proof['native']==NATIVE
    assert proof['source']==old['backup']['sha'] and proof['bytes']==old['backup']['bytes']
    assert re.fullmatch('[0-9a-f]{64}',proof['roster']) and re.fullmatch('[0-9a-f]{64}',plan['version'])
    assert re.fullmatch('fc-[a-zA-Z0-9]+',plan['worker']) and plan['at']>=plan['error']['at']
    previous=plan['latest']
    assert previous['id']==GAME and previous['model']==MODEL
    if previous['slot']=='s008':
        assert previous['physical']=='s008' and previous['seam']==old['seam']
        assert previous['phase']=='playing' and not previous.get('failed') and not previous.get('committed')
        assert previous['backup']['name'].startswith('partial-') and previous['turn']<=old['turn']
    else:
        assert previous['slot']=='s007' and previous['turn']==old['seam'] and previous['backup']['sha']==S007
    return corrected(old)

def unhandled_error(c):
    """Only the exact reviewed exporter failure may coexist with a new job."""
    later=c.get(POST_ERROR)
    if later is not None:return later or {'slot':'s009','kind':'invalid error record'}
    original=c.get('recovery89:error')
    try:
        plan=c.get(PLAN)
        assert __debug__ and original and original==plan['error'] and c.get(RESOLVED)==digest(plan)
        fixed=validate_plan(plan)
        assert c.get(RELEASE)['version']==plan['version'] and c.get('s008:job')==EIGHT
        actual=c.get('s008:status')
        # A STOP between sessions may have closed this exact published save.
        assert actual==fixed or (stopped(c) and actual==dict(fixed,more=False,complete=True))
    except (AssertionError,KeyError,TypeError,ValueError):
        return original or {'slot':'s008','kind':'missing review evidence'}
    return None

def preflight(c):
    """Read-only deployment precondition. Does not authorize a dispatch."""
    assert __debug__ and not stopped(c) and not c.get('failure') and c.get(POST_ERROR) is None
    assert c.get('s008:job')==EIGHT and c.get('s008:claimed')['hash']==NATIVE
    assert c.get('s008:claim')['stamp']==c.get('s008:dispatch')['stamp']==STAMP
    assert c.get('s008:startup-failure') is None and c.get('s007r1:claim')['stamp']==STAMP
    assert c.get('handoff89:transfer-v1')['version']==TRANSFER
    old=c.get('s008:status')
    validate_end(old,c.get('progress'),c.get('recovery89:error'))
    prev=c.get('s007:status')
    assert successor(prev) and prev['turn']==old['seam'] and prev['backup']['sha']==S007
    assert prev['more'] and not prev['complete'] and prev['physical']=='s007r1'
    assert old['births']>=prev['births'] and old['deaths']>=prev['deaths']
    assert old['cumulativeMicro']==prev['cumulativeMicro']+round(old['used']*1e6)
    return _ancestry(c,STAMP)
def physical(slot):return 's007r1' if slot=='s007' else slot
def original(c,stamp):
    arm=c.get('ongoing:armed')
    p=c.get('ongoing:proof')
    assert __debug__ and arm['game']==GAME and arm['stamp']==stamp==p['stamp']
    assert arm['native']==p['native']==NATIVE and arm['seconds']==SECONDS and arm['capMicro'] is None
    assert p['source']==arm['source']==S005 and p['loaded']==23541 and p['turn']>23541
    assert p['code']==arm['code'] and not p['empty'] and p['cohort']==1 and p['rows']>217276
    assert c.get('s005:status')['backup']['sha']==S005 and c.get('s006:job')==S006_JOB
    assert c.get('s006:claim')['stamp']==PREVIOUS and not c.get('failure')
    return arm
def check_previous(c,h):
    original(c,ORIGINAL)
    assert c.get('s007:job')==FIRST and c.get('s007:claim')['stamp']==ORIGINAL
    assert c.get('s007:claimed')['hash']==NATIVE
    err=c.get('ongoing:error')
    assert (err['slot'],err['module'],err['line'],err['kind'])==('s007','bridge.py',171,'ValueError')
    assert h['backup']['sha']==ABORTED and h['slot']=='s007' and h['committed'] and not h['more'] and not h['complete']
    assert h['seam']==h['turn']==h['exported']==32105 and h['attempts']==h['verified']==h['used']==h['pending']==0
    prior=c.get('s006:status')
    assert successor(prior) and prior['complete'] and not prior['more'] and prior['turn']==32105 and prior['alive']==23
    assert prior['backup']['sha']==SEALED and prior['cumulativeMicro']==h['cumulativeMicro']==124612209
    assert prior['calls']==h['calls'] and prior['now']==h['now']
    assert c.get('ongoing:base')==dict(slot='s006',turn=32105,source=SEALED,stamp=ORIGINAL,roster=ROSTER)
    return prior
def _ancestry(c,stamp):
    check_previous(c,c.get('s007r0:status'))
    a=c.get('recovery89:armed')
    p=c.get('recovery89:proof')
    assert a['stamp']==p['stamp']==stamp and a['previous']==ORIGINAL
    assert a['game']==GAME and a['native']==p['native']==NATIVE and a['seconds']==SECONDS and a['capMicro'] is None
    assert a['code']==p['code'] and p['source']==a['source']==SEALED
    assert p['loaded']==32105 and p['turn']>32105 and p['rows']>217276 and p['cohort']==1 and not p['empty']
    return a
def registered(c,stamp):
    assert __debug__ and stamp==STAMP and unhandled_error(c) is None
    return _ancestry(c,stamp)
def error(c,slot,e):
    f=traceback.extract_tb(e.__traceback__)[-1]
    report=dict(slot=slot,module=Path(f.filename).name,line=f.lineno,kind=type(e).__name__,at=time.time())
    c.put(POST_ERROR,report,skip_if_exists=True)
    print('Controller needs review',report,flush=True)
def roster(h):
    raw=modal.Dict.from_name(FEED).get(GAME+'/agents.json')
    idx=json.loads(raw)
    assert idx['round']==h['turn'] and idx['phase']=='finished' and idx['run']=='pilot-'+GAME
    assert len(idx['agents'])==h['births'] and sum(a['alive'] for a in idx['agents'])==h['alive']
    return raw
def spawn(c,n,arm):
    if stopped(c):return 'owner stop'
    key=physical('s%03d'%n)
    assert n>=9 and not c.get(key+':claim') and not c.get(key+':job') and not c.get('failure')
    assert unhandled_error(c) is None and arm['stamp']==STAMP
    fn=modal.Function.from_name(NAME,'active').hydrate()
    assert fn.object_id==arm['function']
    if stopped(c):return 'owner stop'
    assert c.put(key+':dispatch',dict(stamp=arm['stamp'],at=time.time()),skip_if_exists=True)
    # The network can fail after the platform accepts a call. Never resend
    # automatically. A delivered call can identify itself on admission.
    try:
        job=fn.spawn(n,arm['stamp'])
        record_job(c,key,job.object_id)
        return job.object_id
    except Exception as exc:
        c.put(key+':dispatch-uncertain',dict(at=time.time(),kind=type(exc).__name__),skip_if_exists=True)
        return 'unconfirmed'
def record_job(c,key,job):
    assert job and isinstance(job,str)
    if not c.put(key+':job',job,skip_if_exists=True):
        assert c.get(key+':job')==job
def duplicate(c,key,stamp):
    seen=c.get(key+':claim')
    if seen is None:return False
    assert seen['stamp']==stamp
    return True
def stop_between(c,n):
    # No writer ever restarts a save after STOP. If STOP arrived during a
    # clone, publish its untouched predecessor exactly once.
    slot='s%03d'%(n-1)
    h=c.get('latest')
    if n>7 and h and h['slot']==slot and successor(h) and h.get('more') and h==c.get(slot+':status'):
        assert not c.get(physical('s%03d'%n)+':claimed')
        if c.put(slot+':owner-close',time.time(),skip_if_exists=True):
            final=dict(h,more=False,complete=True)
            c.put(slot+':status',final)
            c.put('latest',final)
            c.put('progress',dict(slot=slot,at=time.time(),finished=True,healthy=True,micro=h['cumulativeMicro'],reason='owner stop between sessions'))
            j=modal.Function.from_name(ARCHIVE,'preserve').spawn(int(time.time())+4800,[GAME])
            c.put('archive-job',j.object_id)
    elif n==7 and h and h['slot']=='s006' and h.get('complete') and c.get('progress')['slot']=='s007':
        c.put('progress',dict(slot=slot,at=time.time(),finished=True,healthy=True,micro=h['cumulativeMicro'],reason='owner stop during handoff'))
    return 'owner stop'
def active(n,stamp):
    import os,sys,asyncio
    c=modal.Dict.from_name(SERIES)
    assert type(n)==int and n>=9 and __debug__
    slot='s%03d'%n
    try:
        if stopped(c):return stop_between(c,n)
        key=physical(slot)
        if duplicate(c,key,stamp):return dict(slot=slot,duplicate=True)
        arm=registered(c,stamp)
        base=c.get('ongoing:base')
        assert base['stamp']==ORIGINAL and base['slot']=='s006' and base['turn']>23541
        assert c.get('s006:status')['backup']['sha']==base['source']
        prev='s%03d'%(n-1)
        prior=c.get(prev+':status')
        assert successor(prior) and prior==c.get('latest') and prior['slot']==prev
        assert prior['seam']==c.get('s%03d:status'%(n-2))['turn']
        used=prior['cumulativeMicro']
        assert used==c.get('s%03d:status'%(n-2))['cumulativeMicro']+round(prior['used']*1e6)
        raw=roster(prior)
        if n==9:
            assert hashlib.sha256(raw).hexdigest()==c.get(PLAN)['proof']['roster']
        if n==7:
            assert prior['turn']==base['turn'] and hashlib.sha256(raw).hexdigest()==base['roster']
            assert prior['complete'] and not prior['more']
        else:
            assert c.get(physical(prev)+':claim')['stamp']==stamp and prior['more'] and not prior['complete']
        if stopped(c):return stop_between(c,n)
        assert c.get(physical(slot)+':dispatch')['stamp']==stamp
        if not c.put(key+':claim',dict(at=time.time(),stamp=stamp),skip_if_exists=True):
            assert duplicate(c,key,stamp)
            return dict(slot=slot,duplicate=True)
        # After a missing receipt, record the job actually holding the claim.
        if not c.get(key+':job'):
            record_job(c,key,modal.current_function_call_id())
        os.environ['RL']='/output'
        os.environ['OHOL_API_BUDGET_USD']='120'
        sys.path.insert(0,'/opt/guard')
        import controller,check
        assert check.MODEL==MODEL and check.GAME==GAME
        v=modal.Volume.from_name(SERIES)
        v.reload()
        source=Path('/series')/physical(prev)/GAME/'complete.tar.gz'
        assert source.stat().st_size==prior['backup']['bytes']
        if stopped(c):return stop_between(c,n)
        c.put('progress',dict(slot=slot,started=time.time(),priorMicro=used,seconds=SECONDS))
        result=asyncio.run(controller.run(GAME,0,NATIVE,v,prior['backup']['sha'],source,SECONDS,slot))
        if result.get('aborted') and stopped(c):
            return stop_between(c,n)
        spent=used+round(result['used']*1e6)
        assert used<=spent<=used+120000000
        ok=bool(valid(result) and result.get('slot')==slot and result.get('seam')==prior['turn']
            and result.get('physical')==key and result['births']>=prior['births'] and result['deaths']>=prior['deaths'])
        more=bool(successor(result) and not stopped(c))
        more=more and ok
        result.update(more=more,complete=bool(ok and not more),cumulativeMicro=spent)
        c.put(slot+':status',result)
        if ok:c.put('latest',result)
        c.put('progress',dict(slot=slot,at=time.time(),finished=not more,healthy=ok,micro=spent,reason=result.get('stopReason'),halt=result.get('halt')))
        if not ok:raise ValueError('save validation')
        if more:
            if spawn(c,n+1,arm)=='owner stop':return stop_between(c,n+1)
        else:
            j=modal.Function.from_name(ARCHIVE,'preserve').spawn(int(time.time())+4800,[GAME])
            c.put('archive-job',j.object_id)
        return {k:result.get(k) for k in ('slot','turn','alive','complete','more','cumulativeMicro','halt')}
    except Exception as e:
        if stopped(c) and not c.get(physical(slot)+':claimed'):return stop_between(c,n)
        error(c,slot,e)
        raise RuntimeError('West 89 continuation requires review') from None

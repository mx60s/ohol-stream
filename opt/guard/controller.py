"""One independent hosted West colony. Only verified reader projections leave private storage."""
import sys,os,time,json,asyncio,contextlib,hashlib,re,shutil,traceback
from pathlib import Path
import modal,aiohttp,relay,policy,record
from rate import Ledger
import capsule,staged
from check import Route,CONCURRENCY
GAMES=('v38-89-west',)
def loaded(p):return json.loads(p.read_bytes())
def sha(data):return hashlib.sha256(data).hexdigest()
def safe_env():return dict(PATH=os.environ['PATH'],HOME='/opt/client',LANG='C.UTF-8')
def diagnose(g,where,e):
    frame=traceback.extract_tb(e.__traceback__)[-1]
    print(g,where,type(e).__name__,Path(frame.filename).name,frame.lineno,flush=True)
async def publish(g,feed,known):
    command=[sys.executable,'-BI','/opt/reader/export.py',g,'/output','/public']
    p=await asyncio.create_subprocess_exec(*command,env=safe_env(),stdin=-3,stdout=-1,stderr=-1)
    try:
        out,err=await asyncio.wait_for(p.communicate(),4800)
    except BaseException:
        with contextlib.suppress(ProcessLookupError):p.kill()
        await p.wait();raise
    if p.returncode:
        line=err.decode(errors='replace').splitlines()
        if line and re.fullmatch(r'Snapshot held\. \w+ [\w.]+ \d+',line[-1]):print(g,line[-1],flush=True)
        raise ValueError('snapshot pending')
    report=json.loads(out)
    assert report['pilot']==g and not report.get('fixture') and report['mode']=='relay'
    folder=Path('/public')/g
    body=(folder/'agents.json').read_bytes();roster=json.loads(body)
    assert roster['run']=='pilot-'+g and roster['round']==report['round']
    assert {a['agent']+'.bin'for a in roster['agents']}==set(roster['fileDigests'])
    for fn,sig in roster['fileDigests'].items():
        assert re.fullmatch(r'a\d{2}\.\d{1,4}\.bin',fn)
        if known.get(fn)==sig:continue
        payload=(folder/fn).read_bytes()
        assert sha(payload)==sig and payload[:2]==b'\x1f\x8b'
        await feed.put.aio(g+'/'+fn,payload)
        known[fn]=sig
    await feed.put.aio(g+'/agents.json',body)
    return roster['round']
async def run(g,delay,expected,storage,originSha,src,seconds,slot):
    assert g in GAMES and delay==GAMES.index(g)*12 and __debug__
    assert src is not None and int(slot[1:])>=7 and 0<seconds<=43200

    relay.DURATION=seconds
    auth=Route.consume()
    physical='s007r1' if slot=='s007' else slot
    os.environ['SERIES_DEST']='/series/'+physical
    assert sha(Path('/opt/ohol/OneLife/server/OneLifeServer').read_bytes())==expected
    os.umask(0o077)
    ctrl=modal.Dict.from_name('ohol-west89-continuations',create_if_missing=True)
    feed=modal.Dict.from_name('ohol-west-harvest-public-study89',create_if_missing=True)
    game=Path('/output')/g;root=game/'runs'/g
    assert not game.exists() and not (Path(os.environ['SERIES_DEST'])/g).exists()
    assert not await ctrl.get.aio('STOP') and not await ctrl.get.aio(g+':stop')
    raw=await feed.get.aio(g+'/agents.json')
    if slot=='s001':
        assert raw is None and src is None
        prior=dict(round=0)
    else:
        prior=json.loads(raw)
        assert prior['run']=='pilot-'+g and prior['round']>0 and prior['phase']=='finished' and src is not None
    await asyncio.sleep(delay)
    game.mkdir(parents=True)
    from clone import clone
    assert isinstance(originSha,str) and re.fullmatch('[0-9a-f]{64}',originSha)
    prev='s%03d:status'%(int(slot[1:])-1)
    predecessor=await ctrl.get.aio(prev)
    assert predecessor['committed'] and predecessor['backup']['sha']==originSha
    transfer=predecessor['backup'].get('resume')
    loading=time.monotonic()
    info=await asyncio.to_thread(clone,g,originSha,src=src,seconds=seconds,receipt=transfer)
    timing={'fast':info['deferred'],'loadSeconds':round(time.monotonic()-loading,2)}
    print('State restored',timing,flush=True)
    assert not info['extinct'] and info['cohort']==1
    if await ctrl.get.aio('STOP') or await ctrl.get.aio(g+':stop'):
        return dict(aborted=True)
    seam=info['round']
    assert prior['round']==seam
    info0=info
    costs=Ledger(game/'receipts.jsonl')
    relay.STOP=(game/'STOP',root/'STOP')
    def log(file):
        def save(k,c):
            with (game/file).open('ab')as f:f.write(relay.encode(dict(at=time.time(),kind=k,counts=c))+b'\n')
        return save
    Relay=policy.install(relay,log('compression.jsonl'),log('wording.jsonl'))
    public_at=prior['round'];backup={};known={};previous={}
    done=asyncio.Event()
    from starvation import native_cluster
    output=Path(os.environ['SERIES_DEST'])/g
    first_action=asyncio.Event()
    history=asyncio.Event()
    builder=None
    async def background():
        nonlocal builder
        await first_action.wait()
        if info['deferred']:
            # At this point the native reload has moved the prior final into
            # segments/. Do not overwrite live data or make partial input public.
            for attempt in range(3):
                try:
                    timing['hydrated']=await asyncio.to_thread(capsule.hydrate,game,src,originSha,transfer)
                    print('History verified',timing['hydrated'],flush=True)
                    break
                except Exception as e:
                    diagnose(g,'history',e)
                    if attempt==2:
                        timing['historyFailure']=True
                        (game/'STOP').touch(exist_ok=True)
                        raise
                    await asyncio.sleep(3)
        try:
            builder=staged.Builder(game,output,seam).start()
        except Exception as e:
            diagnose(g,'background archive',e)
        history.set()
    async def reporter():
        nonlocal public_at
        while not done.is_set():
            try:
                if history.is_set() and (root/'identity.json').is_file() and loaded(root/'status.json')['turn']>seam:
                    public_at=await publish(g,feed,known)
            except Exception as e:diagnose(g,'export',e)
            try:await asyncio.wait_for(done.wait(),15 if public_at else 4)
            except asyncio.TimeoutError:pass
    async def save(final):
        nonlocal backup,previous
        assert history.is_set()
        if final:
            saving=time.monotonic()
            try:
                if builder is None:raise RuntimeError('ordinary archive')
                state,data=await asyncio.to_thread(builder.finish)
            except Exception as e:
                diagnose(g,'full archive fallback',e)
                if builder:await asyncio.to_thread(builder.abort)
                state,data=await asyncio.to_thread(record.pack,g,previous,True)
            timing['saveSeconds']=round(time.monotonic()-saving,2)
            begin=time.monotonic()
            try:
                data['resume']=await asyncio.to_thread(capsule.capsule,game,output,data['sha'])
            except Exception as e:
                diagnose(g,'resume fallback',e)
            timing['capsuleSeconds']=round(time.monotonic()-begin,2)
            await storage.commit.aio()
            timing['commitSeconds']=round(time.monotonic()-saving,2)
        else:
            state,data=await asyncio.to_thread(record.pack,g,previous,False)
            if builder:await asyncio.to_thread(builder.pause)
            try:await storage.commit.aio()
            finally:
                if builder:builder.resume()
        previous=state;backup=data
    async def saver():
        while not done.is_set():
            try:await asyncio.wait_for(done.wait(),240 if backup else 75)
            except asyncio.TimeoutError:
                if not history.is_set():continue
                try:await save(False)
                except Exception as e:diagnose(g,'save',e)
    async with aiohttp.ClientSession(trust_env=False,connector=aiohttp.TCPConnector(limit=CONCURRENCY,keepalive_timeout=20))as client:
        for trial in range(3):
            try:await relay.ready(client,auth);break
            except Exception as e:
                diagnose(g,'preflight',e)
                if trial==2:raise RuntimeError('API preflight failed') from None
                await asyncio.sleep(3)
        # STOP can arrive after unpacking, including during route preflight.
        if await ctrl.get.aio('STOP') or await ctrl.get.aio(g+':stop'):
            return dict(aborted=True)
        assert await ctrl.put.aio(physical+':claimed',dict(start=time.time(),hash=expected),skip_if_exists=True)
        started=time.monotonic()
        srv=Relay(g,costs,client,auth)
        released=None
        async def owner_watch():
            # Independent of reports. A reader, packing or status error must
            # not prevent a latched stop from reaching the server.
            while not done.is_set():
                try:
                    if await ctrl.get.aio('STOP') or await ctrl.get.aio(g+':stop'):
                        srv.halt='stop requested'
                        (game/'STOP').touch(exist_ok=True)
                        return
                except Exception as e:diagnose(g,'owner check',e)
                try:await asyncio.wait_for(done.wait(),10)
                except asyncio.TimeoutError:pass
        async def deadline_monitor():
            while not done.is_set():
                if srv.stopped():
                    (game/'STOP').touch(exist_ok=True)
                    return
                # Request a clean stop at the next act boundary before hitting the
                # hard reservation limit. Exclude holds for calls in flight.
                settled=costs.used-sum(p[1] for p in costs.pending.values())
                if min(costs.budget,srv.credit_ceiling)-settled<900000:
                    (game/'NEXT').touch(exist_ok=True)
                try:await asyncio.wait_for(done.wait(),1)
                except asyncio.TimeoutError:pass
        env=safe_env();env['OHOL_AUTHORIZE_PAID_PILOT']=g
        tasks=[];proc=None;bg=None
        async def report(state,complete=False):
            info=dict(id=g,slot=slot,physical=physical,transfer=dict(timing),complete=False,seam=seam,cohort=info0['cohort'],at=time.time(),exported=public_at,backup=backup,committed=complete,
             released=released,verified=costs.accepted,verifiedLives=len(srv.lives),halt=srv.halt,creditUSD=srv.credit_usd,headroomStop=(game/'NEXT').exists(),used=costs.used/1e6,pending=len(costs.pending),attempts=costs.n,throttled=srv.throttled,
             errors=srv.failures,**{k:state.get(k) for k in ['roles','turn','phase','alive','births','deaths','calls','stopReason','failed','startedAt','deadline','model','now']})
            await ctrl.put.aio(slot+':status',info)
            # Only advertise live, nonterminal snapshots here. The driver
            # alone may promote a final archive after full validation.
            if (backup and public_at>seam and not complete and backup.get('name','').startswith('partial-')
                and state.get('phase')=='playing' and not state.get('failed') and not srv.halt):
                await ctrl.put.aio('latest',info)
            return info
        try:
            route=await srv.start()
            with (game/'client.log').open('xb')as f:
                proc=await asyncio.create_subprocess_exec('/bin/bash','/opt/client/run.sh',g,str(seconds),
                        env=env,cwd='/opt/client',stdin=-1,stdout=f,stderr=f)
                proc.stdin.write(relay.encode(route)+b'\n')
                await proc.stdin.drain();proc.stdin.close()
            bg=asyncio.create_task(background())
            tasks=[asyncio.create_task(owner_watch()),asyncio.create_task(deadline_monitor()),asyncio.create_task(reporter()),asyncio.create_task(saver())]
            ping=last=0;progress=started;starvation_reported=False
            while proc.returncode is None:
                state=loaded(root/'status.json') if (root/'status.json').is_file() else {}
                if state.get('startedAt')==info['priorStart']:state={}
                now=time.monotonic()
                if state:
                    assert state['id']==g and not state['mock'] and state['model']==relay.MODEL
                    if state.get('turn',0)>seam and not first_action.is_set():
                        timing['firstActionSeconds']=round(time.monotonic()-loading,2)
                        first_action.set()
                    if state['now']!=last:progress=now;last=state['now']
                    if now-progress>330:srv.halt='stalled'
                elif now-started>125:srv.halt='startup'
                if now>=ping:
                    ping=now+10
                    # Check the game independently of reader availability or export latency.
                    if not srv.halt and state.get('deaths',0)>=3 and not starvation_reported:
                        try:
                            reason=native_cluster(root,state)
                            if reason:
                                # Record a cluster for study. West 89 continues while descendants are alive.
                                await ctrl.put.aio(g+':starvation',reason);starvation_reported=True
                        except Exception as e:diagnose(g,'starvation',e)
                    try:
                        await report(state)
                        # The owner stop is polled independently of publication.
                    except Exception as e:diagnose(g,'status',e)
                if shutil.disk_usage(game).free<32*1024**3:srv.halt='disk'
                if srv.stopped():
                    (game/'STOP').touch(exist_ok=True)
                    break
                try:await asyncio.wait_for(proc.wait(),1)
                except asyncio.TimeoutError:pass
        finally:
            done.set()
            if not srv.halt:srv.halt='finished'
            if proc and proc.returncode is None:
                (game/'STOP').touch(exist_ok=True)
                try:await asyncio.wait_for(proc.wait(),50)
                except asyncio.TimeoutError:
                    proc.terminate()
                    with contextlib.suppress(asyncio.TimeoutError):await asyncio.wait_for(proc.wait(),20)
            if hasattr(srv,'runner'):await srv.runner.cleanup()
            await asyncio.gather(*tasks,return_exceptions=True)
            state=loaded(root/'final.json') if (root/'final.json').exists() else {}
            # An unchanged predecessor final.json is not a new game or bill.
            if state.get('turn',0)<=seam and costs.n==0:
                if bg and not first_action.is_set():
                    bg.cancel()
                    await asyncio.gather(bg,return_exceptions=True)
                logpath=game/'client.log'
                matches=re.findall(r'(?:pilot[.]mts|restore[.]mjs):[0-9]+:[0-9]+',logpath.read_text(errors='ignore')[-8000:]) if logpath.exists() else []
                await ctrl.put.aio(physical+':startup-failure',dict(seam=seam,at=time.time(),locations=matches[-10:]))
                raise ValueError('No new player actions')
            first_action.set()
            if bg is None:bg=asyncio.create_task(background())
            try:
                await bg
                assert history.is_set()
            except Exception:
                # Preserve this worker's own state in quarantine. A failed
                # historical read never advances 'latest' or creates a successor.
                os.environ['SERIES_DEST']=str(output.parent/'unverified')
                _,held=await asyncio.to_thread(record.pack,g,{},True)
                await storage.commit.aio()
                await ctrl.put.aio(physical+':unverified',held)
                raise
            exporting=time.monotonic()
            if state.get('turn',0)>seam:
                for attempt in range(3):
                    try:public_at=await publish(g,feed,known);break
                    except Exception as e:diagnose(g,'end export',e);await asyncio.sleep(3)
            timing['finalExportSeconds']=round(time.monotonic()-exporting,2)
            try:await report(state)
            except Exception as e:diagnose(g,'end status',e)
            for attempt in range(3):
                try:await save(True);break
                except Exception as e:diagnose(g,'end backup',e);await asyncio.sleep(3)
            final=await report(state,backup.get('name')=='complete')
            print('End',g,state.get('turn'),state.get('stopReason'),public_at,costs.used,flush=True)
        return final

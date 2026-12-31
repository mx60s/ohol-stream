"""Read only. Compare server, backup, publication, receipts and task health independently."""
import datetime,sys,time,concurrent.futures,json,modal
from pathlib import Path
from zoneinfo import ZoneInfo
from writer import RECOVERY,empty_clone,physical
HOME=Path(__file__).resolve().parent
sys.path.insert(0,str(HOME.parent))
from reconnect89 import bridge as repair
sys.path.insert(0,str(HOME.parent.parent/'v38-proxy'))
import check
GAME='v38-89-west'
q=modal.Dict.from_name('ohol-west89-continuations')
feed=modal.Dict.from_name('ohol-west-harvest-public-study89')
def local(t):return datetime.datetime.fromtimestamp(t,tz=ZoneInfo('America/Chicago')).strftime('%Y-%m-%d %H:%M:%S %Z') if t else None
def fetch(k):
 try:
  if k=='reader':
   r=json.loads(feed.get(GAME+'/agents.json'))
   return dict(round=r['round'],phase=r['phase'],lives=len(r['agents']),alive=sum(bool(a['alive'])for a in r['agents']),generation=max(a['generation']for a in r['agents']))
  if k=='inspector':
   v=modal.Volume.from_name('ohol-turn-inspector89-cache')
   r=json.loads(b''.join(v.read_file('latest.json')))
   return dict(round=r.get('round'),saved=local(r.get('saved')),complete=r.get('complete'))
  if k=='balance':return round(check.available(),3)
  if k=='jobs':
   apps={'ongoing':('ohol-west89-ongoing','active'),'waiter':('ohol-west89-ongoing','wait_for_commit'),'prior':('ohol-west89-resume1214','active'),'test':('ohol-west89-resume1214','rehearse'),'inspector':('ohol-west-inspector89','update')}
   apps['recovery']=(RECOVERY,'active')
   jobs={}
   for j,(app,fn) in apps.items():
    try:
     s=modal.Function.from_name(app,fn).get_current_stats()
     jobs[j]=[s.num_running_inputs,s.backlog]
    except Exception as e:jobs[j]=type(e).__name__
   return jobs
  return q.get(k)
 except Exception as e:return {'unavailable':type(e).__name__}
fields=['progress','latest','STOP',GAME+':stop','failure','reader','inspector','balance','jobs','ongoing:wait-job','ongoing:proof','ongoing:armed','ongoing:handoff','ongoing:error','ongoing:base','recovery89:armed','recovery89:error']
fields.extend((repair.PLAN,repair.RESOLVED,repair.RELEASE,repair.POST_ERROR,'s008:job','s008:status'))
with concurrent.futures.ThreadPoolExecutor(8) as ex:out=dict(zip(fields,ex.map(fetch,fields)))
p=out['progress']or{}
if not p.get('slot'):sys.exit('Controller unavailable. Try again before drawing conclusions.')
arm=out['recovery89:armed']
if isinstance(arm,dict) and 'unavailable' in arm:sys.exit('Recovery status unavailable. Retry before identifying the writer.')
attempt=physical(p['slot'],arm)
s=fetch(p['slot']+':status')or{}
latest=out['latest']or{}
stale=empty_clone(s)
if stale or empty_clone(latest):
 prior_save=fetch('s006:status')or{}
 if stale:s=prior_save
 if empty_clone(latest):latest=prior_save
print('Local time',local(time.time()))
print('Progress',p)
print('Tasks [running, queued]',out['jobs'])
print('Rehearsal',(out['ongoing:proof']or{}).get('job'),'verified at round',(out['ongoing:proof']or{}).get('turn'))
old_error=out['ongoing:error']
if arm and old_error and old_error.get('slot')=='s007':
 print('Historical s007 startup error (zero attempts)',old_error)
 old_error=None
print('Controller', 'registered' if out['ongoing:armed'] else 'not armed',out['ongoing:wait-job'],out['ongoing:handoff'],'bound s006',bool(out['ongoing:base']),'error',old_error)
# Use the writer's own proof check. A newer error must still be reported even
# if the old incident is now historical. Never infer success from a job ID.
error=out['recovery89:error']
historical=False
if (error is not None or out[repair.POST_ERROR] is not None or out[repair.RESOLVED] is not None
    or out[repair.PLAN] is not None or int(p['slot'][1:])>=9):
 historical=repair.unhandled_error({**out,repair.POST_ERROR:None}) is None
 error=repair.unhandled_error(out)
 if historical:
  print('Historical s008 export error (verified through round 60448, 24 reconnected)',out['recovery89:error'])
print('Recovery armed',bool(arm),'error',error)
if p['slot']=='s008' and s.get('turn')==60448 and not historical:
 folder=HOME.parent/'reconnect89'
 larger=HOME.parent/'checkpoint89'
 if (larger/'recovery-start.json').is_file():
  print('Checkpoint capacity fix', 'new verifier submitted' if (larger/'verifier-job.json').is_file() else 'see checkpoint89/recovery.log')
  if (larger/'verifier-job.json').is_file():folder=larger
 if not s.get('committed'):stage='waiting for archive commit'
 elif out[repair.RESOLVED]:stage='review resolution evidence'
 elif out[repair.PLAN]:stage='promotion incomplete'
 elif (folder/'proof.json').is_file():stage='local verifier receipt, controller verification pending'
 elif (folder/'verifier-job.json').is_file():stage='verifier job recorded, awaiting proof'
 else:stage='archive committed, awaiting verification'
 print('s008 publication repair',stage)
release=out[repair.RELEASE]
if (isinstance(release,dict) and isinstance(release.get('version'),str)
    and len(release['version'])==64 and release.get('firstSlot')==9):
 active=int(p['slot'][1:])>=release['firstSlot']
 stamp=fetch(p['slot']+':reconnect-release') if active else None
 parent_ok=release.get('parent')==repair.TRANSFER
 print('Reconnect release',release['version'][:12],'first slot',release['firstSlot'],
       'parent matches',parent_ok,
       ('verified' if parent_ok and stamp==release['version'] else 'verify admission') if active else 'pending next worker')
elif release or int(p['slot'][1:])>=9:print('Reconnect release unavailable. Verify admission.')
claim=fetch(attempt+':claim')
print('Slot',p['slot'],'attempt',attempt,'job',fetch(attempt+':job'),'claimed',claim.get('unavailable',True) if isinstance(claim,dict) else bool(claim))
if stale:print('Original s007 made zero API attempts. Showing the verified s006 save until a new status arrives.')
print('Failure',out['failure'],'STOP flags',out['STOP'],out[GAME+':stop'])
print('Game', {k:s.get(k)for k in ('slot','model','phase','turn','seam','alive','births','deaths','verified','throttled','errors','halt','failed','stopReason','headroomStop','committed','pending','exported')})
print('Last status',local(s.get('at')),'Start',local((s.get('startedAt')or 0)/1000),'Deadline',local((s.get('deadline')or 0)/1000))
print('Backup',physical(latest.get('slot'),arm),local((latest.get('backup')or{}).get('at')),(latest.get('backup')or{}).get('name'))
print('Public',out['reader'],'Signed',out['inspector'])
if not stale and p.get('slot')!=s.get('slot'):
 print('Loading save or lost status. Last running slot', latest.get('slot'))
prior=p.get('priorMicro',0)/1e6
spent=(s.get('cumulativeMicro')or p.get('micro')or 0)/1e6 or prior+(s.get('used')or 0)
print('OpenRouter credit USD',out['balance'],'Campaign incl. holds USD',round(spent,4),'through current slot (available credit after s006)')
if s.get('startedAt')and s.get('phase')=='playing':
 elapsed=s['at']-s['startedAt']/1000
 rounds=s['turn']-s['seam']
 if rounds>0 and elapsed>0:
  usd=s['calls']['reportedCostUsd']*3600/elapsed
  remaining=max(0,s['deadline']/1000-s['at'])+(25232 if s['slot']=='s005' else 0)
  print('Since this segment began',round(elapsed/rounds,2),'s per round',round(usd,2),'USD per hour. Remaining',round(remaining/3600,2),'hours to handoff. Rough additional cost',round(usd*remaining/3600,2),'USD before CPU and holds.')
  if usd and isinstance(out['balance'],(int,float)):print('Hours of model credit remaining at segment pace',round(max(0,out['balance']-.9)/usd,1))

# The remote monitor is independent of this Mac. It has no model credentials.
try:
 sentinel=modal.Dict.from_name('ohol-west89-patrol')
 cloud=sentinel.get('status') or {}
 stats=modal.Function.from_name('ohol-west89-patrol','observe').get_current_stats()
 lag=round(time.time()-cloud.get('at',0))
 token=sentinel.get('reconnect89:dispatch')
 pending=bool(token and token!=cloud.get('patrol'))
 retired=historical and cloud.get('slot')=='s008' and cloud.get('state')=='review failure'
 print('Patrol version',(token or sentinel.get('version') or 'unknown')[:12],
       'disabled' if sentinel.get('stop') else 'awaiting new sample' if pending else
       'previous observer retired' if retired else 'reconnected' if token else 'original')
 print('Previous cloud check' if retired or pending else 'Cloud check',cloud.get('state'),cloud.get('slot'),cloud.get('turn'),'last sample s ago',lag,'running',stats.num_running_inputs,'queued',stats.backlog)
 if lag>360 or stats.num_running_inputs!=1 or pending or retired:
  print('Verify cloud check before relying on its last sample. Do not duplicate a patrol.',sentinel.get('poll-error'))
 if not (retired or pending) and cloud.get('state') not in ('playing','saving','loading','starting','handoff finishing','handoff pending','handoff queued'):
  print('Cloud check event',cloud)
 v2=q.get('handoff89:v2')
 if v2:
  print('Next admission release',v2['version'][:12],'first slot',v2['firstSlot'],'in current slot',q.get(p['slot']+':admission-release')==v2['version'])
  patch=q.get('handoff89:reader-v1')
  if patch:
   active=int(p['slot'][1:])>=patch['firstSlot']
   stamp=q.get(p['slot']+':reader-release') if active else None
   print('Reader release',patch['version'][:12],'parent matches',patch['parent']==v2['version'],
         'current slot',('verified' if stamp==patch['version'] else 'check admission') if active else 's007r1 hotfix')
 transfer=q.get('handoff89:transfer-v1')
 if transfer:
  applies=int(p['slot'][1:])>=transfer['firstSlot']
  print('Transfer release',transfer['version'][:12],'first slot',transfer['firstSlot'],
        ('verified' if q.get(p['slot']+':transfer-release')==transfer['version'] else 'verify admission') if applies else 'pending next worker')
  if applies:
   timing=s.get('transfer') or {}
   print('Transfer timing',timing)
   if timing.get('historyFailure'):print('Review unverified save. Do not redispatch.',q.get(p['slot']+':unverified'))
   elif timing.get('fast') and not timing.get('hydrated'):print('Restoring historical calls during play. Reader and history audit waiting for verification.')
   final=s.get('backup') or {}
   if final.get('name')=='complete':
    print('Prepacked log files',final.get('stagedFiles',0),'full archive bytes',final.get('bytes'),'resume bytes',(final.get('resume') or {}).get('bytes'))
 child='s%03d'%(int(p['slot'][1:])+1)
 if q.get(child+':dispatch-uncertain') and not q.get(child+':claimed'):
  print('Do not retry. Check for accepted submission',child)
 if isinstance(error,dict):
  failed=error.get('slot')
  if failed:print('Admission diagnostic',q.get(physical(failed,arm)+':startup-failure'))
except Exception as exc:print('Cloud check unavailable',type(exc).__name__)

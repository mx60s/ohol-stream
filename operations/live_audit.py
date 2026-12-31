"""In-container receipts and recorded gameplay audit. Only outputs counts, no player text."""
import re,time,json,sys,statistics,collections
from pathlib import Path
sys.path.insert(0,'/opt/reader')
import projection
g='v38-89-west';model='deepseek/deepseek-v4.1-flash-1214'
root=Path('/output')/g
run=root/'runs'/g
def read(n):return json.loads((run/(n+'.json')).read_bytes())
ident=read('identity');state=read('status');restore=read('reconnected')
assert ident['memoryWriter']==ident['model']==ident['side']==state['model']==model and not ident['mock'] and not ident['personalitySteering']
assert restore['verified'] and restore['turn']>=14291
print('Restored',len(restore['restored']),'players from',restore['turn'],'Round',state['turn'],state['phase'],'model',model,'ordinary, reflection and history',flush=True)
print({k:state['calls'].get(k) for k in ('decision','think','summary','thinkCaptured','noAcceptedTool','httpErrors','reportedCostUsd')})
incomplete=collections.Counter()
calls={};tot=collections.Counter();models=collections.Counter();status=collections.Counter();reason=collections.Counter()
late=collections.defaultdict(list);all_lives=set();cost=0;first={};successful=set()
for line in (root/'receipts.jsonl').open('rb'):
 if not line.endswith(b'\n'):break
 r=json.loads(line)
 if r['op']=='reserve':calls[r['i']]=r;continue
 e=calls.pop(r['i']);k=e['kind']
 status[r['status']]+=1
 if 'failed' in r:
  incomplete[(k,r['status'],r['failed'])]+=1
  assert 'model' not in r and 'cost' not in r
  continue
 if r['status']!=200:continue
 assert r['model']==model and r['providerTag']=='wafer/us'
 if k=='summary':assert e['writer']=='flash1214'
 if k!='think':assert r['reasoning']==0
 if r['reasoning']>0:reason[k]+=1
 cost+=r['cost'];models[r['model']]+=1;tot[k]+=1
 late[k].append(r['ms']);all_lives.add(e['life_id'])
 if k=='decision':successful.add(int(e['life_id'].rsplit(':',1)[1]))
print('Incomplete receipts',dict(incomplete),flush=True)
print('Accepted',dict(tot),'provider statuses',dict(status),'reasoning used',dict(reason),'action players',len(successful),'cost USD',round(cost,5),'in flight',len(calls),'median ms',{k:round(statistics.median(v))for k,v in late.items()},flush=True)
if all(isinstance(n,int)for n in restore['restored']):
 print('Of original players',len(set(restore['restored'])&successful),'submitted actions')
d=run/'logs'/Path(state['eventsDir']).name
ev=collections.Counter();tr=collections.Counter();mem=collections.Counter()
longest={}; last={};max_streak={};streak={};repeat=0;actions=0
def recent():
 for p in sorted(d.glob('llm*'),key=lambda p:p.stat().st_mtime)[-28:]:
  with p.open('rb') as fp:
   for l in fp:
    if not l.endswith(b'\n'):break
    yield json.loads(l)
print('Repeat and summary sample is the latest 28 call files. Receipt counts cover the slot.',flush=True)
for r in recent():
 k=r.get('kind','ordinary');ev[k]+=1
 n=r.get('round')
 if n:assert n>restore['turn']
 if r.get('servedModel'):
  assert r['requestedModel']==r['servedModel']==model
  if n:first.setdefault(k,n)
 if k in ('yearline','yearblock','summary'):
  txt=r.get('reply')
  if isinstance(txt,str):
   mem['readable']+=1
   mem['second_person']+=int(bool(re.search(r"\b(you|your|yours|yourself)\b",txt,re.I)))
   mem['ends_with_ellipsis']+=int(txt.strip().endswith(('…','...')))
 if k in ('decision','ordinary') and r.get('toolCalls'):
  a=r['toolCalls'][0];p=r['playerId'];v=json.dumps(a.get('function',a),sort_keys=True)
  actions+=1;tr[a.get('name',a.get('function',{}).get('name','?'))]+=1
  if last.get(p)==v:repeat+=1;streak[p]+=1
  else:streak[p]=1
  if streak[p]>max_streak.get(p,0):longest[p]=(streak[p],a.get('name',a.get('function',{}).get('name','?')),n-streak[p]+1,n)
  last[p]=v;max_streak[p]=max(streak[p],max_streak.get(p,0))
print('Recorded',dict(ev),'first rounds',first,'memories',dict(mem))
print('Action count',actions,'adjacent exact repeats',repeat,'max streak',max(max_streak.values(),default=0),'top verbs',tr.most_common(8),flush=True)
print('Longest adjacent repeats (count, verb, last round)',sorted([(v[0],v[1],v[3])for v in longest.values()],reverse=True)[:3],flush=True)
time.sleep(.25)

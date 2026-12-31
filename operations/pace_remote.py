"""Measure round-to-round latency without treating save intervals as model calls."""
from pathlib import Path
import time,statistics,json,sys,collections
sys.path.insert(0,'/opt/reader')
import projection
game='v38-89-west'
base=Path('/output')/game
d=base/'runs'/game
state=json.loads((d/'status.json').read_bytes())
assert state['phase']=='playing' and state['model']=='deepseek/deepseek-v4.1-flash-1214' and state['mock'] is False
ev=d/'logs'/Path(state['eventsDir']).name
positions=[(r['turn'],r['t']/1000)for r in projection.stream(ev,'positions',True)if r.get('turn')]
now=time.time()
# Retry turns can advance the status counter while the world clock is held.
print('Attempt',state['turn'],'last position frame',positions[-1][0] if positions else None,
      'age seconds',round(now-positions[-1][1],1) if positions else None,'alive',state['alive'],flush=True)
holds=[r for r in projection.stream(ev,'outages',True)
       if r.get('event') in ('held','paused','resumed','unheld')]
if holds:
 last=holds[-1]
 print('Latest hold event',last['event'],'age seconds',round(now-last['t']/1000,1),
       'duration seconds',round((last.get('heldMs') or (now*1000-last.get('since',now*1000)))/1000,1),flush=True)
buckets=[(0,600),(0,3600),(3600,7200),(7200,10800),(10800,14400)]
stats=[collections.Counter()for _ in buckets]
with (base/'receipts.jsonl').open('rb') as src:
 for line in src:
  if not line.endswith(b'\n') or b'"finish"' not in line:continue
  r=json.loads(line)
  age=now-r['wall']
  for (low,high),t in zip(buckets,stats):
   if low<=age<high:t[r['status']]+=1
print('Minutes back | position frames | intervals (consecutive only) | mean seconds | median | p95 | worst | HTTP statuses',flush=True)
for (low,high),t in zip(buckets,stats):
 pos=[(n,x)for n,x in positions if low<=now-x<high]
 z=[y-x for (n,x),(m,y) in zip(pos,pos[1:])if m==n+1]
 if pos or t or low==0:
  quant=[statistics.mean(z),statistics.median(z),statistics.quantiles(z,n=20,method='inclusive')[-1],max(z)] if len(z)>2 else []
  print('%d–%d'%(low//60,high//60),len(pos),len(z),*([round(v,2) for v in quant] or ['–']*4),dict(t),flush=True)
time.sleep(.2)

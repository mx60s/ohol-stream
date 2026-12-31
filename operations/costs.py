"""Read-only West 89 receipt and billing reconciliation. No provider credentials printed."""
import modal,json,sys,subprocess,collections,datetime,concurrent.futures
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'v38-proxy'))
import check
from bridge import SERIES
from writer import empty_clone
def report():
 raw=json.loads(subprocess.check_output([sys.executable,'-B','-m','modal','billing','report','--start','2026-12-27','--resolution','h','--json']))
 rows=[r for r in raw if any(k in (r.get('description') or '') for k in ('west89','west-inspector89','west-study89-reader'))]
 hours=collections.Counter()
 for r in rows:hours[r['interval_start']]+=float(r['cost'])
 end=datetime.datetime.fromisoformat(max(hours)).replace(tzinfo=datetime.timezone.utc)+datetime.timedelta(hours=1)
 return sum(hours.values()),end,sum(v for _,v in sorted(hours.items())[-6:])/min(6,len(hours))
def totals(statuses):
 # Read each logical slot once. The recovery replaces s007:status in place.
 data=[r for r in statuses if r and r.get('calls') and not empty_clone(r)]
 # Round the three initial 1214 checks upward to match the controller.
 calls=sum(r['calls']['reportedCostUsd']for r in data)+.000201
 held=sum(r.get('used',0) for r in statuses if r)+.000201
 return data[-1]['turn'],calls,held

if __name__=='__main__':
 c=modal.Dict.from_name(SERIES)
 progress=c.get('progress')
 n=int(progress['slot'][1:])
 with concurrent.futures.ThreadPoolExecutor(8)as ex:
  bill=ex.submit(report);balance=ex.submit(check.available)
  data=list(ex.map(c.get,('s%03d:status'%i for i in range(1,n+1))))
 turn,calls,held=totals(data)
 # The spectator's Jev client is independent of the player relay. One cumulative
 # receipt per Node process, plus the first direct compatibility call on Dec 31.
 try:
  camera=.000328356+sum(float(r['costUsd']) for r in modal.Dict.from_name('ohol-west89-jev-usage').values())
 except Exception:
  camera=None
 calls+=camera or 0
 held+=camera or 0
 booked,through,hourly=bill.result()
 now=datetime.datetime.now(datetime.timezone.utc)
 # A billing gap can span hours while the game is down. Extrapolate the
 # game rate only for time in this slot after the last posted interval.
 begin=max(through.timestamp(),progress.get('started') or through.timestamp())
 end=progress.get('at',begin) if progress.get('finished') else now.timestamp()
 provisional=max(0,end-begin)/3600*hourly
 print('As of',now.astimezone().isoformat(timespec='minutes'),'round',turn)
 if any(map(empty_clone,data)):print('Excluded inherited s006 receipts in the zero-request s007 restore.')
 print('OpenRouter recorded $%.3f, reservations included $%.3f, balance $%.2f'%(calls,held,balance.result()))
 print('Includes $%.5f for Jev camera decisions'%camera if camera is not None else 'Jev meter unavailable. Totals exclude camera decisions.')
 print('Modal posted $%.3f through'%booked,through.astimezone().isoformat(timespec='minutes'),'last six billed hours $%.2f/h, unposted game estimate $%.2f'%(hourly,provisional))
 print('Posted + receipts $%.2f, estimated total $%.2f'%(calls+booked,calls+booked+provisional))

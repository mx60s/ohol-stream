"""One-way public frame producer. No model client, network or access to any route key."""
from pathlib import Path
import sys,os,base64,json,gzip,time
sys.path.insert(0,str(Path(__file__).resolve().parent))
from director89 import Director
from objects89 import Objects,ROOT,SOURCE

def active_before(root=ROOT):
    prev=0
    for path in sorted((root/'segments').glob('*/final.json'),key=lambda p:int(p.parent.name)):
        s=json.loads(path.read_bytes())
        assert not s['mock'] and s['runId']==SOURCE
        prev+=max(0,s['now']-s['startedAt'])
    return prev

def check(frame):
    assert frame['runId']=='pilot-v38-89-west'
    assert frame['phase'] in ('playing','stopped')
    assert type(frame['round']) is int and frame['round']>0
    assert frame['now']>=frame['startedAt'] and len(frame['players'])<=24
    assert len(frame['cells'])<=200000 and len(frame['events'])<=1000
    assert frame['focus']['lifeId'] is None or any(p['lifeId']==frame['focus']['lifeId'] for p in frame['players'])
    for e in frame['events']:assert e['kind'] in ('say','action','birth','death','phrase','emote')
    def privacy(x):
        if isinstance(x,dict):
            for k,v in x.items():
                if k.lower() in ('thought','goal','lastthought','reasoning','memories','api_key','prompt','raw','tool_calls','memory','messages','authorization','trace','email'):
                    assert not v
                if isinstance(v,(dict,list)):privacy(v)
        elif isinstance(x,list):
            for y in x:
                if isinstance(y,(list,dict)):privacy(y)
    for name in ('lives','events','players'):privacy(frame[name])
def encode(frame):
    check(frame)
    raw=json.dumps(frame,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
    assert not any(key in raw.lower() for key in [b'sk-or-v1-',b'bearer ',b'openrouter_api_key',b'<think>',b'api_key='])
    result=gzip.compress(raw,compresslevel=2,mtime=0)
    assert len(result)<1_950_000
    return result

class Stream:
    def __init__(self,source):
        self.source=source
        self.director=Director()
        self.objects=Objects()
        self.base=active_before()
        self.last=None
    def read(self):
        f=self.source.read()
        if not f:return
        key=(f['round'],f['phase'])
        if key==self.last:return
        state=json.loads((ROOT/'status.json').read_bytes())
        if state['runId']!=SOURCE or state['mock'] or state['phase'] not in ('playing','stopped'):return
        f['runId']='pilot-v38-89-west'
        f['focus']=self.director.choose(f)
        f['activeMs']=self.base+max(0,(state['now'] if f['phase']=='stopped' else f['now'])-state['startedAt'])
        f['inventions']=self.objects.inventions(f)
        data=encode(f)
        self.last=key
        return data

def main():
    import resource
    from source89 import Source
    os.nice(10)
    resource.setrlimit(resource.RLIMIT_AS,(650*1024**2,650*1024**2))
    cur=None
    while True:
        try:
            if cur is None:
                s=json.loads((ROOT/'status.json').read_bytes())
                # An inherited save in a loading worker does not count as a new frame.
                if (s.get('phase')=='playing' and s.get('mock') is False and s.get('runId')==SOURCE
                    and (s.get('checkpoint') or {}).get('admitted') and s.get('turn',0)>60448):
                    cur=Stream(Source())
            if cur is not None:
                payload=cur.read()
                if payload:
                    print(base64.b64encode(payload).decode(),flush=True)
                if cur.last and cur.last[1]=='stopped':return
        except BrokenPipeError:return
        except FileNotFoundError:pass
        except Exception as exc:
            import traceback
            f=traceback.extract_tb(exc.__traceback__)[-1]
            print('!'+type(exc).__name__+' '+Path(f.filename).name+' '+str(f.lineno),flush=True)
            time.sleep(5)
        time.sleep(1.85)
if __name__=='__main__':main()

"""Separate, best-effort terrain publisher. Reads observer output only."""
import base64,gzip,json,subprocess,sys

KEY='explored-v1'
def check(data):
    assert isinstance(data,bytes) and len(data)<1_950_000
    v=json.loads(gzip.decompress(data))
    assert set(v)=={'count','runId','rows','turn'} and v['runId']=='pilot-v38-89-west'
    n=v['count'];t=v['turn']
    assert type(n)==type(t)==int and 414362<=n<=2000000 and t>=60448
    count=0;prev=None
    for r in v['rows']:
        x,y,b,w=r
        assert all(type(i)is int for i in r) and -1<=b<=255 and 0<w<=n
        assert abs(x)<=10**7 and abs(y)<=10**7
        assert prev is None or (y,x)>=prev
        count+=w
        prev=(y,x+w)
    assert count==n
    return t,n

def serve(slot,stop):
    import modal
    db=modal.Dict.from_name('ohol-west89-public-frames')
    control=modal.Dict.from_name('ohol-west89-continuations')
    while not stop.wait(5):
        try:
            status=control.get(slot+':status') or {}
            if status.get('committed') or status.get('failed'):return
            if (status.get('phase')=='playing' and status.get('model')=='deepseek/deepseek-v4.1-flash-1214'
                and status.get('turn',0)>status.get('seam',0)>=60448 and status.get('verified',0)>0):
                seam=status['seam']
                break
        except Exception:continue
    else:return
    while not stop.is_set():
        proc=None
        try:
            proc=subprocess.Popen([sys.executable,'-BI','-u','/opt/screen/history89.py'],
                stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                env={'LANG':'C.UTF-8','PATH':'/usr/bin:/bin'},cwd='/opt/screen',close_fds=True)
            first=True
            for row in proc.stdout:
                if stop.is_set():return
                if row.startswith(b'!'):
                    print('Terrain waiting',row[:80].decode('ascii','replace').strip(),flush=True)
                    continue
                data=base64.b64decode(row.strip(),validate=True)
                t,n=check(data)
                if t<=seam:continue
                last=db.get(KEY)
                if last:
                    tt,nn=check(last)
                    if tt>t or nn>n or data==last:continue
                h=control.get(slot+':status') or {}
                if h.get('seam')!=seam or h.get('failed') or h.get('committed'):return
                if h.get('phase') not in ('playing','stopping','stopped','packing','saving') and first:
                    raise ValueError('Waiting for ongoing game')
                for attempt in range(3):
                    try:
                        db.put(KEY,data)
                        if first:print('Terrain online',slot,t,n,flush=True)
                        first=False
                        break
                    except Exception:
                        if attempt==2:raise
                        if stop.wait(2):return
            if proc.wait(timeout=3)==0:return
        except Exception as ex:
            print('Terrain retry',type(ex).__name__,flush=True)
        finally:
            if proc and proc.poll() is None:
                proc.terminate()
                try:proc.wait(timeout=3)
                except subprocess.TimeoutExpired:proc.kill()
        stop.wait(12)

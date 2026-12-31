"""Optional observer. The game never waits for the stream and receives nothing from viewers."""
import os,subprocess,sys,threading,time,base64,json,gzip,traceback
from pathlib import Path

def serve(slot,stop):
    import modal
    db=modal.Dict.from_name('ohol-west89-public-frames')
    control=modal.Dict.from_name('ohol-west89-continuations')
    min_round=None
    while not stop.wait(5):
        try:
            h=control.get(slot+':status') or {}
            if h.get('phase')=='playing' and h.get('turn',0)>h.get('seam',0)>=60448 and h.get('model')=='deepseek/deepseek-v4.1-flash-1214' and h.get('verified',0)>0:
                min_round=h['seam']
                break
            if h.get('committed') or h.get('failed'):return
        except Exception:continue
    if not min_round:return
    last=None
    while not stop.is_set():
        proc=None
        try:
            proc=subprocess.Popen([sys.executable,'-BI','-u','/opt/screen/feed89.py'],
                stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                env={'LANG':'C.UTF-8','PATH':'/usr/bin:/bin'},cwd='/opt/screen',close_fds=True)
            for row in proc.stdout:
                if stop.is_set():break
                if row.startswith(b'!'):
                    print('Spectator skipped frame',row[:90].decode('ascii','replace').strip(),flush=True)
                    continue
                data=base64.b64decode(row.strip(),validate=True)
                if len(data)>=1_950_000:continue
                f=json.loads(gzip.decompress(data))
                if f['runId']!='pilot-v38-89-west' or f['round']<=min_round:continue
                if last and f['round']<last:continue
                if not last:
                    h=control.get(slot+':status') or {}
                    if h.get('seam')!=min_round or h.get('phase')!='playing':return
                for i in range(3):
                    try:
                        db.put('west89',data)
                        if last is None:print('Spectator online',slot,f['round'],flush=True)
                        last=f['round']
                        break
                    except Exception:
                        if stop.wait(1+i):return
                if f['phase']=='stopped':return
        except Exception as ex:
            print('Spectator retry',type(ex).__name__,flush=True)
        finally:
            if proc:
                if proc.poll() is None:proc.terminate()
                try:proc.wait(timeout=3)
                except subprocess.TimeoutExpired:proc.kill()
        stop.wait(12)

def observe(n):
    stop=threading.Event()
    worker=threading.Thread(target=serve,args=('s%03d'%n,stop),name='spectator',daemon=True)
    worker.start()
    try:
        import sender89
        threading.Thread(target=sender89.serve,args=('s%03d'%n,stop),name='explored-terrain',daemon=True).start()
    except Exception as ex:
        print('Terrain unavailable',type(ex).__name__,flush=True)
    return stop

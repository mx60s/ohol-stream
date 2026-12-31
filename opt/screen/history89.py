"""Near-live incremental replay of observation logs, isolated from the camera producer."""
import base64,hashlib,json,os,resource,sys,time,traceback,gzip
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from survey89 import D,GAME,DAY8,apply,view,roster,logs,wire,regular
from codec89 import pack
SEAM=60448
SEED_DIGEST='0c60a3a6041976c12c215bafaea51607958084e34498f761ceb1c5160f9148be'
class Changes(dict):
    revision=0
    def __setitem__(self,key,val):
        previous=self.get(key)
        if previous is None or previous[0]!=val[0]:
            self.revision+=1
        super().__setitem__(key,val)
class Cache:
    def __init__(self,root=D):
        self.root=root
        seed=json.loads(gzip.decompress(Path(__file__).with_name('terrain008.json.gz').read_bytes()))
        assert seed['round']==SEAM and hashlib.sha256(wire(seed['cells'])).hexdigest()==seed['digest']==SEED_DIGEST
        assert hashlib.sha256(regular(root/'segments'/str(SEAM)/'final.json').read_bytes()).hexdigest()==DAY8
        self.grid=Changes(((x,y),(b,SEAM,0,0)) for x,y,b in seed['cells'])
        self.scanned=SEAM
        self.finished=SEAM
        self.offsets={}
        self.last_content=None
        self.pending=False
    def consume(self,folder,stop,people,completed):
        for path in logs(folder):
            with path.open('rb') as f:
                meta=os.fstat(f.fileno()); key=(folder,meta.st_dev,meta.st_ino)
                cursor=self.offsets.get(key,0)
                if meta.st_size==cursor:continue
                assert meta.st_size>=cursor
                f.seek(cursor)
                def batches():
                    nonlocal cursor
                    while f.tell()<meta.st_size:
                        line=f.readline()
                        if not line or not line.endswith(b'\n') or f.tell()>meta.st_size:
                            if completed:raise ValueError('partial rotated file')
                            break
                        if not completed:
                            # Live files may have a newer observer batch than the
                            # latest status or life journal. Defer that tail.
                            rec=json.loads(line)
                            if rec['turn']>stop or rec['playerId'] not in people:break
                        yield line
                        cursor=f.tell()
                n0,n1,rows,tiles,_,_,_=apply(batches(),people,self.grid,stop)
                self.offsets[key]=cursor
                self.scanned=max(self.scanned,n1)
                if tiles:self.pending=True
                if cursor<meta.st_size:return
        if completed and self.scanned<stop:
            raise ValueError("Missing final terrain rows")
    def poll(self):
        root=self.root
        final=(root/'final.json').is_file()
        st=view(root/('final.json' if final else 'status.json'))
        assert st['runId']==GAME and not st['mock'] and st['turn']>SEAM
        assert st['checkpoint']['admitted'] and st['phase'] in ('playing','stopped')
        people=roster(root)
        def consume(s,complete):
            assert s['runId']==GAME and s['mock'] is False
            name=Path(s['eventsDir']).name
            assert name.startswith(GAME+'-')
            self.consume(root/'logs'/name,s['turn'],people,complete)
        for f in sorted((root/'segments').glob('*/final.json'),key=lambda p:int(p.parent.name)):
            if int(f.parent.name)<=self.finished:continue
            s=view(f)
            assert s['checkpoint']['turn']==self.finished
            consume(s,True)
            self.finished=s['turn']
        assert st['checkpoint']['turn']==self.finished
        consume(st,final)
        if self.pending or self.last_content is None:
            # Compare the actual coverage, not a moving wall clock.
            signature=self.grid.revision
            if signature!=self.last_content:
                data=pack(self.grid,self.scanned)
                assert len(data)<1_950_000
                print(base64.b64encode(data).decode(),flush=True)
                self.last_content=signature
            self.pending=False
        return final
def main():
    os.nice(12)
    resource.setrlimit(resource.RLIMIT_AS,(800*1024**2,800*1024**2))
    memo=None
    while True:
        try:
            if memo is None:memo=Cache()
            if memo.poll():return
        except BrokenPipeError:return
        except Exception as exc:
            f=traceback.extract_tb(exc.__traceback__)[-1]
            print('!'+type(exc).__name__+' '+Path(f.filename).name+' '+str(f.lineno),flush=True)
        time.sleep(12)
if __name__=='__main__':main()

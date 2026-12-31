"""Isolated, public, read-only spectator API for the existing Artificial Selection overlay."""
import modal,json,os,sys,hashlib,gzip
from pathlib import Path
D=Path(__file__).resolve().parent
CAMERA=Path(os.environ.get('OHOL_SPECTATOR_SOURCE',Path.home()/'ohol-stream/deploy/spectator'))
NAME='ohol-west89-spectator'
FEED='ohol-west89-public-frames'
KEY='west89'
app=modal.App(NAME,include_source=False)
im=modal.Image.debian_slim(python_version='3.12').pip_install('fastapi==0.170.9','starlette==1.11.2')
im=im.add_local_file(D/'atlas'/'codec89.py','/opt/view/codec89.py',copy=True)
im=im.add_local_file(CAMERA/'selection.py','/opt/view/selection.py',copy=True)
for f in ('routes89.py','objects89.json'):
    im=im.add_local_file(D/f,'/opt/view/'+f,copy=True)

@app.function(image=im,serialized=True,cpu=.25,memory=512,timeout=240,max_containers=1,scaledown_window=110)
@modal.concurrent(max_inputs=64)
@modal.asgi_app()
def view():
    import asyncio,time,sys,gzip,json,modal
    from pathlib import Path
    sys.path.insert(0,'/opt/view')
    import routes89,selection
    # One private, authenticated worker. No model key or private game data in this service.
    director=modal.Cls.from_name('ohol-west89-jev','CameraWorker')()
    camera=selection.Selection(director.decide.remote.aio)
    names=json.loads(Path('/opt/view/objects89.json').read_bytes())
    feed=modal.Dict.from_name(FEED)
    old=None;last=None;until=0
    async def latest():
        nonlocal old,last,until
        if old is None or time.monotonic()>=until:
            raw=await asyncio.wait_for(feed.get.aio(KEY),timeout=4)
            assert type(raw) is bytes and len(raw)<1_950_000
            if raw!=last:
                current=json.loads(gzip.decompress(raw))
                if old is not None and old['round']>current['round']:
                    raise ValueError('Out of order')
                old=dict(current,names=names)
                last=raw
            until=time.monotonic()+1.45
        return old
    async def atlas():
        return await asyncio.wait_for(feed.get.aio('explored-v1'),timeout=5)
    return routes89.make_app(latest,atlas,camera=camera)

def seed():
    from feed89 import check
    data=(D/'last89.json.gz').read_bytes()
    f=json.loads(gzip.decompress(data));check(f)
    assert f['round']==60447 and f['phase']=='stopped' and f['activeMs']==172803100
    assert len(f['lives'])==943 and len(f['players'])==f['stats']['alive']==24
    c=modal.Dict.from_name('ohol-west89-continuations')
    assert c.get('s008:status')['turn']==60448 and not c.get('s009:claim')
    feed=modal.Dict.from_name(FEED,create_if_missing=True)
    old=feed.get(KEY)
    if old is None:assert feed.put(KEY,data,skip_if_exists=True)
    elif old!=data:
        was=json.loads(gzip.decompress(old))
        assert all(f[k]==was[k] for k in ['round','runId','phase','now','stats'])
        assert not c.get('s009:claim')
        feed.put(KEY,data)
    assert feed.get(KEY)==data
    print('Confirmed public snapshot',f['round'],len(data),flush=True)

if __name__=='__main__':
    if sys.argv[1]=='seed':seed()
    elif sys.argv[1]=='deploy':
        assert __debug__
        fp={p:hashlib.sha256((D/p).read_bytes()).hexdigest() for p in ('station89.py','routes89.py','objects89.json','atlas/codec89.py')}
        with modal.enable_output():app.deploy()
        api=view.get_web_url()
        assert api.startswith('https://') and api.endswith('.modal.run')
        print(api)
        pin=hashlib.sha256((CAMERA/'selection.py').read_bytes()).hexdigest()
        (D/'station.json').write_text(json.dumps(dict(url=api,app=app.app_id,files=fp,selectionSha256=pin)))

"""Deploy just the read-only public archive projection, independent of the camera."""
import json, modal, hashlib
from pathlib import Path
HERE = Path(__file__).resolve().parent
app = modal.App('ohol-west89-library',include_source=False)
im = modal.Image.debian_slim(python_version='3.12').pip_install('fastapi==0.170.9','starlette==1.11.2')
im = im.add_local_file(HERE/'archive.py','/opt/library/archive.py',copy=True)

@app.function(image=im,serialized=True,cpu=.25,memory=512,timeout=60,max_containers=2,scaledown_window=90)
@modal.concurrent(max_inputs=12)
@modal.asgi_app()
def records():
    import sys, modal
    sys.path.insert(0,'/opt/library')
    import archive
    feed=modal.Dict.from_name('ohol-west-harvest-public-study89')
    return archive.make_app(feed.get.aio)

if __name__=='__main__':
    with modal.enable_output(): app.deploy()
    url = records.get_web_url()
    print(url)
    (HERE/'published.json').write_text(json.dumps(dict(url=url, app=app.app_id,
        sha256=hashlib.sha256((HERE/'archive.py').read_bytes()).hexdigest())))

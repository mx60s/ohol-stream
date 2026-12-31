"""Private Jev director for the existing public spectator feed. No game or HTTP endpoints."""
from pathlib import Path
import gzip, hashlib, json, modal, os, select, subprocess, sys, time, uuid

HERE = Path(__file__).resolve().parent
NAME = 'ohol-west89-jev'
METER = NAME + '-usage'
FRAMES = 'ohol-west89-public-frames'
RUN = 'pilot-v38-89-west'
FILES = ['bridge.mts', 'engine.mts', 'objects.json', 'pins.json',
         'original/agent/naming.ts', 'original/cues.ts', 'original/director.ts',
         'original/jev.ts', 'original/safety.ts']


def paid_secret():
    # Use the same project credential as the approved OpenRouter account, in this class alone.
    import re
    raw = Path.home().joinpath('.config/ohol/keys.env').read_text().splitlines()
    key = next(s.split('=', 1)[1].strip().strip('"').strip("'") for s in raw
               if s.strip().removeprefix('export ').startswith('OPENROUTER_API_KEY='))
    assert re.fullmatch(r'sk-or-[a-zA-Z0-9_-]+', key)
    return modal.Secret.from_dict({'OPENROUTER_API_KEY': key})


class CameraWorker:
    @modal.enter()
    def open_director(self):
        self.feed = modal.Dict.from_name(FRAMES)
        self.meter = modal.Dict.from_name(METER)
        self.child = self.result = None
        self.session = None
        self.last_frame = None
        self.written = -1
        self.n = 0

    def start_node(self):
        self.child = subprocess.Popen(
            ['node', '--no-warnings', '--experimental-transform-types', '/engine/bridge.mts'],
            env={'PATH': os.environ['PATH'], 'OPENROUTER_API_KEY': os.environ['OPENROUTER_API_KEY']},
            cwd='/engine', stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, close_fds=True)
        self.session = uuid.uuid4().hex
        self.written = -1
        self.result = None
        self.n = 0

    def close_node(self):
        if self.child:
            self.child.kill()
            self.child.wait(timeout=3)
            self.child = None

    @modal.exit()
    def close(self):
        self.close_node()

    @modal.method()
    def decide(self):
        # No caller-supplied content. Many browsers share one original director and one clock.
        raw = self.feed.get('west89')
        if type(raw) != bytes or len(raw) >= 1_950_000:
            return None
        payload = gzip.decompress(raw)
        frame = json.loads(payload)
        now = frame['now']
        if (frame['runId'] != RUN or frame['phase'] != 'playing' or not frame['players']
                or not -3000 <= time.time()*1000 - now < 45000):
            return None
        if self.result is not None and self.result['round'] >= frame['round']:
            return self.result
        if self.last_frame is not None and now-self.last_frame > 45000:
            self.close_node()
        if self.child is None or self.child.poll() is not None:
            self.start_node()
        self.last_frame = now
        try:
            self.child.stdin.write(b'{"frame":'+payload+b'}\n')
            self.child.stdin.flush()
            if not select.select([self.child.stdout], [], [], 45)[0]:
                raise TimeoutError
            out = json.loads(self.child.stdout.readline(65536))
            if not (out.get('ok') and out['round'] == frame['round'] and out['now'] == now and
                    out['meta'].get('mock') is False):
                raise ValueError
        except Exception as exc:
            self.close_node()
            print('Camera input could not be processed', type(exc).__name__, flush=True)
            return None
        self.n += 1
        meta = out['meta']
        # The API receives just the selected public subject. Private diagnostics never go to viewers.
        self.result = dict(runId=RUN, round=frame['round'], now=now, focus=out['focus'])
        self.diag = {k:meta.get(k) for k in ('calls','successes','failures','valid','rejected',
                    'switches','costUsd','via','lastError','deathHoldUntil','mock','latencyMs','inputTokens','cutaways','model')}
        if self.written != meta['calls']:
            receipt = dict(at=now, calls=meta['calls'], costUsd=meta['costUsd'],
                           valid=meta['valid'], failures=meta['failures'])
            try:
                self.meter.put(self.session, receipt)
                self.written = meta['calls']
            except Exception:
                print('Director receipt pending', flush=True)
            print('Camera', frame['round'], self.diag['via'], receipt, flush=True)
        return self.result

    @modal.method()
    def status(self):
        return dict(last=self.result, counters=getattr(self,'diag',None), frames=self.n)


def deploy():
    d = HERE/'engine'
    pins = json.loads((d/'pins.json').read_bytes())
    hashes = {p: hashlib.sha256((d/p).read_bytes()).hexdigest() for p in FILES}
    assert set(pins['hashes']) == set(FILES) - {'bridge.mts','engine.mts','pins.json'}
    assert all(hashes[k] == v for k,v in pins['hashes'].items())
    for p in FILES:
        if p.startswith('original/'):
            b = subprocess.check_output(['git', 'show', pins['commit']+':agents/src/'+p[9:]], cwd=HERE)
            assert hashlib.sha256(b).hexdigest() == hashes[p]
    image = (modal.Image.from_registry('node:24-bookworm-slim',add_python='3.12')
             .dockerfile_commands('ENTRYPOINT []').apt_install('ca-certificates'))
    # One layer, only the allowlisted source files. No private logs, saves or key files.
    for p in FILES:
        image = image.add_local_file(d/p, '/engine/'+p)
    modal.Dict.from_name(METER,create_if_missing=True).hydrate()
    app = modal.App(NAME,include_source=False)
    app.cls(image=image,serialized=True,cpu=.25,memory=512,max_containers=1,
            timeout=60,scaledown_window=240,secrets=[paid_secret()],retries=0)(CameraWorker)
    with modal.enable_output():
        app.deploy()
    print(json.dumps(dict(app=app.app_id,source=pins['commit'],files=hashes),sort_keys=True))


if __name__ == '__main__':
    if sys.argv[1:] == ['deploy']:
        deploy()
    elif sys.argv[1:] in (['status'],['probe']):
        c = modal.Cls.from_name(NAME,'CameraWorker')()
        if sys.argv[1] == 'probe':
            c.decide.remote()
        print(json.dumps(c.status.remote()))
    else:
        raise SystemExit('Specify deploy, status or probe')

"""Stage the opt-in dense student in the existing short-lived student lease.
This module does not create leases. Never log the returned provider body.
"""
import base64
import hashlib
import json
import lzma
import os
from pathlib import Path
import subprocess
from concurrent.futures import ThreadPoolExecutor

HERE = Path(__file__).resolve().parent
TRAITS = Path(os.environ.get('OHOL_TRAITS',Path.home() / 'ohol-traits'))
SERVING = '41c6e39f60398a88a8cada303c7b730a7b5a4109'
MANIFEST = '75c12bfac46f8f7070de0c2ef2533a8da9fb0a6427ff0bdd10341cffb1bec009'
SCALING = '1da74fab62715e8b151432256abdf08dd442bbf265f960d843194b209a6c46a7'
PIN = dict(repo='mx60s/ohol-trait-adapters', revision='69f1fcca8266897d995b2fd886faa173adbaa6f8',
           folder='gamecomfort/trace-run5-live-short-20261212/checkpoints/p053',
           a0='5b99c80e3a4ef4c60f1dbb2eec900ff6a029c48cc91fc0d802452629d5d40eba',
           b_sha256='7d001d0c81076b863bda678c7c1f3a3b12255c2a9efe45e45b224e2db54d9755')
POLES = tuple(f'{t}_{p}' for t in 'ACENO' for p in ('high', 'low'))
MODULES = ('__init__', 'mixer', 'mixing', 'middleware', 'plugin', 'dense', 'stack', 'scaling')


def checked_pin(here):
    pin = json.loads((here / 'student-pin.json').read_bytes())
    if any(pin.get(k) != v for k, v in PIN.items()):
        raise ValueError('Expected the reviewed p053 checkpoint')
    return pin


def serving_file(relative):
    # Use tracked source only. Offline reads keep local training outputs out of the payload.
    return subprocess.check_output(['git', '-C', str(TRAITS), 'show', SERVING + ':' + relative])


def metadata():
    raw, spec = (serving_file('adapters/' + f) for f in ('manifest.json', 'scaling.json'))
    if hashlib.sha256(raw).hexdigest() != MANIFEST or hashlib.sha256(spec).hexdigest() != SCALING:
        raise ValueError('Persona metadata changed')
    src = json.loads(raw)
    if src['A0_sha256_file'] != PIN['a0'] or src['scaling']['sha256'] != SCALING:
        raise ValueError('Persona and student pins disagree')
    keys = ('B_sha256', 'rank', 'calibration_multiplier')
    entries = {'raw/'+p: {k:src['adapters']['raw/'+p][k] for k in keys} for p in POLES}
    entries['raw/p053'] = dict(B_sha256=PIN['b_sha256'], rank=64, calibration_multiplier=1.0)
    manifest = dict(A0_sha256_file=PIN['a0'], scaling=src['scaling'], adapters=entries)
    return manifest, spec


def package(here):
    manifest, spec = metadata()
    files = {'lora_mix/'+m+'.py': serving_file('serving/lora_mix/'+m+'.py').decode() for m in MODULES}
    # Restrict the stock mixer (including its unauthenticated internal health page) to loopback.
    bind = 'http.server.ThreadingHTTPServer(("0.0.0.0", port)'
    if files['lora_mix/mixer.py'].count(bind) != 1:
        raise ValueError('Mixer listener changed')
    files['lora_mix/mixer.py'] = files['lora_mix/mixer.py'].replace(bind, bind.replace("0.0.0.0", "127.0.0.1"))
    files.update({
        'isolation_audit.py': serving_file('serving/scripts/isolation_audit.py').decode(),
        'persona_boot.py': (HERE/'persona_boot.py').read_text(),
        'student_boot.py': (here/'student_boot.py').read_text(),
        'adapters/manifest.json': json.dumps(manifest, sort_keys=True),
        'adapters/scaling.json': spec.decode(),
        # importlib.metadata finds the existing general plugin on PYTHONPATH before vLLM starts.
        'lora_mix-0.1.0.dist-info/entry_points.txt': '[vllm.general_plugins]\nlora_mix = lora_mix.plugin:register\n',
        'lora_mix-0.1.0.dist-info/METADATA': 'Metadata-Version: 2.1\nName: lora-mix\nVersion: 0.1.0\n',
    })
    for pole in POLES:
        cfg = json.loads((TRAITS/'adapters'/'raw'/pole/'adapter_config.json').read_bytes())
        if cfg.get('r') != 64 or cfg.get('lora_alpha') != 64 or any(cfg.get(k) for k in
                ('use_dora', 'use_rslora', 'rank_pattern', 'alpha_pattern')):
            raise ValueError('Expected canonical rank-64 persona adapter')
        files['adapters/raw/'+pole+'/adapter_config.json'] = json.dumps(cfg, sort_keys=True)
    return lzma.compress(json.dumps(files, sort_keys=True).encode())


# Provider entrypoint runs BOOT_PY via python3 -c. Extract once on the ephemeral disk.
ENTRY = '''import base64,hashlib,json,lzma,os,sys,tempfile
from pathlib import Path
payload = base64.b64decode(os.environ.pop("PERSONA_PACK"),validate=True)
if hashlib.sha256(payload).hexdigest()!=os.environ["PERSONA_SHA256"]:
    raise ValueError("Corrupt dense package")
root=Path(tempfile.mkdtemp(prefix="persona-"))
for name,contents in json.loads(lzma.decompress(payload)).items():
    path=root/name
    path.parent.mkdir(exist_ok=True,parents=True)
    path.write_text(contents)
os.environ["PYTHONPATH"]=str(root)+os.pathsep+os.environ.get("PYTHONPATH","")
os.execv(sys.executable,[sys.executable,str(root/"persona_boot.py")])
'''


def stage_persona_body(body, here, previous):
    """Call instead of stage_student_body on an explicitly selected persona lease only."""
    from student_bootstrap import signed_link, stage_student_body
    if body['env']['MODEL_ALIAS'] != 'base' or body['gpu']['count'] != 1 or body['ports'] != ['8000/http']:
        raise ValueError('Expected single-board student plan and gateway')
    pin = checked_pin(here)
    payload = package(here)
    body = stage_student_body(body, here, previous)
    env = body['env']
    if any(json.loads(env['STUDENT_PIN'])[k] != v for k, v in PIN.items()):
        raise ValueError('Staged student does not match the pinned adapter')
    token = os.environ.get('HF_TOKEN') or (Path.home()/'.cache/huggingface/token').read_text().strip()
    with ThreadPoolExecutor(max_workers=6) as pool:
        links = pool.map(lambda p: signed_link('raw/'+p+'/B.safetensors', pin, token), POLES)
        for pole, link in zip(POLES, links):
            env['POLE_URL_'+pole] = link
    env.update(BOOT_PY=base64.b64encode(ENTRY.encode()).decode(),
               PERSONA_PACK=base64.b64encode(payload).decode(),
               PERSONA_SHA256=hashlib.sha256(payload).hexdigest(), PERSONA_SOURCE=SERVING)
    return body

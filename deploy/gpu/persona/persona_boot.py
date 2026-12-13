"""Run one dense student host. The provider watchdog and the existing hard lease guard remain active."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import importlib.metadata
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parent
WEIGHTS = ROOT / 'adapters'
REGISTRY = ROOT / 'agents'
ENGINE = 'http://127.0.0.1:8008'
MIXER = 'http://127.0.0.1:8002'
AUDIT = 'http://127.0.0.1:8003'
READY = threading.Event()


def route(method, path):
    if (method, path) in {('GET', '/v1/models'), ('POST', '/v1/chat/completions'),
                          ('POST', '/v1/completions'), ('POST', '/tokenize'),
                          ('POST', '/v1/chat/completions/render')}:
        return ENGINE + path
    if ((method == 'GET' and path == '/mixer/health')
            or (method in ('GET', 'POST') and path == '/mixer/agents')
            or (method == 'DELETE' and path.startswith('/mixer/agents/') and len(path) > 14)):
        return MIXER + path.removeprefix('/mixer')
    return None


def gateway(student):
    from aiohttp import ClientSession, ClientTimeout, web
    client = None
    bearer = 'Bearer ' + os.environ['INFERENCE_BEARER']

    async def relay(request):
        nonlocal client
        if not hmac.compare_digest(request.headers.get('Authorization', '').encode(), bearer.encode()):
            return web.Response(status=401)
        if request.method == 'GET' and request.path == '/teacher/boot':
            return web.json_response(student.progress())
        target = route(request.method, request.path)
        if target is None:
            return web.Response(status=404)
        if not READY.is_set():
            return web.Response(status=503)
        if client is None:
            client = ClientSession(timeout=ClientTimeout(total=240))
        try:
            async with client.request(request.method, target, data=await request.read(),
                                      headers={'Content-Type':'application/json', 'Authorization':bearer},
                                      allow_redirects=False) as upstream:
                out = web.StreamResponse(status=upstream.status, headers={
                    'Content-Type':upstream.headers.get('Content-Type', 'application/json')})
                await out.prepare(request)
                async for data in upstream.content.iter_any():
                    await out.write(data)
                await out.write_eof()
                return out
        except (OSError, TimeoutError):
            return web.Response(status=502)

    async def close(app):
        if client:
            await client.close()
    app = web.Application(client_max_size=4*1024*1024)
    app.router.add_route('*','/{rest:.*}',relay)
    app.on_cleanup.append(close)
    web.run_app(app,host='0.0.0.0',port=8000,handle_signals=False,access_log=None,print=None)


def checkpoint(model, revision, size, count, cache):
    from huggingface_hub import snapshot_download
    root = Path(snapshot_download(model, revision=revision, cache_dir=cache,
                                 allow_patterns=['*.safetensors','*.json','*.txt','*.jinja'], max_workers=8))
    files = list(root.glob('*.safetensors'))
    if len(files) != count or sum(f.stat().st_size for f in files) != size:
        raise ValueError('Wrong checkpoint shard count or size')
    return root


def prepare(student):
    from lora_mix import dense
    if (importlib.metadata.version('vllm') != '0.34.0' or importlib.metadata.version('xgrammar') != '0.2.8'
            or os.environ['MODEL_ALIAS'] != 'base'):
        raise ValueError('Unexpected student engine')
    gpu = subprocess.check_output(['nvidia-smi','--query-gpu=name,memory.total','--format=csv,noheader,nounits'],
                                  text=True).splitlines()
    if len(gpu) != 1 or 'H200' not in gpu[0] or int(gpu[0].split(',')[-1]) <= 135000:
        raise ValueError('Expected one H200')
    eps = [e for e in importlib.metadata.entry_points(group='vllm.general_plugins') if e.name == 'lora_mix']
    if len(eps) != 1 or eps[0].load().__module__ != 'lora_mix.plugin':
        raise ValueError('Dense plugin not installed')
    pin = json.loads(os.environ.pop('STUDENT_PIN'))
    cfg = pin.pop('config')
    if cfg['r'] != 64 or cfg['lora_alpha'] != 64 or cfg.get('use_dora') or cfg.get('use_rslora'):
        raise ValueError('Invalid p053 factors')
    manifest = json.loads((WEIGHTS/'manifest.json').read_bytes())
    entries = manifest['adapters']
    if pin['a0'] != manifest['A0_sha256_file'] or pin['b_sha256'] != entries['raw/p053']['B_sha256']:
        raise ValueError('Student hashes differ from manifest')
    student.common['stage'] = 'downloading'
    with ThreadPoolExecutor(max_workers=6) as pool:
        base = pool.submit(checkpoint, student.BASE, student.BASE_REV, student.BASE_BYTES, 7, student.ROOT)
        draft = pool.submit(checkpoint, student.DRAFT, student.DRAFT_REV, student.DRAFT_BYTES, 1, student.ROOT)
        jobs = [pool.submit(student.get_weights,os.environ.pop('STUDENT_A_URL'),pin['a0'],WEIGHTS/'A0.safetensors')]
        for name, entry in entries.items():
            folder = WEIGHTS/name
            if name == 'raw/p053':
                folder.mkdir()
                (folder/'adapter_config.json').write_text(json.dumps(cfg))
                key = 'STUDENT_B_URL'
            else:
                key = 'POLE_URL_' + folder.name
            jobs.append(pool.submit(student.get_weights,os.environ.pop(key),entry['B_sha256'],folder/'B.safetensors'))
        for future in jobs:
            future.result()
        REGISTRY.mkdir()
        config = dense.make_config(str(WEIGHTS),'raw',{'p053':1.0},str(REGISTRY/'dense.json'))
        if len(config['poles']) != 11 or config['multipliers']['p053'] != 1.0 or config['rank'] != 64:
            raise ValueError('Invalid dense config')
        base, draft = base.result(), draft.result()
    if json.loads((base/'config.json').read_bytes())['quantization_config']['quant_method'] != 'fp8':
        raise ValueError('Expected FP8 weights')
    template = base64.b64decode(os.environ.pop('STUDENT_TEMPLATE_B64'),validate=True)
    if (hashlib.sha256(template).hexdigest() != student.common['TEMPLATE'] or
            json.loads((base/'tokenizer_config.json').read_bytes())['chat_template'].encode() != template):
        raise ValueError('Chat template changed')
    (ROOT/'student.jinja').write_bytes(template)
    student.receipt.update(pin, alias='p053',rank=64,on_disk_scale=1,signature=config['signature'],
                           source=os.environ['PERSONA_SOURCE'], package_sha256=os.environ['PERSONA_SHA256'])
    return base, draft, config


def command(base, draft, port):
    spec = json.dumps(dict(method='eagle3',model=str(draft),num_speculative_tokens=3))
    return ['vllm','serve',str(base),'--served-model-name','base','--host','127.0.0.1','--port',str(port),
            '--max-model-len',os.environ['STUDENT_CONTEXT'],'--gpu-memory-utilization','0.92','--max-num-seqs','64',
            '--enable-prefix-caching','--enable-prompt-tokens-details','--reasoning-parser','qwen3',
            '--reasoning-config.reasoning_start_str','<think>','--reasoning-config.reasoning_end_str','</think>',
            '--speculative-config',spec,'--enable-lora','--max-lora-rank','8','--max-loras','1',
            '--middleware','lora_mix.middleware.LoraMixMiddleware','--enable-scale-out',
            '--chat-template',str(ROOT/'student.jinja'),'--chat-template-content-format','string',
            '--default-chat-template-kwargs','{"enable_thinking":false}','--structured-outputs-config','{"backend":"xgrammar"}']


def wait_ready(url, procs, timeout):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if any(p.poll() is not None for p in procs):
            raise RuntimeError('Inference stack exited before readiness')
        try:
            with urllib.request.urlopen(url,timeout=4) as response:
                return response.read()
        except (OSError, TimeoutError):
            time.sleep(2)
    raise TimeoutError('Local service not ready in time')


def stop(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=45)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid,signal.SIGKILL)
            proc.wait()


def serve(student):
    base, draft, config = prepare(student)
    key = os.environ['INFERENCE_BEARER']
    env = dict(os.environ, MIXER_AGENT_DIR=str(REGISTRY), MIXER_ADAPTERS_ROOT=str(WEIGHTS),
               LORA_MIX_DENSE_CONFIG=str(REGISTRY/'dense.json'), MIXER_MODEL_ID=str(base),
               MIXER_API_KEY=key, SERVING_API_KEY=key, MIXER_VLLM=ENGINE, MIXER_REQUIRE_AUDIT='1',
               SERVE_ITER='1', VLLM_DISABLE_COMPILE_CACHE='1', VLLM_LORA_ENABLE_DUAL_STREAM='0')
    # As in serving/launch/serve.sh, the audit uses a different local port and process.
    # Only the normal, non-batch-invariant process is ever eligible for play.
    mixer = subprocess.Popen([sys.executable,'-m','lora_mix.mixer'],env=env,start_new_session=True)
    try:
        student.common['stage'] = 'isolation-audit'
        audit = subprocess.Popen(command(base,draft,8003),env=dict(env,VLLM_BATCH_INVARIANT='1'),start_new_session=True)
        try:
            wait_ready(MIXER+'/live',[mixer,audit],90)
            wait_ready(AUDIT+'/health',[mixer,audit],1150)
            subprocess.run([sys.executable,str(ROOT/'isolation_audit.py'),'--set','raw','--iter','1',
                            '--signature',config['signature'],'--out',str(REGISTRY/'isolation_audit.json')],
                           env=dict(env,AUDIT_VLLM=AUDIT,AUDIT_MIXER=MIXER),check=True,timeout=300)
        finally:
            stop(audit)
        (REGISTRY/'dense_status.json').unlink(missing_ok=True)
        student.common['stage'] = 'loading'
        play = subprocess.Popen(command(base,draft,8008),env=env,start_new_session=True)
        try:
            wait_ready(ENGINE+'/health',[play,mixer],1150)
            h = json.loads(wait_ready(MIXER+'/health',[play,mixer],150))
            ident = h['identity']
            if (not h['ok'] or not h['canary']['ok'] or ident['worker']['verified'] != config['expected'] or
                    ident['base_adapters'] != {'p053':1.0} or ident['audit']['signature'] != config['signature']
                    or not ident['audit']['ok'] or ident['audit']['summary']['tokens'] != 1024):
                raise ValueError('Dense play server does not match the audited stack')
            READY.set()
            print('Verified dense p053, ten raw poles, isolation audit and production canary.',flush=True)
            while play.poll() is None and mixer.poll() is None:
                time.sleep(2)
            raise RuntimeError('Inference service exited')
        finally:
            READY.clear()
            stop(play)
    finally:
        stop(mixer)


def main():
    import student_boot as student
    student.common['progress'] = student.progress
    for sig in (signal.SIGINT,signal.SIGTERM):
        signal.signal(sig,lambda *_:sys.exit(1))
    threading.Thread(target=student.common['boot_and_hard_guard'],daemon=True).start()
    try:
        threading.Thread(target=gateway,args=(student,),daemon=True).start()
        serve(student)
    finally:
        student.common['self_terminate']('Dense student boot or serving process exited')


if __name__ == '__main__':
    main()

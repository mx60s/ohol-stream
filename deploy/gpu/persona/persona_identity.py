"""Validate p053 and the additional persona independently, then leave only the launch-probe registration."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics

from persona_bootstrap import PIN, SCALING, SERVING, checked_pin, metadata, package

PROBE = 'persona-preflight'
NEUTRAL = 'persona-p053-check'
GENOME = {'O_high':0.118,'C_high':0.208,'E_high':0.568,'A_high':0.183,'N_high':0.192}


def expected():
    manifest, _ = metadata()
    return {'a0_sha256':PIN['a0'], 'b_sha256':{k.split('/')[1]:v['B_sha256'] for k,v in manifest['adapters'].items()}}


def check_health(health, meta, hashes):
    identity = health['identity']
    worker, audit = identity['worker'], identity['audit']
    if not (health['ok'] and health['canary']['ok'] and health['mode'] == 'dense'
            and identity['set'] == 'raw' and identity['base_adapters'] == {'p053':1.0}
            and identity['expected'] == worker['verified'] == hashes
            and sorted(identity['poles']) == sorted(hashes['b_sha256'])
            and meta['signature'] == identity['current_signature'] == identity['signature'] == audit['signature']
            and worker['ok'] and worker['alive'] and worker['attached_layers'] > 0
            and not worker['invalid_requests'] and not any(worker['flags'].values())
            and audit['ok'] and audit['summary']['tokens'] == 1024 and audit['iter'] == worker['serve_iter']
            and health['scaling']['sha256'] == hashlib.sha256(health['scaling']['text'].encode()).hexdigest() == SCALING):
        raise ValueError('Worker, isolation, scaling or persona pins do not match')


def check_registration(entry, genome, hashes):
    weights = entry['weights']
    if not (entry['model'].startswith('agent-' if genome else 'shared-') and entry['rank'] == 64
            and entry['coefficients'] == genome and set(weights) == set(genome) | {'p053'}
            and weights['p053'] == 1.0 and all(math.isfinite(v) and v > 0 for v in weights.values())
            and entry['scaling']['sha256'] == SCALING
            and entry['identity'] == {'set':'raw', 'a0_sha256':PIN['a0'],
                                      'b_sha256':{k:hashes['b_sha256'][k] for k in weights}}):
        raise ValueError('The registered model is missing p053 or the expected genome')


def stable_shift(a, b):
    common = set.intersection(*(set(d) for d in a+b))
    result = {}
    for token in sorted(common):
        x, y = [d[token] for d in a], [d[token] for d in b]
        delta = statistics.mean(y)-statistics.mean(x)
        if abs(delta) > max(0.02,4*(max(x)-min(x)),4*(max(y)-min(y))):
            result[token] = round(delta,5)
    return result


def compare_routes(call, probes, models):
    cases = []
    for stage in ('adult','weaned','infant'):
        pool = [row for row in probes['cases'] if stage in row['strata']]
        if not pool:
            continue
        row = min(pool,key=lambda r:('before_compaction' not in r['strata'],r['id']))
        if row['id'] not in probes['held_rows'] or not row['life'].startswith('pilot-qwen397b-teacher-sentence-20261212'):
            raise ValueError('Expected a held-out teacher situation')
        request = dict(row['request'],temperature=0,seed=71,max_tokens=1,logprobs=True,top_logprobs=15,stream=False)
        if request['chat_template_kwargs'] != {'enable_thinking':False} or 'one short, complete sentence' not in request['messages'][0]['content']:
            raise ValueError('Wrong held-out wire template')
        request.pop('model',None)
        request.pop('usage',None)
        draws = [[],[],[]]
        # Warm each route, then repeat in varying order to distinguish drift from a model change.
        for index, k in enumerate((0,1,2, 2,1,0, 1,0,2, 0,2,1)):
            reply = call('POST','/v1/chat/completions',{**request,'model':models[k]})
            if reply['model'] != models[k]:
                raise ValueError('Model label changed in transit')
            if index >= 3:
                logits = reply['choices'][0]['logprobs']['content'][0]['top_logprobs']
                draws[k].append({t['token']:t['logprob'] for t in logits})
        p053 = stable_shift(draws[0],draws[1])
        persona = stable_shift(draws[1],draws[2])
        cases.append(dict(source=row['id'],stage=stage,prompt_sha256=hashlib.sha256(json.dumps(request,sort_keys=True).encode()).hexdigest(),
                          base_to_p053=p053,p053_to_persona=persona,draws=draws))
        if len(p053) >= 2 and len(persona) >= 2:
            return cases
    raise ValueError('Could not distinguish both adapter effects on the same replicated prompt')


def verify(call, here, context, pod_id, save):
    pin = checked_pin(here)
    meta = call('GET','/teacher/boot')['adapter']
    if (any(meta.get(k) != v for k,v in PIN.items()) or meta['source'] != SERVING
            or meta['package_sha256'] != hashlib.sha256(package(here)).hexdigest()):
        raise ValueError('Unexpected student or serving code')
    models = call('GET','/v1/models')['data']
    if len(models) != 1 or models[0]['id'] != 'base' or models[0]['max_model_len'] != context:
        raise ValueError('Expected the dense base endpoint with the configured side context')
    hashes = expected()
    health = call('GET','/mixer/health')
    check_health(health,meta,hashes)
    if any(e['id'] not in (NEUTRAL,PROBE) for e in call('GET','/mixer/agents')['agents']):
        raise ValueError('Refusing to run startup diagnostics while live agents are registered')
    keep = False
    try:
        try:
            neutral = call('POST','/mixer/agents',dict(id=NEUTRAL,set='raw',coefficients={}))
            check_registration(neutral,{},hashes)
            probe = call('POST','/mixer/agents',dict(id=PROBE,set='raw',coefficients=GENOME))
            check_registration(probe,GENOME,hashes)
            cases = compare_routes(call,json.loads(Path(pin['probes_path']).read_bytes()),
                                   ['base',neutral['model'],probe['model']])
        finally:
            call('DELETE','/mixer/agents/'+NEUTRAL)
        check_health(call('GET','/mixer/health'),meta,hashes)
        proof = dict(verified=True, mode='dense', max_model_len=context, pod_id=pod_id, pin=meta,
                     listed_models=['base'], probe_id=PROBE, probe_model=probe['model'], probe_coefficients=GENOME,
                     probe_registration=probe, neutral_registration=neutral, cases=cases,
                     worker_verified=hashes, audit=health['identity']['audit'])
        save(proof)
        keep = True
        return proof
    finally:
        if not keep:
            call('DELETE','/mixer/agents/'+PROBE)


def main():
    from lease import load, provider, CONTEXT, HERE, attempt_name, write
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--attempt',type=int,required=True)
    n = parser.parse_args().attempt
    lease = load('student',n)
    if (n < 5 or lease['phase'] != 'booked' or lease['model'] != 'base'
            or lease['base'] != f"https://{lease['pod_id']}-8000.proxy.runpod.net/v1"):
        raise ValueError('Expected a new persona trial lease')
    key = provider.INFERENCE_KEY.read_text().strip()
    def call(method, path, data=None):
        return provider.api(method,lease['base'].removesuffix('/v1')+path,data,key=key,timeout=90)
    receipt = HERE/(attempt_name('student',n)+'-route-identity.json')
    proof = verify(call,HERE,CONTEXT,lease['pod_id'],lambda data:write(receipt,data))
    print(json.dumps({k:proof[k] for k in ('verified','probe_id','probe_model','max_model_len')}))


if __name__ == '__main__':
    main()

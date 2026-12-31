"""Local-only checks with miniature tensors and synthetic endpoint responses. Set STUDENT_GPU_OPS to the student lease module directory."""
import asyncio
import base64
import hashlib
import importlib.metadata
import io
import json
import lzma
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import persona_bootstrap as stage
import persona_identity as ident
import persona_boot as boot

if not os.environ.get('STUDENT_GPU_OPS'):
    raise unittest.SkipTest('Set STUDENT_GPU_OPS to the private GPU launcher directory for integration tests')
OPS = Path(os.environ['STUDENT_GPU_OPS']).resolve(strict=True)
sys.path.insert(0,str(OPS))
import student_bootstrap


class Tests(unittest.TestCase):
    def test_scaling_pins(self):
        profile = json.loads((stage.HERE.parents[1]/'study/teacher-student-profile.json').read_text())
        settings = profile['persona']['settings']
        self.assertEqual(profile['persona']['playMinutes'],30)
        self.assertEqual(settings['TRAIT_FOUNDER_SD'],'0.30')
        self.assertEqual(profile['baselineAttempt'],'21')
        self.assertEqual(profile['priorInterventions'],{'11':'actions','12':'actions','13':'actions','14':'actions','15':'actions','17':'actions','20':'actions'})
        self.assertEqual(profile['settings']['TRACE_LOOP_INTERVENTION'],'actions')
        self.assertEqual(profile['playMinutes'],90)
        self.assertEqual(profile['baseline21'],{'OHOL_SETTING_mtsEmberShaftSeconds':'16'})
        self.assertNotIn('OHOL_SETTING_mtsEmberShaftSeconds', {**profile['settings'],**profile['baseline20'],**settings})
        self.assertEqual(profile['baseline20']['MTS_SINGLE_DAUGHTER_AGE'],'25')
        self.assertNotIn('MTS_SINGLE_DAUGHTER_AGE', {**profile['settings'],**settings})
        self.assertEqual(profile['settings']['TRACE_LOOP_COMPRESSION'],'0')
        self.assertNotIn('TRACE_LOOP_INTERVENTION',settings)
        self.assertNotIn('TRACE_LOOP_COMPRESSION',settings)
        self.assertEqual(stage.TRAIT_FACTOR,0.60)
        self.assertEqual(settings['MIXED_P053_B_SHA256'],stage.PIN['b_sha256'])
        manifest, spec = stage.metadata()
        self.assertEqual(settings['MIXED_SCALING_SHA256'],hashlib.sha256(spec).hexdigest())
        self.assertEqual(settings['MIXED_SCALING_VERSION'],json.loads(spec)['version'])
        self.assertEqual(manifest['scaling']['sha256'],settings['MIXED_SCALING_SHA256'])
        self.assertEqual(manifest['scaling']['version'],settings['MIXED_SCALING_VERSION'])
        self.assertNotIn('MIXED_SCALING_SHA256',profile['settings'])
        with self.assertRaisesRegex(ValueError,'Source scaling spec changed'):
            stage.persona_scaling(stage.serving_file('adapters/scaling.json') + b' ')

    def test_stage(self):
        env = {'MODEL_ALIAS':'base'}
        body = dict(gpu={'count':1},ports=['8000/http'],env=env)
        with patch.dict(os.environ,HF_TOKEN='local-synthetic-token'), \
             patch.object(student_bootstrap,'signed_link',side_effect=lambda n,p,t:'signed/'+n) as signed, \
             patch('urllib.request.urlopen',return_value=io.BytesIO(b'{"r":64,"lora_alpha":64}')):
            stage.stage_persona_body(body,OPS,OPS.parents[1]/'teacher397b-collection')
            self.assertEqual(signed.call_count,12)
        self.assertNotIn('local-synthetic-token',json.dumps(body))
        self.assertEqual(env['PERSONA_SHA256'],hashlib.sha256(stage.package(OPS)).hexdigest())
        self.assertEqual(base64.b64decode(env['PERSONA_PACK']),stage.package(OPS))
        self.assertEqual({k.removeprefix('POLE_URL_') for k in env if k.startswith('POLE_URL_')},set(stage.POLES))
        with patch.dict(os.environ,env),patch('os.execv') as run,tempfile.TemporaryDirectory(dir=stage.HERE) as tmp:
            with patch('tempfile.mkdtemp',return_value=tmp):
                exec(base64.b64decode(env['BOOT_PY']),{})
            self.assertEqual(Path(run.call_args.args[1][1]),Path(tmp)/'persona_boot.py')
            self.assertTrue((Path(tmp)/'isolation_audit.py').exists())

    def test_gateway(self):
        from aiohttp import web
        with patch.object(web,'run_app') as run,patch.dict(os.environ,INFERENCE_BEARER='synthetic'):
            boot.gateway(SimpleNamespace(progress=lambda:{'phase':'ok'}))
        relay = next(iter(run.call_args.args[0].router.routes())).handler
        for m,p in [('GET','/mixer/health'),('GET','/mixer/agents'),('POST','/mixer/agents'),
                    ('DELETE','/mixer/agents/persona-preflight'),('GET','/v1/models'),('GET','/teacher/boot')]:
            r = SimpleNamespace(method=m,path=p,headers={})
            self.assertEqual(asyncio.run(relay(r)).status,401)
            r.headers.update(Authorization='Bearer synthetic')
            self.assertEqual(asyncio.run(relay(r)).status,200 if p=='/teacher/boot' else 503)
        self.assertIsNone(boot.route('POST','/v1/load_lora_adapter'))

    def test_dense(self):
        import torch
        from safetensors.torch import save_file
        with tempfile.TemporaryDirectory(dir=stage.HERE) as tmp:
            root = Path(tmp)
            for name,text in json.loads(lzma.decompress(stage.package(OPS))).items():
                file = root/name
                file.parent.mkdir(parents=True,exist_ok=True)
                file.write_text(text)
            weights = root/'adapters'
            (weights/'raw/p053').mkdir()
            (weights/'raw/p053/adapter_config.json').write_bytes((weights/'raw/A_high/adapter_config.json').read_bytes())
            manifest = json.loads((weights/'manifest.json').read_text())
            def tensor(path,label,shape,scale):
                save_file({'model.layers.0.self_attn.q_proj.lora_'+label+'.weight':torch.ones(shape)*scale},path)
                return hashlib.sha256(path.read_bytes()).hexdigest()
            manifest['A0_sha256_file']=tensor(weights/'A0.safetensors','A',(64,2),1.0)
            for n,(directory,entry) in enumerate(manifest['adapters'].items()):
                entry['B_sha256']=tensor(weights/directory/'B.safetensors','B',(2,64),1+n)
            (weights/'manifest.json').write_text(json.dumps(manifest))
            reg = root/'agents'
            reg.mkdir()
            conf = str(reg/'dense.json')
            sys.path.insert(0,tmp)
            with patch.dict(os.environ,MIXER_ADAPTERS_ROOT=str(weights),MIXER_AGENT_DIR=str(reg),
                            MIXER_REQUIRE_AUDIT='1',LORA_MIX_DENSE_CONFIG=conf), \
                 patch('urllib.request.urlopen',side_effect=AssertionError('network')):
                eps = list(importlib.metadata.entry_points(group='vllm.general_plugins',name='lora_mix'))
                self.assertEqual(len(eps),1)
                self.assertEqual(eps[0].load().__module__,'lora_mix.plugin')
                from lora_mix import dense,middleware,mixer
                self.assertTrue(Path(mixer.__file__).is_relative_to(root))
                cfg = dense.make_config(str(weights),'raw',{'p053':1.0},conf)
                self.assertEqual(len(dense.load_factors(cfg)[1]),11)
                mixer.configure()
                m=mixer.Mixer()
                neutral = m.create(dict(id=ident.NEUTRAL,set='raw',coefficients={}))
                probe = m.create(dict(id=ident.PROBE,set='raw',coefficients=ident.GENOME))
                with patch.dict(ident.PIN,a0=manifest['A0_sha256_file']):
                    ident.check_registration(neutral,{},cfg['expected'])
                    ident.check_registration(probe,ident.GENOME,cfg['expected'])
                self.verify_weights(m)
                requests = []
                async def app(scope,recv,send):
                    requests.append(json.loads((await recv())['body']))
                    await send(dict(type='http.response.start',status=200,headers=[(b'content-type',b'application/json')]))
                    await send(dict(type='http.response.body',body=b'{"model":"base"}'))
                proxy=middleware.LoraMixMiddleware(app)
                for path in ('/v1/chat/completions','/v1/completions'):
                    salts=set()
                    for item in [dict(model='base'),neutral,probe,dict(model='agent-unknown')]:
                        model=item['model']
                        scope = dict(type='http',method='POST',path=path,headers=[])
                        async def recv():
                            return dict(type='http.request',body=json.dumps({'model':model}).encode())
                        sent=[]
                        async def send(msg):
                            sent.append(msg)
                        asyncio.run(proxy(scope,recv,send))
                        if model=='agent-unknown':
                            self.assertEqual(sent[0]['status'],404)
                            continue
                        self.assertEqual(json.loads(sent[-1]['body'])['model'],model)
                        self.assertEqual(requests[-1]['model'],'base')
                        if model=='base':
                            self.assertNotIn('vllm_xargs',requests[-1])
                        else:
                            self.assertEqual(json.loads(requests[-1]['vllm_xargs'][dense.XARG_KEY]),item['weights'])
                            salts.add(requests[-1]['cache_salt'])
                    self.assertEqual(len(salts),2)
                self.verify_receipt(mixer,m,cfg,neutral,probe)
            sys.path.remove(tmp)

    def verify_weights(self,m):
        from lora_mix import scaling
        original = scaling.parse_spec(stage.serving_file('adapters/scaling.json'))
        regimes = set()
        cases = [{}, ident.GENOME, {'O_high':0.2}, {'O_high':1,'C_high':1,'E_high':1},
                 {k+'_high':1 for k in 'OCEAN'}, {k+'_low':1 for k in 'OCEAN'}]
        for index,coeff in enumerate(cases):
            expected = scaling.scale(coeff,original)
            entry = m.create(dict(id=f'test-{index}',set='raw',coefficients=coeff))
            actual = entry['scaling']
            self.assertEqual(actual['cap'],2.7)
            self.assertEqual(actual['version'],stage.SCALING_VERSION)
            self.assertEqual(actual['sha256'],stage.SCALING)
            self.assertEqual(entry['coefficients'],coeff)
            self.assertEqual(set(entry['weights']),set(expected['weights'])|{'p053'})
            self.assertEqual(entry['weights']['p053'],1.0)
            for pole,weight in expected['weights'].items():
                self.assertAlmostEqual(entry['weights'][pole],weight * 0.60,places=12)
            regimes.add((actual['cap_bound'],actual['floor_fallback']))
        self.assertEqual(regimes,{(False,False),(True,False),(True,True)})

    def verify_receipt(self,mixer,m,cfg,neutral,probe):
        from lora_mix import dense
        hashes = ident.expected()
        meta = dict(ident.PIN,source=stage.SERVING,signature=cfg['signature'],package_sha256=hashlib.sha256(stage.package(OPS)).hexdigest())
        dense.write_status(dict(pid=os.getpid(),signature=cfg['signature'],poles=cfg['poles'],attached_layers=1,
                                verified=hashes,dual_stream=False,invalid_requests=0,flags=dense.process_flags(),serve_iter='1'))
        (Path(mixer.AGENT_DIR)/'isolation_audit.json').write_text(json.dumps(dict(
            iter='1',signature=cfg['signature'],ok=True,summary={'tokens':1024})))
        m.canary={'ok':True}
        cfg_hashes=mixer.DENSE_CFG
        with patch.dict(cfg_hashes,expected=hashes),patch.object(mixer,'vllm_loaded',return_value={'base'}),patch.object(mixer,'kv_stats',return_value={}):
            health=m.health()
        ident.check_health(health,meta,hashes)
        for success in (True,False):
            models = {}
            def call(method,path,data=None):
                if path=='/teacher/boot': return dict(adapter=meta)
                if path=='/v1/models': return dict(data=[dict(id='base',max_model_len=24576)])
                if path=='/mixer/health': return health
                if method=='GET' and path=='/mixer/agents': return dict(agents=[])
                if method=='DELETE':
                    return models.pop(path.split('/')[-1],None)
                if path=='/mixer/agents':
                    entry=dict(probe if data['coefficients'] else neutral)
                    entry['identity']=dict(set='raw',a0_sha256=hashes['a0_sha256'],
                                           b_sha256={k:hashes['b_sha256'][k] for k in entry['weights']})
                    models[data['id']]=entry['model']
                    return entry
                self.assertEqual(path,'/v1/chat/completions')
                model=data['model']
                shift=0 if model=='base' else 2 if model==probe['model'] and success else 1
                top=[dict(token=str(i),logprob=-i-shift) for i in range(15)]
                return dict(model=model,choices=[dict(logprobs=dict(content=[dict(top_logprobs=top)]))])
            saved=[]
            if success:
                result=ident.verify(call,OPS,24576,'synthetic',saved.append)
                self.assertEqual(saved,[result])
                self.assertEqual(models,{ident.PROBE:result['probe_model']})
            else:
                with self.assertRaisesRegex(ValueError,'Could not distinguish'):
                    ident.verify(call,OPS,24576,'synthetic',saved.append)
                self.assertFalse(saved or models)


if __name__ == '__main__':
    unittest.main()

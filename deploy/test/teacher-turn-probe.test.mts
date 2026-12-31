import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
const study = fileURLToPath(new URL('../study/',import.meta.url));
for (const name of ['shared.env','control.env','pilot.env','fly-pilot.env','pilot-repeat.env','teacher-matched.env']) {
  for (const line of fs.readFileSync(path.join(study,name),'utf8').split('\n')) {
    const m=/^([A-Za-z][A-Za-z0-9_]*)=(.*)$/.exec(line); if(m) process.env[m[1]]=m[2].replace(/^"(.*)"$/,'$1');
  }
}
process.env.OHOL_NO_DOTENV='1';
const {config} = await import('../../agents/src/config.ts');
const {effective} = await import('../../agents/src/tools/study-config.ts');
const {runTeacherProbe,example} = await import('../study/teacher-turn-probe.mts');
const {teacherRoute,stopReason} = await import('../study/teacher-pilot.mjs');
const {collectionTarget} = await import('../study/teacher-collection-target.mjs');
const {readThinkingResult} = await import('../../agents/src/agent/thinkturn.ts');
const {thinkingProblems} = await import('../../agents/src/tools/mode-probe.ts');
const {parseStrictTraceReply} = await import('../../agents/src/agent/trace.ts');
const {thinkRequestOptions,summaryCallOptions} = await import('../../agents/src/agent/agent.ts');
const {visibleSideReplyProblem} = await import('../../agents/src/agent/memory.ts');
const {thinkSuffix,thinkPromptOptions} = await import('../../agents/src/agent/prompt.ts');
const reference=JSON.parse(fs.readFileSync(path.join(study,'teacher-student-render.json'),'utf8'));
const fixed='0406ee087200fb40a45f';
const normal=(text:string)=>({text,model:config.llmModel,servedModel:config.llmModel,finishReason:'stop',reasoningTokens:0,latencyMs:1,promptTokens:3,completionTokens:12,costUsd:0});
test('matched pilot launches give the founders four years and mothers five to six years between births',()=>{
  function spacing(files:string[]) {
    const {config,server}=effective(files.map(file=>path.join(study,file))) as {
      config:{founderGraceYears:number}, server:Record<string,string>
    };
    const eveSeconds=Number(server.mtsEveBirthCooldownSeconds);
    assert.equal(config.founderGraceYears*60,eveSeconds,files.join(' + '));
    return [config.founderGraceYears,eveSeconds,Number(server.mtsBirthCooldownMinSeconds),Number(server.mtsBirthCooldownMaxSeconds)];
  }
  for(const arm of ['control.env','mixed.env']) assert.deepEqual(spacing(['shared.env',arm]),[3,180,240,300]);
  const host=['shared.env','control.env','pilot.env','fly-pilot.env'];
  assert.deepEqual(spacing([...host,'teacher-pilot.env']),[3,180,240,300]);
  const matched=[...host,'pilot-repeat.env'];
  assert.deepEqual(spacing(matched),[4,240,300,360]);
  assert.deepEqual(spacing([...matched,'teacher-matched.env']),[4,240,300,360]);
});
test('matched decision decoder and live parser end the thought at its first terminator',()=>{
  const ex=example(21);
  assert.equal(config.traceSingleSentence,true);
  const pattern=(ex.options.extra as any).response_format.format.elements[0].pattern;
  assert.equal(pattern,String.raw`[^<{\n \t.!?。！？][^<\n.!?。！？]{0,298}[.!?。！？]\n`);
  const grammar=new RegExp('^(?:'+pattern+')$','u');
  for(const [line,expected] of [['A berry is here.',true],['Where is my baby?',true],['我饿了。',true],['x'.repeat(299)+'!',true],['x'.repeat(300)+'.',false],['I need to:',false],['I need to. Then I',false],['A. B.',false],['!',false]] as const){
    const raw=line+'\n<tool_call>\n{"name": "look", "arguments": {}}\n</tool_call>';
    assert.equal(grammar.test(line+'\n'),expected);
    assert.equal(parseStrictTraceReply(normal(raw),ex.tools,68,true).ok,expected);
  }
});
const okChat=async (ms:any[],opts:any)=>{
  assert.equal(opts.noFallback,true);
  if (opts.extra.chat_template_kwargs.enable_thinking) {
    assert.equal(opts.stream,true);
    assert.equal(opts.extra.thinking_token_budget,config.thinkTokens);
    assert.equal(opts.extra.tool_choice,'none');
    return {...normal('{"thought":"I can eat.","goal":"Find a gooseberry bush."}'),reasoningText:'Consider the nearby food.',reasoningTokens:6};
  }
  assert.equal(opts.extra.chat_template_kwargs.enable_thinking,false);
  if (!opts.extra.response_format) { assert.equal(opts.json,false); return normal('I picked up a stone.'); }
  const [thought,call]=opts.extra.response_format.format.elements;
  const bounded=call.tags.find((t:any)=>t.begin.includes('"say"')).content.json_schema.properties.text;
  const hidden=bounded.enum?.[0];
  if (!hidden) return normal('I can look.\n<tool_call>\n{"name": "look", "arguments": {}}\n</tool_call>');
  assert.ok(!JSON.stringify(ms).includes(fixed));assert.ok(!JSON.stringify(opts.extra.tools).includes(fixed));assert.equal(thought.pattern,fixed+'\\n');
  return normal(fixed+'\n<tool_call>\n{"name": "say", "arguments": {"text": "'+hidden+'"}}\n</tool_call>');
};
const okPost=async(url:string,body:any)=>{
  if (url.endsWith('/tokenize')) {assert.equal(body.add_special_tokens,false);assert.ok(Object.values(reference.examples).some((x:any)=>x.prompt===body.prompt));return {tokens:[5,6,9]};}
  assert.ok(url.endsWith('/v1/chat/completions/render')); assert.equal(body.tool_choice,'none');assert.equal(body.chat_template_kwargs.enable_thinking,false);
  assert.ok(body.messages.every((m:any)=>m.role!=='tool' && typeof m.content==='string')); return {token_ids:[5,6,9]};
};
test('shared pilot renders student prompts and exact tags for babies and adults; real and hidden-grammar calls must pass',async()=>{
  assert.equal(config.traceTurnsMax,75);assert.equal(config.traceTurnsKeep,50);assert.equal(config.traceRepeatGuard,true);
  assert.equal(config.llmMaxModelLen,16384);
  const proof=await runTeacherProbe(okPost,okChat,()=>fixed);
  assert.equal(proof.ok,true);assert.deepEqual(proof.calls.map(c=>c.kind),['decoder','ordinary','decoder','ordinary','think','year']);
  assert.deepEqual(proof.renderedTokens.map(x=>x.count),[3,3]);assert.equal(reference.templateSha256,'a55ee1b1660128b7098723e0abcd92caa0788061051c62d51cbe87d9cf1974d8');
  for (const [age,cap] of [[1,2],[21,68]]) {
    const e=example(age);const say=(e.options.extra as any).response_format.format.elements[1].tags.find((t:any)=>t.begin.includes('"say"'));
    const grammar=new RegExp(say.content.json_schema.properties.text.pattern,'u');
    assert.match('🍃'.repeat(cap),grammar);
    assert.doesNotMatch('🍃'.repeat(cap+1),grammar);
    assert.doesNotMatch('F\f',grammar);
  }
});
test('unsupported renderer is rejected without generation; a backend ignoring constraints or native postprocessing cannot pass',async()=>{
  let calls=0;
  await assert.rejects(()=>runTeacherProbe(async(u,b)=>u.endsWith('/tokenize')?{tokens:[1,2]}:okPost(u,b),async(m,o)=>{calls++;return okChat(m,o)}),/renderer differs/);
  assert.equal(calls,0);
  await assert.rejects(()=>runTeacherProbe(okPost,async()=>normal('I see a stone.\n<tool_call>\n{"name": "look", "arguments": {}}\n</tool_call>'),()=>fixed),/hidden thought constraint/);
  await assert.rejects(()=>runTeacherProbe(okPost,async()=>({...normal('a'),toolCalls:[{}]}),()=>fixed),/violated student rules/);
});
test('matched deliberate thinking streams reasoning for six rounds while memory writes stay visible-only',()=>{
  assert.equal(config.thinkTurns,6);assert.equal(config.thinkRememberMax,0);
  const t=thinkRequestOptions(config);
  assert.equal(t.maxTokens,1900);assert.equal(t.stream,true);
  assert.deepEqual(t.extra,{chat_template_kwargs:{enable_thinking:true},thinking_token_budget:1400});
  assert.equal(config.llmCaptureReasoning,true);
  for(const years of [false,true]){
    const opts=summaryCallOptions(config,years);
    assert.deepEqual(opts.extra,{chat_template_kwargs:{enable_thinking:false}});
    assert.equal(opts.strictTraceEnvelope,true);
  }
  assert.match(thinkSuffix(thinkPromptOptions(config)!),/Include "goal"/);
  const r=normal('{"thought":"I can eat.","goal":"Find food."}');
  assert.deepEqual(thinkingProblems({...r,reasoningTokens:6,reasoningText:'Consider the nearby food.'},config),[]);
  assert.match(thinkingProblems(r,config).join(' '),/no reasoning text/);
  assert.equal(readThinkingResult({...r,text:'{"thought":"I can eat."}'},config).ok,false);
  assert.ok(visibleSideReplyProblem({...r,reasoningTokens:100}));assert.ok(visibleSideReplyProblem({...r,finishReason:'length'}));
});
test('dedicated endpoint binding and generation four target use real links and accepted rounds',()=>{
  const base='https://abcdef-8000.proxy.runpod.net/v1';assert.equal(teacherRoute(base).LLM_BASE_URL,base);assert.throws(()=>teacherRoute('https://openrouter.ai/api/v1'));
  assert.equal(stopReason({contractError:true,target:true}),'reply-contract-failed');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'matched-target-'));try{
    const run='fresh-run';fs.mkdirSync(path.join(tmp,'research'));const dir=path.join(tmp,run+'-2026-12-12');fs.mkdirSync(dir);
    const lives=[1,2,3,4].map((n)=>({lifeId:'l'+n,lineageId:'l1',motherLifeId:n>1?'l'+(n-1):null,motherPlayerId:n>1?n-1:null,playerId:n,bornAt:n,bornGame:1000+n,generation:n,runId:run}));
    fs.writeFileSync(path.join(tmp,'research/lives.snapshot.json'),JSON.stringify(lives));const file=path.join(dir,'trace-decisions.jsonl');
    const lines=Array.from({length:7999},(_,i)=>JSON.stringify({round:i+1,playerId:2,agentId:'a01'}));fs.writeFileSync(file,lines.join('\n')+'\n');
    assert.equal(collectionTarget(tmp,run,1200),null);fs.appendFileSync(file,lines[0]+'\n');assert.equal(collectionTarget(tmp,run,1200),null);
    fs.appendFileSync(file,JSON.stringify({round:8000,playerId:2,agentId:'a01'})+'\n');assert.equal(collectionTarget(tmp,run,1183),null);assert.equal(collectionTarget(tmp,run,1184)?.decisions,8000);
    lives[2].motherPlayerId=90;fs.writeFileSync(path.join(tmp,'research/lives.snapshot.json'),JSON.stringify(lives));assert.equal(collectionTarget(tmp,run,1200),null);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('matched student verifies both base calls, rejects a reverted flag and records reasoning evidence', async () => {
  const initial = {...config};
  try {
    Object.assign(config,{llmModel:'qwen32b-night-adapter',llmSideModel:'base'});
    const probe = (which = '', changes = {}) => runTeacherProbe(okPost,async (ms,opts) => {
      const result = await okChat(ms,opts);
      if (!opts.model) return result;
      assert.equal(opts.model,'base');
      if (opts.stream) assert.ok(opts.deadline! - Date.now() > 110_000);
      return {...result,servedModel:'base',...((opts.stream ? 'think' : 'year') === which ? changes : {})};
    },()=>fixed);
    const proof = await probe();
    assert.equal(proof.thinkModel,'base');
    assert.equal(proof.ordinaryThoughtPattern,String.raw`[^<{\n \t.!?。！？][^<\n.!?。！？]{0,298}[.!?。！？]\n`);
    assert.deepEqual(proof.calls.slice(-2).map(c=>[c.servedModel,c.finishReason,c.reasoningTokens,c.reasoningChars>0]),
      [['base','stop',6,true],['base','stop',0,false]]);
    for (const kind of ['think','year']) {
      await assert.rejects(probe(kind,{servedModel:config.llmModel}),/violated|wrong served/);
      await assert.rejects(probe(kind,{finishReason:'length'}),/violated/);
      await assert.rejects(probe(kind,{traceEnvelopeError:'expected one assistant choice'}),/violated/);
    }
    await assert.rejects(probe('think',{reasoningText:null}),/violated/);
    config.llmVisibleSideReplies=true;
    await assert.rejects(probe(),/requires extended reasoning/);
    config.llmVisibleSideReplies=false;
    config.thinkTurn=false;
    await assert.rejects(probe(),/must offer think/);
  } finally { Object.assign(config,initial); }
});

test('persona actions and thinking use the same mix, base renders and writes memory, and the probe unregisters on rejection',async()=>{
  const {withProbeRoute}=await import('../study/teacher-turn-probe.mts');
  const initial={...config};
  const url='https://abc-8000.proxy.runpod.net/v1';
  const model='agent-persona-preflight-abcdef123456';
  const entry={id:'persona-preflight',model,loaded:true,set:'raw',coefficients:{O_high:.1,C_high:.2,E_high:.5,A_high:.2,N_high:.1},weights:{p053:1,E_high:.5}};
  let deleted=0;
  const send=async (where:any,o:any)=>{
    assert.equal(o.headers.authorization,'Bearer fixture');
    const path='/mixer/agents'+(o.method==='DELETE'?'/persona-preflight':'');
    assert.equal(where,new URL(path,url).href);
    if(o.method==='DELETE'){ deleted++;return Response.json({deleted:true}); }
    return Response.json({agents:[entry]});
  };
  try {
    Object.assign(config,{studyArm:'mixed',mixedIdentity:{p053BSha256:'a'.repeat(64)},mixerApiKey:'fixture',
      llmBaseUrl:url,llmModel:'base',llmSideModel:'base',pods:{pods:[{name:'teacher',llm:url,mixer:new URL('/mixer',url).href}]}});
    const probe=(wrong?:'ordinary'|'think'|'year',servedModel='base')=>withProbeRoute(send,route=>runTeacherProbe(async (u,b)=>{
      assert.equal((b as any).model,'base');return okPost(u,b);
    },async (ms,opts)=>{
      const r=await okChat(ms,opts);
      const kind=opts.stream ? 'think' : opts.extra?.response_format ? 'ordinary' : 'year';
      const expected=kind==='year' ? 'base' : model;
      assert.equal(opts.model,expected);
      return {...r,servedModel:kind===wrong ? servedModel : expected};
    },()=>fixed,route));
    const proof=await probe();
    assert.equal(proof.thinkModel,model);
    assert.deepEqual(proof.calls.map(x=>x.servedModel),[model,model,model,model,model,'base']);
    await assert.rejects(probe('ordinary'),/wrong served/);
    await assert.rejects(probe('think'),/thinking action violated/);
    await assert.rejects(probe('think','agent-other-123456abcdef'),/thinking action violated/);
    await assert.rejects(probe('year',model),/wrong served annual memory/);
    entry.weights.p053=.5;
    await assert.rejects(probe(),/trace adapter weight/);
    assert.equal(deleted,6);
    await assert.rejects(runTeacherProbe(okPost,okChat,()=>fixed),/expected registered/);
  } finally { Object.assign(config,initial); }
});

test('STUDENT_LIFE_ROUTE binds all generated replies to the same fixed or verified persona model',async()=>{
  const initial={...config};
  try {
    for (const mixed of [false,true]) {
      const registered=mixed ? 'agent-persona-preflight-abcdef123456' : undefined;
      Object.assign(config,{studentLifeRoute:true,studyArm:mixed?'mixed':'control',
        mixedIdentity:mixed ? {p053BSha256:'a'.repeat(64)} : null,
        llmModel:mixed?'base':'qwen32b-night-adapter',llmSideModel:'base'});
      const expected=registered ?? config.llmModel;
      const probe=(bad?:string,wrong?:string)=>runTeacherProbe(async(u,b)=>{
        assert.equal(b.model,config.llmModel);
        return okPost(u,b);
      },async(ms,opts)=>{
        const kind=opts.stream ? 'think' : opts.extra?.response_format ? 'ordinary' : 'year';
        assert.equal(opts.model ?? config.llmModel,expected);
        if (mixed) assert.equal(opts.model,registered);
        const result=await okChat(ms,opts);
        return {...result,servedModel:kind===bad ? wrong : expected};
      },()=>fixed,registered);
      const proof=await probe();
      assert.equal(proof.thinkModel,expected);
      assert.equal(proof.memoryModel,expected);
      assert.equal(proof.calls.length,6);
      assert.ok(proof.calls.every(c=>c.servedModel===expected));
      for (const kind of ['ordinary','think','year']) {
        for (const wrong of ['base',undefined,'agent-other-abcdef012345']) {
          await assert.rejects(probe(kind,wrong),/wrong served|thinking action violated/);
        }
      }
    }
  } finally {Object.assign(config,initial);}
});

test('real student settings on either side of attempt 22 give both probes the same expected routes',async t=>{
  const {nightColony,nightSettings,verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const {sideModel}=await import('../../agents/src/agent/agent.ts');
  const {memoryProbeRoute,traceProbe}=await import('../../agents/src/tools/mode-probe.ts');
  const files=['shared.env','control.env','pilot.env','fly-pilot.env','pilot-repeat.env','teacher-matched.env'].map(file=>path.join(study,file));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'student-probe-'));
  const initial={...config};
  t.after(()=>{Object.assign(config,initial);fs.rmSync(dir,{recursive:true,force:true});});
  for (const attempt of ['21','22']) for (const arm of ['baseline','persona']) {
    const c=nightColony('sentence-student',attempt,arm);
    const persona=arm==='persona', unified=attempt==='22';
    const overlay={...nightSettings(c),...teacherRoute('https://fixture-8000.proxy.runpod.net/v1',persona)};
    verifyStudent({...process.env,...overlay},persona);
    const file=path.join(dir,'overlay.env');
    fs.writeFileSync(file,Object.entries(overlay).map(([k,v])=>k+'='+v).join('\n')+'\n');
    const resolved=effective([...files,file]) as {config:typeof config};
    Object.assign(config,resolved.config);
    assert.equal(config.studentLifeRoute,unified);
    assert.equal(config.studyArm,persona?'mixed':'control');
    const registered=persona?'agent-persona-preflight-abcdef123456':undefined;
    const ordinary=registered ?? config.llmModel;
    const think=persona||unified ? ordinary : 'base';
    const memory=unified ? ordinary : 'base';
    assert.equal(sideModel(config,'think') ?? ordinary,think);
    assert.deepEqual(memoryProbeRoute(config,ordinary),{expected:memory,options:{model:memory}});
    assert.equal(traceProbe(config).system,example(21).messages[0].content);
    const proof=await runTeacherProbe(okPost,async(ms,opts)=>{
      const servedModel=opts.model ?? config.llmModel;
      return {...await okChat(ms,opts),servedModel};
    },()=>fixed,registered);
    assert.deepEqual(proof.calls.map(x=>x.servedModel),[ordinary,ordinary,ordinary,ordinary,think,memory]);
    assert.equal(proof.memoryModel,unified?ordinary:undefined);
  }
});

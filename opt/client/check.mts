// This entrypoint has no real network or native world path.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { hash,settings,verifyConfig,verifyEffective,systemHash,model,founders,seed,pin,validId,nativeHash,stockHash,patches,limit,provider,providerName,providerTag,thinkRoute,label,duration,ui } from './settings.mjs';
import { connection,mock,inventory,install,fixture,role,invalidChoice,counter } from './wire.mjs';

const deny=()=>{throw Error('offline tests only')};
globalThis.fetch=deny;
net.Socket.prototype.connect=net.Server.prototype.listen=net.connect=net.createConnection=deny;
syncBuiltinESMExports();
const [root,build,expected,...rest]=process.argv.slice(2);
assert.equal(rest.length,0);
const dir=fs.mkdtempSync(process.cwd()+'/temp-check-');
try{
  const {env,originalSettings,commit}=await settings(root,build,mock.base_url,12345,'v38-demo-west',dir,expected);
  Object.assign(process.env,env);
  const src=root+'/agents/src/';
  const {config:c}=await import(src+'config.ts');
  verifyConfig(c,env,dir);
  assert(!c.llmApiKey && !c.mixerApiKey && !c.overheadApiKey && !c.controlToken);
  c.llmApiKey=mock.api_key;
  const trace=await import(src+'agent/trace.ts');
  const {sideModel,sideModelOptions,summaryCallOptions,thinkRequestOptions}=await import(src+'agent/agent.ts');
  const {isMatchedStudent,readThinkingResult}=await import(src+'agent/thinkturn.ts');
  const {thinkPromptOptions,thinkSuffix}=await import(src+'agent/prompt.ts');
  const {PERIOD_SYSTEM,periodInput,visibleSideReplyProblem,SUMMARY_TIMEOUT_MS}=await import(src+'agent/memory.ts');
  assert.equal(SUMMARY_TIMEOUT_MS,95000);
  const {Llm,llmLogFields}=await import(src+'agent/llm.ts');
  const {collectEffective,isSecretKey}=await import(src+'runsettings.ts');
  const {GameData}=await import(src+'game/gameData.ts');
  const {RunController}=await import(src+'runs.ts');
  assert(typeof RunController==='function' && typeof GameData==='function');
  assert(!isMatchedStudent(c));
  assert.equal(sideModel(c,'think'),model);
  assert.equal(sideModel(c,'summary'),model);
  assert.equal(c.memorySummaryTurns,25);
  const profileEnv=Object.fromEntries(Object.entries(env).map(([k,v])=>[k,isSecretKey(k)?'unset':v]));
  const rec={env:profileEnv,runId:env.RUN_ID+'-r1-demo',serverPatchesMatch:true,serverBinarySha256:nativeHash,
    serverPatches:{binary:stockHash,digest:patches},commit,pods:[{models:{status:200,body:inventory}}],
    effective:await collectEffective({env,serverSettingsDir:root+'/server/settings',contentDir:root+'/server/content',mapSeed:seed})};
  verifyEffective(rec,env,dir);
  for(const [key,val] of Object.entries({genomeRelay:false,traitSource:'mock',llmModel:'base',llmSideModel:'base',traceNativeToolChoice:'auto',
    singleDaughterAge:25,earlyMaxBabies:1,earlyMaxGenerations:3,resumeWorldTurnNumber:true,noNewEves:false,
    objectTimerMultiplier:1,traceRepeatedWork:false,traceLoopRecovery:false,traceLoopRetirement:false,memoryLifetimeOverview:false,foodBonusS:18,traceCommunity:false,traceSavedNotes:false,checkpointInterval:5,traceThought:'required',llmStream:true,traceHomeBase:false,traceWorkingMemory:false,traceMenuOnLook:true,
    traceRecipeOnly:false,traceCraftingHelp:false,traceDecayInfo:false,traceBookPosition:true,traceBriefMemory:true,traceHideFailedRepeats:false,
    maxWorldTurns:1175,thinkDeadlineMs:120000,traceLoopCompression:true,thinkTokens:800,thinkTurns:2,thinkBackground:false,llmCaptureReasoning:false,
    traceTimedCrafts:true,tracePrepareSupplies:true,studentLifeRoute:true,traceLoopIntervention:'actions',
    llmVisibleSideReplies:true,initialEves:4,agentCount:25,autoForage:true,thinkModel:'base',maxCostUsd:17.5,maxTotalCostUsd:17.5})){
    const changed=structuredClone(rec);
    changed.effective.config[key]=val;
    assert.throws(()=>verifyEffective(changed,env,dir),{code:'ERR_ASSERTION'});
  }
  for(const bad of [
    {base_url:'http://localhost:19000/v1'},{base_url:'http://127.0.0.1:8080/v1?upstream=1'},
    {base_url:'https://example.invalid/v1'},{base_url:'http://127.0.0.1:70000/v1'},{api_key:'bad'},
    {model:'base'},{side:'base'},{recordSamples:true}
  ])assert.throws(()=>connection({...mock,...bad}));
  assert.match(label,/^v38-89-west$/);
  for (const name of ['v38-01-west','v38-02-west','v38-03-west','v38-04-west','v38-05-west','v38-06-west']) assert(!validId(name,false) && !validId(name,true));
  assert(validId(label,false)&&validId(label,true)&&!validId('v38-demo-west',false));
  assert(!validId('qfour01-east',false)&&!validId('v38-01-east',false)&&!validId('qfour01-west',false)&&!validId('qfourmock-east',false));
  const system=trace.traceSystem(c.traceThought,c.tracePrepareSupplies,c.traceHomeBase,c.traceTimedCrafts,c.traceRecipeOnly,c.traceCommunity);
  assert.equal(hash(system),systemHash);
  assert.equal(process.env.OHOL_FOOD_MARKS,'1');
  assert(system.includes('An item labeled (edible) can be eaten as is.'));
  assert(system.includes('People can share these tasks. Consider sharing what you discover with others, including younger generations.') && system.split('Consider sharing what you discover with others, including younger generations.').length===2 && !system.includes('Establishing different roles can get more done.'));
  assert(system.includes('your food and the local weather.'));
  assert.equal((await import(src+'config.ts')).FULL_SPEECH,true);
  assert(system.includes("The page stays in view until you make the item, open another recipe or close the book."));
  const endpoint={model,pod:provider,baseUrl:mock.base_url,kind:'control'};
  const samples:any={};
  const abort=new AbortController();
  const relayLifeId='v38-demo-west-r1-test:1';
  const syntheticHeader=JSON.stringify({life_id:relayLifeId,traits:{O:.5,C:-.5,E:.2,A:-.1,N:.1}});
  function resolveLife(id:string){assert.equal(id,relayLifeId);return syntheticHeader;}
  const calls=install(mock,true,deny,abort.signal,trace,resolveLife,(type,body)=>{assert(!samples[type]);samples[type]=body});
  const llm=new Llm(c);
  const opening='You are a woman, 21.\nClose by: Stone 1 north.\n\nHands: empty. Food: 9 of 20. Weather: comfortable.';
  const observation='You looked around.\nClose by: Stone 1 north.\nHands: empty. Food: 9 of 20. Weather: comfortable.';
  const scene={opening,dropped:0,turns:[{thought:'',name:'look',args:{},world:null,snap:null}]};
  const tools=trace.traceTools({age:21,thinkTurns:c.thinkTurns,thinkBackground:c.thinkBackground,thoughtArg:false});
  assert.equal(c.thinkBackground,true);
  assert.match(tools.find((t:any)=>t.function.name==='think').function.description,/until you finish thinking/);
  const say=tools.find((t:any)=>t.function.name==='say');
  assert.equal(say.function.description,'Say these words aloud. People within 16 tiles hear you. From age 5 you can say up to 200 characters, including numbers and map coordinates.');
  for(const age of [0,4.99,5,59]){
    const tool=trace.traceTools({age,thinkTurns:c.thinkTurns,thinkBackground:c.thinkBackground,thoughtArg:false}).find((t:any)=>t.function.name==='say');
    assert.equal(tool?.function.description,age<5?'Say these words aloud. People within 16 tiles hear you.':say.function.description);
  }
  const wire=trace.traceNativeMessages(system,scene,observation,{cache:c.llmPromptCache,hideFailedRepeats:c.traceHideFailedRepeats});
  const canonical=trace.traceMessages(system,scene,observation,{toolResponse:c.traceToolResponse,hideFailedRepeats:c.traceHideFailedRepeats});
  const r=await llm.chat(canonical,{relayLifeId,route:endpoint,wire,maxTokens:c.llmReplyMaxTokens,json:false,noFallback:true,
    extra:trace.traceNativeRequest(tools,c.traceNativeToolChoice)});
  assert.equal(r.servedModel,model);
  assert.equal(trace.parseTraceReply(r.text,r.toolCalls).call.name,'look');
  const thinking=thinkPromptOptions(c);
  assert.equal(thinkRequestOptions(c).attemptTimeoutMs,300000);
  assert.equal(thinkRequestOptions(c).maxTokens,thinkRoute.localReserve);
  assert.equal(thinkRoute.upstreamMaxTokens,65536);
  const ask='You are thinking. Your body stands still.\n\nYou have saved nothing yet.\n\nYou have no goal yet.\n\n'+observation+'\n\n'+thinkSuffix(thinking);
  const format={opening,dropped:0,turns:[{thought:'',name:'think',args:{},world:null,snap:null}]};
  const thought=await llm.chat(trace.traceMessages(system,format,ask,{toolResponse:c.traceToolResponse,hideFailedRepeats:c.traceHideFailedRepeats}),
    {relayLifeId,...thinkRequestOptions(c),...sideModelOptions(sideModel(c,'think'),endpoint)});
  assert.equal(thought.servedModel,model);
  assert(readThinkingResult(thought,c,model).ok);
  const year=periodInput(20,23,['you: looked around','game: you are 21 now']);
  const annual=await llm.chat([{role:'system',content:PERIOD_SYSTEM},{role:'user',content:year}],
    {relayLifeId,...summaryCallOptions(c,true),...sideModelOptions(sideModel(c,'summary'),endpoint)});
  assert.equal(annual.servedModel,model);
  assert.equal(visibleSideReplyProblem(annual),null);
  assert.deepEqual([calls.decision,calls.think,calls.summary,calls.decisionReplies,calls.noAcceptedTool],[1,1,1,1,0]);
  for(const [kind,body]of Object.entries(samples)){
    assert.equal(body.model,model);
    assert.equal(role(body),kind);
    for(const previous of ['deepseek/deepseek-v4.1-flash','anthropic/claude-sonnet-4.6']){
      assert.throws(()=>role({...body,model:previous}));
    }
  }
  assert.throws(()=>role({...samples.decision,max_tokens:200}));
  assert.throws(()=>role({...samples.summary,max_tokens:400}));

  assert.equal(thought.reasoningText,'fixture-capture-opaque');
  assert.equal(thought.reasoningTokens,4);
  assert.equal(calls.thinkCaptured,1);
  assert.equal(calls.thinkReasoningTokens,4);
  assert(!r.reasoningText && !annual.reasoningText);
  assert.equal(llmLogFields(thought,null).reasoning,'fixture-capture-opaque');
  const dispatch=(kind:string,data:any,priorCost=0)=>{
    let sent:any=null;const stops:string[]=[];
    const ctl=new AbortController();
    globalThis.fetch=async (u,o:any)=>{
      assert.equal(new Headers(o.headers).get('x-ohol-life'),syntheticHeader);
      assert(!new Headers(o.headers).has('x-ohol-life-id'));
      assert(!o.body.includes(relayLifeId) && !o.body.includes('relayLifeId'));
      sent=JSON.parse(o.body);return Response.json(data);
    };
    const counts=install(mock,false,(code:string)=>stops.push(code),ctl.signal,trace,resolveLife,undefined,priorCost);
    const b={...samples[kind],...(kind==='think'?{stream:true,stream_options:{include_usage:true}}:{})};
    const get=()=>globalThis.fetch(mock.base_url+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+mock.api_key,'x-ohol-life-id':relayLifeId},body:JSON.stringify(b)});
    return {sent:()=>sent,counts,stops,get};
  };
  for(const [name,field,n]of [['remember','text',201],['say','text',201],['go','target',61],['give','person',61],['use_on_person','person',61],['recall','topic',61]]as const){
    const f=fixture('decision',1,samples.decision);
    const fn=f.choices[0].message.tool_calls[0].function;
    fn.name=name;fn.arguments=JSON.stringify({[field]:'x'.repeat(n)});
    assert.equal(invalidChoice(f,samples.decision,trace),'fieldLimit');
    const d=dispatch('decision',f);
    const res=await (await d.get()).json();
    assert.deepEqual(res,f);
    assert.equal(d.counts.lengthNotices,1);
    assert.equal(d.counts.noAcceptedTool,0);
  }
  {
    const f=fixture('decision',1,samples.decision);
    f.choices[0].message.tool_calls[0].function={name:'use',arguments:'{}'};
    const d=dispatch('decision',f);const res=await (await d.get()).json();
    assert(!res.choices[0].message.tool_calls);
    assert.equal(d.counts.noAcceptedTool,1);
  }
  // West 89 received one billed reasoning token with no separate reasoning
  // text. A valid conclusion still sets the goal. Invalid conclusions are local.
  for(const [tokens,text,ok] of [[1,undefined,true],[0,undefined,true],[1,'',false],[4,'{',false]] as const){
    const f=fixture('think',1,samples.think);
    delete f.choices[0].message.reasoning;
    f.usage.completion_tokens_details.reasoning_tokens=tokens;
    if(text!==undefined)f.choices[0].message.content=text;
    const d=dispatch('think',f);
    const wireText=await (await d.get()).text();
    const chunk=JSON.parse(wireText.split('\n',1)[0].slice(6));
    assert.deepEqual(chunk.choices[0].delta,f.choices[0].message);
    assert.deepEqual(chunk.usage,f.usage);
    assert.equal(d.counts.thinkCaptured,0);
    assert.equal(d.counts.thinkReasoningTokens,tokens);
    assert.deepEqual(d.stops,[]);
    assert.deepEqual(d.sent(),samples.think);
    const parsed=readThinkingResult({...thought,text:chunk.choices[0].delta.content,
      reasoningTokens:tokens,reasoningText:null},c,model);
    assert.equal(parsed.ok,ok);
    if(parsed.ok)assert.equal(parsed.goal,'Look around.');
    else assert(!parsed.contractViolation);
  }
  {
    const f=fixture('think',1,samples.think);
    f.usage.completion_tokens_details.reasoning_tokens=-1;
    const d=dispatch('think',f);
    await assert.rejects(d.get);
    assert.deepEqual(d.stops,['invalid-think-envelope']);
  }
  {
    const f=fixture('decision',1,samples.decision);
    f.usage.cost=0.04;
    const d=dispatch('decision',f,limit-.03);
    await d.get();
    assert.deepEqual(d.stops,['budget-stop']);
  }
  {
    // Simulate a completed think call with more reasoning tokens than the
    // client's context reserve. All payloads are synthetic.
    const f=fixture('think',1,samples.think);
    f.usage.completion_tokens=4123;
    f.usage.completion_tokens_details.reasoning_tokens=4072;
    const d=dispatch('think',f);
    const response=await d.get();
    assert.equal(d.counts.thinkReasoningTokens,4072);
    assert.equal(d.stops.length,0);
    assert.match(await response.text(),/4072/);
  }
  for(const [change,reason] of [
    [{provider:'wrong'},'route-mismatch'],[{provider:undefined},'route-mismatch'],[{model:'wrong'},'route-mismatch'],
    [{usage:{}},'missing-cost'],[{usage:{cost:-1}},'missing-cost'],
    [{usage:{cost:0,completion_tokens_details:{reasoning_tokens:4}}},'unexpected-reasoning']
  ] as const){
    const d=dispatch('decision',{...fixture('decision',1,samples.decision),...change});
    await assert.rejects(d.get);
    assert.deepEqual(d.stops,[reason]);
  }
  for(const [series,n]of [[['bad',null,'bad'],0],[['bad','bad','bad'],1],
     [[...Array(4).fill(['bad',null]).flat(),'bad'],1],[['bad',...Array(100).fill(null),...Array(4).fill(['bad',null]).flat()],0]]as const){
    let stops=0;const note=counter({...calls,reasons:{},consecutive:0},()=>stops++);
    for(const x of series)note(x);
    assert.equal(stops,n);
  }
  for(const bad of [{stream:true},{model:'base'},{tool_choice:'auto'},{provider:{order:['other'],allow_fallbacks:false}}]){
    assert.throws(()=>role({...samples.decision,...bad}));
  }
  assert.equal(seed,'4166624042 2565079105');
  assert.deepEqual(founders,['-513,257','-508,257','-509,253']);
  assert.match(originalSettings,/^[a-f0-9]{64}$/);
  for(const [key,val]of Object.entries({mtsObjectTimerMultiplier:'1',mtsLoopRetirement:'0',mtsFullSpeech:'0',newPlayerFoodDecrementSecondsBonus:'24',minFoodDecrementSeconds:'4',maxFoodDecrementSeconds:'20',indoorFoodDecrementSecondsBonus:'20',mtsNewPlayerFoodBonus:'0',mtsEarlyMaxBabies:'1',mtsEarlyMaxGenerations:'3',mtsSingleDaughterAge:'25',
      forceEveLocationX:'340',forceEveLocationY:'-220',mtsFounderOffsets:'0,0'})){
    const q=structuredClone(rec);q.effective.server[key]=val;
    assert.throws(()=>verifyEffective(q,env,dir));
  }
  const bad=structuredClone(rec);bad.serverBinarySha256='0'.repeat(64);
  assert.throws(()=>verifyEffective(bad,env,dir));
  for(const k of Object.keys(ui)){
    const r=structuredClone(rec);delete r.env[k];
    assert.throws(()=>verifyEffective(r,env,dir));
  }
  assert.equal(c.maxWorldTurns,0);assert.equal(duration,43200);
  assert(system.includes('Recipe book') && system.includes('clear recipe'));
  globalThis.fetch=deny;
  pin(root,commit);
  const report={foodBonusS:c.foodBonusS,fullSpeech:true,fullSpeechAge:5,spokenCoordinates:true,turnsPerYear:60/c.turnGameS,checkpointInterval:c.checkpointInterval,mode:'offline-fixtures',commit,model,provider,providerName,providerTag,thinkRoute,label,duration,limit,
    originalSettings,settingsSha256:env.STUDY_SETTINGS_SHA256,seed,founders,systemHash,systemBytes:Buffer.byteLength(system),
    nativeHash,stockHash,ui,roles:Object.keys(samples),maxWorldTurns:c.maxWorldTurns,
    lengths:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,Buffer.byteLength(JSON.stringify(v))]))};
  const demo=JSON.stringify(samples,null,2)+'\n';
  assert(!demo.includes(mock.api_key)&&!demo.includes(mock.base_url)&&!demo.includes('/Users/'));
  console.error('HARVEST_CHECK '+JSON.stringify(report));
  process.stdout.write(demo);
}finally{
  fs.rmSync(dir,{recursive:true,force:true});
}

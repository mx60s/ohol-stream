/** Fresh and continuing client using the owner's capped, provider-pinned loopback proxy. */
import { privatePhenotypes,treatment } from './phenotype.mjs';
import { inspect } from './restore.mjs';
import { epoch,readPlan,rescheduleAdmissions } from './succession.mjs';
import { recorder } from './tile-record.mjs';
import { resumeRoles } from './resume-roles.mjs';
import { prompts } from './roles.mjs';
import {prepareFoodOverlay,assertFoodGameData} from './food.mjs';
import { isDeepStrictEqual } from 'node:util';
import { seed,settingsSha256 } from './settings.mjs';
import assert from 'node:assert/strict';
import { spawn,execFileSync } from 'node:child_process';
import { createServer, createConnection } from 'node:net';
import { once } from 'node:events';
import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync,readFileSync,writeFileSync,existsSync,renameSync,openSync,closeSync,realpathSync,statfsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { buildPath,provider,providerName,providerTag,thinkRoute,label,duration,limit,nativeHash,stockHash,dataHash,interfaceHash,validId,settings,verifyConfig,verifyEffective,model,hash,site,mapPair,pin,systemHash } from './settings.mjs';


const [root,build,expected,branch,runId,secondsRaw,mode,...rest]=process.argv.slice(2);
const seconds=Number(secondsRaw), mockExtinction=mode==='--mock-starve', isMock=mode==='--mock'||mockExtinction;
assert(runId===label && validId(runId,isMock) && Number.isInteger(seconds) && (isMock ? seconds===600 : seconds>0&&seconds<=43200) &&
  !rest.length && (mode===undefined||isMock),'run.sh RUN_ID SECONDS [--mock|--mock-starve]');
const { connection,install,mock }=isMock ? await import('./wire-mock.mjs') : await import('./wire.mjs');
const retireRehearsal=mockExtinction?(await import('./wire-mock.mjs')).retireRehearsal:null;
const side=model, privateBuild=buildPath;
const sha=(file:string)=>hash(readFileSync(file));
assert.equal(realpathSync(privateBuild),realpathSync(build));
assert.equal(sha(privateBuild+'/OneLife/server/OneLifeServer'),nativeHash);
assert.equal(sha(build+'/OneLife/server/OneLifeServer'),stockHash);
assert.equal(sha(root+'/data/game-data.json.gz'),dataHash);
assert.equal(process.umask(),0o077);
const send=globalThis.fetch;
globalThis.fetch=async()=>{throw new Error('No requests before verification');};
pin(root,expected);
assert.equal(realpathSync(branch),branch);
assert(runId==='v38-89-west' && !existsSync(branch+'/checkpoints'));
assert.equal(branch,'/output/'+label);
const base=branch+'/runs';

const dir=base+'/'+runId;
const plan=readPlan(branch+'/succession.json',seconds,isMock);
const fresh=plan.sourceTurn===0, admittingFounders=fresh||plan.extinct;
assert(!admittingFounders && plan.sourceTurn>=23541 && plan.cohorts.length===1);
const {cohorts}=plan,founders=cohorts.at(-1).tiles;
if(fresh){
  // Neither an existing world nor a symlink can be used as the fresh target.
  mkdirSync(base,{mode:0o700});
  mkdirSync(dir,{mode:0o700});
  renameSync(branch+'/tiles-initial.jsonl',dir+'/tiles-base.jsonl');
}
assert.equal(realpathSync(base),base);
const restore=fresh ? {
  seam:{turn:0,gameTime:epoch,source:null},native:new Map(),lives:new Map(),slots:new Map(),
  priorCost:0,starts:[2],since:epoch,nextId:2,surnames:[],born:[],dead:[],roles:[],players:[],
  identity:{roleHashes:{},rolesSha:sha('roles.mjs')},runId:null,
} : inspect(dir,{label,model,plan,systemHash,seed,commit:expected,stockHash,settingsSha256,thinkRoute,providerTag},isMock);
const {seam,native,lives,slots,priorCost,starts,since}=restore;
const cohortInfo={cohort:cohorts.length,cohortFirstPlayerId:starts.at(-1),cohortStartGame:since};
const founderBirths:any[]=[];
// Keep the native per-session ceiling. The relay also counts all reservations
// across sessions against the shared West 89 campaign allowance.
assert(duration===43200 && limit===120 && priorCost>=0);
// Bound every segment separately. The relay checks prepaid credit before calls.
const aggregateLimitUsd=null;
const {roleHashes,rolesSha}=restore.identity;
let roles:any;
assert(Number.isFinite(priorCost));
const {turn:savedTurn,gameTime:savedTime}=seam;
const linked=new Set<number>(),restored=new Set<number>(),seeded=new Set<number>();
const foodChanges:any[]=[];
let admitted=false,cleanTurn:number|null=null;
if(!fresh)restore.stage();
const world=dir+'/world';
const launched=Date.now();
let deadline=launched+90000; // Separate bounded setup. No paid request before gameplay.
let playClock=0;
let stopReason='',failed=false,server:any,run:any,startedAt:number|null=null;
let calls:any=null,phase='initializing';
const born=new Set<number>(restore.born),dead=new Set<number>(restore.dead),tiles=new Set<string>(admittingFounders?[]:founders);

const abort=new AbortController();
const out=(file:string,data:unknown)=>{
  const path=dir+'/'+file;
  writeFileSync(path+'.tmp',JSON.stringify(data)+'\n',{mode:0o600});
  renameSync(path+'.tmp',path);
};
const lifeHeaders=privatePhenotypes(()=>run,(players:any[])=>out('phenotypes.json',{treatment,players}),cohorts,starts);
function finish(reason:string,error=false){
  if(!stopReason){stopReason=reason;failed=error;abort.abort();}
}
function failure(e:any){
  if(!stopReason){
    const site=String(e?.stack??'').split('\n').find(x=>x.includes('pilot.mts:'));
    process.stderr.write('Check failed '+(site?.match(/pilot.mts:\d+(:\d+)?/)?.[0]??'internal')+'\n');
    logPhase('Validation failure');
    finish('failure-'+phase,true);
  }
}
function kill(signal:NodeJS.Signals) {
  if(server?.pid && server.exitCode===null && server.signalCode===null)
    try {process.kill(-server.pid,signal);}catch{}
}
for(const s of ['SIGTERM','SIGINT','SIGHUP'])process.once(s,()=>finish('signal'));
process.on('exit',()=>kill('SIGKILL'));
// Keep process output separate from private game logs. Print only fixed labels
// and our own aggregate status, never library error bodies, model output, or headers.
const logPhase=(message:string)=>process.stderr.write(message+' during '+phase+'\n');
const printable=console.log.bind(console);
console.log=console.warn=console.info=console.debug=()=>{};
console.error=(...args:any[])=>{
  if(typeof args[0]==='string' && /(?:listener|log|save|journal|snapshot|write).*(?:failed|unreadable|failure)/i.test(args[0])){
    finish('recording-error',true);failed=true;
    logPhase('Recording failure');
  }
};
process.on('uncaughtException',failure);
process.on('unhandledRejection',failure);
function status(){
  const turns=run?.pop?.turns;
  return {id:runId,runId:run?.runId??null,mock:isMock,mockExtinction,...cohortInfo,
    checkpoint:fresh?undefined:{...seam,restored:[...restored],admitted},priorCostUsd:priorCost,aggregateLimitUsd,cleanTurn,pid:process.pid,serverPid:server?.pid??null,now:Date.now(),
    launched,startedAt,deadline,durationSeconds:seconds,effectiveDurationSeconds:seconds,extendedAt:null,phase,stopReason,failed,eventsDir:run?.log?.dir??null,turn:turns?.n??0,
    gameTime:turns?.gameTimeNow()??null,roles:roles?.report()??restore.roles,calls,founders:founders.filter((s:string)=>tiles.has(s)),births:born.size,deaths:dead.size,
    alive:[...born].filter(pid=>!dead.has(pid)).length,model,side};
}
let lastUpdate=0;
function guard(){
  if(stopReason)return;
  const now=Date.now();
  if(existsSync(dir+'/STOP') || existsSync(branch+'/STOP'))finish('stop-request');
  if(calls&&calls.reportedCostUsd>=limit)finish('budget-stop');
  if(now>=deadline||(startedAt&&performance.now()-playClock>=seconds*1000))finish(startedAt?'deadline':'setup-timeout',!startedAt);
  if(startedAt && !admitted && now-startedAt>30000)finish('incomplete-reconnect',true);
  if(startedAt && !admitted && run.pop.turns?.gameTimeNow()>savedTime+.001)finish('unattended-time',true);
  if(startedAt && run.pop.turns?.saveFailures())finish('native-save-failure',true);
  if(startedAt && run.pop.halted)finish('population-halted',true);
  if(startedAt && run.pop.outage)finish('service-outage',true);
  if(now>=lastUpdate+1000){
    if(admitted&&lifeHeaders.size())lifeHeaders.flush();
    lastUpdate=now;
    const fs=statfsSync(dir);
    if(fs.bavail*fs.bsize<768*1024*1024)finish('disk-reserve',true);
    out('status.json',status());
  }
}
async function until(check:()=>any,ms:number){
  const end=Date.now()+ms;
  while(!stopReason && !(await check())){
    assert(Date.now()<end,'timed out during '+phase);
    await sleep(100);
  }
  if(stopReason)throw new Error('stopped');
}
async function execute(){
  if(stopReason)return;
  // Keep the native game outside the Linux ephemeral range. The relay may be
  // handling other calls in the interval before native boot.
  let port=0;
  for(let attempt=0;attempt<8;attempt++){
    const listener=createServer(s=>s.destroy());
    listener.listen(randomInt(24000,32000),'127.0.0.1');
    try{await once(listener,'listening');}
    catch(e){if((e as any).code==='EADDRINUSE')continue;throw e;}
    port=(listener.address() as any).port;
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
    break;
  }
  assert(port>=24000 && port<32000);
  phase='connection';
  let route=mock;
  if(!isMock){
    const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
    let line:string|undefined;
    rl.once('line',x=>{line=x;rl.close();});
    try{await until(()=>line!==undefined,10000);route=connection(JSON.parse(line!));}finally{rl.close();}
  }
  phase='native-checks';
  const {env,originalSettings,commit,patches}=await settings(root,build,route.base_url,port,runId,dir,expected,founders);
  if(!fresh)Object.assign(env,{RESUME_WORLD_TURN_NUMBER:'1',NEW_RUN:'0',RESUME_ACROSS_SERVER_RESTART:'1'});
  Object.assign(process.env,env);
  const foodOverlay=prepareFoodOverlay({root,build:privateBuild});
  const src=root+'/agents/src/';
  const {config}=await import(src+'config.ts');
  rescheduleAdmissions(config,since);
  const {GameData}=await import(src+'game/gameData.ts');
  const {RunController}=await import(src+'runs.ts');
  const {isMatchedStudent}=await import(src+'agent/thinkturn.ts');
  const trace=await import(src+'agent/trace.ts');
  const view=await import(src+'agent/traceview.ts');
  const {Agent}=await import(src+'agent/agent.ts');
  assert(!isMatchedStudent(config));
  if(!fresh)assert(config.continuous&&!config.newRun&&config.resumeWorldTurnNumber&&config.resumeAcrossServerRestart);
  verifyConfig(config,env,dir);
  assert.equal(config.checkpointDir,branch+'/checkpoints');
  assert.equal((await import(src+'config.ts')).FULL_SPEECH,true);
  assert.equal(env.OHOL_ROLLBACK,'1');
  assert.equal(hash(trace.traceSystem(config.traceThought,config.tracePrepareSupplies,config.traceHomeBase,config.traceTimedCrafts,config.traceRecipeOnly,config.traceCommunity)),systemHash);
  assert(!config.llmApiKey && !config.overheadApiKey && !config.controlToken && !config.mixerApiKey);
  const basePrompt=trace.traceSystem(config.traceThought,config.tracePrepareSupplies,config.traceHomeBase,config.traceTimedCrafts,config.traceRecipeOnly,config.traceCommunity);
  assert.equal(sha('roles.mjs'),rolesSha);
  if(fresh)for(const [job,note] of Object.entries(prompts))roleHashes[job]=hash(basePrompt+note);
  roles=resumeRoles(cohorts.flatMap((c:any)=>c.tiles),lives,restore.roles,basePrompt,roleHashes,()=>run?.pop?.turns?.n??savedTurn);
  Object.assign(config,{rolePrompt:roles.prompt});
  config.llmApiKey=route.api_key;
  if(!isMock)globalThis.fetch=send;
  assert.equal(config.memoryPeriodModel,model);
  calls=install(route,isMock,(message:string)=>finish(message,message!=='budget-stop'),abort.signal,trace,lifeHeaders.resolve);
  const transport=globalThis.fetch;
  globalThis.fetch=async (url:any,opts:any={})=>{
    if(opts.method==='POST'){
      if(!admitted)await until(()=>admitted,29000);
      assert(admitted);
      guard();
      if(stopReason || phase!=='playing' || !startedAt){
        if(!stopReason)finish('premature-request',true);
        throw new Error('Completion unavailable');
      }
    }
    return transport(url,opts);
  };
  // Preserve parent recognition of already-born children at first world update.
  // New births continue through the game's own checkWorld path.
  // The server may report new alerts (e.g. a nearby animal) before the saved
  // life is attached. Observe that queue before restoreState merges it with the
  // saved events. Do not alter either the incoming events or the saved life.
  const pendingLimit=12; // pinned agent.ts PENDING_MAX
  const loginPending=new Map<number,any[]>(), pendingChanges:any[]=[];
  const restoreState=Agent.prototype.restoreState;
  Agent.prototype.restoreState=function(w:any,pid:number){
    if(!admitted && native.has(pid)){
      assert(slots.get(this.id)?.playerId===pid&&!loginPending.has(pid));
      assert(Array.isArray(this.pending)&&this.pending.length<=pendingLimit);
      loginPending.set(pid,structuredClone(this.pending));
    }
    return restoreState.call(this,w,pid);
  };
  const checkWorld=Agent.prototype.checkWorld;
  Agent.prototype.checkWorld=function(w:any){
    const pid=w.self?.id;
    if(!admitted && native.has(pid) && !seeded.has(pid)){
      assert.equal(slots.get(this.id)?.playerId,pid);
      for(const l of lives.values())if(l.motherPlayerId===pid)this.knownKids.add(l.playerId);
      seeded.add(pid);
    }
    return checkWorld.call(this,w);
  };
  const gd=new GameData();
  assertFoodGameData(gd);
  for(const [id,s] of [[75,32],[78,5],[80,20],[82,120],[85,240],[1280,240],[1281,20]])assert.equal(gd.transition(-1,id).autoDecaySeconds,s);
  out('identity.json',{id:runId,...(fresh?{}:{checkpoint:seam,logicalRunId:restore.runId}),mock:isMock,mockExtinction,cohorts,...cohortInfo,commit,patches,originalSettings,model,side,durationSeconds:seconds,
    provider,providerName,providerTag,thinkRoute,treatment,traitSource:config.traitSource,trialGain:0,personalitySteering:false,study66:JSON.parse(readFileSync('release.json','utf8')).study66,limitUsd:limit,aggregateLimitUsd,listener:'127.0.0.1',port,
    serverBinarySha256:nativeHash,stockServerBinarySha256:stockHash,gameDataSha256:dataHash,foodOverlay:foodOverlay.identity,
    interfaceSha256:interfaceHash,clientSha256:sha('client.sha256'),frozenSha256:sha('frozen.sha256'),buildSha256:sha(build+'/OneLife/server/mtsPatches.txt'),
    site,mapPair,founders,systemHash,roleHashes,rolesSha,memoryWriter:model,memoryPeriodRounds:125,memoryEvidence:'selected original events, 1560 characters',wire:'native',toolChoice:'required',mapSeed:env.MAP_SEED,settingsSha256:env.STUDY_SETTINGS_SHA256,
    scriptHashes:Object.fromEntries(['pilot.mts','food.mjs','restore.mjs','succession.mjs','tile-record.mjs','wire.mjs','phenotype.mjs','settings.mjs','run.sh','route.mjs','roles.mjs','resume-roles.mjs','check.mts','commit.txt','interface.env'].map(name=>[name,hash(readFileSync(name))]))});
  if(stopReason)return;
  pin(root,commit);
  phase='native-boot';

  const nativeEnv=Object.fromEntries(Object.entries(env).filter(([k])=>k.startsWith('OHOL_SETTING_')||
    ['TIME_SCALE','TURN_CLOCK','STUDY_GAME_START_S','MAP_SEED','PORT_OVERRIDE','OHOL_ROLLBACK'].includes(k)));
  if(!fresh){
    nativeEnv.OHOL_SETTING_arcStartTime=restore.settings.effective.server.arcStartTime;
    assert.match(nativeEnv.OHOL_SETTING_arcStartTime,/^\d+\.\d+$/);
  }
  assert.equal(nativeEnv.OHOL_ROLLBACK,'1');
  assert(!/["\\\r\n]/.test(dir));
  for(let boot=1; ;boot++){
    assert(!run&&!startedAt);
    if(fresh)assert(!existsSync(world)&&!existsSync(dir+'/logs'));
    else assert(existsSync(world+'/playerSaves.txt')&&existsSync(world+'/map.db'));
    assert(!existsSync(world+'/mtsClockNow.txt')&&!existsSync(world+'/mtsClockTarget.txt'));
    assert(calls.decision===0&&calls.summary===0&&calls.think===0);
    guard();if(stopReason)return;
    foodOverlay.install(world);
    const fd=openSync(dir+'/server.log','wx');
    try{
      server=spawn('/bin/bash',[root+'/server/run.sh',privateBuild,world],{
        env:{PATH:process.env.PATH,HOME:dir,...nativeEnv},stdio:['pipe',fd,fd],detached:true,
      });
    }finally{closeSync(fd);}
    server.once('error',failure);
    let listening=false;
    await until(async ()=>{
      if(server.exitCode!==null || server.signalCode!==null)return true;
      if(!existsSync(world+'/mtsClockNow.txt'))return false;
      return new Promise<boolean>(resolve=>{
        const sock=createConnection({host:'127.0.0.1',port});
        sock.once('connect',()=>{sock.destroy();listening=true;resolve(true);});
        sock.once('error',()=>resolve(false));
      });
    },60000);
    if(listening){
      assert(server.exitCode===null&&server.signalCode===null);
      server.once('exit',()=>finish('native-exited',true));
      break;
    }
    // Only the native socket constructor's exact pre-listen failure is retryable.
    assert(server.exitCode===1&&server.signalCode===null&&boot<5);
    assert.equal(readFileSync(dir+'/server.log','utf8').trimEnd().split('\n').at(-1),'Bad socket bind, port '+port);
    assert(!run&&!startedAt&&!stopReason&&!admitted);
    const failedDir=branch+'/native-bind-'+boot;
    mkdirSync(failedDir,{mode:0o700});
    renameSync(world,failedDir+'/world');
    renameSync(dir+'/server.log',failedDir+'/server.log');
    if(!fresh)restore.copy();
    await sleep(150);
    process.stderr.write('Verified isolated pre-launch native bind retry '+boot+'\n');
  }
  const [clock,paused]=readFileSync(world+'/mtsClockNow.txt','utf8').trim().split(/\s+/).map(Number);
  assert(Math.abs(clock-savedTime)<.001); assert.equal(paused,1);
  execFileSync('python3',['-BI','verify-listener.py',String(server.pid),String(port)],{
    timeout:7500,env:{PATH:process.env.PATH,HOME:dir},stdio:'pipe'
  });
  assert.equal(sha(world+'/OneLifeServer'),nativeHash);
  assert(!existsSync(world+'/testMap.txt'));
  assert.equal(readFileSync(world+'/biomeRandSeed.txt','utf8').trim(),env.MAP_SEED);
  for(const [k,v] of Object.entries({mtsObjectTimerMultiplier:'2',mtsLoopRetirement:'1',mtsFullSpeech:'1',mtsNewPlayerFoodBonus:'1',newPlayerFoodDecrementSecondsBonus:'120',minFoodDecrementSeconds:'20',maxFoodDecrementSeconds:'100',indoorFoodDecrementSecondsBonus:'100',mtsEarlyMaxBabies:'2',mtsEarlyMaxGenerations:'5',mtsSingleDaughterAge:'0'})){
    assert.equal(readFileSync(world+'/settings/'+k+'.ini','utf8').trim(),v,k);
  }
  phase='settings';
  run=new RunController(config,gd);
  run.lives.book.succession={cohorts,starts};
  run.pop.succession={firstId:cohortInfo.cohortFirstPlayerId,newCohort:plan.extinct};
  const path=run.log.dir+'/settings.json';
  assert(run.log.dir.startsWith(dir+'/logs/'));
  await until(()=>existsSync(path),30000);
  const raw=readFileSync(path,'utf8');
  assert(!raw.includes(route.api_key));
  const effective=JSON.parse(raw);
  verifyEffective(effective,env,dir);
  assert.equal(run.runId,effective.runId);
  let fields:string[]=[],serverFields:string[]=[];
  if(fresh){
    assert.equal(run.pop.turns?.n??0,0);
    assert.equal(calls.decision+calls.think+calls.summary,0);
    assert(run.runId.startsWith(runId+'-r1-'));
    restore.runId=run.runId;
  }else{
    assert.equal(run.runId,restore.runId);
    // Replay every birth seed against the actual restored records, including
    // deceased parents. No calls are counted or dispatched during verification.
    for(const l of lives.values()){
      const restoredLife=run.lives.get(l.lifeId);
      assert(isDeepStrictEqual(restoredLife?.genome,l.genome));
      assert(isDeepStrictEqual(restoredLife?.traits,l.traits));
    }
    lifeHeaders.restore(restore.players);
    lifeHeaders.flush();
    assert.notEqual(run.log.dir,dir+'/logs/'+seam.source);
    assert.equal(calls.decision+calls.think+calls.summary,0);
    // The new process can use its own isolated listener and relay. No game rule,
    // prompt, model, state clock, or scheduled admission may silently change.
    const changed=(a:any,b:any)=>[...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>!isDeepStrictEqual(a[k],b[k]));
    const before=restore.settings.effective;
    fields=changed(before.config,effective.effective.config);
    const allowed=['llmBaseUrl','pods','resumeWorldTurnNumber','port','gamePort','oholPort','newRun','resumeAcrossServerRestart','llmCallDeadlineMs','llmAttemptTimeoutMs','turnDecideTimeoutMs'];
    if(restore.identity.model!==model){
      // inspect() pinned the legacy input. The disabled overhead features also
      // inherit llmModel. Only permit their exact old -> new label changes.
      const old=restore.identity.model;
      const transitions:Record<string,[string,string]>={
        llmModel:[old,model],llmModelName:[old,model],llmSideModel:[old,model],
        memoryPeriodModel:[restore.identity.memoryWriter,model],
        runLabel:[old+' native tools pilot',model+' native tools pilot'],
        narratorModel:[old,model],storyModel:[old,model],fieldNotesModel:[old,model],directorModel:[old,model],
      };
      for(const [key,[from,to]] of Object.entries(transitions)){
        if(!fields.includes(key))continue;
        assert.equal(before.config[key],from,key);
        assert.equal(effective.effective.config[key],to,key);
        allowed.push(key);
      }
    }
    if(plan.extinct) {
      // Move only the two population cap dates relative to the cohort's start.
      const priorAdmissions=before.config.gameAdmissions;
      const current=effective.effective.config.gameAdmissions;
      assert.deepEqual(current,config.gameAdmissions);
      assert.deepEqual({...priorAdmissions,populationCaps:current.populationCaps},current);
      allowed.push('gameAdmissions');
    }
    if(fields.includes('logMaxTotalMb')){
      assert.equal(before.config.logMaxTotalMb,28000);
      assert.equal(effective.effective.config.logMaxTotalMb,393216);
      allowed.push('logMaxTotalMb');
    }
    const other=fields.filter(k=>!allowed.includes(k));
    if(other.length)process.stderr.write('Unexpected config keys: '+other.join(',')+'\n');
    assert.equal(other.length,0);
    serverFields=changed(before.server,effective.effective.server);
    const serverOther=serverFields.filter(k=>k!=='port'&&before.server[k]!=='<masked>'&&
      !(plan.extinct&&['forceEveLocationX','forceEveLocationY'].includes(k))&&
      !(k==='nextPlayerID'&&effective.effective.server[k]===String(restore.nextId+slots.size)));
    if(serverOther.length)process.stderr.write('Unexpected server keys: '+serverOther.join(',')+'\n');
    assert.equal(serverOther.length,0);
    assert.deepEqual(run.pop.extras.resume.slots.toSorted(),[...slots.keys()].sort());
    const note=run.pop.noteResumed.bind(run.pop);
    run.pop.noteResumed=(a:any,info:any)=>{
      if(admitted)return note(a,info);
      try{
        const pid=info.playerId,st=slots.get(a.id),p=native.get(pid);
        assert(p&&st?.playerId===pid&&linked.has(pid)&&seeded.has(pid)&&!restored.has(pid));
        const cap=a.world?.foodCapacity;
        assert(Number.isInteger(cap)&&cap>0);
        // server.cpp foodUpdate first clamps to the current capacity (age is
        // rounded to the nearest year), then moves existing yum into free pips.
        // A pre-birthday stomach value can therefore exceed the cap on reconnect.
        const clamped=Math.min(cap,p.food);
        const transfer=Math.min(p.bonus,cap-clamped);
        const expectedFood=clamped+transfer;
        assert(a.world.food===expectedFood&&a.world.yumBonus===p.bonus-transfer);
        const changes=[];
        if(p.verifyCarry){
          assert.equal(a.world.carrierOf(a.world.self)?.id,p.carrier);
          assert.deepEqual(a.world.posOf(a.world.self),[p.x,p.y]);
          changes.push('position');
        }
        if(expectedFood!==p.food)changes.push('food');
        assert.deepEqual(info.changed,changes);
        if(clamped!==p.food||transfer)foodChanges.push({playerId:pid,stored:p.food,storedBonus:p.bonus,
          capacity:cap,clipped:p.food-clamped,transfer,food:expectedFood,bonus:p.bonus-transfer});
        assert(!info.sameProcess&&info.clean&&info.memory==='restored'&&info.stepsCut===st.stepsLeft.length);
        assert(a.world.self.id===pid&&(a.world.self.held?.id??0)===st.body.held);
        assert.equal(a.goal,st.goal);
        assert.equal(a.stageAge,st.stageAge??null);
        const savedTrace=trace.readTrace(st.trace);
        assert(savedTrace&&!config.actionList);
        // The only allowed change in a saved conversation is the verified automatic preamble.
        if(savedTrace.opening&&config.memoryPeriodModel){
          const periodFile=dir+'/logs/research/year-lines/'+restore.runId+'/'+a.id+'.json';
          const periods=JSON.parse(readFileSync(periodFile,'utf8'));
          assert.equal(periods.playerId,pid);
          const context=savedTrace.opening.replace(/^Your earlier years:\n(?:- Ages? [^\n]+\n)+\n/,'');
          assert(!context.startsWith('Your earlier years:'));
          const header=trace.yearsText(periods.blocks.filter((x:any)=>x.to>3));
          savedTrace.opening=header?header+'\n\n'+context:context;
        }
        if(st.stepsLeft.length)savedTrace.results.push(view.resultText('(not done: '+st.stepsLeft.join(', ')+')',
          'skipped: your play was interrupted before this action ran; nothing in the world moved meanwhile'));
        assert(isDeepStrictEqual(a.trace,savedTrace));
        const incoming=loginPending.get(pid);
        assert(incoming&&st.pending.length<=pendingLimit);
        const expectedPending=[...st.pending,...incoming].slice(-pendingLimit);
        assert(isDeepStrictEqual(a.pending,expectedPending));
        if(incoming.length)pendingChanges.push({playerId:pid,saved:st.pending.length,received:incoming.length,
          urgent:incoming.filter(e=>e.urgent).length,evicted:st.pending.length+incoming.length-expectedPending.length,
          kinds:incoming.map(e=> /^(danger|cry|posse):/.test(e.key??'')?e.key.split(':')[0]:'other')});
        loginPending.delete(pid);
        assert.equal(run.pop.lifeIdOf(a.id,pid),restore.runId+':'+pid);
        assert(Math.abs(run.pop.turns.gameTimeNow()-savedTime)<.001 && run.pop.turns.n===savedTurn);
        note(a,info);
        restored.add(pid);
        if(restored.size===slots.size){
          assert.equal(calls.decision+calls.think+calls.summary,0);
          assert.deepEqual([...restored].sort(),[...native.keys()].sort());
          out('reconnected.json',{...seam,runId:restore.runId,branch:runId,sourceEventFolder:seam.source,
            eventsDir:run.log.dir,restored:[...restored],fields,serverFields,foodChanges,pendingChanges,verified:true});
          Agent.prototype.restoreState=restoreState;
          Agent.prototype.checkWorld=checkWorld;
          admitted=true;
        }
      }catch(e){failure(e);throw e;}
    };
  }
  function admitTrio(){
    assert(admittingFounders && !admitted && slots.size===0 && native.size===0);
    assert.equal(founderBirths.length,3);
    assert.deepEqual([...tiles],founders);
    assert.equal(calls.decision+calls.think+calls.summary,0);
    assert(Math.abs(run.pop.turns.gameTimeNow()-savedTime)<.001 && run.pop.turns.n===savedTurn);
    const all=readFileSync(world+'/mtsFamilyNames.txt','utf8').trim().split(/\s+/);
    const newNames=all.slice(restore.surnames.length);
    assert.deepEqual(all.slice(0,restore.surnames.length),restore.surnames);
    assert(newNames.length===3 && new Set(all).size===all.length && newNames.every(n=>/^[A-Z]{1,16}$/.test(n)));
    const lineageRows=readFileSync(world+'/mtsLineageFamilies.txt','utf8').trim().split('\n');
    const names=new Map(lineageRows.map(s=>s.trim().split(/\s+/) as [string,string]));
    for(const [i,entry] of founderBirths.entries()){
      const l=run.lives.get(restore.runId+':'+entry.playerId);
      assert(l && l.generation===1 && l.genome?.kind==='founder' && !l.inherited);
      assert.equal(l.genome.founderIndex,cohorts.at(-1).profiles[i]);
      assert.equal(l.agentId,entry.agentId);
      assert.equal(names.get(String(entry.playerId)),newNames[i]);
      entry.surname=newNames[i];
    }
    out('reconnected.json',{fresh,...seam,runId:restore.runId,branch:runId,sourceEventFolder:seam.source,
      eventsDir:run.log.dir,restored:[],...cohortInfo,founderBirths,fields,serverFields,foodChanges,pendingChanges,verified:true});
    Agent.prototype.restoreState=restoreState;
    Agent.prototype.checkWorld=checkWorld;
    admitted=true;
  }
  run.on('event',(e:any)=>{
    if(e.data?.emptyWorld==='dead-end'&&admitted){
      if(born.size===dead.size)finish('extinction');
      else finish('empty-world-mismatch',true);
    }
    if(e.data?.genomeWithoutMother)finish('missing-maternal-genome',true);
    if(e.data?.traceValidationError||e.data?.contractViolation)finish('trace-contract',true);
    if(fresh&&e.data?.reconnect===true)return finish('unexpected-resume',true);
    if(e.data?.reconnect===true&&!admitted){
      const {playerId:pid,generation,motherId,lifeIndex,displayId,x,y,age}=e.data;
      const p=native.get(pid),l=lives.get(pid);
      if(!p||!l||linked.has(pid)||l.generation!==generation||l.motherPlayerId!==motherId||
         l.agentId!==e.agentId||lifeIndex!==l.lifeIndex||p.displayId!==displayId||
         p.x!==x||p.y!==y||!Number.isFinite(age)||Math.abs(age-(savedTime-p.born)/60)>.05){
        finish('reconnect-mismatch',true);return;
      }
      linked.add(pid);
    }
    if(e.kind==='birth'){
      const {playerId,x,y,eve,generation,motherId}=e.data;
      if(born.has(playerId)||!Number.isSafeInteger(playerId)||playerId<restore.nextId||
        (!admitted&&!(admittingFounders&&eve)))return finish('unexpected-birth',true);
      if(eve){
        const tile=x+','+y;
        const i=founderBirths.length;
        if(admitted||generation!==1||motherId!==null||i>=3||founders[i]!==tile||tiles.has(tile)||
          playerId!==restore.nextId+i||e.agentId!=='a0'+(i+1))return finish('unexpected-founder',true);
        tiles.add(tile);
        founderBirths.push({playerId,agentId:e.agentId,tile});
        // The event is propagated synchronously to the lifetime store.
        if(tiles.size===3)queueMicrotask(()=>{try{admitTrio();}catch(e){failure(e);}});
      }else if(!born.has(motherId)||motherId<cohortInfo.cohortFirstPlayerId||generation<=1)return finish('unexpected-child',true);
      roles.birth(e.data);
      born.add(playerId);
    }
    if(e.kind==='death'&&Number.isInteger(e.playerId??e.data?.playerId)){
      roles.death(e.playerId??e.data.playerId);
      dead.add(e.playerId??e.data.playerId);
      if(admitted && tiles.size===3 && [...born].every(id=>dead.has(id))) finish('extinction');
    }
  });
  if(stopReason)return;
  pin(root,commit);
  guard();
  if(stopReason)return;
  phase='playing';startedAt=Date.now();playClock=performance.now();
  deadline=startedAt+seconds*1000;

  // RLOGIN runs independently. Keep the coordinator idle until every
  // saved life has passed all original checks, even on a slow reconnect.
  const options=run.pop.extras.turnOptions??{};
  const priorPause=options.paused;
  run.pop.extras.turnOptions={...options,paused:()=>!admitted || !!stopReason || (priorPause ? priorPause() : !run.pop.playing)};
  if(isMock && !mockExtinction && slots.size>1){
    // In the credential-free rehearsal, hold one login across multiple
    // coordinator polls. The normal first-round checks still apply.
    const last=[...slots.keys()].sort().at(-1);
    const launch=Agent.prototype.run;
    Agent.prototype.run=async function(...args:any[]){
      if(this.id===last){
        Agent.prototype.run=launch;
        await until(()=>restored.size>0,10000);
        await sleep(850);
        assert(!admitted && restored.size>0 && run.pop.turns.n===savedTurn);
        assert(Math.abs(run.pop.turns.gameTimeNow()-savedTime)<.001);
        assert.equal(calls.decision+calls.think+calls.summary,0);
        out('mock-delay.json',{turn:savedTurn,restored:restored.size,total:slots.size,delay:850});
      }
      return launch.apply(this,args);
    };
  }
  const begin=run.pop.start.bind(run.pop);
  run.pop.start=async(...args:any[])=>{
    const task=begin(...args);
    const turns=run.pop.turns;
    assert(turns&&turns.n===savedTurn);
    const onPhase=turns.o.onPhase, record=recorder(run.log);
    turns.o.onPhase=(p:string)=>{
      onPhase(p);
      if(p==='act' && retireRehearsal && admitted && !stopReason && turns.n>=savedTurn+20){
        // Act-window only. Finishing requires actual native death events.
        queueMicrotask(()=>{try{retireRehearsal(route,run.pop.agents);}catch(e){failure(e);}});
      }
      if(p==='decide')try{
        record(run.pop.agents,turns.n,turns.gameTimeNow());
      }catch(e){failure(e);}
    };
    const onEnd=turns.o.onActEnd;
    turns.o.onActEnd=(n:number,t:number)=>{
      onEnd(n,t);
      if(stopReason)return;
      if(!isMock){

        if(existsSync(branch+'/NEXT')){
          void turns.stop();
          finish('budget-stop');
        }
      }
      if(isMock && !mockExtinction && admitted && !stopReason && n%10===0 && n>=savedTurn+12 && calls.decisionReplies>=9){
        const archive=config.checkpointDir+'/'+restore.runId+'/round-'+String(n).padStart(8,'0');
        if(existsSync(archive+'/manifest.sha256')){
          cleanTurn=n;
          void turns.stop();
          finish('mock-complete');
        }
      }
    };
    return task;
  };
  assert.equal(run.start(),'started');
  out('status.json',status());
  while(!stopReason)await sleep(100);
}
const timer=setInterval(guard,250);
guard();
try{await execute();}catch(e){failure(e);}
clearInterval(timer);
if(!stopReason)finish('unexpected-stop',true);
phase='stopping';
out('status.json',status());
try{
  if(run){
    // Allow a native action in flight to finish before the world and client save.
    // The ordinary continuous shutdown saves the matching minds and bodies.
    if(startedAt && !failed){
      const cutoff=Date.now()+1350;
      while(Date.now()<cutoff){
        const [t,paused]=readFileSync(world+'/mtsClockNow.txt','utf8').trim().split(/\s+/).map(Number);
        if(paused===1 && Math.abs(t-run.pop.turns.gameTimeNow())<0.001)break;
        await sleep(20);
      }
    }
    await Promise.race([run.shutdown(),sleep(7000).then(()=>{throw Error('shutdown timeout');})]);
  }
} catch { failed=true; }
kill('SIGTERM');
if(server && server.exitCode===null && server.signalCode===null)
  await Promise.race([once(server,'exit'),sleep(2200)]);
kill('SIGKILL');
// The last death can arrive while draining an in-flight native action at
// the deadline. Allow a cleanly verified terminal state even when a normal
// replay lasts fewer rounds than required for its first rolling checkpoint.
if(admitted && !failed && born.size>0 && born.size===dead.size &&
   ['deadline','stop-request','budget-stop','mock-complete'].includes(stopReason))stopReason='extinction';
if(!admitted || (isMock && stopReason!=='extinction' && (mockExtinction || stopReason!=='mock-complete')))failed=true;
if(stopReason==='extinction' && !failed){
  try{
    assert.equal(dead.size,born.size);
    assert(run.pop.turns.n>savedTurn && Number.isFinite(calls.reportedCostUsd) && calls.reportedCostUsd>=0);
    if(isMock)assert.equal(calls.reportedCostUsd,0);
    for(const id of born){
      const l=run.lives.get(restore.runId+':'+id);
      assert(l && l.diedAt!=null && l.lostAt===null);
    }
    const lines=readFileSync(world+'/playerSaves.txt','latin1').trim().split('\n');
    const header=lines[0].split(/\s+/);
    assert(lines.length===2 && lines[1]==='END' && header[0]==='MTSPLAYERSAVE' && header[5]==='0');
    assert(Math.abs(Number(header[3])-run.pop.turns.gameTimeNow())<.001);
  }catch(e){process.stderr.write('Empty-world save validation failed\n');failed=true;}
}
phase='stopped';
if(admitted)lifeHeaders.flush();
out('status.json',status());
out('final.json',status());
if(isMock && stopReason==='extinction' && !failed){
  out('rehearsal.json',{selected:{n:run.pop.turns.n,bodies:0,terminal:true},checkpoint:status().checkpoint});
}else if(isMock && !mockExtinction && !failed) {
  try{
    const round=branch+'/checkpoints/'+restore.runId+'/round-'+String(cleanTurn).padStart(8,'0');
    const {loadRound}=await import(root+'/agents/src/rewind/archive.ts');
    const loaded=loadRound(round);
    assert.equal(loaded.round,cleanTurn);
    assert.equal(loaded.runId,restore.runId);
    assert.equal(run.pop.turns.n,cleanTurn);
    assert.equal(calls.reportedCostUsd,0);
    assert(lifeHeaders.size()>=restore.players.length);
    out('rehearsal.json',{selected:{n:cleanTurn,bodies:Number(loaded.files.get('checkpoint/receipt.txt').toString().trim().split(/\s+/)[4])},
      checkpoint:status().checkpoint});
  }catch(e){process.stderr.write('Mock archive validation failed\n');failed=true;out('final.json',status());}
}
printable(JSON.stringify(status()));
process.exit(failed?1:0);

// Fresh Linux West 89 client with reviewed direct care and native birth policy.
// Standalone native-tools experiment, isolated from the RL trainer and its selection ledger.
import assert from 'node:assert/strict';
import { verifyGenetics } from './phenotype.mjs';
import { readFileSync,realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

import { model, provider, providerName, providerTag, limit, duration, label, thinkRoute } from './route.mjs';
export { model, provider, providerName, providerTag, limit, duration, label, thinkRoute };
export const hash=s=>createHash('sha256').update(s).digest('hex');
export const reviewed=readFileSync(new URL('./commit.txt',import.meta.url),'utf8').trim();
const release=JSON.parse(readFileSync(new URL('./release.json',import.meta.url),'utf8'));
assert.equal(reviewed,release.commit);
export const buildPath='/opt/ohol';
const buildStamp=readFileSync(buildPath+'/OneLife/server/mtsPatches.txt','utf8');
assert.equal(/^digest ([a-f0-9]{64})$/m.exec(buildStamp)?.[1],release.patches);
export const nativeHash=/^binary ([a-f0-9]{64})$/m.exec(buildStamp)?.[1];
assert.match(nativeHash,/^[a-f0-9]{64}$/);
export const stockHash=nativeHash;
export const dataHash='b6240587abf5873f90f4da618d14dac29400b2c459ffa18268e04cadb8342960';
export const interfaceHash=release.interfaceHash;
export const systemHash=release.systemHash;
assert.equal(duration,43200);
assert.equal(limit,120);
assert.match(label,/^v38-89-west$/);
assert.equal(model,'deepseek/deepseek-v4.1-flash-1214');
assert.equal(release.model,model);
assert.equal(release.memoryWriter,model);
assert.match(provider,/^[a-z][a-z0-9-]+$/);
assert.equal(providerTag.split('/')[0],provider);
export const patches=release.patches;
const baseline='dad6814ec84b977b54deb50dbf16985434e6a7e153f52d2d5518d4fde4dc57ca';
export const site='west',mapPair=13;
export const founders=['-513,257','-508,257','-509,253'];
const h=createHash('sha256').update('rl21-map-v1/'+mapPair+'/'+site).digest();
export const seed=h.readUInt32BE(0)+' '+h.readUInt32BE(4);
assert.equal(seed,'4166624042 2565079105');
const file=readFileSync(new URL('./interface.env',import.meta.url),'utf8');
assert.equal(hash(file),interfaceHash);
export const ui=Object.freeze({...parse(file),TRACE_HIDE_FAILED_REPEATS:'1'});
const native={
  LLM_PROVIDER_ORDER:provider,LLM_PROVIDER_ALLOW_FALLBACKS:'0',LLM_REASONING_STYLE:'openrouter',
  LLM_REASONING_EFFORT:'off',LLM_ORDINARY_THINKING:'on',LLM_THINK_CUT:'hard',LLM_PROMPT_CACHE:'1',
  LLM_STREAM:'0',LLM_MAX_MODEL_LEN:'16384',TRACE_WIRE:'native',TRACE_THOUGHT:'text',TRACE_REPEAT_GUARD:'1',
};
export const overlay=Object.freeze({
  ...{"TRAIT_ADULT_AGE":"14","TRAIT_CLIP":"1","TRAIT_CLIP_GENOTYPE":"0","TRAIT_DIMS":"O,C,E,A,N","TRAIT_FOUNDERS":"simplex","TRAIT_FOUNDER_SD":"0.21","TRAIT_MODEL":"study","TRAIT_MUTATION_SD":"0.06","TRAIT_NOISE_SD":"0.02","TRAIT_SEED":"20271438","TRAIT_W_CIV":"0.01","TRAIT_W_MOTHER":"0.97"},
  LLM_CALL_DEADLINE_S:'95',LLM_ATTEMPT_TIMEOUT_S:'95',TURN_DECIDE_TIMEOUT_S:'95',
  OHOL_GENOME_RELAY:'1',TRACE_REPEATED_WORK:'1',TRACE_LOOP_RECOVERY:'1',OHOL_SETTING_mtsLoopRetirement:'1',OHOL_SETTING_mtsObjectTimerMultiplier:'2',
  ...{"MTS_SINGLE_DAUGHTER_AGE": "0", "EARLY_MAX_BABIES": "2", "EARLY_MAX_GENERATIONS": "5", "OHOL_SETTING_mtsSingleDaughterAge": "0", "OHOL_SETTING_mtsEarlyMaxBabies": "2", "OHOL_SETTING_mtsEarlyMaxGenerations": "5"},
  // Scale all four food interval settings by 2 compared with West 85.
  OHOL_SETTING_minFoodDecrementSeconds:'20',OHOL_SETTING_maxFoodDecrementSeconds:'100',
  OHOL_SETTING_indoorFoodDecrementSecondsBonus:'100',
  FOOD_BONUS_S:'120',OHOL_SETTING_newPlayerFoodDecrementSecondsBonus:'120',
  OHOL_SETTING_mtsNewPlayerFoodBonus:'1',OHOL_SETTING_mtsFullSpeech:'1',
  OHOL_ROLLBACK:'1',OHOL_CHECKPOINT_INTERVAL:'10',
  ...ui,...native,LLM_MODEL:model,LLM_SIDE_MODEL:model,THINK_MODEL:'route',TRACE_NATIVE_TOOL_CHOICE:'required',
  LLM_VISIBLE_SIDE_REPLIES:'0',LLM_VISIBLE_MEMORY_REPLIES:'1',LLM_CAPTURE_REASONING:'1',
  THINK_BACKGROUND:'1',THINK_TURNS:'1',THINK_DEADLINE_S:String(thinkRoute.clientDeadlineS),THINK_TOKENS:'1400',THINK_ANSWER_TOKENS:'500',
  TRACE_STRICT_REPLY:'0',TRACE_SINGLE_SENTENCE:'0',TRACE_LOOP_INTERVENTION:'off',
  MAX_COST_USD:String(limit),MAX_TOTAL_COST_USD:String(limit),DAILY_COST_USD:'0',
  ...{"OHOL_SETTING_eatBonus": "2", "OHOL_SETTING_eatBonusFloor": "2", "OHOL_SETTING_eatCostMax": "0", "OHOL_SETTING_foodScaleFactor": "1", "OHOL_SETTING_foodScaleFactorFloor": "1", "OHOL_SETTING_foodScaleFactorGamma": "1", "OHOL_SETTING_newPlayerFoodEatingBonus": "0"},
});
export const originalSettings=hash(JSON.stringify([baseline,overlay]));
export const settingsSha256=hash(JSON.stringify([originalSettings,model,'native-book-v38-v1',providerName,providerTag,site,seed,founders,duration,systemHash,nativeHash,thinkRoute,reviewed,"saved-notes-and-round-archive-v2",10]));
export const demoId=id=>id==='v38-demo-west';
export const mockId=id=>id===label;
export function validId(id,isMock) {
  return typeof id==='string' && id.length<=63 && (isMock?mockId(id)||demoId(id):id===label);
}
export function validateBase(base) {
  const m=typeof base==='string' && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/v1$/.exec(base);
  assert(m && Number(m[1])>=1024 && Number(m[1])<=65535,'local proxy must use a high loopback port');
}
export function pin(root,expected) {
  assert.match(expected,/^[a-f0-9]{40}$/);
  assert.equal(expected,reviewed);
  assert.equal(realpathSync(root),root);
  assert.equal(root,process.cwd()+'/frozen');
  assert.equal(readFileSync(root+'/STUDY_COMMIT','utf8').trim(),expected);
  assert.equal(hash(readFileSync('frozen.sha256')),release.frozen);
  assert.equal(realpathSync(buildPath),buildPath);
  execFileSync('/usr/bin/sha256sum',['--check','--status','../frozen.sha256'],{cwd:root,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:10000});
  assert.equal(hash(readFileSync(root+'/data/game-data.json.gz')),dataHash);
  assert.equal(hash(readFileSync(buildPath+'/OneLife/server/OneLifeServer')),nativeHash);
  return expected;
}
function parse(text) {
  const env={};
  for(const line of text.split('\n')){
    const m=/^\s*([A-Z][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if(m)env[m[1]]=m[2].replace(/^(['"])(.*)\1$/,'$2');
  }
  return env;
}
export async function settings(root,build,base,port,runId,dir,expected,tiles=founders) {
  validateBase(base);
  assert(validId(runId,true)||validId(runId,false));
  const commit=pin(root,expected);
  assert.equal(hash(readFileSync(build+'/OneLife/server/OneLifeServer')),stockHash);
  const d=root+'/deploy/study';
  const {nightColony,nightSettings,verifyStudent}=await import(d+'/teacher-night-colony.mjs');
  const pilot=nightColony('sentence-student','21','baseline');
  const digest=createHash('sha256'),env={};
  for(const name of ['shared','control','pilot','fly-pilot','pilot-repeat','teacher-matched']){
    const raw=readFileSync(d+'/'+name+'.env','utf8');
    digest.update(raw);
    Object.assign(env,parse(raw));
  }
  const original=nightSettings(pilot);
  Object.assign(env,original);
  verifyStudent(env,false);
  digest.update(JSON.stringify([pilot.playMinutes,original]));
  assert.equal(digest.digest('hex'),baseline);
  const teacher=readFileSync(d+'/teacher-pilot.env','utf8');
  assert.equal(hash(teacher),'a0de9e5eb7c82f1a2059b02acc2c2006992904ff2ebc5e19964e7bfebf7264a8');
  const wire=parse(teacher);
  for(const [key,val] of Object.entries(native))assert.equal(wire[key],key==='LLM_PROVIDER_ORDER'?'deepinfra':val);
  assert.equal(wire.TRACE_NATIVE_TOOL_CHOICE,'auto');
  for(const key of ['STUDENT_LIFE_ROUTE',...Object.keys(ui).filter(k=>!['TRACE_CRAFTING_HELP','TRACE_FORMAT'].includes(k))]){
    assert.equal(env[key],undefined);
  }
  assert.equal(env.TRACE_CRAFTING_HELP,'1');
  assert.equal(env.TRACE_FORMAT,'1');
  assert.equal(env.AUTO_FORAGE,'0');
  assert.equal(env.STUDY_GAME_START_S,'1796688000');
  assert.equal(env.OHOL_SETTING_mtsFounderOffsets,'0,0;5,0;4,-4');
  assert.equal(env.CONTROL_ADAPTER,'');
  assert.equal(env.BACKUP,'off');
  assert.equal(env.STUDY_MONITOR,'0');
  assert.equal(env.DIRECTOR_ENGINE,'heuristic');
  // The client only receives the ephemeral local token over stdin. Disable all credential file references.
  for (const key of Object.keys(env)) {
    if (/(?:_API_KEY|_TOKEN|_SECRET|PASSWORD|_PASS|SMTP_USER|ALERT_EMAIL_TO|ALERT_EMAIL_FROM)(?:_FILE)?$/.test(key))env[key]='';
  }
  const [fx,fy]=tiles[0].split(",");
  Object.assign(env,overlay,{
    // Retain the full restored history. Storage is monitored before reaching this limit.
    LOG_MAX_TOTAL_MB:'393216',
    OHOL_CHECKPOINT_DIR:process.env.OHOL_CHECKPOINT_DIR,
    MAP_SEED:seed,OHOL_SETTING_forceEveLocationX:fx,OHOL_SETTING_forceEveLocationY:fy,
    STUDY_FOUNDER_TILES:tiles.join(';'),RUN_ID:runId,RUN_LABEL:model+' native tools pilot',
    DATA_DIR:dir,LOG_DIR:dir+'/logs',WORLD_DIR:dir+'/world',
    MONITOR_LOG_LINK:dir+'/logs/{logPath}',MONITOR_PAUSE_COMMAND:'',MONITOR_RESUME_COMMAND:'',
    LLM_MODEL_NAME:model,LLM_BASE_URL:base,LLM_PODS:JSON.stringify([{name:provider,llm:base}]),
    OHOL_HOST:'127.0.0.1',OHOL_PORT:String(port),GAME_PORT:String(port),PORT_OVERRIDE:String(port),
    IMAGE_APP_DIR:root,SERVER_DIR:root+'/server',AGENTS_DIR:root+'/agents',OHOL_BUILD:buildPath,
    STUDY_OHOL_BUILD:buildPath,OHOL_NO_DOTENV:'1',STUDY_COMMIT:commit,STUDY_PATCHES_SHA256:patches,
    STUDY_SETTINGS_SHA256:settingsSha256,
  });
  // With this allowlisted environment the official checks only verify static code, server build and unused paths.
  const out=execFileSync('/bin/bash',[d+'/launch-checks.sh',root,build,dir+'/app'],{
    encoding:'utf8',timeout:35000,env:{
      PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C',GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'none',GIT_NO_REPLACE_OBJECTS:'1',
      WORLD_CHECK_DIR:dir+'/world',WORLD_MAP_SEED:seed,WORLD_RUN_ID:runId,ADAPTER_LOG_DIR:dir+'/logs',
    }});
  assert.equal(/^patches ([0-9a-f]{64})$/m.exec(out)?.[1],patches);
  assert.equal(/^commit ([0-9a-f]{40})$/m.exec(out)?.[1],commit);
  return {env,originalSettings,commit,patches};
}

export function verifyConfig(c,env,dir) {
  const expected={
    logMaxTotalMb:393216,logDir:dir+'/logs',clockDir:dir+'/world',studyArm:'control',controlAdapter:null,mixedIdentity:null,
    llmModel:model,llmSideModel:model,memoryPeriodModel:model,thinkModel:'route',llmBaseUrl:env.LLM_BASE_URL,studentLifeRoute:false,
    llmReasoningStyle:'openrouter',llmReasoningEffort:'off',llmProviderAllowFallbacks:false,llmPromptCache:true,
    llmOrdinaryThinking:'on',llmThinkCut:'hard',llmStream:false,llmReplyMaxTokens:400,llmCaptureReasoning:true,
    llmCallDeadlineMs:95000,llmAttemptTimeoutMs:95000,turnDecideTimeoutMs:95000,llmTimeoutRetries:0,thinkDeadlineMs:300000,
    turnClock:true,turnGameS:2.4,timeScale:0.33,initialEves:3,agentCount:24,noNewEves:true,autoForage:false,
    singleDaughterAge:0,earlyMaxBabies:2,earlyMaxGenerations:5,emberShaftSeconds:16,objectTimerMultiplier:2,traceRepeatedWork:true,traceLoopRecovery:true,traceLoopRetirement:true,
    traceFormat:true,traceStrictReply:false,traceSingleSentence:false,traceLoopIntervention:'off',
    traceThought:'text',traceNativeToolChoice:'required',traceWire:'native',traceRepeatGuard:true,
    traceCommunity:true,foodBonusS:120,traceSavedNotes:true,checkpointDir:process.env.OHOL_CHECKPOINT_DIR,checkpointInterval:10,
    traceWorkingMemory:true,traceHomeBase:true,traceMenuOnLook:false,traceBookPosition:false,tracePrepareSupplies:false,
    traceLoopCompression:false,traceRecipeOnly:true,traceDecayInfo:true,traceTimedCrafts:false,traceBriefMemory:false,traceHideFailedRepeats:true,
    traceCraftingHelp:true,traceHungerAssist:true,thinkTurn:true,thinkTurns:1,thinkBackground:true,thinkAnswerTokens:500,thinkTokens:1400,thinkRememberMax:0,
    llmVisibleSideReplies:false,llmVisibleMemoryReplies:true,memoryYears:true,memorySummary:false,memoryYearThinking:false,memoryLifetimeOverview:true,
    traceTurnsMax:75,traceTurnsKeep:50,llmMaxModelLen:16384,thinkMaxModelLen:24576,maxCostUsd:limit,maxTotalCostUsd:limit,dailyCostUsd:0,
    maxWorldTurns:0,resumeWorldTurnNumber:env.RESUME_WORLD_TURN_NUMBER==='1',continuous:true,storyIntervalMs:0,fieldNotesIntervalMs:0,narratorIntervalMs:0,
  };
  for(const [k,v]of Object.entries(expected))assert.equal(c[k],v,'effective '+k);
  verifyGenetics(c);
  assert.deepEqual(c.llmProviderOrder,[provider]);
  assert.deepEqual(c.pods.pods,[{name:provider,llm:env.LLM_BASE_URL,mixer:null}]);
  assert.equal(c.runId,env.RUN_ID);
  assert.equal(60/c.turnGameS,25);
  assert.equal(c.lifeStages,true);
  assert.equal(c.assignedFounderSurnames,true);
  assert.equal(c.memoryMode,'per-life');
  assert.equal(c.lifeStagesClearNotes,true);
  assert(typeof c.checkpointDir==='string' && c.checkpointDir==='/output/'+label+'/checkpoints');
  assert.equal(c.checkpointDir,env.OHOL_CHECKPOINT_DIR);
  assert.equal(String(c.foodBonusS),env.OHOL_SETTING_newPlayerFoodDecrementSecondsBonus);
}
export function verifyEffective(rec,env,dir) {
  const {config:c,server:g,mapSeed,founderTiles,regen}=rec.effective;
  verifyConfig(c,env,dir);
  assert.equal(c.llmApiKey,'<set>');
  assert.equal(c.overheadApiKey,'<unset>');
  assert.equal(rec.serverPatchesMatch,true);
  assert.equal(rec.serverBinarySha256,nativeHash);
  assert.equal(rec.serverPatches.binary,stockHash);
  assert.equal(rec.serverPatches.digest,patches);
  assert.equal(rec.env.OHOL_BUILD,buildPath);
  assert.equal(rec.env.STUDY_OHOL_BUILD,buildPath);
  assert.equal(rec.effective.studyMonitor,'0');
  assert.equal(rec.effective.noDotenv,'1');
  assert.equal(rec.commit,env.STUDY_COMMIT);
  assert.equal(env.STUDY_SETTINGS_SHA256,settingsSha256);
  for(const k of [...Object.keys(overlay),'STUDY_SETTINGS_SHA256','STUDY_COMMIT','STUDY_PATCHES_SHA256',
      'RUN_ID','LLM_BASE_URL','LLM_PODS','MAP_SEED','STUDY_FOUNDER_TILES'])assert.equal(rec.env[k],env[k],k);
  for(const k of ['STUDENT_LIFE_ROUTE']){
    assert.equal(rec.env[k],undefined);
  }
  assert.equal(mapSeed,seed);
  assert.equal(env.MAX_WORLD_TURNS,'0');
  assert(rec.runId.startsWith(env.RUN_ID+'-r1-'));
  assert.equal(founderTiles,env.STUDY_FOUNDER_TILES);
  assert.equal(regen.enabled,false);
  for(const [k,v]of Object.entries(env))if(k.startsWith('OHOL_SETTING_'))assert.equal(g[k.slice(13)],v,k);
  assert.notEqual(g.useTestMap,'1');
  assert.equal(g.port,env.GAME_PORT);
  assert.equal(g.mtsTurnClock,'1');
  assert.equal(g.mtsFullSpeech,'1');
  assert.equal(g.mtsNewPlayerFoodBonus,'1');
  assert.equal(g.newPlayerFoodDecrementSecondsBonus,'120');
  assert.equal(g.minFoodDecrementSeconds,'20');
  assert.equal(g.maxFoodDecrementSeconds,'100');
  assert.equal(g.indoorFoodDecrementSecondsBonus,'100');
  assert.equal(rec.env.OHOL_CHECKPOINT_DIR,env.OHOL_CHECKPOINT_DIR);
  assert.equal(Number(g.timeScale),0.33);
  assert.equal(rec.pods.length,1);
  const {status,body}=rec.pods[0].models;
  assert.equal(status,200);
  assert.equal(body.data.length,1);
  assert.equal(body.data[0].id,model);
  assert.equal(body.data[0].max_model_len,24576);
}

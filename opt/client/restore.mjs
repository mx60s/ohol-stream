// Validate an isolated clone before the server can open it. The input archive is never mounted here.
import assert from 'node:assert/strict';
import {verifyCohorts} from './succession.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, realpathSync, mkdirSync, renameSync, copyFileSync, lstatSync } from 'node:fs';
import { basename, dirname } from 'node:path';

const file=p=>{
  assert.equal(realpathSync(p),p);
  const s=lstatSync(p);
  assert(s.isFile() && s.nlink===1);
  return readFileSync(p);
};
const json=p=>JSON.parse(file(p));
const hash=b=>createHash('sha256').update(b).digest('hex');
const near=(x,y)=>Math.abs(x-y)<.001;
const words=p=>file(p).toString().trim().split(/\s+/);

// Native v1 layout in mtsPlayerSaves.h. Food and its stored bonus are separate.
function player(line){
  const q=line.split(/\s+/);
  assert.equal(q[0],'P');
  let i=12;
  const skip=k=>{const count=+q[i];assert(Number.isSafeInteger(count)&&count>=0&&count<q.length);i+=1+count*k;};
  skip(1);skip(4);i+=2;skip(1);skip(2);
  assert(Number.isSafeInteger(+q[i+15])&&+q[i+15]>=0);
  return {id:+q[2],email:decodeURIComponent(q[1]),displayId:+q[3],motherId:+q[9],generation:+q[10],
    born:+q[i],x:+q[i+2],y:+q[i+3],carried:+q[i+9],carrier:+q[i+10],
    holding:+q[i+31+Number(q[i+15])],food:+q[i+12],bonus:+q[i+16+Number(q[i+15])]};
}

export function inspect(dir,policy,isMock){
  const {label,model,plan,systemHash,seed,commit,stockHash,settingsSha256}=policy;
  const world=dir+'/world',logs=dir+'/logs',research=logs+'/research';
  for(const p of [dir,world,logs,research])assert.equal(realpathSync(p),p);
  assert(!existsSync(research+'/new-run.flag')&&!existsSync(dir+'/STOP'));
  const cur=json(research+'/current-run.json'),runId=cur.runId;
  assert(label==='v38-89-west' && /^v38-89-west-r1-[0-9a-z]+$/.test(runId));
  assert.equal(cur.runCount,1);
  assert(Number.isSafeInteger(cur.startedAt)&&cur.startedAt>0 && !cur.halted);
  // The offline verifier uses a scratch root. Only the original remote paths are valid.
  assert.equal(dirname(cur.eventsDir),'/output/'+label+'/runs/'+label+'/logs');
  assert(isMock||dirname(cur.eventsDir)===logs);
  const source=basename(cur.eventsDir);
  assert(source.startsWith(runId+'-'));
  const settings=json(logs+'/'+source+'/settings.json');
  assert.equal(settings.runId,runId);
  assert.equal(settings.commit,commit);
  assert.equal(settings.serverBinarySha256,stockHash);
  assert.equal(settings.effective.mapSeed,seed);
  const state=json(research+'/turn-state.json'),turn=state.n;
  // Only the sealed s003 budget-stop can transition to the new release.
  // All subsequent restarts must already be on the single-model route.
  const switching=turn===11027 && runId==='v38-89-west-r1-my6j8hi7';
  const savedModel=switching?'deepseek/deepseek-v4.1-flash':model;
  const savedWriter=switching?'anthropic/claude-sonnet-4.6':model;
  const savedSettings=switching?'69f545f31412b81c2ee0e5b7986404efb81c894de1ed92d5147115fc7cae088f':settingsSha256;
  assert.equal(settings.env.STUDY_SETTINGS_SHA256,savedSettings);
  assert.equal(settings.effective.config.llmModel,savedModel);
  assert.equal(settings.effective.config.llmSideModel,savedModel);
  assert.equal(settings.effective.config.memoryPeriodModel,savedWriter);
  assert(Number.isSafeInteger(turn)&&turn>0&&['idle','stopped'].includes(state.phase));
  assert.equal(state.admissions.runId,runId);
  assert(state.counters.totalActs>0&&state.counters.totalActs<=turn);
  const clock=words(world+'/mtsClockNow.txt'),gameTime=+clock[0];
  assert(clock[1]==='1' && +(clock[2]??0)===0 && gameTime>1796688000);
  assert(near(+words(world+'/mtsClockGame.txt')[0],gameTime));
  assert.equal(words(world+'/biomeRandSeed.txt').join(' '),seed);
  const saves=file(world+'/playerSaves.txt').toString('latin1').trimEnd().split('\n');
  const header=saves.shift().split(/\s+/),nextId=+header[4];
  assert(header.length===6&&header[0]==='MTSPLAYERSAVE'&&header[1]==='1'&&near(+header[3],gameTime));
  assert.equal(saves.pop(),'END');
  assert(saves.length<=24 && saves.length===+header[5]);
  assert.equal(saves.length===0,plan.extinct);
  const birth=words(world+'/mtsBirthReady.txt');
  assert(near(+birth[2],gameTime) && +birth[3]+1===nextId);
  const lives=new Map(),native=new Map(),slots=new Map();
  const rows=json(research+'/lives.snapshot.json');
  for(const line of file(research+'/lives.journal.jsonl').toString().split('\n'))if(line)rows.push(JSON.parse(line));
  for(const l of rows){
    assert(l.runId===runId&&l.lifeId===runId+':'+l.playerId);
    lives.set(l.playerId,l);
  }
  const born=[],dead=[];
  for(const [pid,l] of lives){
    assert(Number.isSafeInteger(pid)&&pid>0&&pid<nextId&&l.lostAt===null);
    assert(/^a\d{2}$/.test(l.agentId));
    born.push(pid);
    if(l.diedAt!==null)dead.push(pid);
  }
  assert.equal(lives.size-dead.length,saves.length);
  for(const line of saves){
    const p=player(line),l=lives.get(p.id);
    assert(l&&l.diedAt===null&&!native.has(p.id)&&!slots.has(l.agentId));
    assert.equal(p.email,runId+'-'+l.agentId+'@mts.local');
    assert.equal(p.displayId,l.displayId);
    assert.equal(p.generation,l.generation);
    assert.equal(p.motherId,l.motherPlayerId??-1);
    assert(Math.abs(p.born-l.bornGame)<.01);
    const st=json(research+'/agent-state/'+runId+'-'+l.agentId+'.json');
    assert(st.clean&&st.bodyExact&&st.body&&st.playerId===p.id&&near(st.gameTime,gameTime));
    if(st.body.walk){
      const walk=st.body.walk;
      assert([walk.from,...(walk.path??[]),walk.to].some(([x,y])=>x===p.x&&y===p.y));
    }else if(st.body.x!==p.x||st.body.y!==p.y){
      // A carried player observes the carrier interpolated along their walk.
      // Validate both ends after the entire roster is loaded. Never move either.
      assert(p.carried===1 && p.carrier>0 && p.carrier!==p.id);
      p.verifyCarry=true;
    }
    assert(st.body.food===p.food&&Number.isInteger(p.bonus)&&p.bonus>=0);
    assert(Array.isArray(st.stepsLeft)&&Array.isArray(st.trace.turns)&&Array.isArray(st.pending));
    slots.set(l.agentId,st);
    native.set(p.id,p);
  }
  for (const p of native.values()) if (p.verifyCarry){
    const holder=native.get(p.carrier);
    assert(holder && holder.carried===0 && holder.holding===-p.id);
    assert(holder.x===p.x && holder.y===p.y);
    const body=slots.get(lives.get(p.id).agentId).body;
    const carriedBy=slots.get(lives.get(holder.id).agentId).body;
    const w=carriedBy.walk;
    assert(carriedBy.held===-p.id && body.held===p.holding);
    // server.cpp sends the exact pair (1977,1977) for a masked location.
    // Never use that as a destination. Both native records must already
    // agree, including reciprocal carry, and pilot.mts rechecks the live pair.
    const masked=body.x===1977 && body.y===1977;
    if(w){
      const path=[w.from,...(w.path??[])];
      assert(path.some(([x,y])=>x===p.x&&y===p.y));
      assert(masked || path.some(([x,y])=>x===body.x&&y===body.y));
    }else{
      assert(masked && carriedBy.x===p.x && carriedBy.y===p.y);
    }
  }
  const seam={turn,gameTime,source};
  let priorCost=0;
  const last=json(dir+'/final.json'),id=json(dir+'/identity.json');
  const {starts,since}=verifyCohorts(plan,lives,id,nextId,gameTime);
  assert.equal(settings.effective.founderTiles,id.founders.join(';'));
  assert.deepEqual(last.founders,id.founders);
  assert.equal(last.runId,runId);
  assert.equal(id.providerTag,policy.providerTag);
  assert.equal(id.provider,'wafer');
  assert.equal(id.providerName,'Wafer');
  assert.equal(id.treatment,'unsteered');
  assert.equal(id.traitSource,'steered');
  assert.deepEqual(id.thinkRoute,policy.thinkRoute);
  assert.equal(id.rolesSha,'536ea7239d893c9f68d3978d6ec0e93da8e7e92a013a3eff2c0b0bd10d3fe985');
  seam.finalSHA=hash(file(dir+'/final.json'));
  const prior=json(dir+'/phenotypes.json');
  assert(prior.treatment===id.treatment&&prior.players.length>=3&&prior.players.length<=lives.size);
  assert(new Set(prior.players.map(p=>p.life_id)).size===prior.players.length);
  if (last.stopReason==='request-refused') {
    // These sealed failures stopped during decisions. Keep the recorded
    // turn label, number of completed acts and native clock independently.
    const refused={
      4268: [
        '8eca6a1737b323590af456bb9c440dca26b0a788fadfbeacf900be546445a421',
        'ce3c922d0a77bcb51f45a90549d905930bb3d6179d08d7222d23c12ddb8e7142',
        '1e1439c5342cc5e7aec5e3b84f55730aadd674f200281750a32c6183ffe054d6',
        4267, 1796698240.8, 0],
      6911: [
        '4f0fc31b9e1ba844f2a87d54b5cd13c1cdd5b9a131edf1603037107bd11e5dfa',
        'f6b4572ed8050180af8057c8879cf72ef92a76133caaa0086764a7ce241b2621',
        '30394bb634c85d66222783539c0645baf84f518c8f97983c4d3ef2b4f4dcb25e',
        6909, 1796704574.607, 4268],
      14291: [
        '3ab667c1beb5e5f18f63b01dd2606d8314ebed52d8fe048507375d5e434ce439',
        'adae18ea9537376b3996c79998e4be3fdc3f225b47f8b2586fc5e8179db4524f',
        '63052cd6dacb41f65a2363fd30ab5326103b3093e25411fc7fb48b709a027160',
        14287, 1796722271.488, 11027],
    };
    assert(Object.hasOwn(refused,turn));
    const [archive,final,identity,acts,clock,parent]=refused[turn];
    const receipt=json(dirname(dirname(dir))+'/resumed.json');
    assert.equal(receipt.source,archive);
    assert.equal(receipt.round,turn);
    assert.equal(seam.finalSHA,final);
    assert.equal(hash(file(dir+'/identity.json')),identity);
    assert.equal(runId,'v38-89-west-r1-my6j8hi7');
    assert(last.failed===true && !last.mock && (last.checkpoint?.turn??0)===parent);
    assert(state.phase==='idle' && state.counters.totalActs===acts);
    assert(last.gameTime===clock && native.size===24 && !plan.extinct);
  } else {
    assert(last.failed===false && (['stop-request','deadline','budget-stop','extinction'].includes(last.stopReason)
      || (isMock&&last.mock&&last.stopReason==='mock-complete')));
  }
  if(last.stopReason==='extinction')assert.equal(plan.extinct,true);
  assert.equal(last.turn,plan.sourceTurn);
  assert.equal(last.durationSeconds,plan.priorDuration);
  assert(last.deadline-last.startedAt===plan.priorDuration*1000&&last.now>=last.startedAt);
  assert(Number.isFinite(last.calls.reportedCostUsd)&&last.calls.reportedCostUsd>=0&&id.trialGain===0&&id.personalitySteering===false);
  assert.equal(last.id,label);
  assert.equal(last.eventsDir,cur.eventsDir);
  assert.equal(last.phase,'stopped');
  assert((isMock||(!last.mock&&!id.mock))&&id.mock===last.mock);
  assert(id.id===label&&id.model===savedModel&&id.side===savedModel&&id.memoryWriter===savedWriter);
  assert(id.systemHash===systemHash&&id.settingsSha256===savedSettings);
  if(switching)assert(!last.mock&&last.stopReason==='budget-stop'&&last.checkpoint?.turn===6911);
  assert(id.serverBinarySha256===stockHash&&id.mapSeed===seed&&id.commit===commit);
  assert(last.model===savedModel&&last.side===savedModel&&last.turn===turn&&near(last.gameTime,gameTime));
  assert(last.alive===slots.size&&last.births===born.length&&last.deaths===dead.length);
  assert(last.calls.missingCost===0);
  priorCost=(last.priorCostUsd??0)+last.calls.reportedCostUsd;
  assert(Number.isFinite(priorCost)&&priorCost>=0);
  const db='biome curseCount curses eve floor floorTime grave lookTime map mapTime meta playerStats statue statueTime trust'.split(' ').map(s=>s+'.db');
  const txt='biomeRandSeed lastEveLocation mtsBirthReady mtsClockGame mtsFounderLanguages mtsFamilyNames mtsGameplayRandomEpoch mtsGameplayRandomLog mtsLanguageLearning mtsLineageFamilies mtsPeriodicPlacements playerSaves recentPlacements timeScaleEpoch'.split(' ').map(s=>s+'.txt');
  const extra=['eveRadius','landingLocations','shutdownLongLineagePos','mapDummyRecall'].map(s=>s+'.txt').filter(n=>existsSync(world+'/'+n));
  const keep=[...db,...txt,...extra];
  const hashes=Object.fromEntries(keep.map(k=>[k,hash(file(world+'/'+k))]));
  seam.worldSHA=hash(JSON.stringify(hashes));
  const surnames=words(world+'/mtsFamilyNames.txt');
  assert(surnames.length>=3 && new Set(surnames).size===surnames.length);
  const segment=dir+'/segments/'+turn;
  const copy=()=>{
    mkdirSync(world,{mode:0o700});
    for(const name of keep){
      // This file describes just the native founding-language window. Start
      // a fresh window for a fresh trio. Keep learned languages, lineage names,
      // reserved surnames, old remains, the map and the clock untouched.
      if(plan.extinct&&name==='mtsFounderLanguages.txt')continue;
      copyFileSync(segment+'/world/'+name,world+'/'+name);
      assert.equal(hash(file(world+'/'+name)),hashes[name]);
    }
  };
  // Leave old life/event logs and active run pointer at exactly their recorded paths.
  // Recreate only persistent native files. No stale clock target, ready flag, server, or settings.
  const stage=()=>{
    if(!existsSync(dir+'/segments'))mkdirSync(dir+'/segments',{mode:0o700});
    assert.equal(realpathSync(dir+'/segments'),dir+'/segments');
    mkdirSync(segment,{mode:0o700});
    for(const name of ['world','final.json','status.json','identity.json','phenotypes.json','reconnected.json','server.log','checkpoint','rehearsal.json']){
      if(existsSync(dir+'/'+name))renameSync(dir+'/'+name,segment+'/'+name);
    }
    // Preserve the original roster independently of future append-only records.
    copyFileSync(research+'/lives.snapshot.json',segment+'/lives.snapshot.json');
    copyFileSync(research+'/lives.journal.jsonl',segment+'/lives.journal.jsonl');
    copy();
  };
  return {runId,seam,slots,lives,native,settings,born,dead,stage,copy,priorCost,nextId,identity:id,roles:last.roles,players:prior.players,starts,since,surnames};
}

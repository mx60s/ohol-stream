// A cohort changes at a verified empty-world seam only. Native player IDs and
// life indices keep increasing within the same logical run across all seams.
import assert from 'node:assert/strict';
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
export const firstTiles=['-513,257','-508,257','-509,253'];
const offsets=[[0,0],[5,0],[4,-4]];
export const rotations=[[3,4,5],[1,2,0],[0,2,4],[1,3,5]];
export const epoch=1796688000;
const integer=(n,min=0)=>Number.isSafeInteger(n)&&n>=min;
export function validatePlan(raw,seconds,mock=false){
  const {sourceTurn,priorDuration,extinct,cohorts}=raw;
  assert(integer(sourceTurn)&&integer(priorDuration)&&typeof extinct==='boolean');
  const fresh=sourceTurn===0;
  assert.equal(priorDuration===0,fresh);
  if(fresh)assert(!extinct&&cohorts?.length===1);
  assert(integer(raw.seconds,1)&&raw.seconds<=43200);
  assert(mock?seconds===600:seconds===raw.seconds);
  assert(Array.isArray(cohorts)&&cohorts.length>Number(extinct));
  assert.deepEqual(cohorts[0].tiles,firstTiles);
  for(const [i,c] of cohorts.entries()){
    assert(integer(c.start)&&c.start<=sourceTurn);
    if(i===0)assert.equal(c.start,0);
    else assert(c.start>cohorts[i-1].start);
    assert.deepEqual(c.profiles,rotations[i%rotations.length]);
    assert(Array.isArray(c.tiles)&&c.tiles.length===3);
    const [x,y]=c.tiles[0].split(',').map(Number);
    assert([x,y].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=10_000_000));
    assert.deepEqual(c.tiles,offsets.map(([dx,dy])=>(x+dx)+','+(y+dy)));
  }
  assert.equal(cohorts.at(-1).start===sourceTurn,fresh||extinct);
  return raw;
}
export function readPlan(file,seconds,mock){
  const st=lstatSync(file);
  assert.equal(realpathSync(file),file);
  assert(st.isFile()&&st.nlink===1&&st.size<1024*1024);
  return validatePlan(JSON.parse(readFileSync(file)),seconds,mock);
}
export function verifyCohorts(plan,lives,prior,nextId,time){
  const {cohorts,extinct}=plan;
  const before=extinct?cohorts.slice(0,-1):cohorts;
  assert.deepEqual(prior.cohorts??[{tiles:firstTiles,profiles:rotations[0],start:0}],before);
  assert.deepEqual(prior.founders,before.at(-1).tiles);
  const ordered=[...lives.values()].sort((a,b)=>a.playerId-b.playerId);
  const eves=ordered.filter(p=>p.generation===1);
  assert.equal(eves.length,3*before.length);
  const byId=new Map();
  let cohort=-1,slot=0;
  for(const p of ordered){
    if(p.generation===1){
      assert.equal(p.motherPlayerId,null);
      if(slot%3===0)cohort++;
      const birthSlot=slot++%3;
      assert.equal(p.birthX+','+p.birthY,before[cohort].tiles[birthSlot]);
      assert.equal(p.genome?.founderIndex,before[cohort].profiles[birthSlot]);
      assert.equal(p.genome?.kind,'founder');
    }else{
      assert(slot>0&&slot%3===0);
      assert.equal(byId.get(p.motherPlayerId),cohort);
      const mother=lives.get(p.motherPlayerId);
      assert(mother&&mother.lifeId===p.motherLifeId&&mother.generation+1===p.generation);
    }
    assert.equal(p.lostAt,null);
    if(extinct||cohort<before.length-1)assert.notEqual(p.diedAt,null);
    byId.set(p.playerId,cohort);
  }
  const starts=before.map((_,i)=>eves[i*3].playerId);
  if(prior.cohortFirstPlayerId!=null)assert.equal(starts.at(-1),prior.cohortFirstPlayerId);
  if(extinct)starts.push(nextId);
  const since=extinct?time:prior.cohortStartGame??epoch;
  assert(Number.isFinite(since)&&since>=epoch&&since<=time+.001);
  if(cohorts.length>1)assert(since>epoch);
  return {starts,since};
}
export function rescheduleAdmissions(config,since){
  const timing=config.gameAdmissions;
  assert.equal(config.studyGameStartS,epoch);
  assert.deepEqual(timing.populationCaps,[{untilMs:epoch*1000+1500000,limit:12},{untilMs:epoch*1000+2700000,limit:16}]);
  if(since!==epoch){
    const shift=Math.round((since-epoch)*1000);
    config.gameAdmissions={...timing,populationCaps:timing.populationCaps.map(p=>({...p,untilMs:p.untilMs+shift}))};
  }
}

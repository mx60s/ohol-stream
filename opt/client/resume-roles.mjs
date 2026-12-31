// Rebuild the original lifetime role windows from the pinned history. Resume
// uses the live turn clock, so a future fifth birthday still fires just once.
import assert from 'node:assert/strict';
import {assignments,prompts} from './roles.mjs';
import {createHash} from 'node:crypto';

export function resumeRoles(founders,lives,saved,basePrompt,roleHashes,round){
  const hash=s=>createHash('sha256').update(s).digest('hex');
  assert.deepEqual(Object.fromEntries(Object.entries(prompts).map(([k,v])=>[k,hash(basePrompt+v)])),roleHashes);
  const seam=round();
  let at=0;
  const roles=assignments(founders,()=>at??round());
  const ordered=[...lives.values()].sort((a,b)=>a.playerId-b.playerId);
  assert.equal(ordered.length,saved.length);
  for(const [i,l] of ordered.entries()){
    const {playerId,generation,birthX:x,birthY:y,motherPlayerId:motherId}=l;
    const old=saved[i],eve=generation===1;
    at=old.start-(eve?0:125);
    assert(Number.isSafeInteger(at)&&at>=0&&at<=seam);
    roles.birth({playerId,generation,x,y,eve,motherId});
    const w=roles.report().at(-1);
    assert.deepEqual(w,{...old,shown:0});
    assert(Number.isSafeInteger(old.shown)&&old.shown>=0&&old.shown<=25);
    assert(old.start<=seam || old.shown===0);
  }
  for(const l of ordered)if(l.diedAt!==null)roles.death(l.playerId);
  // Existing windows keep their original times. Carry their counters forward
  // without issuing synthetic prompts or adding imaginary turns.
  const report=()=>roles.report().map((w,i)=>({...w,shown:w.shown+(saved[i]?.shown??0)}));
  assert.deepEqual(report(),saved);
  at=null;
  return {...roles,report};
}

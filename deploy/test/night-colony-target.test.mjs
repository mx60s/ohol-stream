import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {collectionTarget, founderOutcome} from '../study/teacher-collection-target.mjs';
import {nightColony, nightSettings} from '../study/teacher-night-colony.mjs';

test('teacher completes after a third-generation child is weaned, older founders have data, and all three generations made decisions', t=>{
  const log=fs.mkdtempSync(path.join(os.tmpdir(),'night-target-'));t.after(()=>fs.rmSync(log,{recursive:true,force:true}));
  const run='night-sample';const research=path.join(log,'research'), dir=path.join(log,run+'-events');
  fs.mkdirSync(research);fs.mkdirSync(dir);
  const lives=[1,2,3].map(n=>({runId:run,lifeId:'L'+n,lineageId:'L1',generation:n,playerId:n,motherLifeId:n===1?null:'L'+(n-1),motherPlayerId:n===1?null:n-1,bornAt:n,bornGame:[0,1200,2410][n-1]}));
  fs.writeFileSync(path.join(research,'lives.snapshot.json'),JSON.stringify(lives));
  fs.writeFileSync(path.join(dir,'trace-decisions.jsonl'),Array.from({length:2000},(_,i)=>JSON.stringify({round:i,agentId:'a0'+(i%3+1),playerId:i%3+1})).join('\n')+'\n');
  assert.equal(collectionTarget(log,run,2639,'sentence-teacher',6),null);
  assert.equal(collectionTarget(log,run,2640,'sentence-teacher',6).generation,3);
  assert.equal(collectionTarget(log,run,2640,'sentence-student',6),null);
});

test('student target requires confirmed death for every original founder',()=>{
  const founders=Array.from({length:6},(_,i)=>({lifeId:i,lineageId:i,bornAt:i,playerId:i,motherLifeId:null,generation:1,diedAt:i+100,deathReason:'hunger'}));
  assert.equal(founderOutcome(founders.slice(0,5),6),null);
  assert.equal(founderOutcome([...founders.slice(0,5),{...founders[5],diedAt:null,lostAt:11}],6),null);
  assert.equal(founderOutcome([...founders,{...founders[0],bornAt:11,lifeId:8,lineageId:8,diedAt:null}],6).founders.length,6);
});

test('subsequent attempts get a fresh world and active model routes',()=>{
  const student=nightColony('sentence-student','2'),teacher=nightColony('sentence-teacher');
  assert.equal(student.runId,'pilot-qwen32b-adapter-sentence-20261212-attempt-2');
  assert.equal(nightSettings(student).LLM_SIDE_MODEL,'base');
  assert.equal(nightSettings(teacher).LLM_MODEL,'qwen397b-matched');
  assert.throws(()=>nightColony('sentence-teacher','../1'));
});

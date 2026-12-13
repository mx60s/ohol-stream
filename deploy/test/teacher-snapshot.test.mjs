import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {gunzipSync} from 'node:zlib';

test('compact snapshots link outcomes, timing and genotype to the correct registered life and omit credentials',t=>{
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'student-log-')));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const runId='example-r1', dir=path.join(tmp,runId+'-2026-12-13T02-00-00-000Z');
  const research=path.join(tmp,'research');
  const lifeId='example:1';
  fs.mkdirSync(dir);fs.mkdirSync(research);
  const put=(folder,file,...rows)=>fs.writeFileSync(path.join(folder,file),rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  put(dir,'settings.json',{runId});
  put(research,'current-run.json',{runId,eventsDir:dir});
  put(research,'turn-state.json',{n:7});
  put(dir,'genomes.jsonl',{runId,lifeId,traitSource:'adapter',p:[0.4],secret:'sensitive'});
  const weights={O_high:.5,p053:1};
  put(dir,'adapters.jsonl',{lifeId,kind:'registered',response:{model:'agent-example',weights,headers:'sensitive'}});
  const thinkWindow={retried:false,trimmedTurns:0,limit:24576};
  put(dir,'llm.jsonl',{kind:'think',round:1,endRound:7,thinkWindow,outcome:'kept',reasoning:'test',latencyMs:700},
    {kind:'think',outcome:'interrupted',partialReply:'draft',partialThought:'fragment',requestedModel:'base'});
  const snap=fs.readFileSync(new URL('../study/teacher-snapshot.cjs',import.meta.url),'utf8');
  const text=gunzipSync(execFileSync(process.execPath,['-e',snap,dir,runId])).toString();
  assert.doesNotMatch(text,/sensitive/);
  const [kept,interrupted,genome,registration,ledger]=text.trim().split('\n').map(JSON.parse);
  assert.deepEqual(kept.thinkWindow,thinkWindow);
  assert.deepEqual([kept.reasoning,kept.latencyMs,kept.endRound],['test',700,7]);
  assert.deepEqual([interrupted.partialReply,interrupted.partialThought,interrupted.requestedModel],['draft','fragment','base']);
  assert.equal(genome.lifeId,registration.lifeId);
  assert.deepEqual(registration.response.weights,weights);
  assert.equal(ledger.runId,runId);
});

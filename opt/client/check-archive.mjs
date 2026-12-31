// Validate all recorded rounds and materialize exactly one, using only the selected archive.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const [client,root,dest]=process.argv.slice(2);
const {extractRound,loadRound}=await import(client+'/frozen/agents/src/rewind/archive.ts');
const final=JSON.parse(readFileSync(root+'/final.json'));
assert(final.phase==='stopped' && final.stopReason==='mock-complete' && final.mock && !final.failed);
const first={runId:final.runId,turn:0,gameTime:1796688000};
const dir=path.join(path.dirname(path.dirname(root)),'checkpoints',first.runId);
const rounds=readdirSync(dir).filter(n=>n.startsWith('round-')).sort().map(n=>path.join(dir,n));
assert(rounds.length>=1);
const records=[];
for(const q of rounds){
 const {runId,round:n,gameTime:t,files:f}=loadRound(q);
 assert.equal(first.runId,runId);
 assert(n>first.turn&&t>first.gameTime && n%10===0 && Math.abs(t-first.gameTime-2.4*n)<.001);
 assert.equal(n, Number(path.basename(q).split('-')[1]));
 const json=s=>JSON.parse(f.get(s).toString());
 const turn=json('logs/research/turn-state.json'),actors=json('logs/research/lives.snapshot.json');
 const old=json('logs/research/current-run.json'),segment=path.basename(old.eventsDir);
 assert(old.runId===runId&&f.has('logs/'+segment+'/settings.json'));
 assert(turn.n===n&&turn.phase==='idle');
 assert(f.get('logs/research/lives.journal.jsonl').length===0);
 const seen=actors.filter(x=>x.diedAt===null&&x.lostAt===null);
 for(const x of actors)assert(f.has('logs/'+x.logPath));
 for(const x of seen){
  const s=json('logs/research/agent-state/'+runId+'-'+x.agentId+'.json');
  assert(s.playerId===x.playerId&&s.clean&&s.bodyExact&&Math.abs(s.gameTime-t)<.001);
 }
 const m=f.get('checkpoint/receipt.txt').toString().trim().split(/\s+/);
 assert(m[0]==='MTSROLLBACK'&&m[1]==='1'&&Math.abs(+m[2]-t)<.001&&+m[4]===seen.length);
 assert(!f.has('world/mtsCheckpointReady.txt'));
 records.push({n,t,bodies:seen.length,serial:+m[5],files:f.size});
}
assert.equal(records[0].n,10);
const index=Math.floor(rounds.length/2),chosen=rounds[index];
if(dest){
 assert(!existsSync(dest));
 extractRound(chosen,dest);
 const {files}=loadRound(chosen);
 for(const [key,bytes]of files){
  const actual=readFileSync(path.join(dest,key));
  if(key==='logs/research/current-run.json'){
   const before=JSON.parse(bytes),after=JSON.parse(actual);
   const name=path.basename(before.eventsDir);
   assert(before.eventsDir!==after.eventsDir);
   assert.deepEqual(after,{...before,eventsDir:path.join(dest,'logs',name)});
  }else assert(actual.equals(bytes));
 }
}
console.log(JSON.stringify({records,selected:records[index]}));

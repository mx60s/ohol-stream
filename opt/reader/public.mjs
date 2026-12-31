// Local snapshot projection only. Adapted from work/reader/public.mjs @ d28b8d09.
// No model-shaped replies, raw log descriptors, writer outside this directory or web operations.
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
process.umask(0o077);
process.on('uncaughtException',err=>{
  // Never include input strings, paths, assertion differences or provider messages.
  const line=String(err.stack).match(/public\.mjs:(\d+):\d+\)?\s*(?:\n|$)/)?.[1]??'?';
  console.error('Stopped before publication, projection failed at public.mjs line '+line);
  process.exit(1);
});
const here=path.dirname(fileURLToPath(import.meta.url));
assert.equal(here,fs.realpathSync(here));
const src=path.join(here,'teacher-phone-reader.mjs');
assert.equal(src,fs.realpathSync(src));
assert.equal(createHash('sha256').update(fs.readFileSync(src)).digest('hex'),'78e913ead0becdb9f4ae7c84b5a9181575de0555c27991964a8967dbb43deee8');
const {TurnLog}=await import(pathToFileURL(src));
const n=process.argv[2],mode='relay';
assert.equal(process.argv.length,3);
assert(["v38-89-west"].includes(n));
assert(!process.stdout.isTTY&&!process.stdin.isTTY);
// The prior single JSON string would exceed V8's limit on long runs.
const {createInterface}=await import('node:readline');
const {once}=await import('node:events');
const rows=[];
let header;
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  const data=JSON.parse(line);
  if(!header){
    assert(Number.isSafeInteger(data.rowCount) && data.rowCount>0);
    header=data;
  }else{
    assert(Array.isArray(data) && data.length>0 && data.length<=128);
    rows.push(...data);
  }
}
const {manifest,ledger,rowCount}=header;
assert.equal(rows.length,rowCount);
assert.equal(manifest.mode,mode);
assert(!manifest.fixture&&['started','finished'].includes(manifest.phase));
assert.equal(ledger.runId,'pilot-'+n);
const of=type=>rows.filter(r=>r.type===type);
const decisions=of('decision');
const run='pilot-'+n;
const pick=(obj,fields)=>Object.fromEntries(fields.split(' ').filter(k=>obj[k]!==undefined).map(k=>[k,obj[k]]));
const key=r=>r.agentId+'.'+r.lifeIndex;
const alias=id=>id==null?null:run+':'+byLife.get(id).playerId;
const byLife=new Map(of('life').map(l=>[l.lifeId,l]));
const genome=new Map(of('genome').map(g=>[g.lifeId,g]));
const registered=new Map(of('adapter').filter(a=>a.kind==='registered').map(a=>[a.lifeId,a.response]));
const lives=new Map();
assert.equal(byLife.size,of('life').length);
assert.equal(genome.size,0);
assert.equal(registered.size,0);
assert(rows.every(r=>['life','decision','side','worldEvent'].includes(r.type)));
for(const l of byLife.values()){
  assert(/^a\d\d$/.test(l.agentId)&&Number.isSafeInteger(l.lifeIndex)&&l.lifeIndex>0);
  assert(Number.isSafeInteger(l.playerId)&&l.lifeId===ledger.runId+':'+l.playerId&&!lives.has(key(l)));
  assert(Number.isSafeInteger(l.generation)&&l.generation>0&&Number.isSafeInteger(l.bornAt));
  for(const value of [l.diedAt,l.lostAt])assert(value==null||Number.isSafeInteger(value));
  assert(l.ageAtDeath==null||Number.isFinite(l.ageAtDeath));
  assert(l.name==null||/^[A-Za-z' -]{1,80}$/.test(l.name));
  assert(l.deathReason==null||/^[a-zA-Z0-9_ .-]{1,64}$/.test(l.deathReason));
  if(l.motherLifeId) assert.equal(byLife.get(l.motherLifeId)?.playerId,l.motherPlayerId);
  const life={...pick(l,'agentId lifeIndex playerId name generation bornAt diedAt lostAt ageAtDeath deathReason'),
    runId:run,lifeId:alias(l.lifeId),motherLifeId:alias(l.motherLifeId),lineageId:alias(l.lineageId)};
  lives.set(key(l),life);
}


const counts=new Map(),last=new Map(),meta=[];
const llm=rows.filter(r=>r.type==='decision'||r.type==='side').map((r,i)=>{
  const k=key(r);
  assert.equal(lives.get(k)?.playerId,r.playerId);
  assert(Number.isSafeInteger(r.t)&&r.t>=lives.get(k).bornAt);
  assert(Number.isSafeInteger(r.round)&&r.round>0&&r.round<=manifest.round);
  const d=pick(r,'t agentId lifeIndex playerId round startRound kind outcome finishReason');
  if(r.gameThinkText!=null){
    assert(r.type==='side' && r.kind==='think');
    assert(typeof r.gameThinkText==='string' && r.gameThinkText.length>0 && r.gameThinkText.length<=262144);
    assert(Number.isSafeInteger(r.reasoningTokens) && r.reasoningTokens>0);
  }
  const m=meta[i]={limited:r.limited,hidden:!!r.native?.hidden,
    extra:pick(r,'actionNote noActionNote noteClipped recordedTool reflection reasoningTokens gameThinkText')};
  if(r.type==='decision'){
    assert(Number.isSafeInteger(r.age) && r.age>=0 && r.age<=120);
    m.age=r.age;
    assert(!r.kind&&typeof r.observation==='string'&&r.trace&&typeof r.limited==='boolean');
    d.trace=pick(r.trace,'cuts');
    assert(d.trace.cuts==null||Number.isSafeInteger(d.trace.cuts));
    // TurnLog expects a string on decision rows, even in native mode. Never invent a model
    // response. It uses only toolCalls for the call and messages for opening age detection.
    d.reply='';
    d.observation=r.observation;
    d.messages=[{role:'user',content:r.observation}];
    if(r.native){
      assert(typeof r.native.hidden==='boolean'&&r.native.arguments&&r.native.name);
      if(r.native.name==='use_on_person'){
        const args=r.native.arguments;
        assert(args && typeof args==='object' && !Array.isArray(args));
        assert.deepEqual(Object.keys(args),r.native.hidden?[]:['person']);
        if(!r.native.hidden)assert(typeof args.person==='string' && args.person.trim() &&
          /^[A-Za-z0-9 ’',()&:+/\-]{1,80}[?]?$/u.test(args.person));
      }
      d.toolCalls=[{type:'function',function:{name:r.native.name,arguments:r.native.arguments}}];
    }
    if(last.has(k)){
      meta[last.get(k)].next=i;
      m.hiddenBefore=meta[last.get(k)].hidden;
    }
    last.set(k,i);
  }else{
    assert.equal(r.kind,'think');
    assert(Number.isSafeInteger(d.startRound)&&d.startRound<=d.round);
  }
  counts.set(k,(counts.get(k)??0)+1);
  return d;
});
const heard=new Set([...lives.values()].map(l=>l.agentId));
const events=of('worldEvent').map(r=>r.event).filter(e=>['action','say','phrase','death'].includes(e.kind));
const eventIds=new Set(), eventPlayers=new Map();
for(const e of events){
  assert(!eventIds.has(e.seq)&&Number.isSafeInteger(e.seq)&&Number.isSafeInteger(e.t)&&typeof e.text==='string');
  assert.equal(byLife.get(ledger.runId+':'+e.playerId)?.agentId,e.agentId);
  eventIds.add(e.seq);eventPlayers.set(e.seq,e.playerId);
  if(e.kind==='say')assert(Array.isArray(e.data?.heardBy)&&e.data.heardBy.every(id=>heard.has(id)));
}
// Feed the same reader as the private site, with no prompts, raw files or disk-backed index.
class SnapshotLog extends TurnLog {
  dirNames(){return [run+'-2000-01-01T00-00-00-000Z']}
  sizes(){return new Map()}
  async readStream(ix,dir,name,limits,on){
    const file={path:name};
    (name==='llm.jsonl'?llm:events).forEach((r,i)=>on(r,file,i,1));
  }
  readAt(file,i){return (file.path==='llm.jsonl'?llm:events)[i]}
}
const log=new SnapshotLog('',()=>[...lives.values()]);
await log.refresh(run);
const index=log.agents(run);
assert.equal(index.lastSeq,llm.length-1);
assert.equal(index.agents.length,lives.size);
assert.deepEqual(index.runs,[run]);
const detailsSeen=new Set(), eventSeen=new Set();
const safeEvents=ev=> {
  assert(!eventSeen.has(ev.seq)&&eventIds.has(ev.seq));
  eventSeen.add(ev.seq);
  return {...pick(ev,'seq t kind text'),...(ev.kind==='say'?{data:{heardBy:ev.data.heardBy}}:{})};
};

const held=new Set(manifest.held.map(([round,id])=>{
  assert(Number.isSafeInteger(round)&&round>0&&round<=manifest.round);
  assert(Number.isSafeInteger(id)&&byLife.has(run+':'+id));
  return round+':'+id;
}));
function interrupted(t){
  return t.kind==='decision'&&held.has(t.round+':'+t.playerId);
}
let verified=0,unusable=0;
function summary(s){
  const t=pick(s,'seq t agent agentId playerId kind round n age action say result marks format thinkingSeq thinkingForSeq');
  assert(!s.thought);
  assert(['decision','think'].includes(s.kind));
  const m=meta[s.seq];
  // The request age survives restricted observations and gaps in birthday messages.
  // A reflection belongs to the decision that requested it.
  const source=s.kind==='think' ? s.thinkingForSeq : s.seq;
  if(source!=null && meta[source]?.age!=null)t.age=meta[source].age;
  if(s.kind==='decision'&&!llm[s.seq].toolCalls)t.action='(no usable tool call)';
  // Never report a repeat based on two redacted argument objects, or display a
  // status-only redaction as the complete result of a call.
  if(m.hidden||m.hiddenBefore)t.marks=t.marks.filter(x=>x!=='repeat');
  if(m.hidden)t.action+=' · arguments omitted';
  if(m.next!=null&&meta[m.next].limited&&t.result)t.result='Partial feedback · '+t.result;
  if(interrupted(t)) {
    assert.equal(t.kind,'decision');
    t.result='Interrupted. No action result was recorded.';
    t.marks=t.marks.filter(k=>!['failed','refused','invalid','held','spoke','died'].includes(k));
    delete t.say;
  }
  return t;
}
function detail(s){
  const d=log.one(s.seq,run);
  const m=meta[s.seq],r=llm[s.seq];
  assert.equal(d.agent,s.agent);
  for(const event of d.events)assert.equal(eventPlayers.get(event.seq),s.playerId);
  const out={...s,run,events:d.events.map(safeEvents)};
  assert(d.trace&&s.format==='trace');
  if(s.kind==='think'){
    assert(!m.extra.actionNote&&!m.extra.recordedTool);addExtra(out,m.extra);
    out.trace={};
    return out;
  }
  const tr=d.trace;
  assert.equal(tr.told,r.observation);
  if(tr.answer!=null){
    assert.equal(tr.answer,llm[m.next]?.observation);
    assert.equal(key(r),key(llm[m.next]));
  }
  out.trace=pick(tr,'told answer');
  if(m.limited)out.trace.observationLimited=true;
  if(tr.answer!=null&&meta[m.next].limited)out.trace.answerLimited=true;
  if(interrupted(s)) {
    assert.equal(d.events.length,0);
    delete out.trace.answer;
    delete out.trace.answerLimited;
  }
  if(tr.call){
    assert(!tr.call.thought);
    const rawCall=r.toolCalls[0].function;
    assert.equal(tr.call.name,rawCall.name);
    assert.deepEqual(tr.call.args,rawCall.arguments);
    assert(/^[a-z_]{1,32}$/.test(tr.call.name));
    for(const [k,v] of Object.entries(tr.call.args)){
      assert(['target','text','turns','name','person','topic','x','y'].includes(k));
      assert(typeof v==='string'||Number.isFinite(v));
      if(k==='text'){
        assert(['say','remember','set_goal'].includes(tr.call.name));
        assert(typeof v==='string' && v.length>0 && [...v].length<=2500);
      }
    }
    out.trace.call=pick(tr.call,'name args');
    if(m.hidden)out.trace.call.argumentsWithheld=true;
    verified++;
  }else{
    assert(!r.toolCalls&&(s.marks.includes('invalid')||interrupted(s)));
    out.trace.callError='No usable game tool call was recorded.';
    unusable++;
  }
  if(s.thinkingSeq!=null){
    const side=meta[s.thinkingSeq];
    assert.equal(s.agent,key(llm[s.thinkingSeq]));
    assert.equal(llm[s.thinkingSeq].kind,'think');
    assert.equal(out.trace.call.name,'think');
    addExtra(out,side.extra);
  }
  assert(!('reflection'in m.extra)&&!('reasoningTokens'in m.extra));
  addExtra(out,m.extra);
  return out;
}
function addExtra(out,e){
  if(e.noActionNote!=null){
    assert(e.noActionNote===true && out.kind==='decision' && out.trace.call && !e.actionNote);
    out.noActionNote=true;
  }
  if(e.actionNote!=null){
    assert(typeof e.actionNote==='string'&&e.actionNote.length<=400&&out.trace.call);
    out.actionNote=e.actionNote;
    if(e.noteClipped!=null){assert(e.noteClipped===true&&e.actionNote.endsWith('…'));out.noteClipped=true;}
  }
  if(e.reflection!=null){
    assert(out.kind==='think'||out.trace.call?.name==='think');
    assert(typeof e.reflection.text==='string'&&[...e.reflection.text].length<=300);
    assert(Object.keys(e.reflection).every(k=>['text','savedGoal'].includes(k)));
    if(e.reflection.savedGoal!=null)assert(typeof e.reflection.savedGoal==='string');
    out.reflection=pick(e.reflection,'text savedGoal');
  }
  if(e.reasoningTokens!=null){
    assert(out.kind==='think'||out.trace.call?.name==='think');
    assert(Number.isSafeInteger(e.reasoningTokens)&&e.reasoningTokens>=0&&e.reasoningTokens<=65536);
    out.reasoningTokens=e.reasoningTokens;
    if(e.gameThinkText){
      assert(out.kind==='think'||(out.trace.call.name==='think'&&Number.isInteger(out.thinkingSeq)));
      // This optional field also appears on the paired decision. Screen
      // both copies without discarding the turn or its other verified data.
      if(!forbidden.test(e.gameThinkText))out.gameThinkText=e.gameThinkText;
    }
  }
  if(e.recordedTool!=null){
    const m=e.recordedTool,tc=out.trace.call;
    assert(out.kind==='decision'&&['remember','set_goal'].includes(m.name));
    assert(tc&&!tc.argumentsWithheld&&tc.name===m.name);
    assert.deepEqual(tc.args,{text:m.text});
    assert(typeof m.text==='string'&&typeof m.stored==='string'&&m.kept===m.stored.length);
    if(m.rejected){
      assert(m.count>200&&m.name==='remember'&&m.stored===''&&m.count===m.text.trim().replace(/\s+/g,' ').length);
    }else{
      const norm=m.text.trim().replace(/\s+/g,' ');
      const saved=m.name==='set_goal'&&norm.length>500 ? norm.slice(0,499).trimEnd()+'…' : norm;
      assert(m.count===m.text.length&&m.stored===saved);
      if(m.name==='remember')assert(m.kept<=200);
    }
    out.recordedTool=pick(m,'stored count kept rejected');
  }
}
// Deny known sensitive patterns after field-by-field projection. Literal game speech is
// subject to the same restrictions. No rejected material appears in diagnostic output.
const forbidden=/(?:\b(?:sk-|hf_|gh[pors]_)[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|https?:\/\/|\bBearer\s+|(?:^|[^\w])\/(?:Users|home|run|data|app|root|var|private|tmp|etc|workspace|opt)\/|\.fly\.dev|runpod|openrouter|deepinfra|reasoning_content|scratchpad|chain of thought|internal reasoning|api[_ -]?key|authorization\s*[:=]|private key|[\w-]{43,}|pilot-qwen|<\/?(?:script|iframe|think|tool_call|tool_response|reasoning|\|im_(?:start|end)\|)|Notes you wrote earlier|You thought for|You had got this far|What you saved:|What you have learned:|Your notes:|Your earlier years:|Your goal(?:, set at (?:age )?\d+| is now)?:|goal set:|\b(?:127\.0\.0\.1|localhost)\b)/i;
const deny=new Set('localThinkText messages canonical canonicalReply system systemSha meta request tools prompt url uid password token key error servedModel apiKey secret auth model host baseURL runDir path reasoning reasoningText partialReasoning partialThought rawReply partialReply reply thought thinkingText content toolCalls notebook genome genes trait traits adapter adapters adapterId adapterName personality personalityVector traitSource trialGain traitGain weights phenotype phenotypes'.split(' '));
function encode(data){
  return JSON.stringify(data,(k,v)=>{
    assert(!deny.has(k));
    if(typeof v==='string')assert(!forbidden.test(v));
    if(typeof v==='number')assert(Number.isFinite(v));
    return v;
  })+'\n';
}
for(const test of [{reply:'fake'},{genome:{private:true}},{trace:{adapterName:'private'}},{trace:{call:{args:{thought:'private'}}}},{text:'<think>'},{text:'https://invalid.example'},{text:'Your notes: private'},{text:'Notes you wrote earlier (things may have changed).'}]){
  assert.throws(()=>encode(test));
}
const outputs=new Map();
for(const life of index.agents){
  const agent=life.agent;
  const c=counts.get(agent)??0;
  assert.equal(life.turns,c);
  const turns=[],details={};
  let after=-1;
  for(;;){
    const page=log.list({agent,run,after,background:true,limit:2000});
    for(const s of page.entries){
      assert(s.agent===agent && s.playerId===life.playerId && s.seq>after && !detailsSeen.has(s.seq));
      assert.equal(key(llm[s.seq]),agent);
      for(const link of [s.thinkingSeq,s.thinkingForSeq])if(link!=null)assert.equal(key(llm[link]),agent);
      const t=summary(s);
      turns.push(t);details[t.seq]=detail(t);detailsSeen.add(s.seq);
      after=t.seq;
    }
    if(!page.more)break;
  }
  assert.equal(turns.length,c);
  for(const t of turns){
    if(t.thinkingSeq!=null)assert.equal(details[t.thinkingSeq].thinkingForSeq,t.seq);
    if(t.thinkingForSeq!=null)assert.equal(details[t.thinkingForSeq].thinkingSeq,t.seq);
  }
  assert(/^a\d{2}\.\d{1,4}$/.test(agent));
  const bytes=Buffer.from(encode({turns,details}));
  const z=gzipSync(bytes,{level:5});
  assert.deepEqual(gunzipSync(z),bytes);
  outputs.set(agent+'.bin',z);
}
assert.equal(detailsSeen.size,llm.length);
assert.equal(eventSeen.size,eventIds.size,'Missing action or speech transfer');

assert.equal(verified,manifest.counts.calls);
assert.equal(unusable,manifest.counts.unusable??0);
assert.equal(verified+unusable,decisions.length);
assert.equal(verified+unusable+(manifest.counts.think??0),llm.length);
assert(Number.isSafeInteger(manifest.round)&&manifest.round>0);
const agents=index.agents.map(a=>{
  for(const k of ['name','family','motherName'])assert(a[k]==null||/^[A-Za-z' -]{1,80}$/.test(a[k]));
  assert.equal(a.lifeId,run+':'+a.playerId);
  assert(!('founderMix' in byLife.get(a.lifeId)));
  if(a.alive && last.has(a.agent))a.age=meta[last.get(a.agent)].age;
  return pick(a,'agent agentId lifeIndex playerId name family motherName alive age turns firstT lastT lastSeq generation bornAt diedAt lostAt ageAtDeath deathReason runId lifeId motherLifeId lineageId');
});
outputs.set('agents.json',Buffer.from(encode({...pick(index,'run runs lastT lastSeq'),agents,now:index.lastT,round:manifest.round,phase:manifest.phase,callSource:mode})));
assert.equal(outputs.size,lives.size+1);
const countsByEvent={};
for(const e of events)countsByEvent[e.kind]=(countsByEvent[e.kind]??0)+1;
const report={pilot:n,round:manifest.round,phase:manifest.phase,mode,fixture:false,
  lives:lives.size,decisions:decisions.length,...manifest.counts,rows:detailsSeen.size,events:eventSeen.size,
  countsByEvent,files:outputs.size,bytes:[...outputs.values()].reduce((s,v)=>s+v.length,0)};
async function writeLine(value){
  if(!process.stdout.write(JSON.stringify(value)+'\n'))await once(process.stdout,'drain');
}
await writeLine(report);
for(const [key,bytes] of outputs)await writeLine([key,bytes.toString('base64')]);

const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {once}=require('node:events');
const [dir,run,rawSegments]=process.argv.slice(1), log=path.dirname(dir), research=path.join(log,'research');
const js=f=>JSON.parse(fs.readFileSync(f,'utf8'));
if (fs.realpathSync(dir)!==dir || !path.basename(dir).startsWith(run+'-') || js(path.join(research,'current-run.json')).runId!==run) throw Error('snapshot run identity changed');
const segments=rawSegments?JSON.parse(rawSegments):[dir];
if (!Array.isArray(segments) || !segments.length || segments.at(-1)!==dir || new Set(segments).size!==segments.length ||
    [...segments].sort().some((v,i)=>v!==segments[i])) throw Error('Invalid segment order');
for(const s of segments){
  const name=path.basename(s);
  if(path.dirname(s)!==log||fs.realpathSync(s)!==s||!name.startsWith(run+'-')||
      !/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/.test(name.slice(run.length+1))||
      !fs.lstatSync(path.join(s,'settings.json')).isFile()||js(path.join(s,'settings.json')).runId!==run)throw Error('Unverified writer identity');
}
const zip=zlib.createGzip({level:4});zip.pipe(process.stdout);
const emit=async o=>{if(!zip.write(JSON.stringify(o)+'\n'))await once(zip,'drain');};
const fields=(a,names)=>Object.fromEntries(names.filter(k=>k in a).map(k=>[k,a[k]]));
const ref=a=>[a.round,a.playerId,a.agentId].join('/');
function logs(base,stem){
  const names=fs.readdirSync(base).filter(f=>f===stem+'.jsonl' || f.startsWith(stem+'.')&&/\.\d{8}T\d{6}Z(?:-\d+)?\.jsonl$/.test(f))
    .sort((a,b)=>a===stem+'.jsonl'?1:b===stem+'.jsonl'?-1:a.localeCompare(b));
  const seen=new Set(),out=[];
  for(const name of names){const p=path.join(base,name);if(!fs.lstatSync(p).isFile())throw Error('Unexpected log file type');const fd=fs.openSync(p,'r'),s=fs.fstatSync(fd);if(seen.has(s.ino)){fs.closeSync(fd);continue}seen.add(s.ino);out.push({name,fd,n:s.size});}
  return out;
}
function* lines(files){const bytes=Buffer.alloc(128*1024);for(const {name,fd,n} of files){let pos=0,prior=Buffer.alloc(0),line=0;
  try{while(pos<n){const count=fs.readSync(fd,bytes,0,Math.min(n-pos,bytes.length),pos);if(!count)break;pos+=count;const full=Buffer.concat([prior,bytes.subarray(0,count)]);let start=0,end;
    while((end=full.indexOf(10,start))>=0){const raw=full.subarray(start,end+1);start=end+1;line++;if(raw.length>1)yield{raw,name,line};}prior=Buffer.from(full.subarray(start));}}
  finally{fs.closeSync(fd);}}}
(async()=>{
  const multi=segments.length>1, markers=new Set(), prompts=new Map(), seenLLM=new Set(), clocks=new Map(), events=new Map();
  const digest=raw=>crypto.createHash('sha256').update(raw).digest('hex');
  const refs=(s,name,line,sha256)=>({file:name,line,sha256,...(multi?{segment:path.basename(s)}:{})});
  const emitted=new Set();let normal=0;
  for(const s of segments)for(const {raw} of lines(logs(s,'trace-decisions'))){const a=JSON.parse(raw);markers.add(ref(a));}
  for(const s of segments)for(const {raw,name,line} of lines(logs(s,'llm'))){const a=JSON.parse(raw),ordinary=('trace' in a && 'messages' in a && (a.kind??'decision')==='decision');
    const sha=digest(raw);if(multi&&seenLLM.has(sha))continue;if(multi)seenLLM.add(sha);
    const f=fields(a,['t','agentId','lifeIndex','playerId','round','decisionAge','latencyMs','ttftMs','cachedTokens','routeKind','model','requestedModel','servedModel','finishReason','reasoningTokens','reasoningText','reasoning','partialThought','partialReply','partialTokens','partialTokensEstimated','set','startRound','endRound','outcome','roundsOut','heldRounds','returnWaitMs','interruptedBy','trigger','thinkWindow','thinkContext','callMs','completionTokens','promptTokens','nudge','repeatNudge','systemSha','trace','observation','content','reply','error','kind','toolCalls','traceValidationError']);
    if(a.systemSha){if(!prompts.has(a.systemSha))prompts.set(a.systemSha,new Set());prompts.get(a.systemSha).add(s);}
    if(ordinary){normal++;const accepted=markers.has(ref(a));if(accepted&&emitted.has(ref(a)))throw Error('Distinct ordinary responses share an accepted player and round');if(accepted)emitted.add(ref(a));await emit({type:'decision',...f,accepted,source:refs(s,name,line,sha)});}
    else await emit({type:'side',...f,source:refs(s,name,line,sha)});
  }
  const lives=new Map(), rememberLife=a=>{
    if(a.runId!==run)return;const last=lives.get(a.lifeId);
    if(!last||(a.updatedAt??0)>=(last.updatedAt??0))lives.set(a.lifeId,a);
  };const snap=path.join(research,'lives.snapshot.json');if(fs.existsSync(snap))for(const a of js(snap))rememberLife(a);
  for(const {raw} of lines(logs(research,'lives.journal'))){rememberLife(JSON.parse(raw));}
  // Link each life to the recorded draw and registration without copying request bodies.
  for(const stem of ['genomes','adapters'])for(const s of segments)for(const {raw,name,line} of lines(logs(s,stem))){
    const a=JSON.parse(raw);
    if(stem==='genomes' && a.runId!==run) throw Error('Unexpected genome run');
    const data=fields(a,stem==='genomes'
      ? ['t','lifeId','agentId','playerId','generation','traitSource','model','traits','kind','g','e','p','seed','founderIndex','motherLifeId','motherG','civ','params','fallback']
      : ['t','kind','lifeId','arm','pod','model','routeKind','coefficients','weights','scaling','identity','set','status']);
    if(stem==='adapters' && a.kind==='registered' && a.response)
      data.response=fields(a.response,['model','rank','coefficients','identity','weights','scaling','set']);
    await emit({type:stem==='genomes'?'genome':'adapter',...data,source:refs(s,name,line,digest(raw))});
  }
  for(const a of lives.values())await emit({type:'life',...fields(a,['lifeId','lineageId','generation','agentId','lifeIndex','playerId','name','bornGame','bornAt','ageAtDeath','diedAt','lostAt','deathReason','motherLifeId','motherPlayerId'])});
  for(const s of segments)for(const {raw} of lines(logs(s,'positions'))){const a=JSON.parse(raw);if(!Number.isFinite(a.t)||!Number.isInteger(a.turn)||!Number.isFinite(a.gameTime))continue;
    if(multi&&clocks.has(a.turn)){if(clocks.get(a.turn)!==a.gameTime)throw Error('Conflicting game times for one round');continue;}if(multi)clocks.set(a.turn,a.gameTime);
    await emit({type:'clock',t:a.t,turn:a.turn,gameTime:a.gameTime});}
  for(const s of segments)for(const {raw,name,line} of lines(logs(s,'events'))){const a=JSON.parse(raw);if((a.event??a.kind)==='thought')continue;
    const sha=digest(raw);if(multi){if(!Number.isSafeInteger(a.seq))throw Error('Missing world event sequence');if(events.has(a.seq)){if(events.get(a.seq)!==sha)throw Error('Conflicting world event sequence');continue;}events.set(a.seq,sha);}
    await emit({type:'worldEvent',event:a,source:refs(s,name,line,sha)});}
  for(const [sha,origins] of prompts){if(!/^[0-9a-f]{64}$/.test(sha))throw Error('Invalid recorded prompt hash');let body;
    for(const s of origins){const p=path.join(s,'prompts',sha+'.txt');if(fs.realpathSync(p)!==p||!fs.lstatSync(p).isFile())throw Error('Unexpected prompt file');body=fs.readFileSync(p);if(digest(body)!==sha)throw Error('Prompt digest mismatch');}
    await emit({type:'system',sha,content:body.toString('utf8')});}
  const current=js(path.join(research,'current-run.json'));if(current.runId!==run||current.eventsDir!==dir)throw Error('Writer changed during capture');
  if(emitted.size!==markers.size)throw Error('Accepted response missing from captured LLM journals');
  await emit({type:'ledger',accepted:markers.size,ordinary:normal,runId:run,round:js(path.join(research,'turn-state.json')).n,...(multi?{segments:segments.map(s=>path.basename(s))}:{})});
  const ended=once(process.stdout,'finish');zip.end();await ended;
})().catch(e=>{process.stderr.write(String(e));process.exit(1)});

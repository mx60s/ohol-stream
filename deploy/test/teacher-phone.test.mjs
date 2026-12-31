import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

async function startViewer(t, root, archive = '', lineage = '', env = {}) {
  const script = fileURLToPath(new URL('../study/teacher-phone.mjs', import.meta.url));
  const child = spawn(process.execPath, [script], {
    env:{...process.env, TEACHER_RUN_DIR:root, TEACHER_PHONE_PORT:'0', TEACHER_PHONE_HOST:'127.0.0.1', TEACHER_PHONE_TOKEN_FILE:'', TEACHER_PUBLIC_COLONIES:'', TEACHER_ARCHIVE_RUN_DIR:archive, TEACHER_LINEAGE_RUN_DIR:lineage, ...env},
    stdio:['ignore','pipe','inherit'],
  });
  t.after(async () => { const done=once(child,'exit'); child.kill(); await done; });
  const [line] = await once(child.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(line).match(/port (\d+)/)[1];
  const key = (await readFile(path.join(archive || root,'phone-token'),'utf8')).trim();
  const request = (route, options = {}) => fetch(base + route, options);
  return { key, request, base };
}

test('private phone reader shows real decisions and makes one durable stop without assistance from the game', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'teacher-phone-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const { key, request, base } = await startViewer(t, root);
  assert.equal((await request('/health')).status,200);
  assert.deepEqual(await (await request('/api/state')).json(),{ok:true});
  assert.equal((await request('/api/turns/agents')).status,401);
  assert.equal((await request('/pilot/stop',{method:'POST'})).status,401);
  const session = await request('/session',{method:'POST',headers:{Authorization:'Bearer ' + key,Origin:base}});
  assert.equal(session.status,200);
  const cookie = session.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly; Secure; SameSite=Strict/);
  const headers = {Cookie:cookie.split(';')[0]};
  const page = await (await request('/logs',{headers})).text();
  assert.match(page,/Stop run/);
  assert.match(page,/The world's answer/);
  const dir = path.join(root,'logs','fresh-colony-2026-12-11T20-01-02-003Z');
  await mkdir(dir);
  const fixture = [
    {t:10001,agentId:'a01',lifeIndex:1,playerId:1,round:1,trace:{turns:0,cuts:0},observation:'You are LINA, 14, the first of your family. Food: 6 of 10.',reply:'I can look for food.\n<tool_call>\n{"name": "look", "arguments": {}}\n</tool_call>'},
    {t:10002,agentId:'a01',lifeIndex:1,playerId:1,round:2,trace:{turns:1,cuts:0},observation:'A berry bush is nearby.\n\nHands: empty. Food: 5 of 10. Heat: cold.',reply:'I will eat the berry.\n<tool_call>\n{"name": "eat", "arguments": {"target":"berry"}}\n</tool_call>'},
  ];
  await writeFile(path.join(dir,'llm.jsonl'),fixture.map(JSON.stringify).join('\n')+'\n');
  const people = await (await request('/api/turns/agents',{headers})).json();
  assert.equal(people.agents[0].agent,'a01.1');
  const turns = await (await request('/api/turns?agent=a01.1&full=1',{headers})).json();
  assert.equal(turns.turns.length,2);
  const first = JSON.stringify(turns.turns[0]);
  for (const item of ['I can look for food.','look','A berry bush is nearby.']) assert.ok(first.includes(item),item);
  assert.equal((await request('/pilot/stop',{headers})).status,404);
  assert.equal((await request('/pilot/stop',{method:'POST',headers})).status,400);
  const stopHeaders = {...headers,'X-Confirm-Colony-Stop':'yes'};
  assert.equal((await request('/pilot/stop',{method:'POST',headers:{...stopHeaders,Origin:'https://elsewhere.example'}})).status,403);
  const stops = await Promise.all([1,2].map(() => request('/pilot/stop',{method:'POST',headers:stopHeaders})));
  for(const s of stops) assert.equal(s.status,200);
  const marker=JSON.parse(await readFile(path.join(root,'lifecycle','stop-request.json'),'utf8'));
  assert.equal(marker.source,'phone');
  assert.equal((await (await request('/pilot/status',{headers})).json()).phase,'stopping');
  await writeFile(path.join(root,'lifecycle','finished.json'),'{"reason":"phone"}');
  assert.equal((await (await request('/pilot/status',{headers})).json()).phase,'stopped');
  assert.equal((await request('/api/turns/'+turns.turns[0].seq,{headers})).status,200);
});


test('the longer run and its archive share an invitation while preserving separate logs, stop state and controls', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'teacher-collection-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const archive = path.join(root, 'dinner');
  const current = path.join(root, 'longer');
  const key = randomBytes(32).toString('base64url');
  const runName = 'same-world-2026-12-11T20-01-02-003Z';
  for (const [folder, agent, round, maxRounds] of [[archive, 'a01', 300, 300], [current, 'a02', 312, 1700]]) {
    await mkdir(path.join(folder,'lifecycle'), {recursive:true});
    const logs = path.join(folder,'logs');
    await mkdir(path.join(logs,'research'), {recursive:true});
    await mkdir(path.join(logs,runName));
    await writeFile(path.join(logs,'research','turn-state.json'), JSON.stringify({n:round}));
    await writeFile(path.join(folder,'lifecycle','started.json'), JSON.stringify({maxRounds}));
    const decision = {agentId:agent,lifeIndex:1,playerId:10,t:300,round,trace:{turns:0,cuts:0},observation:'You are Lina, 14.',
      reply:'Look around.\n<tool_call>\n{"name":"look","arguments":{}}\n</tool_call>'};
    await writeFile(path.join(logs,runName,'llm.jsonl'),JSON.stringify(decision)+'\n');
  }
  await writeFile(path.join(archive,'lifecycle','finished.json'),'{"reason":"round-limit"}');
  await writeFile(path.join(archive,'phone-token'),key);
  const lineage = path.join(root,'previous');
  await mkdir(path.join(lineage,'lifecycle'), {recursive:true});
  await writeFile(path.join(lineage,'lifecycle','finished.json'),'{"reason":"owner-stop"}');
  await writeFile(path.join(current,'lifecycle','started.json'),JSON.stringify({collectionId:'matched',runIdPrefix:'matched-game',maxRounds:1700}));
  const { request } = await startViewer(t, current, archive, lineage);
  const oldSession = createHmac('sha256',key).update('teacher-phone-session-v1\0'+archive).digest('base64url');
  const headers = {Cookie:'pilot_dinner_session='+oldSession};
  const post = {method:'POST',headers:{...headers,'X-Confirm-Colony-Stop':'yes'}};
  const old = await (await request('/pilot/status?colony=dinner',{headers})).json();
  const fresh = await (await request('/pilot/status?colony=current',{headers})).json();
  assert.deepEqual([old.phase,old.round,old.maxRounds,old.reason],['stopped',300,300,'round-limit']);
  assert.deepEqual([fresh.phase,fresh.round,fresh.maxRounds],['running',312,1700]);
  assert.deepEqual([fresh.collectionId,fresh.runIdPrefix],['matched','matched-game']);
  const previous = await (await request('/pilot/status?colony=lineage',{headers})).json();
  assert.deepEqual([previous.phase,previous.reason,previous.collectionId],['stopped','owner-stop','previous']);
  const page = await (await request('/logs',{headers})).text();
  assert.match(page,/data-dinner-archive="true"/);
  assert.match(page,/Original 300 rounds/);
  assert.match(page,/Previous continuation/);
  for (const [suffix,agent] of [['','a01'], ['?colony=dinner','a01'], ['?colony=current','a02']]) {
    const rows = await (await request('/api/turns/agents'+suffix,{headers})).json();
    assert.deepEqual(rows.agents.map(r => r.agentId),[agent]);
  }
  assert.equal((await request('/pilot/stop?colony=unknown',post)).status,404);
  assert.equal((await request('/pilot/stop?colony=dinner',post)).status,409);
  assert.equal((await request('/pilot/stop?colony=lineage',post)).status,409);
  assert.equal((await request('/pilot/stop',post)).status,409);
  await assert.rejects(readFile(path.join(current,'lifecycle','stop-request.json')), {code:'ENOENT'});
  assert.equal((await request('/pilot/stop?colony=current',post)).status,200);
  assert.equal(JSON.parse(await readFile(path.join(current,'lifecycle','stop-request.json'),'utf8')).source,'phone');
  await assert.rejects(readFile(path.join(archive,'lifecycle','stop-request.json')), {code:'ENOENT'});
});


test('overnight links stay pinned to their colony and archived pages cannot stop a later pilot',async t=>{
  const base=await mkdtemp(path.join(os.tmpdir(),'night-colony-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const names=['dinner','lineage','pilot-qwen397b-teacher-matched-20261211','pilot-qwen397b-teacher-sentence-20261212',
    'pilot-qwen397b-teacher-sentence-20261212-attempt-2','pilot-qwen32b-adapter-sentence-20261212',
    'pilot-qwen32b-adapter-sentence-20261212-attempt-2','pilot-qwen32b-adapter-sentence-20261212-attempt-3'];
  const [dinner,lineage,matched,teacher,retry,firstStudent,hungerStudent,student]=names.map(n=>path.join(base,n));
  for(const dir of [dinner,lineage,matched,teacher,retry,firstStudent,hungerStudent]) {
    await mkdir(path.join(dir,'lifecycle'),{recursive:true});
    await writeFile(path.join(dir,'lifecycle/finished.json'),JSON.stringify({reason:'owner-stop'}));
  }
  const key=randomBytes(32).toString('base64url'); await writeFile(path.join(dinner,'phone-token'),key);
  const {request}=await startViewer(t,student,dinner,lineage,{PILOT_COLLECTION:'sentence-student',PILOT_ATTEMPT:'3'});
  assert.equal((await request('/logs?colony=sentence-student-3')).status,401);
  const deadline='2026-12-12T22:30:00.000Z';
  await writeFile(path.join(student,'lifecycle/started.json'),JSON.stringify({deadline,maxRounds:0}));
  const auth=await request('/session',{method:'POST',headers:{Authorization:'Bearer '+key}});
  const headers={Cookie:auth.headers.get('set-cookie').split(';')[0],'X-Confirm-Colony-Stop':'yes'};
  const page=await (await request('/logs?colony=sentence-student-3',{headers})).text();
  assert.match(page,/data-current-key="sentence-student-3"/);
  assert.match(page,/<option value="sentence-student-2">32B student · hunger assistance · run 2<\/option>/);
  assert.match(page,/<option value="sentence-student-3">32B student · hunger and crafting help<\/option>/);
  for(const [key,dir] of [['matched',matched],['sentence-teacher-1',teacher],['sentence-teacher-2',retry],['sentence-student-1',firstStudent],['sentence-student-2',hungerStudent],['sentence-student-3',student],['current',student]]) {
    const status=await (await request('/pilot/status?colony='+key,{headers})).json();assert.equal(status.collectionId,path.basename(dir));
    if(key==='sentence-student-3') assert.deepEqual([status.phase,status.deadline,status.maxRounds],['running',deadline,0]);
    else assert.equal((await request('/pilot/stop?colony='+key,{method:'POST',headers})).status,409);
  }
  const entry=await (await request('/')).text();assert.match(entry,/"397b-matched":"matched"/);
  assert.equal((await request('/pilot/stop?colony=sentence-student-3',{method:'POST',headers})).status,200);
  await assert.rejects(readFile(path.join(firstStudent,'lifecycle/stop-request.json')),{code:'ENOENT'});
  await assert.rejects(readFile(path.join(hungerStudent,'lifecycle/stop-request.json')),{code:'ENOENT'});
});

for (const [current,ids,variant] of [[9,[4,5,7,9],'baseline'],[10,[6,8,10],'persona'],
    [11,[4,5,7,9,11],'baseline'],[12,[4,5,7,9,11,12],'baseline'],[13,[4,5,7,9,11,12,13],'baseline'],
    [14,[4,5,7,9,11,12,13,14],'baseline']]) {
  test('archives keep separate logs and owner-only Stop on current attempt '+current, async t=>{
    const root=await mkdtemp(path.join(os.tmpdir(),'pilot-phone-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const attempt=n=>path.join(root,'pilot-qwen32b-adapter-sentence-20261212-attempt-'+n);
    const published=variant==='persona';
    for (const n of ids) {
      await mkdir(path.join(attempt(n),'lifecycle'),{recursive:true});
      const studentSettings=published?{MIXED_P053_B_SHA256:'f'.repeat(64)}:{};
      await writeFile(path.join(attempt(n),'lifecycle','started.json'),JSON.stringify({studentSettings}));
      if (n!==current) await writeFile(path.join(attempt(n),'lifecycle','finished.json'),'{"reason":"owner-stop"}');
      const log=path.join(attempt(n),'logs',path.basename(attempt(n))+'-r1-2026-12-12T01-02-03-004Z');
      await mkdir(log,{recursive:true});
      await writeFile(path.join(log,'llm.jsonl'),JSON.stringify({t:n,round:n,agentId:'a01',lifeIndex:1,playerId:1,
        trace:{turns:1},observation:'World '+n,reply:'I can plan.'})+'\n');
    }
    const {request,key}=await startViewer(t,attempt(current),'','',{
      PILOT_COLLECTION:'sentence-student',PILOT_ATTEMPT:String(current),PILOT_VARIANT:variant,
      TEACHER_PUBLIC_COLONIES:published?'sentence-student-6,sentence-student-8,sentence-student-10':''
    });
    const session=await request('/session',{method:'POST',headers:{Authorization:'Bearer '+key}});
    const headers={'X-Confirm-Colony-Stop':'yes',Cookie:session.headers.get('set-cookie').split(';')[0]};
    const ownerPage=await (await request('/logs?colony=sentence-student-'+current,{headers})).text();
    assert.ok(ownerPage.includes('data-current-key="sentence-student-'+current+'"'));
    assert.match(ownerPage,/id="stop-pilot"/);
    for (const id of ['1','09','010','100','14','15',published?'9':'10'])
      assert.equal((await request('/logs?colony=sentence-student-'+id)).status,401);
    for (const n of ids) {
      const query='?colony=sentence-student-'+n;
      const page=await request('/logs'+query);
      assert.equal(page.status,published?200:401);
      if (published) {
        const html=await page.text();
        assert.match(html,/data-read-only="true"/);
        assert.doesNotMatch(html,/Stop run/);
      } else {
        assert.equal((await request('/api/turns/0'+query)).status,401);
      }
      const access=published?{}:{headers};
      assert.equal((await (await request('/pilot/status'+query,access)).json()).phase,n===current?'running':'stopped');
      const turn=await (await request('/api/turns/0'+query,access)).json();
      assert.equal(turn.trace.told,'World '+n);
      assert.equal((await request('/pilot/stop'+query,{method:'POST'})).status,401);
      assert.equal((await request('/pilot/stop'+query,{method:'POST',headers})).status,n===current?200:409);
      const marker=readFile(path.join(attempt(n),'lifecycle','stop-request.json'),'utf8');
      if (n===current) assert.equal(JSON.parse(await marker).runIdPrefix,path.basename(attempt(n)));
      else await assert.rejects(marker,{code:'ENOENT'});
    }
  });
}

test('only explicitly published attempts have a public read-only viewer, without private prompts or diagnostics', async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'public-phone-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const attempt=n=>path.join(root,'pilot-qwen32b-adapter-sentence-20261212-attempt-'+n);
  for (const n of [5,6,7]) await mkdir(path.join(attempt(n),'lifecycle'),{recursive:true});
  const {request,key}=await startViewer(t,attempt(7),'','',{
    PILOT_COLLECTION:'sentence-student',PILOT_ATTEMPT:'7',
    TEACHER_PUBLIC_COLONIES:'sentence-student-6, sentence-student-7,current,397b-matched,dinner,*'
  });
  const query='?colony=sentence-student-7';
  const dir=path.join(attempt(7),'logs','public-r1-2026-12-12T01-02-03-004Z');
  await mkdir(path.join(dir,'prompts'),{recursive:true});
  const systemSha='a'.repeat(64);
  await writeFile(path.join(dir,'prompts',systemSha+'.txt'),'PRIVATE system');
  const base={agentId:'a01',lifeIndex:1,playerId:1,systemSha,requestedModel:'PRIVATE model',
    request:{tools:[{name:'PRIVATE schema'}]},messages:[{role:'user',content:'PRIVATE history'}]};
  const records=[
    {t:10,round:1,trace:{turns:1},observation:'A berry is nearby.',reply:'I can plan.\n<tool_call>\n{"name":"think","arguments":{}}\n</tool_call>'},
    {t:11,kind:'think',startRound:1,outcome:'kept',reasoning:'Think about berries.',set:{thought:'Find food.'},
      observation:'PRIVATE deliberation prompt',error:'PRIVATE think failure',reply:'{"thought":"Find food."}'},
    {t:12,round:2,trace:{turns:2},observation:'You finished thinking.',reply:'I will look.\n<tool_call>\n{"name":"look","arguments":{}}\n</tool_call>'},
    {t:13,round:3,error:'PRIVATE transport failure'},
    {t:14,round:4,held:'PRIVATE infrastructure'},
  ];
  await writeFile(path.join(dir,'llm.jsonl'),records.map(r=>JSON.stringify({...base,...r})).join('\n')+'\n');
  await writeFile(path.join(dir,'events.jsonl'),[
    {kind:'say',text:'Hello',data:{heardBy:['a02'],route:'PRIVATE route'}},
    {kind:'system',text:'PRIVATE debug'}
  ].map(e=>JSON.stringify({...e,t:10,agentId:'a01',playerId:1})).join('\n')+'\n');
  const page=await (await request('/logs'+query)).text();
  assert.match(page,/data-read-only="true"/);
  assert.match(page,/value="sentence-student-6"/);
  assert.doesNotMatch(page,/sentence-student-5|id="stop-pilot"|Stop run/);
  assert.equal((await request('/logs?colony=sentence-student-6')).status,200);
  for(const suffix of ['', '?colony=current','?colony=397b-matched','?colony=dinner','?colony=sentence-student-5',
      query+'&colony=sentence-student-5', '?colony=sentence-student-5&colony=sentence-student-7',query+'&colony=sentence-student-7'])
    for (const p of ['/logs','/pilot/status','/api/turns/agents','/api/turns','/api/turns/0'])
      assert.equal((await request(p+suffix)).status,401,p+suffix);
  for (const p of ['/api/turns/0'+query+'&conversation=1','/api/turns'+query+'&full=1','/api/turns/other'+query,'/pilot/stop'+query])
    assert.equal((await request(p)).status,401,p);
  assert.equal((await request('/api/turns/agents'+query+'&run=another')).status,404);
  const read=async path=>{
    const r=await request(path);
    assert.equal(r.status,200,path);
    const obj=await r.json();
    assert.doesNotMatch(JSON.stringify(obj),/PRIVATE|systemSha|requestedModel|promptTokens|cachedTokens|messages|deadline/);
    return obj;
  };
  assert.deepEqual(Object.keys(await read('/pilot/status'+query)).sort(),['maxRounds','phase','round']);
  assert.equal((await read('/api/turns/agents'+query)).agents[0].agent,'a01.1');
  const list=await read('/api/turns'+query+'&agent=a01.1&background=1&limit=2000');
  assert.equal(list.turns.length,records.length);
  const turns=await Promise.all(list.turns.map(s=>read('/api/turns/'+s.seq+query)));
  assert.equal(turns[0].trace.told,'A berry is nearby.');
  assert.equal(turns[0].trace.answer,'You finished thinking.');
  assert.equal(turns[0].trace.call.name,'think');
  assert.equal(turns[0].notebook.reasoning,'Think about berries.');
  assert.equal(turns[1].notebook.thought,'Find food.');
  assert.deepEqual(turns[0].events,[{kind:'say',text:'Hello',data:{heardBy:['a02']}}]);
  const post={method:'POST',headers:{'X-Confirm-Colony-Stop':'yes'}};
  assert.equal((await request('/pilot/stop'+query,post)).status,401);
  await assert.rejects(readFile(path.join(attempt(7),'lifecycle','stop-request.json')),{code:'ENOENT'});
  const session=await request('/session',{method:'POST',headers:{Authorization:'Bearer '+key}});
  const headers={...post.headers,Cookie:session.headers.get('set-cookie').split(';')[0]};
  assert.match(await (await request('/logs'+query,{headers})).text(),/Stop run/);
  const owner=await (await request('/api/turns/0'+query+'&conversation=1',{headers})).json();
  assert.equal(owner.system.text,'PRIVATE system');
  assert.equal(owner.messages[0].content,'PRIVATE history');
  assert.equal((await request('/pilot/stop?colony=sentence-student-6',{...post,headers})).status,409);
  assert.equal((await request('/pilot/stop'+query+'&colony=sentence-student-6',{...post,headers})).status,400);
  assert.equal((await request('/pilot/stop'+query,{...post,headers})).status,200);
});

test('reader shows the selected life’s expressed personality only for real adapter lives', async (t) => {
  const {fileLives, TurnLog} = await import('../study/teacher-phone-reader.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'persona-log-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const runId='persona-test';
  await mkdir(path.join(root, 'research'));
  await mkdir(path.join(root,runId+'-2026-12-11T20-01-02-003Z'));
  const scores={O:0.45,C:-1,E:0,A:0.4,N:1};
  const life=(i,over={})=>({runId,agentId:'a01',lifeId:runId+':'+i,lifeIndex:i,playerId:i,
    traitSource:'adapter',traits:{...scores,other:22},genome:{g:[9],seed:12},...over});
  const rows=[life(1),life(2,{traits:{...scores,O:-0.3}}),life(3,{traitSource:'mock'}),
    life(4,{traits:{O:1}}),life(5,{genome:{fallback:true}}),life(6,{traits:{...scores,N:1.1}})];
  await writeFile(path.join(root,'research','lives.snapshot.json'),JSON.stringify(rows));
  const log=new TurnLog(root,fileLives(root));
  const agents=log.agents(runId).agents.sort((a,b)=>a.lifeIndex-b.lifeIndex);
  assert.equal(agents.length,6);
  assert.deepEqual(agents[0].personality,scores);
  assert.deepEqual(agents[1].personality,{...scores,O:-0.3});
  for (const a of agents.slice(2)) assert.ok(!('personality' in a));
  for (const a of agents) assert.ok(!('genome' in a) && !('traits' in a));
});

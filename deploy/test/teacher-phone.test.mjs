import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('private phone reader shows real decisions and makes one durable stop without assistance from the game', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'teacher-phone-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const script = fileURLToPath(new URL('../study/teacher-phone.mjs', import.meta.url));
  const child = spawn(process.execPath, [script], {
    env:{...process.env, TEACHER_RUN_DIR:root, TEACHER_PHONE_PORT:'0', TEACHER_PHONE_HOST:'127.0.0.1', TEACHER_PHONE_TOKEN_FILE:''},
    stdio:['ignore','pipe','inherit'],
  });
  t.after(async () => { const done=once(child,'exit'); child.kill(); await done; });
  const [line] = await once(child.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(line).match(/port (\d+)/)[1];
  const key = (await readFile(path.join(root,'phone-token'),'utf8')).trim();
  const request = (route, options = {}) => fetch(base + route, options);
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

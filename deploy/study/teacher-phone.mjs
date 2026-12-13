import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { TurnLog, fileLives, handleTurnsApi } from './teacher-phone-reader.mjs';
import { nightColony } from './teacher-night-colony.mjs';

const dir = process.env.TEACHER_RUN_DIR;
if (!dir || !path.isAbsolute(dir)) throw new Error('TEACHER_RUN_DIR must name the absolute run directory');
const archive = process.env.TEACHER_ARCHIVE_RUN_DIR;
const lineage = process.env.TEACHER_LINEAGE_RUN_DIR;
const dirs = [dir, archive, lineage].filter(Boolean);
if (dirs.some(d => !path.isAbsolute(d)) || new Set(dirs.map(d => path.resolve(d))).size !== dirs.length || (lineage && !archive))
  throw new Error('Each collection must have a separate absolute directory, with the original archive retained');
function collection(root) {
  const logDir = path.join(root, 'logs');
  return { key: path.basename(root), lifecycle: path.join(root, 'lifecycle'), logDir,
    reader: new TurnLog(logDir, fileLives(logDir), { chunkBytes: 8 * 1024 * 1024, minRefreshMs: 1000 }) };
}
const current = collection(dir);
const dinner = archive ? collection(archive) : null;
const previous = lineage ? collection(lineage) : null;
const night = nightColony(process.env.PILOT_COLLECTION, process.env.PILOT_ATTEMPT || '1',process.env.PILOT_VARIANT);
const currentKey = night ? night.key + '-' + night.attempt : 'current';
const choices = new Map([[currentKey,{state:current,label:night?.name || (lineage ? 'Matched teacher' : 'Longer run')}]]);
const invitations = {'397b-collection':lineage ? 'lineage' : currentKey,'397b-matched':night ? 'matched' : currentKey};
if (night) {
  if (path.basename(dir)!==night.runId) throw Error('Current invitation and active world differ');
  const parent=path.dirname(dir);
  const roots=new Set((await readdir(parent,{withFileTypes:true})).filter(d=>d.isDirectory()).map(d=>d.name));
  for (const key of ['sentence-student','sentence-teacher']) {
    const first=nightColony(key);
    for (const name of roots) {
      const attempt=name===first.id ? '1' : (new RegExp('^'+first.id+'-attempt-([1-9]\\d?)$')).exec(name)?.[1];
      if (!attempt) continue;
      const previousKey=key+'-'+attempt;
      if (previousKey===currentKey) continue;
      const state = collection(path.join(parent,name));
      const receipt = await jsonFile(path.join(state.lifecycle,'started.json'));
      const variant = receipt?.studentSettings?.MIXED_P053_B_SHA256 ? 'persona' : 'baseline';
      choices.set(previousKey,{state,label:nightColony(key,attempt,variant).name+' · run '+attempt});
    }
  }
  const firstMatched='pilot-qwen397b-teacher-matched-20261211';
  if (roots.has(firstMatched)) choices.set('matched',{state:collection(path.join(parent,firstMatched)),label:'Previous matched teacher'});
}
if (previous) choices.set('lineage',{state:previous,label:'Previous continuation'});
if (dinner) choices.set('dinner',{state:dinner,label:'Original 300 rounds'});
await mkdir(current.lifecycle, { recursive: true });
await mkdir(current.logDir, { recursive: true });
const capFile = process.env.TEACHER_PHONE_TOKEN_FILE || path.join(archive || dir, 'phone-token');
if (!process.env.TEACHER_PHONE_TOKEN_FILE && !archive) {
  try {
    await writeFile(capFile, randomBytes(32).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
}
const cap = (await readFile(capFile, 'utf8')).trim();
if (!/^[A-Za-z0-9_-]{43,128}$/.test(cap)) throw new Error('The phone access credential must be a high-entropy base64url value');
const cookie = 'pilot_dinner_session';
const session = createHmac('sha256', cap).update('teacher-phone-session-v1\0' + (archive || dir)).digest('base64url');
const hash = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(hash(a), hash(b));
const template = await readFile(new URL('./teacher-phone-reader.html', import.meta.url), 'utf8');
// Pin public links to named attempts. The rolling "current" selector and invitation
// aliases must never publish a later colony when the same site is reused.
const published = new Set((process.env.TEACHER_PUBLIC_COLONIES || '').split(',').map(k=>k.trim())
  .filter(k=>/^sentence-(student|teacher)-[1-9]\d?$/.test(k) && choices.has(k)));
function readerPage(publicOnly) {
  const options = [...choices].filter(([key])=>!publicOnly || published.has(key))
    .map(([key,c])=>'<option value="'+key+'">'+c.label+'</option>').join('');
  const page = template.replace('data-dinner-archive="false"', publicOnly
    ? 'data-dinner-archive="true" data-read-only="true"'
    : 'data-dinner-archive="'+Boolean(archive)+'" data-current-key="'+currentKey+'"')
    .replace(/<option value="current">Longer run<\/option>\s*<option value="dinner">Original 300 rounds<\/option>/,options)
    .replaceAll('397B colony',night ? 'Colony pilot' : '397B colony');
  return publicOnly ? page.replace('<button type="button" id="stop-pilot">Stop run</button>', '') : page;
}
const html = readerPage(false);
const publicHtml = readerPage(true);

function publicRead(url, key) {
  if (!published.has(key)) return false;
  const p = url.pathname;
  if (p !== '/logs' && p !== '/pilot/status' && !/^\/api\/turns(?:\/(?:agents|\d{1,12}))?$/.test(p)) return false;
  const allowed = p === '/api/turns' ? ['colony','run','agent','after','limit','background'] : ['colony','run'];
  return [...url.searchParams.keys()].every(k=>allowed.includes(k) && url.searchParams.getAll(k).length === 1);
}

// Build a separate view of the indexed rows. Never send arbitrary event data,
// error strings, model inputs, system prompts or routing metadata to public readers.
function pick(row, keys) {
  return Object.fromEntries(keys.map(k=>[k,row[k]]));
}
function publicSummary(row) {
  const summary = pick(row,['seq','t','agent','kind','round','n','age','action','thought','say','marks','format','thinkingSeq','thinkingForSeq']);
  if (['decision','think','note'].includes(row.kind) && !row.marks.includes('invalid')) summary.result = row.result;
  return summary;
}
function publicTurn(row) {
  if (!row) return null;
  const turn = publicSummary(row);
  if (['decision','think','note'].includes(row.kind)) {
    turn.reply = row.reply;
    turn.reasoning = row.reasoning;
  }
  if (row.trace) turn.trace = row.kind === 'decision' ? pick(row.trace,['call','callError','firstReply','told','answer']) : {};
  if (row.notebook) turn.notebook = pick(row.notebook,[
    'outcome','thought','goal','requestedGoal','goalUnchanged','reasoning','partialReasoning','rawReply','partialReply','memories'
  ]);
  turn.events = row.events.filter(e=>['action','say','death'].includes(e.kind)).map(e=>{
    const event = pick(e,['kind','text']);
    if (e.kind === 'say' && Array.isArray(e.data?.heardBy)) event.data = {heardBy:e.data.heardBy.filter(id=>typeof id==='string')};
    return event;
  });
  return turn;
}
function publicReader(reader) {
  return {
    runs:()=>reader.runs(),
    refresh:run=>reader.refresh(run),
    agents(run) {
      const data = reader.agents(run);
      return {...pick(data,['run','runs','lastT']),agents:data.agents.map(a=>pick(a,[
        'agent','agentId','playerId','lifeIndex','name','family','motherName','alive','age','turns','firstT','lastT','personality',
        'lifeId','female','generation','flower','flowerHex','bornAt','diedAt','lostAt','ageAtDeath','deathReason'
      ]))};
    },
    list(query) {
      const data = reader.list(query);
      return {...data,entries:data.entries.map(publicSummary)};
    },
    one:(seq,run)=>publicTurn(reader.one(seq,run))
  };
}
const entryTitle = night ? 'Colony pilot' : '397B colony';
const entry = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${entryTitle}</title><style>html{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;max-width:38em;margin:15vh auto;padding:0 22px}h1{font-size:1.5em}</style><h1>${entryTitle}</h1><p id="message">Opening the private turn log…</p><script>
(async () => {
  const key = location.hash.slice(1);
  const message = document.getElementById('message');
  try {
    if (key) {
      const res = await fetch('/session', {method:'POST', headers:{authorization:'Bearer '+key}});
      if (!res.ok) throw Error('This access link was not accepted. Open the full link from your chat.');
    } else if (!(await fetch('/pilot/status', {cache:'no-store'})).ok) {
      throw Error('Open the private link from your chat to review this colony.');
    }
    const selected = new URLSearchParams(location.search).get('colony');
    const aliases = ${JSON.stringify(invitations)};
    const choices = ${JSON.stringify([...choices.keys()])};
    const keyToOpen = aliases[selected] || (choices.includes(selected) ? selected : '${currentKey}');
    location.replace('/logs?colony=' + encodeURIComponent(keyToOpen));
  } catch (e) {message.textContent=e.message;}
})();
</script></html>`;

async function jsonFile(name) {
  try { return JSON.parse(await readFile(name, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return null; throw e; }
}
async function runStatus({ key, lifecycle, logDir }) {
  const [start, terminal, finished, stop, clock, ready] = await Promise.all([
    jsonFile(path.join(lifecycle, 'started.json')), jsonFile(path.join(lifecycle, 'terminal.json')),
    jsonFile(path.join(lifecycle, 'finished.json')), jsonFile(path.join(lifecycle, 'stop-request.json')),
    jsonFile(path.join(logDir, 'research', 'turn-state.json')),
    jsonFile(path.join(lifecycle, 'ready.json')),
  ]);
  const phase = finished ? 'stopped' : terminal || stop ? 'stopping' : start ? 'running' : 'starting';
  const identity = start || terminal || ready || {};
  return { phase, collectionId: identity.collectionId || key, runIdPrefix: identity.runIdPrefix || key,
    round: Number.isInteger(clock?.n) ? clock.n : null, maxRounds: start?.maxRounds ?? null,
    deadline: start?.deadline ?? null, reason: terminal?.reason ?? finished?.reason ?? null };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  function send(status, body, mime = 'application/json; charset=utf-8') {
    res.writeHead(status, { 'Content-Type': mime });
    res.end(typeof body === 'object' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
  }
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname;
    if (req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host) return send(403, {error:'Different origin'});
    }
    if (req.method === 'GET' && (p === '/health' || p === '/api/state')) return send(200, {ok:true});
    if (req.method === 'GET' && p === '/') return send(200, entry, 'text/html; charset=utf-8');
    if (req.method === 'POST' && p === '/session') {
      const bearer = req.headers.authorization || '';
      if (!same(bearer, 'Bearer ' + cap)) return send(401, {error:'Private access required'});
      res.setHeader('Set-Cookie', cookie + '=' + session + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400');
      return send(200, {ok:true});
    }
    const supplied = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(cookie + '='));
    const owner = same(supplied || '', cookie + '=' + session);
    const key = url.searchParams.get('colony');
    if (!owner && !(req.method === 'GET' && publicRead(url, key))) return send(401, {error:'Open the private link from your chat'});
    if (url.searchParams.getAll('colony').length > 1) return send(400, {error:'Choose one colony'});
    // A browser still running the old dinner page polls without a selector. Keep its reads on dinner.
    // New pages always specify the collection, even when its internal game run ID matches the archive.
    const selected = key === 'current' ? current : key == null ? (dinner || current) : choices.get(key)?.state;
    if (!selected) return send(404, {error:'Unknown colony'});
    if (req.method === 'GET' && p === '/logs') return send(200, owner ? html : publicHtml, 'text/html; charset=utf-8');
    if (req.method === 'GET' && p === '/pilot/status') {
      const status = await runStatus(selected);
      return send(200, owner ? status : pick(status,['phase','round','maxRounds']));
    }
    if (req.method === 'GET' && handleTurnsApi(url, res, () => owner ? selected.reader : publicReader(selected.reader))) return;
    if (owner && req.method === 'POST' && p === '/pilot/stop') {
      if (selected !== current || (night && key!==currentKey)) return send(409, {error:'Only the current run can be stopped'});
      if (req.headers['x-confirm-colony-stop'] !== 'yes') return send(400, {error:'Confirm this stop in the viewer'});
      const state = await runStatus(current);
      if (state.phase !== 'stopping' && state.phase !== 'stopped') {
        try {
          await writeFile(path.join(current.lifecycle,'stop-request.json'), JSON.stringify({
            at:new Date().toISOString(), source:'phone', reason:'Owner stopped this colony from the phone viewer',
            runIdPrefix:path.basename(dir)
          }) + '\n', { flag:'wx', mode:0o600 });
        } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
      return send(200, await runStatus(current));
    }
    return send(404, {error:'Not found'});
  } catch (e) {
    console.error('Phone request failed:', e.code || e.name);
    if (!res.headersSent) send(500, {error:'Unable to read this run right now'});
    else res.end();
  }
});
const port = Number(process.env.TEACHER_PHONE_PORT || 8787);
server.listen(port, process.env.TEACHER_PHONE_HOST || '0.0.0.0', () => {
  console.log('Teacher phone viewer listening on port ' + server.address().port);
});

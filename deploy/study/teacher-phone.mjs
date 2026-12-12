import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TurnLog, fileLives, handleTurnsApi } from './teacher-phone-reader.mjs';

const dir = process.env.TEACHER_RUN_DIR;
if (!dir || !path.isAbsolute(dir)) throw new Error('TEACHER_RUN_DIR must name the absolute run directory');
const lifecycle = path.join(dir, 'lifecycle');
await mkdir(lifecycle, { recursive: true });
const logDir = path.join(dir, 'logs');
await mkdir(logDir, { recursive: true });
const capFile = process.env.TEACHER_PHONE_TOKEN_FILE || path.join(dir, 'phone-token');
if (!process.env.TEACHER_PHONE_TOKEN_FILE) {
  try {
    await writeFile(capFile, randomBytes(32).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
}
const cap = (await readFile(capFile, 'utf8')).trim();
if (!/^[A-Za-z0-9_-]{43,128}$/.test(cap)) throw new Error('The phone access credential must be a high-entropy base64url value');
const cookie = 'pilot_dinner_session';
const session = createHmac('sha256', cap).update('teacher-phone-session-v1\0' + dir).digest('base64url');
const hash = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(hash(a), hash(b));
const reader = new TurnLog(logDir, fileLives(logDir), { chunkBytes: 8 * 1024 * 1024, minRefreshMs: 1000 });
const html = await readFile(new URL('./teacher-phone-reader.html', import.meta.url));
const entry = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>397B colony</title><style>html{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;max-width:38em;margin:15vh auto;padding:0 22px}h1{font-size:1.5em}</style><h1>397B colony</h1><p id="message">Opening the private turn log…</p><script>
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
    location.replace('/logs');
  } catch (e) {message.textContent=e.message;}
})();
</script></html>`;

async function jsonFile(name) {
  try { return JSON.parse(await readFile(name, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return null; throw e; }
}
async function runStatus() {
  const [start, terminal, finished, stop, clock] = await Promise.all([
    jsonFile(path.join(lifecycle, 'started.json')), jsonFile(path.join(lifecycle, 'terminal.json')),
    jsonFile(path.join(lifecycle, 'finished.json')), jsonFile(path.join(lifecycle, 'stop-request.json')),
    jsonFile(path.join(logDir, 'research', 'turn-state.json')),
  ]);
  const phase = finished ? 'stopped' : terminal || stop ? 'stopping' : start ? 'running' : 'starting';
  return { phase, round: Number.isInteger(clock?.n) ? clock.n : null, maxRounds: start?.maxRounds ?? null,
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
    if (!same(supplied || '', cookie + '=' + session)) return send(401, {error:'Open the private link from your chat'});
    if (req.method === 'GET' && p === '/logs') return send(200, html, 'text/html; charset=utf-8');
    if (req.method === 'GET' && p === '/pilot/status') return send(200, await runStatus());
    if (req.method === 'GET' && handleTurnsApi(url, res, () => reader)) return;
    if (req.method === 'POST' && p === '/pilot/stop') {
      if (req.headers['x-confirm-colony-stop'] !== 'yes') return send(400, {error:'Confirm this stop in the viewer'});
      const state = await runStatus();
      if (state.phase !== 'stopping' && state.phase !== 'stopped') {
        try {
          await writeFile(path.join(lifecycle,'stop-request.json'), JSON.stringify({
            at:new Date().toISOString(), source:'phone', reason:'Owner stopped this colony from the phone viewer',
            runIdPrefix:path.basename(dir)
          }) + '\n', { flag:'wx', mode:0o600 });
        } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
      return send(200, await runStatus());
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

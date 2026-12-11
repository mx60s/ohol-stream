#!/usr/bin/env node
// Run one approved game on the dedicated Fly pilot. The gate and its clock live on the Fly machine.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const study = fileURLToPath(new URL('.', import.meta.url));
const overlay = Object.fromEntries(fs.readFileSync(`${study}/pilot-repeat.env`, 'utf8').split('\n')
  .filter(line => /^[A-Z][A-Z0-9_]*=/.test(line)).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
const prefix = overlay.RUN_ID, folder = overlay.DATA_DIR, life = `${folder}/lifecycle`;
const app = 'artificial-selection-pilot', machine = '83d492c7de0398';
export const cutoff = Date.parse('2026-12-11T23:35:00Z');
export const stopAt = started => Math.min(started + 100 * 60_000, cutoff);
export const expectedRun = id => typeof id === 'string' && id.startsWith(`${prefix}-r1-`);
const iso = ms => new Date(ms ?? Date.now()).toISOString();
const read = path => fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')) : null;
const record = () => read(`${overlay.LOG_DIR}/research/current-run.json`);
function receipt(name, row, exclusive = false) {
  const path = `${life}/${name}.json`, tmp = `${path}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(row, null, 2) + '\n', { mode: 0o600 });
  try { if (exclusive) fs.linkSync(tmp, path); else fs.renameSync(tmp, path); }
  finally { fs.rmSync(tmp, { force: true }); }
}
function identity() {
  if (process.env.FLY_APP_NAME !== app || process.env.FLY_MACHINE_ID !== machine || folder !== `/data/${prefix}`)
    throw Error('wrong Fly app, machine or volume directory');
  const commit = fs.readFileSync('/app/STUDY_COMMIT', 'utf8').trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw Error('missing immutable image commit');
  return { app, machine, prefix, commit, endpoint: overlay.LLM_BASE_URL, model: overlay.LLM_MODEL,
    sideModel: overlay.LLM_SIDE_MODEL, traceRepeatGuard: overlay.TRACE_REPEAT_GUARD, maxWorldTurns: Number(overlay.MAX_WORLD_TURNS) };
}
async function release(id, commit, pod) {
  if (commit !== id.commit || `https://${pod}-8000.proxy.runpod.net/v1` !== id.endpoint) throw Error('expected commit or pod mismatch');
  const ready = read(`${life}/ready.json`);
  if (ready?.commit !== commit || read(`${life}/started.json`) || Date.now() >= cutoff - 45_000) throw Error('pilot is not waiting for release');
  if (record() || fs.existsSync(overlay.WORLD_DIR)) throw Error('this run directory already contains a game');
  const token = fs.readFileSync('/run/secrets/llm_api_key', 'utf8').trim();
  const res = await fetch(`${id.endpoint}/models`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Error(`model listing returned HTTP ${res.status}`);
  const names = (await res.json()).data.map(m => m.id);
  if (![id.model, id.sideModel].every(n => names.includes(n))) throw Error(`missing expected ordinary or side model: ${names}`);
  const auth = { ...id, models: names, at: iso() }; receipt('release', auth, true); console.log(JSON.stringify(auth));
}
export async function haltOwnRun(runId, request = fetch, getToken = () => fs.readFileSync('/run/secrets/study_control_token', 'utf8').trim(), current = record) {
  if (!expectedRun(runId)) return false;
  try {
    const state = await request('http://127.0.0.1:8787/api/state', { signal: AbortSignal.timeout(1500) });
    if (!state.ok || (await state.json()).run?.id !== runId) return false;
    const stopped = await request('http://127.0.0.1:8787/api/halt', { method: 'POST', headers: { authorization: `Bearer ${getToken()}` }, signal: AbortSignal.timeout(1500) });
    const after = current();
    return stopped.ok && after?.halted === true && after.runId === runId;
  } catch { return false; }
}
async function supervise(id) {
  fs.mkdirSync(life, { recursive: true });
  if (read(`${life}/started.json`)) { console.log('This booking already started its only game; exiting.'); return; }
  const disk = fs.statfsSync(folder);
  const ready = { ...id, at: iso(), hardCutoff: iso(cutoff), availableBytes: disk.bavail * disk.bsize };
  receipt('ready', ready); console.log('Waiting for exact release:', JSON.stringify(ready));
  const interrupted = { signal: '' };
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { interrupted.signal = sig; });
  while (!read(`${life}/release.json`) && !interrupted.signal && Date.now() < cutoff - 45_000) await sleep(500);
  if (interrupted.signal || Date.now() >= cutoff - 45_000) return;
  const granted = read(`${life}/release.json`);
  if (granted?.commit !== id.commit || granted?.endpoint !== id.endpoint || granted?.machine !== machine || record() || fs.existsSync(overlay.WORLD_DIR))
    throw Error('release or new-world identity mismatch');
  const start = Date.now(), end = stopAt(start);
  receipt('started', { ...id, at: iso(start), deadline: iso(end) }, true);
  const extras = ['pilot.env', 'fly-pilot.env', 'pilot-repeat.env'].map(f => `${study}/${f}`).join(':');
  const game = spawn(`${study}/run-world.sh`, ['control'], { env: { ...process.env, EXTRA_ENV_FILE: extras }, stdio: 'inherit', detached: true });
  let closed = false, exitCode, error;
  game.once('error', err => { error = err.message; closed = true; });
  game.once('close', code => { exitCode = code; closed = true; });
  let seenId, reason;
  while (!closed) {
    const cur = record();
    if (cur && (!expectedRun(cur.runId) || (seenId && cur.runId !== seenId))) { reason = 'unexpected-run'; break; }
    if (cur) seenId = cur.runId;
    if (cur?.halted) { reason = 'game-halted'; break; }
    if (interrupted.signal) { reason = interrupted.signal; break; }
    // Leave time for deploy/start.sh to flush the agents and stop the native server before the absolute bound.
    if (Date.now() >= end - 45_000) { reason = 'time-limit'; break; }
    await sleep(700);
  }
  reason ??= 'supervisor-exited';
  const halted = reason === 'game-halted' || (!closed && await haltOwnRun(seenId));
  const terminal = { ...id, runId: seenId ?? null, reason, at: iso(), deadline: iso(end), current: record() };
  receipt('terminal', terminal); console.log('Pilot terminal:', JSON.stringify(terminal));
  // A confirmed halt disconnects every agent. Keep its API visible briefly to the remote GPU watcher.
  const visibleUntil = Math.min(Date.now() + 90_000, cutoff - 45_000);
  while (!closed && halted && !interrupted.signal && Date.now() < visibleUntil) await sleep(500);
  if (!closed) game.kill('SIGTERM');
  const killAt = Math.min(Date.now() + 42_000, halted ? cutoff : end);
  while (!closed && Date.now() < killAt) await sleep(250);
  if (!closed) { try { process.kill(-game.pid, 'SIGKILL'); } catch {} }
  const finished = { ...terminal, stoppedAt: iso(), exitCode: exitCode ?? null, error: error ?? null };
  receipt('finished', finished); console.log('Pilot finished:', JSON.stringify(finished));
}
async function main() {
  const id = identity(), [cmd, ...args] = process.argv.slice(2);
  if (cmd === '--release' && args.length === 2) return release(id, ...args);
  if (cmd === '--status' && !args.length) {
    const state = Object.fromEntries(['ready','release','started','terminal','finished'].map(k => [k, read(`${life}/${k}.json`)]));
    console.log(JSON.stringify({ ...id, ...state, current: record() })); return;
  }
  if (cmd) throw Error('usage: repeat-pilot.mjs [--status | --release EXPECTED_COMMIT EXPECTED_POD]');
  await supervise(id);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(err => { console.error(err.message); process.exitCode = 1; });

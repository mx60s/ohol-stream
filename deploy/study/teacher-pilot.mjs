#!/usr/bin/env node
// One hosted teacher colony. The invitation, start, stop, and deadline all live on the remote volume.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { restoreDinner } from './teacher-checkpoint.mjs';

const study = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(study, '../..');
const settingsFiles = ['shared.env', 'control.env', 'pilot.env', 'fly-pilot.env', 'teacher-pilot.env'];
const collection = process.env.TEACHER_COLLECTION || 'dinner';
if (!['dinner','lineage'].includes(collection)) throw Error('unknown teacher collection');
const continuation = collection === 'lineage';
if (continuation) settingsFiles.push('teacher-lineage.env');
const settings = {};
const digest = createHash('sha256');
for (const filename of settingsFiles) {
  const raw = fs.readFileSync(path.join(study, filename), 'utf8');
  digest.update(raw);
  for (const line of raw.split('\n')) {
    const m = /^\s*([A-Z][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2];
    settings[m[1]] = /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v;
  }
}
const settingsHash = digest.digest('hex');
const folder = settings.DATA_DIR, life = path.join(folder, 'lifecycle');
const archive = '/data/pilot-qwen397b-teacher-20261211-dinner';
const collectionId = path.basename(folder);
const hours = continuation ? 3 : 2;
const research = path.join(settings.LOG_DIR, 'research');
const current = () => load(path.join(research, 'current-run.json'));
const iso = (t = Date.now()) => new Date(t).toISOString();
const envPlumbing = Object.fromEntries(['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR']
  .filter(k => process.env[k]).map(k => [k, process.env[k]]));
function load(filename) {
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function has(name) { return fs.existsSync(path.join(life, name + '.json')); }
function save(name, data, once = false) {
  const file = path.join(life, name + '.json'), temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  try { if (once) fs.linkSync(temp, file); else fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, { force: true }); }
}
export function canStart(root, runId) {
  return !['started', 'stop-request', 'terminal', 'finished'].some(n => fs.existsSync(path.join(root, 'lifecycle', n + '.json')))
    && !fs.existsSync(path.join(root, 'world')) && !fs.existsSync(path.join(root, 'logs', 'research', 'current-run.json'))
    && path.basename(root) === runId;
}
export function stopReason({ now, deadline, requestedStop, interrupted, gatewayExit, gameExit, halted, round, maxRounds, extinct, bookedUsd, maxCostUsd }) {
  if (requestedStop) return 'owner-stop';
  if (interrupted) return 'machine-shutdown';
  if (gatewayExit) return 'phone-service-exited';
  if (maxCostUsd > 0 && bookedUsd >= maxCostUsd) return 'spend-limit';
  if (halted) return 'game-halted';
  if (round >= maxRounds) return 'round-limit';
  if (extinct) return 'colony-extinct';
  if (now >= deadline) return 'time-limit';
  if (gameExit) return 'game-exited';
  return null;
}
function bookedSpend(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
  let amount = 0;
  // An in-flight append may still be missing its final newline. The next read will include it.
  for (const line of raw.split('\n').slice(0,-1)) {
    if (!line.trim()) continue;
    const { usd } = JSON.parse(line);
    if (!Number.isFinite(usd) || usd < 0) throw Error('invalid spend entry');
    amount += usd;
  }
  return amount;
}
function gameHandle(cmd, args, opts) {
  const proc = spawn(cmd, args, { stdio: 'inherit', ...opts });
  const h = { proc, ended: false, exit: null };
  proc.on('error', err => { h.ended = true; h.exit = err.message; });
  proc.on('exit', (code, signal) => { h.ended = true; h.exit = signal || code; });
  return h;
}
function isOurRun(id) { return typeof id === 'string' && id.startsWith(settings.RUN_ID + '-r1-'); }
export function extinction(eventsDir, logDir, runId) {
  if (!eventsDir || !runId || path.dirname(eventsDir) !== logDir || !path.basename(eventsDir).startsWith(runId + '-')) return false;
  const file = path.join(eventsDir, 'outages.jsonl');
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const limit = 16384;
    const buf = Buffer.alloc(Math.min(size, limit));
    const offset = Math.max(0, size - buf.length);
    const n = fs.readSync(fd, buf, 0, buf.length, offset);
    const lines = buf.subarray(0, n).toString().split('\n');
    if (offset) lines.shift();
    for (const line of lines.reverse()) {
      if (!line.includes('dead-end') && !line.includes('empty-world-over')) continue;
      try {
        const event = JSON.parse(line).event;
        if (event === 'empty-world-over') return false;
        if (event === 'dead-end') return true;
      } catch {}
    }
    return false;
  } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function identity() {
  if (process.env.FLY_APP_NAME !== 'artificial-selection-pilot' || process.env.FLY_MACHINE_ID !== '83d492c7de0398'
      || folder !== (continuation ? '/data/pilot-qwen397b-teacher-20261211-lineage' : archive)
      || settings.RUN_ID !== path.basename(archive) || settings.WORLD_DIR !== folder + '/world' || settings.LOG_DIR !== folder + '/logs')
    throw Error('teacher pilot must run on its dedicated Fly machine and volume');
  return { app: process.env.FLY_APP_NAME, machine: process.env.FLY_MACHINE_ID, runIdPrefix: settings.RUN_ID, collectionId,
    commit: fs.readFileSync(path.join(repo, 'STUDY_COMMIT'), 'utf8').trim(), model: settings.LLM_MODEL,
    maxRounds: Number(settings.MAX_WORLD_TURNS), maxCostUsd: Number(settings.MAX_COST_USD),
    // Keep a margin for provider requests already in flight when the supervisor stops new decisions.
    stopAtCostUsd: Number(settings.MAX_COST_USD) - (continuation ? .30 : 0), settingsSha256: settingsHash };
}
function start(id) {
  if (!has('ready') || !canStart(folder, collectionId)) throw Error('this colony has already started, stopped, or has an existing world');
  if (!fs.readFileSync(settings.LLM_API_KEY_FILE, 'utf8').trim() || !fs.readFileSync(settings.CONTROL_TOKEN_FILE, 'utf8').trim())
    throw Error('hosted-model or game control key is empty');
  const started = Date.now(), startedRow = { ...id, at: iso(started), deadline: iso(started + hours * 60 * 60_000) };
  save('release', startedRow, true);
  console.log(JSON.stringify(startedRow));
}
function worldEnv(id) {
  // Check the native server build (binary, source pins and all patches) without probing a hosted API as if it were vLLM.
  const check = execFileSync(path.join(study, 'launch-checks.sh'), [repo, settings.STUDY_OHOL_BUILD, folder + '/app'], {
    env: { ...envPlumbing, WORLD_CHECK_DIR: settings.WORLD_DIR, WORLD_MAP_SEED: settings.MAP_SEED,
      WORLD_RUN_ID: settings.RUN_ID, ADAPTER_LOG_DIR: settings.LOG_DIR }, encoding: 'utf8', timeout: 35_000,
  });
  const patches = /^patches ([0-9a-f]{64})$/m.exec(check)?.[1];
  if (!patches || !check.includes('commit ' + id.commit)) throw Error('image patch or commit identity missing from launch check');
  return { ...envPlumbing, ...settings, IMAGE_APP_DIR: repo, SERVER_DIR: path.join(repo, 'server'), AGENTS_DIR: path.join(repo, 'agents'),
    VIEWER_DIST: path.join(repo, 'viewer/dist'), OHOL_BUILD: settings.STUDY_OHOL_BUILD, OHOL_NO_DOTENV: '1',
    STUDY_PATCHES_SHA256: patches, STUDY_COMMIT: id.commit, STUDY_SETTINGS_SHA256: settingsHash,
    EXTRA_ENV_FILE: settingsFiles.slice(2).map(n => path.join(study, n)).join(':') };
}
async function stopGame(handle, rec, hardDeadline) {
  if (!handle || handle.ended) return;
  const api = 'http://127.0.0.1:' + settings.PORT + '/api';
  if (rec && isOurRun(rec.runId) && !rec.halted) {
    try {
      const state = await fetch(api + '/state', { signal: AbortSignal.timeout(1200) });
      if (state.ok && (await state.json()).run?.id === rec.runId) {
        const key = fs.readFileSync(settings.CONTROL_TOKEN_FILE, 'utf8').trim();
        const halt = await fetch(api + '/halt', { method: 'POST', headers: { authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(1600) });
        if (!halt.ok) console.error('Game halt returned HTTP', halt.status);
      }
    } catch (e) { console.error('Game halt:', e.message); }
  }
  handle.proc.kill('SIGTERM');
  const limit = Math.min(Date.now() + 48_000, hardDeadline);
  while (!handle.ended && Date.now() < limit) await sleep(150);
  // start.sh owns both child processes; guard its entire process group on failed shutdown.
  if (!handle.ended) { try { process.kill(-handle.proc.pid, 'SIGKILL'); } catch {} }
}
async function main() {
  const id = identity(), cmd = process.argv[2];
  fs.mkdirSync(life, { recursive: true, mode: 0o700 });
  if (cmd === '--start') return start(id);
  if (cmd === '--status') {
    console.log(JSON.stringify(Object.fromEntries(['ready','release','started','terminal','finished'].map(k => [k,load(path.join(life, k + '.json'))])))); return;
  }
  if (cmd) throw Error('usage: teacher-pilot.mjs [--start | --status]');
  let interrupted = false;
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { interrupted = true; });
  const phoneEnv = { ...envPlumbing, TEACHER_RUN_DIR: folder, TEACHER_PHONE_PORT: '8787' };
  if (continuation) phoneEnv.TEACHER_ARCHIVE_RUN_DIR = archive;
  if (process.env.TEACHER_PHONE_TOKEN_FILE) phoneEnv.TEACHER_PHONE_TOKEN_FILE = process.env.TEACHER_PHONE_TOKEN_FILE;
  const phone = gameHandle(process.execPath, [path.join(study, 'teacher-phone.mjs')], { env: phoneEnv });
  try {
    save('ready', { ...id, at: iso() });
    if (has('started') && !has('finished')) {
      // A VM or process restart killed the previous game. Leave its data available and do not open a second game.
      const row = { ...id, at: iso(), reason: 'interrupted-before-restart', runId: current()?.runId ?? null };
      if (!has('terminal')) save('terminal', row);
      save('finished', { ...load(path.join(life, 'terminal.json')), stoppedAt: iso() });
    }
    while (!has('release') && !has('stop-request') && !has('finished') && !interrupted && !phone.ended) await sleep(200);
    if (has('stop-request') && !has('started') && !has('finished')) {
      const row = { ...id, at: iso(), reason: 'owner-stop', runId: null };
      save('terminal', row); save('finished', { ...row, stoppedAt: iso() });
    }
    if (!interrupted && !phone.ended && !has('finished') && has('release')) {
      const released = load(path.join(life, 'release.json')), end = Date.parse(released.deadline);
      let game, reason, details = null;
      try {
        if (released.settingsSha256 !== settingsHash || released.commit !== id.commit || !canStart(folder, collectionId))
          throw Error('release identity or fresh-world check failed');
        save('started', released, true);
        if (!Number.isFinite(end) || Date.now() >= end - 45_000) throw Error('booking expired before launch');
        if (continuation) save('checkpoint', restoreDinner(archive, folder, settings.MAP_SEED), true);
        const env = worldEnv(id);
        if (!has('stop-request') && !interrupted && !phone.ended)
          game = gameHandle(path.join(repo, 'deploy/start.sh'), [], { env, detached: true });
        let bookedUsd = 0, nextSpendCheck = 0;
        while (!reason) {
          const rec = current(), round = load(path.join(research, 'turn-state.json'))?.n ?? 0;
          if (rec && !isOurRun(rec.runId)) throw Error('unexpected game identity');
          if (Date.now() >= nextSpendCheck) {
            bookedUsd = bookedSpend(path.join(research, 'spend.jsonl'));
            nextSpendCheck = Date.now() + 4_000;
          }
          reason = stopReason({ now: Date.now(), deadline: end - 45_000, requestedStop: has('stop-request'), interrupted,
            gatewayExit: phone.ended, gameExit: game?.ended, halted: rec?.halted, round, maxRounds: id.maxRounds,
            bookedUsd, maxCostUsd: id.stopAtCostUsd, extinct: extinction(rec?.eventsDir, settings.LOG_DIR, rec?.runId) });
          if (!reason) await sleep(400);
        }
      } catch (e) { reason = 'launch-or-supervision-error'; details = e.message; console.error(details); }
      const rec = current();
      const terminal = { ...id, runId: rec?.runId ?? null, at: iso(), reason, details, deadline: released.deadline };
      save('terminal', terminal);
      await stopGame(game, rec, end);
      save('finished', { ...terminal, stoppedAt: iso(), gameExit: game?.exit ?? null });
      console.log('Teacher game finished', JSON.stringify(terminal));
    }
    // The private reader stays up after the game, including after a restart.
    while (!interrupted && !phone.ended) await sleep(300);
    if (phone.ended && !interrupted) throw Error('phone service exited: ' + phone.exit);
  } finally {
    if (!phone.ended) phone.proc.kill('SIGTERM');
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(e => { console.error(e.message); process.exitCode = 1; });

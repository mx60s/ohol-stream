#!/usr/bin/env node
// One hosted teacher colony. The invitation, start, stop, and deadline all live on the remote volume.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { collectionTarget } from './teacher-collection-target.mjs';
import { baselineAttempt, nightColony, nightSettings, verifyStudent } from './teacher-night-colony.mjs';

const study = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(study, '../..');
const collection = process.env.TEACHER_COLLECTION || 'dinner';
const night = nightColony(collection,process.env.PILOT_ATTEMPT || '1',process.env.PILOT_VARIANT);
if (!night && !['dinner','lineage','matched'].includes(collection)) throw Error('unknown teacher collection');
const continuation = collection === 'lineage';
const matched = collection === 'matched' || Boolean(night);
const settingsFiles = ['shared.env', 'control.env', 'pilot.env', 'fly-pilot.env'];
settingsFiles.push(...(matched ? ['pilot-repeat.env','teacher-matched.env'] : ['teacher-pilot.env']));
if (continuation) settingsFiles.push('teacher-lineage.env');
// A teacher collection may change its serving route, storage and budget. Game/decision settings always come from the student files.
export const teacherOverrides = new Set(['RUN_ID','RUN_LABEL','DATA_DIR','WORLD_DIR','LOG_DIR','MONITOR_LOG_LINK','MONITOR_PAUSE_COMMAND','MONITOR_RESUME_COMMAND','MONITOR_BASE_URL','PORT',
  'LLM_MODEL','LLM_MODEL_NAME','LLM_SIDE_MODEL','LLM_BASE_URL','LLM_PODS','LLM_API_KEY_FILE','LLM_PROVIDER_ORDER','LLM_PROVIDER_ALLOW_FALLBACKS',
  'MAX_WORLD_TURNS','MAX_COST_USD','MAX_TOTAL_COST_USD','DAILY_COST_USD']);
const settings = {};
const digest = createHash('sha256');
for (const filename of settingsFiles) {
  const raw = fs.readFileSync(path.join(study, filename), 'utf8');
  digest.update(raw);
  for (const line of raw.split('\n')) {
    const m = /^\s*([A-Z][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    if (filename === 'teacher-matched.env' && !teacherOverrides.has(m[1])) throw Error('teacher-specific game or decision setting: ' + m[1]);
    const v = m[2];
    settings[m[1]] = /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v;
  }
}
if (night) {
  const overrides = nightSettings(night);
  for (const name of Object.keys(overrides)) {
    if (night.currentStudent && (Object.hasOwn(night.profile,name) || name === 'AUTO_FORAGE')) continue;
    if (!teacherOverrides.has(name) && !(night.playMinutes && name === 'TRACE_HUNGER_ASSIST') && !(night.craftingHelp && name === 'TRACE_CRAFTING_HELP'))
      throw Error('Night colony overrides a game or decision setting: '+name);
  }
  Object.assign(settings,overrides);
  if (night.currentStudent) verifyStudent(settings,night.persona);
  digest.update(JSON.stringify([night.playMinutes,overrides]));
}
export function teacherRoute(raw, persona = false) {
  const u=new URL(raw);
  if (u.protocol!=='https:' || u.username || u.password || u.port || u.search || u.hash || u.pathname!=='/v1' || !/^[a-z0-9]+-8000\.proxy\.runpod\.net$/.test(u.hostname))
    throw Error('TEACHER_BASE_URL must point to the booked teacher pod’s HTTPS /v1 service');
  return {LLM_BASE_URL:u.href,LLM_PODS:JSON.stringify([{name:'teacher',llm:u.href,...(persona ? {mixer:u.origin+'/mixer'} : {})}])};
}
if (matched && process.env.TEACHER_BASE_URL) {
  const route=teacherRoute(process.env.TEACHER_BASE_URL,night?.persona);
  Object.assign(settings,route);
  digest.update(JSON.stringify(route));
}
const settingsHash = digest.digest('hex');
const folder = settings.DATA_DIR, life = path.join(folder, 'lifecycle');
const archive = '/data/pilot-qwen397b-teacher-20261211-dinner';
const collectionId = path.basename(folder);
// A timed game starts at the ledger, after preflight. The provider lease is always the outer limit.
export function launchDeadline(now, bookingEnd, minutes) {
  const allowance = minutes ? (minutes + 10)*60_000 : 3*3600_000;
  return Math.min(now + allowance, bookingEnd - 120_000);
}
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
export function stopReason({ now, deadline, requestedStop, interrupted, gatewayExit, gameExit, contractError, target, halted, round, maxRounds, extinct, bookedUsd, maxCostUsd }) {
  if (requestedStop) return 'owner-stop';
  if (contractError) return 'reply-contract-failed';
  if (interrupted) return 'machine-shutdown';
  if (gatewayExit) return 'phone-service-exited';
  if (maxCostUsd > 0 && bookedUsd >= maxCostUsd) return 'spend-limit';
  if (halted) return 'game-halted';
  if (target) return 'collection-target';
  if (maxRounds > 0 && round >= maxRounds) return 'round-limit';
  if (extinct) return 'colony-extinct';
  if (now >= deadline) return 'time-limit';
  if (gameExit) return 'game-exited';
  return null;
}
// The hosted lease reserves shutdown time. A timed pilot counts from the game ledger's start, after model preflight.
export function playDeadline(leaseEnd, startedAt, playMinutes) {
  const latest = leaseEnd - 45_000;
  return playMinutes && Number.isFinite(startedAt) ? Math.min(latest, startedAt + playMinutes * 60_000) : latest;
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
export function pilotHostMatches(env, colony) {
  // Archive display is independent of authority to launch.
  if (colony?.persona === true) {
    const pin = nightColony('sentence-student','19','persona');
    return env.FLY_APP_NAME === 'artificial-selection-persona'
      && /^[0-9a-f]{14}$/.test(env.EXPECTED_PERSONA_MACHINE_ID ?? '')
      && env.FLY_MACHINE_ID === env.EXPECTED_PERSONA_MACHINE_ID && env.FLY_MACHINE_ID !== '83d492c7de0398'
      && env.TEACHER_PUBLIC_COLONIES === 'sentence-student-6,sentence-student-8,sentence-student-10,sentence-student-16,sentence-student-18,sentence-student-19'
      && colony.key === pin.key && colony.attempt === pin.attempt && colony.runId === pin.runId
      && colony.root === pin.root && colony.playMinutes === 30 && colony.playMinutes === pin.playMinutes
      && colony.profile === pin.profile && pin.profile.TRAIT_FOUNDER_SD === '0.30'
      && nightSettings(pin).AUTO_FORAGE === '0' && pin.profile.TRACE_LOOP_INTERVENTION === 'actions'
      && pin.profile.TRACE_LOOP_COMPRESSION === '0' && baselineAttempt === '20';
  }
  const pin = nightColony('sentence-student','20');
  return env.FLY_APP_NAME === 'artificial-selection-pilot' && env.FLY_MACHINE_ID === '83d492c7de0398'
    && env.EXPECTED_PERSONA_MACHINE_ID === undefined
    && env.TEACHER_PUBLIC_COLONIES === 'sentence-student-15,sentence-student-17,sentence-student-20'
    && baselineAttempt === '20' && colony?.key === pin.key && !colony.persona && colony.attempt === pin.attempt
    && colony.root === pin.root && colony.runId === pin.runId && colony.profile === pin.profile
    && pin.playMinutes === 90 && colony.playMinutes === pin.playMinutes && nightSettings(pin).AUTO_FORAGE === '0'
    && pin.profile.TRACE_LOOP_INTERVENTION === 'actions' && pin.profile.TRACE_LOOP_COMPRESSION === '0';
}
// The overnight lease includes model startup. Reserve six minutes for verification
// and require at least 510 minutes to be available for play after that.
export function minimumLaunchWindow(colony) {
  if (!colony?.playMinutes) return 180_000;
  // Keep room for model startup inside the short lease. The absolute stop still wins.
  if (colony.key === 'sentence-student' && colony.attempt === '19' && colony.persona) return 27 * 60_000;
  const overnight = colony.key === 'sentence-student' && colony.attempt === '17' && !colony.persona;
  return ((overnight ? 510 : colony.playMinutes) + 6) * 60_000;
}
export function checkCollectionTarget(colony) {
  return !colony?.playMinutes || (colony.key === 'sentence-student' && colony.persona === true && colony.attempt === '19');
}
function identity() {
  const expectedRoot = night ? night.root : matched ? '/data/pilot-qwen397b-teacher-matched-20261211' : continuation ? '/data/pilot-qwen397b-teacher-20261211-lineage' : archive;
  if (!pilotHostMatches(process.env, night)
      || folder !== expectedRoot || settings.RUN_ID !== path.basename(matched ? expectedRoot : archive)
      || settings.WORLD_DIR !== folder + '/world' || settings.LOG_DIR !== folder + '/logs')
    throw Error('teacher pilot must run on its dedicated Fly machine and volume');
  return { app: process.env.FLY_APP_NAME, machine: process.env.FLY_MACHINE_ID, runIdPrefix: settings.RUN_ID, collectionId,
    ...(matched?{endpoint:settings.LLM_BASE_URL}:{}),
    ...(night?.playMinutes ? {playMinutes:night.playMinutes,hungerAssist:settings.TRACE_HUNGER_ASSIST==='1',craftingHelp:settings.TRACE_CRAFTING_HELP==='1'} : {}),
    ...(night?.currentStudent ? {studentSettings:night.profile} : {}),
    commit: fs.readFileSync(path.join(repo, 'STUDY_COMMIT'), 'utf8').trim(), model: settings.LLM_MODEL,
    maxRounds: Number(settings.MAX_WORLD_TURNS), maxCostUsd: Number(settings.MAX_COST_USD),
    // Keep a margin for provider requests already in flight when the supervisor stops new decisions.
    stopAtCostUsd: Number(settings.MAX_COST_USD) - (continuation || matched ? .30 : 0), settingsSha256: settingsHash };
}
function start(id) {
  if (!matched) throw Error('This historical collection is closed; matched teachers use a fresh world and verified student turn rules.');
  if (!has('ready') || !canStart(folder, collectionId)) throw Error('this colony has already started, stopped, or has an existing world');
  const started = Date.now();
  const deadline = launchDeadline(started,Date.parse(process.env.TEACHER_GPU_DEADLINE || ''),night?.playMinutes);
  save('checking',{at:iso(started),commit:id.commit},true);
  let verified;
  try {
    const minimumRun = minimumLaunchWindow(night);
    if (!process.env.TEACHER_BASE_URL || !Number.isFinite(deadline) || deadline<started+minimumRun) throw Error('teacher route or sufficient remaining lease time is missing');
    if (!fs.readFileSync(settings.LLM_API_KEY_FILE, 'utf8').trim() || !fs.readFileSync(settings.CONTROL_TOKEN_FILE, 'utf8').trim())
      throw Error('teacher or game control key is empty');
    const proof = execFileSync(process.execPath, [path.join(repo,'agents/node_modules/tsx/dist/cli.mjs'),path.join(study,'teacher-turn-probe.mts')], {
      cwd:path.join(repo,'agents'), env:{...envPlumbing,...settings,OHOL_NO_DOTENV:'1'}, encoding:'utf8', timeout:280_000,
    });
    verified = JSON.parse(proof.trim().split('\n').at(-1));
    if (verified.ok !== true || verified.model !== settings.LLM_MODEL || verified.endpoint !== settings.LLM_BASE_URL) throw Error('no verified endpoint for the student turn rules');
  } catch (e) {
    const row={...id,at:iso(),reason:'verification-failed',runId:null,details:String(e.message).slice(0,600)};
    if (!has('terminal')) save('terminal',row,true);
    if (!has('finished')) save('finished',{...load(path.join(life,'terminal.json')),stoppedAt:iso()},true);
    throw e;
  } finally { fs.rmSync(path.join(life,'checking.json'),{force:true}); }
  if (!canStart(folder,collectionId)) throw Error('collection was stopped during verification');
  const startedRow = { ...id, verification:verified, at: iso(started), deadline: iso(deadline) };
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
  if (continuation || matched) phoneEnv.TEACHER_ARCHIVE_RUN_DIR = archive;
  if (matched) phoneEnv.TEACHER_LINEAGE_RUN_DIR='/data/pilot-qwen397b-teacher-20261211-lineage';
  if (night) {
    phoneEnv.PILOT_COLLECTION = night.key;
    phoneEnv.PILOT_ATTEMPT = night.attempt;
    if (night.persona) phoneEnv.PILOT_VARIANT = 'persona';
  }
  if (process.env.TEACHER_PHONE_TOKEN_FILE) phoneEnv.TEACHER_PHONE_TOKEN_FILE = process.env.TEACHER_PHONE_TOKEN_FILE;
  if (process.env.TEACHER_PUBLIC_COLONIES) phoneEnv.TEACHER_PUBLIC_COLONIES = process.env.TEACHER_PUBLIC_COLONIES;
  const phone = gameHandle(process.execPath, [path.join(study, 'teacher-phone.mjs')], { env: phoneEnv });
  try {
    if (!has('finished')) save('ready', { ...id, at: iso() });
    if (has('started') && !has('finished')) {
      // A VM or process restart killed the previous game. Leave its data available and do not open a second game.
      const row = { ...id, at: iso(), reason: 'interrupted-before-restart', runId: current()?.runId ?? null };
      if (!has('terminal')) save('terminal', row);
      save('finished', { ...load(path.join(life, 'terminal.json')), stoppedAt: iso() });
    }
    // Fly owns startup after the lease is attached. The model can take minutes to load on the other host.
    let nextReadinessCheck = 0;
    while (!has('release') && !has('stop-request') && !has('finished') && !interrupted && !phone.ended) {
      if (matched && process.env.TEACHER_AUTO_RELEASE === '1' && Date.now() >= nextReadinessCheck && !has('checking')) {
        const bootEnd = Date.parse(process.env.TEACHER_GPU_BOOT_DEADLINE || '');
        if (!Number.isFinite(bootEnd) || Date.now() >= bootEnd) {
          const row = {...id, at:iso(), reason:'teacher-startup-deadline', runId:null};
          save('terminal',row,true);
          save('finished',{...row,stoppedAt:iso()},true);
          break;
        }
        nextReadinessCheck = Date.now() + 5_000;
        let available = false;
        try {
          const response = await fetch(settings.LLM_BASE_URL + '/models', {
            headers: {authorization:'Bearer ' + fs.readFileSync(settings.LLM_API_KEY_FILE,'utf8').trim()},
            signal:AbortSignal.timeout(3_000), redirect:'error',
          });
          if (response.ok) available = (await response.json()).data?.some(m => m.id === settings.LLM_MODEL) === true;
        } catch { /* the pod may still be fetching its weights */ }
        if (available && !has('checking') && !has('release') && canStart(folder,collectionId) && !interrupted && !phone.ended) {
          try { start(id); } catch (e) { console.error('Automatic teacher verification:',e.message); }
        }
      }
      await sleep(200);
    }
    if (has('stop-request') && !has('started') && !has('finished')) {
      const row = { ...id, at: iso(), reason: 'owner-stop', runId: null };
      save('terminal', row); save('finished', { ...row, stoppedAt: iso() });
    }
    if (matched && !interrupted && !phone.ended && !has('finished') && has('release')) {
      const released = load(path.join(life, 'release.json')), end = Date.parse(released.deadline);
      let game, reason, details = null, gameStartedAt = null;
      try {
        if (released.verification?.ok !== true || released.verification?.model !== settings.LLM_MODEL || released.verification?.endpoint !== settings.LLM_BASE_URL || released.settingsSha256 !== settingsHash || released.commit !== id.commit || !canStart(folder, collectionId))
          throw Error('release identity or fresh-world check failed');
        save('started', night?.playMinutes ? {...released,deadline:null} : released, true);
        if (!Number.isFinite(end) || Date.now() >= end - 45_000) throw Error('booking expired before launch');
        const env = worldEnv(id);
        if (!has('stop-request') && !interrupted && !phone.ended)
          game = gameHandle(path.join(repo, 'deploy/start.sh'), [], { env, detached: true });
        let bookedUsd = 0, nextSpendCheck = 0, nextTargetCheck=0, target=null;
        while (!reason) {
          const rec = current(), round = load(path.join(research, 'turn-state.json'))?.n ?? 0;
          if (rec && !isOurRun(rec.runId)) throw Error('unexpected game identity');
          if (night?.playMinutes && gameStartedAt === null && Number.isFinite(rec?.startedAt)) {
            gameStartedAt = rec.startedAt;
            save('started',{...released,at:iso(gameStartedAt),preflightAt:released.at,
              deadline:iso(playDeadline(end,gameStartedAt,night.playMinutes)),leaseDeadline:released.deadline});
          }
          if (Date.now() >= nextSpendCheck) {
            bookedUsd = bookedSpend(path.join(research, 'spend.jsonl'));
            nextSpendCheck = Date.now() + 4_000;
          }
          if (checkCollectionTarget(night) && rec && Date.now()>=nextTargetCheck) {
            const clock=path.join(settings.WORLD_DIR,'mtsClockGame.txt');
            if (fs.existsSync(clock)) target=collectionTarget(settings.LOG_DIR,rec.runId,Number(fs.readFileSync(clock,'utf8')), night?.key, Number(settings.INITIAL_EVES));
            if (target) save('collection-target',target);
            nextTargetCheck=Date.now()+15_000;
          }
          reason = stopReason({ now: Date.now(), deadline: playDeadline(end,gameStartedAt,night?.playMinutes), requestedStop: has('stop-request'), interrupted,
            gatewayExit: phone.ended, gameExit: game?.ended, halted: rec?.halted, target, round, maxRounds: id.maxRounds,
            contractError: rec?.eventsDir && fs.existsSync(path.join(rec.eventsDir,'trace-contract-errors.jsonl')),
            bookedUsd, maxCostUsd: id.stopAtCostUsd, extinct: extinction(rec?.eventsDir, settings.LOG_DIR, rec?.runId) });
          if (!reason) await sleep(400);
        }
      } catch (e) { reason = 'launch-or-supervision-error'; details = e.message; console.error(details); }
      const rec = current();
      const terminal = { ...id, runId: rec?.runId ?? null, at: iso(), reason, details,
        deadline: night?.playMinutes ? iso(playDeadline(end,gameStartedAt,night.playMinutes)) : released.deadline };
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

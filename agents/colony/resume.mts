import assert from "node:assert/strict";
import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Agent, ResumeInfo } from "../src/agent/agent.ts";
import { loadResumeState, resumeStatePath, type ResumeState } from "../src/agent/resumestate.ts";
import { readTrace } from "../src/agent/trace.ts";
import { config } from "../src/config.ts";
import { parseRandomLog, RANDOM_LOG_FILE } from "../src/gameplayrandom.ts";
import type { LifeCore } from "../src/lives.ts";
import { readTurnState } from "../src/population.ts";
import { databases, state, extra } from "../src/rewind/capture.ts";

type Boundary = { runId: string; round: number; gameTime: number };
const text = (path: string) => readFileSync(path, "utf8").trim();
const json = (path: string) => JSON.parse(text(path));
const near = (a: number, b: number) => Math.abs(a - b) < 0.001;

// mtsPlayerSaves.h v1 stores four variable-length lists before the body.
function player(line: string) {
  const q = line.split(/\s+/);
  assert.equal(q[0], "P");
  let i = 12;
  const skip = (width: number) => {
    const n = +q[i];
    assert(Number.isSafeInteger(n) && n >= 0 && n < q.length);
    i += 1 + n * width;
  };
  skip(1); skip(4); i += 2; skip(1); skip(2);
  const bonus = +q[i + 16 + Number(q[i + 15])];
  assert(Number.isSafeInteger(bonus) && bonus >= 0);
  return {id: +q[2], email: decodeURIComponent(q[1]), displayId: +q[3], mother: +q[9], generation: +q[10],
    born: +q[i], x: +q[i + 2], y: +q[i + 3], carrier: +q[i + 9] ? +q[i + 10] : null,
    food: +q[i + 12], bonus, holding: +q[i + 31 + Number(q[i + 15])]};
}

export function randomBoot(world: string, seed: string) {
  const boot = parseRandomLog(text(join(world, RANDOM_LOG_FILE))).at(-1);
  assert(boot && boot.seed.join(" ") === seed && Number.isSafeInteger(boot.epoch));
  assert.equal(text(join(world, "mtsGameplayRandomEpoch.txt")), "MTSGAMESEED 1 " + seed + " " + boot.epoch);
  return boot;
}

export function stage(dir: string, {runId, round, gameTime}: Boundary, seed: string) {
  const root = join(dir, "restore"), world = join(root, "world"), logs = join(root, "logs");
  const research = join(logs, "research");
  const cur = json(join(research, "current-run.json"));
  const segment = basename(cur.eventsDir);
  assert.equal(dirname(cur.eventsDir), logs);
  assert(cur.startedAt && !cur.halted && cur.runId === runId && segment.startsWith(runId + "-"));
  assert(config.continuous && !config.newRun && config.resumeWorldTurnNumber && config.resumeAcrossServerRestart);
  assert(runId.startsWith(config.runId + "-r"));
  const settings = json(join(logs, segment, "settings.json"));
  assert(settings.runId === runId && settings.effective.mapSeed === seed);
  const arcStartTime: string = settings.effective.server.arcStartTime;
  assert.match(arcStartTime, /^\d+(\.\d+)?$/);
  const turn = readTurnState(logs);
  assert(turn?.phase === "idle" && turn.n === round && turn.admissions?.runId === runId && turn.admissions.state && turn.counters);
  const required = [...databases.map(f => f + ".db"), ...state.map(f => f + ".txt")];
  const optional = new Set(extra.map(f => f + ".txt"));
  assert.deepEqual(readdirSync(world).filter(f => !optional.has(f)).sort(), required.sort());
  const boot = randomBoot(world, seed);
  assert(boot.gameTime <= gameTime && text(join(world, "biomeRandSeed.txt")) === seed);
  assert(near(Number(text(join(world, "mtsClockGame.txt"))), gameTime));
  const [clock, paused, target = 0] = text(join(world, "mtsClockNow.txt")).split(/\s+/).map(Number);
  assert(near(clock, gameTime) && paused === 1 && !target);
  const [magic, version, at, next, count] = text(join(root, "checkpoint/receipt.txt")).split(/\s+/);
  assert(magic === "MTSROLLBACK" && version === "1" && near(+at, gameTime) && +count > 0);
  const [header, ...lines] = text(join(world, "playerSaves.txt")).split("\n");
  const [format, v, , saved, nextId, length] = header.split(/\s+/);
  assert(format === "MTSPLAYERSAVE" && v === "1" && near(+saved, gameTime) && nextId === next && length === count);
  assert(lines.pop() === "END" && lines.length === +count);
  const bodies = new Map(lines.map(player).map(p => [p.id, p]));
  const lives: LifeCore[] = json(join(research, "lives.snapshot.json"));
  assert(!text(join(research, "lives.journal.jsonl")));
  const waiting = new Map<string, ResumeState>();
  for (const l of lives) {
    assert(l.runId === runId && l.lifeId === runId + ":" + l.playerId && !l.lostAt);
    assert(/^[\w-]+$/.test(l.agentId) && l.playerId > 0 && l.playerId < +next);
    if (l.logPath) assert(l.logPath.startsWith(runId + "-") && /^[\w.-]+\/lives\/\d+\.jsonl$/.test(l.logPath));
    if (l.diedAt != null) continue;
    const p = bodies.get(l.playerId);
    assert(p && p.email === runId + "-" + l.agentId + "@mts.local" && !waiting.has(l.agentId));
    assert(p.displayId === l.displayId && p.generation === l.generation && p.mother === (l.motherPlayerId ?? -1));
    assert(l.bornGame != null && Math.abs(p.born - l.bornGame) < 0.01);
    const st = loadResumeState(resumeStatePath(logs, runId, l.agentId), l.playerId);
    assert(st?.clean && st.bodyExact && st.body && st.gameTime != null && near(st.gameTime, gameTime));
    assert(st.body.food === p.food && readTrace(st.trace));
    if (p.carrier != null) assert.equal(bodies.get(p.carrier)?.holding, -p.id);
    waiting.set(l.agentId, st);
  }
  assert(waiting.size === +count && bodies.size === +count);
  function reconnect(a: Agent, info: ResumeInfo) {
    const st = waiting.get(a.id), p = bodies.get(info.playerId), w = a.world;
    assert(p && st?.playerId === p.id && w?.self?.id === p.id && st.body);
    assert(!info.sameProcess && info.clean && info.memory === "restored" && info.stepsCut === st.stepsLeft.length);
    const loaded = a.resumeSnapshot(true, true);
    assert(loaded && loaded.goal === st.goal && loaded.stageAge === st.stageAge);
    assert.deepEqual(readTrace(loaded.trace)?.turns, readTrace(st.trace)?.turns);
    assert.equal(w.self.held?.id ?? 0, st.body.held);
    // On login the server clamps food to current age capacity and spends stored yum on any free pips.
    const clamped = Math.min(w.foodCapacity, p.food);
    const transfer = Math.min(p.bonus, w.foodCapacity - clamped);
    assert(w.food === clamped + transfer && w.yumBonus === p.bonus - transfer);
    const changes = [];
    if (info.changed.includes("position")) {
      assert(p.carrier && w.carrierOf(w.self)?.id === p.carrier);
      assert.deepEqual(w.posOf(w.self), [p.x, p.y]);
      changes.push("position");
    }
    if (w.food !== p.food) changes.push("food");
    assert.deepEqual(info.changed, changes);
    waiting.delete(a.id);
    return !waiting.size;
  }

  // Move only the extracted copy. A stale clock would signal readiness before the new server boots.
  renameSync(join(world, "mtsClockNow.txt"), join(root, "checkpoint/mtsClockNow.txt"));
  renameSync(world, join(dir, "world"));
  cur.eventsDir = join(dir, "logs", segment);
  writeFileSync(join(research, "current-run.json"), JSON.stringify(cur) + "\n");
  renameSync(logs, join(dir, "logs"));
  return {lives, arcStartTime, epoch: boot.epoch + 1, segment, reconnect};
}

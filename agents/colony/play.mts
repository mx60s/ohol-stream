import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, openSync, readFileSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../src/config.ts";
import { GameData } from "../src/game/gameData.ts";
import { RunController } from "../src/runs.ts";
import { loadRound } from "../src/rewind/archive.ts";
import { foodRules } from "./food.mjs";
import { roleWindows } from "./roles.mjs";
import { randomBoot, stage } from "./resume.mts";
import { recorder } from "./tiles.mjs";

const [dir, build] = process.argv.slice(2);
const read = (file: string) => readFileSync(join(dir, file), "utf8");
const save = (file: string, data: unknown) => {
  writeFileSync(join(dir, file + ".tmp"), JSON.stringify(data) + "\n");
  renameSync(join(dir, file + ".tmp"), join(dir, file));
};
const launchRecords = {
  resolved: readFileSync(join(dir, "resolved.json")),
  launch: readFileSync(join(dir, "launch.json")),
} as const;
const plan = JSON.parse(launchRecords.resolved.toString());
const launch = JSON.parse(launchRecords.launch.toString());
assert.match(plan.sha256, /^[a-f0-9]{64}$/);
assert.equal(launch.planSha256, plan.sha256, "Launch record does not match the resolved plan");
const { game, personality } = plan.settings;
const founders: string[] = game.founders;
const world = join(dir, "world");
const port = config.oholPort;
const key = readFileSync(0, "utf8").trim();
assert(key && config.runId === (plan.resume?.prefix ?? plan.name) && !config.llmApiKey && !config.overheadApiKey);
assert.match(config.llmBaseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
assert(!existsSync(world) && !existsSync(join(dir, "logs")));
config.llmApiKey = key;

let restore: ReturnType<typeof stage> | undefined;
let run: RunController | undefined;
let server: ReturnType<typeof spawn> | undefined;
let startedAt = 0, stopReason = "", failed = false, admitted = false;
let lastCheckpoint = 0;
const born = new Set<number>(), dead = new Set<number>();
const stop = (why: string, error = false) => { stopReason ||= why; failed ||= error; };
function status(phase: string) {
  const turns = run?.pop.turns;
  return {id: plan.name, mock: plan.mock, runId: run?.runId, eventsDir: run?.log.dir,
    model: config.llmModel, phase, startedAt, now: Date.now(), stopReason, failed,
    turn: turns?.n ?? 0, lastCheckpoint, gameTime: turns?.gameTimeNow(), births: born.size, deaths: dead.size,
    alive: born.size - dead.size, costUsd: run?.pop.llm.totalCost ?? 0};
}

async function waitFor(check: () => boolean | Promise<boolean>, seconds = 30) {
  const limit = Date.now() + seconds * 1000;
  while (!await check()) {
    if (stopReason || Date.now() > limit) throw Error(stopReason || "Startup timeout");
    await sleep(100);
  }
}

async function boot() {
  const rules = foodRules(game.wildFoodSeconds);
  const food = rules.prepareFoodOverlay({build, root: process.cwd(), patches: plan.native.patches, scratch: join(dir, "catalog")});
  if (plan.resume) restore = stage(dir, plan.resume, game.seed);
  food.install(world);
  save("catalog.json", food.identity);
  const gd = new GameData(food.gameDataPath);
  rules.assertFoodGameData(gd);
  const native = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    k.startsWith("OHOL_SETTING_") || ["PATH", "HOME", "TIME_SCALE", "TURN_CLOCK", "STUDY_GAME_START_S",
      "MAP_SEED", "PORT_OVERRIDE", "OHOL_ROLLBACK"].includes(k)));
  if (restore) native.OHOL_SETTING_arcStartTime = restore.arcStartTime;
  const fd = openSync(join(dir, "server.log"), "wx");
  server = spawn("/bin/bash", ["server/run.sh", build, world], {env: native, stdio: ["pipe", fd, fd]});
  closeSync(fd);
  server.once("exit", () => { if (!stopReason) stop("server-exited", true); });
  await waitFor(async () => {
    if (!existsSync(join(world, "mtsClockNow.txt"))) return false;
    const socket = createConnection({host:"127.0.0.1", port});
    try { await once(socket, "connect"); return true; }
    catch { return false; }
    finally { socket.destroy(); }
  }, 60);
  const [clock, paused] = read("world/mtsClockNow.txt").trim().split(/\s+/).map(Number);
  assert(Math.abs(clock - (plan.resume?.gameTime ?? config.studyGameStartS)) < 0.001);
  if (restore) {
    const boot = randomBoot(world, game.seed);
    assert(boot.epoch === restore.epoch && Math.abs(boot.gameTime - clock) < 0.001);
    assert.equal(read("world/settings/arcStartTime.ini").trim(), restore.arcStartTime);
  }
  assert.equal(paused, 1);
  assert.equal(read("world/biomeRandSeed.txt").trim(), game.seed);
  for (const [key, value] of Object.entries(plan.env)) {
    if (key.startsWith("OHOL_SETTING_"))
      assert.equal(read("world/settings/" + key.slice(13) + ".ini").trim(), value, key);
  }
  return gd;
}

async function play(gd: GameData) {
  const roles = roleWindows(plan.prompts.roles, () => run?.pop.turns?.n ?? 0, 60/config.turnGameS);
  if (plan.settings.player.roles) Object.assign(config, { rolePrompt: roles.prompt });
  run = new RunController(config, gd);
  const {pop, lives, log} = run;
  pop.launchRecords = launchRecords;
  if (restore) {
    const {lives: prior, segment, epoch, reconnect} = restore;
    assert.equal(run.runId, plan.resume.runId);
    assert.notEqual(log.dir, join(dir, "logs", segment));
    for (const l of prior) {
      const loaded = lives.book.get(l.lifeId);
      assert(loaded && !born.has(l.playerId));
      assert.deepEqual(loaded.genome, l.genome);
      assert.deepEqual(loaded.traits, l.traits);
      born.add(l.playerId);
      const eve = l.generation === 1;
      const start = l.bornRound ?? (eve ? 0 : Math.round((l.bornGame! - config.studyGameStartS!) / config.turnGameS));
      roles.birth({playerId: l.playerId, motherId: l.motherPlayerId, eve}, start);
      if (l.diedAt != null) {
        dead.add(l.playerId);
        roles.death(l.playerId);
      }
    }
    pop.onRestored = (a, info) => {
      if (admitted) return;
      try {
        if (!reconnect(a, info)) return;
        assert.equal(pop.turns?.n, plan.resume.round);
        const time = pop.turns?.gameTimeNow();
        assert(time != null && Math.abs(time - plan.resume.gameTime) < 0.001);
        save("reconnected.json", {source: plan.resume, epoch, eventsDir: log.dir, previousSegment: segment,
          players: prior.filter(l => l.diedAt == null).map(l => l.playerId)});
        admitted = true;
      } catch (error) {
        console.error(error);
        stop("resume-mismatch", true);
      }
    };
  }
  lives.book.founding = {identitySeed: game.identitySeed, tiles: founders, profiles: personality.profiles,
    noiseSeeds: personality.noiseSeeds, namespace: personality.namespace};
  pop.succession = {firstId: 2, newCohort: false};
  if (plan.route.kind === "vllm" && !plan.mock) pop.llm.lifeHeader = id => {
    const life = lives.get(id);
    assert(life && life.runId === run!.runId && life.traits && !life.genome?.fallback);
    return JSON.stringify({life_id: id, traits: life.traits});
  };
  const recorded = join(log.dir, "settings.json");
  await waitFor(() => existsSync(recorded));
  const rec = JSON.parse(readFileSync(recorded, "utf8"));
  assert(rec.serverPatchesMatch && rec.serverBinarySha256 === plan.native.binary);
  assert.equal(rec.pods[0].models.status, 200);
  assert(rec.pods[0].models.body.data.some((m: any) => m.id === config.llmModel));
  for (const [k,v] of Object.entries(plan.effective.config)) {
    if (!["runId","logDir","clockDir","checkpointDir","llmBaseUrl","llmApiKey","pods","oholPort","gamePort"].includes(k))
      assert.deepEqual(rec.effective.config[k], v, k);
  }
  run.on("event", e => {
    if (e.data?.genomeWithoutMother || e.data?.contractViolation || e.data?.traceValidationError)
      stop("invalid-player", true);
    if (e.kind === "birth") {
      const {playerId, eve, x, y, motherId} = e.data;
      if ((!admitted && restore) || born.has(playerId) || (!admitted && (!eve || playerId !== born.size + 2 ||
          founders[born.size] !== x + "," + y)) || (admitted && (eve || !born.has(motherId))))
        return stop("unexpected-birth", true);
      roles.birth(e.data);
      born.add(playerId);
      admitted = born.size >= founders.length;
    } else if (e.kind === "death") {
      const id = e.playerId ?? e.data?.playerId;
      if (born.has(id)) {
        roles.death(id);
        dead.add(id);
        if (admitted && dead.size === born.size) stop("extinction");
      }
    }
  });
  pop.readyForTurns = () => !stopReason && (!restore || admitted);
  pop.onDecisionFrame = recorder(log);
  pop.onCheckpointError = n => stop("checkpoint-failed-" + n, true);
  pop.onRoundSaved = n => {
    lastCheckpoint = n;
    if (plan.mock && n >= plan.mockRounds) {
      void pop.turns!.stop();
      stop("mock-complete");
    }
  };
  startedAt = Date.now();
  assert.equal(run.start(), "started");
  const start = performance.now();
  while (!stopReason) {
    save("status.json", status("playing"));
    const elapsed = (performance.now() - start) / 1000;
    if (existsSync(join(dir, "STOP"))) {
      if (existsSync(join(dir, "relay-stop.json"))) {
        const {reason} = JSON.parse(read("relay-stop.json"));
        stop("relay: " + reason, true);
      } else stop("stop-request");
    }
    if (plan.durationSeconds > 0 && elapsed >= plan.durationSeconds) stop("deadline");
    if (pop.outage) stop("service-outage", true);
    if (pop.halted || pop.turns?.saveFailures()) stop("population-halted", true);
    if (!admitted && elapsed > 30) stop(restore ? "resume-timeout" : "founder-timeout", true);
    const fs = statfsSync(dir);
    if (fs.bavail * fs.bsize < 2 * 1024 ** 3) stop("disk-reserve");
    await sleep(250);
  }
}

for (const sig of ["SIGTERM","SIGINT","SIGHUP"]) process.on(sig, () => stop("signal"));
process.on("exit", () => server?.kill("SIGKILL"));
try {
  await play(await boot());
} catch (error) {
  console.error(error);
  stop("launch-failed", true);
} finally {
  save("status.json", status("stopping"));
  try {
    // Let the server finish an open act and publish its save before freezing the clock.
    const until = performance.now() + 3500;
    while (!failed && run?.pop.turns?.phase === "act" && performance.now() < until) await sleep(25);
    if (run) await Promise.race([run.shutdown(), sleep(10000).then(() => {throw Error("Shutdown timeout")})]);
    if (lastCheckpoint) {
      const folder = join(config.checkpointDir, run!.runId!, "round-" + String(lastCheckpoint).padStart(8, "0"));
      const saved = loadRound(folder);
      assert.equal(saved.runId, run!.runId);
      assert.equal(saved.round, lastCheckpoint);
    }
    if (stopReason === "mock-complete") {
      assert.equal(lastCheckpoint, plan.mockRounds);
      assert.equal(run!.pop.llm.totalCost, 0);
    }
  } catch (error) { console.error(error); failed = true; }
  if (server?.kill("SIGTERM")) await Promise.race([once(server,"exit"), sleep(2500)]);
  if (plan.mock && !["mock-complete", "deadline", "stop-request", "signal"].includes(stopReason)) failed = true;
  const final = status("stopped");
  save("status.json", final);
  save("final.json", final);
  console.log(JSON.stringify(final));
  process.exit(failed ? 1 : 0);
}

// Capture the resume state at a completed turn boundary. No changes to live
// files, network calls, service restarts or substitutions from later turns.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Agent } from "../agent/agent.ts";
import type { LifeCore } from "../lives.ts";
import { parsePlayerSaves } from "../playersaves.ts";
import { storeRound } from "./archive.ts";

export const databases = "biome curseCount curses eve floor floorTime grave lookTime map mapTime meta playerStats statue statueTime trust".split(" ");
export const state = "biomeRandSeed lastEveLocation mtsBirthReady mtsClockGame mtsFounderLanguages mtsFamilyNames mtsGameplayRandomEpoch mtsGameplayRandomLog mtsLanguageLearning mtsLineageFamilies mtsPeriodicPlacements playerSaves recentPlacements timeScaleEpoch mtsClockNow".split(" ");
export const extra = ["eveRadius", "landingLocations", "shutdownLongLineagePos", "mapDummyRecall"];
const receipt = "mtsCheckpointReady.txt";
const json = (data: unknown) => Buffer.from(JSON.stringify(data) + "\n");
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
function read(p: string) {
  const s = lstatSync(p);
  check(s.isFile() && s.size <= 128 * 1024 ** 2, "invalid source file " + path.basename(p));
  return readFileSync(p);
}

export interface Capture {
  root: string; logDir: string; world: string; runId: string; round: number; gameTime: number;
  eventsDir: string;
  launchRecords?: { readonly resolved: Readonly<Buffer>; readonly launch: Readonly<Buffer> };
  agents: readonly Pick<Agent, "id" | "email" | "status" | "resumeSnapshot">[];
  lives: Iterable<Pick<LifeCore, "runId" | "playerId" | "agentId" | "lostAt" | "diedAt" | "logPath">>;
  turn: { phase: string; n: number; admissions?: { runId: string } };
}

export function captureRound(input: Capture): string {
  const { root, logDir, world, runId, round, gameTime, eventsDir, turn } = input;
  const files = new Map<string, Buffer>();
  check(/^[\w-][\w.-]*$/.test(runId) && turn.phase === "idle" && turn.n === round &&
    turn.admissions?.runId === runId, "wrong turn or admissions");
  const readWorld = (name: string) => read(path.join(world, name));
  const proof = readWorld(receipt);
  const [magic, v, time, nextId, count, serial, ...rest] = proof.toString().trim().split(/\s+/);
  const atBoundary = (n: unknown) => Math.abs(Number(n) - gameTime) < 0.001;
  check(magic === "MTSROLLBACK" && v === "1" && atBoundary(time) && !rest.length &&
    Number.isSafeInteger(+serial) && +serial > 0, "no flush receipt for this turn");
  for (const name of [...databases.map(f => f + ".db"), ...state.map(f => f + ".txt"),
      ...extra.map(f => f + ".txt").filter(f => existsSync(path.join(world, f)))]) {
    files.set("world/" + name, readWorld(name));
  }
  const clock = files.get("world/mtsClockNow.txt")!.toString().trim().split(/\s+/);
  check(atBoundary(clock[0]) && clock[1] === "1" && (clock.length === 2 || (clock.length === 3 && clock[2] === "0")) &&
    atBoundary(files.get("world/mtsClockGame.txt")!.toString()), "unpaused or wrong clock");
  const birth = files.get("world/mtsBirthReady.txt")!.toString().trim().split(/\s+/);
  check(birth.length === 4 && atBoundary(birth[2]) && Number(birth[3]) + 1 === Number(nextId), "stale birth state");
  const bodyFile = files.get("world/playerSaves.txt")!;
  const body = bodyFile.toString("latin1").trimEnd();
  const header = body.split("\n", 1)[0].split(/\s+/);
  const saved = parsePlayerSaves(body);
  check(header.length === 6 && header[0] === "MTSPLAYERSAVE" && header[1] === "1" &&
    atBoundary(header[3]) && header[4] === nextId && header[5] === count && saved.length === +count &&
    body.endsWith("\nEND") && body.split("\n").length === saved.length + 2 &&
    saved.length > 0 && new Set(saved.map(p => p.playerId)).size === saved.length &&
    new Set(saved.map(p => p.email)).size === saved.length && saved.every(p => p.playerId > 0 && p.playerId < +nextId), "incomplete native player save");

  const life = [...input.lives].filter(l => l.runId === runId);
  const living = life.filter(l => l.diedAt == null && l.lostAt == null);
  const active = input.agents.filter(a => a.status === "alive");
  check(active.length === saved.length && living.length === saved.length, "roster changed at boundary");
  const research = "logs/research/";
  for (const { email, playerId } of saved) {
    const a = active.find(a => a.email === email);
    check(a && /^[\w-]+$/.test(a.id) && living.some(l => l.playerId === playerId && l.agentId === a.id), "life mismatch");
    const s = a.resumeSnapshot(true, true);
    check(s && s.playerId === playerId && s.clean && s.bodyExact && s.body && s.gameTime != null &&
      atBoundary(s.gameTime), "unavailable player snapshot");
    files.set(research + "agent-state/" + runId + "-" + a.id + ".json", json(s));
  }
  check(path.dirname(path.resolve(eventsDir)) === path.resolve(logDir), "unexpected log root");
  const copyLog = (rel: string) => {
    check(rel.split("/").every(p => /^[\w-][\w.-]*$/.test(p)), "unsafe log path");
    const contents = read(path.join(logDir, rel));
    files.set("logs/" + rel, contents);
    return contents;
  };
  const cur = JSON.parse(copyLog("research/current-run.json").toString());
  check(!cur.halted && cur.runId === runId && path.resolve(cur.eventsDir) === path.resolve(eventsDir), "wrong run");
  files.set(research + "lives.snapshot.json", json(life));
  files.set(research + "lives.journal.jsonl", Buffer.alloc(0));
  files.set(research + "turn-state.json", json(turn));
  // Preserve the conversation, personal memories and identities from this
  // boundary. Do not pull anything from the original logs during restoration.
  for (const sub of ["kept-memory", "known-names", "think-cooldown", "year-lines"]) {
    const rel = "research/" + sub + "/" + runId;
    const dir = path.join(logDir, rel);
    if (!existsSync(dir)) continue;
    check(lstatSync(dir).isDirectory(), "invalid memory directory");
    for (const file of readdirSync(dir)) if (file.endsWith(".json")) copyLog(rel + "/" + file);
  }
  for (const rel of ["inventions.jsonl", "research/spend.jsonl", "research/graves-" + runId + ".json"]) {
    if (existsSync(path.join(logDir, rel))) copyLog(rel);
  }
  const segments = new Set([path.basename(eventsDir)]);
  for (const l of life) if (l.logPath) {
    const [segment, sub, file, ...more] = l.logPath.split("/");
    check(segment.startsWith(runId + "-") && sub === "lives" && file?.endsWith(".jsonl") && !more.length, "invalid life log");
    segments.add(segment);
    copyLog(l.logPath);
  }
  for (const segment of segments) copyLog(segment + "/settings.json");
  copyLog(path.basename(eventsDir) + "/events.jsonl");
  check(readWorld(receipt).equals(proof) && readWorld("playerSaves.txt").equals(bodyFile) &&
    readWorld("mtsBirthReady.txt").equals(files.get("world/mtsBirthReady.txt")!) &&
    readWorld("mtsClockNow.txt").equals(files.get("world/mtsClockNow.txt")!), "native state changed during copy");
  // Store the proof outside the world. A new server must produce its own.
  files.set("checkpoint/receipt.txt", proof);
  if (input.launchRecords) {
    files.set("checkpoint/resolved.json", input.launchRecords.resolved);
    files.set("checkpoint/launch.json", input.launchRecords.launch);
  }
  return storeRound(root, runId, round, gameTime, files);
}

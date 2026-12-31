import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { captureRound, databases, state, type Capture } from "./capture.ts";
import { extractRound, loadRound } from "./archive.ts";
import type { ResumeState } from "../agent/resumestate.ts";

function mock(t: TestContext) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "game-checkpoint-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const runId = "west-r1-x", segment = runId + "-2026-12-17T12-04-07-000Z";
  const root = path.join(base, "saves"), world = path.join(base, "world"), logDir = path.join(base, "logs");
  const eventsDir = path.join(logDir, segment), dest = path.join(base, "restored");
  function put(name: string, data = "") {
    const file = path.join(base, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  for (const db of databases) put("world/" + db + ".db", "map");
  for (const f of state) put("world/" + f + ".txt");
  put("world/mtsClockGame.txt", "120.4");
  put("world/mtsClockNow.txt", "120.4 1");
  put("world/mtsBirthReady.txt", "0 0 120.4 4");
  put("world/mtsCheckpointReady.txt", "MTSROLLBACK 1 120.4 5 1 9\n");
  put("world/playerSaves.txt", "MTSPLAYERSAVE 1 126.5 120.4 5 1\nP player%40test 4 27\nEND\n");
  put("logs/research/current-run.json", JSON.stringify({ runId, eventsDir, halted: false }));
  put("logs/research/turn-state.json", "live");
  put("logs/research/kept-memory/" + runId + "/a01.json", '["first note"]');
  put("logs/" + segment + "/settings.json", "{}");
  put("logs/" + segment + "/events.jsonl", '{"seq":43}\n');
  put("logs/" + segment + "/lives/4.jsonl", '{"seq":42}\n');
  const data = { playerId: 4, clean: true, bodyExact: true, gameTime: 120.4, body: { x: 1, y: 1, held: 6, food: 10 },
    goal: "Make a basket", trace: { turns: [], recipe: { name: "Basket" } } } as unknown as ResumeState;
  const agent = { id: "a01", email: "player@test", status: "alive" as const, resumeSnapshot: () => data };
  const life = { agentId: "a01", runId, playerId: 4, lostAt: null, diedAt: null, logPath: segment + "/lives/4.jsonl" };
  const input: Capture = { root, world, logDir, runId, eventsDir, round: 10, gameTime: 120.4, lives: [life],
    turn: { phase: "idle", n: 10, admissions: { runId } }, agents: [agent] };
  return { root, world, logDir, runId, put, input, life, agent, data, dest };
}

test("round restoration keeps the old memory, body, book and map together without touching the live files", t => {
  const { logDir, runId, put, input, data, dest } = mock(t);
  const snap = captureRound(input);
  put("world/map.db", "changed");
  put("logs/research/kept-memory/" + runId + "/a01.json", '["future"]');
  data.goal = "Different goal";
  assert.equal(readFileSync(path.join(logDir, "research/turn-state.json"), "utf8"), "live");
  assert.equal(loadRound(snap).round, 10);
  extractRound(snap, dest);
  const get = (p: string) => readFileSync(path.join(dest, p), "utf8");
  assert.equal(get("world/map.db"), "map");
  assert.equal(get("logs/research/kept-memory/" + runId + "/a01.json"), '["first note"]');
  const s = JSON.parse(get("logs/research/agent-state/" + runId + "-a01.json"));
  assert.deepEqual([s.goal, s.body.held, s.trace.recipe.name], ["Make a basket", 6, "Basket"]);
  assert.equal(JSON.parse(get("logs/research/turn-state.json")).n, 10);
  assert(!existsSync(path.join(dest, "world/mtsCheckpointReady.txt")));
  assert(!existsSync(path.join(dest, "checkpoint/launch.json")));
  assert(!existsSync(path.join(dest, "checkpoint/resolved.json")));
});

test("checkpoints preserve the exact launch records captured at startup", t => {
  const { input, put } = mock(t);
  const hash = "a".repeat(64);
  const resolved = Buffer.from(`{ "sha256": "${hash}" }\n`);
  const launch = Buffer.from(`{ "planSha256": "${hash}" }\n`);
  input.launchRecords = { resolved, launch };
  for (const round of [10, 20]) {
    input.round = input.turn.n = round;
    const { files } = loadRound(captureRound(input));
    assert.deepEqual(files.get("checkpoint/resolved.json"), resolved);
    assert.deepEqual(files.get("checkpoint/launch.json"), launch);
    put("resolved.json", "{}");
    put("launch.json", "{}");
  }
});

for (const [file, value] of [
  ["mtsCheckpointReady", "MTSROLLBACK 1 118 5 1 1"],
  ["mtsClockNow", "120.4 1 1"], ["mtsClockNow", "120.4 0"],
  ["mtsBirthReady", "0 0 120.4 3"], ["mtsClockGame", "118"],
  ["playerSaves", "MTSPLAYERSAVE 1 126.5 120.4 5 1\nP player%40test 4 27\n"],
]) test("skip invalid " + file + " " + value.slice(-3).trim(), t => {
  const { put, input, root } = mock(t);
  put("world/" + file + ".txt", value);
  assert.throws(() => captureRound(input));
  assert(!existsSync(root));
});
test("a second native save during collection prevents publication", t => {
  const { agent, input, root, data, put } = mock(t);
  agent.resumeSnapshot = () => { put("world/mtsCheckpointReady.txt", "MTSROLLBACK 1 120.4 5 1 10"); return data; };
  assert.throws(() => captureRound(input), /changed during/);
  assert(!existsSync(root));
});
test("reject an earlier memory or wrong roster", t => {
  const { input, root, data, life } = mock(t);
  data.gameTime = 117;
  assert.throws(() => captureRound(input), /player snapshot/);
  life.playerId = 8;
  assert.throws(() => captureRound(input), /life mismatch/);
  assert(!existsSync(root));
});

import type { Llm } from "../../../agents/src/agent/llm.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Camera } from "./engine.mts";
import { JevClient, type DecisionsRequest, type DecisionsClient } from "../../../agents/src/jev.ts";

const base = 1798750000000;
const runId = "pilot-v38-89-west";
const defaults = JSON.parse(readFileSync(new URL("../../../experiments/defaults.json", import.meta.url), "utf8"));
const settings = { ...defaults.stream, runId };
const row = (agentId: string, id: number, name: string, x: number, extra = {}) => ({
  agentId,
  id,
  name,
  x,
  y: 0,
  lifeId: runId + ":" + id,
  status: "alive",
  playerId: id,
  lifeIndex: 1,
  age: 23,
  female: true,
  food: 9,
  foodCapacity: 14,
  generation: 77,
  eveId: id,
  ...extra,
});
const a = row("a01", 100, "MIA NOLING", 0);
const b = row("a02", 101, "YUKI LAGRO", 32);
const child = row("a01", 104, "KIRA LAGRO", 32, { age: 0, lifeIndex: 2 });
const frame = (ms: number, players = [a, b], extra = {}) => ({
  runId,
  round: 60001 + ms,
  now: base + ms,
  phase: "playing",
  players,
  events: [],
  cells: [],
  ...extra,
});
const death = { kind: "death", playerId: a.id, agentId: "a01", seq: 44, t: base + 5000, data: { age: 60 } };
const choose = (which: string, sw = 0) => ({
  focus: { type: "choice", choice: which, probabilities: { a01: +(which === "a01"), a02: +(which === "a02"), a03: 0 } },
  switch: { type: "noul", noul: sw },
  cutaway: { type: "noul", noul: 1 },
});
function mock(reply: (req: DecisionsRequest) => any = () => choose("a01")): DecisionsClient {
  return {
    overBudget: false,
    async decide(req) {
      assert.equal(req.model, "typesafe/jev-1.13");
      return {
        answers: reply(req),
        usage: { inputTokens: 200, costUsd: 0.0001, outputTokens: 0 },
        latencyMs: 22,
        model: req.model,
      };
    },
  };
}

test("upstream Jev chooses by the blended score, holds 30s, then switches", async () => {
  const c = new Camera(
    settings,
    mock((req) => (req.questions.switch ? choose("a02", 0.91) : choose("a01"))),
  );
  assert.equal((await c.step(frame(0))).focus.lifeId, a.lifeId);
  assert.equal((await c.step(frame(29999))).meta.calls, 1);
  const out = await c.step(frame(30000));
  assert.equal(out.focus.lifeId, b.lifeId);
  assert.equal(out.meta.switches, 1);
  assert.equal(out.meta.valid, 2);
  assert.equal(out.meta.costUsd, 0.0002);
  assert.equal((await c.step(frame(30000))).meta.calls, 2);
  assert.equal((await c.step(frame(60000, [a, b], { phase: "stopped" }))).meta.calls, 2);
});
test("four-minute family backstop remains active", async () => {
  const c = new Camera(settings, mock());
  await c.step(frame(0));
  assert.equal((await c.step(frame(240000))).focus.lifeId, b.lifeId);
});
test("death holds old life for 8s, even with immediate slot reuse", async () => {
  const c = new Camera(settings, mock());
  await c.step(frame(0));
  const out = await c.step(frame(5000, [child, b], { events: [death] }));
  assert.equal(out.meta.deathHoldUntil, base + 13000);
  assert.equal(out.focus.lifeId, a.lifeId);
  assert.equal((await c.step(frame(12999, [child, b], { events: [death] }))).focus.lifeId, a.lifeId);
  const next = await c.step(frame(13000, [child, b], { events: [death] }));
  assert.equal(next.focus.lifeId, child.lifeId);
  assert.equal(next.meta.deathHoldUntil, 0);
  const lagged = await c.step(frame(14000, [child, b], { events: [{ ...death, t: base + 14000, seq: 46 }] }));
  assert.equal(lagged.meta.deathHoldUntil, 0);
  assert.equal(lagged.focus.lifeId, child.lifeId);
});
test("prior occupant's death cannot disable baby on bootstrap", async () => {
  const out = await new Camera(settings, mock()).step(frame(8000, [child, b], { events: [death] }));
  assert.equal(out.focus.lifeId, child.lifeId);
  assert.equal(out.meta.deathHoldUntil, 0);
});
test("confirmed death outside the recent event list is recovered by life ID", async () => {
  const c = new Camera(settings, mock());
  await c.step(frame(0));
  const out = await c.step(frame(9000, [b], { lives: [{ ...a, diedAt: base + 6000, status: "dead" }] }));
  assert.equal(out.focus.lifeId, a.lifeId);
  assert.equal(out.meta.deathHoldUntil, base + 14000);
  assert.equal((await c.step(frame(14000, [b]))).focus.lifeId, b.lifeId);
});
test("disappearance triggers immediate reselection, no invented death", async () => {
  const c = new Camera(settings, mock());
  await c.step(frame(0));
  const out = await c.step(frame(5000, [b]));
  assert.equal(out.focus.lifeId, b.lifeId);
  assert.equal(out.meta.deathHoldUntil, 0);
  assert.equal(out.meta.calls, 1);
});
test("the animal camera uses the original cutaway object and returns", async () => {
  const c = new Camera(settings, mock());
  await c.step(frame(0));
  const out = await c.step(frame(10000, [a, b], { cells: [[33, 0, 0, 0, 418]] }));
  assert.equal(out.focus.cutaway?.reason, "animal");
  assert.equal(out.focus.cutaway?.target.type, "animal");
  assert.equal(out.focus.cutaway?.until, base + 20000);
  assert.equal(out.focus.lifeId, a.lifeId);
  const back = await c.step(frame(20000));
  assert.ok(!back.focus.cutaway);
  assert.equal(back.focus.lifeId, a.lifeId);
  assert.equal(back.meta.cutaways, 1);
});
test("unambiguous held IDs and public birth enable person cutaway, death ends it", async () => {
  const c = new Camera(settings, mock());
  const kid = row("a03", 105, "LIA LAGRO", 33, { age: 0 });
  const mom = { ...b, heldId: -105, held: "baby: LIA LAGRO" };
  await c.step(frame(0));
  const born = {
    kind: "birth",
    agentId: kid.agentId,
    playerId: kid.id,
    seq: 21,
    t: base + 8900,
    data: { motherId: b.id },
  };
  const out = await c.step(frame(10000, [a, mom, kid], { events: [born] }));
  assert.equal(out.focus.cutaway?.reason, "birth");
  assert.ok(out.focus.cutaway?.target.type === "person");
  assert.equal(out.focus.cutaway.target.lifeId, b.lifeId);
  const dead = await c.step(frame(11000, [mom, kid], { events: [born, { ...death, t: base + 11000 }] }));
  assert.ok(!dead.focus.cutaway);
  assert.equal(dead.meta.deathHoldUntil, base + 19000);
});
test("public speech is deduplicated, private fields are ignored, responder payload remains private", async () => {
  const reqs: DecisionsRequest[] = [];
  const c = new Camera(
    settings,
    mock((req) => {
      reqs.push(req);
      return { ...choose("a01"), text: "Do not publish me" };
    }),
  );
  const now = 10000;
  const said = {
    kind: "say",
    t: base + now,
    seq: 52,
    agentId: "a01",
    playerId: 100,
    text: "PUBLIC TALK",
    data: { heardBy: ["a02"] },
  };
  const people = [{ ...a, goal: "PRIVATE", lastThought: "PRIVATE" }, b];
  await c.step(frame(0, people));
  for (const ms of [now, 20000]) await c.step(frame(ms, people, { events: [said] }));
  const out = await c.step(frame(30000, people, { events: [said] }));
  assert.equal(reqs.length, 2);
  assert.doesNotMatch(JSON.stringify(reqs), /PRIVATE/);
  assert.equal(JSON.stringify(reqs[1].state).split("PUBLIC TALK").length, 2);
  assert.doesNotMatch(JSON.stringify(out), /Do not publish me|PUBLIC TALK|PRIVATE/);
});
test("provider error bodies and replies cannot enter the frame", async () => {
  const client = new JevClient({ apiKey: "FAKE", fetch: async () => new Response("secret response", { status: 429 }) });
  const out = await new Camera(settings, client).step(frame(0));
  assert.equal(out.meta.failures, 1);
  assert.equal(out.meta.lastError, "http_429");
  assert.equal(out.meta.via, "heuristic");
  assert.doesNotMatch(JSON.stringify(out), /secret response|FAKE/);
  const bad = await new Camera(
    settings,
    mock(() => ({ focus: { choice: "PRIVATE" } })),
  ).step(frame(0));
  assert.equal(bad.meta.rejected, 1);
  assert.equal(bad.meta.valid, 0);
  assert.doesNotMatch(JSON.stringify(bad), /PRIVATE/);
});
test("JSON lines process is reusable and offline in --mock", () => {
  const proc = spawnSync(
    process.execPath,
    [
      "--no-warnings",
      "--experimental-transform-types",
      fileURLToPath(new URL("bridge.mts", import.meta.url)),
      JSON.stringify(settings),
      "--mock",
    ],
    {
      env: { OPENROUTER_API_KEY: "fake", OHOL_NO_DOTENV: "1" },
      encoding: "utf8",
      timeout: 4000,
      input: "invalid\n" + [frame(0), frame(5000)].map((f) => JSON.stringify({ frame: f })).join("\n") + "\n",
    },
  );
  assert.equal(proc.status, 0);
  const [bad, x, y] = proc.stdout
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.equal(bad.ok, false);
  assert.equal(y.meta.mock, true);
  assert.equal(y.meta.calls, 1);
  assert.deepEqual(y.focus, x.focus);
  assert.equal(proc.stderr, "");
});
test("historical study cutaway threshold is 0.7, not the library fallback", async () => {
  for (const p of [0.69, 0.7]) {
    const c = new Camera(
      settings,
      mock(() => ({ ...choose("a01"), cutaway: { type: "noul", noul: p } })),
    );
    await c.step(frame(0));
    const out = await c.step(frame(10000, [a, b], { cells: [[33, 0, 0, 0, 418]] }));
    assert.equal(!!out.focus.cutaway, p >= 0.7);
  }
});
test("a new run uses its own identity and configured camera with no inference in heuristic mode", async () => {
  const id = "colony-test-run";
  const players = [a, b].map((p) => ({ ...p, lifeId: id + ":" + p.id }));
  const camera = new Camera({ ...settings, runId: id, director: "heuristic" }, null);
  await assert.rejects(camera.step(frame(0)), /invalid frame/);
  await assert.rejects(camera.step(frame(0, [a, b], { runId: id })), /invalid player/);
  const out = await camera.step(frame(0, players, { runId: id }));
  assert.equal(out.meta.calls, 0);
  assert.ok(players.some((p) => p.lifeId === out.focus.lifeId));
});

test("model and death hold are supplied by the resolved stream", async () => {
  const client: DecisionsClient = {
    overBudget: false,
    async decide(req) {
      assert.equal(req.model, "test/next");
      return {
        answers: choose("a01"),
        usage: { inputTokens: 1, costUsd: 0, outputTokens: 0 },
        latencyMs: 1,
        model: req.model,
      };
    },
  };
  const camera = new Camera({ ...settings, jevModel: "test/next", deathHoldMs: 3500 }, client);
  assert.equal((await camera.step(frame(0))).meta.successes, 1);
  assert.equal((await camera.step(frame(5000, [child, b], { events: [death] }))).meta.deathHoldUntil, base + 8500);
  assert.equal((await camera.step(frame(8500, [child, b]))).focus.lifeId, child.lifeId);
});

test("the original narrator runs independently on public events, without blocking the camera", async () => {
  const seen: string[] = [];
  const client: Pick<Llm,"overBudget"|"chat"> = {
    overBudget: false,
    async chat(messages, options) {
      seen.push(JSON.stringify(messages));
      assert.equal(options?.model, "mock/narrator");
      return {
        text: "The family gathered.",
        model: options.model,
        costUsd: 0.01,
        latencyMs: 1,
        promptTokens: 5,
        completionTokens: 3,
        finishReason: "stop",
      };
    },
  };
  const news = { kind: "say", agentId: "a01", playerId: a.id, seq: 3, t: base, text: "HI", data: { note: "PRIVATE" } };
  const people = [{ ...a, goal: "PRIVATE", lastThought: "PRIVATE" }, b];
  for (const interval of [0, 5000]) {
    const c = new Camera(
      { ...settings, director: "heuristic", narratorIntervalMs: interval, narratorModel: "mock/narrator" },
      null,
      true,
      client,
    );
    await c.step(frame(0, people, { events: [news] }));
    const out = await c.step(frame(10000, people, { events: [news] }));
    assert.equal(out.meta.calls, 0);
    assert.equal(out.meta.narratorCalls, interval ? 1 : 0);
    assert.equal(out.meta.narratorCostUsd, interval ? .01 : 0);
    assert.equal(out.meta.narratorModel, interval ? "mock/narrator" : null);
    assert.equal(out.narration?.text, interval ? "The family gathered." : undefined);
  }
  assert.equal(seen.length, 1);
  assert.match(seen[0], /HI/);
  assert.doesNotMatch(seen[0], /PRIVATE/);
});

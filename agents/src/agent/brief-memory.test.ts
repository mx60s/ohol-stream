import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { LlmHttpError } from "./llm.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";
import { readTrace, type TraceTurn } from "./trace.ts";
import { sameWorkPeriod } from "./brief-memory.ts";

const gd = new GameData(), site = { x: 1, y: 2 };
const lap = ["use", "drop", "use", "drop", "use", "drop"];
function history(names = lap): TraceTurn[] {
  return names.map((name, i) => ({
    name, args: name === "use" ? { ...site } : { x: i, y: 2 }, thought: "Entry " + i,
    world: i === names.length - 1 ? null : "Receipt " + i, snap: i === names.length - 1 ? null : "Position " + i,
  }));
}

test("three laps or six choices, with a fixed use target and variable placements", () => {
  for (const [names, period] of [
    [Array(5).fill("use"), 0], [Array(6).fill("use"), 1], [lap, 2],
    [Array(3).fill(["drop", "use", "drop"]).flat(), 3],
    [Array(3).fill(["drop", "drop", "use", "use"]).flat(), 4],
    [Array(3).fill(["drop", "drop", "drop", "use", "use"]).flat(), 0],
    [Array(6).fill("drop"), 0],
  ] as [string[], number][]) assert.equal(sameWorkPeriod(history(names)), period);
  for (const name of ["recall", "go", "say", "remember", "look", "think", "wait", "eat", "give", "pick_up_baby", "set_goal"]) {
    assert.equal(sameWorkPeriod(history(["use", name, "use", name, "use", name])), 0);
  }
  const turns = history();
  turns[2].args = { y: 2, x: 1 };
  assert.equal(sameWorkPeriod(turns), 2);
  turns[2].args = { y: 2, x: 4 };
  assert.equal(sameWorkPeriod(turns), 0);
  for (const args of [{}, { x: 0 }, { target: "  " }, { target: "Juniper Tree" }]) {
    for (const t of turns) if (t.name === "use") t.args = args;
    assert.equal(sameWorkPeriod(turns), args.target?.trim() ? 2 : 0);
  }
});

function setup(decisions: Step[], o: { food?: number; age?: number; local?: boolean; held?: number;
    baby?: boolean; native?: boolean; watching?: boolean; limit?: number; assist?: boolean; cap?: number } = {}) {
  const r = traceRig({ gd, decisions, food: o.food ?? 3, setup: g => { g.cap = o.cap ?? 17;
      if (o.baby) g.addPlayer({ id: 2, age: 1, x: 0, y: 1, held: 0, female: true, motherId: 1 });
    },
    hooks: { foodOf: (id: number) => id === 2 ? { food: 1, cap: 5 } : null },
    players: [{ id: 1, x: 0, y: 0, age: o.age ?? 25, female: true, held: o.held ?? 0 }],
    tiles: o.local === false ? [] : [[0, 1, "Wild Onion"]],
    over: { traceBriefMemory: true, traceHungerAssist: o.assist ?? true, llmMaxModelLen: o.limit ?? 0,
      traceWorkingMemory: true, traceWire: o.native ? "native" : "qwen" },
  });
  r.A.traceNew = false;
  Object.assign(r.A.trace, { opening: "Earlier opening.", dropped: 11, cuts: 1, turns: history(),
    results: ["A current result."], ...(o.watching ? { briefMemory: { cue: "Previous food cue." } } : {}) });
  return r;
}
type Rig = ReturnType<typeof setup>;
const decide = (r: Rig) => r.A.traceDecision(r.game.world, [], null, null, undefined, r.game.world.now());
const last = (r: Rig) => r.lines.filter(l => l.trace).at(-1)!;
const resume = (r: Rig) => { r.A.trace = readTrace(JSON.parse(JSON.stringify(r.A.trace))); };

test("full opportunity first, at most one shortened decision even across resumes, then rearm after recovery", async () => {
  const r = setup([...lap, "use"].map(name => call(name, name === "use" ? site : {})));
  await decide(r);
  assert.equal(r.calls[0].messages.length, 14);
  assert.ok(r.A.trace.briefMemory.cue);
  resume(r);
  const before = structuredClone(r.A.trace);
  await decide(r);
  assert.equal(r.calls[1].messages.length, 4);
  assert.equal(last(r).trace.briefOmitted, 6);
  assert.match(before.turns.at(-2).snap, /Use eat with no target now/);
  assert.doesNotMatch(r.calls[1].messages[1].content, /Use eat with no target now/);
  assert.match(r.calls[1].messages[1].content, /Hands: .*Food: 3 of 17/);
  assert.match(r.world(1), /Use eat with no target now/);
  assert.equal(r.A.trace.briefMemory, "used");
  assert.deepEqual(r.A.trace.turns.slice(0, -2), before.turns.slice(0, -1));
  assert.deepEqual(r.A.trace.gauge, before.gauge);
  assert.equal(r.A.trace.cuts, 1);
  resume(r);
  await decide(r);
  assert.equal(r.calls[2].messages.length, 18);
  assert.match(r.calls[2].messages[2].content, /Entry 0/);
  r.game.world.food = 10;
  await decide(r);
  assert.equal(r.A.trace.briefMemory, undefined);
  r.game.world.food = 3;
  await decide(r);
  await decide(r);
  assert.deepEqual(r.calls.map(c => c.messages.length), [14, 4, 18, 20, 22, 4]);
});

test("no shortening without a live advisory, local food, recent snapshot or freedom to act", async () => {
  for (const o of [{ food: 5 }, { age: 2 }, { cap: 3 }, { local: false }, { assist: false }]) {
    const r = setup([call("eat")], { ...o, watching: true });
    r.A.trace.results.push("You are starving. Use eat with no target now.");
    await decide(r);
    assert.equal(r.calls[0].messages.length, 14);
  }
  for (const key of ["urgent", "missing", "cry"]) {
    const r = setup([call("eat")], { watching: true, baby: key === "cry" });
    if (key === "urgent") r.A.obsUrgent = true;
    if (key === "missing") r.A.trace.turns.at(-2).snap = null;
    await decide(r);
    assert.equal(r.calls[0].messages.length, 14, key);
  }
  const r = setup([call("eat")], { watching: true, food: 4, local: false, held: gd.idByName("Gooseberry")! });
  await decide(r);
  assert.equal(r.calls[0].messages.length, 4);
});

test("an unrelated answer disarms the match even if hunger continues", async () => {
  const r = setup([call("go", { x: 3, y: 1 }), call("eat")]);
  await decide(r);
  await decide(r);
  assert.equal(r.A.trace.briefMemory, undefined);
  assert.deepEqual(r.calls.map(c => c.messages.length), [14, 16]);
});

test("native no-call reminder keeps the same shortened request and call ID", async () => {
  const r = setup(["No call.", { text: "", toolCalls: [{ id: "eat", type: "function",
    function: { name: "eat", arguments: "{}" } }], finishReason: "tool_calls" }], { native: true, watching: true });
  await decide(r);
  const a = r.calls[0].opts.wire!, b = r.calls[1].opts.wire!;
  assert.equal(a.length, 4);
  assert.equal(b.length, 6);
  assert.deepEqual(a, b.slice(0, 4));
  assert.equal(r.A.trace.turns.length, 7);
  assert.equal(r.A.trace.briefMemory, "used");
});

test("unparseable short answer consumes no match, call or observation", async () => {
  const r = setup(["unreadable", call("eat")], { watching: true });
  await decide(r);
  assert.ok(r.A.trace.briefMemory.cue);
  await decide(r);
  assert.deepEqual(r.calls.map(c => c.messages.length), [4, 4]);
  assert.match(r.world(1), /A current result/);
  assert.equal(r.A.trace.turns.length, 7);
  assert.equal(r.A.trace.briefMemory, "used");
});

test("oversized temporary snapshot falls back to a fitting ordinary request", async () => {
  const r = setup([call("eat")], { watching: true, limit: 30000 });
  r.A.trace.turns.at(-2).snap = "x".repeat(300000);
  await decide(r);
  assert.equal(r.calls[0].messages.length, 14);
  assert.equal(last(r).trace.briefPeriod, undefined);
  assert.equal(r.A.trace.cuts, 1);
});

test("a context refusal on a short request never resends identical input or cuts saved turns", async () => {
  const fail = new LlmHttpError(400, "This model's maximum context length is 4096 tokens. However, your prompt contains at least 5000 input tokens");
  const r = setup([{ text: "", fail }, call("eat")], { watching: true });
  await decide(r);
  assert.equal(r.calls.length, 1);
  assert.equal(last(r).trace.briefPeriod, 2);
  assert.equal(last(r).contextTrimmed, undefined);
  assert.equal(r.A.trace.cuts, 1);
  assert.ok(r.A.trace.briefMemory.cue);
});

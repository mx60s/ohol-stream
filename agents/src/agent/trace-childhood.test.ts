// Offline agent integration tests. traceRig supplies a FakeGame, turn clock and scripted local model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { call, traceRig, type TraceRig } from "./trace-rig.ts";
import { readTrace, type ToolDef } from "./trace.ts";
import { keepChildhoodFact } from "./kept.ts";
import { NOTICE } from "./traceview.ts";

const gd = new GameData();
const notice = "You have waited too much lately. Go do something productive.";
const safe = "My name is Aya, given by my mother Hana of the Yoshitake family.";
const place = "Our spring is two tiles east of a large maple at (-10, 22).";

function rig(age: number, decisions: string[] = [], over: Record<string, unknown> = {}) {
  const R = traceRig({
    gd,
    food: 7,
    decisions,
    thinks: ['{"thought":"I should check the spring.","goal":"Visit the spring."}'],
    players: [
      { id: 1, x: 0, y: 0, age, held: 0, female: true, motherId: 2 },
      { id: 2, x: 2, y: 0, age: 31, held: 0, female: true },
    ],
    tiles: [
      [1, 0, "Stone"],
      [0, 1, "Wild Onion"],
    ],
    over: {
      lifeStages: true,
      lifeStagesClearNotes: true,
      traceRepeatGuard: true,
      traceRecipeOnly: true,
      traceWorkingMemory: true,
      traceCraftingHelp: true,
      traceHideFailedRepeats: true,
      autoForage: false,
      traceWire: "native",
      traceNativeToolChoice: "required",
      memoryYears: true,
      memoryYearBlocks: true,
      memoryBlockYears: 5,
      memorySummaryTurns: 25,
      ...over,
    },
  });
  const w = R.game.world;
  w.self!.ageRate = 0;
  for (const [id, name] of [
    [1, "AYA YOSHITAKE"],
    [2, "HANA YOSHITAKE"],
  ] as const) {
    w.players.get(id)!.name = name;
    w.names.set(id, name);
  }
  R.A.acq.sync(w);
  R.A.kept.reset(1);
  R.A.mem.reset(1);
  return R;
}
const canWait = (tools: ToolDef[]) => tools.some((t) => t.function.name === "wait");

function accept(R: TraceRig, name: string, thought = "One choice.") {
  const A = R.A,
    w = R.game.world;
  const draft = A.traceDraft(w, [], null);
  A.traceCommit(draft, { name, thought, args: name === "wait" ? { turns: 4 } : {} });
}

function roundTrip(R: TraceRig) {
  const restored = readTrace(JSON.parse(JSON.stringify(R.A.trace)));
  assert.ok(restored);
  R.A.trace = restored;
}

test("saved notes are filtered as whole entries without confusing distances or coordinates with age", () => {
  for (const text of [
    "I’m 2.",
    "Age: 2",
    "I was born by a spring.",
    "I am waiting to grow.",
    "I am a new-born.",
    "Feed me.",
    "I was carried by my mother.",
    "I am a baby. The spring is nearby.",
  ]) {
    assert.equal(keepChildhoodFact(text), false, text);
  }
  for (const text of [
    safe,
    place,
    "I am 2 tiles east of camp.",
    "My mother is named Hana.",
    "The fire is at (-3, 2).",
  ]) {
    assert.equal(keepChildhoodFact(text), true, text);
  }
});

test("disabling note clearing keeps manual notes but still starts a new trace", () => {
  const R = rig(2.99, [], { lifeStagesClearNotes: false });
  const A = R.A,
    w = R.game.world;
  A.checkLifeStage(w, w.self);
  accept(R, "wait");
  A.kept.remember("I am a baby.", w.now());
  w.self!.age = 3;
  A.checkLifeStage(w, w.self);
  assert.deepEqual(A.kept.texts, ["I am a baby."]);
  assert.equal(A.trace.dropped, 1);
  assert.equal(A.trace.turns.length, 0);
});

test("the opening explains water even without a visible pond, and looking again does not repeat it", async () => {
  const R = rig(0.2, [call("look"), call("look")]);
  await R.until(() => R.calls.length >= 2, 15_000);
  assert.ok(R.world(0).includes("You don’t need to drink water."));
  assert.match(R.world(0), /Water: none in view/);
  assert.match(R.world(1), /Water: none in view/);
  assert.doesNotMatch(R.world(1), /need to drink water/);
});

test("the first age-three action, native request, recall and think have no infant transcript or dependent notes", async () => {
  const R = rig(2.95, [call("recall"), call("think"), call("look")]);
  const w = R.game.world,
    A = R.A;
  A.checkLifeStage(w, w.self);
  for (let i = 0; i < 7; i++) {
    assert.ok(canWait(A.traceSetup(w).tools), "babies may still wait");
    accept(R, "wait", "INFANT_HISTORY");
    A.trace.results.push("You waited 4 turns.");
  }
  // Include six earlier choices that left the window before the birthday.
  A.trace.dropped = 6;
  A.trace.cuts = 1;
  A.trace.recipe = { title: "INFANT_RECIPE", steps: ["INFANT_STEP"] };
  A.trace.openingRecipe = A.trace.recipe;
  A.trace.mem.learned.push({ key: "age:1", text: "INFANT_LESSON" }, { key: "cold", text: NOTICE.cold });
  A.trace.mem.told.push("cold");
  A.trace.mem.places["Maple Tree"] = { id: gd.idByName("Maple Tree"), at: [[-90, 33]] };
  A.trace.mem.people["19"] = { name: "NOA", x: 51, y: 14 };
  A.goal = "INFANT_GOAL";
  A.goalSetAt = w.now();
  A.mem.years = [{ from: 0, to: 1, text: "INFANT_YEAR" }];
  A.mem.blocks = [{ from: 0, to: 1, text: "INFANT_BLOCK", years: 1 }];
  A.mem.add("INFANT_TRANSCRIPT");
  for (const note of [
    safe,
    place,
    "I am now 2 years old.",
    "I am a baby girl of the Noling family.",
    "I should wait for mother.",
    "I was born on the grassland.",
    "I am waiting here.",
  ]) {
    A.kept.remember(note, w.now());
  }
  roundTrip(R);
  w.self!.age = 3.01;
  await R.until(() => R.calls.length >= 3, 15_000);
  assert.ok(R.calls.length >= 3);
  assert.equal(R.thinkCalls.length, 1);
  const opening = R.calls[0];
  assert.deepEqual(
    opening.messages.map((m) => m.role),
    ["system", "user"],
  );
  assert.deepEqual(
    (opening.opts.wire as { role: string }[]).map((m) => m.role),
    ["system", "user"],
  );
  assert.ok(R.world(0).includes(NOTICE.birthday(3, true)));
  assert.equal(R.world(0).split("You don’t need to drink water.").length, 2);
  assert.doesNotMatch(R.world(1), /need to drink water/);
  assert.match(R.world(0), /AYA YOSHITAKE/);
  assert.match(R.world(0), /Wild Onion/);
  assert.doesNotMatch(R.world(0), /You waited|You were born|You are a baby|you saved .*baby years/i);
  assert.ok(canWait((opening.opts.extra as { tools: ToolDef[] }).tools));
  assert.deepEqual(A.kept.texts, [safe, place]);
  assert.deepEqual(
    A.trace.mem.told.filter((x: string) => x === "cold"),
    ["cold"],
  );
  for (const message of [R.world(1), R.thinkCalls[0].messages.at(-1)!.content]) {
    assert.ok(message?.includes(safe));
    assert.ok(message?.includes(place));
    assert.ok(message?.includes(NOTICE.cold));
    assert.match(message!, /You have no goal yet/);
  }
  const sent = JSON.stringify([...R.calls, ...R.thinkCalls].map((x) => [x.messages, x.opts.wire]));
  assert.doesNotMatch(
    sent,
    /INFANT_|I am now 2|baby girl of the Noling|I should wait|I was born|I am waiting|You waited/,
  );
  assert.equal(A.trace.dropped, 13, "accepted count survives the clean slate, including earlier cuts");
  assert.deepEqual(A.trace.mem.people["19"], { name: "NOA", x: 51, y: 14 });
  assert.deepEqual(A.trace.mem.places["Maple Tree"].at, [[-90, 33]]);
  assert.deepEqual(A.mem.years, []);
  assert.deepEqual(A.mem.blocks, []);
  assert.doesNotMatch(JSON.stringify(A.mem.entries), /INFANT_/);
  const before = A.trace.turns.length;
  roundTrip(R);
  A.checkLifeStage(w, w.self);
  assert.equal(A.trace.turns.length, before, "the same birthday is not applied twice");
});

test("an unfinished infant year cannot return through an old writer or a queued block", async () => {
  const R = rig(1.1);
  const A = R.A,
    w = R.game.world,
    m = A.mem;
  A.checkLifeStage(w, w.self);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let signal: AbortSignal | undefined;
  m.o.call = async (_messages: unknown, abort: AbortSignal) => {
    signal = abort;
    await delayed;
    return { text: "INFANT_LATE", finishReason: "stop" };
  };
  m.tick(1, 1.1);
  m.add("INFANT_FIRST");
  const active = m.tick(100001, 2.1);
  assert.ok(active);
  await Promise.resolve();
  try {
    assert.ok(signal);
    m.add("INFANT_SECOND");
    m.tick(200001, 2.9);
    m.blockQueue.push({ block: { from: 0, to: 2, text: "INFANT_LATE_BLOCK", years: 2 }, tries: 0 });
    A.pendingTick = { age: 2.9, now: 200001 };
    w.self!.age = 3;
    A.checkLifeStage(w, w.self);
  } finally {
    release();
    await active;
  }
  assert.equal(signal?.aborted, true);
  assert.equal(A.pendingTick, null);
  for (const field of ["queue", "blockQueue", "years", "blocks", "entries"]) {
    assert.doesNotMatch(JSON.stringify(m[field]), /INFANT_/, field);
  }
  assert.doesNotMatch(A.traceYears(true), /INFANT_/);
});

// The local scripted chat accepts each choice through the real parser. No need to
// move a body or advance the game clock to test a window of choices.
async function choose(R: TraceRig, name: string) {
  const i = R.calls.length;
  R.decisions.push(call(name, name === "wait" ? { turns: 4 } : {}));
  const plan = await R.A.think();
  assert.equal(plan?.kind, "reply");
  const tools = (R.calls[i].opts.extra as { tools: ToolDef[] }).tools;
  return { plan, tools, text: R.world(i) };
}

test("five waits in twelve accepted choices survive window cuts and restarts, with one temporary warning", async () => {
  const R = rig(3, [], { traceTurnsMax: 4, traceTurnsKeep: 2 });
  const A = R.A,
    w = R.game.world;
  const actions = [
    "wait",
    "look",
    "wait",
    "wait",
    "recall",
    "wait",
    "wait",
    "look",
    "recall",
    "look",
    "recall",
    "look",
    "wait",
  ];
  for (const [i, name] of actions.entries()) {
    const available = i < 7 || i === 12;
    assert.equal(canWait(A.traceSetup(w).tools), available, "offered before choice " + (i + 1));
    const { plan, tools, text } = await choose(R, name);
    assert.equal(plan.reply.action?.type, name);
    assert.equal(canWait(tools), available);
    assert.equal(text.split(notice).length - 1, i === 7 ? 1 : 0, "notice on choice " + (i + 1));
    // Each requested four-turn wait counts once.
    if (name === "wait") A.trace.results.push("You waited 4 turns.");
    roundTrip(R);
  }
  assert.ok(A.trace.dropped > 0);
  assert.ok(!A.trace.mem.learned.some((m: { text: string }) => m.text.includes(notice)));
  assert.equal(A.goal, null);
});

test("babies do not accumulate a wait penalty and an unavailable wait cannot bypass or shorten the cap", async () => {
  const R = rig(2.99);
  const A = R.A,
    w = R.game.world;
  for (let i = 0; i < 8; i++) {
    const { plan, tools, text } = await choose(R, "wait");
    assert.equal(plan.reply.action.type, "wait");
    assert.ok(canWait(tools));
    assert.ok(!text.includes(notice));
  }
  w.self!.age = 3;
  for (let i = 0; i < 5; i++) {
    const { plan, tools } = await choose(R, "wait");
    assert.ok(canWait(tools));
    assert.equal(plan.reply.action.type, "wait");
  }
  const stale = await choose(R, "wait");
  assert.ok(!canWait(stale.tools));
  assert.equal(stale.plan.reply.invalid, notice);
  assert.equal(stale.plan.reply.action, undefined);
  await A.applyTrace(stale.plan);
  assert.ok(R.events.some((e) => e.data?.waitSuppressed));
  roundTrip(R);
  for (let i = 0; i < 7; i++) {
    const { tools } = await choose(R, "look");
    assert.equal(canWait(tools), false, "a refused wait must not count as an accepted choice");
  }
  assert.equal(canWait(A.traceSetup(w).tools), true);
});

test("the rolling wait cap is disabled with the repeat guard off", async () => {
  const R = rig(29, [], { traceRepeatGuard: false });
  for (let i = 0; i < 13; i++) {
    const { plan, tools, text } = await choose(R, "wait");
    assert.equal(plan.reply.action.type, "wait");
    assert.ok(canWait(tools));
    assert.ok(!text.includes(notice));
  }
});

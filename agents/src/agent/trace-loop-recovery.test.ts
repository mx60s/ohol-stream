import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { FAILED_USES, repeatedWorkLoop } from "./repeated-work.ts";
import { ThinkGate } from "./thinkturn.ts";
import { emptyTrace, readTrace, type TraceTurn } from "./trace.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";

const gd = new GameData();
const oldGoal = "Move the bowl and tongs between those two spots.";
const newGoal = "Check the available clay by the marsh.";
const status = (hand = "empty") => `Hands: ${hand}. Food: 12 of 20. Weather: cold.`;
const place = "You are at (-504, 283) on grassland.";

test("an entire episode uses three disjoint runs of actual pickup receipts before an intervention death", async () => {
  const r = traceRig({
    gd, players: [{ id: 1, age: 24, x: 2, y: 2, female: true, held: 0 }],
    tiles: [[2, 2, "Sharp Stone"]], food: 17,
    decisions: Array.from({ length: 18 }, () => [call("use", { x: 2, y: 2 }), call("drop", {})]).flat(),
    over: { traceRepeatGuard: true, traceRepeatedWork: true, traceLoopRecovery: true, traceLoopRetirement: true,
      traceCraftingHelp: true, traceRecipeOnly: true, thinkCooldownTurns: 50 },
  });
  const sent: string[] = [];
  r.A.conn.send = (s: string) => sent.push(s);
  await r.until(() => sent.length > 0 || r.calls.length > 36, 20000);
  assert.deepEqual(sent, ["MTSRETIRE 0 0"]);
  assert.deepEqual(r.lines.filter(l => l.trigger === "recovery").map(l => l.loopRecovery.recoveries), [1, 2]);
  const stages = r.events.flatMap(e => e.data?.loopRecovery ? [e.data.loopRecovery.stage] : []);
  assert.deepEqual(stages, ["started", "started", "requested"]);
});

function lap(): TraceTurn[] {
  function turn(name: string, args: TraceTurn["args"], result: string, hand = "empty"): TraceTurn {
    return { name, args, thought: "Moving supplies.", world: result + "\n\n" + status(hand), snap: place + "\n\n" + status(hand) };
  }
  return [
    turn("go", { x: -504, y: 279 }, "You walked 4 tiles to (-504, 279)."),
    turn("use", { target: "Wet Clay Bowl" }, "You picked up the Wet Clay Bowl.", "Wet Clay Bowl"),
    turn("drop", {}, "You put the Wet Clay Bowl down at (-504, 279)."),
    turn("use", { target: "Wooden Tongs" }, "You walked 4 tiles to (-504, 283) and picked up the Wooden Tongs.", "Wooden Tongs"),
    turn("drop", {}, "You put the Wooden Tongs down at (-504, 283)."),
  ];
}

function setup(o: { alternating?: boolean; prior?: 1 | 2; think?: Step; age?: number; baby?: boolean; food?: number; clock?: boolean } = {}) {
  const r = traceRig({
    gd, food: o.food ?? 12, players: [{ id: 1, age: o.age ?? 24, x: -504, y: 283, female: true, held: 0 }],
    tiles: [[-504, 279, "Wet Clay Bowl"], [-504, 283, "Wooden Tongs"]],
    decisions: [call("look")], thinks: [o.think ?? JSON.stringify({ thought: "I kept putting them back.", goal: newGoal })],
    setup: game => {
      game.cap = 20;
      if (o.baby) game.addPlayer({ id: 2, age: 1, x: -503, y: 283, female: true, held: 0, motherId: 1 });
    },
    hooks: { foodOf: (id: number) => id === 2 ? { food: 1, cap: 5 } : null },
    over: { traceLoopRecovery: true, traceLoopRetirement: true, traceRepeatGuard: true, traceRepeatedWork: true,
      traceWorkingMemory: true, traceRecipeOnly: true, traceCraftingHelp: true, thinkTurns: o.clock ? 6 : 1 },
  });
  // Drive the decision, action and return phases separately. No second request
  // can run between a forced think and the assertions on its saved result.
  if (!o.clock) {
    r.A.hooks.turns.actWindow = async () => {};
    r.A.hooks.turns.mutationWindow = async () => {};
  }
  const sent: string[] = [];
  r.A.conn.send = (message: string) => { sent.push(message); };
  r.A.traceNew = false;
  r.A.goal = oldGoal;
  r.A.goalSetAt = r.game.world.now();
  const tr = emptyTrace();
  tr.opening = "Your goal, set at 24: " + oldGoal + "\n" + place + "\n\n" + status();
  tr.dropped = 50;
  tr.turns = o.alternating ? Array.from({ length: 6 }, () => {
    const steps = lap().slice(1);
    steps[0].world = steps[0].world!.replace("You picked up", "You walked 4 tiles to (-504, 279) and picked up")
      .replace("\n\n", '\nMeanwhile: MIRA said "FEED THE FIRE!", 9 tiles north.\n\n');
    return steps;
  }).flat() : [...lap(), ...lap(), ...lap(), ...lap()];
  if (o.prior) tr.turns.unshift({
    name: "think", args: {}, thought: "", snap: place + "\n\n" + status(),
    world: "You thought for 1 turn. Your goal is now: " + oldGoal + "\n\n" + status(),
  });
  const last = tr.turns.at(-1)!;
  const draft = last.world!;
  last.world = last.snap = null;
  tr.results.push(draft.split("\n")[0]);
  const loop = repeatedWorkLoop(tr, draft)!;
  const at = tr.dropped + tr.turns.length;
  // The previous forced think is the first retained choice after the cut.
  if (o.prior) tr.loopRecord = { key: loop.key, at: tr.dropped, recoveries: o.prior };
  r.agent.trace = readTrace(JSON.parse(JSON.stringify(tr)))!;
  return { ...r, sent, key: loop.key, at };
}

async function reflect(r: ReturnType<typeof setup>) {
  const plan = await r.agent.decideTurn();
  assert.equal(r.calls.length, 0);
  assert.ok(plan?.kind === "reply");
  assert.ok(plan.intervention);
  await r.agent.actTurn(plan);
  assert.equal(r.thinkCalls.length, 1);
  assert.equal(r.sent.length, 0);
  await r.agent.awaitReturn();
  const log = r.lines.find(l => l.kind === "think");
  assert.equal(log?.trigger, "recovery");
  return log!;
}

test("a fourth complete lap forces a fresh reflection before the next ordinary call and survives restore", async () => {
  const r = setup();
  const log = await reflect(r);
  assert.equal(log.outcome, "kept");
  const prompt = r.thinkCalls[0].messages.map(m => m.content).join("\n");
  assert.match(prompt, /Over the last 20 actions, you repeated the same sequence 4 times/);
  assert.ok(!prompt.includes(oldGoal));
  assert.equal(r.agent.goal, newGoal);
  const record = { key: r.key, at: r.at, recoveries: 1 };
  assert.deepEqual(r.agent.trace!.loopRecord, record);
  const restored = readTrace(JSON.parse(JSON.stringify(r.agent.trace)))!;
  assert.deepEqual(restored.loopRecord, record);
  r.agent.trace = restored;
  await r.agent.decideTurn();
  assert.equal(r.calls.length, 1);
  assert.ok(r.world(0).includes(newGoal));
});

test("a failed or unreadable reflection never advances a recovery record", async () => {
  for (const think of [{ text: "", fail: new Error("model unavailable") }, "{}"]) {
    const r = setup({ prior: 1, think });
    const log = await reflect(r);
    assert.equal(log.outcome, typeof think === "string" ? "unreadable" : "error");
    assert.ok((r.agent.trace!.loopRecord?.recoveries ?? 0) <= 1);
    assert.deepEqual(r.sent, []);
  }
});

test("a busy thinking slot leaves the pending drop, goal and prior count intact", async () => {
  const r = setup({ prior: 1 });
  const gate = new ThinkGate(1);
  r.A.hooks.thinkGate = gate;
  const plan = await r.agent.decideTurn();
  assert.ok(plan?.kind === "reply" && plan.intervention);
  const before = structuredClone(r.agent.trace);
  const busy = gate.tryAcquire()!;
  try {
    await r.agent.actTurn(plan);
  } finally {
    busy.release();
  }
  assert.equal(r.agent.goal, oldGoal);
  assert.deepEqual(r.agent.trace, before);
  assert.equal(r.thinkCalls.length, 0);
  assert.deepEqual(r.sent, []);
});

test("the recovery and retirement switches are separate opt-ins", async () => {
  const off = setup();
  off.A.cfg.traceLoopRetirement = off.A.cfg.traceLoopRecovery = false;
  const plan = await off.agent.decideTurn();
  assert.ok(plan?.kind === "reply" && !plan.intervention);
  assert.equal(plan.reply.action.type, "look");
  assert.equal(off.calls.length, 1);
  assert.equal(off.agent.goal, oldGoal);
  const recoverOnly = setup({ prior: 2 });
  recoverOnly.A.cfg.traceLoopRetirement = false;
  assert.equal((await reflect(recoverOnly)).outcome, "kept");
});

test("a recovery occupies all six configured thinking turns on the coordinator clock", async () => {
  const r = setup({ clock: true });
  await r.until(() => r.calls.length > 0);
  assert.equal(r.thinkCalls.length, 1);
  assert.equal(r.calls[0].turn - r.thinkCalls[0].turn, 6);
  const log = r.lines.find(l => l.kind === "think");
  assert.equal(log?.trigger, "recovery");
  assert.equal(log?.outcome, "kept");
  assert.equal(r.agent.trace!.loopRecord?.recoveries, 1);
});

test("only the next full recurrence after two successful recoveries requests retirement", async () => {
  const second = setup({ prior: 1 });
  await reflect(second);
  assert.deepEqual(second.agent.trace!.loopRecord, { key: second.key, at: second.at, recoveries: 2 });
  const third = setup({ prior: 2 });
  const plan = await third.agent.decideTurn();
  assert.ok(plan?.kind === "reply" && plan.intervention);
  assert.deepEqual(third.sent, []);
  await third.agent.actTurn(plan);
  assert.equal(third.calls.length, 0);
  assert.equal(third.thinkCalls.length, 0);
  assert.deepEqual(third.sent, ["MTSRETIRE 0 0"]);
});

test("cutting the last reflection from view or making progress resets escalation", async () => {
  const cut = setup({ prior: 2 });
  cut.agent.trace!.turns.shift();
  cut.agent.trace!.dropped++;
  const craft = setup({ prior: 2 });
  craft.agent.trace!.turns.splice(1, 0, {
    name: "use", args: { target: "Clay" }, thought: "", snap: place + "\n\n" + status(),
    world: "You used the Round Stone on the Clay. The Clay became a Wet Clay Bowl.\n\n" + status("Round Stone"),
  });
  for (const r of [cut, craft]) {
    await reflect(r);
    assert.equal(r.agent.trace!.loopRecord?.recoveries, 1);
  }
});

test("a medical emergency between the decision and action cancels retirement", async () => {
  const r = setup({ prior: 2 });
  const plan = await r.agent.decideTurn();
  assert.ok(plan?.kind === "reply" && plan.intervention);
  r.game.world.self!.dying = true;
  await r.agent.actTurn(plan);
  assert.equal(r.thinkCalls.length, 0);
  assert.deepEqual(r.sent, []);
  assert.equal(r.agent.goal, oldGoal);
});

test("urgent conditions and a changed destination leave the decision with the player even after two recoveries", async () => {
  const hurt = setup({ prior: 2 }), interrupted = setup({ prior: 2 }), delivery = setup({ prior: 2 });
  hurt.game.world.self!.dying = true;
  interrupted.agent.trace!.results.push("Your play was interrupted.");
  delivery.agent.trace!.results = ["You put the Wooden Tongs down at (-504, 284)."];
  for (const r of [hurt, interrupted, delivery, setup({ prior: 2, baby: true }), setup({ prior: 2, food: 4 }), setup({ prior: 2, age: 2 })]) {
    const plan = await r.agent.decideTurn();
    assert.ok(plan?.kind === "reply");
    assert.equal(plan.reply.action.type, "look");
    assert.equal(r.calls.length, 1);
    assert.equal(r.thinkCalls.length, 0);
    assert.deepEqual(r.sent, []);
  }
});

test("a long alternating pickup loop in a busy camp can force reflection but never end a life", async () => {
  const r = setup({ alternating: true, prior: 2 });
  const log = await reflect(r);
  assert.equal(log.outcome, "kept");
  const prompt = r.thinkCalls[0].messages.map(m => m.content).join("\n");
  assert.match(prompt, /Over the last 24 actions/);
  assert.ok(!prompt.includes(oldGoal));
  assert.equal(r.agent.goal, newGoal);
  assert.deepEqual(r.sent, []);

  for (const condition of [{ food: 4 }, { baby: true }, { age: 2 }]) {
    const busy = setup({ alternating: true, ...condition });
    const plan = await busy.agent.decideTurn();
    assert.ok(plan?.kind === "reply" && !plan.intervention);
    assert.equal(busy.thinkCalls.length, 0);
    assert.deepEqual(busy.sent, []);
  }
});

function drifting(o: { held?: string; food?: number; baby?: boolean; age?: number } = {}) {
  const r = setup({ ...o, prior: 2 });
  const w = r.game.world;
  const hand = o.held || "Leaf";
  const id = hand === "empty" ? 0 : gd.idByName(hand)!;
  w.self!.held = { ...w.self!.held, id };
  w.heldSince = { t: w.now(), exact: true };
  r.A.cfg.thinkTurns = 6;
  const trace = r.agent.trace!;
  const actions = Array.from({ length: 16 }, (_, i) => ({
    name: "use", args: { x: -493, y: 215-i }, thought: "Let me get the leaf!",
    world: `You walked 1 tile to (-493, ${216-i}). Nothing happened: the tile at (-493, ${215-i}) is empty.\n\n` + status(hand),
    snap: place + "\n\n" + status(hand),
  }));
  trace.turns = [trace.turns[0], ...actions];
  const last = trace.turns.at(-1)!;
  const draft = last.world!;
  trace.results = [draft.split("\n")[0]];
  last.world = last.snap = null;
  trace.loopRecord!.key = FAILED_USES;
  return r;
}

test("failed uses can trigger a fresh thought with a slow timer, never retirement or replay of the failed intent", async () => {
  for (const held of ["Leaf", "empty", "Stone"]) {
    const r = drifting({held});
    r.A.cfg.thinkTurns = 1;
    const log = await reflect(r);
    assert.equal(log.outcome, "kept");
    const prompt = r.thinkCalls[0].messages.map(m => m.content).join("\n");
    assert.match(prompt, /different tiles over the last 16 actions/);
    assert.ok(!prompt.includes(oldGoal) && !prompt.includes("Let me get the leaf!"));
    assert.equal(r.agent.goal, newGoal);
    assert.equal(r.events.filter(e => e.data?.loopRecovery?.stage === "started").length, 1);
    assert.deepEqual(r.sent, []);
  }
});

test("a failed-use intervention must be safe at decision time and again in the action slot", async () => {
  const changed = drifting();
  const plan = await changed.agent.decideTurn();
  assert.ok(plan?.kind === "reply" && plan.intervention);
  changed.game.world.self!.held.id = gd.idByName("Ember Leaf")!;
  await changed.agent.actTurn(plan);
  assert.equal(changed.thinkCalls.length, 0);
  assert.equal(changed.agent.goal, oldGoal);
  const upperBound = drifting();
  upperBound.game.world.heldSince!.exact = false;
  const disabled = drifting();
  disabled.A.cfg.traceLoopRecovery = false;
  for (const r of [upperBound, disabled, drifting({ food: 4 }), drifting({ baby: true }),
      drifting({ age: 2 }), drifting({held:"Bite Wound"}), drifting({held:"Gooseberry"}), drifting({held:"Ember Leaf"})]) {
    const ordinary = await r.agent.decideTurn();
    assert.ok(ordinary?.kind === "reply" && !ordinary.intervention);
    assert.equal(r.thinkCalls.length, 0);
    assert.deepEqual(r.sent, []);
  }
});

test("an operator request replaces a pending third lap once, with no retirement strike", async () => {
  const r = setup({ prior: 2 });
  r.A.hooks.turns.n = () => 5300;
  r.agent.reviewReflectUntil = 5300;
  assert.equal(r.agent.reviewReflectUntil, 5300);
  const log = await reflect(r);
  assert.equal(r.agent.reviewReflectUntil, undefined);
  assert.equal(log.loopRecovery.key, "review-reflection");
  assert.equal(log.loopRecovery.recoveries, 0);
  assert.equal(r.agent.trace!.loopRecord, undefined);
  const prompt = r.thinkCalls[0].messages.map(m => m.content).join("\n");
  assert.match(prompt, /Take a moment to look around/);
  assert.ok(!prompt.includes(oldGoal));
  const ordinary = await r.agent.decideTurn();
  assert.ok(ordinary?.kind === "reply" && !ordinary.intervention);
  assert.equal(r.thinkCalls.length, 1);
  assert.deepEqual(r.sent, []);
});

test("a review is bound to the current life, expires by absolute game round and respects hunger", async () => {
  for (const mode of ["expired", "changed life", "cancelled", "hungry", "busy", "expired after decision"]) {
    const r = setup(mode === "hungry" ? { food: 4 } : {});
    // No automatic detector candidate in this scenario.
    r.agent.trace!.turns.splice(0, 15);
    let round = 5298;
    r.A.hooks.turns.n = () => round;
    r.agent.reviewReflectUntil = 5300;
    if (mode === "expired") round = 5301;
    if (mode === "changed life") r.A.lifeSeq++;
    if (mode === "cancelled") r.agent.reviewReflectUntil = undefined;
    const plan = await r.agent.decideTurn();
    assert.ok(plan?.kind === "reply");
    if (mode === "busy" || mode === "expired after decision") {
      assert.ok(plan.intervention);
      const gate = new ThinkGate(1);
      r.A.hooks.thinkGate = gate;
      const slot = mode === "busy" ? gate.tryAcquire() : null;
      if (!slot) round = 5301;
      await r.agent.actTurn(plan);
      slot?.release();
    } else assert.ok(!plan.intervention);
    assert.equal(r.agent.reviewReflectUntil, mode === "hungry" || mode === "busy" ? 5300 : undefined);
    assert.equal(r.agent.goal, oldGoal);
    assert.equal(r.thinkCalls.length, 0);
    assert.deepEqual(r.sent, []);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import { emptyTrace, traceMessages, type TraceTurn } from "./trace.ts";
import { traceFreeHands } from "./trace-stall.ts";

test("calls-only view leaves all calls, goal text, think summaries and receipts in place", () => {
  const saved = { ...emptyTrace(), opening: "Arrived.", turns: [
    { name: "set_goal", args: { text: "Find soil." }, thought: "My plan.", world: "Goal saved.", snap: null },
    { name: "think", args: {}, thought: "Reconsider.", world: "You thought for 6 turns. Check the basket.", snap: null },
    { name: "use", args: { target: "Basket" }, thought: "I know.", world: null, snap: null },
  ] };
  const copy = structuredClone(saved);
  const render = (callsOnly?: boolean) => traceMessages("Rules", saved, "Hands: empty.", { toolResponse: true, callsOnly });
  const original = render(), once = render(true);
  assert.deepEqual(once, original.map(m => m.role === "assistant" ? { ...m, content: m.content.slice(m.content.indexOf("<tool_call>")) } : m));
  assert.deepEqual(saved, copy);
  assert.deepEqual(render(false), original);
});

test("two laps of a failed action and look change only the stalled request, with a trace marker", async () => {
  const gd = new GameData();
  const lap = [call("drop", {}, "Put it down."), call("look", {}, "Check again.")];
  for (const variant of ["actions", "off"]) {
    const r = traceRig({
      gd, players: [{id: 1, x: 0, y: 0, age: 23, held: 0, female: true}], food: 15,
      decisions: [...lap, ...lap, call("set_goal", { text: "Find food." }, "Change plans."), call("look", {}, "New plan.")],
      over: { traceLoopIntervention: variant, traceThought: "required", traceRepeatGuard: true },
    });
    const observed: number[] = [];
    const gauge = r.A.traceGauge;
    const observe = gauge.observe.bind(gauge);
    gauge.observe = (chars: number, tokens: number) => {
      observed.push(r.calls.length);
      observe(chars, tokens);
    };
    await r.until(() => r.lines.filter(l => l.reply).length >= 6);
    assert.deepEqual(observed.filter(i => i <= 6), variant === "actions" ? [1, 2, 3, 4, 6] : [1, 2, 3, 4, 5, 6]);
    const exposed = r.lines.filter(l => l.trace?.loopIntervention);
    assert.deepEqual(exposed.map(l => [l.trace.loopIntervention, l.trace.loopPeriod]), variant === "actions" ? [["actions", 2]] : []);
    const first = r.calls[1]!.messages[2]!.content;
    assert.match(first, /^Put it down\./);
    assert.equal(r.calls[3]!.messages[2]!.content, first);
    assert.equal(r.calls[4]!.messages[2]!.content, variant === "actions" ? first.slice(first.indexOf("<tool_call>")) : first);
    assert.equal(r.calls[5]!.messages[2]!.content, first);
    assert.equal(r.calls[4]!.messages.length, 10);
    assert.deepEqual(r.calls[4]!.opts, r.calls[3]!.opts);
  }
});

test("when the next decision is think, its deliberation and follow-up both retain the full history", async () => {
  const lap = [call("drop", {}, "Put it down."), call("look", {}, "Check again.")];
  const r = traceRig({
    gd: new GameData(), players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }], food: 15,
    decisions: [...lap, ...lap, call("think", {}, "Consider."), call("look", {}, "Check.")],
    thinks: ["I need to get food."],
    over: { traceLoopIntervention: "actions", traceThought: "required", traceRepeatGuard: true },
  });
  await r.until(() => r.calls.length >= 6);
  assert.match(r.calls[4]!.messages[2]!.content, /^<tool_call>/);
  assert.match(r.thinkCalls[0]!.messages[2]!.content, /^Put it down\./);
  assert.match(r.calls[5]!.messages[2]!.content, /^Put it down\./);
  assert.equal(r.lines.filter(l => l.trace?.loopIntervention).length, 1);
});

test("rotating stakes twice on a single tile triggers the calls-only view for the next decision", async () => {
  const gd = new GameData();
  const states = ["Stakes", "Floor Stakes", "Auto-Orienting Wall Stakes", "Free-standing North-South Wall Stakes", "Free-standing Corner Wall Stakes", "Pit Stakes"];
  const lap = states.map(target => call("use", { target }, "Turn again."));
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 23, held: gd.idByName("Stone")!, female: true }], food: 15,
    tiles: [[1, 0, "Stakes"]],
    decisions: [...lap, ...lap, call("set_goal", { text: "Find food." }, "Change plans."), call("look", {}, "Look around.")],
    over: { traceLoopIntervention: "actions", traceThought: "required", traceCraftingHelp: true },
  });
  await r.until(() => r.lines.filter(l => l.reply).length >= 14);
  const marked = r.lines.filter(l => l.trace?.loopIntervention);
  assert.deepEqual(marked.map(l => l.trace.loopPeriod), [6]);
  assert.match(r.calls[11]!.messages[2]!.content, /^Turn again\./);
  assert.match(r.calls[12]!.messages[2]!.content, /^<tool_call>/);
  assert.match(r.calls[13]!.messages[2]!.content, /^Turn again\./);
});

test("a material reminder reaches only the stalled request and is logged exactly as seen", async () => {
  const states = ["Paving Direction South", "Paving Direction West", "Paving Direction North", "Paving Direction East"];
  const lap = states.map(target => call("use", { target }, "Change direction."));
  const r = traceRig({
    gd: new GameData(), players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }], food: 15,
    tiles: [[1, 0, states[0]]],
    decisions: [...lap, ...lap, ...lap, call("set_goal", { text: "Find food." }, "Change plans."), call("look", {}, "New plan.")],
    over: { traceLoopIntervention: "actions", traceThought: "required", traceCraftingHelp: true },
  });
  await r.until(() => r.lines.filter(l => l.reply).length >= 14);
  const marked = r.lines.filter(l => l.trace?.materialLaps);
  assert.deepEqual(marked.map(l => [l.trace.loopPeriod, l.trace.materialLaps]), [[4, 3]]);
  const request = r.calls[12]!.messages;
  assert.match(request[2]!.content, /^<tool_call>/);
  assert.match(marked[0].observation, /same 4-step pattern at least 3 times.*Paving Direction South.*\n\nHands: empty/);
  assert.equal(request.at(-1)!.content, "<tool_response>\n" + marked[0].observation + "\n</tool_response>");
  assert.match(r.calls[13]!.messages[2]!.content, /^Change direction\./);
  assert.doesNotMatch(JSON.stringify(r.calls[13]!.messages), /same 4-step pattern/);
});

test("a blocked baby pickup and an occupied drop get one-request help, preserving urgent alerts and actual actions", async () => {
  const gd = new GameData();
  const pickup = call("pick_up_baby", { person: "my baby" }, "I will nurse her.");
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 23, held: gd.idByName("Straight Branch")!, female: true },
      { id: 3, x: 1, y: 1, age: 1, held: 0, female: true, motherId: 1 }],
    tiles: [[1, 0, "Pine Needles"], [2, 1, "Wild Gooseberry Bush"]], food: 4,
    setup: g => {
      // FakeGame implements occupied swaps under DROP only. Route the
      // simulated server's SWAP command to that handler in this test.
      g.dropSwaps = true;
      const conn = g.conn;
      Object.defineProperty(g, "conn", { value: { send: (cmd: string) => conn.send(cmd.replace(/^SWAP /, "DROP ")) } });
    },
    hooks: { foodOf: (id: number) => id === 3 ? { food: 1, cap: 5 } : null },
    decisions: [pickup, call("drop", { x: 1, y: 0 }, "Use this spot."), call("drop", {}, "Try empty ground."), pickup, call("look", {}, "Look.")],
    over: { traceLoopIntervention: "actions", traceThought: "required", traceRepeatGuard: true, traceHungerAssist: true },
  });
  await r.until(() => r.calls.length >= 5);
  assert.match(r.world(1), /Nothing happened: your hands are full \(holding Straight Branch\)/);
  assert.match(r.world(2), /picked up the Pine Needles that was lying there\.\nThat was a swap/);
  for (const i of [1, 2]) {
    assert.match(r.world(i), /call drop with \{\} \(no target or coordinates\).*\n[\s\S]*You are very hungry.*\n\nHands:/);
    assert.ok(r.calls[i]!.messages.filter(m => m.role === "assistant").every(m => m.content.startsWith("<tool_call>")));
    assert.match(r.calls[i]!.messages[1]!.content, /Your baby is crying with hunger/);
  }
  assert.deepEqual(r.lines.filter(l => l.trace?.freeHands).map(l => l.trace.freeHands), ["blocked", "swap"]);
  assert.match(r.world(3), /Hands: empty/);
  assert.match(r.calls[3]!.messages[2]!.content, /^I will nurse her\./);
  assert.doesNotMatch(JSON.stringify(r.calls[3]!.messages), /call drop with \{\}/);
  assert.equal(r.game.tile(1, 0), gd.idByName("Straight Branch"));
  assert.equal(r.game.world.self!.held.id, -3);
});

test("targeted swaps need a care cue or two verified reversals on the same tile", () => {
  const exchange = (a: string, b: string, x = -7): TraceTurn => ({
    name: "drop", args: { x, y: 3 }, thought: "", snap: null,
    world: "You put the " + a + " down at (" + x + ", 3) and picked up the " + b + " that was lying there.\n\nHands: " + b + ". Food: 7 of 20. Heat: very cold.",
  });
  const a = exchange("Straight Branch", "Pine Needles"), b = exchange("Pine Needles", "Straight Branch");
  const blocked = { ...a, name: "pick_up_baby", world: 'Nothing happened: your hands are full (holding Straight Branch). Use "drop" first.' };
  const check = (turns: TraceTurn[], cry = false) => {
    const t = turns.at(-1)!;
    return traceFreeHands([...turns.slice(0, -1), { ...t, world: null }], t.world!, cry);
  };
  assert.equal(check([a]), null);
  assert.equal(check([a, b]), null);
  assert.equal(check([a, b, a]), "reversal");
  assert.equal(check([a, b, exchange("Straight Branch", "Pine Needles", 5)]), null);
  assert.equal(check([a, b, exchange("Straight Branch", "Stone")]), null);
  assert.equal(check([a, b, { ...a, world: a.world!.replace("\n\n", "\nPine Needles in your hands gone in 2 turns.\n\n") }]), null);
  assert.equal(check([{ ...a, world: a.world!.replace("You put", "You walked 2 tiles to (-7, 4) and put") }], true), "swap");
  assert.equal(check([blocked]), "blocked");
  assert.equal(check([blocked, a]), "swap");
  assert.equal(check([blocked, a, b]), "swap");
  assert.equal(check([blocked, { ...a, name: "look" }, a]), null);
  assert.equal(check([{ ...blocked, world: "Nothing happened: nobody in view is my baby." }], true), null);
  assert.equal(check([{ ...a, world: a.world!.replace("Hands: Pine Needles", "Hands: empty") }], true), null);
  assert.equal(check([{ ...a, world: "You tried to put the Straight Branch down at (-7, 3). You now hold a Stone.\n\nHands: Stone. Food: 4 of 20. Heat: cold." }], true), null);
});

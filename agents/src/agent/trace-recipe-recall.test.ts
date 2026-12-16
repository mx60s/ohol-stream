import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";
import { commitTurn, cutWindow, emptyTrace, readTrace, selectTraceRecipe, traceMessages, traceNativeMessages, type TraceSaved } from "./trace.ts";
import { recallAll, recallTopic, type RecallCtx } from "./traceview.ts";

const gd = new GameData();
function life(decisions: string[] = []) {
  return traceRig({ gd, decisions, food: 10, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }] });
}
function recallContext() {
  const { A, game } = life();
  return A.recallCtx(A.viewCtx(game.world)) as RecallCtx;
}

test("the teacher's fire queries yield the game's real fire recipe, and a location question only uses observed places", () => {
  const c = recallContext();
  const recipe = search(gd, "Fire");
  assert.ok(recipe.kind === "steps" && recipe.steps.length);
  for (const topic of ["fire", "fire making", "fire start", "start fire", "Fire Kit", "how do I start a campfire?"]) {
    const response = recallTopic(topic, c, 20);
    assert.match(response, /Fire\.\nHow it is made/);
    assert.ok(response.includes(recipe.steps.at(-1)!));
  }
  c.places.Fire = { id: gd.idByName("Fire")!, at: [[2, 1]] };
  assert.match(recallTopic("fire", c, 22), /you looked this up at 20/);
  assert.match(recallTopic("where is the fire", c, 22), /Warmth you have seen: Fire/);
  assert.doesNotMatch(recallTopic("where is the fire", c, 22), /How it is made/);
  assert.doesNotMatch(recallTopic("warmth", c, 22), /How it is made/);
  assert.doesNotMatch(recallTopic("fire extinguisher", c, 22), /How it is made/);
  assert.match(recallTopic("me", c, 22), /You are/);
});

test("clothing recall offers actual wearable catalog entries and the recipe for the simplest example", () => {
  const c = recallContext();
  const response = recallTopic("how to make warm clothes", c, 20);
  assert.equal(response, recallTopic("clothing", c, 20));
  const names = /^Things you can wear include (.+?)\./.exec(response)![1].split(", ");
  assert.ok(names.length >= 2 && names.length <= 4);
  for (const name of names) {
    const obj = gd.get(gd.idByName(name)!)!;
    assert.ok("hbts".includes(obj.clothing) && obj.rValue > 0);
  }
  const recipe = search(gd, names[0]);
  assert.ok(recipe.kind === "steps" && recipe.steps.length);
  assert.ok(response.includes(recipe.steps.at(-1)!));
  assert.match(recallTopic("footwear", c, 20), /Rabbit Fur Shoe/);
  assert.match(recallTopic("cloth", c, 20), /^Loom with Cloth\./);
});

test("close catalog names resolve without giving a made-up item, and ambiguous matches ask for an actual name", () => {
  const c = recallContext();
  assert.match(recallTopic("stone sharp", c, 20), /^Sharp Stone\./);
  assert.match(recallTopic("Needle with Thread", c, 20), /^Needle and Thread\./);
  assert.match(recallTopic("hat", c, 20), /could be:.*Rabbit Fur Hat.*Straw Hat/);
  assert.doesNotMatch(recallTopic("sparks", c, 20), /How it is made/);
  assert.match(recallTopic("Silk pajamas", c, 20), /You know nothing called/);
});

test("an ordinary recall action places the actual recipe in the agent's next world message", async () => {
  const r = life([call("recall", { topic: "fire making" }, "I need a recipe."), call("look", {}, "I will look.")]);
  await r.until(() => r.calls.length >= 2);
  assert.match(r.world(1), /Fire\.\nHow it is made/);
  assert.match(r.world(1), /Kindling on Burning Tinder: .*it becomes Fire/);
});

function stepsFor(title: string) {
  const recipe = search(gd, title);
  assert.equal(recipe.kind, "steps");
  return { title, steps: recipe.steps };
}

function craftingLife(decisions: Step[], over: Record<string, unknown> = {}) {
  return traceRig({ gd, decisions, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
    over: { traceCraftingHelp: true, traceTurnsMax: 3, traceTurnsKeep: 1, ...over } });
}

test("the recipe stays open, refreshes on request, and can be switched or closed", async () => {
  const fire = stepsFor("Fire").steps.join("\n");
  const hatchet = stepsFor("Stone Hatchet").steps.join("\n");
  assert.equal(fire.split("\n").length, 21);
  const recall = (topic: string) => call("recall", { topic });
  const r = craftingLife([recall("fire"), recall("me"), recall("fire making"), call("look"), recall("warmth"),
    recall("clothes"), call("look"), recall("Stone Hatchet"), call("look"), recall("clear recipe"),
    call("look"), call("look"), call("look"), call("look"), call("look")]);
  await r.until(() => r.calls.length >= 15);
  assert.equal(r.calls.length >= 15, true);
  const messages = r.calls.map(c => c.messages.map(m => m.content).join("\n"));
  assert.ok(!messages[0].includes(fire));
  assert.ok(r.world(1).includes(fire));
  assert.match(r.world(1), /keep this recipe open/);
  assert.match(r.world(3), /keeping the Fire recipe open/);
  assert.ok(r.world(3).includes(fire));
  for (const [i, prompt] of messages.entries()) {
    if (i < 1 || i >= 8) continue;
    const copies = i === 3 ? 2 : 1;
    assert.equal(prompt.split(fire).length - 1, copies);
    assert.equal(prompt.split("Each step is shown once.").length - 1, copies);
  }
  assert.ok(r.world(8).includes(hatchet));
  assert.doesNotMatch(r.world(8), /Each step is shown once/);
  assert.match(r.world(10), /You closed the Stone Hatchet recipe/);
  assert.ok(!messages[14].includes(fire) && !messages[14].includes(hatchet));
  assert.equal(r.agent.trace?.recipe, undefined);
  const selections = r.lines.filter(l => l.trace && l.observation).slice(0, 11).map(l => l.trace.openRecipe);
  assert.deepEqual(selections, [undefined, "Fire", "Fire", "Fire", "Fire", "Fire", "Fire", "Fire", "Stone Hatchet", "Stone Hatchet", undefined]);
  const control = life([recall("Fire"), call("look")]);
  await control.until(() => control.calls.length >= 2);
  assert.match(control.world(1), /First, 9 earlier steps/);
  assert.ok(!control.world(1).includes(fire));
  assert.equal(control.agent.trace?.recipe, undefined);
});

test("recall records holding a thing without guessing whether it was made on the ground", () => {
  const c = recallContext();
  const name = "Tied Short Shaft";
  assert.doesNotMatch(recallTopic(name, c, 20), /You have (not )?(held|made)/);
  assert.match(recallTopic(name, { ...c, held: [name] }, 21), /You have held one\./);
});

test("Tied Short Shaft refresh shows roles and steps now, preserving prior receipts and the current hand", async () => {
  const name = "Tied Short Shaft", steps = stepsFor(name).steps.join("\n");
  const lookup = call("recall", { topic: name });
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: gd.idByName("Thread")!, female: true }],
    tiles: [[1, 0, "Short Shaft"], [2, 0, "Rope"]], over: { traceCraftingHelp: true },
    decisions: [lookup, call("use", { target: "Short Shaft" }), lookup, call("look"), call("look")],
  });
  await r.until(() => r.calls.length >= 5);
  const refresh = r.world(3);
  assert.ok(refresh.includes(steps));
  assert.match(refresh, /A is what you hold or bare hands. B is the target/);
  assert.match(refresh, /Rope on Short Shaft: .*it becomes Tied Short Shaft/);
  assert.match(refresh, /Hands: Thread\./);
  assert.match(refresh, /Where you have seen the parts: .*Rope/);
  const prev = r.calls[2].messages, now = r.calls[3].messages, next = r.calls[4].messages;
  assert.deepEqual(now.slice(0, prev.length), prev);
  assert.deepEqual(next.slice(0, now.length - 1), now.slice(0, -1));
  assert.equal(next[now.length - 1].content, refresh.split("\n").filter(line => !line.startsWith("- ")).join("\n"));
  assert.equal(r.agent.trace?.turns.filter(turn => turn.recipe).length, 1);
  assert.equal(next.filter(m => m.content.includes(steps)).length, 1);
  assert.match(r.world(2), /a Thread does nothing on a Short Shaft/);
});

test("a long recipe refresh keeps intervening receipts on both wires, including after a normal cut", async () => {
  const title = "Photograph", steps = stepsFor(title).steps.join("\n");
  assert.ok(steps.split("\n").length > 300);
  for (const native of [false, true]) {
    const step = (name: string, args = {}) => native
      ? { text: "", toolCalls: [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }], finishReason: "tool_calls" }
      : call(name, args);
    const lookup = step("recall", { topic: title });
    const r = traceRig({
      gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }], tiles: [[1, 0, "Stone"]],
      over: { traceCraftingHelp: true, llmMaxModelLen: 16384,
        ...(native && { traceWire: "native", traceTurnsMax: 3, traceTurnsKeep: 2 }) },
      server: { limit: 16384, tokensPerChar: 0.27 },
      decisions: [lookup, step("look"), step("use", { target: "Stone" }), step("drop"), lookup, step("look"), step("look")],
    });
    await r.until(() => r.calls.length >= 7);
    assert.equal(r.refused, 0);
    const texts = (i: number) => {
      const wire = native ? r.calls[i].opts.wire! : r.calls[i].messages;
      return wire.map((m: any) => Array.isArray(m.content) ? m.content[0].text : m.content ?? "");
    };
    const now = texts(5), next = texts(6);
    assert.ok(now.at(-1).includes(steps));
    assert.equal(now.filter(s => s.includes(steps)).length, 1);
    assert.match(now.join("\n"), /You picked up the Stone\.[\s\S]*You put the Stone down/);
    assert.equal(now.length, native ? 8 : 12, "only the scheduled cut applied");
    assert.ok(next[native ? 1 : 3].includes(steps), "the original anchor survives intact");
    assert.equal(next.filter(s => s.includes(steps)).length, 1);
    assert.ok(!next.join("\n").includes("Earlier recipe steps omitted"));
  }
});

test("compaction anchors the recipe known at that boundary on both wires, never a later lookup", () => {
  const t = emptyTrace();
  const fire = stepsFor("Fire"), hatchet = stepsFor("Stone Hatchet");
  const commit = (name: string, world: string, snap: string) =>
    commitTurn(t, world, snap, { name, args: {}, thought: "I will decide." }, { max: 50, keep: 25, years: "" });
  const cut = (keep: number) => cutWindow(t, { max: keep, keep, years: "" });
  commit("look", "Opening", "Opening");
  commit("recall", "I looked.", "Before fire");
  selectTraceRecipe(t, fire);
  commit("look", fire.steps.join("\n"), "After fire");
  commit("recall", "I looked again.", "Before hatchet");
  selectTraceRecipe(t, hatchet);
  commit("look", hatchet.steps.join("\n"), "After hatchet");
  function verifyBothWires(state: TraceSaved, fireCount: number, hatchetCount: number) {
    for (const options of [{ toolResponse: false }, { toolResponse: true }, { toolResponse: true, thoughtArg: true }]) {
      const messages = traceMessages("System", state, "Next", options);
      assert.equal(messages.filter(m => m.content.includes(fire.steps.join("\n"))).length, fireCount);
      assert.equal(messages.filter(m => m.content.includes(hatchet.steps.join("\n"))).length, hatchetCount);
    }
    for (const cache of [false, true]) {
      const raw = traceNativeMessages("System", state, "Next", { cache }) as { content: string | { text: string }[] | null }[];
      const texts = raw.map(m => Array.isArray(m.content) ? m.content[0].text : m.content ?? "");
      assert.equal(texts.filter(m => m.includes(fire.steps.join("\n"))).length, fireCount);
      assert.equal(texts.filter(m => m.includes(hatchet.steps.join("\n"))).length, hatchetCount);
    }
  }
  assert.equal(cut(3), 1);
  assert.equal(t.opening, "Before fire");
  verifyBothWires(t, 1, 1);
  assert.equal(cut(2), 1);
  assert.ok(t.opening!.includes(fire.steps.join("\n")));
  assert.ok(!t.opening!.includes(hatchet.steps.join("\n")));
  verifyBothWires(readTrace(JSON.parse(JSON.stringify(t)))!, 1, 1);
  assert.equal(cut(0), 2);
  verifyBothWires(t, 0, 1);
  commit("recall", "Now", "Before closing");
  selectTraceRecipe(t, null);
  commit("look", "You closed it.", "After closing");
  assert.equal(cut(0), 2);
  assert.equal(t.opening, "After closing");
  verifyBothWires(readTrace(JSON.parse(JSON.stringify(t)))!, 0, 0);
  verifyBothWires(emptyTrace(), 0, 0);
});

test("a saved life keeps its open recipe after the original result leaves the window; a different life has none", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "trace-open-recipe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { logDir: dir, runId: "test-recipe", traceTurnsMax: 2, traceTurnsKeep: 1 };
  const turns = [call("recall", { topic: "Fire" }), ...Array(6).fill(call("look"))];
  const original = craftingLife(turns, options);
  await original.until(() => original.calls.length >= 6);
  const all = stepsFor("Fire").steps.join("\n");
  assert.ok(original.agent.trace?.opening?.includes(all));
  original.A.saveState(true);
  const resumed = craftingLife([call("look")], options);
  assert.ok(resumed.A.restoreState(resumed.game.world, 1).st);
  await resumed.until(() => resumed.calls.length >= 1);
  assert.equal(resumed.calls[0].messages.filter(m => m.content.includes(all)).length, 1);
  assert.equal(resumed.agent.trace?.recipe?.title, "Fire");
  assert.equal(resumed.A.restoreState(resumed.game.world, 2).st, null);
  assert.equal(resumed.agent.trace?.recipe, undefined);
  assert.equal(resumed.agent.trace?.opening, null);
});

test("even two long endgame lookups in a row allow another decision and can be closed", async () => {
  const photograph = stepsFor("Photograph").steps.join("\n");
  const radio = stepsFor("Low Frequency Marconi Receiver").steps.join("\n");
  const decision = (topic: string) => call("recall", { topic });
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
    over: { traceCraftingHelp: true, llmMaxModelLen: 16384 }, server: { limit: 16384, tokensPerChar: 0.27 },
    decisions: [decision("Photograph"), decision("Low Frequency Marconi Receiver"), decision("clear recipe"), call("look")],
  });
  await r.until(() => r.calls.length >= 4);
  assert.ok(r.world(1).includes(photograph));
  assert.ok(r.world(2).includes(radio));
  assert.ok(!r.calls[2].messages.some(m => m.content.includes(photograph)));
  assert.match(r.world(3), /You closed the Low Frequency Marconi Receiver recipe/);
  assert.equal(r.refused, 0);
  assert.equal(r.agent.trace?.recipe, undefined);
});

test("using the shaft on the rope reports how to reverse them without making the bow", async () => {
  const shaft = gd.idByName("Small Curved Shaft")!;
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: shaft, female: true }],
    tiles: [[1, 0, "Rope"]], decisions: [call("use", { target: "Rope" }), call("look")],
  });
  await r.until(() => r.calls.length >= 2);
  assert.match(r.world(1), /Nothing happened: a Small Curved Shaft does nothing on a Rope\. Hold the Rope and use it on the Small Curved Shaft to make a Bow Drill Bow on the ground\./);
  assert.equal(r.game.world.self!.held.id, shaft);
  assert.equal(r.game.world.objAt(1, 0).id, gd.idByName("Rope"));
});

test("recalling a life distinguishes a goal still to be chosen from an existing goal", () => {
  const c = recallContext();
  for (const read of [() => recallAll(c), () => recallTopic("me", c, 20)]) {
    c.goal = null;
    assert.match(read(), /You have no goal yet\./);
    c.goal = "Meet my family.";
    assert.match(read(), /Your goal: Meet my family\./);
    assert.doesNotMatch(read(), /no goal/);
  }
});

test("a consulted component retains one larger recipe across sibling lookups and cuts", async () => {
  const recall = (topic: string) => call("recall", { topic });
  const r = craftingLife([recall("fire"), recall("Fire Bow Drill"), recall("Short Shaft"),
    recall("Rope"), recall("Thread"), call("look"), recall("Kindling"), recall("Kindling"),
    recall("basket"), recall("clear recipe"), recall("Thread"), call("look")]);
  await r.until(() => r.calls.length >= 12);
  const traces = r.lines.filter(l => l.trace && l.observation).slice(0, 12).map(l => l.trace);
  assert.deepEqual(traces.map(t => [t.openRecipe, t.parentRecipe]), [
    [undefined, undefined], ["Fire", undefined], ["Fire Bow Drill", "Fire"], ["Short Shaft", "Fire"],
    ["Rope", "Fire"], ["Thread", "Fire"], ["Thread", "Fire"], ["Kindling", "Fire"], ["Kindling", "Fire"],
    ["Basket", undefined], [undefined, undefined], ["Thread", undefined],
  ]);
  assert.ok(traces[7].cuts > 0);
  assert.ok(r.world(7).includes(stepsFor("Kindling").steps.join("\n")));
  assert.doesNotMatch(r.world(9), /earlier Fire recipe/);
});

test("only a previously consulted parent persists after a save, including outside the fire tree", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "parent-recipe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { logDir: dir, runId: "test-parent" };
  const original = craftingLife([call("recall", { topic: "Stone Hoe" }), call("recall", { topic: "Rope" }),
    ...Array(5).fill(call("look"))], options);
  await original.until(() => original.calls.length >= 6);
  assert.equal(original.agent.trace?.recipe?.parent, "Stone Hoe");
  original.A.saveState(true);
  const resumed = craftingLife([call("look")], options);
  assert.ok(resumed.A.restoreState(resumed.game.world, 1).st);
  await resumed.until(() => resumed.calls.length >= 1);
  assert.equal(resumed.agent.trace?.recipe?.parent, "Stone Hoe");
  assert.equal(resumed.agent.trace?.recipe?.title, "Rope");
  assert.equal(resumed.A.restoreState(resumed.game.world, 2).st, null);
  assert.equal(resumed.agent.trace?.recipe, undefined);
});

test("hunger and a mother's heard cry leave the project open without competing suggestions", async () => {
  for (const reason of ["low food", "baby", "neither"]) {
    const r = traceRig({
      gd, players: [{ id: 1, x: 0, y: 0, age: 25, female: true, held: 0 },
        { id: 3, x: 2, y: 0, age: 1, female: true, held: 0, motherId: 1 }],
      tiles: [[1, 2, "Milkweed"], [1, 1, "Ember Shaft"]], food: reason === "low food" ? 2 : 14,
      over: { traceCraftingHelp: true, traceHungerAssist: true },
      hooks: { foodOf: (id: number) => id === 3 ? { food: reason === "baby" ? 1 : 5, cap: 5 } : null },
      decisions: [call("recall", { topic: "Fire" }), call("look"), call("look")],
    });
    await r.until(() => r.calls.length >= 3);
    if (reason === "baby") assert.match(r.world(0), /Your baby is crying with hunger/);
    if (reason === "low food") assert.match(r.world(2), /You are starving/);
    assert.match(r.world(2), /Ember Shaft at .* becomes Long Straight Shaft/);
    assert.equal(r.agent.trace?.recipe?.title, "Fire");
    const options = /Possible uses nearby|Prepare before timed steps|Fire recipe\./;
    if (reason === "neither") assert.match(r.world(2), options);
    else assert.doesNotMatch(r.world(2), options);
  }
});

test("a planting or watering lookup resolves seed names, with menus for broad goals", () => {
  const c = recallContext(), selected: string[] = [];
  const ask = (topic: string) => recallTopic(topic, c, 20, title => { selected.push(title); return false; });
  for (const topic of ["planting seeds", "farming", "planting in Fertile Soil Deposit", "how do I plant seeds?"])
    assert.match(ask(topic), /Planting recipes include Dry Planted/);
  for (const topic of ["Construct a shelter", "stable shelter structure", "shelter framework"])
    assert.match(ask(topic), /Wall recipes include .*Adobe Wall.*Pine Wall/);
  assert.deepEqual(selected, []);
  assert.match(ask("plant Carrot Seed Head"), /Carrot Seed Head on Deep Tilled Row.*Dry Planted Carrots/);
  assert.match(ask("planting wheat"), /Wheat Seed Head on Deep Tilled Row/);
  assert.match(ask("Milkweed Seed planting"), /Milkweed Seed on Deep Tilled Row/);
  assert.match(ask("how to water carrots"), /Bowl of Water on Dry Planted Carrots/);
  assert.deepEqual(selected, ["Dry Planted Carrots", "Dry Planted Wheat", "Dry Planted Milkweed Seed", "Wet Planted Carrots"]);
  assert.doesNotMatch(ask("planting with leaves"), /Dry Planted/);
  assert.doesNotMatch(ask("where is my shelter"), /Wall recipes/);
  assert.match(ask("water"), /water/i);
  assert.match(ask("carrot seed head"), /^Carrot Seed Head/);
});

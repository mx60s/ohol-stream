import assert from "node:assert/strict";
import test from "node:test";
import { GameData } from "../game/gameData.ts";
import { goalCue, statedTopics } from "./trace-goal-cue.ts";
import { readTrace, type TraceSaved } from "./trace.ts";
import { call, traceRig, type RigOptions } from "./trace-rig.ts";
import { recallTopic } from "./traceview.ts";

const gd = new GameData();
const adult = { id: 1, x: 0, y: 0, age: 20, held: 0, female: true };
const cases: [string, string[]][] = [
  ["Create Fire Bow Drill to make a Firebrand.", ["Fire Bow Drill", "Firebrand"]],
  ["Craft a Stone Hatchet with Rope.", ["Stone Hatchet"]],
  ["Start a fire.", ["Fire"]],
  ["Build an Adobe Wall.", ["Adobe Wall"]],
  ["Craft a Rope. Create a Thread. I need to make Rope.", ["Rope", "Thread"]],
  ["Gather to craft a Backpack.", ["Backpack"]],
  ["Creating a Basket of Soil with friends.", ["Basket of Soil"]],
  ["Make a Carrot Row.", ["Carrot Row"]],
  ["Start a farm or build a shelter.", ["farm", "shelter"]],
  ["Create a Tied Short Shaft, then craft a Stone Hatchet.", ["Tied Short Shaft", "Stone Hatchet"]],
];
test("exact craft goals in stated order, including compound titles", () => {
  for (const [goal, target] of cases) assert.deepEqual(statedTopics(gd, goal), target, goal);
});

test("ignore false matches, speculation, delegation, abandoned plans and natural objects", () => {
  for (const goal of [
    "Start a fire-drill workshop.", "Build a Fire Stick.", "Use a Fire Bow Drill on a Long Straight Shaft.",
    "Collect a Firebrand.", "Don't build a wall. Avoid making a Fire.", "He wants to start a Fire.",
    "I won't make Rope.", "I don’t want to make a Fire.", "Gather material for fire-making.",
    "Find warmth as creating fire with current materials isn't working.", "Instead of crafting Rope, gather food.",
    "No need to start a Fire.", "Ask ANA to make a Fire.", "I already finished making my Rope.",
    "Build a friendship.", "Make food.", "Make some drill.", "Make Big Hard Rock.", "I hope to find a Gooseberry.",
    "I can make an airship of gold.", "If I make a Sharp Stone, we can gather more.",
  ]) assert.deepEqual(statedTopics(gd, goal), [], goal);
});

function fresh(extra: Partial<RigOptions> = {}, goal = "Craft a Sharp Stone.") {
  const r = traceRig({ gd, players: [{ ...adult }], decisions: [], food: 18, over: { traceCraftingHelp: true }, ...extra });
  const { A } = r;
  A.goal = goal;
  const tr = A.trace as TraceSaved;
  tr.opening = "An earlier observation.";
  tr.turns.push({ name: "set_goal", thought: "", args: { text: goal }, world: null, snap: null });
  tr.results.push("Your goal is set.");
  A.traceNew = false;
  const draft = (urgent = false) => A.traceDraft(r.game.world, urgent ? [{ urgent: true, reason: "Your baby is crying with hunger" }] : [], null);
  return { r, tr, draft, c: A.viewCtx(r.game.world) };
}

const prefix = "For recipe help, you can call recall with ";
test("the menu examples in the reminder actually lead to recipe options", () => {
  const { r, c } = fresh();
  for (const topic of ["shelter", "house", "hut", "housing", "farm", "farming", "garden", "gardening", "agriculture", "clothes", "clothing"]) {
    assert.deepEqual(statedTopics(gd, "Make " + topic), [topic]);
    let selected = false;
    const message = recallTopic(topic, r.A.recallCtx(c), 20, () => { selected = true; return false; });
    assert.match(message, /Wall recipes include|Planting recipes include|Things you can wear include/, topic);
    assert.equal(selected, false, topic);
  }
});

test("a discarded draft is pure, a committed notice survives save and resume but does not open a recipe", () => {
  const { r, tr, draft } = fresh();
  const first = draft();
  assert.ok(first.text.includes(prefix + '{"topic":"Sharp Stone"}.'));
  assert.ok(!first.snap.includes(prefix));
  assert.equal(draft().text, first.text);
  assert.ok(!tr.mem.told.includes("goalRecipe"));
  r.A.traceCommit(first, { name: "look", thought: "", args: {} });
  assert.equal(tr.recipe, undefined);
  assert.deepEqual(tr.mem.lookups, {});
  const saved = readTrace(JSON.parse(JSON.stringify(tr)))!;
  assert.ok(saved.mem.told.includes("goalRecipe"));
  assert.ok(!saved.mem.learned.some(n => n.text.includes(prefix)));
  r.A.trace = saved;
  saved.turns.at(-1)!.name = "set_goal";
  saved.results.push("Your goal is set.");
  r.A.goal = "Build an Adobe Wall.";
  assert.ok(!draft().text.includes(prefix));
});

test("recognised alternatives get equal examples, an unknown alternative gets no named priority", () => {
  const { tr, c } = fresh();
  const specific = goalCue(c, tr, "Gather materials to build a shelter or start a fire. Collect needles or leaves.")!;
  assert.equal(specific.text, prefix + '{"topic":"shelter"} or {"topic":"Fire"}.');
  const unspecific = goalCue(c, tr, "Start a fire or find a warmer place.")!;
  assert.doesNotMatch(unspecific.text, /fire/i);
  assert.equal(goalCue(c, tr, "I will recall how to make a Sharp Stone."), undefined);
  tr.turns.unshift({ name: "recall", args: { topic: "Shelter" }, thought: "", world: "Wall recipes include ...", snap: null });
  assert.equal(goalCue(c, tr, "Build a shelter."), undefined);
});

test("an open recipe or an earlier lookup preempts the cue, including at age zero", () => {
  const { tr, draft } = fresh();
  tr.recipe = { title: "Thread", steps: ["..."], parent: "Rope" };
  assert.ok(!draft().text.includes(prefix));
  assert.equal(tr.recipe.parent, "Rope");
  delete tr.recipe;
  tr.mem.lookups["sharp stone"] = 0;
  assert.ok(!draft().text.includes(prefix));
});

test("urgent work, child care, hunger, disabled assistance, and interrupted thought suppress the offer", () => {
  for (const extra of [
    { over: { traceCraftingHelp: false } }, { food: 3 }, { food: 5 },
    { players: [{ ...adult, age: 2 }] }, { players: [{ ...adult, held: -2 }, { ...adult, id: 2, motherId: 1, age: 1 }] },
    { players: [{ ...adult, held: gd.idByName("Ember Leaf")! }] },
    { tiles: [[1, 0, "Smoldering Tinder"]] }, { tiles: [[1, 0, "Burning Tinder"]] },
  ] as Partial<RigOptions>[]) assert.ok(!fresh(extra).draft().text.includes(prefix), JSON.stringify(extra));
  const { tr, draft } = fresh();
  assert.ok(!draft(true).text.includes(prefix));
  tr.results = ["That is already your goal."];
  assert.ok(!draft().text.includes(prefix));
  tr.turns[0].name = "think";
  tr.results = ["You thought for 1 turn, and were cut short: danger. Your goal is now: Craft a Sharp Stone."];
  assert.ok(!draft().text.includes(prefix));
  tr.results = ["You thought for 1 turn. I should craft a Sharp Stone. You kept your goal."];
  assert.ok(!draft().text.includes(prefix));
  assert.ok(fresh({ tiles: [[1, 0, "Fruiting Milkweed"]] }).draft().text.includes(prefix));
});

test("real set_goal and think results can both prompt, but only once in a life and only after a change", async () => {
  const text = "Gather materials to build a shelter or start a fire.";
  await Promise.all([call("set_goal", { text }), call("think")].map(async first => {
    const r = traceRig({ gd, players: [{ ...adult }], food: 18, over: { traceCraftingHelp: true },
      decisions: [first, call("look"), call("set_goal", { text: "Make Rope." }), call("look")],
      thinks: [JSON.stringify({ thought: "Gather supplies.", goal: text })] });
    await r.until(() => r.calls.length >= 4);
    assert.ok(!r.world(0).includes(prefix));
    assert.ok(r.world(1).includes(prefix + '{"topic":"shelter"} or {"topic":"Fire"}.'), r.world(1));
    assert.ok(!r.world(2).includes(prefix));
    assert.ok(!r.world(3).includes(prefix));
    assert.equal(r.A.trace.recipe, undefined);
    assert.deepEqual(r.A.trace.mem.lookups, {});
    assert.equal(r.A.trace.mem.told.filter((k: string) => k === "goalRecipe").length, 1);
  }));
});

test("an explicitly named larger project can get one lookup hint after working on a component", () => {
  const { tr, draft, c } = fresh({}, "Use the Ember Leaf to start a fire at the pond.");
  tr.recipe = { title: "Ember Leaf", steps: ["..."] };
  tr.mem.told.push("goalRecipe");
  assert.match(draft().text, /Ember Leaf is part of the Fire recipe.*recall with \{"topic":"Fire"\}/);
  assert.doesNotMatch(draft(true).text, /whole recipe/);
  assert.equal(tr.recipe.title, "Ember Leaf");
  for (const other of ["Make a Basket.", "Light a fire or eat nearby.", "Avoid starting a fire.", "Make an Ember Leaf."])
    assert.equal(goalCue(c, tr, other), undefined);
  tr.mem.told.push("largerRecipe");
  assert.doesNotMatch(draft().text, /whole recipe/);
  const other = fresh({}, "Make a Stone Hatchet.");
  other.tr.recipe = { title: "Tied Short Shaft", steps: ["..."] };
  assert.match(other.draft().text, /Tied Short Shaft is part of the Stone Hatchet recipe/);
});

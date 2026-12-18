import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";
import { call, traceRig } from "./trace-rig.ts";

const gd = new GameData();
function rig(topics: string[] = []) {
  return traceRig({ gd, players: [{ id: 1, age: 21, x: 0, y: 0, female: true, held: 0 }],
    over: { traceCraftingHelp: true, traceRecipeOnly: true, traceWorkingMemory: true },
    decisions: topics.map(topic => call("recall", { topic })) });
}
function context() {
  const r = rig();
  return r.A.recallCtx(r.A.viewCtx(r.game.world)) as RecallCtx;
}
function suggest(q: string, ctx = context()) {
  const result = recallTopic(q, ctx, 21, title => assert.fail(q + " selected " + title));
  assert.doesNotMatch(result, /How it is made|Your open recipe|^- |\buse .+ on\b/im);
  return result;
}
function exact(title: string) {
  const r = search(gd, title);
  assert.ok(r.kind === "steps" && r.steps.length && r.goals.every(id => gd.name(id) === title), title);
}

test("plant and crop searches distinguish the activity from the wild noun", () => {
  const c = context(), before = { ...c.lookups };
  const plant = suggest("plant", c);
  assert.match(plant, /Dry Planted Wheat.*Wild Bean Plant/);
  assert.ok(plant.length < 150);
  for (const q of ["crop", "crops", "plant crops", "planting crops", "how to grow crops"]) {
    const text = suggest(q, c);
    assert.match(text, /Planted Beans.*Planted Wheat/);
    assert.doesNotMatch(text, /Wild Bean Plant|Sprinkler|@/);
  }
  assert.deepEqual(c.lookups, before);
  assert.match(suggest("Wild Bean Plant", c), /^Wild Bean Plant\.\nIt is found in the wild\.\nDry bean pods .*cannot be eaten directly\.$/);
  assert.doesNotMatch(suggest("plant", { ...c, traceRecipeOnly: false }), /Planting examples/);
  assert.match(suggest("grow wheat", { ...c, traceRecipeOnly: false }), /know nothing called/);
});

test("food searches distinguish seed stock, cooked potatoes, and the food recipe without changing the open page", () => {
  const c = context();
  for (const q of ["Cooked Potato", "cook potatoes", "Baked Potatoes", "roast potato"]) {
    assert.match(suggest(q, c), /Related recipes: Baked Potato, Raw Potato\./);
  }
  for (const title of ["Baked Potato", "Raw Potato", "Wild Potato Tubers", "Dry Planted Potatoes"]) exact(title);
  assert.match(suggest("Wild Potato", c), /for planting.*for baking\.\nSee also Wild Potato Tubers, Dry Planted Potatoes\./);
  assert.match(suggest("Flint", c), /See also Flint Chip\./);
  let kept: string[] = [];
  const text = recallTopic("Wild Potato Tubers", c, 21, (_, lines) => { kept = lines; return false; });
  assert.match(text, /for planting.*for baking\.\nSee also Dry Planted Potatoes, Baked Potato\./);
  assert.ok(kept.length);
  assert.doesNotMatch(kept.join("\n"), /for planting|See also/);
});

test("grow and plant offer the same verified pages without selecting a noun hit", () => {
  const c = context();
  for (const crop of ["wheat", "carrots", "potato", "potatoes", "tomatoes", "tomato", "beans", "corn", "milkweed", "wheat seed head"]) {
    const options = (prefix: string) => suggest(prefix + " " + crop, c).split("could be: ")[1]?.split(". Recall")[0];
    const expected = options("plant");
    assert.ok(expected, crop);
    expected.split(", ").forEach(exact);
    for (const verb of ["grow", "growing", "how to grow", "how can I grow"]) assert.equal(options(verb), expected);
  }
  assert.match(suggest("grow wheat", c), /Dry Planted Wheat, Wet Planted Wheat/);
  for (const bad of ["grow water", "plant bowl", "plant tree", "grow a bowl of water", "plant fire", "grow stone", "grow wheat seed head in fertile soil pit", "grow madeup sprouts"]) {
    assert.match(suggest(bad, c), /know nothing called/, bad);
  }
});

test("wild roots cross-reference an edible title only on a plant lookup", () => {
  const c = context();
  c.places.Burdock = { id: 804, at: [[4, 3]] };
  for (const [plant, title] of [["Burdock", "Burdock Root"], ["Seeding Wild Carrot", "Wild Carrot"]]) {
    const text = suggest(plant, c);
    assert.ok(text.startsWith(plant + ".\nIt is found in the wild. See also " + title + "."));
    assert.doesNotMatch(text, /Sharp Stone|Dug |on the ground/);
    exact(title);
  }
  assert.match(suggest("Burdock", c), /Burdock at \(4, 3\)/);
  for (const q of ["where is Burdock", "food", "Wild Gooseberry Bush", "Wild Bean Plant", "Stone"]) {
    assert.doesNotMatch(suggest(q, c), /See also/);
  }
  assert.doesNotMatch(suggest("Burdock", { ...c, traceRecipeOnly: false }), /See also/);
  const local = new GameData(), parent = local.transition.bind(local);
  local.transition = (a, b) => a === 34 && b === 804 ? undefined : parent(a, b);
  assert.doesNotMatch(suggest("Burdock", { ...c, gd: local }), /See also/);
});

test("the same wild object can have a verified cultivation route", () => {
  const c = context();
  for (const [q, expected] of [["Ripe Wheat", "Wet Planted Wheat"], ["Milkweed", "Wet Planted Milkweed Seed"], ["Juniper Tree", "Wet Juniper Sapling"]]) {
    const result = suggest(q, c);
    assert.match(result, /It is found in the wild\. Also grown/);
    assert.ok(result.includes(expected));
    exact(expected);
  }
  for (const q of ["Stone", "Wild Bean Plant", "Wild Gooseberry Bush", "Wild Onion (plant)", "Wild Garlic (plant)"]) {
    const text = suggest(q, c);
    assert.match(text, /found in the wild/);
    assert.doesNotMatch(text, /not made|Also grown/);
  }
  // Breaking the actual final growth transition removes the second source.
  const local = new GameData(), parent = local.transition.bind(local);
  local.transition = (actor, target) => actor === -1 && target === 243 ? undefined : parent(actor, target);
  assert.doesNotMatch(suggest("Ripe Wheat", { ...c, gd: local }), /Also grown/);
});

test("people, notes, places and existing pages survive a topic search", async () => {
  const c = context();
  c.kept = [{ t: 1, text: "Ask Mira what crops she likes." }];
  assert.match(suggest("crops", c), /Your notes: 1\. Ask Mira/);
  c.people["2"] = { name: "PLANT CAMP", x: 1, y: 6 };
  assert.match(suggest("plant", c), /last saw them at \(1, 6\)/);
  c.places["Crops"] = { id: 242, at: [[2, 1]] };
  assert.match(suggest("crops", c), /^Crops: you have seen one at \(2, 1\).*\nYour notes/);
  c.places["Ripe Wheat"] = { id: 242, at: [[4, 3]] };
  assert.match(suggest("Ripe Wheat", c), /Ripe Wheat at \(4, 3\)/);
  const r = rig(["plant", "Fire", "grow corn", "Ripe Wheat", "plant crops", "Wet Planted Wheat", "clear recipe", "water"]);
  await r.until(() => r.calls.length >= 8);
  const pages = (i: number) => r.calls[i].messages.map(m => m.content).join("\n").match(/Your open recipe: .+\./g) ?? [];
  assert.deepEqual(pages(1), []);
  for (const i of [2, 3, 4, 5]) assert.deepEqual(pages(i), ["Your open recipe: Fire."]);
  assert.deepEqual(pages(6), ["Your open recipe: Wet Planted Wheat."]);
  assert.deepEqual(pages(7), []);
  const selected: string[] = [];
  for (const q of ["Growing Squash Plant", "Wild Carrot", "Wild Carrot (plant)"]) {
    recallTopic(q, c, 21, t => { selected.push(t); return false; });
  }
  assert.deepEqual(selected, ["Growing Squash Plant", "Wild Carrot", "Wild Carrot (plant)"]);
});

test("wheat lookups distinguish seed, harvest and food without opening a suggested recipe", () => {
  const c = context();
  const wheat = suggest("wheat", c);
  assert.match(wheat, /Also grown \(Dry Planted Wheat, Wet Planted Wheat\)/);
  assert.match(wheat, /See also Harvested Wheat, Bowl of Flour, Baked Bread\./);
  assert.match(suggest("wild wheat", c), /Ripe Wheat, Harvested Wheat, Wheat Seed Head/);
  for (const query of ["bread from wheat", "wheat bread", "how do I make bread from wheat?"])
    assert.match(suggest(query, c), /Bowl of Flour, Baked Bread, Slice of Bread/);
  for (const query of ["flour from wheat", "milling wheat", "grind wheat"])
    assert.match(suggest(query, c), /Bowl of Flour/);
  for (const title of ["Bowl of Flour", "Baked Bread", "Slice of Bread"]) exact(title);
  const selected: string[] = [];
  const seed = recallTopic("Wheat Seed Head", c, 21, (title, lines) => {
    selected.push(title);
    assert.ok(lines.every(line => !line.includes("See also")));
    return false;
  });
  assert.deepEqual(selected, ["Wheat Seed Head"]);
  assert.match(seed, /See also Dry Planted Wheat\./);
  assert.doesNotMatch(seed, /Bread|Flour/);
  assert.doesNotMatch(suggest("where is wheat", c), /See also|Baked Bread/);
});

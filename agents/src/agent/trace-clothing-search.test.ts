import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";

const gd = new GameData();
function player(topics: string[] = []) {
  return traceRig({ gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
    over: { traceRecipeOnly: true, traceCraftingHelp: true },
    decisions: [...topics.map(topic => call("recall", { topic })), call("look")] });
}
function book() {
  const { A, game } = player();
  const ctx: RecallCtx = A.recallCtx(A.viewCtx(game.world));
  assert.ok(ctx.traceRecipeOnly);
  return (topic: string) => recallTopic(topic, ctx, 20);
}

test("Petunia's clothing search lists five actual garments, without replacing an open page", async () => {
  const r = player(["Needle and Thread", "rabbit fur clothing", "Rabbit Fur Shoe"]);
  await r.until(() => r.calls.length >= 4);
  assert.match(r.world(2), /Rabbit Fur Coat, Rabbit Fur Hat, Rabbit Fur Loincloth, Rabbit Fur Shawl, Rabbit Fur Shoe/);
  assert.deepEqual(r.lines.filter(l => l.trace && l.observation).slice(0, 4).map(l => l.trace.openRecipe),
    [undefined, "Needle and Thread", "Needle and Thread", "Rabbit Fur Shoe"]);
  assert.match(r.world(3), /Needle and Thread on Two Pieces of Cut Rabbit Fur/);
  assert.equal(r.agent.trace?.recipe?.title, "Rabbit Fur Shoe");
});

test("material and garment search keeps the material, works in either order and verifies every title", () => {
  const recall = book();
  const names = ["Coat", "Hat", "Loincloth", "Shawl", "Shoe"].map(kind => "Rabbit Fur " + kind);
  for (const topic of ["Rabbit clothing", "how do I make clothes from rabbit fur?", "Rabbit skin clothes",
    "clothing made of rabbit pelts", "sew warm clothes using rabbit fur", "fur clothing", "what can I wear with rabbit fur?"]) {
    const result = recall(topic);
    assert.ok(result.includes(names.join(", ")), result);
    assert.doesNotMatch(result, /Cooked Rabbit|Skinned Rabbit|Empty Water Pouch/);
  }
  for (const title of names) {
    const page = recall(title);
    assert.ok(page.startsWith(title + "."), page);
    assert.match(page, /Needle and Thread on/);
  }
  for (const topic of ["pair of rabbit fur shoes", "rabbit fur boots", "bunny fur shoes"]) {
    assert.match(recall(topic), /Related recipes: Rabbit Fur Shoe\./);
  }
  assert.match(recall("wool clothes"), /Wool Booty, Wool Hat, Wool Sweater/);
  assert.match(recall("wolf skin clothing"), /Wolf Hat/);
  assert.match(recall("seal clothing"), /Sealskin Coat/);
  assert.match(recall("reed clothing"), /Reed Skirt/);
  assert.doesNotMatch(recall("silk clothing"), /Rabbit Fur/);
  assert.doesNotMatch(recall("where is rabbit fur clothing"), /Related recipes/);
  assert.match(recall("cloth"), /Loom with Cloth/);
});

test("raw materials keep their pages and reference distinct products of cut vs whole fur", () => {
  const recall = book();
  assert.match(recall("Rabbit Fur"), /^Rabbit Fur\.[\s\S]*See also Rabbit Fur Loincloth/);
  assert.match(recall("Two Pieces of Cut Rabbit Fur"), /See also Rabbit Fur Shoe, Four Pieces of Cut Rabbit Fur/);
  assert.match(recall("Four Pieces of Cut Rabbit Fur"), /See also Empty Water Pouch/);
  assert.doesNotMatch(recall("Two Pieces of Cut Rabbit Fur"), /See also .*Empty Water Pouch/);
  for (const topic of ["Fur Pouch", "Rabbit Fur Pouch"]) assert.match(recall(topic), /Related recipes: Empty Water Pouch/);
  assert.match(recall("Forge Bellows"), /Related recipes: Bellows/);
  assert.match(recall("Iron Ingot"), /Related recipes: Wrought Iron/);
  assert.match(recall("Hog Cut treatment"), /Related recipes: Clean Hog Cut/);
  assert.match(recall("Copper Needle"), /Related recipes: Bone Needle/);
});

test("specific dressing questions explain the actions without hijacking other verbs", () => {
  const recall = book();
  for (const q of ["how do I wear clothes?", "how to put on a reed skirt", "take off rabbit fur shoes"]) {
    assert.match(recall(q), /call wear.*call undress with its slot number/);
  }
  assert.doesNotMatch(recall("remove arrow"), /call undress/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { call, traceRig } from "./trace-rig.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";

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
    assert.match(response, /Fire\. You have not made one\.\nHow it is made/);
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
  assert.match(r.world(1), /Fire\. You have not made one\.\nHow it is made/);
  assert.match(r.world(1), /Kindling on Burning Tinder: .*it becomes Fire/);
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

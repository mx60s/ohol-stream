import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { plantNote } from "../game/plant-feedback.ts";
import { stateLabel, unlabelItem } from "./food-labels.ts";
import { call, traceRig } from "./trace-rig.ts";

const gd = new GameData();
const over = { traceRecipeOnly: true, traceWorkingMemory: true, traceCraftingHelp: true };
const person = { id: 1, age: 24, x: 0, y: 0, female: true, held: 0 };

test("only dry plantings get the dormant qualifier, and every one needs watering", () => {
  const water = gd.idByName("Bowl of Water")!;
  let counted = 0;
  for (const obj of gd.objects.values()) {
    if (obj.parent || obj.person) continue;
    const name = gd.name(obj.id);
    const label = stateLabel(name);
    assert.equal(unlabelItem(label), name);
    assert.equal(stateLabel(label), label);
    if (!name.startsWith("Dry Planted ")) {
      assert.doesNotMatch(label, /dormant/);
      continue;
    }
    counted++;
    assert.equal(label, name + " (dormant until watered)");
    assert.equal(plantNote(gd, obj.id), "Dormant until watered.");
    assert.equal(gd.transition(-1, obj.id), undefined);
    const wet = gd.transition(water, obj.id)!.newTarget;
    assert.match(gd.name(wet), /^Wet /);
    assert.doesNotMatch(stateLabel(gd.name(wet)), /dormant/);
  }
  assert.equal(counted, 27);
});

test("state annotations stay out of recipe titles and allow copied targets", async () => {
  const r = traceRig({ gd, over, players: [{ ...person }],
    tiles: [[1, 0, "Wet Bowl in Wooden Tongs"], [1, 1, "Tule Stumps"], [0, 1, "Hardened Row"],
      [0, -1, "Adobe Kiln"], [-1, 0, "Wood-filled Adobe Kiln"], [-1,-1,"Dry Planted Corn Seed"]],
    decisions: [call("look"), call("use", { target: "Wet Bowl in Wooden Tongs (unfired)" }),
      call("recall", { topic: "Dry Planted Corn Seed (dormant until watered)" }), call("look")],
  });
  await r.until(() => r.calls.length >= 4);
  for (const label of ["Tule Stumps (reeds already cut)", "Hardened Row (depleted soil)",
    "Adobe Kiln (empty)", "Wood-filled Adobe Kiln (unlit)", "Wet Bowl in Wooden Tongs (unfired)"]) {
    assert.ok(r.world(1).includes(label), label);
    assert.equal(unlabelItem(label.toLowerCase() + " 1 east"), label.split(" (")[0].toLowerCase() + " 1 east");
  }
  assert.match(r.world(2), /Hands: Wet Bowl in Wooden Tongs \(unfired\)/);
  assert.match(r.world(3), /Your open recipe: Dry Planted Corn Seed\./);
  assert.match(r.world(3), /Dormant until watered\./);
  assert.doesNotMatch(r.world(1), /What works on it|Alternative without thread|Possible uses nearby/);
  assert.equal(stateLabel("Burning Adobe Oven"), "Burning Adobe Oven (heating)");
  assert.equal(stateLabel("Hot Adobe Oven"), "Hot Adobe Oven (ready to bake)");
  assert.equal(stateLabel("Wooden Tongs with Fired Bowl"), "Wooden Tongs with Fired Bowl");
  assert.equal(stateLabel("Tule Stumps with Basket"), "Tule Stumps with Basket");
});

test("explicit Basket lookup keeps the reed alternative on the page until making the basket", async () => {
  const reed = gd.idByName("Reed Bundle")!;
  const r = traceRig({gd, over, players: [{ ...person, held: reed }], tiles: [[1, 0, "Reed Bundle"]],
    decisions: [call("recall", { topic: "Basket" }), call("look"), call("use", {target: "Reed Bundle"}), call("look")] });
  await r.until(() => r.calls.length >= 4);
  const prompts = r.calls.map(c => c.messages.map(m => m.content).join("\n"));
  const alt = /Reed Bundle on another Reed Bundle makes a Basket/g;
  assert.deepEqual(prompts.map(t => t.match(alt)?.length ?? 0), [0, 1, 1, 0]);
  assert.match(prompts[1], /Thread on Harvested Tule/);
  assert.equal(r.game.tile(1, 0), gd.idByName("Basket"));
  assert.equal(r.agent.trace!.recipe, undefined);
});

test("taking a seed from a sheaf explains why the sheaf is still present", async () => {
  const r = traceRig({gd, over, players: [{ ...person }], tiles: [[1, 0, "Wheat Sheaf"]],
    decisions: [call("use", {target: "Wheat Sheaf"}), call("look")] });
  await r.until(() => r.calls.length >= 2);
  assert.match(r.world(1), /took a Wheat Seed Head\. The Wheat Sheaf stayed on the ground\./);
  assert.equal(r.game.tile(1, 0), gd.idByName("Wheat Sheaf"));
});

test("the straw state distinguishes neighboring piles while recall uses the canonical title", async () => {
  const r = traceRig({gd, over, players: [{ ...person }], setup: g => {g.setTile(1, 0, 297); g.setTile(-2, 0, 226);},
    decisions: [call("look"),call("use", {target:"Threshed Wheat (straw attached)"}),
      call("recall", {topic:"Threshed Wheat (straw removed)"}),call("look")] });
  await r.until(() => r.calls.length >= 4);
  assert.match(r.world(1), /Threshed Wheat \(straw removed\) 1 east/);
  assert.match(r.world(1), /Threshed Wheat \(straw attached\) 2 west/);
  assert.equal(r.game.tile(-2, 0), 297);
  assert.match(r.world(2), /Hands: Straw/);
  assert.match(r.world(3), /Your open recipe: Threshed Wheat\./);
});

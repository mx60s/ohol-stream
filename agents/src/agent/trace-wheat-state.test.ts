import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";

const gd = new GameData();
const dry = "Dry Planted Wheat";
const label = dry + " (dormant until watered)";

test("sowing explains the crop state once and keeps the new row's location", async () => {
  const r = traceRig({
    gd, players: [{ id: 1, age: 25, x: 0, y: 0, female: true, held: gd.idByName("Wheat Seed Head")! }],
    tiles: [[1, 0, "Deep Tilled Row"]],
    over: { traceRecipeOnly: true, traceWorkingMemory: true },
    decisions: [call("use", { target: "Deep Tilled Row" }), call("look")],
  });
  await r.until(() => r.calls.length >= 2);
  assert.equal(r.game.tile(1, 0), gd.idByName(dry));
  assert.ok(r.world(1).includes(label));
  assert.equal(r.world(1).match(/dormant until watered/gi)?.length, 1);
  assert.match(r.world(1), /Now in view: Dry Planted Wheat 1 east/);
});

test("only the dry stage of wheat shows the dormant state and the label disappears after watering", async () => {
  const r = traceRig({
    gd, players: [{ id: 1, age: 25, x: 0, y: 0, female: true, held: gd.idByName("Bowl of Water")! }],
    tiles: [[1, 0, dry], [0, 1, "Wet Planted Wheat"], [-1, 0, "Ripe Wheat"]],
    over: { traceRecipeOnly: true, traceWorkingMemory: true, traceCraftingHelp: true },
    decisions: [
      call("look"), call("go", { target: label }), call("use", { target: label }), call("look"),
      call("recall", { topic: "planting wheat" }), call("recall", { topic: label }), call("look"),
    ],
  });
  await r.until(() => r.calls.length >= 7);
  for (const i of [0, 1]) {
    const view = r.world(i);
    assert.ok(view.includes(label + " 1 east"), view);
    assert.match(view, /Wet Planted Wheat 1 north/);
    assert.match(view, /Ripe Wheat 1 west/);
    assert.doesNotMatch(view, /What works on it|Possible uses nearby/);
  }
  assert.match(r.world(2), /You walked 1 tile .*\(1, 0\)/);
  assert.equal(r.game.tile(1, 0), gd.idByName("Wet Planted Wheat"));
  assert.match(r.world(4), /2 Wet Planted Wheat/);
  assert.doesNotMatch(r.world(4), /dormant until watered/);
  assert.match(r.world(5), /could be: Dry Planted Wheat, Wet Planted Wheat\./);
  assert.match(r.world(6), /Your open recipe: Dry Planted Wheat\./);
  assert.match(r.world(6), /Dormant until watered\./);
});

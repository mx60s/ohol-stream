import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import { nameMatch } from "./traceview.ts";

const gd = new GameData();
const over = { traceRecipeOnly: true, traceCraftingHelp: true };
const player = { id: 1, x: 0, y: 0, age: 20, female: true, held: 0 };

test("a snare targets an open Rabbit Hole even with regrowing and hiding holes nearer", async () => {
  assert.equal(gd.name(196), "Rabbit Hole (regrowing)");
  assert.equal(gd.idByName("Rabbit Hole"), 164);
  assert.equal(gd.transition(160, 196), undefined);
  assert.equal(gd.transition(-1, 196)?.newTarget, 161);
  assert.equal(nameMatch(gd.name(196), gd.name(164)), 0);
  const r = traceRig({ gd, over, players: [{ ...player, held: 160 }],
    setup(g) { g.setTile(0, 1, 196); g.setTile(-1, 0, 161); g.setTile(2, 0, 164); },
    decisions: [call("recall", { topic: "Rabbit Hole" }), call("use", { target: "Rabbit Hole" }), call("look")] });
  await r.until(() => r.calls.length >= 3);
  assert.match(r.world(1), /Your open recipe: Rabbit Hole\./);
  assert.match(r.world(2), /set the Snare on the Rabbit Hole/);
  assert.equal(r.game.world.objAt(2, 0).id, 162);
  assert.equal(r.game.world.objAt(0, 1).id, 196);
});

for (const [start, feather, swimming] of [[141, 143, 142], [5037, 5045, 5041]]) {
  test("disturbing a Canada Goose Pond and taking its feather preserves water stock " + start, async () => {
    const stock = start === 141 ? "" : " (3/5 left)";
    const target = "Canada Goose Pond (feather available)";
    assert.equal(gd.name(feather), target + stock);
    assert.equal(gd.name(swimming), "Canada Goose Pond (goose swimming)" + stock);
    assert.equal(nameMatch(target, gd.name(feather)), 2);
    assert.equal(nameMatch(target, gd.name(swimming)), 0);
    assert.equal(nameMatch("Canada Goose Pond", gd.name(swimming)), 1);
    assert.equal(nameMatch("Canada Goose Pond", gd.name(start)), 2);
    const r = traceRig({ gd, over, players: [{ ...player }],
      setup(g) { g.defaultUse = true; g.setTile(1, 0, start); g.setTile(0, 2, swimming); },
      decisions: [call("recall", { topic: "Goose Feather" }), call("use", { target: "Canada Goose Pond" }),
        call("use", { target }), call("look")] });
    await r.until(() => r.calls.length >= 4);
    assert.ok(r.world(1).includes("bare hands on " + target));
    assert.ok(r.world(2).includes("It became a " + target + stock));
    assert.ok(r.world(3).includes("You took a Goose Feather from the " + target + stock));
    assert.equal(r.game.world.objAt(1, 0).id, swimming);
    assert.equal(r.game.world.self!.held.id, 144);
  });
}

test("the cold forging on a flat rock and the released tool are different targets", () => {
  for (const id of [449, 450, 451, 452, 453, 500, 683]) {
    const name = gd.name(id);
    assert.match(name, / \(on flat rock\)$/);
    assert.equal(gd.idByName(name), id);
    assert.equal(gd.transition(0, id)?.newTarget, 291);
  }
  assert.equal(gd.idByName("Steel Mining Pick"), 684);
  assert.equal(nameMatch(gd.name(683), gd.name(684)), 0);
});

test("a half and both halves of a split rock accept a chisel with distinct results", () => {
  assert.equal(gd.name(546), "Split Big Rock (embedded chisel)");
  assert.equal(gd.name(506), "Split Big Rock");
  for (const half of [504, 505]) {
    assert.equal(gd.name(half), "Split Big Rock (half)");
    assert.equal(gd.name(gd.transition(455, half)!.newTarget), "Split Big Rock with Chisel (half)");
    assert.equal(nameMatch(gd.name(half), gd.name(506)), 0);
  }
  assert.equal(gd.name(882), "Split Big Rock with Chisel");
  assert.equal(gd.idByName("Split Big Rock with Chisel"), gd.transition(455, 506)!.newTarget);
});

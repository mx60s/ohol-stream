import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { call, traceRig, type TraceRig } from "./trace-rig.ts";

const gd = new GameData();
function rig(target: string, x: number, y: number, by: "name" | "tile", held = "Bow and Arrow") {
  return traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 24, female: true, held: gd.idByName(held)! }],
    tiles: [[x, y, target]],
    decisions: [call("use", by === "name" ? { target } : { x, y }), call("look")],
    over: { traceRepeatGuard: true, traceWire: "native", traceNativeToolChoice: "required", traceRecipeOnly: true },
  });
}

async function act(r: TraceRig) {
  await r.until(() => r.calls.length >= 2);
  return r.world(1);
}

test("ranged use reaches named and coordinate targets without walking up to them", async () => {
  for (const [animal, x, y, by, product] of [
    ["Wolf", 3, 4, "name", "Shot Wolf"], ["Wild Boar", -5, 0, "tile", "Shot Boar"],
  ] as const) {
    const r = rig(animal, x, y, by);
    const result = await act(r);
    assert.deepEqual(r.game.sent, [`USE ${x} ${y} ${gd.idByName(animal)}`]);
    assert.equal(r.game.tile(x, y), gd.idByName(product));
    assert.equal(r.game.world.self!.held.id, gd.idByName("Yew Bow"));
    assert.ok(result.includes(product));
    assert.doesNotMatch(result, /walked|your path passed/);
  }
});

test("extended reach requires a real pair and uses its own unrounded Euclidean distance", async () => {
  const dog = rig("German Shepherd", 6, 8, "tile", "Dog Stick");
  assert.match(await act(dog), /Fetching German Shepherd/);
  assert.deepEqual(dog.game.sent, [`USE 6 8 ${gd.idByName("German Shepherd")}`]);
  for (const r of [
    rig("Turkey", 5, 1, "tile"), // sqrt(26) > 5
    rig("Turkey", 3, 4, "name", "Bow and Arrow with Note"), // range 5 but no such transition
    rig("Stakes", 2, 2, "tile", "Rope"),
  ]) {
    await act(r);
    assert.match(r.game.sent[0], /^MOVE /);
  }
});

test("a blocked shot is a single failed use and never retries from closer", async () => {
  const r = rig("Wolf", 3, 4, "name");
  r.game.rangedUseBlocked = true;
  assert.match(await act(r), /Nothing happened/);
  assert.deepEqual(r.game.sent, [`USE 3 4 ${gd.idByName("Wolf")}`]);
  assert.equal(r.game.world.self!.held.id, gd.idByName("Bow and Arrow"));
  assert.equal(r.game.tile(3, 4), gd.idByName("Wolf"));
});

test("a ranged use never switches targets or uses changed hands or position at the write", async () => {
  for (const change of ["named target", "tile", "hands", "position", "moving"]) {
    const r = rig("Wolf", 3, 4, change === "named target" ? "name" : "tile");
    const w = r.game.world;
    r.A.body.actionWindow = async () => {
      if (change === "hands") w.self!.held.id = 0;
      else if (change === "position") w.self!.x = -1;
      else if (change === "moving") w.self!.moving = true;
      else w.handle({ type: "MX", changes: [
        { x: 3, y: 4, floor: 0, obj: { id: gd.idByName("Wild Boar")!, contained: [] }, responsibleId: -1 },
      ] });
    };
    assert.match(await act(r), /Nothing happened/);
    assert.deepEqual(r.game.sent, [], change);
  }
});

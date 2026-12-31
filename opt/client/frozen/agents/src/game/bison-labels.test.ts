import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "./gameData.ts";

const gd = new GameData();

test("living bison retain their life stage without a stock counter", () => {
  for (const name of ["Bison", "Bison with Calf", "Bison Calf", "Domestic Bison",
    "Domestic Bison with Calf", "Hungry Bison Calf", "Fed Bison Calf"]) {
    const id = gd.idByName(name)!;
    const stages = [...gd.objects.values()].filter(o => o.parent === id && o.useIndex >= 0);
    assert.ok(stages.length > 0, name);
    for (const stage of stages) {
      assert.equal(gd.name(stage.id), name);
      assert.equal(gd.usesLeft(stage.id), stage.useIndex + 1);
    }
  }
});

test("stock and pluckable feathers keep their counters", () => {
  assert.equal(gd.name(5025), "Wild Gooseberry Bush (3/6 left)");
  assert.equal(gd.name(6964), "Shot Turkey (3/18 feathers left)");
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GameData } from "./gameData.ts";
import { applyObjectTimerMultiplier, OBJECT_TIMER_IDS } from "./object-timers.ts";

test("client work windows match the native pinned table, including partial stacks", () => {
  const patch = readFileSync(new URL("../../../server/patches/zzzzzzzzzzzzzzzz-object-timers.patch", import.meta.url), "utf8");
  const native = [...patch.matchAll(/\{(\d+), (\d+), (\d+)\}/g)].map(m => m.slice(1).map(Number));
  assert.deepEqual(native.map(([id]) => id), OBJECT_TIMER_IDS);
  assert.equal(new Set(OBJECT_TIMER_IDS).size, native.length);
  const gd = new GameData();
  // Re-applying to a dump that already includes these overrides is idempotent.
  for (let pass = 0; pass < 2; pass++) {
    applyObjectTimerMultiplier(gd, 2, 16);
    for (const [id, target, seconds] of native) {
      const t = gd.transition(-1, id)!;
      assert.equal(t.move, 0);
      assert.equal(t.newTarget, target);
      assert.equal(t.autoDecaySeconds, 2 * (id === 75 ? 16 : seconds), gd.name(id));
    }
  }
  const seconds = (id: number) => gd.transition(-1, id)!.autoDecaySeconds;
  assert.deepEqual([75, 77, 80, 82, 85, 223, 282, 1280, 1281].map(seconds), [32, 20, 20, 120, 240, 240, 60, 240, 20]);
  // Ignition, sprouting wheat, attacking wolf, fever, bleeding and roasting stay on their original clocks.
  assert.deepEqual([78, 229, 427, 2155, 3817, 2184].map(seconds), [5, 120, 1, 35, 15, 30]);
  for (const o of gd.objects.values()) {
    if (o.parent && OBJECT_TIMER_IDS.includes(o.parent) && gd.transition(-1, o.id)) {
      assert.ok(OBJECT_TIMER_IDS.includes(o.id), o.name);
    }
  }
});

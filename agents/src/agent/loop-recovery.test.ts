import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { loopRecap, nearbyActivity, planRecovery, readLoopRecord, recordRecovery } from "./loop-recovery.ts";
import { PeopleView } from "./people.ts";
import { turnClock } from "./turns.ts";

const key = "bowl and tongs";
const first = recordRecovery(undefined, key, 120, 20);
const second = recordRecovery(first, key, 141, 20);

test("a third full run after two completed forced reflections can retire a life", () => {
  assert.equal(planRecovery(undefined, key, 120, 20), "reflect");
  assert.deepEqual(first, { key, at: 120, recoveries: 1 });
  // Retrying a failed or interrupted reflection cannot advance the count.
  for (let i = 0; i < 3; i++) assert.equal(planRecovery(first, key, 141, 20), "reflect");
  assert.deepEqual(second, { key, at: 141, recoveries: 2 });
  assert.equal(planRecovery(second, key, 162, 20), "retire");
  assert.equal(planRecovery(second, key, 165, 20), "retire");
  assert.deepEqual(recordRecovery(first, key, 144, 20), { key, at: 144, recoveries: 2 });
});

test("replaying an index, overlapping evidence or a short fragment cannot escalate", () => {
  assert.deepEqual(recordRecovery(first, key, 120, 20), first);
  assert.deepEqual(recordRecovery(second, key, 120, 20), second);
  for (const [now, turns] of [[141, 20], [153, 20], [161, 20], [153, 11], [150, 8.5]]) {
    assert.equal(planRecovery(second, key, now, turns), "reflect");
  }
});

test("a different route, a long interruption or cleared progress starts over", () => {
  assert.equal(planRecovery(second, "stone", 154, 12), "reflect");
  assert.equal(recordRecovery(second, "stone", 154, 12).recoveries, 1);
  assert.equal(planRecovery(second, key, 166, 20), "reflect");
  assert.equal(recordRecovery(second, key, 166, 20).recoveries, 1);
  assert.equal(planRecovery(undefined, key, 162, 20), "reflect");
});

test("a save restores only valid records from this life", () => {
  assert.deepEqual(readLoopRecord(JSON.parse(JSON.stringify(second)), 145), second);
  assert.deepEqual(readLoopRecord({ ...first, ignored: true }, 120), first);
  for (const value of [null, undefined, 42, "abc", [], {}, { ...second, at: 24 }, { ...second, at: 140.5 },
    { ...second, key: "  " }, { ...second, key: "a\nb" }, { ...second, recoveries: "2" },
    { ...second, recoveries: 3 }, { ...second, recoveries: 0 }, { ...second, at: Infinity }]) {
    assert.equal(readLoopRecord(value, 141), undefined);
  }
  assert.equal(readLoopRecord(second, 140), undefined);
  assert.equal(readLoopRecord(second, NaN), undefined);
});

test("the recap describes the observed returns, without a recommended action", () => {
  assert.equal(loopRecap(["Wet Clay Bowl", "Wooden Tongs"], 4, 20),
    "Over the last 20 actions, you repeated the same sequence 4 times. Each time you picked up the Wet Clay Bowl and Wooden Tongs and put each back in the same place.");
  assert.match(loopRecap(["Stone"], 6, 12), /the Stone and put it back in the same place/);
});

test("only recently witnessed actions by current neighbors, once per person including kin", () => {
  const gd = new GameData();
  const game = new FakeGame(gd, 1, 1, () => 50_000);
  for (const id of [1, 2, 3, 4, 5]) {
    game.addPlayer({ id, x: id === 4 ? 100 : id, y: 0, age: id === 2 ? 8 : 29, held: 0, female: true,
      ...(id === 2 ? { motherId: 1 } : {}) });
  }
  game.start();
  const w = game.world;
  const clock = turnClock({ turnClock: true, timeScale: 1, turnGameS: 2.4 });
  const c = { w, gd, clock, pv: new PeopleView(w, gd) };
  const ms = clock.cycleMs;
  const seen = (id: number, turns: number, text: string, kind: "did" | "ate" | "tried" | "emote" = "did") =>
    w.seen.push({ kind, t: w.now() - turns * ms, people: [{ id }], text: "{0} " + text });
  seen(1, 0, "picked up the Tongs");
  seen(4, 1, "made a Fire");
  seen(5, 5.1, "ate the Egg", "ate");
  seen(3, -1, "put down the Berry");
  seen(2, 2, "smiled", "emote");
  assert.equal(nearbyActivity(c, ms), "");
  seen(2, 3, "picked up a Stone");
  seen(2, 2, "tried to dig at (2, 0): nothing happened", "tried");
  seen(3, 5, "ate the Carrot", "ate");
  const before = JSON.stringify(w.seen);
  const text = nearbyActivity(c, ms);
  assert.match(text, /tried to dig beside you, and nothing happened/);
  assert.match(text, /ate the Carrot/);
  assert.doesNotMatch(text, /Tongs|Fire|Egg|Berry|smiled|Stone|\{0\}|#\d/);
  assert.equal(JSON.stringify(w.seen), before);
  assert.equal(nearbyActivity(c, 0), "");
});

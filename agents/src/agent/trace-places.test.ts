import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import { readTrace } from "./trace.ts";
import { notePlaces, recallTopic, rememberedPlace, type RecallCtx } from "./traceview.ts";

const gd = new GameData();
const target = "Juniper Tinder";

function scene() {
  const R = traceRig({ gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
    tiles: [[1, 0, target], [-2, 0, target], [3, 0, "Stone"], [4, 0, "Milkweed"], [-1, 0, "Fire"]],
    over: { timeScale: 0.33 }, decisions: [] });
  const w = R.game.world;
  const c = R.A.recallCtx(R.A.viewCtx(w)) as RecallCtx;
  const lifetime = gd.transition(-1, gd.idByName(target)!)!.autoDecaySeconds;
  // At the last sighting the nearer pile has just four turns left.
  w.cell(1, 0)!.since = w.now() - (lifetime - 9.6) * 330;
  c.gameS = 100;
  notePlaces(c, c.places, c.people);
  return { ...R, c, w };
}

test("the closer of two piles times out first, even after saving and restoring the trace", () => {
  const { c, agent } = scene();
  const saved = readTrace(JSON.parse(JSON.stringify(agent.trace)))!;
  const places = saved.mem.places;
  assert.equal(places.Stone.until, undefined);
  assert.equal(places.Milkweed.until, undefined, "flowering does not empty the tile");
  assert.deepEqual(rememberedPlace(target, places, [20, 0], 109)?.at, [1, 0]);
  assert.deepEqual(rememberedPlace(target, places, [20, 0], 110)?.at, [-2, 0]);
  assert.deepEqual(rememberedPlace(target, places, [20, 0], 900), { name: target, at: [1, 0], stale: true });
  assert.equal(rememberedPlace(target, places, [0, 0], 900)?.stale, false, "direct sight overrides an elapsed timer");
  assert.equal(rememberedPlace("Stone", c.places, [20, 0], 900)?.stale, false);
  assert.equal(rememberedPlace(target, { [target]: { id: 61, at: [[1, 0]] } }, [20, 0], 900)?.stale, false);
});

test("memory remains historical. Seeing an item again overrides its old timer and seeing an empty tile removes it", () => {
  const { c, w, A } = scene();
  c.gameS = 900;
  const before = structuredClone(c.places[target]);
  w.self!.x = 20;
  notePlaces(c, c.places, c.people);
  assert.deepEqual(c.places[target], before, "a remembered location does not start another timer out of view");
  assert.match(recallTopic("Fire", c, 20), /Juniper Tinder at \(1, 0\) \(may be gone\)/);
  assert.match(recallTopic("where is the fire", c, 20), /Fire at \(-1, 0\), 21 tiles west\.$/, "fire decays to coals, so its tile still provides warmth");
  w.self!.x = 0;
  notePlaces(c, c.places, c.people);
  assert.doesNotMatch(recallTopic("Fire", c, 20), /may be gone/);
  const use = { type: "use", target };
  assert.equal(A.traceTarget(use, "use"), null);
  assert.deepEqual(use, { type: "use", target, x: 1, y: 0 });
  w.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: 0, contained: [] }, responsibleId: -1 }] });
  notePlaces(c, c.places, c.people);
  assert.deepEqual(c.places[target].at, [[-2, 0]]);
  assert.equal(c.places[target].until?.["1,0"], undefined);
});

test("an old missing target keeps its coordinates without suggesting travel, but explicit go is allowed", async () => {
  const R = traceRig({ gd, players: [{ id: 1, x: 20, y: 0, age: 20, held: 0, female: true }],
    decisions: [call("use", { target }), call("look")] });
  R.agent.trace!.mem.places[target] = { id: gd.idByName(target)!, at: [[1, 0]], until: { "1,0": 50 } };
  await R.until(() => R.calls.length >= 2);
  assert.match(R.world(1), /you last saw one at \(1, 0\).*may be gone/i);
  assert.doesNotMatch(R.world(1), /walk there with go/);
  const go = { type: "go", target };
  assert.equal(R.A.traceTarget(go, "go"), null);
  assert.deepEqual(go, { type: "go", target, x: 1, y: 0 });
  assert.match(R.A.traceReached, /may be gone/);
});

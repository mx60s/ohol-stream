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

// Luna had used up the Stone at her feet. She kept picking up the Sharp Stone she had just dropped.
function pickupScene(tiles: [number, number, string][], decisions: string[] = []) {
  const R = traceRig({ gd, players: [{ id: 1, x: -502, y: 307, age: 20, held: 0, female: true }],
    tiles, food: 10, over: { traceRecipeOnly: true }, decisions });
  R.agent.trace!.mem.places.Stone = { id: gd.idByName("Stone")!, at: [[-509, 319]] };
  return R;
}

test("a partial pickup reports Luna's remembered Stone and leaves the nearby Sharp Stone alone", async () => {
  const R = pickupScene([[-499, 306, "Sharp Stone"]], [call("use", { target: "Stone" }), call("look")]);
  await R.until(() => R.calls.length >= 2);
  assert.match(R.world(1), /Nothing happened: no Stone is in view; you last saw one at \(-509, 319\), 12 tiles north-west\. The nearby Sharp Stone is a different item\./);
  assert.doesNotMatch(R.world(1), /walk there|use the full name/);
  const w = R.game.world;
  assert.deepEqual(w.posOf(w.self!), [-502, 307]);
  assert.equal(w.self!.held.id, 0);
  assert.equal(w.objAt(-499, 306).id, gd.idByName("Sharp Stone"));
});

test("go, drop and occupied hands retain partial targeting, as do unknown exact locations", () => {
  const R = pickupScene([[-499, 306, "Sharp Stone"]]);
  const resolves = (type: string) => {
    const a = { type, target: "Stone" };
    assert.equal(R.A.traceTarget(a, type), null);
    assert.deepEqual(a, { type, target: "Stone", x: -499, y: 306 });
  };
  resolves("go");
  R.game.world.self!.held.id = gd.idByName("Leaf")!;
  resolves("use");
  resolves("drop");
  R.game.world.self!.held.id = 0;
  delete R.agent.trace!.mem.places.Stone;
  resolves("use");
});

test("the same distinction applies to other names only until the exact sighting expires", () => {
  const R = pickupScene([[-499, 306, "Fire Bow Drill"]]);
  const places = R.agent.trace!.mem.places;
  places.Fire = { id: gd.idByName("Fire")!, at: [[-509, 319]] };
  const a = { type: "use", target: "Fire" };
  assert.match(R.A.traceTarget(a, "use"), /no Fire is in view.*Fire Bow Drill is a different item/);
  places.Fire.until = { "-509,319": -1 };
  assert.equal(R.A.traceTarget(a, "use"), null);
  assert.deepEqual(a, { type: "use", target: "Fire", x: -499, y: 306 });
});

test("an instance of the remembered base item is still eligible under a more specific name", () => {
  const target = "Lock and Key - ?";
  const id = gd.idByName(target)!;
  const variant = [...gd.objects.keys()].find(k => gd.base(k) === id && gd.name(k) === "Lock and Key - A");
  assert.ok(variant);
  const R = traceRig({ gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
    setup: g => g.setTile(1, 0, variant), decisions: [] });
  R.agent.trace!.mem.places[target] = { id, at: [[42, 0]] };
  const a = { type: "use", target };
  assert.equal(R.A.traceTarget(a, "use"), null);
  assert.deepEqual(a, { type: "use", target, x: 1, y: 0 });
});

test("an exact visible match still wins and multiple partial names still require disambiguation", () => {
  const R = pickupScene([[-499, 306, "Sharp Stone"], [-500, 307, "Stone Hatchet"], [-508, 307, "Stone"]]);
  const use = { type: "use", target: "Stone" };
  assert.equal(R.A.traceTarget(use, "use"), null);
  assert.deepEqual(use, { type: "use", target: "Stone", x: -508, y: 307 });
  const T = pickupScene([[-499, 306, "Sharp Stone"], [-500, 307, "Stone Hatchet"]]);
  assert.match(T.A.traceTarget({ type: "use", target: "Stone" }, "use"), /could be Stone Hatchet 2 east or Sharp Stone 3 east; use the full name/);
});

test("explicit coordinates still pick up a partial match with or without its name", async () => {
  for (const args of [{ x: -499, y: 306 }, { x: -499, y: 306, target: "Stone" }]) {
    const R = pickupScene([[-499, 306, "Sharp Stone"]], [call("use", args), call("look")]);
    await R.until(() => R.calls.length >= 2);
    assert.equal(R.game.world.self!.held.id, gd.idByName("Sharp Stone"));
  }
});

test("partial names still reach trees, food, harvestable sources and piles of the requested item", () => {
  for (const [query, visible] of [
    ["tree", "Maple Tree"], ["Stone", "Stone Pile"], ["Clay Plate", "Buttered Bread on Clay Plate"],
    ["Clay Plate", "Bread Slice on Clay Plate"], ["Carrot", "Carrot Seed Head"],
  ]) {
    const R = pickupScene([[-499, 306, visible]]);
    const id = gd.idByName(query);
    if (id) R.agent.trace!.mem.places[query] = { id, at: [[-509, 319]] };
    const a = { type: "use", target: query };
    assert.equal(R.A.traceTarget(a, "use"), null, visible);
    assert.deepEqual(a, { type: "use", target: query, x: -499, y: 306 });
  }
});

test("a remembered loose Stone does not block taking the one in a Basket", async () => {
  const id = gd.idByName("Stone")!;
  const R = traceRig({ gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
    tiles: [[1, 0, "Basket"]], setup: g => g.contents.set("1,0", [id]),
    decisions: [call("use", { target: "Stone" }), call("look")] });
  R.agent.trace!.mem.places.Stone = { id, at: [[42, 0]] };
  await R.until(() => R.calls.length >= 2);
  assert.equal(R.game.world.self!.held.id, id);
});

test("eat still reaches the nearby bush when a loose berry was seen farther away", async () => {
  const R = pickupScene([[-499, 306, "Wild Gooseberry Bush"]], [call("eat", { target: "Gooseberry" }), call("look")]);
  R.agent.trace!.mem.places.Gooseberry = { id: gd.idByName("Gooseberry")!, at: [[-509, 319]] };
  await R.until(() => R.calls.length >= 2);
  assert.match(R.world(1), /ate a Gooseberry/);
});

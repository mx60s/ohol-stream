import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { recentPlaces, withSightings } from "./recent-places.ts";
import { call, traceRig } from "./trace-rig.ts";
import { notePlaces } from "./traceview.ts";

const gd = new GameData();
const players = [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }];
const tiles: [number, number, string][] = [
  [1, 0, "Fire Bow Drill"], [2, 0, "Rope"], [3, 0, "Sharp Stone"], [4, 0, "Stone"], [5, 0, "Fire"],
];
function scene() {
  const { agent, game, A } = traceRig({ gd, players, tiles, decisions: [] });
  const w = game.world, c = A.viewCtx(w), mem = agent.trace!.mem;
  notePlaces(c, mem.places, mem.people);
  return { w, c, mem };
}

test("sightings are limited to handled or read items, with no inference from partial names", () => {
  const { c, mem } = scene();
  const book = { title: "Thread", steps: ["- Short Shaft on Bow Drill Bow: the Short Shaft is used up, it becomes Fire Bow Drill"] };
  assert.equal(recentPlaces(c, mem), "");
  assert.equal(recentPlaces(c, mem, book), "In sight: Fire Bow Drill (1, 0).");
  mem.held.push("Sharp Stone", "Stone");
  assert.equal(recentPlaces(c, mem, book), "In sight: Fire Bow Drill (1, 0), Sharp Stone (3, 0).");
  assert.equal(recentPlaces(c, mem, undefined, true), "In sight: Sharp Stone (3, 0).");
  assert.equal(recentPlaces(c, mem, { ...book, parent: { title: "Rope", steps: ["- A on B"] } }),
    "In sight: Fire Bow Drill (1, 0), Rope (2, 0), Sharp Stone (3, 0).");
});

test("last sightings expire on observation and temporary items are never reported from afar", () => {
  const { c, w, mem } = scene();
  mem.held.push("Fire", "Rope");
  const query = () => recentPlaces(c, mem, undefined, true);
  assert.equal(query(), "In sight: Rope (2, 0), Fire (5, 0).");
  w.self!.x = 20;
  w.handle({ type: "MX", changes: [{ x: 2, y: 0, floor: 0, obj: { id: 0, contained: [] }, responsibleId: -1 }] });
  notePlaces(c, mem.places, mem.people);
  assert.equal(query(), "Last seen (may have changed): Rope (2, 0).");
  w.self!.x = 0;
  notePlaces(c, mem.places, mem.people);
  assert.equal(query(), "In sight: Fire (5, 0).");
  w.self!.age = 1;
  assert.equal(query(), "");
});

test("a request can contain only the fresh status line above which sightings appear", () => {
  assert.equal(withSightings("Hands: empty.", "Places"), "Places\n\nHands: empty.");
  assert.equal(withSightings("News.\n\nHands: empty.", "Places"), "News.\nPlaces\n\nHands: empty.");
});

test("a fresh index is attached to the current request only and closing the book ends it", async () => {
  for (const traceWorkingMemory of [false, true]) {
    const r = traceRig({ gd, players, tiles, decisions: [
      call("recall", { topic: "Fire" }), call("look"), call("recall", { topic: "clear recipe" }), call("look")],
      over: { traceWorkingMemory, traceCraftingHelp: true } });
    await r.until(() => r.calls.length >= 4);
    assert.equal(r.world(0).includes("In sight: "), false);
    assert.equal(r.world(1).includes("In sight: Fire Bow Drill (1, 0)"), traceWorkingMemory);
    assert.equal(r.world(2).includes("In sight: Fire Bow Drill (1, 0)"), traceWorkingMemory);
    assert.equal(r.world(3).includes("In sight: "), false);
    assert.ok(r.calls[3]!.messages.every(m => !m.content.includes("In sight: Fire Bow Drill")));
    assert.ok(!JSON.stringify(r.agent.trace).includes("In sight: Fire Bow Drill"));
  }
});

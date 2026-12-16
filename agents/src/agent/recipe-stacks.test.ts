import assert from "node:assert/strict";
import { test } from "node:test";
import { VIEW_RADIUS } from "../config.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { PeopleView } from "./people.ts";
import { traceCraftingScene } from "./trace-crafting.ts";
import { call, traceRig } from "./trace-rig.ts";
import { turnClock } from "./turns.ts";

const gd = new GameData();
const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
const id = (name: string | number) => {
  if (typeof name === "number") return name;
  const i = gd.idByName(name);
  assert.ok(i, name);
  return i;
};
const pair = (name: string) => gd.transition(id(name), id(name))!.newTarget;

function panel(held: string | number, tiles: (string | number)[], topic = "Fire", timersOnly = false) {
  const game = new FakeGame(gd, 1, 1, () => 1000);
  game.addPlayer({ id: 1, age: 25, held: id(held), female: true, x: 0, y: 0 });
  tiles.forEach((name, i) => game.setTile(i + 1, 0, id(name)));
  game.start();
  const w = game.world;
  const text = traceCraftingScene({ gd, clock, w, pv: new PeopleView(w, gd) }, search(gd, topic), {}, timersOnly);
  assert.equal(w.self!.held.id, id(held));
  assert.deepEqual(game.sent, []);
  return text;
}

test("full and partial stacks offer the exact current loose ingredient even when the project needs several", () => {
  for (const pile of [id("Pile of Straight Branches"), pair("Straight Branch")]) {
    const text = panel(0, [pile, "Sharp Stone"]);
    assert.ok(text.includes("Use bare hands on " + gd.name(pile) + " at (1, 0): get Straight Branch"));
    assert.match(text, /To make Straight Branch, call use with \{"x":1,"y":0\}/);
    assert.doesNotMatch(text, /No Pile of Straight Branches|No Maple Tree|To explore/);
  }
  assert.match(panel("Sharp Stone", ["Two Shafts"], "Short Shaft"), /bare hands on Two Shafts.*makes Long Straight Shaft.*\n.*Call drop with \{\}/);
  assert.match(panel(0, ["Pile of Short Shafts", "Bow Drill Bow"]), /Use bare hands on Pile of Short Shafts.*get Short Shaft/);
});

test("a loose ingredient, completed or independent goal and offscreen stacks never trigger extra dismantling", () => {
  assert.match(panel("Sharp Stone", ["Straight Branch", pair("Straight Branch")]), /Use Sharp Stone on Straight Branch/);
  assert.doesNotMatch(panel("Straight Branch", [pair("Straight Branch"), "Sharp Stone"]), /bare hands on Pile|Use Straight Branch on Pile/);
  assert.doesNotMatch(panel(0, ["Short Shaft", "Pile of Short Shafts", "Bow Drill Bow"]), /bare hands on Pile/);
  assert.doesNotMatch(panel(0, ["Pile of Sharp Stones"], "Sharp Stone"), /bare hands on Pile/);
  assert.doesNotMatch(panel(0, [...Array(VIEW_RADIUS).fill(0), "Pile of Sharp Stones"], "Long Straight Shaft"), /bare hands on Pile/);
  assert.match(panel("Straight Branch", ["Straight Branch"], "Pile of Straight Branches"), /Use Straight Branch on Straight Branch/);
  assert.match(panel(0, [pair("Flint Chip")], "Flint Chip"), /Use bare hands on Flint Chips.*get Flint Chip/);
});

test("preparation can draw missing kindling while ongoing and urgent timers keep their normal view", () => {
  assert.match(panel(0, ["Kindling Pile", "Fire Bow Drill", "Long Straight Shaft", "Leaf", "Juniper Tinder"]), /Use bare hands on Kindling Pile.*get Kindling/);
  const active = panel("Kindling", ["Burning Tinder", "Kindling Pile"]);
  assert.match(active, /Use Kindling on Burning Tinder/);
  assert.doesNotMatch(active, /bare hands on Kindling Pile/);
  const urgent = panel(0, ["Kindling Pile", "Burning Tinder"], "Fire", true);
  assert.match(urgent, /Burning Tinder at/);
  assert.doesNotMatch(urgent, /Possible uses|Kindling Pile/);
});

test("one ordinary take leaves its remainder intact and advances the crop recipe without a restacking prompt", async () => {
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }],
    tiles: [[0, 1, "Sapling"], [-1, 0, "Big Hard Rock"]],
    setup: game => game.setTile(1, 0, pair("Sharp Stone")),
    decisions: [call("recall", { topic: "planting wheat" }), call("use", { x: 1, y: 0 }), call("use", { x: 0, y: 1 }), call("look")],
    over: { traceCraftingHelp: true },
  });
  await r.until(() => r.calls.length >= 4);
  assert.match(r.world(1), /Use bare hands on Pile of Sharp Stones .*get Sharp Stone/);
  assert.match(r.world(2), /Use Sharp Stone on Sapling/);
  assert.doesNotMatch(r.world(2), /Use Sharp Stone on Sharp Stone/);
  assert.equal(r.game.tile(1, 0), id("Sharp Stone"));
  assert.equal(r.game.tile(0, 1), id("Cut Sapling Skewer"));
});

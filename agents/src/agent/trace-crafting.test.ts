import assert from "node:assert/strict";
import { test } from "node:test";
import { VIEW_RADIUS } from "../config.ts";
import { GameData } from "../game/gameData.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { search } from "../game/search.ts";
import { PeopleView } from "./people.ts";
import { traceCraftingScene } from "./trace-crafting.ts";
import { turnClock } from "./turns.ts";
import type { ViewCtx } from "./traceview.ts";

const gd = new GameData();
const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
const id = (name: string) => {
  const object = gd.idByName(name);
  assert.ok(object, name);
  return object;
};

function scene(hand: string | number, tiles: [number, number, string][], age = 20) {
  let now = 1_000;
  const game = new FakeGame(gd, 1, 1, () => now);
  game.addPlayer({ id: 1, x: 0, y: 0, female: true, age, held: typeof hand === "string" ? id(hand) : hand });
  for (const [x, y, name] of tiles) game.setTile(x, y, id(name));
  game.start();
  const w = game.world;
  const c: ViewCtx = { w, gd, clock, pv: new PeopleView(w, gd) };
  return { game, c, advance: (seconds: number) => { now += seconds * clock.timeScale * 1_000; } };
}

test("nearby options use the real hand, tile and recipe and only describe the visible scene", () => {
  const tiles: [number, number, string][] = [[1, 0, "Burning Tinder"], [2, 2, "Kindling"], [VIEW_RADIUS + 1, 0, "Burning Tinder"], [0, VIEW_RADIUS + 1, "Smoldering Tinder"]];
  const { c, game } = scene("Kindling", tiles);
  const before = [...game.tiles];
  const help = traceCraftingScene(c, search(gd, "Fire"));
  assert.match(help, /^Possible uses nearby:\nUse Kindling on Burning Tinder at \(1, 0\): uses up Kindling, it becomes Fire\./);
  assert.doesNotMatch(help, /Smoldering Tinder|do this next/);
  assert.deepEqual([...game.tiles], before);
  assert.equal(game.world.self!.held.id, id("Kindling"));
  assert.deepEqual(game.sent, []);
});

test("the reverse combination labels a swap and a separate use", () => {
  const { c } = scene("Small Curved Shaft", [[1, 0, "Rope"], [2, 0, "Rope"]]);
  const help = traceCraftingScene(c);
  assert.match(help, /Drop Small Curved Shaft on Rope at \(1, 0\) to swap\. Then use Rope on Small Curved Shaft: uses up Rope, it becomes Bow Drill Bow/);
  assert.doesNotMatch(help, /\(2, 0\)|Use Small Curved Shaft on Rope/);
});

test("hands blocked by age, a baby, a wound or a filled container never advertise crafting", () => {
  const tiles: [number, number, string][] = [[1, 0, "Milkweed"]];
  for (const { c } of [scene(0, tiles, 1), scene(-2, tiles), scene("Hog Cut", tiles), scene("Basket", tiles)]) {
    assert.doesNotMatch(traceCraftingScene(c), /Possible uses/);
  }
  const { game, c } = scene(0, [[1, 0, "Basket"]]);
  game.world.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: id("Basket"), contained: [{ id: id("Rope"), sub: [] }] }, responsibleId: -1 }] });
  assert.doesNotMatch(traceCraftingScene(c), /Rope|Possible uses/);
});

test("a first sighting gives an upper bound; an observed stage change counts down on the game clock", () => {
  const { c, advance } = scene("Kindling", [[1, 0, "Smoldering Tinder"]]);
  assert.match(traceCraftingScene(c), /Smoldering Tinder at \(1, 0\) becomes Burning Tinder within 3 turns/); // 5 / 2.4, rounded up
  c.w.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: id("Burning Tinder"), contained: [] }, responsibleId: -1 }] });
  const start = traceCraftingScene(c);
  assert.match(start, /Burning Tinder at \(1, 0\) becomes Spent Tinder in about 4 turns/);
  assert.equal(traceCraftingScene(c), start);
  advance(2.4);
  assert.match(traceCraftingScene(c), /becomes Spent Tinder in about 3 turns/);
  const { c: held } = scene("Ember Leaf", []);
  assert.match(traceCraftingScene(held), /Ember Leaf in your hands becomes Leaf within/);
});

test("expired hand and recipe timers leave both slots available for visible live timers", () => {
  const { c, advance } = scene("Juniper Tinder", [[1, 0, "Burning Tinder"]]);
  advance(120);
  // No server update for either old item. The new stages still need their timers.
  for (const [x, name] of [[2, "Milkweed"], [3, "Fire"]] as const) {
    c.w.handle({ type: "MX", changes: [{ x, y: 0, floor: 0, obj: { id: id(name), contained: [] }, responsibleId: -1 }] });
  }
  for (const recipe of [undefined, search(gd, "Fire")]) {
    const help = traceCraftingScene(c, recipe);
    assert.match(help, /^Milkweed at \(2, 0\) becomes Flowering Milkweed/m);
    assert.match(help, /^Fire at \(3, 0\) becomes Hot Coals/m);
    assert.doesNotMatch(help, /^(?:Juniper Tinder in your hands|Burning Tinder at)/m);
  }
});

test("the two shortest-lived recipe materials remain visible among unrelated closer timers", () => {
  const { c } = scene("Leaf", [[0, 1, "Unripe Wheat"], [0, 2, "Fresh Grave"], [5, 0, "Burning Tinder"], [6, 0, "Ember Shaft"]]);
  const withRecipe = traceCraftingScene(c, search(gd, "Fire"));
  assert.match(withRecipe, /Burning Tinder at \(5, 0\) becomes Spent Tinder within 5 turns/);
  assert.match(withRecipe, /Ember Shaft at \(6, 0\) becomes Long Straight Shaft within 5 turns/);
  assert.equal(withRecipe.split("\n").filter((s) => s.includes(" within ")).length, 2);
  assert.doesNotMatch(withRecipe, /Unripe Wheat at|Fresh Grave at|Leaf in your hands/);
  const noRecipe = traceCraftingScene(c);
  assert.match(noRecipe, /Leaf in your hands/);
  assert.match(noRecipe, /^Burning Tinder at \(5, 0\)/m);
  assert.doesNotMatch(noRecipe, /^Unripe Wheat at|^Fresh Grave at/m);
});

function remaining(c: ViewCtx, x: number, seconds: number, exact = true) {
  const cell = c.w.cell(x, 0)!;
  const elapsed = gd.transition(-1, cell.obj.id)!.autoDecaySeconds - seconds;
  cell.since = c.w.now() - elapsed * clock.timeScale * 1_000;
  cell.sinceExact = exact;
}

test("an open Ember Leaf recipe keeps the first Leaf but leaves room for an earlier visible stage change", () => {
  const { c, game } = scene("Leaf", [[1, 0, "Burning Tinder"], [2, 0, "Leaf"], [3, 0, "Leaf"]]);
  remaining(c, 1, 7);
  remaining(c, 2, 12);
  remaining(c, 3, 21, false);
  const stage = "Burning Tinder at (1, 0) becomes Spent Tinder in about 3 turns.";
  assert.deepEqual(traceCraftingScene(c, search(gd, "Ember Leaf")).split("\n").slice(-2),
    ["Leaf at (2, 0) gone in about 5 turns.", stage]);
  assert.deepEqual(traceCraftingScene(c).split("\n").slice(-2), ["Leaf in your hands gone within 50 turns.", stage]);
  assert.deepEqual(game.sent, []);
});

test("only a strictly earlier live timer can displace a duplicate ingredient, nearest first on ties", () => {
  const { c } = scene(0, [[1, 0, "Leaf"], [2, 0, "Leaf"], [3, 0, "Burning Tinder"], [4, 0, "Burning Tinder"]]);
  const recipe = search(gd, "Ember Leaf");
  const second = () => traceCraftingScene(c, recipe).split("\n").at(-1)!;
  remaining(c, 1, 4);
  remaining(c, 2, 8);
  remaining(c, 3, 8);
  assert.match(second(), /^Leaf at \(2, 0\)/);
  remaining(c, 3, 7);
  remaining(c, 4, 6);
  assert.match(second(), /^Burning Tinder at \(4, 0\)/);
  remaining(c, 3, 6);
  assert.match(second(), /^Burning Tinder at \(3, 0\)/);
  remaining(c, 3, 0);
  assert.match(second(), /^Burning Tinder at \(4, 0\)/);
  // Without matching ingredients, a shorter unrelated timer wins over the second Leaf.
  for (const other of [undefined, search(gd, "Rope")]) {
    assert.match(traceCraftingScene(c, other).split("\n").at(-1)!, /^Burning Tinder at \(4, 0\)/);
  }
});

test("two distinct recipe items still outrank a shorter visible timer", () => {
  const { c } = scene(0, [[1, 0, "Smoldering Tinder"], [2, 0, "Leaf"], [3, 0, "Ember Shaft"]]);
  const help = traceCraftingScene(c, search(gd, "Ember Leaf"));
  assert.match(help, /^Ember Shaft at/m);
  assert.match(help, /^Leaf at/m);
  assert.doesNotMatch(help, /^Smoldering Tinder at/m);
});

test("the two earliest visible changes win regardless of distance or tile insertion order", () => {
  const tiles: [number, number, string][] = [[1, 0, "Leaf"], [2, 0, "Leaf"], [3, 0, "Leaf"]];
  for (const order of [tiles, [...tiles].reverse()]) {
    const { c } = scene(0, order);
    for (const [first, second, last] of [[3, 2, 1], [1, 3, 2], [2, 1, 3]]) {
      remaining(c, first, 3);
      remaining(c, second, 7, false);
      remaining(c, last, 80);
      assert.deepEqual(traceCraftingScene(c).split("\n").filter(line => line.startsWith("Leaf at ")), [
        `Leaf at (${first}, 0) gone in 1 turn.`,
        `Leaf at (${second}, 0) gone within 3 turns.`,
      ]);
    }
  }
});

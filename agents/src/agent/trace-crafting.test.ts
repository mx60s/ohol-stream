import assert from "node:assert/strict";
import { test } from "node:test";
import { VIEW_RADIUS } from "../config.ts";
import { GameData } from "../game/gameData.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { search } from "../game/search.ts";
import { PeopleView } from "./people.ts";
import { plantingResult, traceCraftingScene } from "./trace-crafting.ts";
import { traceRig, call } from "./trace-rig.ts";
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

test("an open recipe distinguishes durable preparation from the timed sequence and rechecks the scene", () => {
  const recipe = search(gd, "Fire");
  const { c, game } = scene("Fire Bow Drill", [[1, 0, "Long Straight Shaft"], [2, 0, "Leaf"],
    [3, 0, "Juniper Tinder"], [4, 0, "Short Shaft"], [5, 0, "Rope"]]);
  const before = traceCraftingScene(c, recipe);
  assert.match(before, /Missing here: Kindling\./);
  assert.match(before, /Rope 5 east \(5, 0\) on Short Shaft 4 east \(4, 0\) makes Tied Short Shaft/);
  assert.doesNotMatch(before, /Use Fire Bow Drill/);
  const change = (name?: string) => c.w.handle({ type: "MX", changes: [{
    x: -1, y: 1, floor: 0, obj: { id: name ? id(name) : 0, contained: [] }, responsibleId: -1,
  }] });
  change("Kindling");
  assert.match(traceCraftingScene(c, recipe), /Use Fire Bow Drill on Long Straight Shaft/);
  change();
  assert.equal(traceCraftingScene(c, recipe), before);
  assert.deepEqual(game.sent, []);
});

test("the timed window shows the hand change before the final combination, without claiming a fire", () => {
  const recipe = search(gd, "Fire");
  for (const hand of ["Leaf", 0]) {
    const { c } = scene(hand, [[1, 0, "Smoldering Tinder"], [-2, 1, "Kindling"]]);
    const prep = traceCraftingScene(c, recipe);
    assert.match(prep, /While Smoldering Tinder changes/);
    assert.match(prep, hand ? /drop on Kindling 2 north-west \(-2, 1\) to swap/ : /empty-handed use picks up Kindling/);
    assert.match(prep, /Finish with Kindling on Burning Tinder to make Fire/);
    assert.doesNotMatch(prep, /Fire already|on Smoldering Tinder/);
  }
  const { c } = scene("Leaf", [[1, 0, "Burning Tinder"]]);
  const missed = traceCraftingScene(c, recipe);
  assert.match(missed, /Missing here: Kindling/);
  assert.doesNotMatch(missed, /Fire already|drop on Kindling/i);
});

test("urgent calls retain countdowns but skip the open recipe and nearby suggestions", () => {
  const { c } = scene("Leaf", [[1, 0, "Ember Shaft"]]);
  const recipe = search(gd, "Fire");
  const timers = traceCraftingScene(c, recipe, undefined, true);
  assert.match(timers, /Ember Shaft at \(1, 0\) becomes Long Straight Shaft/);
  assert.doesNotMatch(timers, /Fire|Kindling|Possible uses/);
  assert.match(traceCraftingScene(c, recipe), /Use Leaf on Ember Shaft/);
});

test("a missing raw input has a different explanation than a ready pairing, even with empty hands", () => {
  const recipe = search(gd, "Fire");
  const missing = traceCraftingScene(scene(0, [[1, 0, "Big Hard Rock"]]).c, recipe);
  assert.match(missing, /Sharp Stone from Stone on Big Hard Rock\. No Stone in view/);
  assert.doesNotMatch(missing, /picks up/);
  const available = traceCraftingScene(scene(0, [[1, 0, "Big Hard Rock"], [0, 2, "Stone"]]).c, recipe);
  assert.match(available, /Stone 2 north \(0, 2\) on Big Hard Rock/);
  assert.match(available, /To pick up Stone, call use with \{"x":0,"y":2\}/);
  const finished = traceCraftingScene(scene("Sharp Stone", [[1, 0, "Straight Branch"]]).c, search(gd, "Sharp Stone"));
  assert.match(finished, /Sharp Stone already in hand/);
  assert.match(finished, /Use Sharp Stone on Straight Branch/);
});

test("different natural sources must give the same product in the actual transition", () => {
  for (const plant of ["Fruiting Milkweed", "Flowering Milkweed", "Milkweed"]) {
    const { c } = scene(0, [[1, 0, plant]]);
    const help = traceCraftingScene(c, search(gd, "Rope"));
    assert.ok(help.includes("Use bare hands on " + plant));
    assert.match(help, /Milkweed Stalk \(4 more needed\)/);
  }
  for (const tree of ["Maple Tree", "Lombardy Poplar Tree"]) {
    const { c } = scene(0, [[1, 0, tree], [2, 0, "Long Straight Shaft"], [3, 0, "Fire Bow Drill"],
      [4, 0, "Juniper Tinder"], [5, 0, "Kindling"]]);
    assert.match(traceCraftingScene(c, search(gd, "Fire")), /Use bare hands on .*Tree at \(1, 0\): get Leaf/);
  }
});

test("offscreen tools are uncertain leads and never count toward preparation", () => {
  const { c } = scene("Flint Chip", [[1, 0, "Fire Bow Drill"], [2, 0, "Long Straight Shaft"]]);
  const places = {
    Kindling: { id: id("Kindling"), at: [[22, 12] as [number, number]] },
    Leaf: { id: id("Leaf"), at: [[20, 9] as [number, number]] },
  };
  const panel = traceCraftingScene(c, search(gd, "Fire"), places);
  assert.match(panel, /Kindling last seen at \(22, 12\).*may be gone/);
  assert.match(panel, /Missing here: Kindling/);
  assert.doesNotMatch(panel, /Use Flint Chip on Fire Bow Drill|Leaf last seen/);
  assert.doesNotMatch(traceCraftingScene(c, search(gd, "Fire")), /last seen/);
});

test("two-part recipes count both copies, reserve completed branches and label swaps", () => {
  const rope = search(gd, "Rope");
  const { c } = scene(0, [[1, 0, "Milkweed Stalk"], [2, 0, "Milkweed Stalk"], [3, 0, "Thread"]]);
  const help = traceCraftingScene(c, rope);
  assert.match(help, /Milkweed Stalk 1 east .* on Milkweed Stalk 2 east .* makes Thread/);
  assert.doesNotMatch(help, /2 more needed|Thread .* on Thread/);
  const swap = traceCraftingScene(scene("Short Shaft", [[-1, 0, "Rope"]]).c, search(gd, "Tied Short Shaft"));
  assert.match(swap, /drop Short Shaft on Rope 1 west .* to swap\. Then use Rope on Short Shaft/);
  const adobe = traceCraftingScene(scene("Reed Bundle", [[1, 0, "Clay"]]).c, search(gd, "Adobe Wall"));
  assert.match(adobe, /Use Reed Bundle on Clay/);
  assert.match(adobe, /Adobe \(2 more needed\)/);
});

test("a single harvest supplies the hand item even when the catalog indexed its changed tree", () => {
  const { c } = scene(0, [[2, 0, "Maple Tree"], [3, 0, "Kindling"], [4, 0, "Long Straight Shaft"],
    [5, 0, "Rope"], [6, 0, "Short Shaft"], [7, 0, "Sharp Stone"]]);
  const source = [...gd.objects.keys()].find(i => gd.name(i) === "Lombardy Poplar Tree (with branch)");
  assert.ok(source);
  c.w.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: source, contained: [] }, responsibleId: -1 }] });
  const panel = traceCraftingScene(c, search(gd, "Fire"));
  assert.match(panel, /Use bare hands on Lombardy Poplar Tree with a branch .*get Small Curved Branch/);
  assert.doesNotMatch(panel, /No Small Curved Branch/);
});

test("the last cutting tool can shape a needed part before being consumed in another branch", () => {
  const recipe = search(gd, "Fire");
  const view = (item: string) => traceCraftingScene(scene("Sharp Stone", [[1, 0, "Tied Short Shaft"],
    [2, 0, "Straight Branch"], [3, 0, item], [4, 0, "Long Straight Shaft"], [5, 0, "Short Shaft"]]).c, recipe);
  assert.match(view("Small Curved Branch"), /Use Sharp Stone on Small Curved Branch/);
  assert.match(view("Small Curved Shaft"), /Use Sharp Stone on Tied Short Shaft/);
});

test("a bare-ground use is a coordinate action, including when the earlier recipe remains open", () => {
  const { c, game } = scene("Basket of Soil", [[1, 0, "Fertile Soil Pit"]]);
  const unload = /Use Basket of Soil on empty ground at \(-1, 0\): get Basket, it becomes Fertile Soil Pile\. Call use with x and y only\./;
  for (const recipe of [undefined, "Basket", "Milkweed Seed", "Fertile Soil Pile", "Dry Planted Carrots"]) {
    const text = traceCraftingScene(c, recipe ? search(gd, recipe) : undefined);
    assert.match(text, unload);
    if (recipe === "Dry Planted Carrots") assert.doesNotMatch(text, /on Fertile Soil Pit/);
  }
  assert.deepEqual(game.sent, []);
  assert.equal(game.world.self!.held.id, id("Basket of Soil"));
  assert.doesNotMatch(traceCraftingScene(c, search(gd, "Fertile Soil Pile"), undefined, true), /Possible uses/);
  for (const hand of ["Banana", "Clay Bowl", "Bowl of Water", "Stone Hatchet"])
    assert.doesNotMatch(traceCraftingScene(scene(hand, []).c), /empty ground/);
  const tongs = scene("Wooden Tongs with Fired Bowl", []).c;
  assert.match(traceCraftingScene(tongs, search(gd, "Clay Bowl")), /empty ground at \(1, 0\).*it becomes Clay Bowl/);
});

test("a bare-ground location must be a known, unfloored, unoccupied neighbor", () => {
  const { c } = scene("Basket of Soil", [[1, 0, "Stone"], [-1, 0, "Stone"]]);
  c.w.cell(0, 1)!.floor = 1;
  c.w.players.set(2, { ...c.w.self!, id: 2, y: -1 });
  assert.doesNotMatch(traceCraftingScene(c), /empty ground/);
  c.w.players.delete(2);
  assert.match(traceCraftingScene(c), /empty ground at \(0, -1\)/);
  const basket = scene("Basket", [[1, 0, "Fertile Soil Deposit"]]).c;
  assert.match(traceCraftingScene(basket), /Use Basket on Fertile Soil Deposit/);
  basket.w.self!.held.contained.push({ id: id("Leaf"), sub: [] });
  assert.doesNotMatch(traceCraftingScene(basket), /Possible uses/);
});

test("the soil option works through the trace commands and real transitions up to a dry planted crop", async () => {
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 23, held: id("Basket"), female: true }], food: 15,
    tiles: [[1, 0, "Fertile Soil Deposit"], [0, 1, "Skewer"], [0, -1, "Carrot Seed Head"]],
    decisions: [
      call("recall", { topic: "Dry Planted Carrots" }),
      call("use", { target: "Fertile Soil Deposit" }),
      call("use", { x: -1, y: 0 }),
      call("drop"), call("use", { target: "Skewer" }), call("use", { target: "Fertile Soil Pile" }),
      call("drop"), call("use", { target: "Carrot Seed Head" }), call("use", { target: "Deep Tilled Row" }),
      call("look"),
    ],
    over: { traceCraftingHelp: true },
  });
  await r.until(() => r.calls.length >= 10);
  assert.match(r.world(1), /Use Basket on Fertile Soil Deposit/);
  assert.match(r.world(2), /Use Basket of Soil on empty ground at \(-1, 0\)/);
  assert.ok(r.game.sent.includes("USE -1 0"));
  assert.match(r.world(3), /Fertile Soil Pile.*\n[\s\S]*Hands: Basket\./);
  assert.match(r.world(5), /Use Skewer on Fertile Soil Pile/);
  assert.match(r.world(8), /Use Carrot Seed Head on Deep Tilled Row/);
  assert.equal(r.game.tile(-1, 0), id("Dry Planted Carrots"));
  assert.match(r.world(9), /Dry Planted Carrots needs water to grow.*Wet Planted Carrots/);
});

test("carry an ingredient to its remembered partner without treating a sighting as inventory", () => {
  const recipe = search(gd, "Fire");
  const places = { "Bow Drill Bow": { id: id("Bow Drill Bow"), at: [[-15, 0] as [number, number]] } };
  for (const hand of [0, "Flint Chips", "Short Shaft"]) {
    const { c, game } = scene(hand, [[4, 1, "Short Shaft"], [2, 2, "Small Curved Shaft"]]);
    const panel = traceCraftingScene(c, recipe, places);
    assert.match(panel, /Short Shaft on Bow Drill Bow makes Fire Bow Drill/);
    if (hand === "Short Shaft") assert.match(panel, /Bow Drill Bow last seen at \(-15, 0\).*may be gone/);
    else assert.doesNotMatch(panel, /-15|call go/);
    if (!hand) assert.match(panel, /pick up Short Shaft, call use with \{"x":4,"y":1\}/);
    else if (hand === "Short Shaft") assert.match(panel, /Carry Short Shaft there.*go with \{"x":-15,"y":0\}/);
    else assert.match(panel, /swap for Short Shaft, call drop with \{"x":4,"y":1\}/);
    assert.deepEqual(game.sent, []);
  }
  const { c } = scene("Short Shaft", [[-4, 0, "Bow Drill Bow"]]);
  assert.match(traceCraftingScene(c, recipe, places), /Use Short Shaft on Bow Drill Bow at \(-4, 0\)/);
  // Far away, already visible or absent on a newly observed tile.
  for (const x of [-5, -120]) {
    places["Bow Drill Bow"].at[0][0] = x;
    const empty = scene("Short Shaft", []).c;
    assert.doesNotMatch(traceCraftingScene(empty, recipe, places), /last seen|call go/);
  }
});

test("a durable tool can be brought back across the edge of sight; a second identical part must be distinct", () => {
  const recipe = search(gd, "Fire");
  const remember = (name: string) => ({ [name]: { id: id(name), at: [[15, 2] as [number, number]] } });
  const { c } = scene("Stone Hatchet", []);
  const panel = traceCraftingScene(c, recipe, remember("Straight Branch"));
  assert.match(panel, /Stone Hatchet on Straight Branch makes Kindling.*Carry Stone Hatchet/);
  const a = scene(0, [[1, 0, "Thread"]]);
  assert.match(traceCraftingScene(a.c, search(gd, "Rope"), remember("Thread")), /Thread on another Thread.*pick up Thread/);
  assert.doesNotMatch(traceCraftingScene(a.c, search(gd, "Rope")), /Thread on another Thread makes Rope/);
});

test("retrieve the outlying durable part before light materials, even if an easier way to begin again is visible", () => {
  const places = { Kindling: { id: id("Kindling"), at: [[18, 1] as [number, number]] } };
  const recipe = search(gd, "Fire");
  const { c } = scene(0, [[1, 1, "Fire Bow Drill"], [2, 1, "Long Straight Shaft"], [3, 1, "Juniper Tree"], [3, 2, "Stone"]]);
  const panel = traceCraftingScene(c, recipe, places);
  assert.match(panel, /Kindling last seen .*go with \{"x":18,"y":1\}/);
  assert.doesNotMatch(panel, /on Juniper Tree|on Long Straight Shaft/);
  assert.doesNotMatch(traceCraftingScene(c, recipe, places, true), /call go/);
  const burning = scene("Kindling", [[1, 0, "Burning Tinder"]]);
  assert.match(traceCraftingScene(burning.c, recipe, places), /Use Kindling on Burning Tinder/);
});

test("a trip needs a purpose, even when two isolated durable parts are remembered", () => {
  const places = {
    Kindling: { id: id("Kindling"), at: [[-13, 4] as [number, number]] },
    "Long Straight Shaft": { id: id("Long Straight Shaft"), at: [[14, 4] as [number, number]] },
  };
  const recipe = search(gd, "Fire");
  // These both matter later, but there's no drill yet. Just checking
  // each in turn caused an endless shuttle between their locations.
  assert.doesNotMatch(traceCraftingScene(scene(0, []).c, recipe, places), /call go/);
  const remote = { Thread: { id: id("Thread"), at: [[-11, 4], [10, 2]] as [number, number][] } };
  const pair = traceCraftingScene(scene(0, []).c, search(gd, "Rope"), remote);
  assert.match(pair, /find both parts.*Thread.*call go with \{"x":10,"y":2\}/);
  remote.Thread.at.pop();
  assert.doesNotMatch(traceCraftingScene(scene(0, []).c, search(gd, "Rope"), remote), /call go/);
});

test("on an errand from a group of finished components, collect from the nearer source and return", () => {
  const places = Object.fromEntries(["Kindling", "Fire Bow Drill", "Long Straight Shaft"].map((n, i) =>
    [n, { id: id(n), at: [[12, i] as [number, number]] }]));
  const recipe = search(gd, "Fire");
  const tiles: [number, number, string][] = [[0, 0, "Juniper Tree"], [5, 3, "Maple Tree"]];
  assert.match(traceCraftingScene(scene(0, tiles).c, recipe, places), /Use bare hands on Juniper Tree/);
  const back = traceCraftingScene(scene("Juniper Tinder", tiles).c, recipe, places);
  assert.match(back, /Carry Juniper Tinder to that site.*call go/);
  assert.doesNotMatch(back, /Use Fire Bow Drill|call drop/);
});

test("a remembered plant is an uncertain lead until seen again, even if its growth stage differs", () => {
  const sites = { "Fruiting Milkweed": { id: id("Fruiting Milkweed"), at: [[13, 2] as [number, number]] } };
  const recipe = search(gd, "Rope");
  const view = traceCraftingScene(scene(0, []).c, recipe, sites);
  assert.match(view, /For Milkweed Stalk, Fruiting Milkweed last seen.*may be gone.*call go/);
  assert.doesNotMatch(view, /call use|call drop/);
});

test("a successful leaf harvest cannot supply the missing branch; retain the drill location", () => {
  const { c } = scene("Leaf", [[1, 1, "Maple Tree"], [-3, 4, "Fire Bow Drill"]]);
  const help = traceCraftingScene(c, search(gd, "Fire"));
  assert.match(help, /Maple Tree has no branch\. Bare hands take only a Leaf/);
  assert.match(help, /Bring Straight Branch back to where you saw Fire Bow Drill at \(-3, 4\)/);
  assert.doesNotMatch(help, /call use|Use bare hands on Maple Tree/);
});

test("only a dry planting result with a verified watering step gets a growth note", () => {
  const exact = "use: tile (366,-215) Deep Tilled Row -> Dry Planted Wheat; holding Wheat Seed Head -> nothing";
  assert.match(plantingResult(gd, exact)!, /Bowl of Water on it makes Wet Planted Wheat/);
  for (const bad of ["said " + exact, "use: nothing happened", exact.replace("Dry", "Wet"), exact.replace("Wheat;", "Unknown;")])
    assert.equal(plantingResult(gd, bad), undefined);
});

test("nested fire and kiln windows need their own materials ready during a longer recipe", () => {
  for (const goal of ["Clay Bowl", "Wet Planted Wheat"]) {
    const { c } = scene("Fire Bow Drill", [[1, 0, "Long Straight Shaft"]]);
    const recipe = search(gd, goal);
    const text = traceCraftingScene(c, recipe);
    assert.match(text, /Fire step has a timer/);
    assert.match(text, /Missing here: .*Kindling/);
    assert.doesNotMatch(text, /Use Fire Bow Drill on Long Straight Shaft/);
    const panel = scene("Firebrand", [[1, 0, "Wood-filled Adobe Kiln"]]);
    const kiln = traceCraftingScene(panel.c, recipe);
    assert.match(kiln, /Missing here: Wet Bowl in Wooden Tongs/);
    assert.doesNotMatch(kiln, /Use Firebrand on Wood-filled Adobe Kiln/);
    const ready = scene("Firebrand", [[1, 0, "Wood-filled Adobe Kiln"], [0, 1, "Wet Bowl in Wooden Tongs"]]);
    assert.match(traceCraftingScene(ready.c, recipe), /Use Firebrand on Wood-filled Adobe Kiln/);
    const busy = scene("Kindling", [[1, 0, "Burning Tinder"], [-1, 0, "Clay"]]);
    assert.match(traceCraftingScene(busy.c, recipe), /Use Kindling on Burning Tinder/);
    assert.doesNotMatch(traceCraftingScene(busy.c, recipe, undefined, true), /Use Kindling|step has a timer/);
  }
});

test("on each side of a two-site errand the open recipe shows only the pickup until the part is held", () => {
  const recipe = search(gd, "Fire");
  for (const [local, remote] of [["Rope", "Small Curved Shaft"], ["Small Curved Shaft", "Rope"]]) {
    const places = { [remote!]: { id: id(remote!), at: [[22, 13] as [number, number]] } };
    const panel = (hand: string) => traceCraftingScene(scene(hand, [[1, 2, local!]]).c, recipe, places);
    const here = panel("Sharp Stone");
    assert.ok(here.includes(`Walking now leaves ${local} behind. To swap for ${local}, call drop with {"x":1,"y":2}`));
    assert.doesNotMatch(here, /call go|22, 13/);
    const carry = panel(local!);
    assert.match(carry, /last seen at \(22, 13\).*may be gone.*Carry .*call go/);
  }
});

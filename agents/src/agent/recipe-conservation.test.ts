import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { search } from "../game/search.ts";
import { PeopleView } from "./people.ts";
import { traceCraftingScene } from "./trace-crafting.ts";
import type { Places } from "./traceview.ts";
import { turnClock } from "./turns.ts";

const gd = new GameData();
const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
const long = "Long Straight Shaft", short = "Short Shaft", sharp = "Sharp Stone";
const drill = "Fire Bow Drill", bow = "Bow Drill Bow";
const cut = /Use Sharp Stone on Long Straight Shaft.*Short Shaft/;
const id = (item: string | number) => {
  if (typeof item === "number") return item;
  const n = gd.idByName(item);
  assert.ok(n, item);
  return n;
};

function scene(held: string | number, tiles: (string | number)[], sites: [string | number, number][] = [], topic = "Fire") {
  const game = new FakeGame(gd, 1, 1, () => 1000);
  game.addPlayer({ id: 1, age: 25, held: id(held), female: true, x: 0, y: 0 });
  tiles.forEach((name, i) => game.setTile(i + 1, 0, id(name)));
  game.start();
  const places: Places = {};
  for (const [name, x] of sites) (places[gd.name(id(name))] ??= { id: id(name), at: [] }).at.push([x, 0]);
  const w = game.world;
  const text = traceCraftingScene({ gd, clock, w, pv: new PeopleView(w, gd) }, search(gd, topic), places);
  assert.deepEqual(game.sent, []);
  assert.equal(w.self!.held.id, id(held));
  return text;
}

test("use the existing short piece before cutting the final long one, even with the cutting tool in hand", () => {
  const local = scene(sharp, [long, short, bow, "Rope"]);
  assert.match(local, /Short Shaft 2 east .*on Bow Drill Bow 3 east .*makes Fire Bow Drill/);
  assert.doesNotMatch(local, cut);
  const trip = scene(sharp, [long, short], [[bow, 14]]);
  assert.match(trip, /Short Shaft on Bow Drill Bow.*last seen.*may be gone.*call drop with \{"x":2,"y":0\}/);
  assert.doesNotMatch(trip, cut);
  assert.match(scene(sharp, [long, short, "Rope"]), /on Short Shaft 2 east .*makes Tied Short Shaft/);
});

test("preserve a staged piece when another branch can advance, without barring the only useful cut", () => {
  const makeSpare = scene(sharp, [long, "Straight Branch"]);
  assert.match(makeSpare, /Use Sharp Stone on Straight Branch.*Long Straight Shaft/);
  assert.doesNotMatch(makeSpare, cut);
  assert.match(scene(sharp, [long, long, "Straight Branch"]), cut, "a spare is available");
  assert.match(scene(sharp, [long, bow, "Straight Branch"]), cut, "the first short can be used immediately");
  assert.match(scene(sharp, [long, "Milkweed"]), cut, "avoid putting down the tool for an unrelated harvest");
  assert.match(scene(sharp, [long]), cut, "the only local option is still available");
  assert.match(scene(sharp, [long, "Straight Branch"], [], short), cut, "a separate chosen goal is not overridden");
});

test("a sole durable ingredient can return to the worksite before an unrelated bare-hand harvest", () => {
  // The drill is remembered farther than a dropped shaft could be recalled from there.
  const back = scene(long, [63], [[drill, 35]]);
  assert.match(back, /Fire Bow Drill last seen.*may be gone.*Carry Long Straight Shaft.*go with \{"x":35,"y":0\}/);
  assert.doesNotMatch(back, /call drop/i);
  const arrival = scene(long, [drill], [[63, -16]]);
  assert.match(arrival, /call drop with \{\} to leave Long Straight Shaft near Fire Bow Drill/);
  assert.doesNotMatch(arrival, /call go/);
  const free = scene(0, [drill, long], [[63, -16]]);
  assert.match(free, /For Straight Branch.*Maple Tree.*go with \{"x":-16,"y":0\}/);
  assert.match(scene(long, [63]), /Call drop with \{\}/, "no known worksite");
  assert.match(scene(long, [63], [[drill, 60]]), /Call drop with \{\}/, "no plausible errand");
});

test("active clocks and direct work still take precedence over moving supplies", () => {
  const use = scene(long, [drill, short, "Rope"]);
  assert.match(use, /Rope 3 east .*on Short Shaft 2 east .*makes Tied Short Shaft/);
  const fire = scene("Kindling", ["Burning Tinder", long], [[drill, 14]]);
  assert.match(fire, /Use Kindling on Burning Tinder/);
  assert.doesNotMatch(fire, /call go|call drop/);
});

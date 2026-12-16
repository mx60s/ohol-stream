import assert from "node:assert/strict";
import { test } from "node:test";
import { VIEW_RADIUS } from "../config.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { PeopleView } from "./people.ts";
import { traceCraftingScene } from "./trace-crafting.ts";
import { turnClock } from "./turns.ts";

const gd = new GameData();
const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
function id(name: string | number) {
  if (typeof name === "number") return name;
  const i = gd.idByName(name);
  assert.ok(i, name);
  return i;
}

function scene(hand: string | number, ...tiles: (string | number)[]) {
  const game = new FakeGame(gd, 1, 1, () => 1000);
  game.addPlayer({ id: 1, age: 23, x: 0, y: 0, female: true, held: id(hand) });
  tiles.forEach((name, i) => game.setTile(i + 1, 0, id(name)));
  game.start();
  const w = game.world;
  const ctx = { gd, w, clock, pv: new PeopleView(w, gd) };
  return { game, panel: (topic?: string) => traceCraftingScene(ctx, topic ? search(gd, topic) : undefined) };
}

test("default and completed panels skip visible duplicates before choosing the nearest uses", () => {
  const { game, panel } = scene("Sharp Stone", "Short Shaft", "Stakes", "Flint", "Flint Chips", "Straight Branch");
  const initial = [...game.tiles];
  for (const topic of [undefined, "Sharp Stone"]) {
    const text = panel(topic);
    assert.doesNotMatch(text, /on Short Shaft|on Flint/);
    assert.match(text, /Use Sharp Stone on Straight Branch at \(5, 0\)/);
    if (topic) assert.match(text, /Sharp Stone already in hand/);
  }
  assert.deepEqual([...game.tiles], initial);
  assert.deepEqual(game.sent, []);
  assert.equal(game.world.self!.held.id, id("Sharp Stone"));
  const done = scene("Stone", "Big Hard Rock", "Sharp Stone").panel("Sharp Stone");
  assert.match(done, /Sharp Stone already 2 east/);
  assert.doesNotMatch(done, /Use Stone on Big Hard Rock/);
});

test("partial piles and stacked products count, including for reverse uses, until the spare leaves view", () => {
  const partial = gd.transition(0, id("Flint Chips"))!.newTarget;
  const { game, panel } = scene("Sharp Stone", "Short Shaft", "Pile of Stakes", "Flint", partial);
  assert.equal(panel(), "");
  const changes = [2, 4].map(x => ({ x, y: 0, floor: 0, obj: { id: 0, contained: [] }, responsibleId: -1 }));
  changes.push({ ...changes[0], x: VIEW_RADIUS + 1, obj: { id: id("Stakes"), contained: [] } });
  game.world.handle({ type: "MX", changes });
  assert.match(panel(), /on Short Shaft.*Stakes\.\nUse Sharp Stone on Flint.*Flint Chips/);
  assert.equal(scene("Short Shaft", "Sharp Stone", "Stakes").panel(), "");
  assert.match(scene("Short Shaft", "Sharp Stone").panel(), /Then use Sharp Stone on Short Shaft/);
});

test("two-copy combinations keep a second component, and an open project can require more", () => {
  const pair = /Use Milkweed Stalk on Milkweed Stalk.*Thread/;
  assert.match(scene("Milkweed Stalk", "Milkweed Stalk", "Thread").panel(), pair);
  const { panel } = scene("Milkweed Stalk", "Milkweed Stalk", "Thread", "Thread");
  assert.doesNotMatch(panel(), pair);
  assert.match(panel("Fire"), pair);
  const shaft = scene("Sharp Stone", "Long Straight Shaft", "Short Shaft");
  assert.doesNotMatch(shaft.panel(), /on Long Straight Shaft/);
  assert.match(shaft.panel("Fire"), /Use Sharp Stone on Long Straight Shaft.*Short Shaft/);
});

test("ground unloading, harvesting, storage, food, fixed construction, co-products and live timers survive", () => {
  assert.match(scene("Basket of Soil", "Fertile Soil Pile").panel(), /on empty ground/);
  assert.match(scene(0, "Flint Chips", "Flint Chip").panel(), /Use bare hands on Flint Chips/);
  assert.match(scene("Stakes", "Stakes", "Pile of Stakes").panel(), /Use Stakes on Stakes/);
  assert.match(scene("Sharp Stone", "Seeding Wild Carrot", "Dug Wild Carrot").panel(), /on Seeding Wild Carrot/);
  assert.match(scene("Adobe", "Partial Adobe Wall", "Adobe Wall").panel(), /on Partial Adobe Wall/);
  assert.match(scene("Basket", "Fertile Soil Deposit", "Basket of Soil").panel(), /on Fertile Soil Deposit/);
  const timed = scene("Kindling", "Burning Tinder", "Fire").panel();
  assert.match(timed, /Use Kindling on Burning Tinder/);
  assert.match(timed, /Burning Tinder at .*becomes Spent Tinder/);
});

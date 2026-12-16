import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { search } from "../game/search.ts";
import { PeopleView } from "./people.ts";
import { traceCraftingScene } from "./trace-crafting.ts";
import { call, traceRig } from "./trace-rig.ts";
import type { Places } from "./traceview.ts";
import { turnClock } from "./turns.ts";

const gd = new GameData();
const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
const crop = "Dry Planted Wheat";
const id = (s: string | number) => {
  if (typeof s === "number") return s;
  const n = gd.idByName(s);
  assert.ok(n, s);
  return n;
};

function scene(held: string | number, tiles: (string | number)[] = []) {
  const game = new FakeGame(gd, 1, 1, () => 1000);
  game.addPlayer({ id: 1, x: 0, y: 0, female: true, age: 22, held: id(held) });
  tiles.forEach((name, i) => game.setTile(i + 1, 0, id(name)));
  game.start();
  const w = game.world;
  const panel = (goal = crop, places?: Places) =>
    traceCraftingScene({ gd, w, clock, pv: new PeopleView(w, gd) }, search(gd, goal), places);
  const fill = (x: number) => w.handle({ type: "MX", changes: [{
    x, y: 0, floor: 0, obj: { id: game.tile(x, 0), contained: [{ id: id("Leaf"), sub: [] }] }, responsibleId: -1,
  }] });
  return { game, panel, fill };
}

const sighting = (name: string): Places => ({ [name]: { id: id(name), at: [[15, -2]] } });

test("an empty harvest fixture can yield a vessel, while a filled one would take out the contents", () => {
  const fixture = "Tule Stumps with Basket";
  const { game, panel, fill } = scene(0, [fixture, fixture, "Fertile Soil Deposit"]);
  assert.match(panel(), /Use bare hands on Tule Stumps with Basket at \(1, 0\): get Basket/);
  fill(1);
  assert.match(panel(), /Use bare hands on Tule Stumps with Basket at \(2, 0\): get Basket/);
  fill(2);
  assert.doesNotMatch(panel(), /Use bare hands on Tule Stumps|call use/);
  assert.equal(game.world.self!.held.id, 0);
  assert.deepEqual(game.sent, []);
});

test("only a visibly empty vessel gets pickup and travel hints, never a swap onto its slots", () => {
  const { panel, fill } = scene("Skewer", ["Basket", "Fertile Soil Deposit"]);
  assert.match(panel(), /To pick up Basket, first call drop with \{\}/);
  assert.doesNotMatch(panel(), /swap/);
  fill(1);
  assert.doesNotMatch(panel(), /pick up Basket|Use Basket on/);
  const remembered = sighting("Fertile Soil Deposit");
  assert.match(scene("Basket").panel(crop, remembered), /last seen .*may be gone.*Carry Basket.*call go/);
  assert.doesNotMatch(scene(0, ["Fertile Soil Deposit"]).panel(crop, sighting("Basket")), /Basket last seen|call go/);
});

test("check fixed sources and tools against their actual transition, including partial states", () => {
  const pit = gd.transition(id("Basket"), id("Fertile Soil Pit"))!.newTarget;
  assert.match(scene("Basket", [pit]).panel(), /Use Basket on Fertile Soil Pit \(8\/9 left\).*get Basket of Soil/);
  assert.match(scene("Clay Bowl", ["Canada Goose Pond with Egg", crop]).panel("Wet Planted Wheat"),
    /Use Clay Bowl on Canada Goose Pond with Egg.*get Bowl of Water/);
  assert.match(scene("Reed Bundle", ["Harvested Tule"]).panel(), /Use Reed Bundle on Harvested Tule.*Tule Stumps with Basket/);
  assert.match(scene("Flint Chip", ["Tule Reeds"]).panel(), /Use Flint Chip on Tule Reeds.*Harvested Tule/);
  assert.match(scene("Stone Hoe", ["Fertile Soil Pile"]).panel(), /Use Stone Hoe on Fertile Soil Pile.*Deep Tilled Row/);
  assert.match(scene(0, ["Wheat Sheaf", "Deep Tilled Row"]).panel(), /Use bare hands on Wheat Sheaf.*get Wheat Seed Head/);
  assert.doesNotMatch(scene("Skewer", ["Fertile Soil Deposit"]).panel(), /Use Skewer on Fertile Soil Deposit/);
  assert.doesNotMatch(scene("Basket", ["Wormy Empty Fertile Soil Pit"]).panel(), /Use Basket on/);
});

test("a second component is real, and the returned tool still serves the open project", () => {
  assert.doesNotMatch(scene(0, ["Reed Bundle"]).panel(), /on Reed Bundle/);
  assert.match(scene("Reed Bundle", ["Reed Bundle"]).panel(), /Use Reed Bundle on Reed Bundle.*Basket/);
  assert.match(scene("Skewer", ["Straw"]).panel(), /Use Skewer on Straw.*Weak Skewer.*Basket/);
  assert.match(scene("Weak Skewer", ["Basket", "Fertile Soil Deposit"]).panel(), /pick up Basket/);
  assert.match(scene("Weak Skewer", ["Fertile Soil Pile"]).panel(), /Use Weak Skewer on Fertile Soil Pile.*Deep Tilled Row/);
  assert.doesNotMatch(scene("Weak Skewer", ["Skewer", "Fertile Soil Pile"]).panel(), /Use Weak Skewer/);
  assert.match(scene("Kindling", ["Burning Tinder", "Straw", "Skewer"]).panel("Fire"), /Use Kindling on Burning Tinder/);
});

test("only an unknown natural source prompts scouting while holding its tool, away from care and urgent cues", () => {
  const { game, panel } = scene("Sharp Stone", ["Maple Tree"]);
  assert.match(panel(), /No Sapling in view\.\nTo explore, use go with a distance/);
  assert.match(panel(crop, sighting("Sapling")), /Sapling last seen.*Carry Sharp Stone/);
  assert.doesNotMatch(panel(crop, sighting("Sapling")), /To explore/);
  assert.doesNotMatch(scene("Leaf", ["Sharp Stone"]).panel(), /To explore/);
  game.world.players.set(2, { ...game.world.self!, id: 2, age: 1, ancestors: [1] });
  assert.doesNotMatch(panel(), /To explore/);
});

test("ordinary trace actions take raw wheat, stone, milkweed, tule, sapling and soil through planting", async () => {
  const use = (x: number, y: number) => call("use", { x, y });
  const put = (x: number, y: number) => call("drop", { x, y });
  const decisions = [
    call("recall", { topic: "planting wheat" }), use(0, 1), use(0, -1), use(2, 0), use(1, 1), put(0, 0),
    use(1, -1), put(0, -2), use(-1, 0), use(0, -2), use(0, -2), use(1, 1), use(1, 1),
    use(2, 2), use(2, 1), put(3, 1), use(2, 0), use(2, 1), put(3, 0), use(-1, 1), use(2, 1), call("look"),
  ];
  const count = decisions.length;
  const r = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }],
    tiles: [[0, 1, "Stone"], [0, -1, "Big Hard Rock"], [2, 0, "Sapling"], [1, 1, "Tule Reeds"],
      [1, -1, "Milkweed"], [-1, 0, "Milkweed"], [2, 2, "Fertile Soil Deposit"], [-1, 1, "Ripe Wheat"]],
    decisions, over: { traceCraftingHelp: true },
  });
  await r.until(() => r.calls.length >= count, 15000);
  assert.equal(r.calls.length >= count, true);
  assert.match(r.world(12), /Use bare hands on Tule Stumps with Basket/);
  assert.match(r.world(13), /Use Basket on Fertile Soil Deposit/);
  assert.match(r.world(14), /Use Basket of Soil on empty ground/);
  assert.match(r.world(17), /Use Skewer on Fertile Soil Pile/);
  assert.match(r.world(19), /Use bare hands on Ripe Wheat/);
  assert.match(r.world(20), /Use Wheat Seed Head on Deep Tilled Row/);
  assert.equal(r.game.tile(2, 1), id(crop));
});

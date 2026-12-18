import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { Body } from "../game/body.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { traceRig } from "./trace-rig.ts";
import { recallTopic, rememberedPlace, resultText, type RecallCtx } from "./traceview.ts";

const gd = new GameData();
const player = { id: 1, x: 0, y: 0, age: 22, female: true, held: 0 };
function id(title: string): number {
  const n = gd.idByName(title);
  assert.ok(n, title);
  return n;
}
function recipeCtx(): RecallCtx {
  const r = traceRig({ gd, players: [player], decisions: [], tiles: [[4, 0, "Gooseberry"], [3, 0, "Wild Onion"]],
    over: { traceRecipeOnly: true, traceCraftingHelp: true } });
  return r.A.recallCtx(r.A.viewCtx(r.game.world));
}
function body(held: string, target: string, book = true) {
  const g = new FakeGame(gd, 1, 2);
  g.addPlayer({ ...player, held: held ? id(held) : 0 });
  if (target) g.setTile(1, 0, id(target));
  g.food = 7;
  g.start();
  const b = new Body(g.conn, g.world, gd);
  b.traceRecipeOnly = book;
  return b;
}
async function use(held: string, target: string) {
  const raw = await body(held, target).use(1, 0);
  return resultText("use", raw, { recipeData: gd });
}

test("eggs cook on a hot rock, require a plate, and a burned egg can only be cleared", async () => {
  for (const [held, target] of [["Cold Goose Egg", "Skewer"], ["Skewer", "Cold Goose Egg"]]) {
    const failed = await use(held, target);
    assert.match(failed, /does nothing.*raw.*Omelette.*Hot Flat Rock.*Clay Plate/);
  }
  assert.match(await use("", "Hot Flat Rock"), /cooking surface.*Cold Goose Egg/);
  const cooking = await use("Cold Goose Egg", "Hot Flat Rock");
  assert.match(cooking, /Cooked Omelette.*burns.*Clay Plate/);
  const bare = await use("", "Cooked Omelette");
  assert.match(bare, /bare hands.*burns.*Clay Plate/);
  assert.doesNotMatch(bare, /fixed in place/);
  assert.match(await use("Clay Plate", "Cooked Omelette"), /you now hold an Omelette/);
  assert.ok(gd.isFood(id("Omelette")));
  assert.ok(!gd.isFood(id("Cooked Omelette")));
  assert.ok(!gd.isFood(id("Burned Omelette")));
  assert.equal(gd.transition(-1, id("Cooked Omelette"))?.newTarget, id("Burned Omelette"));
  assert.match(await use("", "Burned Omelette"), /cannot be eaten.*Skewer or Weak Skewer/);
  for (const tool of ["Skewer", "Weak Skewer"]) {
    assert.equal(gd.transition(id(tool), id("Burned Omelette"))?.newTarget, id("Hot Flat Rock"));
  }
  assert.doesNotMatch(await body("", "Cooked Omelette", false).use(1, 0), /burns/);
});

test("a failed eat explains a raw or unfinished food, including the held item", async () => {
  assert.match(await body("", "Cooked Omelette").forage(1, 0), /Clay Plate/);
  assert.match(await body("Cold Goose Egg", "").forage(), /raw.*Omelette/);
  assert.match(await body("", "Wild Potato Tubers").forage(1, 0), /for planting/);
  assert.doesNotMatch(await body("Cold Goose Egg", "", false).forage(), /Omelette/);
});

test("a fired pot stays in the tongs until released, even when dropped", async () => {
  for (const [ware, loaded] of [["Bowl", "Wooden Tongs with Fired Bowl"], ["Plate", "Fired Plate in Wooden Tongs"]]) {
    const fired = await use(`Wet ${ware} in Wooden Tongs`, "Firing Adobe Kiln");
    assert.match(fired, /still in the tongs.*empty ground/);
    const raw = await body(loaded, "").drop(1, 0);
    assert.match(resultText("drop", raw, { recipeData: gd }), /Dropping them leaves the two together/);
    assert.doesNotMatch(resultText("drop", raw), /Dropping/);
    assert.doesNotMatch(await use("", loaded), /Dropping/);
    const t = gd.groundUse(id(loaded));
    assert.equal(t?.newTarget, id("Clay " + ware));
    assert.equal(t?.newActor, id("Wooden Tongs"));
  }
});

test("egg and fired pottery searches identify finished recipes without changing the selected title", () => {
  const c = recipeCtx();
  for (const q of ["egg", "raw egg", "cook", "cooking", "cooked egg"]) {
    assert.match(recallTopic(q, c, 22, () => assert.fail(q)), /(?:, |: )Omelette[.,]/);
  }
  for (const q of ["Cold Goose Egg", "Cooked Omelette", "Burned Omelette", "Hot Flat Rock"]) {
    const result = recallTopic(q, c, 22, title => { assert.equal(title, gd.name(id(q))); return false; });
    assert.match(result, /See also Omelette\./);
  }
  for (const q of ["Wooden Tongs with Fired Bowl", "Fired Plate in Wooden Tongs"]) {
    assert.match(recallTopic(q, c, 22), /still in the tongs.*empty ground/);
  }
  const page = recallTopic("Omelette", c, 22, () => false);
  assert.match(page, /empty tile.*Drop/);
  assert.match(page, /Clay Plate on Cooked Omelette .*you get Omelette/);
});

test("food recall skips a known empty or replaced tile and flags unconfirmed sightings", () => {
  const c = recipeCtx();
  c.places = { Gooseberry: { id: id("Gooseberry"), at: [[1, 0], [3, 0], [4, 0], [500, 0]] } };
  assert.deepEqual(rememberedPlace("Gooseberry", c.places, [0, 0], c.gameS, c)?.at, [4, 0]);
  const food = recallTopic("food", c, 22, () => assert.fail("category opened a page"));
  assert.match(food, /Past sightings.*Gooseberry at \(4, 0\)/);
  assert.match(food, /Food recipes in the book: .*Wild Carrot/);
  const where = recallTopic("where is food", c, 22);
  assert.doesNotMatch(where, /\(1, 0\)|\(3, 0\)|Wild Onion|recipes/);
  c.places.Gooseberry.at = [[1, 0], [3, 0]];
  assert.equal(rememberedPlace("Gooseberry", c.places, [0, 0], c.gameS, c), null);
  assert.match(recallTopic("food", c, 22), /no remaining food/);
  assert.doesNotMatch(recallTopic("Gooseberry", c, 22), /Gooseberry at/);
  c.places.Gooseberry.at = [[500, 0]];
  assert.equal(rememberedPlace("Gooseberry", c.places, [0, 0], c.gameS, c)?.stale, true);
  assert.match(recallTopic("food", c, 22), /may be gone/);
});

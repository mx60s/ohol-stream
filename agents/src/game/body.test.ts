// Body skills against the in-process fake server (real game data, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData, withArticle } from "./gameData.ts";
import { plantNote } from "./plant-feedback.ts";
import { ANIMAL_JUMP_TILES, Body, sayLimit } from "./body.ts";
import { FakeGame } from "./fakeGame.ts";
import { resultText } from "../agent/traceview.ts";
import { madeNames } from "../inventions.ts";

const gd = new GameData();
const SHARP_STONE = gd.idByName("Sharp Stone")!;
const BUSH = gd.idByName("Wild Gooseberry Bush")!;

function setup(held: number, bushAt: [number, number]) {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 20, held, female: true });
  g.setTile(bushAt[0], bushAt[1], BUSH);
  return g;
}

test("forage with a tool in hand: eats, then picks the tool back up", async () => {
  const g = setup(SHARP_STONE, [5, 0]);
  g.food = 8;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.forage();
  assert.equal(g.world.self!.held.id, SHARP_STONE, `tool back in hand (${r})`);
  assert.ok(g.food > 8, "ate");
  assert.match(r, /ate .*Gooseberry/);
  assert.match(r, /picked Sharp Stone back up/);
  assert.equal([...g.tiles.values()].filter((id) => id === SHARP_STONE).length, 0, "no stone left on the ground");
  // the tool was set down next to the food, not back where we started
  const drop = g.sent.find((c) => c.startsWith("DROP"))!;
  const [, dx, dy] = drop.split(" ").map(Number);
  assert.ok(Math.max(Math.abs(dx - 5), Math.abs(dy)) <= 2, `dropped next to the bush, not at the start (${drop})`);
});

test("forage carrying a baby: takes it along, sets it down by the food only briefly, and re-picks it", async () => {
  const g = setup(-2, [8, 0]);
  g.addPlayer({ id: 2, x: 0, y: 0, age: 0.5, held: 0, female: false, motherId: 1 });
  g.food = 6;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.forage();
  assert.equal(g.world.self!.held.id, -2, `baby back in arms (${r})`);
  assert.match(r, /picked up baby .* again/);
  const down = g.babyLog.find((e) => e[2] === "down")!;
  const up = g.babyLog.find((e) => e[2] === "up" && e[0] >= down[0])!;
  assert.ok(down && up, "baby was put down and picked up");
  assert.ok(up[0] - down[0] < 2000, `baby down only briefly (${up[0] - down[0]} ms)`);
  const baby = g.players.get(2)!;
  assert.ok(Math.max(Math.abs(baby.x - 8), Math.abs(baby.y)) <= 2, "baby was carried to the food");
  // the walk to the food happened with the baby in arms: the first MOVE precedes the DROP
  assert.ok(g.sent.findIndex((c) => c.startsWith("MOVE")) < g.sent.findIndex((c) => c.startsWith("DROP")));
});

test("forage reports a baby it could not pick back up, with where it is", async () => {
  const g = setup(-2, [3, 0]);
  g.addPlayer({ id: 2, x: 0, y: 0, age: 0.5, held: 0, female: false, motherId: 1 });
  g.start();
  // sabotage: the server ignores the pickup
  const conn = g.conn;
  const body = new Body({ send: (c: string) => (c.startsWith("BABY") ? undefined : conn.send(c)) }, g.world, gd);
  const r = await body.forage();
  assert.match(r, /COULDN'T PICK THE BABY BACK UP/);
  assert.match(r, /baby #2 is at/);
});

test("a long walk stops on an urgent interrupt between legs", async () => {
  const g = setup(0, [100, 100]);
  g.start(40);
  const body = new Body(g.conn, g.world, gd);
  let legs = 0;
  body.interrupt = () => (legs++ >= 1 ? "your baby says F" : null);
  const r = await body.walkTo([[40, 0]]);
  assert.match(r, /stopped walking at .*your baby says F/);
});

test("onWalk reports each walk's start and target once (approach: the target tile, not the tile beside it)", async () => {
  const g = setup(0, [100, 100]);
  g.start(40);
  const body = new Body(g.conn, g.world, gd);
  const walks: [number[], number[]][] = [];
  body.onWalk = (from, to) => walks.push([from, to]);
  assert.equal(await body.walkTo([[5, 0]]), "arrived");
  assert.equal(await body.walkTo([[5, 0]]), "arrived", "already there: no walk");
  await body.approach(100, 100);
  assert.deepEqual(walks[0], [[0, 0], [5, 0]]);
  assert.deepEqual(walks[1], [[5, 0], [100, 100]]);
  assert.equal(walks.length, 2);
});

/** tiles the MOVE commands walked through */
function walked(g: FakeGame): [number, number][] {
  const out: [number, number][] = [];
  for (const c of g.sent.filter((s) => s.startsWith("MOVE"))) {
    const p = c.split(" ");
    const sx = Number(p[1]), sy = Number(p[2]);
    const d = p.slice(4).map(Number);
    for (let i = 0; i < d.length; i += 2) out.push([sx + d[i], sy + d[i + 1]]);
  }
  return out;
}

test("a builder between two walls, an oven and an oven base can leave by an open diagonal", async () => {
  // West 13, rounds 1096–1162. The original client and server allow a diagonal
  // step even when both orthogonal neighbors block movement.
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: -507, y: 302, age: 33, held: 0, female: true });
  g.setTile(-508, 302, gd.idByName("Adobe Wall")!);
  g.setTile(-506, 302, gd.idByName("Marked Pine Wall")!);
  g.setTile(-507, 303, gd.idByName("Adobe Oven Base")!);
  g.setTile(-507, 301, gd.idByName("Adobe Oven")!);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  for (const [x, y] of [[-508, 302], [-506, 302], [-507, 303], [-507, 301]]) {
    assert.equal(g.world.walkable(x, y), false);
  }
  for (const [x, y] of [[-506, 303], [-506, 301], [-508, 303], [-508, 301]]) {
    assert.deepEqual(body.findPath([-507, 302], [[x, y]]), [[x, y]]);
  }
  assert.equal(await body.walkTo([[-506, 303]]), "arrived");
  assert.deepEqual(walked(g), [[-506, 303]]);
});

test("a blocked landing or a downward step off a blocked start still prevents a diagonal", () => {
  const g = setup(0, [10, 0]);
  const wall = gd.idByName("Adobe Wall")!;
  // The native downward restriction includes both downward diagonals.
  for (let x = -1; x <= 1; x++) for (let y = 0; y <= 1; y++) g.setTile(x, y, wall);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(body.findPath([0, 0], [[1, 1]]), null);
  assert.equal(body.findPath([0, 0], [[-1, -1], [0, -1], [1, -1]]), null);
});

test("pathing goes around a dangerous animal when there is room", async () => {
  const g = setup(0, [99, 99]);
  const BOAR = gd.idByName("Wild Boar")!;
  assert.equal(gd.dangerRadius(BOAR), 1);
  assert.equal(gd.dangerRadius(gd.idByName("Knife")!), 0, "a weapon on the ground is not an animal");
  g.setTile(5, 0, BOAR);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.walkTo([[10, 0]]);
  assert.equal(r, "arrived");
  const close = walked(g).filter(([x, y]) => Math.max(Math.abs(x - 5), Math.abs(y)) <= ANIMAL_JUMP_TILES);
  assert.equal(ANIMAL_JUMP_TILES, 4);
  assert.deepEqual(close, [], "never within a boar's jump (4 tiles)");
  assert.deepEqual(body.takeNotes(), []);
});

test("pathing that has to pass a dangerous animal says so", async () => {
  const g = setup(0, [99, 99]);
  const WALL = [...gd.objects.values()].find((o) => o.blocksWalking && o.permanent && /^Stone Wall/.test(o.name))!.id;
  for (let x = -2; x <= 12; x++) {
    g.setTile(x, 1, WALL);
    g.setTile(x, -1, WALL);
  }
  g.setTile(10, 2, gd.idByName("Wild Boar")!); // right next to where we are going
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.walkTo([[10, 0]]), "arrived");
  const notes = body.takeNotes();
  assert.match(notes.join(), /your path passed within 2 tiles of a Wild Boar at \(10,2\); no safer way around/);
  assert.equal(notes.length, 1, "one note per animal, at its closest");
  assert.ok(walked(g).some(([x, y]) => x === 10 && y === 0));
});

test("starting within a swarm's jump margin still routes around its biting range", async () => {
  const g = setup(0, [99, 99]);
  const SWARM = gd.idByName("Mosquito Swarm")!;
  g.setTile(3, 0, SWARM); // straight ahead, 3 tiles away: we start inside its 4-tile margin
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.walkTo([[6, 0]]), "arrived");
  const bitten = walked(g).filter(([x, y]) => Math.max(Math.abs(x - 3), Math.abs(y)) <= 1);
  assert.deepEqual(bitten, [], "never within the swarm's biting range");
});

test("pick_up_baby with full hands says why instead of a silent 'nothing happened'", async () => {
  const g = setup(SHARP_STONE, [9, 9]);
  g.addPlayer({ id: 2, x: 1, y: 0, age: 0.5, held: 0, female: false, motherId: 1 });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.pickUpBaby(2);
  assert.equal(r, "tried to pick up #2: your hands are full (holding Sharp Stone); drop it first");
  assert.equal(g.sent.filter((c) => c.startsWith("BABY")).length, 0, "nothing sent");
});

test("a use the game has no transition for says so; a real one doesn't", async () => {
  const KINDLING = gd.idByName("Kindling")!, LFF = gd.idByName("Large Fast Fire")!, FIRE = gd.idByName("Fire")!;
  const g = setup(KINDLING, [9, 9]);
  g.setTile(1, 0, LFF);
  g.setTile(0, 1, FIRE);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.use(1, 0), "use at (1,0): nothing happened (a Kindling does nothing on a Large Fast Fire; what works on it: a Long Straight Shaft (not found in the wild: it is made; you get Firebrand); a Skewered Goose (not found in the wild: it is made; you get Burnt Goose); a Skewered Rabbit (not found in the wild: it is made; you get Burnt Rabbit))");
  assert.doesNotMatch(await body.use(0, 1), /does nothing/);
});

test("a click that does nothing names what works on the clicked thing, as the client's hint does", async () => {
  const id = (n: string) => gd.idByName(n)!;
  const g = setup(id("Leaf"), [9, 9]);
  g.setTile(1, 0, id("Burning Tinder"));
  g.setTile(0, 1, id("Smoldering Tinder"));
  g.setTile(-1, 0, id("Big Hard Rock"));
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.resultHints = true;
  assert.equal(await body.use(1, 0), "use at (1,0): nothing happened (a Leaf does nothing on a Burning Tinder; what works on it: a Kindling (not found in the wild: it is made; uses up the Kindling, it becomes Fire))");
  assert.equal(await body.use(0, 1), "use at (0,1): nothing happened (a Leaf does nothing on a Smoldering Tinder)", "nothing works on it: it changes on its own");
  await body.drop(0, -1);
  assert.equal(await body.use(-1, 0), "use at (-1,0): nothing happened (bare hands do nothing on a Big Hard Rock; it's fixed in place and can't be carried; what works on it: a Stone (you get Sharp Stone); a Shovel (not found in the wild: it is made; you get Shovel (4/5 left), it becomes Dug Big Rock))");
});

test("recipe-only mode keeps failed-use facts but omits alternatives for held items and bare hands", async () => {
  const g = setup(gd.idByName("Leaf")!, [9, 9]);
  g.setTile(1, 0, gd.idByName("Burning Tinder")!);
  g.setTile(-1, 0, gd.idByName("Big Hard Rock")!);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(body.traceRecipeOnly, false);
  body.traceRecipeOnly = true;
  for (const hints of [false, true]) {
    body.resultHints = hints;
    assert.equal(await body.use(1, 0), "use at (1,0): nothing happened (a Leaf does nothing on a Burning Tinder)");
    assert.equal(body.lastNoop?.target, gd.idByName("Burning Tinder"));
  }
  await body.drop(0, -1);
  assert.equal(await body.use(-1, 0), "use at (-1,0): nothing happened (bare hands do nothing on a Big Hard Rock; it's fixed in place and can't be carried)");
  assert.match(await body.takeOut(0, -1), /to pick it up, "use" it with empty hands/);
});

test("a failed grab reports what happened without calling a moving animal fixed or suggesting a recipe", async () => {
  const turkey = gd.idByName("Turkey")!;
  assert.equal(gd.animalMove(turkey), "flee");
  // The briefly poked turkey is a different object with the same displayed name.
  const poked = [...gd.objects.values()].find(o => o.name.startsWith("Turkey#"))!;
  for (const [id, recipeOnly] of [
    [turkey, true], [poked.id, false], [gd.idByName("Penguin")!, true], [gd.idByName("Domestic Sheep")!, false],
  ] as const) {
    const g = setup(0, [9, 9]);
    g.setTile(1, 0, id);
    g.start();
    const body = new Body(g.conn, g.world, gd);
    body.traceRecipeOnly = recipeOnly;
    body.resultHints = true;
    const raw = await body.use(1, 0);
    const animal = withArticle(gd.name(id));
    assert.equal(raw, `use at (1,0): nothing happened (you can't pick up ${animal} with bare hands)`);
    assert.equal(resultText("use", raw, { action: { type: "use" } }),
      `Nothing happened: you cannot pick up ${animal} with bare hands.`);
    assert.equal(body.lastNoop?.target, id);
  }
});

test("failed take-out and swap do not describe a live turkey as fixed in place", async () => {
  const g = setup(0, [9, 9]);
  g.setTile(1, 0, gd.idByName("Turkey")!);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.resultHints = true;
  assert.equal(await body.takeOut(1, 0), "take out at (1,0): nothing happened (the Turkey is not a container)");
  g.players.get(1)!.held = SHARP_STONE;
  g.world.self!.held = { id: SHARP_STONE, contained: [] };
  assert.equal(await body.swap(1, 0), "swap at (1,0): nothing happened (the Turkey can't be picked up)");
});

test("recipe-only mode explains reversed ingredients without revealing the product and preserves a real craft", async () => {
  const g = setup(gd.idByName("Small Curved Shaft")!, [9, 9]);
  g.setTile(1, 0, gd.idByName("Rope")!);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.resultHints = true;
  assert.match(await body.use(1, 0), /Hold the Rope and use it on the Small Curved Shaft/);
  body.traceRecipeOnly = true;
  assert.equal(await body.use(1, 0), "use at (1,0): nothing happened (a Small Curved Shaft does nothing on a Rope. These ingredients are reversed. The Rope goes in your hand)");
  await body.drop(0, 1);
  await body.use(1, 0);
  assert.match(await body.use(0, 1), /tile \(0,1\) Small Curved Shaft -> Bow Drill Bow/);
  assert.equal(g.world.objAt(0, 1).id, gd.idByName("Bow Drill Bow"));
});

test("failed attempts describe the current crafting stage without offering unrelated moves", async () => {
  const checks: [string, string, RegExp][] = [
    ["Straight Branch", "Sharp Stone", /ingredients are reversed\. The Sharp Stone goes in your hand/],
    ["Stone Hatchet", "Maple Tree", /loose branches but cannot fell this tree/],
    ["Stone Hatchet", "Kindling", /hatchet is still in your hand/],
    ["Wheat Seed Head", "Ripe Wheat", /crop is already ripe/],
    ["Tied Skewer", "Wild Squash", /cannot be roasted/],
    ["Thread", "Milkweed Stalk", /Stalks pair with stalks/],
    ["Milkweed Stalk", "Thread", /thread pairs with thread/],
    ["Kindling", "Large Fast Fire", /cannot take more kindling until it settles back to Fire/],
    ["Juniper Tinder", "Hot Coals", /Tinder starts a fire but cannot refuel one/],
    ["Ember Leaf", "Juniper Tree", /tinder is still on the tree/],
    ["Leaf", "Long Straight Shaft", /shaft has no ember/],
    ["", "Flint", /fixed flint deposit/],
    ["", "Yew Tree", /no branch to take yet/],
    ["", "White Pine Tree", /no needles to take yet/],
    ["", "Ember Shaft", /must be used in place/],
    ["", "Burning Tinder", /must be used in place/],
    ["", "Burdock", /root is underground and needs digging/],
  ];
  for (const [tool, target, why] of checks) {
    const g = setup(tool ? gd.idByName(tool)! : 0, [9, 9]);
    g.setTile(1, 0, gd.idByName(target)!);
    g.start();
    const body = new Body(g.conn, g.world, gd);
    body.traceRecipeOnly = true;
    const text = resultText("use", await body.use(1, 0), { action: { type: "use" } });
    assert.match(text, /^Nothing happened:/);
    assert.match(text, why);
    assert.doesNotMatch(text, /what works on it|Hold the|fixed in place|\.\./);
  }
});

test("failed eating distinguishes wild seed stock from food and plants with edible roots", async () => {
  const g = setup(gd.idByName("Wild Rose Hip")!, [9, 9]);
  g.setTile(9, 9, 0);
  g.setTile(1, 0, gd.idByName("Wild Potato")!);
  g.setTile(2, 0, gd.idByName("Wheat Seed Head")!);
  g.setTile(3, 0, 404); // Wild Carrot (plant), not the edible Wild Carrot
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.traceRecipeOnly = true;
  assert.match(await body.forage(1, 0), /for planting.*for baking/);
  assert.match(await body.forage(2, 0), /Seed heads are for planting/);
  assert.match(await body.forage(3, 0), /edible root is underground/);
  assert.match(await body.forage(), /supplies seeds and cannot be eaten/);
  for (const name of ["Wild Carrot", "Burdock Root", "Baked Potato", "Wild Gooseberry Bush"])
    assert.equal(plantNote(gd, gd.idByName(name)!), "");
});

test("what works on it: another of the same kind says 'another'", async () => {
  const id = (n: string) => gd.idByName(n)!;
  const g = setup(id("Stone"), [9, 9]);
  g.setTile(1, 0, id("Milkweed Stalk"));
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.match(await body.use(1, 0), /what works on it: .*another Milkweed Stalk \(not found in the wild: it is made; uses up the Milkweed Stalk, it becomes Thread\)/);
});

test("a reversed recipe hint keeps the tool and product in their actual places", async () => {
  const chip = gd.idByName("Flint Chip")!;
  const g = setup(chip, [9, 9]);
  g.setTile(1, 0, SHARP_STONE);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.doesNotMatch(await body.use(1, 0), /Hold the Sharp Stone/);
  body.resultHints = true;
  assert.match(await body.use(1, 0), /Hold the Sharp Stone and use it on the Flint Chip to make a Flint Arrowhead on the ground/);
  assert.equal(g.world.self!.held.id, chip);
  assert.equal(g.tile(1, 0), SHARP_STONE);
});

test("a reversed recipe can put the product in hand instead of on the ground", async () => {
  const g = setup(gd.idByName("Iron Ore")!, [9, 9]);
  g.setTile(1, 0, gd.idByName("Wooden Tongs")!);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.resultHints = true;
  assert.match(await body.use(1, 0), /Hold the Wooden Tongs and use it on the Iron Ore to get an Iron Ore in Wooden Tongs in your hand/);
});

test("a refreshed map can still show the reversed recipe, but a replaced ingredient cannot", async () => {
  const shaft = gd.idByName("Small Curved Shaft")!, rope = gd.idByName("Rope")!;
  let now = 1_000, replace = false;
  const g = new FakeGame(gd, 1, 5, () => now);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 20, held: shaft, female: true });
  g.setTile(1, 0, rope);
  g.start();
  const conn = { send(cmd: string) {
    g.conn.send(cmd);
    if (replace) g.world.handle({ type: "MX", changes: [
      { x: 1, y: 0, floor: 0, obj: { id: 0, contained: [] }, responsibleId: 2 },
      { x: 1, y: 0, floor: 0, obj: { id: rope, contained: [] }, responsibleId: 2 },
    ] });
    else g.world.handle({ type: "MC", chunk: { x: 1, y: 0, w: 1, h: 1, cells: [{ biome: 0, floor: 0, obj: { id: rope, contained: [] } }] } });
  } };
  const body = new Body(conn, g.world, gd);
  body.resultHints = true;
  assert.match(await body.use(1, 0), /Hold the Rope and use it on the Small Curved Shaft/);
  now += 100;
  replace = true;
  const stale = await body.use(1, 0);
  assert.match(stale, /nothing happened \(the tile .* now has Rope/);
  assert.doesNotMatch(stale, /Hold the Rope/);
});

test("concurrent USE reports only the observed tile and hands, without crediting another player's change", async () => {
  const drill = gd.idByName("Fire Bow Drill")!, tip = gd.idByName("Flint Arrowhead")!;
  const g = setup(gd.idByName("Juniper Tinder")!, [9, 9]);
  g.setTile(1, 0, gd.idByName("Bow Drill with Removed Tip")!);
  g.start();
  const body = new Body({ send(cmd) {
    g.conn.send(cmd);
    g.world.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: drill, contained: [] }, responsibleId: -13 }] });
  } }, g.world, gd);
  body.resultHints = true;
  const raw = await body.use(1, 0);
  assert.equal(resultText("use", raw, { action: { type: "use" }, from: [-1, 0], to: [0, 0] }),
    "You walked 1 tile to (0, 0). Someone else changed the tile at (1, 0) during your attempt. It now holds a Fire Bow Drill. You still hold Juniper Tinder.");
  assert.deepEqual(madeNames(raw), []);
  assert.equal(body.lastNoop, null);

  // Native MX can collapse attaching the tip and someone else picking up the finished tool.
  const h = setup(tip, [9, 9]);
  h.setTile(1, 0, drill);
  h.start();
  const receive = h.world.handle.bind(h.world);
  h.world.handle = m => {
    if (m.type === "MX") m.changes[0] = { ...m.changes[0], obj: { id: 0, contained: [] }, responsibleId: 19 };
    receive(m);
  };
  const empty = await new Body(h.conn, h.world, gd).use(1, 0);
  assert.equal(resultText("use", empty, { action: { type: "use" } }),
    "Someone else changed the tile at (1, 0) during your attempt. It is now empty. Your hands are empty.");
  assert.deepEqual(madeNames(empty), []);
});

test("a timed change during USE is observed without crediting the player for making it", async () => {
  for (const [before, after, held, facts] of [
    ["Smoldering Tinder", "Burning Tinder", 0, "It now holds a Burning Tinder. Your hands are empty."],
    ["Leaf", "nothing", SHARP_STONE, "It is now empty. You still hold Sharp Stone."],
    ["Ember Shaft", "Long Straight Shaft", gd.idByName("Leaf")!, "It now holds a Long Straight Shaft. You still hold Leaf."],
  ] as const) {
    const target = gd.idByName(before)!;
    const product = gd.transition(-1, target)!.newTarget;
    assert.equal(gd.name(product), after);
    const g = setup(held, [9, 9]);
    g.setTile(1, 0, target);
    g.start();
    const sent: string[] = [];
    const body = new Body({ send(cmd) {
      sent.push(cmd);
      g.world.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: product, contained: [] }, responsibleId: -1 }] });
    } }, g.world, gd);
    const raw = await body.use(1, 0);
    assert.equal(resultText("use", raw, { action: { type: "use" } }), `The tile at (1, 0) changed during your attempt. ${facts}`);
    assert.deepEqual(madeNames(raw), []);
    assert.equal(body.lastNoop, null);
    assert.deepEqual(sent, [`USE 1 0 ${target}`]);
  }
});

test("USE can make the same tile as a timed change, with or without changing hands", async () => {
  for (const [held, before, result] of [
    [0, "Open Fence Gate", "Open Fence Gate -> Fence Gate"],
    [gd.idByName("Leaf")!, "Ember Shaft", "Ember Shaft -> Long Straight Shaft; holding Leaf -> Ember Leaf"],
  ] as const) {
    const target = gd.idByName(before)!;
    assert.equal(gd.transition(held, target)!.newTarget, gd.transition(-1, target)!.newTarget);
    const g = setup(held, [9, 9]);
    g.setTile(1, 0, target);
    g.start();
    const receive = g.world.handle.bind(g.world);
    g.world.handle = m => {
      if (m.type === "MX") m.changes[0].responsibleId = -1;
      receive(m);
    };
    assert.equal(await new Body(g.conn, g.world, gd).use(1, 0), `use: tile (1,0) ${result}`);
  }
});

test("an earlier player's edit does not invalidate our own successful USE", async () => {
  const drill = gd.idByName("Fire Bow Drill")!;
  const g = setup(gd.idByName("Flint Arrowhead")!, [9, 9]);
  g.setTile(1, 0, drill);
  g.start();
  g.world.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: drill, contained: [] }, responsibleId: -13 }] });
  const raw = await new Body(g.conn, g.world, gd).use(1, 0);
  assert.equal(raw, "use: tile (1,0) Fire Bow Drill -> Flint-tipped Bow Drill; holding Flint Arrowhead -> nothing");
  assert.deepEqual(madeNames(raw), ["Flint-tipped Bow Drill"]);
});

test("a child too young to hold a tool is not told to reverse the ingredients", async () => {
  const bow = gd.idByName("Yew Bow")!, quiver = gd.idByName("Empty Arrow Quiver")!;
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 6, held: quiver, female: false });
  g.setTile(1, 0, bow);
  g.start();
  assert.ok(gd.transition(bow, quiver));
  const body = new Body(g.conn, g.world, gd);
  body.resultHints = true;
  assert.doesNotMatch(await body.use(1, 0), /Hold the Yew Bow/);
});

test("drop with a baby in arms sets it down on your own tile even when every tile around is taken", async () => {
  const g = setup(SHARP_STONE, [9, 9]);
  g.addPlayer({ id: 2, x: 0, y: 0, age: 0.5, held: 0, female: false, motherId: 1 });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.match(await body.pickUpBaby(2), /drop it first/);
  g.players.get(1)!.held = -2;
  g.world.self!.held = { id: -2, contained: [] } as never;
  const STONE = gd.idByName("Stone")!;
  for (const [x, y] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) g.setTile(x, y, STONE);
  const r = await body.drop();
  assert.doesNotMatch(r, /no empty spot/);
  assert.ok(g.sent.some((c) => c.startsWith("DROP 0 0")), g.sent.join("|"));
  assert.equal(g.world.self!.held.id, 0, "a nonblocking Stone allows the drop");
});

test("a pile built under the caregiver allows an adjacent child drop, a meal and a pickup", async () => {
  const g = setup(-2, [1, 0]);
  g.addPlayer({ id: 2, x: 0, y: 0, age: 3.5, held: 0, female: false, motherId: 1 });
  g.food = 4;
  const pile = gd.idByName("Pile of Yew Branches")!;
  assert.ok(gd.blocksWalking(pile));
  g.setTile(0, 0, pile);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.match(await body.forage(), /ate Gooseberry.*picked up baby/);
  assert.equal(g.world.self!.held.id, -2);
  assert.ok(g.food > 4);
  assert.deepEqual(g.babyLog.map(e => e[2]), ["down", "up"]);
  assert.ok(!g.sent.includes("DROP 0 0 -1"));
  assert.equal(g.tile(0, 0), pile);
});

test("drop aimed at an occupied tile puts the item on the nearest empty tile and says so", async () => {
  const g = setup(SHARP_STONE, [1, 0]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.drop(1, 0);
  assert.match(r, /the tile at \(1,0\) has a Wild Gooseberry Bush.*, so you put it on the empty tile at/);
  assert.equal(g.world.self!.held.id, 0, r);
});

test("drop with every tile around taken steps to the nearest empty tile within 3", async () => {
  const g = setup(SHARP_STONE, [9, 9]);
  const STONE = gd.idByName("Stone")!;
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) g.setTile(x, y, STONE);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.drop();
  assert.doesNotMatch(r, /no empty spot/);
  assert.equal(g.world.self!.held.id, 0, r);
  assert.ok([[2, 0], [-2, 0], [0, 2], [0, -2]].some(([x, y]) => g.world.objAt(x, y).id === SHARP_STONE), r);
});

test("forage with a tool and no free tile beside the food still frees the hands", async () => {
  const g = setup(SHARP_STONE, [4, 0]);
  const STONE = gd.idByName("Stone")!;
  for (let x = 2; x <= 6; x++) for (let y = -1; y <= 1; y++) if (!(x === 4 && y === 0)) g.setTile(x, y, STONE);
  g.food = 8;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.forage();
  assert.match(r, /ate Gooseberry/);
  assert.match(r, /picked Sharp Stone back up/);
});

test("pick_up_baby under age 10 says why and sends nothing (server minPickupBabyAge)", async () => {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 7, held: 0, female: true });
  g.addPlayer({ id: 2, x: 1, y: 0, age: 0.5, held: 0, female: false, motherId: 3 });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.pickUpBaby(2), "tried to pick up #2: you're 7: you can carry a baby from 10");
  assert.equal(g.sent.filter((c) => c.startsWith("BABY")).length, 0, "nothing sent");
});

test("using a non-food, non-clothing item on a person says it is neither", async () => {
  const g = setup(SHARP_STONE, [9, 9]);
  g.addPlayer({ id: 2, x: 1, y: 0, age: 20, held: 0, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.match(await body.useOnPerson(2), /nothing happened \(a Sharp Stone is not food or clothing, so it can't be fed to or put on #2\)$/);
});

test("forage carrying a baby: a peel left in hand after eating is dropped so the baby can be picked back up", async () => {
  const g = setup(-2, [4, 0]);
  g.addPlayer({ id: 2, x: 0, y: 0, age: 0.5, held: 0, female: false, motherId: 1 });
  g.eatLeaves.set(gd.idByName("Gooseberry")!, gd.idByName("Banana Peel")!);
  g.food = 6;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.forage();
  assert.match(r, /dropped the Banana Peel/);
  assert.equal(g.world.self!.held.id, -2, `baby back in arms (${r})`);
  assert.match(r, /picked up baby .* again/);
});

test("forage with a tool: a peel left in hand is dropped and the tool picked back up", async () => {
  const g = setup(SHARP_STONE, [4, 0]);
  g.eatLeaves.set(gd.idByName("Gooseberry")!, gd.idByName("Banana Peel")!);
  g.food = 6;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.forage();
  assert.equal(g.world.self!.held.id, SHARP_STONE, r);
  assert.match(r, /dropped the Banana Peel.*picked Sharp Stone back up/);
});

test("say limit follows the server's getSayLimit: adults are not told they were cut off", () => {
  assert.deepEqual([0.5, 3, 7.9, 8, 9, 12, 14, 16, 20, 60].map(sayLimit), [1, 4, 8, 9, 11, 37, 59, 66, 68, 88]);
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 14, held: 0, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(body.say("I AM EVE AND THIS IS OUR CAMP"), 'said "I AM EVE AND THIS IS OUR CAMP"');
  assert.match(body.say("X".repeat(70)), /cut off: at your age you can only say 59 letters/);
});

test("forage while full: empty hands pick the food and keep it (nothing eaten); busy hands get told how", async () => {
  const g = setup(0, [3, 0]);
  g.food = 20;
  g.start();
  g.world.foodCapacity = 20;
  g.world.food = 20;
  const body = new Body(g.conn, g.world, gd);
  const r = await body.forage();
  assert.match(r, /you're full, so you didn't eat: you picked a .*Gooseberry/i);
  assert.ok(gd.isFood(g.world.self!.held.id), `holding food (${r})`);
  const r2 = await body.forage();
  assert.match(r2, /you're full .*empty your hands/);
});

test("say: numbers are left out as the game does, and the result says so; a sickness blocks use with the real reason", async () => {
  const g = setup(0, [99, 99]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(body.say("go to 44,2 now"), `said "GO TO , NOW" (numbers can't be spoken: they were left out)`);
  assert.ok(g.sent.includes("SAY 0 0 GO TO , NOW"));
  assert.equal(body.say("hello"), `said "HELLO"`);
});

test("say: \"ORDER,\" without followers says it was plain speech; with a follower (FW) no note", () => {
  const g = setup(0, [99, 99]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const note = " (you have no followers: it was heard as plain speech, not as an order)";
  assert.equal(body.say("  order, dig here"), `said "ORDER, DIG HERE"${note}`);
  assert.equal(body.say("my order, dig"), `said "MY ORDER, DIG"`, "only at the start");
  const me = g.world.selfId!;
  g.world.handle({ type: "FW", follows: [{ followerId: 7, leaderId: me, colorIndex: 0 }] });
  assert.equal(body.say("ORDER, DIG HERE"), `said "ORDER, DIG HERE"`);
  g.world.handle({ type: "FW", follows: [{ followerId: 7, leaderId: -1, colorIndex: 0 }] });
  assert.equal(body.say("Order, dig"), `said "ORDER, DIG"${note}`, "the follower left");
});

test("drop aimed at a loose item puts it on the nearest empty tile instead of swapping", async () => {
  const PEEL = gd.idByName("Banana Peel")!, BANANA = gd.idByName("Banana")!;
  const g = setup(PEEL, [99, 99]);
  g.setTile(1, 0, BANANA);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.drop(1, 0);
  assert.equal(g.world.self!.held.id, 0, `hands empty (${r})`);
  assert.equal(g.world.objAt(1, 0).id, BANANA, "the banana is still there");
  assert.match(r, /has a Banana, so you put it on the empty tile at/);
});

test("feeding someone while carrying a baby says the arms are full and sends nothing (server.cpp UBABY with a held baby)", async () => {
  const g = setup(-2, [9, 9]);
  g.addPlayer({ id: 2, x: 0, y: 0, age: 0.5, held: 0, female: false, motherId: 1 });
  g.addPlayer({ id: 3, x: 1, y: 0, age: 6, held: 0, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.match(await body.useOnPerson(3), /nothing happened \(your arms are full: you're carrying baby .*; put the baby down first\)$/);
  assert.equal(g.sent.filter((c) => c.startsWith("UBABY")).length, 0, "nothing sent");
});

test("swap or take_out aimed at a person says items can't be traded with a person", async () => {
  const g = setup(SHARP_STONE, [99, 99]);
  g.addPlayer({ id: 2, x: 1, y: 0, age: 12, held: gd.idByName("Flint Chip")!, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.match(await body.swap(1, 0), /no item at \(1,0\), only #2.*can't be swapped with or taken from a person; one puts it down, the other picks it up/);
  assert.match(await body.takeOut(1, 0), /no item at \(1,0\), only #2/);
  assert.equal(g.world.self!.held.id, SHARP_STONE, "nothing changed");
});

test("give puts the held item on an empty tile next to the person and says where", async () => {
  const g = setup(SHARP_STONE, [99, 99]);
  g.addPlayer({ id: 2, x: 4, y: 0, age: 12, held: 0, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.give(2);
  assert.equal(g.world.self!.held.id, 0, r.text);
  assert.ok(r.at && Math.max(Math.abs(r.at[0] - 4), Math.abs(r.at[1])) <= 1, `next to #2 (${r.text})`);
  assert.equal(g.world.objAt(r.at![0], r.at![1]).id, SHARP_STONE);
  assert.match(r.text, /put the Sharp Stone down next to #2 at/);
  assert.equal((await body.give(2)).text, "not holding anything to give");
});

test("only an immediate pickup on the gift tile reports the prior placement to the giver", async () => {
  const squash = gd.idByName("Wild Squash")!;
  assert.ok(squash > 0);
  for (const scenario of ["next turn", "same turn", "later", "another tile", "another item", "plain drop", "unclocked", "legacy"] as const) {
    const g = setup(squash, [99, 99]);
    g.addPlayer({ id: 2, x: 1, y: 0, age: 21, held: 0, female: true });
    if (scenario === "another tile") g.setTile(-1, 0, squash);
    g.start();
    let round = 939;
    const body = new Body(g.conn, g.world, gd, scenario === "unclocked" ? undefined : {
      n: () => round, now: Date.now, actWindow: async () => {}, turns: async () => 0,
    });
    body.traceRecipeOnly = scenario !== "legacy";
    body.who = () => "HANA";
    if (scenario === "plain drop") await body.drop(1, 0);
    else {
      const gift = await body.give(2);
      assert.deepEqual(gift, { text: "put the Wild Squash down next to HANA at (1,0); they can pick it up",
        at: [1, 0], item: "Wild Squash" });
    }
    if (scenario === "another item") {
      g.setTile(1, 0, SHARP_STONE);
      g.start();
    }
    round += scenario === "same turn" ? 0 : scenario === "later" ? 2 : 1;
    const x = scenario === "another tile" ? -1 : 1;
    const raw = await body.use(x, 0);
    const item = scenario === "another item" ? SHARP_STONE : squash;
    assert.equal(g.world.self!.held.id, item, scenario);
    assert.equal(g.world.objAt(x, 0).id, 0);
    assert.equal(g.world.players.get(2)!.held.id, 0);
    const extra = scenario === "next turn" ? " You just left a Wild Squash on this tile for HANA." : "";
    assert.equal(resultText("use", raw, { recipeData: gd }), `You picked up the ${gd.name(item)}.${extra}`, scenario);
    assert.deepEqual(madeNames(raw), []);
    assert.deepEqual(body.lastUseProducts, []);
  }
});

test("give only notifies a separate recipient when the child was still carried at DROP", async () => {
  for (const released of [true, false]) {
    const g = setup(-3, [99, 99]);
    g.addPlayer({ id: 3, x: 0, y: 0, age: 1, held: 0, female: true });
    g.addPlayer({ id: 2, x: 7, y: 0, age: 25, held: 0, female: true });
    g.start();
    const body = new Body({ send(cmd: string) {
      if (released && cmd.startsWith("MOVE ")) g.players.get(1)!.held = 0;
      g.conn.send(cmd);
    } }, g.world, gd);
    const r = await body.give(2);
    if (released) {
      assert.deepEqual(r, { text: "you are no longer carrying baby #3", item: null, at: null });
      assert.equal(g.sent.some(cmd => cmd.startsWith("DROP ")), false);
    } else {
      assert.equal(r.item, "baby #3");
      assert.deepEqual(r.at, [7, 0]);
      assert.match(r.text, /put the baby #3 down next to #2/);
    }
  }
});

test("give reports the ground placement without suggesting pickup below the item's minimum age", async () => {
  for (const [name, age, eligible] of [["Leaf", 2, false], ["Gooseberry", 1, false], ["Gooseberry", 3, true], ["Hand Cart", 9, false]] as const) {
    const id = gd.idByName(name)!;
    const g = setup(id, [99, 99]);
    g.addPlayer({ id: 2, x: 1, y: 0, age, held: 0, female: true });
    g.start();
    const body = new Body(g.conn, g.world, gd);
    const r = await body.give(2);
    assert.ok(r.at);
    assert.equal(g.world.objAt(...r.at).id, id);
    assert.equal(g.world.self!.held.id, 0);
    assert.equal(r.item, name);
    const [x, y] = r.at;
    assert.equal(r.text, `put the ${name} down next to #2 at (${x},${y})${eligible ? "; they can pick it up" : ""}`);
    assert.equal(resultText("give", r.text), `You put the ${name} down beside #2 at (${x}, ${y})${eligible ? " for them to pick up" : ""}.`);
  }
});

test("give: an item that lands on someone else's just-dropped item is reported as a swap, not a failure; a refused drop as a failure", async () => {
  const FLINT = gd.idByName("Flint Chip")!;
  const g = setup(SHARP_STONE, [99, 99]);
  g.addPlayer({ id: 2, x: 4, y: 0, age: 12, held: 0, female: true });
  g.addPlayer({ id: 3, x: 6, y: 0, age: 30, held: 0, female: false });
  g.addPlayer({ id: 4, x: 3, y: 1, age: 1, held: 0, female: true });
  g.dropSwaps = true;
  g.start();
  // #3 puts a Flint Chip on the chosen tile just before our drop lands
  let mode: "swap" | "refuse" = "swap";
  let other = FLINT;
  const conn = {
    send: (cmd: string) => {
      if (cmd.startsWith("DROP ")) {
        const [, x, y] = cmd.split(" ").map(Number);
        g.setTile(x, y, mode === "swap" ? other : 0);
        g.world.handle({ type: "MX", changes: [{ x, y, floor: 0, obj: { id: mode === "swap" ? other : 0, contained: [] }, responsibleId: 3 }] });
        // refuse: the fake server sees a fixed rock there and answers with an unchanged hand
        if (mode === "refuse") g.setTile(x, y, gd.idByName("Big Hard Rock")!);
      }
      g.conn.send(cmd);
    },
  };
  const body = new Body(conn, g.world, gd);
  const r = await body.give(2);
  assert.equal(g.world.self!.held.id, FLINT, r.text);
  assert.match(r.text, /^swapped next to #2 at \(\d+,\d+\): you put down the Sharp Stone and picked up the Flint Chip that was lying there \(dropping onto an item swaps them\); they can pick up the Sharp Stone$/);
  assert.doesNotMatch(r.text, /couldn't/);
  assert.equal(g.world.objAt(r.at![0], r.at![1]).id, SHARP_STONE);
  assert.equal(r.item, "Sharp Stone");
  // the server refuses the drop (the tile is unchanged as far as we see, the Flint Chip still in hand)
  mode = "refuse";
  const r2 = await body.give(2);
  assert.equal(g.world.self!.held.id, FLINT);
  assert.match(r2.text, /^couldn't put the Flint Chip down next to #2: drop at .*nothing happened/);
  assert.equal(r2.at, null);
  // The same swap beside a one-year-old reports only the two items' actual destinations.
  mode = "swap";
  other = SHARP_STONE;
  const baby = await body.give(4);
  assert.ok(baby.at);
  assert.equal(g.world.objAt(...baby.at).id, FLINT);
  assert.match(baby.text, /you put down the Flint Chip and picked up the Sharp Stone/);
  assert.doesNotMatch(resultText("give", baby.text), /they can|for them to pick up|fed/);
});

test("forage aimed at something that isn't food names it and points to real food", async () => {
  const g = setup(0, [6, 0]);
  const CABBAGE = gd.idByName("Dug Wild Cabbage")!;
  g.setTile(2, 0, CABBAGE);
  g.food = 5;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.forage(2, 0);
  assert.match(r, /^the Dug Wild Cabbage at \(2,0\) is not food: nothing there can be eaten by hand\. The nearest food by hand: Wild Gooseberry Bush.* at \(6,0\)\.$/);
});

test("RESULT_HINTS: no hand-pickable food in range ends with a next step: food seen farther off, or new ground", async () => {
  const g = setup(0, [30, 0]);
  const CABBAGE = gd.idByName("Dug Wild Cabbage")!;
  g.setTile(2, 0, CABBAGE);
  g.food = 5;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.resultHints = true;
  const seen = /You saw a Wild Gooseberry Bush.* at \(30,0\), 30 tiles away, earlier \(it may have changed since\)\. Or walk further to see new ground; different terrain has different food\.$/;
  // a bush 30 tiles off, on the map this life was sent earlier but never in an observation: not named
  g.world.handle({ type: "MC", chunk: { x: 30, y: 0, w: 1, h: 1, cells: [{ biome: 0, floor: 0, obj: { id: BUSH, contained: [] } }] } });
  assert.ok(g.world.objAt(30, 0).id);
  assert.match(await body.forage(), /^no food you can pick by hand within 20 tiles\. Walk further to see new ground/);
  // shown in an observation earlier (agent.ts records World.foodShown): named
  g.world.foodShown.set("30,0", { x: 30, y: 0, id: BUSH });
  {
    assert.match(await body.forage(2, 0), /^the Dug Wild Cabbage at \(2,0\) is not food: nothing there can be eaten by hand\. No food you can pick by hand within 20 tiles\. You saw/);
    assert.match(await body.forage(2, 0), seen);
    assert.match(await body.forage(), /^no food you can pick by hand within 20 tiles\. You saw/);
  }
  // The usual forage hint names the latest food at this previously shown tile, including a different plant.
  g.world.handle({ type: "MX", changes: [{ x: 30, y: 0, floor: 0, obj: { id: gd.idByName("Wild Onion")!, contained: [] }, responsibleId: -1 }] });
  assert.match(await body.forage(), /You saw a Wild Onion \(plant\) at \(30,0\), 30 tiles away, earlier/);
  // nothing known anywhere: walk on
  g.world.foodShown.clear();
  assert.equal(await body.forage(2, 0), "the Dug Wild Cabbage at (2,0) is not food: nothing there can be eaten by hand. No food you can pick by hand within 20 tiles. Walk further to see new ground; different terrain has different food.");
  assert.equal(await body.forage(), "no food you can pick by hand within 20 tiles. Walk further to see new ground; different terrain has different food.");
  // off: as before
  body.resultHints = false;
  assert.equal(await body.forage(), "no food you can pick by hand within 20 tiles");
  assert.equal(await body.forage(2, 0), "the Dug Wild Cabbage at (2,0) is not food: nothing there can be eaten by hand. No food you can pick by hand within 20 tiles.");
});

test("an unexplained 'nothing happened' says what the tile has now, and who just changed it (two people, one tile, one turn)", async () => {
  const g = setup(0, [9, 9]);
  g.addPlayer({ id: 2, x: 2, y: 0, age: 30, held: 0, female: true, name: "LIRA THORNE" } as never);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  // empty hands on an empty tile: nothing to use
  assert.equal(await body.use(1, 0), "use at (1,0): nothing happened (the tile at (1,0) is empty)");
  // someone else grabs the thing first: our click lands on an empty tile
  const SEED = gd.idByName("Carrot Seed Head")!;
  g.world.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: SEED, contained: [] }, responsibleId: -1 }] } as never);
  g.world.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0, obj: { id: 0, contained: [] }, responsibleId: 2 }] } as never);
  const r = await body.use(1, 0);
  assert.match(r, /^use at \(1,0\): nothing happened \(the tile at \(1,0\) is empty; #2 (LIRA THORNE )?changed it just now, it had Carrot Seed Head\)$/);
});

test("drop, use, swap and take_out refuse a target more than 24 tiles away without moving; go has no limit", async () => {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: -130, y: 57, age: 30, held: SHARP_STONE, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.drop(0, 0), "drop at (0,0): not done: (0,0) is 130 tiles from you at (-130,57); drop works on tiles up to 24 away; drop without x,y puts it down next to you; go there first to act on a far tile");
  assert.match(await body.use(0, 0), /^use at \(0,0\): not done: \(0,0\) is 130 tiles from you at \(-130,57\); use works on tiles up to 24 away; go there first/);
  assert.match(await body.swap(0, 0), /^swap at \(0,0\): not done: /);
  assert.match(await body.takeOut(0, 0), /^take out at \(0,0\): not done: /);
  assert.deepEqual(g.sent, [], "nothing sent, no step taken");
  assert.equal(g.world.self!.held.id, SHARP_STONE);
  // 24 tiles is still in reach
  assert.doesNotMatch(await body.drop(-106, 57), /not done/);
});

test("a walk too long for one action says where you are now and how far you got", async () => {
  const g = setup(0, [999, 999]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.go(300, 0);
  const me = g.world.self!;
  assert.equal(r, `still on the way (trip too long): you're now at (${me.x},${me.y}), ${Math.max(Math.abs(me.x), Math.abs(me.y))} tiles from where you started`);
  assert.ok(me.x > 24, "go itself is not limited");
});

test("swap and take_out that do nothing say why: empty hands, full hands, not a container, nothing in it, fixed in place", async () => {
  const id = (n: string) => gd.idByName(n)!;
  const g = setup(0, [9, 9]);
  g.setTile(1, 0, id("Big Hard Rock"));
  g.setTile(-1, 0, id("Basket"));
  g.setTile(0, 1, id("Stone"));
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.swap(0, 1), "swap at (0,1): nothing happened (your hands are empty; a swap trades what you hold for the item on the tile)");
  assert.equal(await body.takeOut(1, 0), "take out at (1,0): nothing happened (the Big Hard Rock is not a container; it's fixed in place and can't be carried)");
  assert.equal(await body.takeOut(-1, 0), "take out at (-1,0): nothing happened (the Basket has nothing in it)");
  g.players.get(1)!.held = SHARP_STONE;
  g.world.self!.held = { id: SHARP_STONE, contained: [] };
  assert.equal(await body.swap(1, 0), "swap at (1,0): nothing happened (the Big Hard Rock is fixed in place and can't be carried)");
  assert.equal(await body.swap(0, -1), "swap at (0,-1): nothing happened (the tile at (0,-1) is empty; nothing there to swap with)");
  assert.equal(await body.takeOut(-1, 0), "take out at (-1,0): nothing happened (your hands are full: you're holding Sharp Stone; taking something out needs empty hands)");
});

test("RESULT_HINTS: take_out on a loose thing that is no container says picking it up is \"use\" with empty hands; not on a fixed one", async () => {
  const id = (n: string) => gd.idByName(n)!;
  const g = setup(0, [9, 9]);
  g.setTile(1, 0, id("Big Hard Rock"));
  g.setTile(0, 1, id("Stone"));
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.resultHints = true;
  assert.equal(await body.takeOut(0, 1), `take out at (0,1): nothing happened (the Stone is not a container; to pick it up, "use" it with empty hands)`);
  assert.equal(await body.takeOut(0, 1, "Stone"), `take out at (0,1): not done: the Stone is not a container; to pick it up, "use" it with empty hands`);
  assert.equal(await body.takeOut(1, 0), "take out at (1,0): nothing happened (the Big Hard Rock is not a container; it's fixed in place and can't be carried)");
  body.resultHints = false;
  assert.equal(await body.takeOut(0, 1), "take out at (0,1): nothing happened (the Stone is not a container)");
});

test("drop onto a container that won't take the item (a Fresh Grave has slots) says so", async () => {
  const g = setup(SHARP_STONE, [9, 9]);
  g.setTile(1, 0, gd.idByName("Fresh Grave")!);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.drop(1, 0), "drop at (1,0): nothing happened (the Fresh Grave can't take the Sharp Stone; an item can only be put on an empty tile or into a container that takes it)");
});

test("pick_up_baby that does nothing says why: too old to be carried, held by someone else, too far", async () => {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 30, held: 0, female: true });
  g.addPlayer({ id: 2, x: 1, y: 0, age: 6.5, held: 0, female: false, motherId: 1 });
  g.addPlayer({ id: 3, x: 2, y: 0, age: 25, held: -4, female: true });
  g.addPlayer({ id: 4, x: 2, y: 0, age: 0.5, held: 0, female: true, motherId: 3 });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.pickUpBaby(2), "tried to pick up #2: nothing happened (#2 is 6: only someone under 5 can be carried)");
  assert.equal(await body.pickUpBaby(4), "tried to pick up #4: nothing happened (#4 is being carried by #3)");
});

test("names take a/an by their first letter", () => {
  assert.equal(withArticle("Ember Leaf"), "an Ember Leaf");
  assert.equal(withArticle("Stone"), "a Stone");
  assert.equal(withArticle("orange tulip"), "an orange tulip");
});

test("writing: saying words while holding a writable thing reports what was written; a map also marks the spot and cuts the words to fit 127", () => {
  const paper = gd.idByName("Blank Paper with Charcoal")!;
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 4, y: -3, age: 30, held: paper, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(body.say("berries by the pond"), `said "BERRIES BY THE POND"; it was written on the Blank Paper with Charcoal`);
  assert.equal(g.sent.at(-1), "SAY 0 0 BERRIES BY THE POND");
  // the say limit applies first (age 30: 73 letters); the map's mark (" *map 4 -3 <time>", 21 characters) still fits in 127,
  // as it does at any age (the say limit is at most 88), so the words are never cut for it
  const map = gd.idByName("Blank Map with Charcoal")!;
  g.world.self!.held = { id: map, contained: [] };
  const r = body.say("A".repeat(100));
  assert.equal(r, `said "${"A".repeat(sayLimit(30))}" (cut off: at your age you can only say ${sayLimit(30)} letters); it was written on the Blank Map with Charcoal with this spot (4, -3) marked`);
  assert.ok(sayLimit(60) + ` *map -100000 -100000 ${Math.floor(Date.now() / 1000)}`.length <= 127);
  // nothing writable in hand: plain speech
  g.world.self!.held = { id: 0, contained: [] };
  assert.equal(body.say("hello"), `said "HELLO"`);
  // already written on: speech only (the written form is not &writable)
  g.world.self!.held = { id: gd.idByName("Written Paper")!, contained: [] };
  assert.equal(body.say("hello"), `said "HELLO"`);
});

test("containers: take a chosen thing out (REMV x y i), use the held thing on a thing inside (USE x y id i); worn backpack in and out (SELF x y 5, SREMV x y 5 i)", async () => {
  const BASKET = gd.idByName("Basket")!, STONE = gd.idByName("Stone")!, BERRY = gd.idByName("Gooseberry")!, PACK = gd.idByName("Backpack")!;
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 30, held: 0, female: true, clothing: [0, 0, 0, 0, 0, PACK] });
  g.setTile(1, 0, BASKET);
  g.contents.set("1,0", [STONE, BERRY, STONE]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  // by name: the topmost of that kind
  const r = await body.takeOut(1, 0, "Gooseberry");
  assert.equal(g.sent.at(-1), "REMV 1 0 1");
  assert.equal(g.world.self!.held.id, BERRY, r);
  assert.deepEqual(g.world.objAt(1, 0).contained.map((c) => c.id), [STONE, STONE]);
  // not inside: refused before anything is sent, with what is inside
  const n = g.sent.length;
  assert.match(await body.takeOut(1, 0, "Wild Carrot"), /^take out at \(1,0\): not done: there is no Wild Carrot in the Basket \(it holds Stone\)$/);
  assert.equal(g.sent.length, n);
  // into the worn backpack, then out again by name
  const put = await body.putInWorn(5);
  assert.equal(g.sent.at(-1), "SELF 0 0 5");
  assert.match(put, /^put the Gooseberry into the Backpack you wear \(1 of 4\); now holding nothing$/);
  assert.equal(g.world.self!.held.id, 0);
  assert.match(await body.takeOutWorn(5, "Gooseberry"), /^took Gooseberry out of the Backpack you wear$/);
  assert.equal(g.sent.at(-1), "SREMV 0 0 5 0");
  // refusals say why
  assert.match(await body.takeOutWorn(5), /not done: your hands are full/);
  assert.match(await body.putInWorn(0), /^put into your hat: not done: you wear nothing there$/);
  g.world.self!.held = { id: 0, contained: [] };
  assert.match(await body.takeOutWorn(5), /not done: the Backpack has nothing in it/);
  // use on a thing inside a basket: refused, nothing sent (server.cpp: only a fixed +useOnContained container honours the slot)
  g.world.self!.held = { id: SHARP_STONE, contained: [] };
  const n2 = g.sent.length;
  assert.match(await body.use(1, 0, "Stone"), /^use at \(1,0\): not done: things inside the Basket can't be used on \(only inside a Table or Lab Table\)/);
  assert.equal(g.sent.length, n2);
});

test("use on a thing inside a Table: USE x y id i changes that thing (server.cpp +useOnContained); the result is a plain 'use:' summary", async () => {
  const TABLE = gd.idByName("Table")!, STONE = gd.idByName("Stone")!, BEANS = gd.idByName("Bowl of Dry Beans")!, BERRY = gd.idByName("Gooseberry")!;
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 30, held: STONE, female: true });
  g.setTile(1, 0, TABLE);
  g.contents.set("1,0", [BERRY, BEANS]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.use(1, 0, "Bowl of Dry Beans");
  assert.equal(g.sent.at(-1), `USE 1 0 ${TABLE} 1`);
  assert.deepEqual(g.world.objAt(1, 0).contained.map((c) => gd.name(c.id)), ["Gooseberry", "Dry Beans with Chaff"]);
  assert.match(r, /^use: tile \(1,0\) Table containing Gooseberry, Bowl of Dry Beans -> Table containing Gooseberry, Dry Beans with Chaff$/);
  // the stream director and the inventions log split results on " -> use: ": this result is read like any use
  // (a change inside a container is not a product there, as before: both compare the outer thing)
  const { productsOf } = await import("../director.ts");
  const line = `use (1, 0) "Bowl of Dry Beans" -> ${r}`;
  assert.equal(line.split(/ -> (?=use: )/).length, 2);
  assert.deepEqual(productsOf(line), []);
});

test("drop with worn: checked before sending; a thing that doesn't fit is refused (the server would eat or wear it instead); never 'nothing happened' when something did", async () => {
  const PACK = gd.idByName("Backpack")!, BERRY = gd.idByName("Gooseberry")!;
  const big = [...gd.objects.values()].find((o) => o.containable && o.containSize > gd.get(PACK)!.slotSize && o.food > 0)!;
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 30, held: big.id, female: true, clothing: [0, 0, 0, 0, 0, PACK] });
  g.food = 5;
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const n = g.sent.length;
  assert.match(await body.putInWorn(5), new RegExp(`^put into your backpack: not done: the ${gd.name(big.id)} doesn't fit in the Backpack$`));
  assert.equal(g.sent.length, n, "nothing sent");
  assert.equal(g.food, 5, "not eaten");
  // full: refused before sending too
  g.worn[5].push(BERRY, BERRY, BERRY, BERRY);
  g.world.self!.clothing[5] = { id: PACK, contained: g.worn[5].map((id) => ({ id, sub: [] })) };
  g.world.self!.held = { id: BERRY, contained: [] };
  assert.match(await body.putInWorn(5), /not done: the Backpack is full: 4 of 4/);
});


test("emotes and commands: EMOT 0 0 i by name, confirmed by the server's PE; MOTH/LEAD/PROP answers come back as the result", async () => {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 2, x: 30, y: -2, age: 40, held: 0, female: true });
  g.addPlayer({ id: 1, x: 0, y: 0, age: 5, held: 0, female: false, motherId: 2 });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(await body.emote("wave"), `you made the "wave" emote; people near you see it`);
  assert.equal(g.sent.at(-1), "EMOT 0 0 36");
  assert.equal(g.world.seen.filter((e) => e.kind === "emote").length, 0, "our own asked-for emote is not news to us");
  assert.match(await body.command("MOTHER"), /^\/MOTHER: Your mother is #2\. They are at \(30, -2\), 30 tiles from you\.$/);
  assert.equal(g.sent.at(-1), "MOTH 0 0");
  assert.equal(await body.command("LEADER"), "/LEADER: NO LEADER");
  assert.equal(await body.command("PROPERTY"), "/PROPERTY: NO PROPERTY");
  assert.equal(g.sent.at(-1), "PROP 0 0");
});

test("a fresh synchronous self update acknowledges a click at frozen time; an older matching emote does not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const g = new FakeGame(gd, 1, 0, () => 1000);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 20, held: 0, female: true });
  const handle = g.world.handle.bind(g.world);
  let echoSelf = () => {};
  g.world.handle = (m) => {
    if (m.type === "PU") echoSelf = () => handle(m);
    handle(m);
  };
  g.start();
  const body = new Body({ send: (cmd) => { if (cmd.startsWith("USE")) echoSelf(); } }, g.world, gd);
  g.world.lastEmote.set(1, { emot: 36, t: 1000 });
  let clickDone = false;
  const click = body.use(1, 0).then((result) => { clickDone = true; return result; });
  const emote = body.emote("wave");
  // Let writes, polls and settles run against a wall clock advanced explicitly; game time stays at 1000.
  const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      t.mock.timers.tick(50);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  await advance(500);
  assert.equal(clickDone, true, "the synchronous PU was seen without waiting out the 2.5 s timeout");
  assert.match(await click, /nothing happened/);
  await advance(1500);
  assert.match(await emote, /nothing happened/);
});

test("drop into a container that already holds something adds it (USE, the client's plain click), not DROP's swap mode", async () => {
  const BASKET = gd.idByName("Basket")!, STONE = gd.idByName("Stone")!, BERRY = gd.idByName("Gooseberry")!;
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 30, held: BERRY, female: true });
  g.setTile(1, 0, BASKET);
  g.contents.set("1,0", [STONE]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const r = await body.drop(1, 0);
  assert.equal(g.sent.at(-1), `USE 1 0 ${BASKET}`);
  assert.deepEqual(g.world.objAt(1, 0).contained.map((c) => c.id), [STONE, BERRY], r);
  assert.equal(g.world.self!.held.id, 0);
});

test("drop onto a container: USE when it holds something (full: refused with why); DROP when empty or when a transition applies", async () => {
  const BASKET = gd.idByName("Basket")!, STONE = gd.idByName("Stone")!, BERRY = gd.idByName("Gooseberry")!, PACK = gd.idByName("Backpack")!, BOW = gd.idByName("Yew Bow")!;
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 30, held: BERRY, female: true });
  g.setTile(1, 0, BASKET);
  g.contents.set("1,0", [STONE, STONE, STONE]);
  g.setTile(-1, 0, PACK);
  g.contents.set("-1,0", [STONE]);
  g.setTile(0, 1, BASKET);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  const full = await body.drop(1, 0);
  assert.equal(g.sent.at(-1), `USE 1 0 ${BASKET}`);
  assert.match(full, /nothing happened \(the Basket is full: 3 of 3\)/);
  await body.drop(0, 1);
  assert.equal(g.sent.at(-1), "DROP 0 1 -1", "an empty container: DROP adds (no swap with one item)");
  // a Yew Bow on a Backpack is a transition (Backpack with Bow): DROP, as before
  g.world.self!.held = { id: BOW, contained: [] };
  await body.drop(-1, 0);
  assert.equal(g.sent.at(-1), "DROP -1 0 -1");
});

test("an urgent event stops a single-leg walk mid-way: a new MOVE from the tile reached to the next one replaces the rest", async () => {
  const g = setup(0, [99, 99]);
  g.start();
  g.walkMsPerTile = g.world.walkMs(1);
  const body = new Body(g.conn, g.world, gd);
  const t0 = Date.now();
  body.interrupt = () => (Date.now() - t0 > 3.5 * g.walkMsPerTile ? "a wolf is 4 tiles away to the north, at (3, 4)" : null);
  const r = await body.walkTo([[10, 0]]);
  assert.match(r, /^stopped walking at \((\d+),0\): a wolf is 4 tiles away to the north, at \(3, 4\)$/);
  const x = Number(/\((\d+),0\)/.exec(r)![1]);
  assert.ok(x >= 3 && x <= 6, `stopped near where it was (${x}), not at the goal`);
  assert.equal(g.moves.length, 2, g.moves.join(" | "));
  assert.match(g.moves[0], /^MOVE 0 0 @\d+ 1 0 2 0 3 0 .* 10 0$/, "one leg to the goal");
  const m = /^MOVE (\d+) 0 @\d+ 1 0$/.exec(g.moves[1]);
  assert.ok(m, `the stop: one step from the tile reached (${g.moves[1]})`);
  assert.equal(Number(m![1]) + 1, x);
});


test("a reply to a command at the window edge can arrive after a long frozen decision", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const g = setup(0, [1, 0]);
  g.start();
  let game = 300;
  const body = new Body({ send: () => {} }, g.world, gd, {
    gameTime: () => game, now: () => game * 1000,
    actWindow: async () => {}, turns: async () => 0,
  });
  let done = false;
  const emote = body.emote("wave").then(result => { done = true; return result; });
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(60_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(done, false, "a minute of model time did not expire the action");
  game += 0.1;
  g.world.lastEmote.set(1, { emot: 36, t: 0 });
  t.mock.timers.tick(100);
  assert.match(await emote, /people near you see it/);
});

test("RESULT_HINTS: a bare or malformed ORDER, and /ORDER with nothing to repeat, say how an order is given and who gets it", async () => {
  const g = setup(0, [9, 9]);
  g.start();
  const body = new Body(g.conn, g.world, gd);
  assert.equal(body.say("ORDER"), 'said "ORDER"', "off: as before");
  body.resultHints = true;
  const none = 'to give an order, say "ORDER, <words>" with the comma; only people who follow you get it, and nobody follows you yet (someone becomes your follower by saying "I FOLLOW YOU" to you)';
  assert.equal(body.say("ORDER"), `said "ORDER" (heard as plain speech, not as an order: ${none})`);
  g.world.leaders.set(7, 1);
  g.world.leaders.set(8, 1);
  assert.equal(body.say("ORDER LIRA GATHER BERRIES"), 'said "ORDER LIRA GATHER BERRIES" (heard as plain speech, not as an order: to give an order, say "ORDER, <words>" with the comma; your 2 followers get it)');
  assert.equal(body.say("ORDER, GATHER BERRIES"), 'said "ORDER, GATHER BERRIES"', "the real form is an order");
  assert.equal(body.say("ORDERLY ROWS"), 'said "ORDERLY ROWS"');
  g.world.leaders.delete(8);
  assert.equal(await body.command("ORDER"), '/ORDER: no order to repeat (this repeats the last order your leader gave you; to give an order, say "ORDER, <words>" with the comma; your follower gets it)');
  body.resultHints = false;
  assert.equal(await body.command("ORDER"), "/ORDER: no order to repeat");
});

test("give a baby under PERSON_NAMES: a described baby takes no second \"the\"", async () => {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 20, held: -9, female: true });
  g.addPlayer({ id: 9, x: 0, y: 0, age: 0.5, held: 0, female: true });
  g.addPlayer({ id: 2, x: 3, y: 0, age: 12, held: 0, female: true });
  g.start();
  const body = new Body(g.conn, g.world, gd);
  body.who = (id) => (id === 9 ? "the baby girl with the orange milkweed" : "LIRA STONE");
  const r = await body.give(2);
  assert.match(r.text, /^put the baby girl with the orange milkweed down next to LIRA STONE at /, r.text);
  // ids mode as before
  const g2 = new FakeGame(gd);
  g2.addPlayer({ id: 1, x: 0, y: 0, age: 20, held: -9, female: true });
  g2.addPlayer({ id: 9, x: 0, y: 0, age: 0.5, held: 0, female: true });
  g2.addPlayer({ id: 2, x: 3, y: 0, age: 12, held: 0, female: true });
  g2.start();
  const r2 = await new Body(g2.conn, g2.world, gd).give(2);
  assert.match(r2.text, /^put the baby #9 down next to #2 at /, r2.text);
});

// --- a child put down while it walks (pilot of 9 Dec: one child could not act for the rest of her life)

/** a child of 4 (us, #2) and her mother (#1) */
function childAndMother(carried: boolean) {
  const g = new FakeGame(gd, 2);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 25, held: carried ? -2 : 0, female: true });
  g.addPlayer({ id: 2, x: 0, y: 0, age: 4, held: 0, female: true, motherId: 1 });
  g.start();
  return { g, body: new Body(g.conn, g.world, gd) };
}
const selfPu = (g: FakeGame, over: Record<string, unknown>) => {
  const me = g.world.self!;
  g.world.handle({ type: "PU", updates: [{ id: 2, displayId: 19, facing: 0, action: false, actionTarget: [0, 0], held: { id: 0, contained: [] }, heldOriginValid: false, heldOrigin: [0, 0], heldTransitionSourceId: 0, heat: 0.5, doneMovingSeq: 0, forced: false, x: me.x, y: me.y, age: 4, ageRate: 60, moveSpeed: 3.75, clothing: Array.from({ length: 6 }, () => ({ id: 0, contained: [] })), justAte: false, lastAteId: 0, responsibleId: -1, heldYum: false, heldLearned: false, ...over }] } as never);
};

test("JUMP: the child's forced update alone releases her, and she can walk without another carrier update", async () => {
  const { g, body } = childAndMother(true);
  assert.match(body.jump(), /tried to wriggle/);
  assert.equal(g.world.carrierOf(g.world.self!)?.id, 1, "sending is not confirmation");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(g.world.carrierOf(g.world.self!), undefined);
  assert.equal(g.world.players.get(1)!.held.id, 0);
  assert.match(body.jump(), /aren't being held/);
  assert.deepEqual(g.sent, ["JUMP 0 0"]);
  assert.equal(await body.walkTo([[3, 0]]), "arrived");
  assert.equal(g.sent[1], "FORCE 0 0");
  assert.deepEqual(g.ignored, []);
});

test("forced alone can be pickup; a later done_moving confirms release just once", () => {
  const { g } = childAndMother(true);
  selfPu(g, { forced: true, doneMovingSeq: 0 });
  assert.equal(g.world.carrierOf(g.world.self!)?.id, 1);
  selfPu(g, { doneMovingSeq: 4 });
  selfPu(g, { doneMovingSeq: 4 });
  assert.equal(g.world.carrierOf(g.world.self!), undefined);
  assert.equal(g.world.seen.filter(e => e.kind === "baby" && e.text.includes("stopped carrying")).length, 1);
});

test("a child-only release frees our hands without inventing a self update", () => {
  const g = setup(-2, [5, 0]);
  g.addPlayer({ id: 2, x: 0, y: 0, age: 4, held: 0, female: true, motherId: 1 });
  g.start();
  const before = g.world.selfUpdates;
  selfPu(g, { forced: true, doneMovingSeq: 1 });
  assert.equal(g.world.self!.held.id, 0);
  assert.equal(g.world.selfUpdates, before);
  assert.equal(g.world.forcedPos, null);
});

test("a carrier's explicit hand in the same batch wins in either order", () => {
  for (const childFirst of [false, true]) {
    const { g } = childAndMother(true);
    const fake = g as unknown as { pu(p: unknown, o?: unknown): object };
    const child = fake.pu(g.players.get(2), { doneMovingSeq: 1, forced: true });
    const adult = fake.pu(g.players.get(1), { held: { id: SHARP_STONE, contained: [] } });
    g.world.handle({ type: "PU", updates: childFirst ? [child, adult] : [adult, child] } as never);
    assert.equal(g.world.players.get(1)!.held.id, SHARP_STONE);
    assert.equal(g.world.seen.filter(e => e.kind === "baby").length, 1);
  }
});

test("a carried child sends no MOVE and no USE: the result says who carries her and how to get down", async () => {
  const { g, body } = childAndMother(true);
  const want = `#1 is carrying you: you can't walk or use things until you are put down. "jump" wriggles out of her arms`;
  assert.equal(await body.walkTo([[3, 0]]), want);
  assert.equal(await body.approach(1, 0), want);
  assert.deepEqual(g.sent, []);
});

test("a forced position that arrives mid-walk is acknowledged again where the walk ends, and the child can walk on", async () => {
  const { g, body } = childAndMother(false);
  // the server: her walk to (1, -1) was accepted in the step that put her down at (0, 0); the update gives the spot
  // part-way with the forced flag, and the acknowledgement counts only for the walk's end
  g.forceWait = [1, -1];
  selfPu(g, { forced: true, doneMovingSeq: 0, x: 0, y: 0 });
  body.syncForce();
  assert.deepEqual(g.sent, ["FORCE 0 0"]);
  assert.deepEqual(g.forceWait, [1, -1], "the server still waits");
  // the walk ends: the update with done_moving gives where
  selfPu(g, { doneMovingSeq: 9, x: 1, y: -1 });
  assert.equal(await body.walkTo([[3, -1]]), "arrived");
  assert.equal(g.sent[1], "FORCE 1 -1");
  assert.equal(g.forceWait, null);
  assert.deepEqual(g.ignored, []);
});

test("a walk the server never confirms: the position is acknowledged, the result says to try again, and the next walk arrives", async () => {
  const { g, body } = childAndMother(false);
  g.forceWait = [0, 0];
  const r = await body.walkTo([[2, 0]]);
  assert.equal(r, "stopped walking at (0,0): the walk did not go through. Try again");
  assert.equal(g.ignored.length, 1);
  assert.equal(g.sent.at(-1), "FORCE 0 0");
  assert.equal(await body.walkTo([[2, 0]]), "arrived");
});

test("a walk cut off by being picked up, or by a forced position, says so", async () => {
  const { g, body } = childAndMother(false);
  g.walkMsPerTile = 400;
  const walk = body.walkTo([[3, 0]]);
  await new Promise((r) => setTimeout(r, 150));
  // her mother picks her up: the mother's update shows it, and ours is forced to her tile
  g.world.handle({ type: "PU", updates: [{ ...(g as unknown as { pu(p: unknown, o?: unknown): object }).pu(g.players.get(1)!, { held: { id: -2, contained: [] } }) }] } as never);
  selfPu(g, { forced: true, doneMovingSeq: 0, x: 0, y: 0 });
  assert.equal(await walk, "stopped walking: #1 picked you up");
  const { g: g2, body: b2 } = childAndMother(false);
  g2.walkMsPerTile = 400;
  const w2 = b2.walkTo([[3, 0]]);
  await new Promise((r) => setTimeout(r, 150));
  selfPu(g2, { forced: true, doneMovingSeq: 3, x: 1, y: 0 });
  assert.equal(await w2, "stopped walking at (1,0): the walk was cut short. You can walk on from here");
});

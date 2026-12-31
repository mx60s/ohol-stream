import assert from "node:assert/strict";
import { test } from "node:test";
import { failedKindlingTimer } from "../agent/trace-crafting.ts";
import { resultText } from "../agent/traceview.ts";
import { turnClock } from "../agent/turns.ts";
import { Body } from "./body.ts";
import { FakeGame } from "./fakeGame.ts";
import { GameData } from "./gameData.ts";

const gd = new GameData();
const after = 75 * gd.timerScale(gd.idByName("Fire")!);
const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 2 });
const now = 2_000_000;
function setup(object: string, held = "Kindling") {
  const g = new FakeGame(gd, 1, 5, () => now);
  const target = gd.idByName(object)!;
  g.addPlayer({ id: 1, x: 0, y: 0, age: 20, held: gd.idByName(held)!, female: true });
  g.setTile(1, 0, target);
  g.setTile(-1, 0, gd.idByName("Large Fast Fire")!);
  g.start();
  const w = g.world;
  const body = new Body(g.conn, w, gd);
  body.traceRecipeOnly = true;
  const cell = w.cell(1, 0)!;
  const life = (gd.transition(-1, target)?.autoDecaySeconds ?? 0) * 1000 * clock.timeScale;
  cell.since = now - life + 4 * clock.cycleMs;
  cell.sinceExact = true;
  const timer = (x: number, y: number, id: number, viewClock = clock) => failedKindlingTimer({ w, gd, clock: viewClock }, x, y, id);
  const use = async () => resultText("use", await body.use(1, 0), { action: { type: "use", x: 1, y: 0 } });
  return { body, cell, timer, use, target };
}

test("only a failed Kindling use on a full fire gets the attempted tile's estimate", async () => {
  for (const name of ["Large Fast Fire", "Large Slow Fire", "Flash Fire"]) {
    const { body, cell, timer, use } = setup(name);
    body.failedKindlingTimer = timer;
    const first = await use();
    assert.match(first, /cannot take more kindling\.\nIt becomes Fire in about 4 turns\./);
    assert.ok(first.endsWith(`It won’t extinguish entirely for another ${after + 4} turns, including Hot Coals.`));
    cell.since! -= clock.cycleMs;
    const next = await use();
    assert.equal(first.split("\n")[0], next.split("\n")[0]);
    assert.ok(next.endsWith(`about 3 turns. It won’t extinguish entirely for another ${after + 3} turns, including Hot Coals.`));
    cell.sinceExact = false;
    assert.ok((await use()).endsWith(`within 3 turns. It won’t extinguish entirely for another ${after}–${after + 3} turns, including Hot Coals.`));
  }
});

test("a partial last turn and a different turn length use the actual clock through Hot Coals", () => {
  const { cell, timer, target } = setup("Large Fast Fire");
  const longer = turnClock({ turnClock: true, turnGameS: 4.8, timeScale: clock.timeScale });
  assert.ok(timer(1, 0, target, longer)?.endsWith(`another ${after / 2 + 2} turns, including Hot Coals`));
  cell.since! -= 3.5 * clock.cycleMs;
  assert.ok(timer(1, 0, target)?.endsWith(`another ${after + 0.5} turns, including Hot Coals`));
  cell.sinceExact = false;
  assert.equal(timer(1, 0, target), `becomes Fire within 1 turn. It won’t extinguish entirely for another ${after}–${after + 1} turns, including Hot Coals`);
});

test("no estimate on the default interface, stale sightings, different tiles, or other uses", async () => {
  const { body, cell, timer, use, target } = setup("Large Fast Fire");
  const original = await use();
  assert.match(original, /cannot take more kindling until it settles back to Fire\.$/);
  body.failedKindlingTimer = timer;
  assert.equal(timer(3, 0, target), null);
  cell.since! -= 5 * clock.cycleMs;
  assert.equal(await use(), original);
  delete cell.since;
  assert.equal(await use(), original);
  for (const [object, held] of [["Large Fast Fire", "Leaf"], ["Hot Coals", "Kindling"], ["Fire", "Kindling"]]) {
    const other = setup(object, held);
    other.body.failedKindlingTimer = () => assert.fail("no rejected kindling timer expected");
    assert.doesNotMatch(await other.use(), /turns/);
  }
});

test("incompatible fuel stays incompatible even when the fire is full", async () => {
  for (const stage of ["Hot Coals", "Fire", "Large Fast Fire", "Large Slow Fire", "Flash Fire"]) {
    for (const held of ["Pine Needles", "Reed Bundle"]) {
      const { body, use } = setup(stage, held);
      body.failedKindlingTimer = () => assert.fail("wrong fuel must not trigger a countdown");
      const reply = await use();
      assert.match(reply, held === "Pine Needles" ? /Pine needles cannot fuel a fire\.$/ : /Reed bundles cannot fuel a fire\.$/);
      assert.doesNotMatch(reply, /until|turns|kindling/i);
    }
  }
});

test("only failed kiln and oven attempts explain missing or already-loaded fuel", async () => {
  for (const kind of ["Kiln", "Oven"]) {
    const empty = "Adobe " + kind;
    const loaded = "Wood-filled " + empty;
    assert.match(await setup(empty, "Firebrand").use(), /There is no fuel inside\.$/);
    assert.match(await setup(loaded, "Kindling").use(), /There is already fuel inside, but it is unlit\.$/);
    for (const [object, held] of [[empty, "Kindling"], [loaded, "Firebrand"]])
      assert.doesNotMatch(await setup(object, held).use(), /Nothing happened|fuel inside/);
    const original = setup(empty, "Firebrand");
    original.body.traceRecipeOnly = false;
    assert.doesNotMatch(await original.use(), /fuel inside/);
  }
});

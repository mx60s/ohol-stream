import assert from "node:assert/strict";
import { test } from "node:test";
import type { TraceTurn } from "./trace.ts";
import { traceStall } from "./trace-stall.ts";

function step(name: string, world: string, target?: string): TraceTurn {
  return { name, world, args: target ? { target } : {}, snap: null, thought: "" };
}
const fail = step("use", "Nothing happened: bare hands do nothing on a Fertile Soil Deposit.", "Fertile Soil Deposit");
const take = step("use", "You took the Milkweed Seed out of the Basket.", "Basket");
const put = step("use", "You put the Milkweed Seed into the Basket.", "Basket");
const walk = step("go", "You walked 2 tiles to (-296, 470).", "Fertile Soil Deposit");
const look = step("look", "You are at (-296, 470) on grassland.");
const twice = (...steps: TraceTurn[]) => traceStall([...steps, ...steps], "");

test("two matching failures including the current draft and an incidental walk", () => {
  assert.equal(traceStall([fail], ""), 0);
  const last = { ...fail, thought: "different", world: null };
  assert.equal(traceStall([fail, last], "You walked 1 tile. " + fail.world), 1);
  assert.equal(traceStall([fail, last], fail.world + " A new object arrived."), 0);
  assert.equal(traceStall([fail, { ...last, args: { x: 1, y: 2 } }], fail.world!), 0);
  assert.equal(traceStall([last, last], fail.world!), 0);
  assert.equal(twice(walk), 0);
  assert.equal(twice(look), 0);
});

test("match the shortest complete period through eight and cross only a think interruption", () => {
  const lap = [fail, take, put];
  assert.equal(traceStall([...lap, fail, take], ""), 0);
  assert.equal(traceStall([...lap, fail, take, step("think", "Done."), put], ""), 3);
  for (const name of ["eat", "pick_up_baby", "give", "wait", "say", "recall", "remember"]) {
    assert.equal(traceStall([...lap, step(name, "Done."), ...lap], ""), 0);
  }
  assert.equal(twice(fail, ...Array(7).fill(walk)), 8);
  assert.equal(twice(fail, ...Array(8).fill(walk)), 0);
});

test("require inverse handling, preserve real changes in output, counts and objects", () => {
  assert.equal(twice(take, put), 2);
  assert.equal(twice({ ...take, world: "You walked 1 tile and took the Milkweed Seed out of the Basket." }, walk, put, walk), 4);
  assert.equal(twice(take, step("use", "You put the Leaf into the Basket.")), 0);
  const pickup = step("use", "You picked up the Stone.", "Stone");
  const drop = step("drop", "You put the Stone down at (2, -5).");
  assert.equal(twice(pickup, drop), 2);
  assert.equal(traceStall([pickup, drop, pickup, { ...drop, world: "You put the Stone down at (3, -5)." }], ""), 0);
  const split = step("use", "You took a Small Curved Branch from the Two Curved Branches. It is now a Small Curved Branch.");
  const join = step("use", "You used the Small Curved Branch on the Small Curved Branch. The Small Curved Branch became a Two Curved Branches, and the Small Curved Branch was used up.");
  assert.equal(twice(split, walk, join), 3);
  assert.equal(twice(split, walk), 0);
  assert.equal(twice(fail, join), 0);
  assert.equal(twice(fail, step("use", "You used the Sharp Stone on the Tule Reeds. It became a Harvested Tule.")), 0);
  assert.equal(traceStall([fail, { ...fail, world: fail.world + " (3/5 left)" }], ""), 0);
});

test("a survey needs a walk and repeated actual coordinates", () => {
  assert.equal(twice(walk, look), 2);
  assert.equal(twice(walk, step("look", "You looked around.")), 0);
  assert.equal(traceStall([walk, look, walk, step("look", "You are at (-295, 470) on grassland.")], ""), 0);
  assert.equal(twice(walk, step("go", "You walked 5 tiles.", "north")), 0);
});

test("leave birth, food, care and short timers alone without suppressing unrelated clocks", () => {
  const detect = (text: string) => traceStall([fail, { ...fail, world: null }], fail.world + "\n" + text);
  assert.equal(detect("You gave birth to a baby."), 0);
  assert.equal(detect("Meanwhile: Your baby is crying with hunger."), 0);
  assert.equal(detect("You are starving."), 0);
  assert.equal(detect("Berry in your hands gone within 1 turn."), 0);
  assert.equal(detect("Fertile Soil Deposit at (1, 2) becomes Empty Pit in about 2 turns."), 0);
  assert.equal(detect("Milkweed at (1, 2) becomes Flowering Milkweed in 1 turn."), 1);
});

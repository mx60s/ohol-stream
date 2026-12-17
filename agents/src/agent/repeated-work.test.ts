import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyTrace, type TraceTurn } from "./trace.ts";
import { repeatedWorkView } from "./repeated-work.ts";

function step(name: string, line: string, hand: string, args: Record<string, unknown> = {}): TraceTurn {
  return { name, args, thought: "a private action note", snap: null,
    world: line + "\n\nHands: " + hand + ". Food: 11 of 17. Heat: very cold." };
}
const show = (turns: TraceTurn[]) => {
  const t = { ...emptyTrace(), opening: "Here", turns: turns.map(v => ({ ...v })) };
  const last = t.turns.at(-1)!;
  const draft = last.world!;
  last.world = null;
  const before = structuredClone(t);
  const result = repeatedWorkView(t, draft);
  assert.deepEqual(t, before);
  assert.equal(result.hidden.has(t.turns.length - 1), false);
  return result;
};
const visit = (x: number, y: number, item: string) => [
  step("go", "You walked 9 tiles to (" + x + ", " + y + ").", "empty", { x, y }),
  step("use", "You picked up the " + item + ".", item, { target: item }),
  step("drop", "You put the " + item + " down at (" + x + ", " + y + ").", "empty"),
];
const route = () => [...visit(356, -299, "Rope"), ...visit(357, -290, "Small Curved Shaft")];
const misses = (n = 8, held = "Thread") => Array.from({ length: n }, (_, i) =>
  step("use", "You walked 1 tile. Nothing happened: a " + held + " does nothing on a Stone " + i + ".", held, {target: "Stone " + i}));

test("two complete trips to both sites keep the latest results and every incidental observation", () => {
  const rows = [...route(), ...route()];
  rows[0].world = rows[0].world!.replace("\n\n", "\nYou can now hold 17 food.\n\n");
  const { hidden, resultsOnly, recaps } = show(rows);
  assert.deepEqual([...hidden], [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([...resultsOnly], [6, 7, 8, 9, 10, 11]);
  assert.equal(recaps.size, 1);
  const text = recaps.get(0)!;
  assert.match(text, /6 actions 2 times/);
  assert.match(text, /You can now hold 17 food/);
  assert.equal(text.match(/Hands: /g)?.length, 2);
  assert.equal(show([...rows, ...route()]).hidden.size, 12);
  assert.equal(show(route()).hidden.size, 0);
  assert.equal(show([...visit(1, 1, "Rope"), ...visit(1, 1, "Rope")]).hidden.size, 0);
  assert.equal(show([...visit(1, 1, "Rope"), ...visit(1, 1, "Rope"), ...visit(1, 1, "Rope")]).hidden.size, 6);
});

test("try different targets without losing their names, walks, or the final failure", () => {
  assert.equal(show(misses(7)).hidden.size, 0);
  const { hidden, resultsOnly, recaps } = show(misses(8));
  assert.equal(hidden.size, 7);
  assert.deepEqual([...resultsOnly], [7]);
  const text = recaps.get(0)!;
  assert.match(text, /Thread 7 times/);
  for (let i = 0; i < 7; i++) assert.ok(text.includes("Stone " + i));
  assert.doesNotMatch(text, /Stone 7|private action note/);
  assert.equal(text.match(/You walked/g)?.length, 7);
  assert.equal(show([...misses(5), ...misses(4, "Stakes")]).hidden.size, 0);
  assert.equal(show([...misses(8), ...misses(9, "Stakes")]).recaps.size, 2);
});

test("a matching unfinished trip reappears if the player delivers the item or changes course", () => {
  const base = [...route(), ...route()];
  const ongoing = [...base, ...route().slice(0, 2)];
  const latest = [6, 7, 8, 9, 10, 11];
  assert.deepEqual([...show(ongoing).resultsOnly], [...latest, 12, 13]);
  for (const next of [
    step("drop", "You put the Rope down at (359, -299).", "empty"),
    step("go", "You walked 3 tiles to (359, -299).", "Rope"),
    step("use", "You made a Bow Drill Bow.", "Bow Drill Bow"),
    { ...route()[2], recipe: null },
    step("drop", "You put the Rope down at (356, -299).\nThe baby is crying.", "empty"),
  ]) {
    assert.deepEqual([...show([...ongoing, next]).resultsOnly], latest);
  }
  assert.deepEqual([...show([...base, ...visit(356, -299, "Kindling")]).resultsOnly], latest);
});

test("separate streaks keep results in order and exclude the intervening decision", () => {
  const rows = [...misses(), step("look", "Things in view.", "Thread"), ...misses(9)];
  const { hidden, resultsOnly, recaps } = show(rows);
  assert.equal(hidden.size, 15);
  assert.equal(hidden.has(8), false);
  assert.deepEqual([...resultsOnly], [7, 17]);
  assert.deepEqual([...recaps.keys()], [0, 9]);
});

test("leave travel to people, delivery, active recipes, assistance, and successful actions alone", () => {
  for (const variant of [
    step("go", "You walked 5 tiles to where LAGRO was, at (356, -299).", "empty"),
    step("use", "You made a Rope.", "Rope"),
    step("drop", "You put the Rope down at (356, -298).", "empty"),
    step("think", "You thought for 6 turns.", "empty"),
    step("recall", "Your open recipe: Fire.", "empty"),
    { ...route()[2], recipe: null },
    { ...route()[2], recipe: { title: "Fire", steps: ["a"] } },
  ]) {
    const rows = [...route(), ...route()];
    rows[2] = variant;
    assert.equal(show(rows).hidden.size, 0);
    const tries = misses();
    tries[4] = variant;
    assert.equal(show(tries).hidden.size, 0);
  }
  for (const alert of ["You gave birth.", "You are hungry.", 'Your baby is crying for food.', "Your baby is crying.",
    "You are wounded.", "Ember Leaf in your hands becomes Leaf in about 2 turns.", "Thread at (356, -299) becomes Something in 9 turns."]) {
    const rows = [...route(), ...route()];
    rows[1].world = rows[1].world!.replace("\n\n", "\n" + alert + "\n\n");
    assert.equal(show(rows).hidden.size, 0, alert);
    const tries = misses();
    tries[3].world = tries[3].world!.replace("\n\n", "\n" + alert + "\n\n");
    assert.equal(show(tries).hidden.size, 0);
  }
  const tries = misses();
  tries[2].world = tries[2].world!.replace("11 of", "3 of");
  assert.equal(show(tries).hidden.size, 0);
});

test("incidental timers and nearby dialogue stay in order even in a streak of failed attempts", () => {
  const rows = misses();
  const updates = ["Wheat Seed Head at (356, -299) gone within 42 turns, possibly sooner.", 'LAGRO said "I AM HERE".'];
  updates.forEach((text, i) => { rows[i].world = rows[i].world!.replace("\n\n", "\n" + text + "\n\n"); });
  const { hidden, recaps } = show(rows);
  const text = recaps.get(0)!;
  assert.equal(hidden.size, 7);
  assert.ok(text.includes(updates[0]) && text.includes(updates[1]));
  assert.ok(text.indexOf(updates[0]) < text.indexOf(updates[1]));
  for (const alert of ["Thread in your hands gone within 6 turns.", "Stone 2 at (1, 2) becomes Sand in 5 turns."]) {
    const live = misses();
    live[2].world = live[2].world!.replace("\n\n", "\n" + alert + "\n\n");
    assert.equal(show(live).hidden.size, 0);
  }
});

test("a long recap shows status changes once and preserves the last status", () => {
  const rows = [...route(), ...route(), ...route()];
  for (const s of rows.slice(3)) s.world = s.world!.replace("11 of 17", "10 of 17");
  for (const s of rows.slice(6)) s.world = s.world!.replace("very cold", "warm");
  const text = show(rows).recaps.get(0)!;
  assert.deepEqual(text.match(/Food: .*$/gm), [
    "Food: 11 of 17. Heat: very cold.", "Food: 10 of 17. Heat: very cold.",
    "Food: 10 of 17. Heat: warm.", "Food: 10 of 17. Heat: warm.",
  ]);
});

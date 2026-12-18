import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyTrace, type TraceTurn } from "./trace.ts";
import { repeatedWorkLoop, repeatedWorkView } from "./repeated-work.ts";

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
const sera = (walk = "4 tiles to (-504, 283)", drop = "(-504, 283)") => [
  step("go", "You walked 4 tiles to (-504, 279).", "empty", { x: -504, y: 279 }),
  step("use", "You picked up the Wet Clay Bowl.", "Wet Clay Bowl", { target: "Wet Clay Bowl" }),
  step("drop", "You put the Wet Clay Bowl down at (-504, 279).", "empty"),
  step("use", `You walked ${walk} and picked up the Wooden Tongs.`, "Wooden Tongs", { target: "Wooden Tongs" }),
  step("drop", `You put the Wooden Tongs down at ${drop}.`, "empty"),
];

const laps = (n: number, make: () => TraceTurn[] = sera) => Array.from({ length: n }, () => make()).flat();
function notice(turn: TraceTurn, line: string) {
  turn.world = turn.world!.replace("\n\n", "\n" + line + "\n\n");
}
function detect(turns: TraceTurn[]) {
  const t = { ...emptyTrace(), opening: "Here", turns: structuredClone(turns) };
  const last = t.turns.at(-1)!;
  const draft = last.world!;
  last.world = null;
  const before = structuredClone(t);
  const loop = repeatedWorkLoop(t, draft);
  assert.deepEqual(t, before);
  return loop;
}

test("Sera's five-action bowl and tongs route includes a walk inside the pickup", () => {
  const twice = [...sera(), ...sera()];
  const { hidden, resultsOnly, recaps } = show(twice);
  assert.deepEqual([...hidden], [0, 1, 2, 3, 4]);
  assert.deepEqual([...resultsOnly], [5, 6, 7, 8, 9]);
  assert.match(recaps.get(0)!, /5 actions 2 times/);
  assert.equal(show(twice.slice(0, -1)).hidden.size, 0);
  const ongoing = [...twice, ...sera().slice(0, -1)];
  assert.deepEqual([...show(ongoing).resultsOnly], [5, 6, 7, 8, 9, 10, 11, 12, 13]);
  const delivery = step("drop", "You put the Wooden Tongs down at (-503, 283).", "empty");
  assert.deepEqual([...show([...ongoing, delivery]).resultsOnly], [...resultsOnly]);
});

test("an unlocated pickup, delivery, changed walk or active timer breaks a repeated route", () => {
  for (const lap of [sera("1 tile"), sera("4 tiles to (-504, 282)")]) {
    assert.equal(show([...lap, ...lap]).hidden.size, 0);
  }
  for (const lap of [sera("5 tiles to (-504, 283)"), sera("4 tiles to (-505, 283)", "(-505, 283)")]) {
    assert.equal(show([...sera(), ...lap]).hidden.size, 0);
  }
  const timed = sera();
  timed[3].world = timed[3].world!.replace("\n\n", "\nSpent Tinder at (-508, 285) gone in about 10 turns.\n\n");
  assert.equal(show([...sera(), ...timed]).hidden.size, 0);
});

test("unrelated timers stay visible after three complete, located passes", () => {
  const rows = laps(4);
  const timer = "Spent Tinder at (-508, 285) gone in about 10 turns.";
  for (const row of rows) notice(row, timer);
  assert.equal(show(rows.slice(0, 10)).hidden.size, 0);
  const view = show(rows.slice(0, 15));
  assert.equal(view.hidden.size, 10);
  assert.equal(view.recaps.get(0)!.split(timer).length - 1, 10);
  assert.equal(detect(rows)?.passes, 4);
  const unlocated = laps(6, () => visit(1, 1, "Rope").slice(1));
  for (const row of unlocated) notice(row, timer);
  assert.equal(show(unlocated).hidden.size, 0);
  assert.equal(detect(unlocated), null);
});

test("countdowns at either site, on either item, in hand or without a location block both detectors", () => {
  for (const timer of [
    "Leaf at (-504, 279) gone in about 4 turns.",
    "Fire at (-504, 283) becomes Hot Coals in 2 turns.",
    "Wooden Tongs at (-508, 285) may disappear soon.",
    "Wet Clay Bowl at (-508, 285) becomes Clay Bowl in about 5 turns.",
    "Ember Shaft in your hands becomes Long Straight Shaft in about 3 turns.",
    "Leaf gone within 5 turns, possibly sooner.",
  ]) {
    const rows = laps(4);
    for (const row of rows) notice(row, timer);
    assert.equal(show(rows).hidden.size, 0, timer);
    assert.equal(detect(rows), null, timer);
  }
});

test("strict detection requires a complete repeated suffix and identifies rotated visits as the same route", () => {
  const rows = laps(4);
  assert.equal(detect(rows.slice(0, -1)), null);
  const loop = detect(rows)!;
  assert.deepEqual(loop, { key: loop.key, passes: 4, turns: 20, items: ["Wet Clay Bowl", "Wooden Tongs"] });
  assert.equal(detect([...rows, sera()[0]]), null);
  const rotated = [...rows, ...sera().slice(0, 3)];
  assert.equal(detect(rotated)?.key, loop.key);
  assert.equal(detect(rotated)?.passes, 4);
  assert.equal(detect([...rows, ...sera()])?.turns, 25);
  assert.notEqual(detect(laps(4, () => sera("5 tiles to (-504, 283)")))?.key, loop.key);
  const work = step("use", "You made a Clay Bowl.", "Clay Bowl");
  assert.equal(detect([...rows, work, ...laps(3)]), null);
  assert.equal(detect([...rows, work, ...rows])?.passes, 4);
});

test("one object left in place must repeat for at least twelve turns", () => {
  const pair = () => visit(1, 1, "Rope").slice(1);
  assert.equal(detect(laps(5, pair)), null);
  const rows = laps(6, pair);
  rows[4].thought = "I will do something different.";
  assert.equal(detect(rows)?.passes, 6);
  assert.equal(detect(rows)?.turns, 12);
  assert.deepEqual(detect(rows)?.items, ["Rope"]);
  assert.equal(detect(laps(4, () => visit(1, 1, "Rope")))?.turns, 12);
  rows[6].args = { x: 2, y: 1 };
  assert.equal(detect(rows), null);
  assert.equal(detect(laps(6, () => [...pair(), ...visit(2, 1, "Rope").slice(1)])), null);
});

test("strict detection ignores harmless speech but respects care, danger, changed hands and work by others", () => {
  const rows = laps(4);
  notice(rows[3], "Now in view: Yew Bow 5 north-west. Grave of HANA YOSHITAKE - other family - died 3 years ago containing Wild Squash 6 north-west.");
  notice(rows[9], 'Meanwhile: WILLOW said "I FOUND A POND", beside you.');
  assert.equal(detect(rows)?.passes, 4);
  const view = show(rows);
  assert.ok(!view.hidden.has(9) && !view.resultsOnly.has(9));
  for (const alert of [
    'Meanwhile: WILLOW said "THE BABY IS HUNGRY!", beside you.',
    'Meanwhile: MIRA said "F", beside you.',
    'You said "HELLO".', "You gave birth.", "You are wounded.", "You are very hungry.", "Meanwhile: WILLOW died beside you.",
    "Meanwhile: WILLOW picked up the Wooden Tongs beside you.",
    "Meanwhile: WILLOW put down a Leaf at (-504, 279).",
    "Someone changed the tile before you acted.",
  ]) {
    const changed = structuredClone(rows);
    notice(changed.at(-1)!, alert);
    assert.equal(detect(changed), null, alert);
  }
  for (const [from, to] of [["11 of 17", "5 of 20"], ["Hands: empty", "Hands: Rope"], ["(-504, 283)", "(-504, 282)"]]) {
    const changed = structuredClone(rows);
    changed.at(-1)!.world = changed.at(-1)!.world!.replace(from, to);
    assert.equal(detect(changed), null, to);
  }
});

test("walks to another site, unlocated travel and arbitrary use results never prove a loop", () => {
  for (const make of [
    () => sera("1 tile"),
    () => sera("4 tiles to (-504, 282)"),
    () => [step("go", "You walked 4 tiles to (-503, 279).", "empty"), ...sera().slice(1)],
    () => [sera()[0], step("use", "You used the Clay on the Round Stone.", "Wet Clay Bowl"), ...sera().slice(2)],
  ]) assert.equal(detect(laps(5, make)), null);
});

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

test("neither a series of experiments nor identical failures count as a pickup route", () => {
  for (const distinct of [true, false]) {
    const trials = Array.from({ length: 12 }, (_, i) => {
      const target = distinct ? "Stone " + i : "Stone";
      return step("use", `Nothing happened: a Thread does nothing on a ${target}.`, "Thread", { target });
    });
    assert.deepEqual(show(trials), { hidden: new Set(), resultsOnly: new Set(), recaps: new Map() });
  }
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

test("two repeated routes keep the experiment between them intact", () => {
  const experiment = step("use", "Nothing happened: a Stone does nothing on a Pine Tree.", "Stone");
  const rows = [...route(), ...route(), experiment, ...route(), ...route()];
  const { hidden, resultsOnly, recaps } = show(rows);
  assert.deepEqual([...recaps.keys()], [0, 13]);
  assert.deepEqual([...hidden], [0, 1, 2, 3, 4, 5, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual([...resultsOnly], [6, 7, 8, 9, 10, 11, 19, 20, 21, 22, 23, 24]);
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
  }
  for (const alert of ['LAGRO said "I AM HERE".', "You gave birth.", "You are hungry.", 'Your baby is crying for food.', "Your baby is crying.",
    "You are wounded.", "Ember Leaf in your hands becomes Leaf in about 2 turns.", "Thread at (356, -299) becomes Something in 9 turns."]) {
    const rows = [...route(), ...route()];
    rows[1].world = rows[1].world!.replace("\n\n", "\n" + alert + "\n\n");
    assert.equal(show(rows).hidden.size, 0, alert);
  }
  const rows = [...route(), ...route()];
  rows[2].world = rows[2].world!.replace("11 of", "3 of");
  assert.equal(show(rows).hidden.size, 0);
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

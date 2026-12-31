import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyTrace, type TraceTurn } from "./trace.ts";
import { repeatedWorkLoop, repeatedWorkView } from "./repeated-work.ts";
import { loopRecap, planRecovery, readLoopRecord, recordRecovery } from "./loop-recovery.ts";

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

// West 88. Kumi kept alternating two shafts while the rest of the camp
// discussed refueling a fire. Some pickup receipts had no coordinates.
function kumi(located = true) {
  const pair = (item: string, site: string) => [
    step("use", `You ${located ? "walked 1 tile to " + site + " and " : ""}picked up the ${item}.`, item, { target: item }),
    step("drop", `You put the ${item} down at ${site}.`, "empty"),
  ];
  const rows = [...pair("Small Curved Shaft", "(-495, 313)"), ...pair("Short Shaft", "(-494, 314)")];
  notice(rows[0], 'Meanwhile: KIKO said "FEED KINDLING TO FIRE! FEED THE FIRE!", 10 tiles south-west.');
  notice(rows[3], 'Meanwhile: YUMI said "FEED YOUR PINE NEEDLES TO THE FIRE NOW! FEED YOUR JUNIPER TINDER TO THE FIRE TOO!", 9 tiles west.');
  notice(rows[1], "Now in view: Grave of MADIGAN YOSHITAKE - other family - died 28 years ago 8 south-west.");
  notice(rows[2], "Leaf at (-500, 304) gone within 18 turns, possibly sooner.");
  return rows;
}

test("Kumi's six alternating pickup cycles prompt reflection only, even on recurrence", () => {
  for (const located of [false, true]) {
    const rows = laps(6, () => kumi(located));
    assert.equal(detect(rows.slice(2)), null);
    assert.equal(detect(rows.slice(0, -1)), null);
    const loop = detect(rows)!;
    const { key, passes, turns, items } = loop;
    assert.equal(passes, 6);
    assert.equal(turns, 24);
    assert.deepEqual(items, ["Small Curved Shaft", "Short Shaft"]);
    assert.equal(detect([...rows.slice(2), ...rows.slice(0, 2)])?.key, key);
    assert.equal(loopRecap(items, passes, turns, key),
      "Over the last 24 actions, you picked up and put down the Small Curved Shaft and Short Shaft 6 times each.");
    const first = recordRecovery(undefined, key, 24, turns);
    const second = recordRecovery(first, key, 49, turns);
    assert.equal(planRecovery(second, key, 74, turns), "reflect");
  }
});

test("the alternating pickup fallback respects deliveries, care, other work and uncertainty", () => {
  for (const alert of [
    'Meanwhile: MIRA said "FEED ME! FEED THE FIRE TOO!", beside you.',
    'Meanwhile: LILA said "FEED THE FIRE AND FEED YOUR BABY!", beside you.',
    'Meanwhile: LILA said "FEED MIRA NEXT TO FIRE!", beside you.',
    'Meanwhile: HANA said "F", beside you.', "Your baby is crying.", "You gave birth.",
    "You are hungry.", "You are wounded.", "Meanwhile: HANA died beside you.",
    "Meanwhile: HANA picked up the Short Shaft beside you.", "KIKO gave you a Gooseberry.",
    "Leaf at (-494, 314) gone in about 4 turns.", "Short Shaft at (-502, 301) gone in about 2 turns.",
    "Ember Leaf in your hands becomes Leaf in about 2 turns.", "Someone changed the tile before you acted.",
  ]) {
    const rows = laps(6, () => kumi());
    notice(rows[9], alert);
    assert.equal(detect(rows), null, alert);
  }
  const rows = laps(6, () => kumi());
  for (const [index, patch] of [
    [8, { args: { target: "Maple Tree" } }], [8, { args: { x: -495, y: 313 } }],
    [9, { args: { target: "Fire" } }], [9, { name: "give" }], [9, { recipe: null }],
    [8, { world: rows[8].world!.replace("Hands: Small Curved Shaft", "Hands: Thread") }],
    [9, { world: rows[9].world!.replace("Hands: empty", "Hands: Short Shaft") }],
    [9, { world: rows[9].world!.replace("11 of 17", "4 of 17") }],
    [9, { world: rows[9].world!.replace("(-495, 313)", "(-497, 313)") }],
    [8, step("use", "You made a Small Curved Shaft.", "Small Curved Shaft")],
  ] as [number, Partial<TraceTurn>][]) {
    const changed = structuredClone(rows);
    Object.assign(changed[index], patch);
    assert.equal(detect(changed), null, JSON.stringify(patch));
  }
  const unlocated = laps(6, () => kumi(false));
  unlocated[9].world = unlocated[9].world!.replace("(-495, 313)", "(-498, 313)");
  assert.equal(detect(unlocated), null);
});

// West 71. Walking to the second item leaves no room to drop on its tile.
const kiki = () => [
  step("use", "You picked up the Clay.", "Clay", { target: "Clay" }),
  step("go", "You walked 1 tile to the Reed Bundle at (-492, 282).", "Clay", { target: "Reed Bundle" }),
  step("drop", "You put the Clay down at (-493, 282).", "empty"),
  step("use", "You picked up the Reed Bundle.", "Reed Bundle", { target: "Reed Bundle" }),
  step("go", "You walked 1 tile to the Clay at (-493, 282).", "Reed Bundle", { target: "Clay" }),
  step("drop", "You put the Reed Bundle down at (-492, 282).", "empty"),
];
const carriedPair = () => [...kiki().slice(-2), ...laps(4, kiki)];

// West 75. Only the actual landing tile confirms a return after a failed delivery.
const taken = " The place you named was taken, so it went on the nearest empty tile.";
const nola = () => [
  step("go", "You walked 1 tile to the Small Curved Branch at (-539, 317).", "empty", { target: "Small Curved Branch" }),
  step("use", "You picked up the Small Curved Branch.", "Small Curved Branch", { target: "Small Curved Branch" }),
  step("go", "You walked 1 tile to the Pine Wall. You are next to it, at (-538, 317).", "Small Curved Branch", { target: "Pine Wall" }),
  step("drop", "You put the Small Curved Branch down at (-539, 317)." + taken, "empty", { target: "Pine Wall" }),
];

test("Kiki needs four complete laps plus a witnessed arrival for the very first pickup", () => {
  assert.equal(detect(laps(4, kiki)), null);
  const rows = carriedPair();
  assert.equal(detect(rows.slice(1)), null);
  assert.equal(detect(rows.slice(0, -1)), null);
  const loop = detect(rows)!;
  assert.deepEqual(loop, { key: loop.key, passes: 4, turns: 24, items: ["Clay", "Reed Bundle"] });
  assert.equal(detect([...rows, ...kiki().slice(0, 3)])?.key, loop.key);
  assert.equal(detect([...rows, ...kiki()])?.passes, 5);
  assert.equal(show(rows).hidden.size, 0);
});

test("Nola's occupied target only counts after the branch itself lands back on its pickup tile four times", () => {
  const rows = laps(4, nola);
  const moved = step("drop", "You put the Small Curved Branch down at (-537, 317)." + taken, "empty", { target: "Pine Wall" });
  const prefix = [...nola().slice(0, -1), moved];
  assert.equal(detect(laps(5, () => prefix)), null);
  assert.equal(detect([...prefix, ...laps(3, nola)]), null);
  const loop = detect([...prefix, ...rows])!;
  assert.deepEqual(loop, { key: loop.key, passes: 4, turns: 16, items: ["Small Curved Branch"] });
  assert.equal(detect([...rows, ...prefix]), null);
  assert.equal(detect([...rows, nola()[0]]), null);
  assert.equal(show(rows).hidden.size, 0);
  for (const line of [
    "You put the Small Curved Branch down at (-539, 317).",
    "You tried to put the Small Curved Branch down at (-539, 317). Your hands are now empty.",
    "You walked 1 tile and put the Small Curved Branch down at (-539, 317)." + taken,
    "You put the Small Curved Branch into the Basket at (-539, 317).",
  ]) {
    const changed = [...nola().slice(0, 3), step("drop", line, "empty", { target: "Pine Wall" })];
    assert.equal(detect(laps(5, () => changed)), null, line);
  }
});

test("carried returns require consistent receipts, targets, hands and safe conditions throughout", () => {
  for (const rows of [carriedPair(), laps(4, nola)]) {
    for (const row of rows) notice(row, "Wheat Seed Head at (-541, 316) gone within 86 turns, possibly sooner.");
    assert.equal(detect(rows)?.passes, 4);
    for (let i = 0; i < rows.length; i++) {
      const original = rows[i];
      const changed = (edit: Partial<TraceTurn>) => {
        const turns = rows.slice();
        turns[i] = { ...original, ...edit };
        assert.equal(detect(turns), null, "turn " + i);
      };
      changed({ args: { ...original.args, x: 4, y: 25 } });
      changed({ args: { target: "Somewhere else" } });
      changed({ world: original.world!.replace(/Hands: [^.]+/, "Hands: Stone") });
      changed({ world: original.world!.replace("11 of 17", "5 of 20") });
      changed({ world: "Partial feedback.\n\nHands: empty. Food: 11 of 17." });
      changed({ recipe: null });
    }
    for (const alert of [
      "Your baby is crying.", "You are bleeding.", "Someone changed the tile before you acted.",
      "Meanwhile: WILLOW gave you a Basket.", "Ember Leaf in your hands becomes Leaf in 4 turns.",
      'Meanwhile: WILLOW said "F", beside you.',
      rows.length === 16 ? "Meanwhile: HANA tried a Yew Branch on a Pine Wall beside you, and nothing happened."
        : "Meanwhile: HANA picked up a Reed Bundle beside you.",
      rows.length === 16 ? "Fire at (-539, 317) becomes Hot Coals in 4 turns." : "Clay at (-492, 282) gone in 4 turns.",
    ]) {
      const turns = structuredClone(rows);
      notice(turns[0], alert);
      assert.equal(detect(turns), null, alert);
    }
    for (const insert of [
      step("use", "You made an Adobe.", "Adobe"),
      step("say", 'You said "I HAVE IT".', "empty"),
      step("eat", "You ate a Wild Onion (edible).", "empty"),
      step("go", "You walked 1 tile to where MIRA was, at (-539, 317).", "empty"),
    ]) assert.equal(detect([...rows.slice(0, 8), insert, ...rows.slice(8)]), null);
  }
});

test("neither type of carried return can trigger retirement, even after two saved recoveries", () => {
  for (const rows of [carriedPair(), laps(4, nola)]) {
    const { key, turns } = detect(rows)!;
    const first = recordRecovery(undefined, key, 100, turns);
    const second = recordRecovery(first, key, 101 + turns, turns);
    const restored = readLoopRecord(JSON.parse(JSON.stringify(second)), second.at);
    assert.equal(restored?.recoveries, 2);
    assert.equal(planRecovery(restored, key, second.at + 1 + turns, turns), "reflect");
  }
});

// West 70. Ella walks onto her last drop. Hana stands between the items,
// sees both on a failed lookup and reaches for each in turn.
function pineRoute(walked: boolean, legacy = false) {
  const shaft = "Long Straight Shaft", needles = "Pine Needles", joined = "Shaft with Pine Needles";
  const xs = walked ? [-508, -509] : [-483, -485], y = walked ? 304 : 288;
  const put = (x: number) => step("drop", "You put the Pine Needles down at (" + x + ", " + y + ").", "empty");
  const rows = [put(xs[0])];
  for (let leg = 0; leg < 8; leg++) {
    const x = xs[leg % 2];
    if (!walked) {
      const nearby = leg % 2 ? "Pine Needles 1 west, Long Straight Shaft 1 east" : "Long Straight Shaft 1 west, Pine Needles 1 east";
      rows.push(step("use", 'Nothing happened: you see nothing called "Shaft with Pine Needles" here; close by: Stone here, ' +
        nearby + ", Maple Tree 2 south-east.", "empty", { target: joined }));
    }
    rows.push(step("use", "You picked up the Long Straight Shaft.", shaft, { target: shaft }));
    if (walked) rows.push(step("go", legacy ? "You walked 1 tile." : `You walked 1 tile to (${x}, ${y}).`, shaft, { x, y }));
    rows.push(step("use", "You used the Long Straight Shaft on the Pine Needles. The Pine Needles became a Shaft with Pine Needles, and the Long Straight Shaft was used up.", "empty", { target: needles }),
      step("use", "You took a Pine Needles from the Shaft with Pine Needles. It is now a Long Straight Shaft.", needles, { target: joined }),
      put(xs[1 - leg % 2]));
  }
  return rows;
}

test("one-tile assembly walks keep legacy support but must agree with recorded destinations", () => {
  const rows = pineRoute(true);
  assert.ok(detect(rows));
  assert.deepEqual(detect(pineRoute(true, true)), detect(rows));
  rows[2].world = rows[2].world!.replace("(-508, 304)", "(-508, 303)");
  assert.equal(detect(rows), null);
});

test("assembly immediately undone at two verified sites only prompts reflection after four full returns", () => {
  for (const walked of [true, false]) {
    const rows = pineRoute(walked);
    assert.equal(detect(rows.slice(1)), null); // missing the original verified site
    assert.equal(detect(rows.slice(0, -5)), null); // only seven legs
    assert.equal(detect(rows.slice(0, -1)), null);
    const loop = detect(rows)!;
    assert.deepEqual(loop, { key: loop.key, turns: 40, passes: 4, items: ["Long Straight Shaft", "Pine Needles"] });
    assert.equal(loopRecap(loop.items, loop.passes, loop.turns, loop.key),
      "Over the last 40 actions, you combined a Long Straight Shaft and Pine Needles 8 times and immediately separated them each time. Both materials ended up back where they started.");
    const twice = recordRecovery(recordRecovery(undefined, loop.key, 100, 40), loop.key, 141, 40);
    assert.equal(planRecovery(twice, loop.key, 182, 40), "reflect");
    assert.equal(detect([...rows, ...pineRoute(walked).slice(1, 6)])?.key, loop.key);
    assert.equal(show(rows).hidden.size, 0);
  }
});

test("making progress, moving the materials, missing sightings and outside work veto an assembly reset", () => {
  for (const walked of [true, false]) {
    const rows = pineRoute(walked);
    const breaks = (i: number, edit: Partial<TraceTurn>) => {
      const changed = rows.slice();
      changed[i] = { ...changed[i], ...edit };
      assert.equal(detect(changed), null);
    };
    breaks(4, step("use", "You used the Sharp Stone on the Shaft with Pine Needles. It became a Pine Panel.", "Sharp Stone"));
    breaks(5, step("drop", "You put the Pine Needles down at (-506, 305).", "empty"));
    breaks(3, { world: rows[3].world!.replace("Hands: empty", "Hands: Pine Needles") });
    breaks(3, { args: { target: "Pine Panel" } });
    breaks(3, { recipe: null });
    if (walked) {
      breaks(2, { args: { x: -509, y: 304 } });
      breaks(2, { world: rows[2].world!.replace("1 tile to (-508, 304).", "toward the target and stopped.") });
    } else {
      breaks(1, { world: rows[1].world!.replace("1 west", "1 east") });
      breaks(1, { world: rows[1].world!.replace("Pine Needles 1 east", "a Maple Tree 1 east") });
    }
    for (const alert of ["Meanwhile: LUNA took a Long Straight Shaft.", "You are hungry.", "Your baby is crying.",
      "Meanwhile: SAKURA gave you a Pine Needles.", "Pine Needles at (-503, 285) gone in 4 turns."]) {
      const changed = structuredClone(rows);
      notice(changed[14], alert);
      assert.equal(detect(changed), null, alert);
    }
    assert.equal(detect([...rows.slice(0, 19), step("give", "You gave the Pine Needles to HANA.", "empty"),
      ...rows.slice(19)]), null);
  }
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

test("only sustained, failed coordinate attempts with unchanged intent merit a fresh reflection", () => {
  const sequence = () => Array.from({length: 16}, (_, y) =>
    ({ ...step("use", `You walked 1 tile to (-493, ${y}). Nothing happened: the tile at (-493, ${y+1}) is empty.`,
       "Leaf", {x: -493, y: y+1}), thought: "Let me get the leaf!" }));
  const loop = detect(sequence())!;
  assert.equal(loop.turns, 16);
  assert.equal(planRecovery({key: loop.key, at: 40, recoveries: 2}, loop.key, 57, 16), "reflect");
  assert.doesNotMatch(loopRecap(loop.items, loop.passes, loop.turns, loop.key), /leaf|picked up/i);
  assert.equal(detect(sequence().slice(1)), null);
  for (const change of [
    (rows: TraceTurn[]) => { rows[6].world = "You picked up the Leaf."; },
    (rows: TraceTurn[]) => { rows[5].world = null; },
    (rows: TraceTurn[]) => { rows[8].world = "You used the Sharp Stone on the Clay."; },
    (rows: TraceTurn[]) => { rows[9].thought = "Let's work on something else."; },
    (rows: TraceTurn[]) => { rows[6].recipe = null; },
    (rows: TraceTurn[]) => { rows.forEach(t => { t.thought = ""; }); },
    (rows: TraceTurn[]) => { rows.forEach(t => { t.args = { x: 2, y: 2 }; }); },
    (rows: TraceTurn[]) => { rows.forEach((t, n) => { t.thought = "Let me try test " + n; }); },
    (rows: TraceTurn[]) => { rows.forEach(t => { t.args = { target: "Leaf" }; }); },
    (rows: TraceTurn[]) => { rows[15].world += "\nYour play was interrupted."; },
  ]) {
    const rows = sequence();
    change(rows);
    assert.equal(detect(rows), null);
  }
});

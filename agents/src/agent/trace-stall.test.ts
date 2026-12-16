import assert from "node:assert/strict";
import { test } from "node:test";
import type { TraceTurn } from "./trace.ts";
import { traceMaterialLoop, traceStall } from "./trace-stall.ts";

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

test("two laps of exact inverse swaps must exchange both objects on the same actual tile", () => {
  const swap = (put: string, took: string, x = -325) => ({
    ...step("drop", `You put the ${put} down at (${x}, 463) and picked up the ${took} that was lying there.`),
    args: { x: -325, y: 463 },
  });
  const a = swap("Adobe", "Letter Stock"), b = swap("Letter Stock", "Adobe");
  assert.equal(traceStall([a, b, a], ""), 0);
  assert.equal(traceStall([a, b, a, { ...b, world: null }], b.world!), 2);
  assert.equal(twice(b, a), 2);
  assert.equal(twice(a, look, b), 3);
  assert.equal(twice(a, a), 0);
  assert.equal(twice(a, swap("Letter Stock", "Adobe", -324)), 0);
  assert.equal(twice(a, swap("Letter Stock", "Stone")), 0);
  assert.equal(twice(a, step("drop", "You put the Letter Stock down at (-325, 463).")), 0);
  assert.equal(twice(swap("Adobe", "nothing"), swap("nothing", "Adobe")), 0);
  assert.equal(twice(swap("Adobe", "Adobe")), 0);
  assert.equal(twice({ ...a, name: "use" }, b), 0);
});

test("named swaps respect visible timers on the actual tile and urgent observations", () => {
  const a = step("drop", "You put the Stone down at (1, -2) and picked up the Leaf that was lying there.", "Leaf");
  const b = step("drop", "You put the Leaf down at (1, -2) and picked up the Stone that was lying there.", "Stone");
  const detect = (note: string) => traceStall([
    { ...a, world: "You walked 1 tile and " + a.world!.slice(4) }, b, a, { ...b, world: null },
  ], b.world + "\n" + note);
  assert.equal(detect("A thing at (2, -2) may disappear soon."), 2);
  assert.equal(detect("A thing at (1, -2) may disappear soon."), 0);
  assert.equal(detect("Ember Leaf in your hands gone within 1 turn."), 0);
  assert.equal(detect("Your baby is crying with hunger."), 0);
  assert.equal(detect("You are very hungry."), 0);
});

const withHands = (t: TraceTurn, hands = "empty"): TraceTurn => ({
  ...t, world: `${t.world}\nHands: ${hands}. Food: 10 of 20. Heat: cold.`,
});
const pile = [
  step("go", "You walked 4 tiles to the Flint Chips (1/3 left) at (-279, 458).", "Flint Chips"),
  { ...step("use", "You used the Flint Chip on the Flint Chips (1/3 left). The Flint Chip was used up."), args: { target: "Flint Chips", x: -279, y: 458 } },
  { ...step("use", "You took a Flint Chip from the Flint Chips (2/3 left)."), args: { target: "Flint Chip", x: -279, y: 458 } },
  step("go", "You walked 4 tiles to the Big Hard Rock at (-277, 454).", "Big Hard Rock"),
  { ...step("use", "Nothing happened: a Flint Chip does nothing on a Big Hard Rock."), args: { target: "Big Hard Rock", x: -277, y: 454 } },
].map((t, i) => withHands(t, i === 1 ? "empty" : "Flint Chip"));
const thrice = (lap: TraceTurn[]) => traceStall([...lap, ...lap, ...lap].map(t => t.world?.includes("Hands: ") ? t : withHands(t)), "");

test("unrecognized uses require three full matched laps including a failed interaction", () => {
  assert.equal(twice(...pile), 0);
  assert.equal(traceStall([...pile, ...pile, ...pile.slice(0, -1)], ""), 0);
  const turns = [...pile, ...pile, ...pile.slice(0, -1), { ...pile.at(-1)!, world: null }];
  const draft = pile.at(-1)!.world!;
  assert.equal(traceStall(turns, draft), 5);
  assert.equal(traceStall(turns, draft.replace("Hands:", "Your baby is crying with hunger.\nHands:")), 0);
  assert.equal(traceStall(turns, draft.replace("Hands:", "A thing at (-279, 458) may disappear soon.\nHands:")), 0);
  assert.equal(thrice([...pile, look, walk, look]), 8);
  assert.equal(thrice([...pile, walk, look, walk, walk]), 9);
  assert.equal(thrice(pile.slice(0, -1)), 0);
  assert.equal(thrice([...pile.slice(0, -1), step("go", "Nothing happened: the way is blocked.")]), 0);
});

test("the fallback preserves use results, exact calls, care and trade boundaries", () => {
  const put = pile[1]!;
  const changed = { ...put, world: put.world!.replace("1/3", "2/3") };
  assert.equal(traceStall([...pile, ...pile, pile[0]!, changed, ...pile.slice(2)], ""), 0);
  assert.equal(traceStall([...pile, ...pile, pile[0]!, { ...put, args: { x: -278, y: 458 } }, ...pile.slice(2)], ""), 0);
  const harvest = step("use", "You used the Sharp Stone on the Flint. It became a Flint Chips.", "Flint");
  assert.equal(twice(fail, harvest), 0);
  assert.equal(thrice([walk, harvest]), 0);
  for (const name of ["give", "say", "pick_up_baby", "eat", "recall"]) {
    assert.equal(thrice([...pile, step(name, "Done.")]), 0);
  }
});

test("repeated failed attempts can vary walking distance and placement without hiding a changed use", () => {
  const lap = (n: number, end = fail) => [
    step("use", "You picked up the Leaf.", "Maple Tree"),
    step("go", `You walked ${n} tiles.`, "-287, 465"),
    end,
    step("drop", `You put the Leaf down at (-287, ${n}).`),
  ].map(t => withHands(t, t.name === "drop" ? "empty" : "Leaf"));
  const retry = step("use", "Nothing happened: a Leaf does nothing on a Maple Tree.", "Maple Tree");
  const first = [...lap(2, retry), ...lap(3, retry)];
  const last = lap(4, retry);
  assert.equal(traceStall(first, ""), 0);
  assert.equal(traceStall([...first, ...last], ""), 4);
  assert.equal(traceStall([...first, ...lap(4, { ...retry, world: "Nothing happened: the tile changed." })], ""), 0);
  assert.equal(traceStall([...first, ...lap(4, { ...retry, world: "You took a Leaf from the Maple Tree." })], ""), 0);
  assert.equal(traceStall([...first, ...lap(4, fail)], ""), 0);
  assert.equal(traceStall([...first, ...last], "You gave birth to a baby."), 0);
});

test("a new item in hand after a concurrent placement breaks the failed loop", () => {
  const lap = (x: number, food: number) => [
    step("use", "You picked up the Leaf.\nHands: Leaf. Food: 10 of 20. Heat: cold.", "Maple Tree"),
    step("use", "Nothing happened: a Leaf does nothing on a Maple Tree.\nHands: Leaf. Food: 10 of 20. Heat: cold.", "Maple Tree"),
    step("drop", `You put the Leaf down at (${x}, 465).\nHands: empty. Food: ${food} of 20. Heat: cold.`),
  ];
  const turns = [...lap(-289, 11), ...lap(-288, 10), ...lap(-287, 9)];
  const last = turns.at(-1)!;
  const draft = last.world!;
  last.world = null;
  assert.equal(traceStall(turns, draft), 3);
  assert.equal(traceStall(turns, draft.replace("Hands: empty", "Hands: Straight Branch")), 0);
});

test("third-lap comparison crosses changing look and swap locations but stops at period twelve", () => {
  const lap = (x: number) => [
    withHands(step("go", `You walked 1 tile to the Thread at (${x}, 436).`, "Thread"), "Milkweed Seed"),
    withHands(step("drop", `You put the Milkweed Seed down at (${x}, 436) and picked up the Thread that was lying there.`, "Thread"), "Thread"),
    withHands(step("look", `You are at (${x}, 436) on grassland.`), "Thread"),
    withHands(step("go", "You walked 1 tile to the Milkweed Stalk at (-278, 437).", "Milkweed Stalk"), "Thread"),
    withHands(step("drop", "You put the Thread down at (-278, 437) and picked up the Milkweed Stalk that was lying there.", "Milkweed Stalk"), "Milkweed Stalk"),
    withHands(step("use", "Nothing happened: no Milkweed Stalk is in view on the ground.", "Milkweed Stalk"), "Milkweed Stalk"),
    withHands(step("go", "You are already at the Thread.", "Thread"), "Milkweed Stalk"),
    withHands(step("drop", "You put the Milkweed Stalk down at (-278, 437) and picked up the Thread that was lying there.", "Thread"), "Thread"),
    withHands(step("look", "You are at (-278, 437) on yellow prairie."), "Thread"),
    withHands(step("go", "You walked 1 tile to the Milkweed Debris at (-278, 438).", "Milkweed Debris"), "Thread"),
    withHands(step("drop", `You put the Thread down at (${x + 1}, 436).`, "Milkweed Debris")),
    withHands(step("use", "You picked up the Milkweed Seed.", "Milkweed Debris"), "Milkweed Seed"),
  ];
  const turns = [...lap(-279), ...lap(-278), ...lap(-277)];
  assert.equal(traceStall(turns, ""), 12);
  assert.equal(traceStall(turns.slice(1), ""), 0);
  assert.equal(traceStall(turns, "Thread at (-278, 437) may disappear soon."), 0);
  assert.equal(thrice([...lap(1), look]), 0);
  const changed = [...turns];
  changed[1] = withHands(changed[1]!, "Milkweed Seed");
  assert.equal(traceStall(changed, ""), 0);
  changed[1] = step("drop", "You put the Milkweed Seed down at (1, 0).", "Thread");
  assert.equal(traceStall(changed, ""), 0);
  const longer = [fail, ...Array.from({ length: 8 }, (_, i) => step("go", `You walked ${i + 1} tiles.`))];
  assert.equal(twice(...longer.slice(0, 8)), 8);
  assert.equal(twice(...longer), 0);
});

function cycle(names: string[], x = -324) {
  return names.map((before, i) => {
    const after = names[(i + 1) % names.length], next = names[(i + 2) % names.length];
    return withHands(step("use", `You used the Stone on the ${before}. It became a ${after}.\nPossible uses nearby:\nUse Stone on ${after} at (${x}, 439): it becomes ${next}.`, before), "Stone");
  });
}

test("a closed chain needs two exact laps at one visible tile with the original tool", () => {
  const lap = cycle(["A", "B", "C"]), turns = [...lap, ...lap];
  assert.equal(traceStall(turns.slice(1), ""), 0);
  const last = turns.at(-1)!;
  assert.equal(traceStall([...turns.slice(0, -1), { ...last, world: null }], last.world!), 3);
  assert.equal(twice(...cycle(["A", "B"])), 2);
  assert.equal(twice(...cycle(["A", "B", "C", "D", "E", "F", "G", "H"])), 8);
  assert.equal(twice(...cycle(["A", "B", "C", "D", "E", "F", "G", "H", "I"])), 0);
  assert.equal(twice(...cycle(["A"])), 0);
  assert.equal(twice(...lap.slice(0, -1)), 0);
  assert.equal(twice(lap[0]!, lap[2]!, lap[1]!), 0);
  assert.equal(twice(...lap, walk), 0);
  assert.equal(traceStall([...lap, ...cycle(["A", "B", "C"], -325)], ""), 0);
  assert.equal(traceStall(turns, "An item at (-324, 439) may disappear soon."), 0);
  assert.equal(traceStall(turns, "You are very hungry."), 0);
  assert.equal(traceStall(turns, "Your baby is crying with hunger."), 0);
  const first = lap[0]!;
  const change = (from: string, to: string) => ({ ...first, world: first.world!.replace(from, to) });
  for (const invalid of [
    change("Hands: Stone", "Hands: Sharp Stone"),
    change("Hands: Stone", "Something else"),
    change("B at", "C at"),
    change("(-324, 439)", "(-322, 439)"),
    change("It became a B.", "It became a C."),
    { ...first, args: { x: -322, y: 439 } },
    { ...first, recipe: null },
  ]) {
    assert.equal(twice(invalid, ...lap.slice(1)), 0);
    assert.equal(traceStall([invalid, ...turns.slice(1)], ""), 0);
  }
  assert.equal(traceStall([{ ...first, args: { x: -324, y: 439 } }, ...turns.slice(1)], ""), 0);
});

function assembly(x: number, item = "Small Curved Shaft", base = item, pile = "Two Curved Shafts") {
  const make = `\nPossible uses nearby:\nUse ${item} on ${base} at (${x}, 451): uses up ${item}, it becomes ${pile}.`;
  const take = `\nPossible uses nearby:\nUse bare hands on ${pile} at (${x}, 451): get ${item}, it becomes ${base}.`;
  const use = (target: string, result: string) => ({ ...step("use", result), args: { target, x, y: 451 } });
  return [
    withHands(step("go", `You walked 2 tiles to ELLA at (${x}, 451).` + make, "ELLA"), item),
    withHands(use(base, `You used the ${item} on the ${base}. The ${base} became a ${pile}, and the ${item} was used up.` + take)),
    withHands(use(pile, `You took a ${item} from the ${pile}. It is now a ${base}.` + make), item),
  ];
}

test("three walk, join and undo laps can change tiles between complete pairs", () => {
  const turns = [...assembly(-297), ...assembly(-295), ...assembly(-316)];
  const last = turns.at(-1)!;
  assert.equal(traceStall(turns.slice(0, 6), ""), 0);
  assert.equal(traceStall(turns.slice(0, 8), ""), 0);
  assert.equal(traceStall([...turns.slice(0, -1), { ...last, world: null }], last.world!), 3);
  const other = [1, 2, 3].flatMap(x => assembly(x, "Ring", "Post", "Joined Post"));
  other.splice(3, 0, withHands(walk, "Ring"));
  assert.equal(traceStall(other, ""), 3);
  other.splice(-3, 0, withHands(walk, "Ring"));
  assert.equal(traceStall(other, ""), 4);
});

test("a changing walk cannot erase a handoff, timer, other work, or uncertain reversal", () => {
  const turns = [...assembly(-297), ...assembly(-295), ...assembly(-316)];
  const changed = (i: number, from: string, to: string) => {
    const t = turns[i]!;
    assert.ok(t.world!.includes(from));
    return { ...t, world: t.world!.replace(from, to) };
  };
  const middle = turns[4]!;
  for (const invalid of [
    { ...middle, args: { ...middle.args, x: -296 } },
    changed(4, "(-295, 451)", "(-296, 451)"),
    changed(4, "Hands: empty", "Hands: Leaf"),
    changed(4, "Small Curved Shaft was used up", "Leaf was used up"),
    changed(4, "Use bare hands", "Use Thread"),
    ...["Meanwhile: Your baby is crying with hunger.", 'Meanwhile: ADA said "HERE".',
        "Meanwhile: ADA took a Small Curved Shaft.", "Someone put a Stone next to you.",
        "A thing at (-295, 451) may disappear soon."].map(note => changed(4, "Hands:", note + "\nHands:")),
  ]) assert.equal(traceStall([...turns.slice(0, 4), invalid, ...turns.slice(5)], ""), 0);
  for (const name of ["think", "say", "give", "eat", "pick_up_baby", "use", "drop", "look"])
    assert.equal(traceStall([...turns.slice(0, 3), step(name, "Done."), ...turns.slice(3)], ""), 0);
  for (const [i, from, to] of [[3, "Hands: Small Curved Shaft", "Hands: empty"], [3, "(-295, 451):", "(-296, 451):"],
      [5, "(-295, 451):", "(-296, 451):"], [5, "It is now a Small Curved Shaft.", "It is now a Stick."]] as const)
    assert.equal(traceStall([...turns.slice(0, i), changed(i, from, to), ...turns.slice(i + 1)], ""), 0);
});

test("only three exact walk, repeated speech and refusal laps can cross a speech boundary", () => {
  const said = { ...step("say", 'You said "MAY I BORROW IT" again.'), args: { text: "May I borrow it" } };
  const lap = [walk, said, step("go", "You walked 2 tiles to (-295, 469).", "(-295, 469)"), fail].map(t => withHands(t));
  const all = [...lap, ...lap, ...lap];
  const last = all.at(-1)!;
  assert.equal(twice(...lap), 0);
  assert.equal(traceStall(all.slice(1), ""), 0);
  assert.equal(traceStall([...all.slice(0, -1), { ...last, world: null }], last.world!), 4);
  assert.equal(thrice([said, fail]), 0);
  assert.equal(thrice([said, walk]), 0);
  assert.equal(thrice([said, walk, fail, said]), 0);
  assert.equal(thrice([said, walk, fail, take, put]), 0);
  assert.equal(thrice([said, walk, fail, step("think", "Done.")]), 0);
  for (const text of ["F", "Feed baby", "I am hungry"]) {
    assert.equal(thrice([walk, { ...said, args: { text }, world: `You said "${text.toUpperCase()}" again.` }, fail]), 0);
  }
  for (const result of ['You said "MAY I BORROW IT".', 'You said "OTHER" again.', 'You said "MAY I BORROW IT" again. This named Ada.']) {
    assert.equal(thrice([walk, { ...said, world: result }, fail]), 0);
  }
  for (const note of ['Meanwhile: Ada said "YES".', 'You gave birth to a baby.', 'You are getting hungry.']) {
    const first = lap[0]!;
    assert.equal(traceStall([{ ...first, world: first.world!.replace("Hands:", note + "\nHands:") }, ...all.slice(1)], ""), 0);
  }
  assert.equal(traceStall([withHands(walk, "Stone"), ...all.slice(1)], ""), 0);
  assert.equal(traceStall([withHands({ ...walk, world: "You walked 2 tiles to (-296, 471)." }), ...all.slice(1)], ""), 0);
  assert.equal(traceStall([lap[0]!, withHands({ ...said, args: { text: "MAY I BORROW IT" } }), ...all.slice(2)], ""), 0);
});

const lapsOf = (lap: TraceTurn[], n: number) => Array.from({ length: n }, () => lap).flat();
function material(turns: TraceTurn[], news = "") {
  const last = turns.at(-1)!;
  return traceMaterialLoop([...turns.slice(0, -1), { ...last, world: null }], last.world!.replace("Hands:", news + "\nHands:"));
}

test("closed material changes can include walks, surveys, and a change in the tool itself", () => {
  const soil = [
    withHands(walk, "Basket"), withHands(look, "Basket"),
    withHands(step("use", "You used the Basket on the Fertile Soil Deposit. The Fertile Soil Deposit became a Fertile Soil Pit, and you now hold a Basket of Soil.", "Fertile Soil Deposit"), "Basket of Soil"),
    withHands(step("use", "You used the Basket of Soil on the Fertile Soil Pit. The Fertile Soil Pit became a Fertile Soil Deposit, and you now hold a Basket.", "Fertile Soil Pit"), "Basket"),
  ];
  assert.equal(material(lapsOf(soil, 2)), null);
  const mark = material(lapsOf(soil, 3));
  assert.equal(mark?.period, 4);
  assert.equal(mark?.laps, 3);
  assert.match(mark!.note, /Fertile Soil Deposit → Fertile Soil Pit → Fertile Soil Deposit/);
  const different = [...soil.slice(0, -1), { ...soil.at(-1)!, world: soil.at(-1)!.world!.replace("became a Fertile Soil Deposit", "became a Garden") }];
  assert.equal(material(lapsOf(different, 4)), null);
  const mismatch = [...soil.slice(0, -1), { ...soil.at(-1)!, world: soil.at(-1)!.world!.replace("Hands: Basket", "Hands: Basket of Soil") }];
  assert.equal(material(lapsOf(mismatch, 4)), null);
  assert.equal(material([...soil, ...soil, ...different]), null);
  assert.equal(material(lapsOf([soil[0], soil[2]], 6)), null);
});

test("changing drop tiles do not hide repeated disassembly and reassembly during hunger", () => {
  const lap = (x: number) => [
    withHands(step("use", "You took a Short Shaft from the Bow Drill Bow with Removed Shaft. It is now a Bow Drill Bow.", "Bow Drill Bow with Removed Shaft"), "Short Shaft"),
    withHands(step("use", "You used the Short Shaft on the Bow Drill Bow. The Bow Drill Bow became a Fire Bow Drill, and the Short Shaft was used up.", "Bow Drill Bow")),
    withHands(step("use", "You picked up the Fire Bow Drill.", "Fire Bow Drill"), "Fire Bow Drill"),
    withHands(step("drop", `You put the Fire Bow Drill down at (${x}, 453) and picked up the Flint Chip that was lying there.`, "Flint Chip"), "Flint Chip"),
    withHands(step("use", "You used the Flint Chip on the Fire Bow Drill. It became a Bow Drill Bow with Removed Shaft.", "Fire Bow Drill"), "Flint Chip"),
    withHands(step("use", "Nothing happened: a Flint Chip does nothing on a Bow Drill Bow with Removed Shaft.", "Bow Drill Bow with Removed Shaft"), "Flint Chip"),
    withHands(step("drop", `You put the Flint Chip down at (${x + 1}, 453).`)),
  ];
  const two = [...lap(-447), ...lap(-446)];
  assert.equal(material(two), null);
  assert.deepEqual(material(two, "You are starving. Use eat with no target now."), { period: 7, laps: 2, note: "" });
  const three = [...two, ...lap(-445)];
  assert.match(material(three)!.note, /Bow Drill Bow → Fire Bow Drill/);
  for (const warning of [
    "Your baby is crying with hunger.", "You gave birth to a baby.", "Ada is crying for food, nearby.",
    "Ada is hungry, nearby.", "Flint Chip in your hands gone within 3 turns.",
    "Fire Bow Drill at (10, 15) may disappear soon.", "A thing at (-445, 453) gone in about 2 turns.",
  ]) assert.equal(material(three, warning), null);
  for (const name of ["eat", "give", "say", "pick_up_baby", "recall", "wait", "set_goal"])
    assert.equal(material([...two, withHands(step(name, "Done.")), ...lap(-445)]), null);
  assert.equal(material([...three, withHands(step("think", "You thought for six turns."))]), null);
});

test("persistent collection feedback distinguishes temporary items from deliveries or useful handling", () => {
  const lap = (x: number) => [
    withHands(step("use", "You walked 1 tile and picked up the Leaf.\nLeaf in your hands gone in about 50 turns.", "Maple Tree"), "Leaf"),
    withHands(step("drop", `You walked 2 tiles to (0, 0) and put the Leaf down at (${x}, 0).`)),
  ];
  const four = [1, 2, 3, 4].flatMap(lap);
  assert.equal(material(four.slice(1)), null);
  assert.equal(material(four)?.laps, 4);
  assert.match(material(four)!.note, /putting down is Leaf/);
  assert.match(material([...four, ...lap(5)])!.note, /different result/);
  const [get, put] = lap(1);
  for (const alternative of [
    [{ ...get, world: get.world!.replace("Leaf in your hands gone in about 50 turns.", "") }, put],
    [{ ...get, args: { target: "Leaf" } }, put],
    [get, { ...put, args: { target: "ADA" } }],
    [get, { ...put, args: { x: 1, y: 0 } }],
    [get, withHands(walk, "Leaf"), put],
    [get, withHands(step("use", "You put the Leaf into the Basket.", "Basket"))],
    [get, { ...put, recipe: null }],
  ]) assert.equal(material(lapsOf(alternative, 5)), null);
});

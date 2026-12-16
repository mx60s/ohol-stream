import test from "node:test";
import assert from "node:assert/strict";
import { callText, emptyTrace, traceMessages, type TraceTurn } from "./trace.ts";

const use = (target = "Leaf", thought = "I need the leaf."): TraceTurn => ({
  name: "use", args: { target }, thought, world: "You picked it up.", snap: "earlier view",
});
const a = use(), b = use("Stone", "I need the stone.");
const lap = [a, { ...a, name: "look", args: {} }, b];
const repeat = (steps: TraceTurn[], n = 3) => Array.from({ length: n }, () => steps).flat();
const render = (turns: TraceTurn[], compactLaps = true, draft = "Now.", toolResponse = true) =>
  traceMessages("rules", { ...emptyTrace(), opening: "first view", turns }, draft, { toolResponse, compactLaps });

function expectOnly(turns: TraceTurn[], omit: number[], draft = "Now.") {
  for (const wrapped of [true, false]) {
    const expected = render(turns, false, draft, wrapped);
    for (const i of omit) expected[2 + 2 * i]!.content = callText({ ...turns[i]!, thought: "" });
    assert.deepEqual(render(turns, true, draft, wrapped), expected);
  }
}

test("repeating tools may carry fresh thoughts, dialogue, recipes and changing results", () => {
  const say = { ...a, name: "say", args: { text: "Over here." }, thought: "I want to tell her." };
  const recall = { ...a, name: "recall", args: { topic: "Kindling" }, thought: "I will look it up.",
    recipe: { title: "Kindling", steps: ["one", "two"] } };
  const go = { ...a, name: "go" }, drop = { ...b, name: "drop", args: {} };
  const turns: TraceTurn[] = repeat([a, say, recall, go, drop]).map((t, i) => ({
    ...t, world: i === 14 ? null : "Result " + i + '\nMeanwhile: Ada said "Hello."\nTimer ' + (20 - i),
  }));
  turns[5]!.thought = "A new idea.";
  turns[8]!.thought += " ";
  turns[13]!.thought = turns[8]!.thought;
  const copy = structuredClone(turns);
  expectOnly(turns, [9,10,13,14], 'Meanwhile: Ro said "Come here."');
  assert.deepEqual(turns, copy);
});

test("identical calls in distinct lap slots keep their own first copy of every distinct thought", () => {
  const turns = repeat([a,b,a], 4).map(t => ({ ...t }));
  turns[2]!.thought = "A different approach.";
  turns[5]!.thought = "A different approach!";
  turns[6]!.thought = turns[2]!.thought;
  turns[8]!.thought = a.thought;
  turns[11]!.thought = turns[2]!.thought;
  expectOnly(turns, [3,4,7,9,10,11]);
  expectOnly([...turns, use("elsewhere")], []);
  expectOnly([...turns, a], [3,4,7,9,10,11,12]);
});

test("only a suffix of at least nine calls, three complete laps, and period at most sixteen", () => {
  for (const n of [1,2,3,4,16,17]) {
    const pattern = Array.from({ length: n }, (_, i) => use(String(i)));
    const count = Math.max(9, 3 * n);
    const turns = repeat(pattern, 9).slice(0, count);
    expectOnly(turns.slice(1), []);
    expectOnly(turns, n > 16 ? [] : Array.from({ length: count - n }, (_, i) => i + n));
  }
  expectOnly(repeat([{ ...a, name: "look" }, { ...a, name: "go" }, { ...b, name: "drop" }]), []);
  const changed = repeat(lap);
  changed[4] = use("changed");
  expectOnly(changed, []);
  const xy = { ...a, args: { x: 4, y: 2 } };
  const yx = { ...a, args: { y: 2, x: 4 } };
  expectOnly([xy,b,a, yx,b,a, xy,b,a], [3,4,5,6,7,8]);
});

test("reflection, care, urgent turns and other action kinds are protected", () => {
  for (const name of ["think","pick_up_baby","give","eat","set_goal","wait","remember","emote"]) {
    expectOnly(repeat([a,b,{ ...a, name }]), []);
  }
  for (const text of ["You are thinking.", "Your baby is crying.", "You are very hungry.", "You are wounded."]) {
    expectOnly(repeat(lap), [], text);
    const earlier = repeat(lap);
    earlier[4] = { ...earlier[4]!, world: text };
    expectOnly(earlier, []);
  }
  expectOnly(repeat([use("my baby"),use("Stone", "I need to nurse her."),a]), [5,8]);
  expectOnly(repeat([a,b,{ ...a, args: { target: "Leaf", thought: "private" } }]), []);
});

test("clean windows, immutable history, no state shared across renders or other wire modes", () => {
  const tr = { ...emptyTrace(), opening: "first view", turns: repeat(lap), dropped: 40, cuts: 1 };
  const before = structuredClone(tr);
  const wire = { toolResponse: true, compactLaps: true };
  const out = traceMessages("rules", tr, "Now.", wire);
  assert.notDeepEqual(out, render(tr.turns, false));
  assert.deepEqual(tr, before);
  for (const extra of [{ thoughtArg: true }, { callsOnly: true }, { loopCompression: true }]) {
    assert.deepEqual(traceMessages("rules", tr, "Now.", { ...wire, ...extra }),
      traceMessages("rules", tr, "Now.", { toolResponse: true, ...extra }));
  }
  const shorter = { ...tr, turns: tr.turns.slice(1) };
  assert.deepEqual(traceMessages("rules", shorter, "Now.", { ...wire, compactThoughts: true }),
    render(shorter.turns, false));
  assert.deepEqual(traceMessages("rules", tr, "Now.", wire), out);
  assert.deepEqual(tr, before);
});

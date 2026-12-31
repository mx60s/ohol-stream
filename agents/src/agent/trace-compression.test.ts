import test from "node:test";
import assert from "node:assert/strict";
import { emptyTrace, traceMessages, type TraceTurn } from "./trace.ts";

const attempt = (target = "A", thought = "older", world: string | null = "Nothing happened: same reason."): TraceTurn =>
  ({ name: "use", args: { target }, thought, world, snap: null });
const render = (turns: TraceTurn[], loopCompression = true, draft = "now", toolResponse = true) =>
  traceMessages("rules", { ...emptyTrace(), opening: "start", turns }, draft, { toolResponse, loopCompression });
const last = attempt("A", "recent", null);
test("render only, including current draft, identical by default", () => {
  const turns = [attempt("A", "older", "Nothing happened: same reason.\nYou heard a cry."), last];
  const saved = structuredClone(turns);
  const draft = "Nothing happened: same reason.\nThe leaf is gone.";
  const base = render(turns, false, draft);
  assert.deepEqual(base, traceMessages("rules", { ...emptyTrace(), opening: "start", turns }, draft, { toolResponse: true }));
  const result = render(turns, true, draft);
  assert.equal(result.length, 4);
  assert.match(String(result[1]?.content), /start.*×2.*heard a cry/s);
  assert.deepEqual(result.slice(-2), base.slice(-2));
  assert.deepEqual(turns, saved);
  assert.equal(JSON.stringify(result).includes("older"), false);
});
test("pairs complete laps and retains earlier world events in order", () => {
  for (const size of [1, 2, 3]) {
    const lap = Array.from({ length: size }, (_, j) => attempt(String(j), "first", "Nothing happened: same reason.\nnews " + j));
    const turns = [attempt("Z"), ...lap, ...lap.map((a) => ({ ...a, thought: "newer" }))];
    const out = render(turns);
    assert.equal(out.length, 4 + 2 * size);
    assert.deepEqual(String(out[3]?.content).match(/news \d/g), lap.map((_, i) => "news " + i));
    assert.match(String(out[3]?.content), /^<tool_response>.*×2.*<\/tool_response>$/s);
    assert.deepEqual(out.slice(4), render(turns, false).slice(-2 * size));
    assert.deepEqual(render([...turns, ...lap]).slice(0, out.length), out);
  }
});
test("never fold changed receipts, recipes, actions, targets or repeated productive work", () => {
  const a = attempt();
  for (const pair of [[a, attempt("B")], [a, { ...a, name: "drop" }], [a, { ...a, recipe: null }],
    [a, attempt("A", "", "Nothing happened: another reason.")], [a, last],
    ...["say", "go", "pick_up_baby", "eat", "recall", "think"].map((name) => Array(2).fill({ ...a, name })),
    ...["You made an Ember Shaft.", "You picked up the Leaf.", "You walked 1 tile."].map((world) => Array(2).fill({ ...a, world }))]) {
    assert.deepEqual(render(pair), render(pair, false));
  }
});
test("fixed pairs and canonical argument order", () => {
  const a = { ...attempt(), args: { x: 1, y: 2 } };
  const b = { ...attempt(), args: { y: 2, x: 1 } };
  const out = render([a, b, a, b], true, "", false);
  assert.equal(out.length, 6);
  assert.equal(JSON.stringify(out).match(/×2/g)?.length, 2);
});
test("long shuttles retain changed evidence and reject progress", () => {
  const go = (target: string) => ({ ...attempt(target, "walk", "You walked to " + target), name: "go" });
  const lap = [go("B"), attempt("A"), go("A"), attempt("B")];
  const out = render([...lap, ...lap]);
  assert.equal(out.length, 10);
  assert.match(String(out[1]?.content), /4-step sequence ×2/);
  for (const replacement of [{ ...lap[3]!, world: "You made an Ember Shaft." }, go("C")]) {
    const changed = [...lap, ...lap.slice(0, 3), replacement];
    assert.deepEqual(render(changed), render(changed, false));
  }
  const walk = [go("A"), go("B"), go("A"), go("B")];
  assert.deepEqual(render(walk), render(walk, false));
});
test("reversible pick-up/drop receipts must agree, including coordinates", () => {
  const take = attempt("Leaf", "", "You picked up the Leaf.");
  const put = { ...attempt("Leaf", "", "You put the Leaf down at (-1, 4)."), name: "drop" };
  const turns = [take, put, take, put];
  assert.equal(render(turns).length, 6);
  turns[3] = { ...put, world: "You put the Leaf down at (-2, 4)." };
  assert.deepEqual(render(turns), render(turns, false));
});

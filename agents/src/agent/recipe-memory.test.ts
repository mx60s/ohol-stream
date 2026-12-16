import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { parentText, rememberLookup } from "./recipe-memory.ts";
import { commitTurn, cutWindow, emptyTrace, readTrace, selectTraceRecipe, type TraceRecipe } from "./trace.ts";

const gd = new GameData();
function book(title: string): TraceRecipe {
  const result = search(gd, title);
  assert.equal(result.kind, "steps");
  assert.ok(result.steps.length);
  return { title, steps: result.steps };
}

test("the opening contains only the original lines not already covered by the component", () => {
  const first = book("Fire"), part = book("Fire Bow Drill");
  const linked = rememberLookup(gd, first, part);
  assert.deepEqual(linked, { ...part, parent: first });
  const rows = first.steps.filter(line => !part.steps.includes(line));
  assert.deepEqual(parentText(linked).trimEnd().split("\n").slice(1), rows);
  assert.ok(parentText(linked).endsWith(first.steps.at(-1)! + "\n\n"));
  assert.equal(parentText(first), "");
  assert.equal(parentText(part), "");
});

test("nested and sibling lookups hold one original book without accumulating a stack", () => {
  const root = book("Pine Wall");
  let current = root;
  for (const title of ["Rope", "Thread", "Thread", "Long Straight Shaft", "Rope"]) {
    current = rememberLookup(gd, current, book(title));
    assert.deepEqual(current.parent, root);
    assert.equal(current.title, title);
  }
  assert.deepEqual(rememberLookup(gd, current, book(root.title)), root);
  assert.deepEqual(rememberLookup(gd, current, book("Basket")), book("Basket"));
  assert.deepEqual(rememberLookup(gd, undefined, current), book("Rope"));
});

test("an orphaned or cyclic saved relationship does not promote a spurious earlier lookup", () => {
  const root = book("Pine Wall");
  const unrelated = { ...book("Basket"), parent: root };
  assert.deepEqual(rememberLookup(gd, unrelated, book("Rope")), book("Rope"));
  const cycle = book("Rope");
  cycle.parent = cycle;
  assert.equal(parentText(cycle), "");
  const child = rememberLookup(gd, cycle, book("Thread"));
  assert.deepEqual(child.parent, book("Rope"));
  assert.doesNotThrow(() => JSON.stringify(child));
});

test("a large book keeps whole lines in their original order up to and including the last one", () => {
  const first = book("Wet Planted Wheat"), part = book("Sharp Stone");
  const linked = rememberLookup(gd, first, part);
  const text = parentText(linked);
  assert.ok(text.length <= 2600);
  const [heading, gap, ...rows] = text.trimEnd().split("\n");
  assert.ok(heading.includes(first.title));
  assert.equal(gap, "…");
  assert.ok(rows.length > 1);
  assert.deepEqual(rows, first.steps.filter(line => !part.steps.includes(line)).slice(-rows.length));
});

test("cuts and save/restore keep the earlier lookup only until the open book is closed", () => {
  const root = book("Pine Wall"), part = book("Rope");
  let trace = emptyTrace();
  const answer = (name: string, draft: string) => commitTurn(trace, draft, "snapshot",
    { name, args: {}, thought: "" }, { max: 10, keep: 1, years: "" });
  answer("recall", "opening");
  selectTraceRecipe(trace, root);
  answer("recall", root.steps.join("\n"));
  selectTraceRecipe(trace, rememberLookup(gd, trace.recipe, part));
  answer("look", part.steps.join("\n"));
  assert.equal(trace.opening, "opening");
  trace = readTrace(JSON.parse(JSON.stringify(trace)))!;
  assert.equal(cutWindow(trace, { max: 0, keep: 0, years: "" }), 2);
  assert.ok(trace.opening?.includes(parentText(trace.recipe!)));
  assert.ok(trace.opening?.includes(root.steps.at(-1)!));
  assert.ok(trace.opening?.includes(part.steps.join("\n")));
  trace = readTrace(JSON.parse(JSON.stringify(trace)))!;
  assert.deepEqual(trace.openingRecipe?.parent, root);
  answer("recall", "looked");
  selectTraceRecipe(trace, null);
  answer("look", "closed");
  cutWindow(trace, { max: 0, keep: 0, years: "" });
  assert.equal(trace.opening, "snapshot");
  assert.equal(trace.recipe, undefined);
  assert.equal(trace.openingRecipe, undefined);
});

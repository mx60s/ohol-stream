import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";
import {
  cutWindow, emptyTrace, readTrace, singleRecipeView, traceMessages, traceNativeMessages,
  type TraceRecipe, type TraceSaved,
} from "./trace.ts";

const gd = new GameData();
function page(title: string): TraceRecipe {
  const result = search(gd, title);
  assert.equal(result.kind, "steps");
  return { title, steps: result.steps };
}
const first = page("Fire"), second = page("Rope");
const block = (r: TraceRecipe) => `Your open recipe: ${r.title}.\n${r.steps.join("\n")}`;
const stale = "Your goal, set at 19: Gather clay."; // Older saved opening
const current = "Your goal, set at age 24: Find a meal.";
const latest = "You are at (0, 0).";
const receipt = "You put the Stone down at (1, 0).";
type Selection = "active" | "closed" | "replaced" | "refreshed";

function saved(selection: Selection): TraceSaved {
  const tr = emptyTrace();
  tr.dropped = 11;
  tr.cuts = 1;
  tr.openingRecipe = first;
  tr.opening = `${block(first)}\n\n${stale}\nYou are at (8, 3).`;
  const book = selection === "closed" ? null : selection === "replaced" ? second : first;
  if (book) tr.recipe = book;
  if (selection !== "active") tr.turns.push({
    name: "recall", args: { topic: book?.title ?? "clear recipe" }, thought: "I check my book.",
    world: book ? block(book) : "You closed the Fire recipe.", snap: "Earlier place.", recipe: book,
  });
  // The last completed snapshot is the boundary immediately before the pending drop.
  for (let i = 0; i < 6; i++) {
    const drop = i % 2 === 1, x = (i - 3) / 2;
    const result = drop ? `You put the Stone down at (${x}, 0).` : "You picked up the Stone.";
    const status = `Hands: ${drop ? "empty" : "Stone"}. Food: 4 of 17. Heat: cool.`;
    tr.turns.push({
      name: drop ? "drop" : "use", args: drop ? { x, y: 0 } : { x: 1, y: 0 }, thought: `Step ${i + 1}.`,
      world: i === 5 ? null : result + "\n\n" + status,
      snap: i === 5 ? null : [book ? current : "", i === 4 ? latest : "Earlier place.", status].filter(Boolean).join("\n"),
    });
  }
  tr.results = [receipt];
  return readTrace(JSON.parse(JSON.stringify(tr)))!;
}

async function exercise(selection: Selection, native: boolean, enabled = true) {
  const step = (name: string): Step => native
    ? { text: "", toolCalls: [{ id: name, type: "function", function: { name, arguments: "{}" } }], finishReason: "tool_calls" }
    : call(name, {}, "One action.");
  const r = traceRig({
    gd, players: [{ id: 1, age: 25, x: 0, y: 0, held: 0, female: true }],
    food: 3, setup: g => { g.cap = 17; }, tiles: [[0, 1, "Wild Onion"], [1, 0, "Stone"]],
    decisions: [step("eat"), step("look"), step("look")],
    over: {
      traceBriefMemory: enabled, traceHungerAssist: true, traceRecipeOnly: true,
      traceCraftingHelp: true, traceWorkingMemory: true, autoForage: false,
      ...(native ? { traceWire: "native", llmReasoningStyle: "openrouter" }
        : { traceWire: "qwen", traceStrictReply: true, traceSingleSentence: true, traceThought: "required" }),
    },
  });
  const old = saved(selection), n = old.turns.length;
  r.A.trace = structuredClone(old);
  // Seed the persisted state after an earlier unshortened qualifying decision.
  r.A.trace.briefMemory = { cue: "Previous food cue." };
  r.A.traceNew = false;
  r.A.goal = selection === "closed" ? null : "Find a meal.";
  const rows = () => r.lines.filter(l => l.trace && typeof l.observation === "string");
  await r.until(() => rows().length >= 2 || r.A.traceContractHeld());
  const [a, b] = rows();
  assert.ok(a && b);
  assert.equal(a.trace.briefPeriod, enabled ? 2 : undefined);
  assert.equal(a.trace.briefOmitted, enabled ? n - 1 : undefined);
  assert.equal(a.trace.turns, n);
  assert.equal(a.trace.openRecipe, old.recipe?.title);
  assert.ok(a.observation.includes(receipt));
  assert.match(a.observation, /You are starving\.[\s\S]*Wild Onion[\s\S]*Food: 3 of 17/);
  const copy = structuredClone(old);
  if (enabled) assert.equal(cutWindow(copy, { max: 0, keep: 0, years: "" }), n - 1);
  const v = singleRecipeView(copy);
  const { messages, opts } = r.calls[0], system = messages[0].content;
  assert.deepEqual(messages, traceMessages(system, v, a.observation, { toolResponse: true }));
  if (enabled) {
    assert.equal(messages.length, 4);
    const opening = messages[1].content;
    assert.ok(opening.includes(latest) && !opening.includes(stale));
    assert.equal(opening.includes(current), selection !== "closed");
    assert.equal((opening.match(/Your open recipe:/g) ?? []).length, old.recipe ? 1 : 0);
    if (old.recipe) assert.ok(opening.includes(block(old.recipe)));
  }
  if (native) {
    assert.deepEqual(opts.wire, traceNativeMessages(system, v, a.observation, { cache: true }));
    assert.equal((opts.wire!.at(-1) as { tool_call_id: string }).tool_call_id, "call_" + (old.dropped + n));
  }
  const tr = r.agent.trace!;
  assert.equal(tr.dropped, old.dropped);
  assert.equal(tr.cuts, old.cuts);
  assert.equal(tr.opening, old.opening);
  assert.deepEqual(tr.openingRecipe, old.openingRecipe);
  assert.deepEqual(tr.recipe, old.recipe);
  assert.deepEqual(tr.turns.slice(0, n - 1), old.turns.slice(0, -1));
  assert.equal(tr.turns[n - 1].world, a.observation);
  assert.equal(tr.turns[n].name, "eat");
  assert.ok(r.game.food > 3, "the scripted eat must actually succeed");
  assert.equal(b.trace.briefPeriod, undefined);
  assert.equal(b.trace.briefOmitted, undefined);
  const restored = r.calls[1].messages;
  assert.equal(restored.length, 2 + 2 * (n + 1));
  assert.ok(restored[1].content.includes(stale), "original history returns on the next decision");
  const body = restored.map(m => m.content).join("\n");
  assert.equal((body.match(/Your open recipe:/g) ?? []).length, old.recipe ? 1 : 0);
  if (old.recipe) assert.ok(body.includes(block(old.recipe)));
}

for (const native of [false, true]) {
  for (const selection of ["active", "closed", "replaced", "refreshed"] as const) {
    test(`brief recipe window, ${selection}, ${native ? "native" : "strict Qwen"}`, () => exercise(selection, native));
  }
}
test("disabled brief memory retains ordinary one-page history", () => exercise("replaced", false, false));

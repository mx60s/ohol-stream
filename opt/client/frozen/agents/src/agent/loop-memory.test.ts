import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { KeptMemory } from "./kept.ts";
import type { LlmResult } from "./llm.ts";
import { YearMemory } from "./memory.ts";

const items = ["Wet Clay Bowl", "Wooden Tongs"];
const loop = "You went back and forth between the Wet Clay Bowl and Wooden Tongs.";
const response = (text: string): LlmResult =>
  ({ text, model: "fake", promptTokens: 10, completionTokens: 10, costUsd: 0, latencyMs: 1, finishReason: "stop" });
function file(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "loop-memory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "memory.json");
}

test("confirmed route notes leave the live and restored notebook, other facts stay verbatim", t => {
  const mem = new KeptMemory(file(t));
  mem.reset(7);
  for (const [i, text] of [
    "Pond west. Bring a bowl.", "Wooden Tongs next to the kiln.", "Next, get the wet  clay bowl.",
    "Use the Wooden Tongs.", "A Wet Clay Bowl was made. I should find food.",
    "Wet Clay Bowl near WOODEN TONGS.", "You repeatedly picked up the Wooden Tongs.",
    "I need to pick up Wet Clay Bowls.", "My daughter is Lily.",
  ].entries()) mem.remember(text, i);
  const keep = [0, 1, 4, 7, 8].map(i => mem.entries[i]);
  assert.equal(mem.setAsideLoop(items), 4);
  assert.deepEqual(mem.entries, keep);
  assert.equal(mem.setAsideLoop(items), 0);
  const restored = new KeptMemory(mem.file);
  assert.ok(restored.restore(7));
  assert.deepEqual(restored.entries, keep);
});

test("single-object routes spare locations and require exact item boundaries", () => {
  const mem = new KeptMemory();
  for (const text of ["Stone next to pond", "Get Limestone", "You picked up and dropped a Stone.",
    "Next step: Stone", "Get Milkweed (dry).", "Get Milkweed dry."]) mem.remember(text, 10);
  assert.equal(mem.setAsideLoop(["Stone"]), 2);
  assert.equal(mem.setAsideLoop(["Milkweed (dry)"]), 1);
  assert.deepEqual(mem.texts, ["Stone next to pond", "Get Limestone", "Get Milkweed dry."]);
});

test("scratch transcript, queued retries and a late year reply cannot restore the loop", async t => {
  const yearsFile = file(t);
  let finish!: (result: LlmResult) => void, signal: AbortSignal | undefined;
  const calls: string[] = [];
  const options = { mode: "years" as const, yearsFile, lockstep: false, cycleMs: 1000, everyTurns: 1 };
  const mem = new YearMemory({ ...options, call: async (messages, abort) => {
    calls.push(String(messages[1].content));
    if (calls.length > 1) return response("You harvested carrots.");
    signal = abort;
    return new Promise(resolve => { finish = resolve; });
  } });
  mem.reset(7);
  mem.add("Old transcript.");
  const late = mem.tick(0, 23);
  await Promise.resolve();
  mem.add(loop);
  mem.tick(1, 24);
  mem.add("Old scratch.");
  mem.setAsideLoop(items);
  assert.equal(signal?.aborted, true);
  assert.equal(mem.busy, false);
  finish(response(loop));
  await late;
  assert.equal(mem.tick(2, 25), null);
  mem.add("Harvested carrots.");
  await mem.tick(3, 26);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /Old|Wooden Tongs/);
  assert.deepEqual(mem.years, [{ from: 25, to: 26, text: "You harvested carrots." }]);
  const restored = new YearMemory({ ...options, call: async () => response("unused") });
  assert.ok(restored.restoreYears(7));
  assert.deepEqual(restored.years, mem.years);
});

test("affected blocks fall back to clean year lines and resume from identical inputs", async t => {
  const yearsFile = file(t);
  const inputs: string[] = [];
  const create = () => new YearMemory({ mode: "years", yearsFile, blockYears: 3, everyTurns: 25,
    lockstep: false, cycleMs: 1000, call: async messages => {
      inputs.push(String(messages[1].content));
      return response("You lit a fire and harvested carrots.");
    } });
  const mem = create();
  mem.reset(7);
  mem.years = ["You saw a pond.", "You lit a fire.", loop, "You harvested carrots.", "Get the Wooden Tongs."].map((text, i) =>
    ({ from: [20, 23, 24, 25, 26][i], to: [21, 24, 25, 26, 27][i], text }));
  const oldest = { from: 20, to: 21, text: "You saw a pond.", years: 1 };
  mem.blocks = [oldest, { from: 23, to: 26, text: "You tried the same task for years.", years: 3 },
    { from: 26, to: 27, text: loop, years: 1 }];
  mem.setAsideLoop(items);
  assert.deepEqual(mem.years.map(y => y.from), [20, 23, 25]);
  assert.deepEqual(mem.blocks, [oldest, { from: 23, to: 26, text: "You harvested carrots.", years: 1 }]);
  assert.doesNotMatch(readFileSync(yearsFile, "utf8"), /Tongs|Bowl|same task/);
  const restored = create();
  assert.ok(restored.restoreYears(7));
  assert.deepEqual(restored.blocks, mem.blocks);
  assert.deepEqual(restored.years, mem.years);
  await mem.tick(0, 27);
  await restored.tick(0, 27);
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0], inputs[1]);
  assert.doesNotMatch(inputs[0], /Tongs|Bowl|same task/);
  assert.deepEqual(restored.blocks, mem.blocks);
});

test("rolling notes and requests keep unrelated entries, without orphaned headings", () => {
  const mem = new YearMemory({ everyTurns: 5, cycleMs: 1, lockstep: false, call: async () => response("") });
  mem.memory = ["What didn't work:", loop, "Major life events:", "You named Lily."];
  mem.remember("Next, fetch Wooden Tongs.");
  mem.remember("Pond east.");
  mem.setAsideLoop(items);
  assert.deepEqual(mem.pendingRemember, ["Pond east."]);
  assert.deepEqual(mem.memory, ["Major life events:", "You named Lily."]);
});

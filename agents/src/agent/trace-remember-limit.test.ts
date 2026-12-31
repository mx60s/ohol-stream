import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { nearDuplicate } from "./kept.ts";
import { REMEMBER_CHARS } from "./reply.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";
import { parseStrictTraceReply, parseTraceReply, traceAction, traceTools } from "./trace.ts";
import { resultText } from "./traceview.ts";

const gd = new GameData();
const players = [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }];
const tools = traceTools({ age: 20, thinkTurns: 6 });
const check = (text: string) => traceAction({ name: "remember", args: { text }, thought: "" }, ["remember"]);
const note = "The red basket is west of the large willow by the northern pond.";
const update = note.replace("large", "tall");
const other = "The family met a visitor.";
const large = note + "x".repeat(637 - note.length);

test("remember describes privacy and sharing at every age, including when carried", () => {
  for (const age of [0, 1, 3, 5, 14, 39, 59]) {
    const tool = traceTools({ age, thinkTurns: age < 3 ? null : 6, carried: age < 3 })
      .find(t => t.function.name === "remember")!.function;
    assert.match(tool.description, /^Save a private memory for the rest of your life\. Other players cannot read it, and it dies with you\. To pass knowledge on, tell someone\./);
    assert.match(tool.description, /Use up to 200 characters\. Some symbols count as two\. Saving something close to a note you already have replaces that note\./);
  }
});

test("remember receipts distinguish a save, an existing note, replacement, eviction and refusal", () => {
  const receipt = (raw: string) => resultText('remember "x"', raw);
  assert.equal(receipt("kept"), "Saved to your private memory.");
  assert.equal(receipt("already remembered"), "That note is already in your private memory.");
  assert.equal(receipt("you already had a note like this; it was updated"), "Saved to your private memory. It replaced a similar note.");
  for (const raw of ["kept; your oldest note was dropped", 'kept; you forgot the oldest: "old text"']) {
    assert.equal(receipt(raw), "Saved to your private memory. Your oldest note was dropped to make room.");
  }
  assert.equal(receipt("kept; you'll know the woman with the white poppy as LIRA"),
    "Saved to your private memory. You will know the woman with the white poppy as LIRA.");
  assert.equal(receipt("not kept: no words to keep"), "Nothing happened: no words to keep.");
});

test("remember states the limit on the tool and keeps long calls readable on both wires", () => {
  const tool = tools.find(t => t.function.name === "remember")!.function;
  assert.equal(REMEMBER_CHARS, 200);
  assert.match(tool.description, /up to 200 characters/);
  assert.deepEqual(tool.parameters.properties.text, { type: "string" });
  const strict = parseStrictTraceReply({ text: call("remember", { text: large }, "A note."), finishReason: "stop" }, tools, 50, true);
  const native = parseTraceReply("", [{ function: { name: "remember", arguments: JSON.stringify({ text: large }) } }]);
  for (const r of [strict, native]) {
    assert.ok(r.ok);
    assert.equal(r.call.args.text, large);
    const action = traceAction(r.call, ["remember"]);
    assert.ok("error" in action);
    assert.equal(resultText("(no valid action)", action.error), "Nothing happened: your note was too long (637 characters). Nothing was saved. Try again with 200 characters or fewer.");
  }
});

test("clean before counting, retain exact boundaries and never cut Unicode", () => {
  for (const text of ["a".repeat(200), "森".repeat(200), "🌱".repeat(100), "a".repeat(198) + "🌱", "e\u0301".repeat(100)]) {
    assert.deepEqual(check(text), { action: { type: "remember", text } });
    assert.ok("error" in check(text + "o"));
  }
  assert.ok("error" in check("a".repeat(199) + "🌱"));
  assert.deepEqual(check("  east \n " + "\u200b".repeat(209) + "pond  "), { action: { type: "remember", text: "east pond" } });
  assert.deepEqual(check(" \u200b "), { error: "remember needs the text to save" });
});

function reply(native: boolean, name: string, args: Record<string, unknown> = {}): Step {
  if (!native) return call(name, args, "A note.");
  return { text: "", finishReason: "tool_calls", toolCalls: [{ id: "wire", type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}
for (const native of [false, true]) {
  const label = native ? "native" : "strict Qwen";
  const over = { memoryMaxEntries: 2, rememberDedup: true, ...(native ?
    { traceWire: "native", llmReasoningStyle: "openrouter" } :
    { traceWire: "qwen", traceStrictReply: true, traceSingleSentence: true, traceThought: "required" }) };
  const save = (text: string) => reply(native, "remember", { text });
  test(label + " refuses overflow before duplicate, replacement, or eviction, then accepts the retry", async () => {
    assert.ok(nearDuplicate(note, large));
    assert.ok(nearDuplicate(note, update));
    const r = traceRig({ gd, players, over, decisions: [
      save(note), save(other), save(large), save("q".repeat(201)), save(note), save(update), reply(native, "recall"),
    ] });
    let writes = 0;
    const old = r.agent.kept.remember.bind(r.agent.kept);
    r.agent.kept.remember = (...args) => { writes++; return old(...args); };
    await r.until(() => r.calls.length >= 7);
    assert.equal(writes, 4);
    assert.match(r.world(1), /Saved to your private memory\./);
    assert.match(r.world(3), /637 characters.*Nothing was saved.*Try again with 200/);
    assert.match(r.world(4), /201 characters.*Nothing was saved.*Try again with 200/);
    assert.match(r.world(5), /That note is already in your private memory\./);
    assert.match(r.world(6), /Saved to your private memory\. It replaced a similar note\./);
    for (const i of [3, 4, 5]) assert.doesNotMatch(r.world(i), /Saved to your private memory/);
    assert.deepEqual(r.agent.kept.texts, [update, other]);
    assert.equal(r.events.filter(e => e.kind === "action" && e.data?.remember).length, 4);
    assert.equal(r.events.filter(e => e.data?.parseError).length, 0);
  });
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";
import { parseStrictTraceReply, parseTraceReply, traceTools } from "./trace.ts";
import { traceProbeRequest } from "./agent.ts";

const gd = new GameData();
const strict = { traceStrictReply: true, traceWire: "qwen", traceThought: "required", traceToolChoice: "none", traceSingleSentence: true, llmReasoningStyle: "vllm" } as const;
const native = { traceWire: "native", traceNativeToolChoice: "required", llmReasoningStyle: "openrouter" } as const;
const args = { x: 1, y: 0 };
const tools = traceTools({ age: 20, thinkTurns: 6 });
const nativeCall = (text: string, name = "go", a: Record<string, unknown> = args) => ({
  text, finishReason: "tool_calls", toolCalls: [{ id: "t1", type: "function", function: { name, arguments: JSON.stringify(a) } }],
});
const note = (n: number) => "x".repeat(n - 1) + ".";
const reply = (text: string) => ({ text, finishReason: "stop", promptTokens: 0, completionTokens: 0, costUsd: 0, latencyMs: 0, model: "fixture" });
const rig = (decisions: Step[], over: Record<string, unknown>) => traceRig({
  gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }], food: 12, decisions, over,
});

test("a complete long note retains the action in normal play and reports the limit once", async () => {
  const tagged = call("go", args, note(301));
  for (const [over, first, next, limit] of [
    [strict, tagged, call("look", {}, "Looking."), 300],
    [native, nativeCall(note(410)), nativeCall("", "look", {}), 400],
  ] as const) {
    const r = rig([first, next, next], over);
    await r.until(() => r.calls.length >= 3);
    assert.equal(r.game.world.self?.x, 1);
    assert.equal(r.game.world.self?.y, 0);
    assert.ok(r.world(1).includes("walked"), r.world(1));
    assert.ok(r.world(1).includes(`${limit}-character limit`), r.world(1));
    assert.doesNotMatch(r.world(2), /thought with the last action/);
    const t = r.A.trace.turns[0];
    assert.deepEqual(t.args, args);
    assert.equal(t.name, "go");
    assert.equal(t.thought.length, limit);
    assert.ok(t.thought.endsWith(limit === 300 ? "…." : "…"));
    assert.equal(r.lines.find(x => x.traceNoteLimit)?.traceNoteLimit, limit);
    if (over === native) {
      const wire = r.calls[1].opts.wire as any[];
      const m = wire.at(-1).content;
      const shown = Array.isArray(m) ? m.map(({ text }) => text).join("") : m;
      assert.equal(wire.at(-1).role, "tool");
      assert.ok(shown.includes("400-character limit"));
      assert.equal(wire.at(-2).content, t.thought);
      assert.deepEqual(JSON.parse(wire.at(-2).tool_calls[0].function.arguments), args);
    }
  }
});

test("strict probe and decoder remain fail-closed, play relaxes only a complete single overlong line", () => {
  const good = call("go", args, note(301));
  assert.equal(traceProbeRequest(strict).valid(reply(good)), false);
  assert.equal(parseStrictTraceReply(reply(good), tools, 68, true).ok, false);
  assert.ok(parseStrictTraceReply(reply(good), tools, 68, true, true).ok);
  assert.ok(parseStrictTraceReply(reply(call("look", {}, "x".repeat(301))), tools, 68, false, true).ok);
  for (const text of [
    good + " ", good + good, good.slice(0, -1), call("go", { x: "1", y: 0 }, note(301)),
    call("go", { y: 0, x: 1 }, note(301)), call("look", {}, "x".repeat(301)),
    call("look", {}, "x".repeat(301) + ". Next."), call("look", {}, note(301) + "\nnext."),
    call("look", {}, "x".repeat(301) + "<think>xxx</think>."), call("look", {}, "{" + note(301)),
    call("jump", {}, note(301)), call("say", { text: "x".repeat(69) }, note(301)),
  ]) assert.equal(parseStrictTraceReply(reply(text), tools, 68, true, true).ok, false);
  for (const extra of [
    { finishReason: "length" }, { reasoningTokens: 1 }, { reasoningText: "xxx" },
    { traceEnvelopeError: "two choices" }, { toolCalls: nativeCall("").toolCalls },
  ]) assert.equal(parseStrictTraceReply({ ...reply(good), ...extra }, tools, 68, true, true).ok, false);
});

test("native limits apply to the rendered note only, and do not insert any tool fields", () => {
  for (const n of [0, 260, 261, 300, 400, 401]) {
    const text = "a".repeat(n);
    const c = nativeCall(text);
    const p = parseTraceReply(c.text, c.toolCalls);
    assert.ok(p.ok);
    assert.deepEqual(p.call.args, args);
    assert.equal(p.noteLimit, n > 400 ? 400 : undefined);
    assert.equal(p.call.thought, n > 400 ? "a".repeat(399) + "…" : text);
  }
  const p = parseTraceReply("", nativeCall("", "look", { thought: "🌱".repeat(201) }).toolCalls);
  assert.ok(p.ok && p.noteLimit === 400 && p.call.thought === "🌱".repeat(199) + "…");
  assert.deepEqual(p.call.args, {});
  const q = parseTraceReply("<think>" + "x".repeat(500) + "</think>OK", nativeCall("").toolCalls);
  assert.deepEqual(q, { ok: true, call: { thought: "OK", name: "go", args }, extra: 0 });
});


test("single-sentence history preserves the terminator without breaking a Unicode character", () => {
  for (const text of ["🌱".repeat(300) + "？", "🌱".repeat(299) + "？", "🌱".repeat(5) + note(296)]) {
    const p = parseStrictTraceReply(reply(call("look", {}, text)), tools, 68, true, true);
    assert.ok(p.ok && p.noteLimit);
    assert.equal(p.call.thought.at(-1), text.at(-1));
    assert.ok(p.call.thought.length <= 400 && Array.from(p.call.thought).length <= 300);
    assert.doesNotMatch(p.call.thought, /[\uD800-\uDFFF]/u);
    assert.ok(parseStrictTraceReply(reply(call("look", {}, p.call.thought)), tools, 68, true).ok);
  }
});

test("an ordinary note warning does not replace an error, block a valid tool, or populate memory", async () => {
  const r = rig([nativeCall(note(401), "go", {}), nativeCall(note(400)), nativeCall("", "look", {})], native);
  await r.until(() => r.calls.length >= 3);
  assert.match(r.world(1), /go needs a target/);
  assert.match(r.world(1), /400-character limit/);
  assert.doesNotMatch(r.world(2), /thought with the last action/);
  assert.equal(r.game.world.self?.x, 1);
  assert.ok(!JSON.stringify(r.A.trace.mem).includes("400-character limit"));
});

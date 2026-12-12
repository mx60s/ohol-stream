import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { thinkRequestOptions } from "./agent.ts";
import { readThinkingResult } from "./thinkturn.ts";
import type { LlmResult } from "./llm.ts";

const cfg = {
  llmVisibleSideReplies: true, exclusiveActions: true, thinkRememberMax: 0,
  llmReasoningStyle: "vllm", thinkTokens: 1_400, thinkAnswerTokens: 500,
  llmThinkCutIdleMs: 60_000, thinkDeadlineMs: 120_000,
} as const;
const result = (text: string, extra: Partial<LlmResult> = {}): LlmResult => ({
  model: "fixture", costUsd: 0, latencyMs: 0, promptTokens: 0, completionTokens: 0,
  finishReason: "stop", text, ...extra,
});

test("only shared visible, goal-only thinking turns constrain the response during generation", () => {
  const opts = thinkRequestOptions(cfg);
  const format = opts.extra?.response_format as {type: string; format: {type: string; grammar: string}};
  assert.equal(format.type, "structural_tag");
  assert.equal(format.format.type, "grammar");
  // The exact encoding was compared token by token on both model vocabularies.
  assert.equal(createHash("sha256").update(format.format.grammar).digest("hex"),
    "93db0008969e12a0de1701304464724fcc94287d17973d2150dcaf04fb58ae11");
  assert.deepEqual(opts.extra?.chat_template_kwargs, {enable_thinking: false});
  assert.equal(opts.strictTraceEnvelope, true);
  assert.equal(opts.noFallback, true);
  assert.equal(opts.maxTokens, cfg.thinkAnswerTokens);
  for (const other of [{llmVisibleSideReplies: false}, {exclusiveActions: false}, {thinkRememberMax: 2}]) {
    assert.equal(thinkRequestOptions({...cfg, ...other}).extra?.response_format, undefined);
  }
});

test("visible thinking preserves a full legal thought and goal and rejects the pilot's complete 307-character reply", () => {
  const pilotThought = "The Ember Shaft keeps appearing and disappearing. The women think I have a Leaf, but I can only find Milkweed Stalks. Maybe the Leaf is a specific item that spawns near the Ember Shaft or on certain plants I haven't tried. I need to search the immediate area more carefully or ask someone to give me a Leaf.";
  assert.equal(Array.from(pilotThought).length, 307);
  const goal = "Collect a Leaf and keep the fire going. ".repeat(30).trimEnd();
  const answer = (thought: string, extra: Partial<LlmResult> = {}) =>
    readThinkingResult(result(JSON.stringify({thought, goal}), extra), cfg);
  for (const text of [pilotThought, "x".repeat(301), "🌸".repeat(301), "look\nagain", " ", ""]) {
    assert.equal(answer(text).ok, false);
  }
  for (const text of ["A", "é".repeat(299), "🌸".repeat(300), "a".repeat(298) + '"\\']) {
    const parsed = answer(text);
    assert.ok(parsed.ok);
    assert.equal(parsed.thought, text);
    assert.equal(parsed.goal, goal);
  }
  assert.equal(answer("A", {reasoningTokens: 1}).ok, false);
  assert.equal(answer("A", {reasoningText: "private"}).ok, false);
  assert.equal(readThinkingResult(result('{"thought":"A"}'), cfg).ok, false);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { sayLimit } from "../game/body.ts";
import { GameData } from "../game/gameData.ts";
import { traceCallOptions, traceProbeRequest } from "./agent.ts";
import { LlmHttpError, type LlmResult } from "./llm.ts";
import { callText, parseStrictTraceReply, parseTraceReply, readTrace, emptyTrace, traceMessages, traceTools } from "./trace.ts";
import { traceRig, type Step } from "./trace-rig.ts";

const cfg = { traceStrictReply: true, traceWire: "qwen", traceThought: "required", traceToolChoice: "none", llmReasoningStyle: "vllm" } as const;
const offered = (age: number) => traceTools({ age, thinkTurns: 3 });
const tagged = (name: string, literal: string, thought = "I will look.") => `${thought}\n<tool_call>\n{"name": "${name}", "arguments": ${literal}}\n</tool_call>`;
const reply = (text: string, extra: Partial<LlmResult> = {}): LlmResult => ({
  model: "fixture", costUsd: 0, promptTokens: 0, completionTokens: 0, latencyMs: 0,
  text, finishReason: "stop", ...extra,
});
const read = (text: string, age = 20, extra: Partial<LlmResult> = {}) => parseStrictTraceReply(reply(text, extra), offered(age), sayLimit(age));

test("strict Qwen wire accepts its required thought, XGrammar argument spelling and age-specific tools and speech", () => {
  for (const text of [
    tagged("look", "{}"), tagged("look", "{\n\r\t }", "I can   see."),
    tagged("go", '{\t"target":"west",\r "x" : -22,\n"y":0}'),
    tagged("use", '{}'), tagged("wait", '{"turns":9999999999999999999}'),
    tagged("remember", JSON.stringify({ text: 'A literal "key": and a newline:\nhere.' })),
    tagged("say", '{"text":"/"}'), tagged("look", "{}", "🌸".repeat(300)),
  ]) {
    assert.deepEqual(read(text), parseTraceReply(text), JSON.stringify(text));
  }
  for (const age of [1, 4, 20]) {
    const cap = sayLimit(age);
    assert.equal(read(tagged("say", JSON.stringify({ text: "🍃".repeat(cap) })), age).ok, true);
    assert.equal(read(tagged("say", JSON.stringify({ text: "🍃".repeat(cap + 1) })), age).ok, false);
    assert.equal(read(tagged("jump", "{}"), age).ok, age < 3);
    assert.equal(read(tagged("think", "{}"), age).ok, age >= 3);
    assert.equal(read(tagged("pick_up_baby", '{"person":"baby"}'), age).ok, age >= 10);
  }
});

test("single-sentence decoding blocks a leading tool object without rewriting old turns", () => {
  const tools = offered(0);
  const opts = traceCallOptions({ ...cfg, traceSingleSentence: true }, tools, 0);
  const fmt = opts.extra?.response_format as { format: { elements: { pattern: string }[] } };
  const grammar = new RegExp(`^${fmt.format.elements[0].pattern}$`, "u");
  const prefix = '{"name": "say", "arguments": {"text": "F"}}';
  for (const [line, ok] of [[prefix + ".", false], [prefix + " I am hungry.", false], ["I am hungry.", true], ["I see {F}.", true]] as const) {
    const text = tagged("say", '{"text": "F"}', line);
    assert.equal(grammar.test(line + "\n"), ok);
    assert.equal(parseStrictTraceReply(reply(text), tools, sayLimit(0), true).ok, ok);
    assert.ok(read(text, 0).ok); // Other strict modes retain their own grammar.
  }
  const turn = { thought: prefix + ".", name: "say", args: { text: "F" }, world: null, snap: null };
  const saved = readTrace({ ...emptyTrace(), opening: "Newborn.", turns: [turn] });
  assert.ok(saved);
  assert.equal(traceMessages("System", saved, "Now.", { toolResponse: true })[2].content, callText(turn));
});

test("strict validation checks the entire original completion before cleanup, fallback, truncation or argument coercion", () => {
  const valid = tagged("look", "{}");
  const invalid = [
    valid.slice(valid.indexOf("<tool_call>")), tagged("look", "{}", " "), tagged("look", "{}", "\u200b"),
    tagged("look", "{}", "line one\nline two"), tagged("look", "{}", "x".repeat(301)),
    tagged("look", "{}", "<think>I can hide this.</think>Done"), valid + "\n", valid + valid,
    valid.replace('{"name": "look",', '{"name":"look",'), valid.replace("</tool_call>", ""),
    tagged("look", " {}"), tagged("look", "{} "), tagged("look", "null"), tagged("look", '"{}"'),
    tagged("look", '{"extra":1}'), tagged("wait", "{}"), tagged("go", '{"y":1,"x":0}'),
    tagged("go", '{"x":1,"x":1}'), tagged("go", '{"x":1,"x":2}'), tagged("go", '{"x":"1"}'),
    tagged("say", '{"thought":"I must speak.","text":"F"}'), tagged("say", '{"text":false}'),
    tagged("say", '{"te\\u0078t":"F"}'), tagged("say", '{"text":"\\u0046"}'), tagged("say", '{"text":"\\/"}'),
    ...["01", "-0", "+1", "1.0", "1e0", "1.5", "null", "[]", "{}"].map((n) => tagged("wait", `{"turns":${n}}`)),
  ];
  for (const text of invalid) assert.equal(read(text).ok, false, JSON.stringify(text));
  for (const extra of [
    { finishReason: "length" }, { finishReason: "tool_calls" }, { reasoningText: "some hidden thought" },
    { reasoningTokens: 1 }, { toolCalls: [{ function: { name: "look", arguments: "{}" } }] },
    { traceEnvelopeError: "multiple choices" }, { text: [] as never },
  ]) assert.equal(read(valid, 20, extra).ok, false);
});

test("the strict probe validates the same fixture age, request and speech ceiling it sends", () => {
  const probe = traceProbeRequest(cfg);
  const opts = probe.opts;
  assert.equal(opts.strictTraceEnvelope, true);
  assert.equal(opts.noFallback, true);
  const tools = (opts.extra as {tools: ReturnType<typeof offered>}).tools;
  assert.deepEqual(opts, traceCallOptions(cfg, tools, 20));
  assert.throws(() => traceCallOptions(cfg, tools), /current age/);
  assert.ok(probe.valid(reply(tagged("look", "{}"))));
  assert.ok(!probe.valid(reply(tagged("jump", "{}"))));
  assert.ok(!probe.valid(reply(tagged("say", JSON.stringify({ text: "a".repeat(sayLimit(20) + 1) })))));
  assert.ok(!probe.valid(reply(tagged("look", "{}"), { reasoningTokens: 2 })));
});

const gd = new GameData();
function world(decisions: Step[], strict = true) {
  return traceRig({ gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }], food: 10, decisions, over: { ...cfg, traceStrictReply: strict } });
}

test("ordinary strict play retains the student's actual request and game feedback, including unsuccessful actions", async () => {
  const actions = [tagged("go", "{}"), tagged("look", "{}")];
  const student = world([...actions], false), strict = world([...actions]);
  for (const game of [student, strict]) {
    await game.until(() => game.calls.length >= 2);
  }
  assert.deepEqual(strict.calls[0].opts.extra, student.calls[0].opts.extra);
  assert.deepEqual(strict.calls.slice(0, 2).map((c) => c.messages), student.calls.slice(0, 2).map((c) => c.messages));
  assert.equal(strict.calls[1].messages[2].content, callText({ thought: "I will look.", name: "go", args: {} }));
  assert.match(strict.world(1), /go needs a target, or x and y/);
});

test("an invalid tagged reply or rejected grammar holds the world without retries, invented actions or teacher data", async () => {
  for (const bad of [tagged("go", '{"x":"7","y":"0"}'), { text: "", fail: new LlmHttpError(400, "unsupported structural_tag") }]) {
    const R = world([bad, tagged("look", "{}")]);
    assert.equal(await R.agent.decideTurn(), null);
    assert.equal(R.agent.whyNone(), "failed");
    assert.ok(R.agent.lastProblem());
    assert.equal(await R.agent.decideTurn(), null);
    assert.equal(R.calls.length, 1);
    assert.deepEqual(R.A.trace.turns, []);
    assert.deepEqual(R.A.trace.results, []);
    assert.equal(R.lines.filter((l) => l.kind === "error" && l.traceValidationError).length, 1);
    assert.equal(R.events.filter((e) => e.kind === "system" && e.data?.traceValidationError).length, 1);
    assert.equal(R.events.some((e) => e.kind === "action"), false);
  }
});

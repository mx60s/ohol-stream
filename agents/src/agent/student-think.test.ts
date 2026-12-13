import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { commitTurn } from "./trace.ts";
import { call, traceRig } from "./trace-rig.ts";
import { MATCHED_STUDENT_MODEL } from "./thinkturn.ts";
import type { ChatMessage, ChatOptions, LlmResult } from "./llm.ts";

const gd = new GameData();
const sentinel = "PRIVATE_REASONING_SENTINEL. ".repeat(8);

function checkPrivate(R: ReturnType<typeof traceRig>) {
  const { trace, mem, history, recentThoughts, lastThought, goal } = R.A;
  assert.doesNotMatch(JSON.stringify([trace, mem.entries, history, recentThoughts, lastThought, goal, R.calls, R.events]),
    /PRIVATE_REASONING_SENTINEL|INCOMPLETE_JSON_SENTINEL/);
}

function student(thinkMaxModelLen = 0, serverLimit = 16384, sideReply: Partial<LlmResult> = {}) {
  const R = traceRig({
    gd, players: [{ id: 1, age: 20, female: true, held: 0, x: 0, y: 0 }],
    over: {
      llmModel: MATCHED_STUDENT_MODEL, llmSideModel: "base", llmVisibleSideReplies: false,
      llmVisibleMemoryReplies: true, llmMaxModelLen: 16384, thinkMaxModelLen, memoryYears: true,
      traceStrictReply: true, traceThought: "required", traceSingleSentence: true,
    },
    decisions: [call("think", {}, "I need a plan."), call("look", {}, "I should look.")],
    thinks: ['{"thought":"I can eat.","goal":"Find a gooseberry bush."}'],
    server: { limit: serverLimit, tokensPerChar: 0.27 },
  });
  const chat = R.A.llm.chat;
  R.A.llm.chat = async (messages: ChatMessage[], opts: ChatOptions) => {
    const r = await chat(messages, opts);
    if (opts.accounting === "summary") return { ...r, servedModel: "base", ...sideReply };
    if (opts.isolated) return { ...r, servedModel: "base", reasoningText: sentinel, ...sideReply };
    return { ...r, servedModel: MATCHED_STUDENT_MODEL };
  };
  return R;
}

test("thinking trims only its own history and logs any context retry, including on failure", async () => {
  for (const [limit, serverLimit, fail] of [[0, 16384, false], [24576, 24576, false], [24576, 16384, false], [24576, 16384, true]] as const) {
    const R = student(limit, serverLimit);
    R.A.traceGauge.ratio = 0.27;
    for (let i = 0; i < 50; i++) commitTurn(R.A.trace, "Nearby. ".repeat(104), "snap",
      { name: "look", args: {}, thought: "I must look." }, { max: 75, keep: 50, years: "" });
    if (fail) R.thinks[0] = { text: "", fail: new Error("upstream") };
    await R.until(() => R.calls.length >= 2);
    const row = R.lines.find(l => l.kind === "think")!;
    assert.equal(row.outcome, fail ? "error" : "kept");
    assert.equal(row.roundsOut, 6);
    assert.equal(row.thinkWindow.limit, limit || 16384);
    assert.equal(row.thinkWindow.retried, serverLimit === 16384);
    assert.equal(R.thinkCalls[0].messages.length, 104, "full trace always goes first");
    assert.ok(row.thinkWindow.trimmedTurns < 17, "a small overrun must not cost a third of history");
    assert.equal(row.thinkWindow.trimmedTurns > 0, serverLimit === 16384);
    assert.equal(R.thinkCalls.at(-1)!.messages.length, 104 - 2 * row.thinkWindow.trimmedTurns);
    assert.deepEqual(R.calls.slice(0, 2).map(c => c.messages.length), [102, 104]);
    assert.equal(R.A.traceGauge.margin, 1.03);
    if (fail) assert.equal(row.requestedModel, "base");
    else {
      assert.equal(row.reasoning, sentinel);
      assert.match(R.world(1), /I can eat[.].*Find a gooseberry bush/);
    }
    checkPrivate(R);
  }
});

test("a completed think cannot set a goal without reasoning or from the wrong model", async () => {
  for (const bad of [{ reasoningText: "" }, { servedModel: MATCHED_STUDENT_MODEL }, { finishReason: "length" }]) {
    const R = student(0, 16384, bad);
    await R.until(() => R.lines.some(l => l.kind === "think"));
    const row = R.lines.find(l => l.kind === "think")!;
    assert.equal(row.outcome, "unreadable");
    assert.equal(row.set, undefined);
    assert.equal(R.A.traceContractHeld(), !("finishReason" in bad));
  }
});

test("an interruption before a result logs base, retains fragments, and does not hold the colony", async () => {
  const R = student();
  R.thinks[0] = { text: "", hang: true };
  await R.A.startThinking();
  const job = R.A.thinkJob;
  const partialReply = '{"thought":"INCOMPLETE_JSON_SENTINEL';
  R.thinkCalls[0].opts.onProgress!(sentinel, 75, partialReply);
  R.A.interruptThinking(job, "new baby");
  await job.promise;
  const row = R.lines.find(l => l.kind === "think")!;
  assert.equal(row.outcome, "interrupted");
  assert.equal(row.requestedModel, "base");
  assert.equal(R.thinkCalls[0].opts.model, "base");
  assert.equal(row.partialReply, partialReply);
  assert.equal(row.partialThought, sentinel);
  assert.equal(row.excerpt, undefined);
  checkPrivate(R);
  assert.equal(R.A.traceContractHeld(), false);
});

test("annual memory refuses an ordinary adapter reply", async () => {
  const R = student(0, 16384, { servedModel: MATCHED_STUDENT_MODEL });
  R.A.mem.tick(0, 20);
  R.A.mem.add("I found a berry bush.");
  await R.A.mem.tick(60_000, 21);
  const row = R.lines.find(l => l.kind === "yearline")!;
  assert.match(row.error, /expected base for memory/);
  assert.equal(row.requestedModel, "base");
  assert.equal(R.A.mem.years.length, 0);
  assert.equal(R.A.traceContractHeld(), true);
});

test("an urgent event after completion shares only a finished conclusion and goal", async () => {
  const R = student();
  await R.A.startThinking();
  const job = R.A.thinkJob;
  await job.promise;
  R.A.interruptThinking(job, "new baby");
  const row = R.lines.find(l => l.kind === "think")!;
  assert.equal(row.outcome, "interrupted-kept");
  assert.equal(row.reasoning, sentinel);
  assert.match(R.A.trace.results.join(" "), /I can eat[.].*Find a gooseberry bush/);
  checkPrivate(R);
});

function mixedStudent(sideReply: Partial<LlmResult> = {}) {
  const R = student(24576, 24576, sideReply);
  Object.assign(R.A.cfg, { llmModel: "base", studyArm: "mixed", mixedIdentity: { p053BSha256: "a".repeat(64) } });
  const route = { kind: "mixer", via: "dense", model: "agent-life-17-abcdef012345", baseUrl: "https://pod.invalid/v1", pod: "pilot" };
  R.A.route = { route: () => route, wait: async () => route };
  return { R, route };
}

test("p053 actions and full-context thinking use the same life model, memory stays on base", async () => {
  const { R, route } = mixedStudent();
  const chat = R.A.llm.chat;
  const seen: ChatOptions[] = [];
  R.A.llm.chat = async (messages: ChatMessage[], opts: ChatOptions) => {
    seen.push(opts);
    return { ...await chat(messages, opts), servedModel: opts.route?.model };
  };
  R.A.mem.tick(0, 20);
  R.A.mem.add("I found a berry bush.");
  await R.A.mem.tick(60_000, 21);
  assert.equal(R.A.mem.years.length, 1);
  commitTurn(R.A.trace, "A berry bush is here.", "snap", { name: "look", args: {}, thought: "I must look." },
    { max: 75, keep: 50, years: "" });
  assert.equal((await R.agent.decideTurn())?.kind, "reply");
  R.A.traceGauge.ratio = 100; // deliberately pessimistic estimate must not pre-trim the side call
  await R.A.startThinking();
  await R.agent.awaitReturn();
  const row = R.lines.find(l => l.kind === "think")!;
  assert.equal(row.outcome, "kept");
  assert.equal(row.thinkWindow.trimmedTurns, 0);
  assert.equal(R.thinkCalls[0].messages.length, 6);
  R.A.traceGauge.ratio = 0.27;
  assert.equal((await R.agent.decideTurn())?.kind, "reply");
  const side = { model: "base", baseUrl: route.baseUrl, pod: route.pod };
  assert.deepEqual(seen.map(o => o.route), [side, route, route, route]);
  assert.equal(R.thinkCalls.length, 1);
  const opts = R.thinkCalls[0].opts;
  assert.equal(opts.stream, true);
  assert.equal(opts.noFallback, true);
  assert.deepEqual(opts.extra?.chat_template_kwargs, { enable_thinking: true });
  assert.equal(opts.extra?.thinking_token_budget, R.A.cfg.thinkTokens);
  assert.equal(opts.maxTokens, R.A.cfg.thinkTokens + R.A.cfg.thinkAnswerTokens);
  assert.match(R.world(1), /I can eat[.].*Find a gooseberry bush/);
  checkPrivate(R);
});

test("p053 thinking rejects missing or malformed routes before inference", async () => {
  for (const bad of [{ model: "base" }, { via: "mixer" }, { kind: "control" }, null]) {
    const { R, route } = mixedStudent();
    if (bad) Object.assign(route, bad);
    else R.A.route = null;
    await R.A.startThinking();
    assert.equal(R.thinkCalls.length, 0);
    assert.equal(R.A.traceContractHeld(), true);
  }
});

test("p053 thinking validates the dispatched life even when interrupted after completion", async () => {
  for (const interrupted of [false, true]) {
    for (const servedModel of ["base", null, "agent-life-18-abcdef012345", "agent-life-17-abcdef012345"]) {
      const { R, route } = mixedStudent({ servedModel });
      await R.A.startThinking();
      const job = R.A.thinkJob;
      await job.promise;
      if (interrupted) R.A.interruptThinking(job, "new baby");
      else await R.agent.awaitReturn();
      assert.equal(R.thinkCalls.length, 1);
      assert.deepEqual(R.thinkCalls[0].opts.route, route);
      const row = R.lines.find(l => l.kind === "think")!;
      const accepted = servedModel === route.model;
      assert.equal(row.outcome, accepted ? interrupted ? "interrupted-kept" : "kept" : "unreadable");
      assert.equal(Boolean(row.set), accepted);
      assert.equal(R.A.traceContractHeld(), !accepted);
      checkPrivate(R);
    }
  }
});

test("an interrupted p053 stream logs its life route and keeps partial reasoning private", async () => {
  const { R, route } = mixedStudent();
  R.thinks[0] = { text: "", hang: true };
  await R.A.startThinking();
  const job = R.A.thinkJob;
  R.thinkCalls[0].opts.onProgress!(sentinel, 75, "");
  R.A.interruptThinking(job, "new baby");
  await job.promise;
  const row = R.lines.find(l => l.kind === "think")!;
  assert.equal(row.outcome, "interrupted");
  assert.equal(row.requestedModel, route.model);
  assert.equal(row.servedVia, "dense");
  assert.equal(row.excerpt, undefined);
  assert.equal(R.A.traceContractHeld(), false);
  checkPrivate(R);
});

test("p053 mixed actions require an actual dense route and reject another life's reply", async () => {
  for (const bad of [{ model: "base" }, { via: "mixer" }, { kind: "control" }, null]) {
    const { R, route } = mixedStudent();
    if (bad) Object.assign(route, bad);
    else R.A.route = null;
    assert.equal(await R.agent.decideTurn(), null);
    assert.equal(R.calls.length, 0);
    assert.equal(R.A.traceContractHeld(), true);
  }
  for (const servedModel of ["base", MATCHED_STUDENT_MODEL, "agent-life-18-abcdef012345"]) {
    const { R, route } = mixedStudent();
    const chat = R.A.llm.chat;
    R.A.llm.chat = async (messages: ChatMessage[], opts: ChatOptions) => ({ ...await chat(messages, opts), servedModel });
    assert.equal(await R.agent.decideTurn(), null);
    assert.equal(R.calls[0].opts.route?.model, route.model);
    assert.match(R.agent.lastProblem()!, /expected agent-life-17/);
    assert.equal(R.A.trace.turns.length, 0);
  }
});

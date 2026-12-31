import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { Llm, type ChatMessage, type ChatOptions, type LlmResult } from "./llm.ts";
import { P053_A0_SHA256, P053_B_SHA256 } from "./mixed-identity.ts";
import type { LifeRoute } from "./router.ts";
import { MATCHED_STUDENT_MODEL, readThinkingResult } from "./thinkturn.ts";
import { call, traceRig } from "./trace-rig.ts";

const gd = new GameData();
const sentinel = "REASONING_MUST_NOT_REACH_MEMORY";
const profiles = ["control", "mixed"] as const;
type Arm = typeof profiles[number];

function student(arm: Arm, enabled = true) {
  const mixed = arm === "mixed";
  const route: LifeRoute = {
    baseUrl: "https://pod.invalid/v1", pod: "pilot",
    ...(mixed ? { kind: "mixer", via: "dense", model: "agent-life-7-abcdef012345" }
      : { kind: "control", model: MATCHED_STUDENT_MODEL }),
  };
  const r = traceRig({
    gd, players: [{ id: 1, age: 20, female: true, held: 0, x: 0, y: 0 }],
    over: {
      studyArm: arm, llmModel: mixed ? "base" : MATCHED_STUDENT_MODEL,
      mixedIdentity: mixed ? { p053BSha256: P053_B_SHA256 } : null,
      studentLifeRoute: enabled, llmSideModel: "base", llmVisibleSideReplies: false,
      llmVisibleMemoryReplies: true, memoryYears: true, memoryYearBlocks: true, memoryBlockYears: 5,
      traceStrictReply: true, traceThought: "required", traceSingleSentence: true,
    },
    decisions: [call("think", {}, "I need a plan."), call("look", {}, "I should look.")],
    thinks: ['{"thought":"Water is close.","goal":"Find the pond."}'],
    hooks: { loginFailed: () => {} },
  });
  const handle = { route: () => route, wait: async () => route, held() {} };
  r.A.route = handle;
  const chat = r.A.llm.chat;
  const calls: ChatOptions[] = [];
  const served: { model?: string | null } = {};
  r.A.llm.chat = async (m: ChatMessage[], o: ChatOptions) => {
    calls.push(o);
    const result = await chat(m, o);
    return { ...result, servedModel: "model" in served ? served.model : o.route?.model,
      ...(o.isolated ? { reasoningText: sentinel } : {}) };
  };
  return { ...r, callsSent: calls, route, handle, served };
}

function firstYear(r: ReturnType<typeof student>): Promise<void> {
  r.A.mem.tick(0, 20);
  r.A.mem.add("I found a berry bush.");
  return r.A.mem.tick(60_000, 21);
}

async function twoYears(r: ReturnType<typeof student>) {
  await firstYear(r);
  r.A.mem.add("I saw a pond.");
  await r.A.mem.tick(120_000, 22);
}

test("the enabled student uses one route and pod for actions, reasoning, year lines and blocks in both arms", async () => {
  for (const arm of profiles) for (const enabled of [false, true]) {
    const r = student(arm, enabled);
    await twoYears(r);
    await r.A.mem.tick(120_001, 22);
    assert.equal(r.A.mem.years.length, 2);
    assert.equal(r.A.mem.blocks[0].years, 2);
    assert.deepEqual(r.lines.map(l => l.kind), ["yearline", "yearline", "yearblock"]);
    assert.equal((await r.agent.decideTurn())?.kind, "reply");
    await r.A.startThinking();
    await r.agent.awaitReturn();
    assert.equal((await r.agent.decideTurn())?.kind, "reply");
    const base = { model: "base", baseUrl: r.route.baseUrl, pod: r.route.pod };
    const memory = enabled ? r.route : base;
    const think = enabled || arm === "mixed" ? r.route : base;
    assert.deepEqual(r.callsSent.map(o => o.route), [memory, memory, memory, r.route, think, r.route]);
    for (const o of r.callsSent) {
      assert.equal(o.model, undefined);
      assert.equal(o.noFallback, true);
      assert.deepEqual(o.extra?.chat_template_kwargs, { enable_thinking: !!o.isolated });
    }
    assert.equal(r.thinkCalls[0].opts.stream, true);
    assert.match(r.world(1), /Find the pond/);
    assert.ok(!JSON.stringify([r.calls, r.A.history, r.A.trace, r.A.mem.entries, r.A.mem.years]).includes(sentinel));
    assert.equal(r.A.traceContractHeld(), false);
  }
});

test("a think stream cannot hide another model behind the expected model on a later chunk", async (t) => {
  let events: unknown[] = [];
  const mock = t.mock.method(globalThis, "fetch", async () =>
    new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n"));
  let sent = 0;
  for (const arm of profiles) for (const conflict of [-1, 0, 1, 2]) {
    const r = student(arm);
    r.A.llm = new Llm(r.A.cfg);
    const model = r.route.model;
    const other = arm === "control" ? "base" : "agent-life-8-abcdef012345";
    events = [
      { model, choices: [{ delta: { reasoning_content: sentinel } }] },
      { model, choices: [{ delta: { content: '{"thought":"Water is close.","goal":"Find the pond."}' }, finish_reason: "stop" }] },
      { model, choices: [], usage: { completion_tokens: 20 } },
    ].map((e, i) => i === conflict ? { ...e, model: other } : e);
    await r.A.startThinking();
    await r.agent.awaitReturn();
    assert.equal(mock.mock.callCount(), ++sent);
    assert.equal(r.A.traceContractHeld(), conflict >= 0);
    assert.equal(r.A.goal, conflict >= 0 ? null : "Find the pond.");
    assert.equal(r.lines.at(-1)?.servedModel, conflict >= 0 ? other : model);
  }
});

test("a response from base, a missing model or another life cannot populate student memories or a goal", async () => {
  for (const arm of profiles) for (const wrong of ["base", null, "agent-life-8-abcdef012345"]) {
    for (const kind of ["yearline", "yearblock", "think", "interrupted", "action"]) {
      const r = student(arm);
      if (kind === "yearblock") await twoYears(r);
      r.served.model = wrong;
      if (kind === "yearline" || kind === "yearblock") {
        if (kind === "yearline") await firstYear(r);
        else await r.A.mem.tick(120_001, 22);
        assert.equal(r.lines.at(-1)?.kind, kind);
        assert.match(r.lines.at(-1)?.error, /expected .* for memory/);
        assert.equal(r.A.mem.years.length, kind === "yearline" ? 0 : 2);
        assert.equal(r.A.mem.blocks[0]?.years ?? 0, kind === "yearline" ? 0 : 1);
      } else if (kind === "action") {
        assert.equal(await r.agent.decideTurn(), null);
      } else {
        await r.A.startThinking();
        const job = r.A.thinkJob;
        await job.promise;
        if (kind === "think") await r.agent.awaitReturn();
        else r.A.interruptThinking(job, "new baby");
        assert.equal(r.lines.at(-1)?.outcome, "unreadable");
        assert.equal(r.lines.at(-1)?.set, undefined);
        assert.equal(r.A.goal, null);
      }
      assert.equal(r.A.traceContractHeld(), true, arm + " " + kind);
      assert.ok(r.callsSent.every(o => o.route?.model === r.route.model));
    }
  }
});

test("no inference on missing, unregistered, base or wrong-kind routes", async () => {
  for (const arm of profiles) for (const bad of ["missing", "unready", "base", "kind", "adapter"]) {
    for (const kind of ["action", "think", "memory"]) {
      const r = student(arm);
      if (bad === "missing") r.A.route = null;
      if (bad === "unready") r.A.route = { route: () => null, wait: async () => null, held() {} };
      if (bad === "base") r.route.model = "base";
      if (bad === "kind") r.route.kind = arm === "mixed" ? "control" : "mixer";
      if (bad === "adapter") {
        if (arm === "mixed") r.route.via = "mixer";
        else r.route.model = "wrong-adapter";
      }
      if (kind === "action") assert.equal(await r.agent.decideTurn(), null);
      if (kind === "think") await r.A.startThinking();
      if (kind === "memory") await firstYear(r);
      assert.equal(r.callsSent.length, 0);
      assert.equal(r.A.traceContractHeld(), bad !== "unready");
    }
  }
  const outcome = readThinkingResult({ servedModel: MATCHED_STUDENT_MODEL } as LlmResult,
    { llmModel: MATCHED_STUDENT_MODEL, studentLifeRoute: true, thinkRememberMax: 0 });
  assert.ok(!outcome.ok && outcome.contractViolation);
});

test("a year queued just before a new life cannot dispatch on the replacement route", async () => {
  const r = student("mixed");
  const queued = firstYear(r);
  r.A.mem.reset(2);
  r.route.model = "agent-life-8-abcdef012345";
  await queued;
  assert.equal(r.callsSent.length, 0);
  await firstYear(r);
  assert.equal(r.callsSent[0].route?.model, r.route.model);
  assert.equal(r.A.mem.years.length, 1);
});

test("close cancels the recap before release, stale replies have no effect, reconnect retries on its own route", async () => {
  for (const died of [false, true]) {
    const r = student("mixed");
    let sent!: ChatOptions, resolve!: (value: LlmResult) => void;
    const chat = r.A.llm.chat;
    r.A.llm.chat = (_: ChatMessage[], opts: ChatOptions) => new Promise<LlmResult>(done => { sent = opts; resolve = done; });
    const writing = firstYear(r);
    await Promise.resolve();
    assert.equal(sent.signal?.aborted, false);
    assert.equal(sent.route, r.route);
    let closed = false;
    r.A.hooks.closeLife = () => {
      assert.equal(sent.signal?.aborted, true);
      closed = true;
    };
    r.game.world.dead = died;
    r.A.conn.closed = !died;
    await r.A.playLife(r.game.world, r.A.conn);
    assert.equal(closed, true);
    assert.equal(r.A.route, null);
    r.A.llm.chat = chat;
    r.game.world.dead = false;
    r.A.conn.closed = false;
    r.A.route = r.handle;
    if (died) {
      r.A.mem.reset(2);
      r.route.model = "agent-life-8-abcdef012345";
    }
    resolve({ servedModel: "base", text: "Old life.", finishReason: "stop" } as LlmResult);
    await writing;
    assert.equal(r.A.traceContractHeld(), false);
    assert.equal(r.A.mem.years.length, 0);
    assert.equal(r.lines.length, 0);
    await r.A.mem.tick(60_001, 21);
    assert.equal(r.A.mem.years.length, died ? 0 : 1);
    if (!died) assert.equal(r.callsSent[0].route?.model, r.route.model);
  }
});

test("a lost registration triggers recovery of the same route without a fallback request", async () => {
  const r = student("mixed");
  const lost: string[] = [];
  r.A.route.lost = (model: string) => lost.push(model);
  const sent: ChatOptions[] = [];
  r.A.llm.chat = async (_: ChatMessage[], o: ChatOptions) => {
    sent.push(o);
    throw Object.assign(new Error("unknown agent model"), { status: 404 });
  };
  await firstYear(r);
  assert.deepEqual(lost, [r.route.model]);
  assert.deepEqual(sent.map(o => o.route?.model), [r.route.model]);
  assert.equal(r.A.mem.years.length, 0);
  assert.equal(r.A.traceContractHeld(), false);
});

test("a replacement life cannot inherit a pending action or the result of an old registration wait", async () => {
  for (const kind of ["action", "think"]) {
    const r = student("mixed");
    r.A.route.wait = async () => {
      r.A.route = { ...r.handle, route: () => ({ ...r.route, model: "other" }) };
      return r.route;
    };
    if (kind === "action") assert.equal(await r.agent.decideTurn(), null);
    else await r.A.startThinking();
    assert.equal(r.callsSent.length, 0);
  }
  const r = student("mixed");
  let resolve!: (value: LlmResult) => void;
  const sent = new Promise<ChatOptions>(notify => {
    r.A.llm.chat = (_: ChatMessage[], opts: ChatOptions) => new Promise<LlmResult>(done => {
      resolve = done;
      notify(opts);
    });
  });
  const pending = r.agent.decideTurn();
  const request = await sent;
  r.game.world.dead = true;
  await r.A.playLife(r.game.world, r.A.conn);
  assert.equal(request.signal?.aborted, true);
  resolve({ servedModel: "base", finishReason: "stop" } as LlmResult);
  assert.equal(await pending, null);
  assert.equal(r.A.traceContractHeld(), false);
  assert.equal(r.A.trace.turns.length, 0);
});

test("settings require a matched student and strict replies, preserving the single fixed-model binding", () => {
  const config = new URL("../config.ts", import.meta.url).href;
  const source = new URL("./thinkturn.ts", import.meta.url).href;
  const check = (over: Record<string, string>, bind = false) => spawnSync(process.execPath, [
    "--import", "tsx", "--input-type=module", "-e",
    `import {registerHooks} from 'node:module';
    if (${bind}) registerHooks({load(url,ctx,next) {
      const got=next(url,ctx);
      if (url!=="${source}") return got;
      const s=String(got.source);
      if(s.split("${MATCHED_STUDENT_MODEL}").length!==2) throw Error('ambiguous student model binding');
      return {...got, source:s.replace("${MATCHED_STUDENT_MODEL}","test-gameplay")};
    }});
    const {config} = await import("${config}");
    console.log(config.studentLifeRoute);`,
  ], { cwd: new URL("../../", import.meta.url), encoding: "utf8", env: {
    TMPDIR: process.env.TMPDIR, TSX_DISABLE_CACHE: "1", OHOL_NO_DOTENV: "1",
    LLM_MODEL: MATCHED_STUDENT_MODEL, STUDY_ARM: "control", LLM_SIDE_MODEL: "base",
    TURN_CLOCK: "1", THINK_TURN: "1", TRACE_FORMAT: "1", TRACE_STRICT_REPLY: "1", TRACE_THOUGHT: "required",
    LLM_REASONING_STYLE: "vllm", LLM_VISIBLE_MEMORY_REPLIES: "1",
    EXCLUSIVE_ACTIONS: "1", ACTION_LIST: "0", PERSON_NAMES: "1", ...over,
  } });
  const active = { STUDENT_LIFE_ROUTE: "1" };
  const mixed = {
    ...active, STUDY_ARM: "mixed", LLM_MODEL: "base", MIXER_SET: "raw",
    MIXED_P053_B_SHA256: P053_B_SHA256, MIXED_A0_SHA256: P053_A0_SHA256, MIXED_ISOLATION_AUDIT: "1",
    MIXED_SCALING_VERSION: "fixture", MIXED_SCALING_SHA256: "b".repeat(64),
    MIXED_POLES_B_SHA256: [..."OCEAN"].flatMap(k => ["low","high"].map(end => k + "_" + end + ":" + "c".repeat(64))).join(","),
  };
  assert.equal(check({}).stdout.trim(), "false");
  assert.equal(check({ STUDENT_LIFE_ROUTE: "0" }).stdout.trim(), "false");
  for (const env of [active, mixed]) {
    const result = check(env);
    assert.equal(result.stdout.trim(), "true", result.stderr);
  }
  const bound = check({ ...active, LLM_MODEL: "test-gameplay" }, true);
  assert.equal(bound.stdout.trim(), "true", bound.stderr);
  assert.match(check({ ...mixed, MIXED_ISOLATION_AUDIT: "0" }).stderr, /MIXED_ISOLATION_AUDIT=1/);
  for (const [key, value] of Object.entries({
    STUDENT_LIFE_ROUTE: "yes", STUDY_ARM: "mixed", LLM_MODEL: "base", THINK_MODEL: "base",
    LLM_SIDE_MODEL: "other", LLM_VISIBLE_SIDE_REPLIES: "1", LLM_VISIBLE_MEMORY_REPLIES: "0",
    TRACE_STRICT_REPLY: "0", THINK_TURN: "0",
  })) {
    const result = check({ ...active, [key]: value });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /STUDENT_LIFE_ROUTE/, key);
  }
});

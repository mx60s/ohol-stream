import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Config } from "../config.ts";
import { GameData } from "../game/gameData.ts";
import { traceProbe } from "../tools/mode-probe.ts";
import { consistency, effective } from "../tools/study-config.ts";
import { traceProbeRequest } from "./agent.ts";
import { replayFields } from "./replaylog.ts";
import { TRACE_SYSTEM, TRACE_SYSTEM_THOUGHT_REQUIRED, traceSystem } from "./trace.ts";
import { call, traceRig } from "./trace-rig.ts";

const sentence = "Before starting a timed task, gather the supplies you’ll need for the whole sequence and bring them close together at the work site.";
const treatment = TRACE_SYSTEM_THOUGHT_REQUIRED + "\n\n" + sentence;
const timing = "Some crafts have steps that must be done quickly once you start. It can help to plan ahead and gather what you’ll need in one place.";
const paragraph = "When you find a good place to live, consider making it a home base. Bring useful supplies back there to share. Communities may run out of nearby food if other methods besides foraging aren't established, and you'll need to migrate.";
const community = "Over generations, a community may need to store food, organize supply routes, develop tools and new ways of working, raise children, pass on skills, hunt, or defend itself. People can share these tasks. Consider sharing what you discover with others, including younger generations.";
const communityOnly = TRACE_SYSTEM_THOUGHT_REQUIRED + "\n\n" + community;
const communityHome = communityOnly + "\n\n" + paragraph;
const homeOnly = TRACE_SYSTEM_THOUGHT_REQUIRED + "\n\n" + paragraph;
const together = homeOnly + "\n\n" + timing;
const reply = { text: call("look", {}, "I will look."), model: "fake", finishReason: "stop",
  latencyMs: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 };

test("each optional prompt appears once in real ordinary and think requests, with identical tools and observations", async () => {
  const gd = new GameData();
  const lives = [];
  for (const [flags, system] of [
    [{}, TRACE_SYSTEM_THOUGHT_REQUIRED],
    [{ tracePrepareSupplies: true }, treatment],
    [{ traceCommunity: true }, communityOnly],
    [{ traceCommunity: true, traceHomeBase: true }, communityHome],
    [{ traceHomeBase: true }, homeOnly],
    [{ traceHomeBase: true, traceTimedCrafts: true }, together],
    [{ traceTimedCrafts: true }, TRACE_SYSTEM_THOUGHT_REQUIRED + "\n\n" + timing],
  ] as const) {
    const r = traceRig({
      gd, players: [{ id: 1, x: 0, y: 0, age: 20, female: true, held: 0 }],
      over: { thinkTurns: 2, traceStrictReply: true, traceSingleSentence: true, traceThought: "required", ...flags },
      decisions: [call("think", {}, "I want time to think."), reply.text],
      thinks: ['{"goal":"Find someone to talk to."}'],
    });
    await r.until(() => r.calls.length >= 2);
    assert.equal(r.thinkCalls.length, 1);
    const requests = [...r.calls.slice(0, 2), ...r.thinkCalls];
    for (const { messages } of requests) {
      assert.deepEqual(messages[0], { role: "system", content: system });
      const text = messages.map(m => m.content).join("\n");
      assert.equal(text.split(sentence).length - 1, Number(system === treatment));
      assert.equal(text.split(community).length - 1, Number(system.includes(community)));
      assert.doesNotMatch(text, /Establishing different roles/i);
      assert.equal(text.split("Consider sharing what you discover with others, including younger generations.").length - 1, Number(system.includes(community)));
      assert.equal(text.split(paragraph).length - 1, Number(system.includes(paragraph)));
      assert.equal(text.split(timing).length - 1, Number(system.includes(timing)));
      const logged = replayFields({ ...reply, sentMessages: messages }, null);
      const sha = createHash("sha256").update(system).digest("hex");
      assert.equal(logged.systemSha, sha);
      assert.deepEqual(logged.messages?.[0], { role: "system", sha });
    }
    lives.push(requests.map(({ messages, opts }) => ({ conversation: messages.slice(1), extra: opts.extra })));
  }
  assert.deepEqual(lives[1], lives[0]);
  for (const life of lives.slice(2)) assert.deepEqual(life, lives[0]);
});

test("all trace thought formats preserve the control and sample-backed probes stay in their own condition", () => {
  assert.equal(traceSystem(undefined), TRACE_SYSTEM);
  for (const thought of ["arg", "required", "text"]) {
    const base = traceSystem(thought);
    assert.equal(traceSystem(thought, false), base);
    const book = traceSystem(thought, false, false, false, true);
    assert.equal(traceSystem(thought, false, true, false, true, false), book + "\n\n" + paragraph);
    assert.equal(traceSystem(thought, false, true, false, true, true), [book, community, paragraph].join("\n\n"));
    assert.equal(traceSystem(thought, true), base + "\n\n" + sentence);
    assert.equal(traceSystem(thought, false, true), base + "\n\n" + paragraph);
    assert.equal(traceSystem(thought, true, true), base + "\n\n" + sentence + "\n\n" + paragraph);
  }
  const sample = traceProbeRequest({ traceThought: "required" }).messages;
  const on = { traceThought: "required", tracePrepareSupplies: true };
  const active = traceProbeRequest(on, sample).messages;
  assert.equal(active[0].content, treatment);
  assert.equal(traceProbeRequest(on, active).messages, active);
  assert.equal(traceProbeRequest({ traceThought: "required" }, active).messages[0].content, TRACE_SYSTEM_THOUGHT_REQUIRED);
  const home = { traceThought: "required", traceHomeBase: true };
  const homeSample = traceProbeRequest(home, active).messages;
  assert.equal(homeSample[0].content, homeOnly);
  assert.equal(traceProbeRequest(home, homeSample).messages, homeSample);
  assert.equal(traceProbeRequest(on, homeSample).messages[0].content, treatment);
  const shared = traceProbeRequest({ ...home, traceCommunity: true }, homeSample).messages;
  assert.equal(shared[0].content, communityHome);
  assert.equal(traceProbeRequest(home, shared).messages[0].content, homeOnly);
});

test("teacher-matched overlays serialize the opt-in and preserve the strict grammar and both probe prompts", () => {
  const study = fileURLToPath(new URL("../../../deploy/study/", import.meta.url));
  const profile = JSON.parse(readFileSync(path.join(study, "teacher-student-profile.json"), "utf8"));
  const dir = mkdtempSync(path.join(tmpdir(), "trace-supplies-"));
  try {
    const overlay = path.join(dir, "fixture.env"), flag = path.join(dir, "switch.env");
    const settings = { ...profile.settings, ...profile.baseline20, ...profile.baseline21, AUTO_FORAGE: "0" };
    writeFileSync(overlay, Object.entries(settings).map(([k, v]) => k + "=" + v).join("\n"));
    const files = ["shared", "control", "pilot", "fly-pilot", "pilot-repeat", "teacher-matched"]
      .map(f => path.join(study, f + ".env")).concat(overlay);
    const control = effective(files);
    writeFileSync(flag, "TRACE_PREPARE_SUPPLIES=1\n");
    const treated = effective([...files, flag]);
    assert.throws(() => effective([flag]), /TRACE_PREPARE_SUPPLIES=1 requires TRACE_FORMAT=1/);
    writeFileSync(flag, "TRACE_HOME_BASE=1\n");
    const home = effective([...files, flag]);
    assert.throws(() => effective([flag]), /TRACE_HOME_BASE=1 requires TRACE_FORMAT=1/);
    writeFileSync(flag, "TRACE_COMMUNITY=1\n");
    const communityState = effective([...files, flag]);
    assert.throws(() => effective([flag]), /TRACE_COMMUNITY=1 requires TRACE_FORMAT=1/);
    writeFileSync(flag, "TRACE_COMMUNITY=yes\n");
    assert.throws(() => effective([flag]), /TRACE_COMMUNITY must be 0 or 1/);
    writeFileSync(flag, "TRACE_COMMUNITY=1\nTRACE_HOME_BASE=1\n");
    const sharedHome = effective([...files, flag]);
    writeFileSync(flag, "TRACE_TIMED_CRAFTS=yes\n");
    assert.throws(() => effective([flag]), /TRACE_TIMED_CRAFTS must be 0 or 1/);
    writeFileSync(flag, "TRACE_PREPARE_SUPPLIES=1\nTRACE_TIMED_CRAFTS=1\n");
    assert.throws(() => effective([...files, flag]), /only one timing paragraph/);
    writeFileSync(flag, "TRACE_HOME_BASE=1\nTRACE_TIMED_CRAFTS=1\n");
    const joint = effective([...files, flag]);
    assert.throws(() => effective([flag]), /TRACE_TIMED_CRAFTS=1 requires TRACE_FORMAT=1/);
    const off = control.config as Config, on = treated.config as Config;
    assert.equal(off.tracePrepareSupplies, false);
    assert.equal(off.traceHomeBase, false);
    assert.equal(off.traceCommunity, false);
    assert.deepEqual(communityState.config, { ...off, traceCommunity: true });
    assert.deepEqual(on, { ...off, tracePrepareSupplies: true });
    assert.deepEqual(home.config, { ...off, traceHomeBase: true });
    for (const [state, expected] of [[control, TRACE_SYSTEM_THOUGHT_REQUIRED], [treated, treatment], [home, homeOnly], [communityState, communityOnly], [sharedHome, communityHome], [joint, together]] as const) {
      assert.deepEqual(consistency(state), []);
      const cfg = state.config as Config;
      const mode = traceProbe(cfg), probe = traceProbeRequest(cfg);
      assert.equal(mode.system, expected);
      assert.equal(mode.first[0].content, expected);
      assert.equal(mode.second[0].content, expected);
      assert.equal(probe.messages[0].content, expected);
      assert.equal(probe.opts.strictTraceEnvelope, true);
      assert.ok(probe.valid(reply));
      assert.deepEqual(probe.opts, traceProbeRequest(off).opts);
    }
    writeFileSync(flag, "TRACE_PREPARE_SUPPLIES=yes\n");
    assert.throws(() => effective([flag]), /TRACE_PREPARE_SUPPLIES must be 0 or 1/);
    writeFileSync(flag, "TRACE_HOME_BASE=yes\n");
    assert.throws(() => effective([flag]), /TRACE_HOME_BASE must be 0 or 1/);
    writeFileSync(flag, "TRACE_PREPARE_SUPPLIES=0\nTRACE_HOME_BASE=0\nTRACE_COMMUNITY=0\n");
    assert.deepEqual(effective([...files, flag]).config, off);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

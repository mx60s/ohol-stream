import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FULL_SPEECH_RULE, SPEECH_BY_AGE, fullSpeech, fullSpeechAt } from "./speech.ts";
import { Body, sayLimit } from "./body.ts";
import { phraseKind } from "../agent/phrases.ts";
import type { LlmResult } from "../agent/llm.ts";
import { GameData } from "./gameData.ts";
import { FakeGame } from "./fakeGame.ts";
import { FULL_SPEECH, config } from "../config.ts";
import { systemPromptFor } from "../agent/prompt.ts";
import { reviewSpeech, namingSayAfterStep } from "../agent/naming.ts";
import { traceRig, call } from "../agent/trace-rig.ts";
import { parseStrictTraceReply, toolStage, traceTools, traceAction, type ToolDef } from "../agent/trace.ts";
import { NOTICE, readMemory, resultText } from "../agent/traceview.ts";
import { stageLine, STAGE_STEPS } from "../agent/lifestages.ts";
import { sayLimits, buildAgentSpec } from "../agentspec.ts";

const kiln = "SORA, I'm 59 and will die at 60. You must keep the fire alive - add Kindling every 25 turns. Make Kindling with Hatchet on Straight Branch. Kiln is at (-502,294). This is our home - keep it going!";
const mia = "SAKURA, I'm 57 and will die at 60. You must take care of HANA and KIRA. Keep foraging at the gooseberry bushes and the spring. The wheat needs to grow.";

test("full speech preserves ages, counts, relative directions and ordinary words", () => {
  for (const line of [mia, "40 tiles north and 10 west", "I have 2, 3 more needed", "2 or 3", "Age 14-40", "F", "57"]) {
    assert.deepEqual(fullSpeech(line), { wire: line.toUpperCase(), said: line.toUpperCase(), cut: false, coordinates: false });
  }
  assert.equal(fullSpeech("I’m 57.").said, "I'M 57.");
  assert.doesNotMatch(fullSpeech("A#B +CUE+\n*map").wire, /[#*+\n]/);
});

test("coordinates and coordinate-only lines survive full speech without becoming commands", () => {
  for (const location of [
    "(0,0)", "(42, 19)", "(-510, 293)", "-510, 293", "510,-293", "510, 293", "42,19",
    "510 -293", "-510 293", "X 510 Y 293", "X510Y293", "X 24", "Y -5",
  ]) {
    for (const line of [location, "2 BOWLS " + location + " CARRY 4"]) {
      assert.deepEqual(fullSpeech(line), { wire: line, said: line, cut: false, coordinates: true });
    }
  }
  for (const [input, expected] of [
    ["(−510, 293)", "(-510, 293)"], ["[510 293]", "(510 293)"], ["{-510,293}", "(-510,293)"],
    ["+2, +3", "2,3"], ["X=-510, Y=293", "X -510, Y 293"], ["X: 510 Y: 293", "X 510 Y 293"],
    ["Y=293 X=-510", "Y 293 X -510"], ["X=24 and Y=-5", "X 24 AND Y -5"],
  ]) {
    const result = fullSpeech(input);
    assert.deepEqual(result, { wire: expected, said: expected, cut: false, coordinates: true });
    assert.deepEqual(fullSpeech(result.wire), result);
  }
  const long = "A".repeat(198) + "(-510, 293)";
  assert.deepEqual(fullSpeech(long), { wire: long, said: long.slice(0, 200), cut: true, coordinates: true });
  assert.equal(fullSpeech("Here (-510, 293), there [510 293]").said, "HERE (-510, 293), THERE (510 293)");
});

// Config and tool definitions are process-wide. Probe fresh processes, without
// inheriting local settings. FakeGame and traceRig use no sockets or model.
function probe(setting: string, ...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", ...args], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8", timeout: 20000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, OHOL_NO_DOTENV: "1", OHOL_SETTING_mtsFullSpeech: setting },
  });
}

test("full speech is opt-in and rejects a mismatched setting", () => {
  const source = 'import {sayLimit} from "./src/game/body.ts"; console.log([0,3,16,59].map(sayLimit).join(","))';
  assert.equal(probe("0", "--input-type=module", "-e", source).stdout.trim(), "1,4,66,87");
  assert.match(probe("2", "--input-type=module", "-e", source).stderr, /OHOL_SETTING_mtsFullSpeech must be 0 or 1/);
});

test("a fresh full-speech game matches the prompt, decoder, commands, receipt, hearing and memory", async () => {
  if (!FULL_SPEECH) {
    const child = probe("1", fileURLToPath(import.meta.url));
    assert.equal(child.status, 0, child.stdout + child.stderr);
    return;
  }
  const gd = new GameData();
  const baby = { id: 1, age: 0.1, held: 0, x: 0, y: 0, female: true, motherId: 2 };
  for (const age of [0, 0.9, 1, 2, 3, 4, 4.99, 4.9999999999]) {
    const limit = Math.floor(age) + 1;
    assert.equal(sayLimit(age), limit);
    assert.ok(!fullSpeechAt(age));
    const tools = traceTools({ age, thinkTurns: 3 });
    assert.equal(tools.find(t => t.function.name === "say")!.function.description, "Say these words aloud. People within 16 tiles hear you.");
    const tagged = call("say", { text: "A".repeat(limit + 1) }, "I will speak.");
    assert.ok(!parseStrictTraceReply({ text: tagged, finishReason: "stop" } as LlmResult, tools, sayLimit(age)).ok);
    const game = new FakeGame(gd, 1, 5, () => 500);
    game.addPlayer({ ...baby, age });
    game.start();
    const body = new Body(game.conn, game.world, gd);
    assert.equal(body.say("27"), "said nothing (numbers can't be spoken)");
    assert.equal(body.say("MAMA 2 FOOD"), `said "${"MAMA FOOD".slice(0, limit)}" (cut off: at your age you can only say ${limit} letters) (numbers can't be spoken: they were left out)`);
    assert.equal(game.sent.at(-1), "SAY 0 0 MAMA FOOD");
    assert.equal(body.say("F"), 'said "F"');
  }
  assert.equal(toolStage(4.99), 3);
  assert.equal(toolStage(5), 5);
  for (const age of [5, 5.01, 8, 9, 15, 16, 20, 40, 57, 59, 59.99]) {
    assert.equal(sayLimit(age), 200);
    const tools = traceTools({ age, thinkTurns: 3 });
    assert.ok(tools.find(t => t.function.name === "say")!.function.description.includes(FULL_SPEECH_RULE));
    const game = new FakeGame(gd);
    game.addPlayer({ ...baby, age });
    game.start();
    const body = new Body(game.conn, game.world, gd);
    for (const text of [mia, kiln, "X".repeat(200)]) {
      const tagged = call("say", { text }, "I will speak.");
      const parsed = parseStrictTraceReply({ text: tagged, finishReason: "stop" } as LlmResult, tools, sayLimit(age));
      assert.ok(parsed.ok);
      const applied = traceAction(parsed.call, ["say"]);
      assert.ok("action" in applied);
      assert.equal(applied.action.text, text);
      assert.equal(body.say(text), 'said "' + text.toUpperCase() + '"');
      assert.equal(game.sent.at(-1), "SAY 0 0 " + text.toUpperCase());
      game.world.handle({ type: "PS", says: [{ id: 2, isCurse: false, text: text.toUpperCase() }] });
      assert.equal(game.world.heard.at(-1)!.text, text.toUpperCase());
    }
    const long = { thought: "", name: "say", args: { text: "A".repeat(201) } };
    const rejected = traceAction(long, ["say"]);
    assert.ok("error" in rejected);
    assert.match(rejected.error, /Try say again with at most 200/);
    assert.match(resultText("say", body.say(long.args.text)), /cut off at 200 characters/);
    assert.equal(body.say("(-510, 293)"), 'said "(-510, 293)"');
    assert.equal(game.sent.at(-1), "SAY 0 0 (-510, 293)");
    assert.equal(resultText("say", body.say("2 bowls (-510, 293)")), 'You said "2 BOWLS (-510, 293)".');
    assert.equal(game.sent.at(-1), "SAY 0 0 2 BOWLS (-510, 293)");
    assert.match(body.say("ORDER, dig"), /no followers/);
    assert.doesNotMatch(body.say("ORDER, dig (-510, 293)"), /followers/);
    game.world.self!.held = { id: gd.idByName("Blank Paper with Charcoal")!, contained: [] };
    assert.match(body.say("Kiln at (-502,293)"), /KILN AT \(-502,293\).*it was written/);
    assert.match(body.say("A".repeat(127)), /it was written/);
    assert.match(resultText("say", body.say(mia)), /Nothing was written. Writing is limited to 127/);
  }

  assert.equal(phraseKind("I'M 57 AND WILL DIE AT 60"), null);
  assert.equal(phraseKind("YOU ARE 2 NOW"), null);
  const ctx = { unnamedEve: false, unnamedBaby: { female: true }, takenSurnames: [], familyFirstNames: new Set(["MIA"]) };
  const ordinary = reviewSpeech("YOU ARE MIA", ctx, true);
  assert.ok(ordinary.ok);
  assert.equal(ordinary.say, "YOU ARE MIA II");
  const located = "YOU ARE MIA (-510,293)";
  assert.deepEqual(reviewSpeech(located, ctx, true), { ok: true, say: located });
  assert.equal(namingSayAfterStep(located, [{ type: "pick_up_baby" }], false, true), -1);
  assert.match(NOTICE.speech(1, 2), /At 1 you can say about 2/);
  assert.equal(NOTICE.speech(5, 200), FULL_SPEECH_RULE);
  assert.ok(sayLimits().every(row => row.letters === (row.age < 5 ? row.age + 1 : 200)));
  assert.ok(stageLine(STAGE_STEPS.find(s => s.age === 5)!, false)?.includes(FULL_SPEECH_RULE));
  assert.match(buildAgentSpec(config, null).systemPrompt, /up to 200 characters/);
  for (const promptBaseline of ["new", "playbook"] as const) {
    for (const exclusiveActions of [true, false]) {
      const system = systemPromptFor({ ...config, promptBaseline, exclusiveActions });
      assert.ok(system.includes(SPEECH_BY_AGE));
      assert.doesNotMatch(system, /1 letter|1-2 letters|Speech grows|Numbers can't|Digits are removed|coordinates are removed/);
    }
  }

  const r = traceRig({ gd, players: [{ ...baby, age: 20 }], decisions: [
    call("say", { text: mia }), call("say", { text: located }), call("say", { text: "(-510,293)" }), call("look"),
  ] });
  await r.until(() => r.calls.length >= 4);
  assert.match(r.world(1), /I'M 57 AND WILL DIE AT 60.*THE WHEAT NEEDS TO GROW/);
  assert.match(r.world(2), /You said "YOU ARE MIA \(-510,293\)"/);
  assert.match(r.world(3), /You said "\(-510,293\)"/);
  assert.doesNotMatch(r.world(2) + r.world(3), /coordinates were left out|You said nothing/);
  assert.ok(!r.events.some(e => e.kind === "phrase"));
  const mem = readMemory(JSON.parse(JSON.stringify(r.A.trace.mem)));
  assert.ok(!mem.learned.some(m => m.key === "coordinates"));
  assert.ok(!mem.learned.some(m => m.key === "numbers"));
  assert.doesNotMatch(JSON.stringify(mem), /Numbers cannot|length grows/);
  await checkKilnHandoff(gd);
  await checkInfantSpeech(gd);
  await checkFifthBirthday(gd);
});

// Reproduce the West 86 handoff in the receiving agent's actual model input.
async function checkKilnHandoff(gd: GameData) {
  const r = traceRig({
    gd, players: [
      { id: 1, age: 20, held: 0, x: 0, y: 0, female: true },
      { id: 2, age: 59, held: 0, x: 1, y: 0, female: true },
    ],
    decisions: [call("look"), call("look")],
  });
  const w = r.game.world;
  w.handle({ type: "PS", says: [{ id: 2, isCurse: false, text: fullSpeech(kiln).said }] });
  r.A.heardLine(w, w.heard.at(-1));
  await r.until(() => r.calls.length >= 2);
  assert.ok(r.world(0).includes(kiln.toUpperCase()), r.world(0));
}

// Pass real PS messages through the world and salience hooks. Assert what
// the listener's model actually receives, including a cry in the same turn.
async function checkInfantSpeech(gd: GameData) {
  const message = "M";
  for (const [mine, food] of [[true, 1], [false, 1], [true, 4]] as const) {
    const r = traceRig({
      gd, players: [
        { id: 1, age: 30, held: 0, x: 0, y: 0, female: true },
        { id: 2, age: 0.1, held: 0, x: 1, y: 0, female: true, motherId: mine ? 1 : 3 },
      ],
      hooks: { foodOf: (id: number) => id === 2 ? { food, cap: 4 } : null },
      decisions: [call("look"), call("look")],
    });
    const w = r.game.world;
    for (const text of ["F", message]) {
      w.handle({ type: "PS", says: [{ id: 2, isCurse: false, text }] });
      r.A.heardLine(w, w.heard.at(-1));
    }
    assert.equal(r.A.pending.some((s: { addressed?: boolean }) => s.addressed), false);
    assert.equal(r.A.pending.some((s: { urgent: boolean }) => s.urgent), mine && food === 1);
    await r.until(() => r.calls.length >= 2);
    const heard = r.world(0).split("\n").find(line => line.startsWith("Meanwhile:"))!;
    assert.equal(heard.includes(`said "${message}"`), food > 2, "stock hungry sounds become a single alert");
    if (food === 1) {
      assert.match(heard, /crying with hunger/);
      assert.doesNotMatch(heard, /"F"/);
      assert.equal(heard.includes("Pick her up to feed her."), mine);
    } else {
      assert.match(heard, /said "F".*She is not hungry/);
      assert.doesNotMatch(heard, /crying with hunger/);
    }
    assert.ok(!r.world(1).includes(`said "${message}"`), "the next update does not repeat the quote");
  }
}


// The player is four in the first two requests. Each turn advances by 0.04 years.
async function checkFifthBirthday(gd: GameData) {
  const r = traceRig({
    gd, players: [{ id: 1, age: 4.945, x: 0, y: 0, held: 0, female: true, motherId: 2 }],
    decisions: [call("say", { text: "BERRIES 2 NORTH" }), call("say", { text: "WATER 3 WEST" }),
      call("say", { text: "MAMA 2 WATER!" }), call("recall"), call("look")],
  });
  await r.until(() => r.calls.length >= 5);
  const describe = (i: number) => (r.calls[i].opts.extra as {tools: ToolDef[]}).tools.find(t => t.function.name === "say")!.function.description;
  assert.ok(!describe(1).includes(FULL_SPEECH_RULE));
  assert.ok(describe(2).includes(FULL_SPEECH_RULE));
  assert.match(r.world(1), /You can say about 5 letters.*\nNumbers cannot be spoken before age 5/);
  assert.match(r.world(2), /That line was limited to 5 letters/);
  assert.match(r.world(2), /You are now 5. You can say up to 200 characters/);
  assert.match(r.world(2), /including numbers and map coordinates/);
  assert.match(r.world(3), /You said "MAMA 2 WATER!"/);
  assert.match(r.world(4), /You are now 5. You can say up to 200 characters/);
  assert.doesNotMatch(r.world(4), /5 letters|Numbers cannot|length grows/);
  const restored = readMemory(JSON.parse(JSON.stringify(r.A.trace.mem)));
  assert.ok(!restored.learned.some(m => m.key === "numbers" || m.key === "speech"));
  assert.equal(restored.speech, null);
  assert.ok(restored.learned.some(m => m.key === "age:5"));
  const old = { age: 4, speech: 5, learned: [{ key: "numbers", text: "Before five" }], told: ["numbers"] };
  assert.deepEqual(readMemory(old).learned, old.learned);
  assert.equal(readMemory(old).speech, 5);
  assert.deepEqual(readMemory({ ...old, age: 5 }).learned, []);
  const earlier = readMemory({ age: 42, told: ["coordinates", "age:5"], learned: [
    { key: "coordinates", text: "Map coordinates were left out." },
    { key: "age:5", text: "You are now 5. You can say up to 200 characters. Numbers are allowed, but map coordinates are removed." },
    { key: "other", text: "Keep this." },
  ] });
  assert.deepEqual(earlier.told, ["age:5"]);
  assert.deepEqual(earlier.learned, [{ key: "age:5", text: NOTICE.birthday(5, true) }, { key: "other", text: "Keep this." }]);
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FULL_SPEECH_RULE, fullSpeech } from "./speech.ts";
import { Body, sayLimit } from "./body.ts";
import { phraseKind } from "../agent/phrases.ts";
import type { LlmResult } from "../agent/llm.ts";
import { GameData } from "./gameData.ts";
import { FakeGame } from "./fakeGame.ts";
import { FULL_SPEECH, config } from "../config.ts";
import { systemPromptFor } from "../agent/prompt.ts";
import { reviewSpeech, namingSayAfterStep } from "../agent/naming.ts";
import { traceRig, call } from "../agent/trace-rig.ts";
import { parseStrictTraceReply, traceTools, traceAction } from "../agent/trace.ts";
import { NOTICE, readMemory, resultText } from "../agent/traceview.ts";
import { sayLimits, buildAgentSpec } from "../agentspec.ts";

const mia = "SAKURA, I'm 57 and will die at 60. You must take care of HANA and KIRA. Keep foraging at the gooseberry bushes and the spring. The wheat needs to grow.";

test("full speech preserves ages, counts, relative directions and ordinary words", () => {
  for (const line of [mia, "40 tiles north and 10 west", "I have 2, 3 more needed", "2 or 3", "Age 14-40", "F", "57"]) {
    assert.deepEqual(fullSpeech(line), { wire: line.toUpperCase(), said: line.toUpperCase(), cut: false, coordinates: false });
  }
  assert.equal(fullSpeech("I’m 57.").said, "I'M 57.");
  assert.doesNotMatch(fullSpeech("A#B +CUE+\n*map").wire, /[#*+\n]/);
});

test("full speech masks coordinate forms before the 200-character cut, without forwarding the original numbers", () => {
  for (const location of [
    "(42, 19)", "[-510 293]", "{510, 293}", "-510, 293", "510,-293", "510, 293", "42,19",
    "510 -293", "-510 293", "(−510, 293)", "+510, +293", "X=-510, Y=293", "X: 510 Y: 293",
    "Y=293 X=-510", "X 510 Y 293", "X510Y293", "(X=510, Y=293)", "X=24", "Y=-5",
  ]) {
    const r = fullSpeech("2 bowls " + location + " carry 4");
    assert.equal(r.said, "2 BOWLS ... CARRY 4", location);
    assert.equal(r.wire, "2 BOWLS (0,0) CARRY 4", location);
    assert.deepEqual(fullSpeech(r.wire), r);
  }
  assert.equal(fullSpeech("X=24 and Y=-5").said, "... AND ...");
  assert.equal(fullSpeech("Here (-510, 293), there [510 293]").said, "HERE ..., THERE ...");
  assert.equal(fullSpeech("A".repeat(198) + "(-510, 293)").said, "A".repeat(198) + "..");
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
  for (const age of [0, 1, 2, 3, 8, 9, 15, 16, 20, 40, 57, 59, 59.99]) {
    assert.equal(sayLimit(age), 200);
    const tools = traceTools({ age, thinkTurns: 3 });
    assert.ok(tools.find(t => t.function.name === "say")!.function.description.includes(FULL_SPEECH_RULE));
    const game = new FakeGame(gd);
    game.addPlayer({ ...baby, age });
    game.start();
    const body = new Body(game.conn, game.world, gd);
    for (const text of [mia, "X".repeat(200)]) {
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
    assert.equal(body.say("(-510, 293)"), "said nothing (only coordinates)");
    assert.equal(game.sent.length, 3, "no SAY for a coordinate-only line");
    assert.equal(resultText("say", body.say("2 bowls (-510, 293)")), 'You said "2 BOWLS ...". The coordinates were left out.');
    assert.equal(game.sent.at(-1), "SAY 0 0 2 BOWLS (0,0)");
    assert.match(body.say("ORDER, dig"), /no followers/);
    assert.doesNotMatch(body.say("ORDER, dig (-510, 293)"), /followers/);
    game.world.self!.held = { id: gd.idByName("Blank Paper with Charcoal")!, contained: [] };
    assert.match(body.say("A".repeat(127)), /it was written/);
    assert.match(resultText("say", body.say(mia)), /Nothing was written. Writing is limited to 127/);
  }

  assert.equal(phraseKind("I'M 57 AND WILL DIE AT 60"), null);
  assert.equal(phraseKind("YOU ARE 2 NOW"), null);
  const ctx = { unnamedEve: false, unnamedBaby: { female: true }, takenSurnames: [], familyFirstNames: new Set(["MIA"]) };
  const ordinary = reviewSpeech("YOU ARE MIA", ctx);
  assert.ok(ordinary.ok);
  assert.equal(ordinary.say, "YOU ARE MIA II");
  const masked = "YOU ARE MIA (-510,293)";
  assert.deepEqual(reviewSpeech(masked, ctx), { ok: true, say: masked });
  assert.equal(namingSayAfterStep(masked, [{ type: "pick_up_baby" }], false), -1);
  assert.equal(NOTICE.speech(1, 200), FULL_SPEECH_RULE);
  assert.ok(sayLimits().every(row => row.letters === 200));
  assert.match(buildAgentSpec(config, null).systemPrompt, /up to 200 characters/);
  for (const promptBaseline of ["new", "playbook"] as const) {
    const system = systemPromptFor({ ...config, promptBaseline });
    assert.ok(system.includes(FULL_SPEECH_RULE));
    assert.doesNotMatch(system, /1 letter|1-2 letters|Speech grows|Numbers can't/);
  }

  const r = traceRig({ gd, players: [{ ...baby, age: 20 }], decisions: [
    call("say", { text: mia }), call("say", { text: masked }), call("say", { text: "(-510,293)" }), call("look"),
  ] });
  await r.until(() => r.calls.length >= 4);
  assert.match(r.world(1), /I'M 57 AND WILL DIE AT 60.*THE WHEAT NEEDS TO GROW/);
  assert.match(r.world(2), /YOU ARE MIA \.\.\./);
  assert.match(r.world(2), /Map coordinates were left out/);
  assert.match(r.world(3), /You said nothing/);
  assert.ok(!r.events.some(e => e.kind === "phrase"));
  const mem = readMemory(JSON.parse(JSON.stringify(r.A.trace.mem)));
  assert.equal(mem.learned.filter(m => m.key === "coordinates").length, 1);
  assert.ok(!mem.learned.some(m => m.key === "numbers"));
  assert.doesNotMatch(JSON.stringify(mem), /Numbers cannot|length grows/);
  await checkInfantSpeech(gd);
});

// Pass real PS messages through the world and salience hooks. Assert what
// the listener's model actually receives, including a cry in the same turn.
async function checkInfantSpeech(gd: GameData) {
  const message = "MAMA BRING 2 BERRIES 10 TILES NORTH.";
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
    assert.equal(r.A.pending.some((s: { addressed?: boolean }) => s.addressed), mine);
    assert.equal(r.A.pending.some((s: { urgent: boolean }) => s.urgent), mine && food === 1);
    await r.until(() => r.calls.length >= 2);
    const heard = r.world(0).split("\n").find(line => line.startsWith("Meanwhile:"))!;
    assert.equal(heard.split(`said "${message}"`).length, 2, "the words appear exactly once");
    if (food === 1) {
      assert.match(heard, /crying with hunger/);
      assert.doesNotMatch(heard, /"F"/);
      assert.equal(heard.includes("Pick her up to feed her."), mine);
    } else {
      assert.match(heard, /said "F".*She is not hungry/);
      assert.doesNotMatch(heard, /crying with hunger/);
    }
    assert.ok(!r.world(1).includes(message), "the next update does not repeat the quote");
  }
}

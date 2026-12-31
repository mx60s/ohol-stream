// The trace format, fixes after the pilot on a fine-tuned model (pilot-trace-sft-r1: within about 12 turns most adults
// said one fixed sentence every turn, with no thought, for the rest of the run): a required thought, repeated speech
// as a repeat, no think straight after a think, a founder's naming that did not register, the model of the side calls,
// and three smaller things (the scheduled nudge on a first turn, go with a name and x,y, the adapters record).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sayLimit } from "../game/body.ts";
import { GameData } from "../game/gameData.ts";
import { sideModel, sideModelOptions, traceCallOptions, traceProbeRequest, TRACE_NUDGE_MIN_TURNS } from "./agent.ts";
import { controlReason } from "./router.ts";
import { emptyTrace, readTrace, traceCallKey, TRACE_REPEAT_NOTICE, saidAgain, sayKey, thoughtJustNow, traceRequest, traceResponseFormat, traceSystem, traceTools, TRACE_NO_THOUGHT, TRACE_SYSTEM, TRACE_SYSTEM_THOUGHT_REQUIRED } from "./trace.ts";
import { resultText } from "./traceview.ts";
import { reviewSpeech } from "./naming.ts";
import { traceProbe, traceProblems } from "../tools/mode-probe.ts";
import type { LlmResult } from "./llm.ts";
import { call, traceCfg, traceRig, type TraceRig } from "./trace-rig.ts";

const gd = new GameData();
const FLOWERS: Record<number, string> = { 1: "purple lily", 2: "orange iris", 3: "blue milkweed", 4: "white poppy", 5: "pink iris" };
type More = Partial<Parameters<typeof traceRig>[0]> & { names?: [number, string][] };

/** LENA (23) with her daughter LENA II (4, 8 east), her baby LENA III (1, on her tile) and a stranger 9 west */
function lena(decisions: Parameters<typeof traceRig>[0]["decisions"], over: Record<string, unknown> = {}, more: More = {}): TraceRig {
  const { names, hooks, ...rest } = more;
  const R = traceRig({
    gd,
    players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }, { id: 2, x: 8, y: 0, age: 4, held: 0, female: true, motherId: 1 }, { id: 3, x: 0, y: 0, age: 1, held: 0, female: true, motherId: 1 }, { id: 4, x: -9, y: 0, age: 23, held: 0, female: true }],
    tiles: [[0, 1, "Stone"], [5, -5, "Big Hard Rock"], [4, 3, "Wild Onion"], [0, -2, "Maple Tree"]],
    food: 13, hooks: { flowerOf: (id: number) => FLOWERS[id] ?? null, ...(hooks ?? {}) }, decisions, over, ...rest,
  });
  const w = R.game.world;
  for (const [id, name] of names ?? ([[1, "LENA KRETZSCHMER"], [2, "LENA II KRETZSCHMER"], [3, "LENA III KRETZSCHMER"]] as [number, string][])) {
    w.players.get(id)!.name = name;
    w.names.set(id, name);
  }
  R.A.acq.sync(w);
  return R;
}
const body = (R: TraceRig, i: number) => R.world(i).replace(/^<tool_response>\n|\n<\/tool_response>$/g, "");
const res = (text: string): LlmResult => ({ text, finishReason: "stop", completionTokens: 20, promptTokens: 100, costUsd: 0, latencyMs: 1 }) as unknown as LlmResult;

test("speech composition uses the current age and changes only the hidden say argument", async () => {
  const cfg = { traceThought: "required" } as const;
  for (const age of [0, 2.99, 3, 5.99, 8, 9, 15.99, 16, 18, 21.99, 22, 59.99]) {
    const tools = traceTools({ age, thinkTurns: 6 });
    const stock = traceCallOptions(cfg, tools);
    const bounded = traceCallOptions(cfg, tools, age);
    const tags = (bounded.extra as any).response_format.format.elements[1].tags;
    const speech = tags.find((t: {begin: string}) => t.begin.includes('"name": "say"')).content.json_schema;
    const cap = sayLimit(age);
    const pattern = new RegExp(speech.properties.text.pattern, "u");
    assert.match("F", pattern);
    assert.match("🍃".repeat(cap), pattern);
    assert.doesNotMatch("x".repeat(cap + 1), pattern);
    assert.doesNotMatch("🍃".repeat(cap + 1), pattern);
    // A raw form feed passed XGrammar's maxLength and broke the strict JSON parser.
    for (let i = 0; i < 32; i++) assert.doesNotMatch("x".repeat(cap - 1) + String.fromCharCode(i), pattern);
    for (const c of ['"', "\\"]) assert.doesNotMatch(c, pattern);
    delete speech.properties.text.pattern;
    assert.deepEqual(bounded, stock);
    assert.deepEqual(tools, traceTools({ age, thinkTurns: 6 }));
  }
  const R = lena([call("say", { text: "HI" }, "I will say hello."), call("look", {}, "I will look around.")], cfg);
  await R.until(() => R.lines.some((line) => line.reply?.includes("HI")));
  const line = R.lines.find((line) => line.reply?.includes("HI"))!;
  assert.ok(line.decisionAge >= 23 && line.decisionAge < 24);
  assert.deepEqual(R.calls[0].opts.extra, traceCallOptions({ ...traceCfg, ...cfg } as never,
      traceTools({ age: line.decisionAge, thinkTurns: 6 }), line.decisionAge).extra);
});

// --- 1. a required thought

test("TRACE_THOUGHT=required: the grammar requires one line of thought that is not blank; text is unchanged", () => {
  const tools = traceTools({ age: 23, thinkTurns: 6 });
  const req = traceRequest(tools, { toolChoice: "none", thought: "required" }) as any;
  const pattern = req.response_format.format.elements[0].pattern;
  assert.equal(pattern, "[^<\\n \\t][^<\\n]{0,299}\\n");
  // the rest of the request is the text form's
  const text = traceRequest(tools, { toolChoice: "none", thought: "text" }) as any;
  assert.deepEqual([req.tool_choice, req.parallel_tool_calls, req.tools], ["none", false, tools]);
  assert.deepEqual(req.response_format.format.elements[1], text.response_format.format.elements[1]);
  assert.equal(text.response_format.format.elements[0].pattern, "([^<\\n]{1,300}\\n)?");
  assert.deepEqual(traceResponseFormat(tools, true), req.response_format);
  // what the pattern takes: a line of 1 to 300 characters that does not begin with a space or a tab
  const re = new RegExp(`^(?:${pattern})$`);
  for (const ok of ["The Stone is right there. I will pick it up.\n", "x\n", `${"a".repeat(300)}\n`]) assert.ok(re.test(ok), JSON.stringify(ok.slice(0, 30)));
  for (const bad of ["", "\n", " \n", "\t\n", "   \n", " A thought after a space.\n", "no newline", `${"a".repeat(301)}\n`, "two\nlines\n", "a < b\n"]) assert.ok(!re.test(bad), JSON.stringify(bad.slice(0, 30)));
  // the optional form took a blank line, which reads back as no thought
  assert.ok(new RegExp(`^(?:${text.response_format.format.elements[0].pattern})$`).test(" \n"));
  // the options the agent sends
  const o = traceCallOptions({ llmReplyMaxTokens: 400, llmReasoningStyle: "vllm", traceToolChoice: "none", traceThought: "required" }, tools);
  assert.equal((o.extra as any).response_format.format.elements[0].pattern, pattern);
  assert.equal((traceCallOptions({ traceThought: "text" }, tools).extra as any).response_format.format.elements[0].pattern, "([^<\\n]{1,300}\\n)?");
});

test("required thoughts ask for one short, complete sentence in the game and its probes", async () => {
  const required = `You are a person in a world. Everyone else is an independent mind like you. How you spend your life is up to you.

You hold one thing at a time. The world goes on far past what you can see; walking there reveals it. Everything else about this world is yours to discover.

Each turn you take one action by calling one tool. Before the call, write your thought in one short, complete sentence. After each action you are told what it did and anything else that happened around you, including anything new that has come into view, then what is in your hands, your food and the local weather.

Call look to see everything around you again. look and recall each take your turn.

Over many years, you'll begin to forget things. If something can be useful for years to come, save it with remember. To look up a recipe, call recall with the name of what you want to make as the topic. With no topic, recall brings back your memories.`;
  assert.equal(TRACE_SYSTEM_THOUGHT_REQUIRED, required);
  assert.equal(traceSystem("required"), required);
  assert.deepEqual([traceSystem("text"), traceSystem(undefined)], [TRACE_SYSTEM, TRACE_SYSTEM]);
  assert.match(traceSystem("arg"), /You may give one short thought in the call's "thought"\./);
  // what the agent, the recovery probe and the launch's mode probe send
  const R = lena([call("look", {}, "I will look around."), call("wait", { turns: 1 }, "Now I wait."), call("think", {}, "I need a plan."), call("wait", { turns: 1 }, "Done.")], { traceThought: "required" });
  await R.until(() => R.calls.length >= 4, 60_000);
  assert.ok(R.calls.every((c) => c.messages[0].content === required));
  assert.equal(R.thinkCalls[0].messages[0].content, required, "the thinking call has the same system prompt");
  assert.equal(traceProbeRequest({ traceThought: "required" }).messages[0].content, required);
  assert.equal(traceProbeRequest({ traceThought: "text" }).messages[0].content, TRACE_SYSTEM);
  assert.equal(traceProbe({ ...traceCfg, traceThought: "required" } as never).system, required);
  assert.equal(traceProbe({ ...traceCfg, traceThought: "text" } as never).system, TRACE_SYSTEM);
  const T = lena([call("look"), call("wait", { turns: 1 })]);
  await T.until(() => T.calls.length >= 2, 30_000);
  assert.equal(T.calls[0].messages[0].content, TRACE_SYSTEM);
});

test("TRACE_THOUGHT=required: a call that comes without a thought all the same is not used and stays out of the conversation", async () => {
  const R = lena([call("look"), ` \n${call("look")}`, call("look", {}, "I will look around."), call("wait", { turns: 1 }, "Now I wait.")], { traceThought: "required" });
  await R.until(() => R.calls.length >= 4, 30_000);
  // the two bare replies were lost: the conversation is still at its opening when the third is asked
  assert.deepEqual(R.calls.slice(0, 3).map((c) => c.messages.length), [2, 2, 2]);
  assert.match(body(R, 1), /\nNothing happened: your reply had no thought\. Write one short thought, then call one tool\.\n/);
  assert.equal(body(R, 2).split("your reply had no thought").length - 1, 2);
  // the reply with a thought is kept, thought first
  assert.equal(R.calls[3].messages[2].content, 'I will look around.\n<tool_call>\n{"name": "look", "arguments": {}}\n</tool_call>');
  assert.ok(R.calls[3].messages.filter((m) => m.role === "assistant").every((m) => !m.content.startsWith("<tool_call>")));
  assert.equal(R.events.filter((e) => e.kind === "system" && e.data?.parseError && e.text.includes(TRACE_NO_THOUGHT)).length, 2);
  assert.equal(resultText("(unreadable reply)", `wasted turn: ${TRACE_NO_THOUGHT}`, {}), "Nothing happened: your reply had no thought. Write one short thought, then call one tool.");
  // with the default (text) the same bare reply is a turn like any other
  const T = lena([call("look"), call("wait", { turns: 1 })]);
  await T.until(() => T.calls.length >= 2, 30_000);
  assert.equal(T.calls[1].messages.length, 4);
  assert.doesNotMatch(body(T, 1), /no thought/);
});

test("TRACE_THOUGHT=required: the recovery probe and the launch's mode probe count a reply without a thought as a failure", () => {
  const bare = res(call("wait", { turns: 1 })), full = res(call("wait", { turns: 1 }, "Nothing to do yet."));
  const cfg = { llmReplyMaxTokens: 400, llmReasoningStyle: "vllm" as const, traceToolChoice: "none", thinkTurn: true, thinkTurns: 6, turnClock: true };
  assert.deepEqual([traceProbeRequest({ ...cfg, traceThought: "required" }).valid(bare), traceProbeRequest({ ...cfg, traceThought: "required" }).valid(full)], [false, true]);
  assert.deepEqual([traceProbeRequest({ ...cfg, traceThought: "text" }).valid(bare), traceProbeRequest({ ...cfg, traceThought: "text" }).valid(full)], [true, true]);
  const tools = traceTools({ age: 21, thinkTurns: 6 });
  assert.match(traceProblems(bare, { llmReplyMaxTokens: 400, traceThought: "required" }, tools).join("\n"), /TRACE_THOUGHT=required but the reply has no thought before its call/);
  assert.deepEqual(traceProblems(full, { llmReplyMaxTokens: 400, traceThought: "required" }, tools), []);
  assert.deepEqual(traceProblems(bare, { llmReplyMaxTokens: 400, traceThought: "text" }, tools), []);
});

// --- 2. repeated speech counts as a repeat

test("a say with the words of her previous say reads 'again' (case and closing punctuation aside)", async () => {
  assert.deepEqual(["Hello, Alina.", "HELLO, ALINA", " hello,  alina!! ", "Hello, Alina?!", "Hello Alina."].map(sayKey), ["HELLO, ALINA", "HELLO, ALINA", "HELLO, ALINA", "HELLO, ALINA", "HELLO ALINA"]);
  assert.equal(resultText('say "Hello, Alina."', 'said "HELLO, ALINA."', { action: { type: "say" }, saidAgain: true }), 'You said "HELLO, ALINA." again.');
  assert.equal(resultText('say "Hello, Alina."', 'said "HELLO, ALINA."', { action: { type: "say" } }), 'You said "HELLO, ALINA.".');
  assert.equal(resultText('say "x"', 'said "HELLO THERE" (cut off: at your age you can only say 11 letters)', { action: { type: "say" }, saidAgain: true }), 'You said: "HELLO THERE" again. You can say about 11 letters at a time at your age.');
  // in the conversation: her previous say decides, whatever came between; a different line is not "again"
  const t = emptyTrace();
  t.opening = "o";
  const push = (name: string, args: Record<string, unknown> = {}) => t.turns.push({ thought: "", name, args, world: null, snap: null });
  push("say", { text: "Hello, Alina." });
  assert.deepEqual(saidAgain(t, "Hello, Alina."), { again: false, adjacent: false }, "her first say");
  push("say", { text: "HELLO, ALINA" });
  assert.deepEqual(saidAgain(t, "HELLO, ALINA"), { again: true, adjacent: true });
  push("look");
  push("say", { text: "hello, alina!" });
  assert.deepEqual(saidAgain(t, "hello, alina!"), { again: true, adjacent: false });
  push("say", { text: "Where is the pond?" });
  assert.deepEqual(saidAgain(t, "Where is the pond?"), { again: false, adjacent: false });
  // in play
  const R = lena([call("say", { text: "Hello, Alina." }), call("say", { text: "HELLO, ALINA" }), call("say", { text: "I am cold." }), call("wait", { turns: 1 })]);
  await R.until(() => R.calls.length >= 4, 30_000);
  assert.match(body(R, 1), /^You said "HELLO, ALINA\."\.\n/);
  assert.match(body(R, 2), /^You said "HELLO, ALINA" again\.\n/);
  assert.match(body(R, 3), /^You said "I AM COLD\."\.\n/);
});

test("the same line said N times in a row raises the repeat nudge; a different line, or the same one with nothing said before, does not", async () => {
  const line = { text: "I AM NARRA, FIRST OF THE SIRGO." };
  const R = lena([call("say", line), call("say", line), call("say", { text: "I am Narra, first of the Sirgo" }), call("say", line), call("say", { text: "Good morning." }), call("wait", { turns: 1 })], { thinkNudgeOnRepeat: 3, thinkNudgeRepeatWording: "b", thinkNudgeRepeatGap: 15 });
  await R.until(() => R.calls.length >= 6, 30_000);
  assert.doesNotMatch(body(R, 1), /same thing/);
  assert.doesNotMatch(body(R, 2), /same thing/, "two in a row: not yet");
  assert.equal(body(R, 3).split("\n").slice(0, 2).join("\n"), 'You said "I AM NARRA, FIRST OF THE SIRGO" again.\nYou have done the same thing (say "I AM NARRA, FIRST OF THE SIRGO.") 3 times in a row and nothing has changed. You could stop and think it over ("think").');
  assert.equal(R.lines.find((l) => /same thing/.test(l.observation ?? ""))!.repeatNudge, true);
  // a new line ends the run
  assert.match(body(R, 5), /^You said "GOOD MORNING\."\.\n/);
  assert.notEqual(R.A.repeatRun?.key, "say:I AM NARRA, FIRST OF THE SIRGO", "the run of that line is over");
  // different lines never count
  const T = lena(["One.", "Two.", "Three.", "Four.", "Five."].map((text) => call("say", { text })).concat(call("wait", { turns: 1 })), { thinkNudgeOnRepeat: 3, thinkNudgeRepeatWording: "b", thinkNudgeRepeatGap: 15 });
  await T.until(() => T.calls.length >= 6, 30_000);
  assert.ok(T.calls.every((_, i) => !/same thing|again\./.test(body(T, i))));
});

// --- 3. think cannot follow think

test("a think straight after a thinking turn is refused at once, with no cooldown set; after another action she can think again", async () => {
  const thinks = ['{"thought":"Water first","goal":"Find the pond."}', '{"thought":"Then the hatchet","goal":"Make a Stone Hatchet."}'];
  const R = lena([call("think"), call("think"), call("think"), call("look"), call("think"), call("wait", { turns: 1 })], { thinkCooldownTurns: 0 }, { thinks });
  await R.until(() => R.calls.length >= 6, 60_000);
  assert.equal(R.calls[1].turn - R.calls[0].turn, 6, "the first think stood still for THINK_TURNS");
  assert.match(body(R, 1), /^You thought for 6 turns\. Water first\. Your goal is now: Find the pond\.\n/);
  // the second and the third are refused in the world's voice, and cost one turn each, not six
  assert.match(body(R, 2), /^Nothing happened: you have just thought; act on what you concluded before you think again\.\n/);
  assert.match(body(R, 3), /^Nothing happened: you have just thought; act on what you concluded before you think again\.\n/);
  assert.deepEqual([R.calls[2].turn - R.calls[1].turn, R.calls[3].turn - R.calls[2].turn], [1, 1]);
  assert.equal(R.thinkCalls.length, 2);
  // after a look the think runs
  assert.equal(R.calls[5].turn - R.calls[4].turn, 6);
  assert.match(body(R, 5), /^You thought for 6 turns\. Then the hatchet\. Your goal is now: Make a Stone Hatchet\.\n/);
});

test("thoughtJustNow: a refused think is not a thought; a run of thinks that holds one that ran is", () => {
  const t = emptyTrace();
  t.opening = "o";
  const push = (name: string, world: string | null) => t.turns.push({ thought: "", name, args: {}, world, snap: null });
  push("think", "Nothing happened: you are too hungry to settle into thought (your food is at a quarter or less); eat first.\n\nHands: empty.");
  push("think", null);
  assert.equal(thoughtJustNow(t, true), false, "the think before was refused for hunger");
  t.turns[0].world = "You thought for 6 turns. Water first.\n\nHands: empty.";
  assert.equal(thoughtJustNow(t, true), true);
  // a refusal between does not open the door again
  t.turns[1].world = "Nothing happened: you have just thought; act on what you concluded before you think again.\n\nHands: empty.";
  push("think", null);
  assert.equal(thoughtJustNow(t, true), true);
  // while a decision is prepared the last turn is her previous call, and its result is still waiting to be told
  t.turns.length = 0;
  push("look", "x");
  push("think", null);
  t.results = ["You thought for 6 turns. Water first."];
  assert.deepEqual([thoughtJustNow(t, false), thoughtJustNow(t, true)], [true, false]);
  t.results = [];
  t.turns[1].world = "You thought for 6 turns. Water first.\n\nHands: empty.";
  push("go", null);
  assert.equal(thoughtJustNow(t, true), true, "the go is being run; the call before it was the think");
  t.turns[2].world = "You walked 3 tiles.\n\nHands: empty.";
  push("think", null);
  assert.equal(thoughtJustNow(t, true), false, "an action came between");
});

// --- 4. naming that did not register

test("the naming form with punctuation at its end is sent in the exact form; a line that merely holds her name is ordinary speech", () => {
  const ctx = { unnamedEve: true, assignedSurname: "LAGRO", unnamedBaby: null, takenSurnames: [], familyFirstNames: new Set<string>(), founderFormTolerant: true };
  for (const line of ["I am Aoi.", "I AM AOI!", "  i am aoi .  ", "I am Aoi?!"]) assert.deepEqual(reviewSpeech(line, ctx), { ok: true, say: "I AM AOI", founderForm: true }, line);
  // the exact form (case and spacing are the sender's work, Body.say) goes out as it is
  for (const line of ["I AM AOI", "i am  aoi"]) assert.deepEqual(reviewSpeech(line, ctx), { ok: true, say: line }, line);
  // a greeting, or her name inside a longer line, is not the naming form: her words go out as she said them
  for (const line of ["Hello, I am Alina.", "My name is Sabine, daughter of the Kretzschmer", "My name is Aria.", "Hello there.", "I AM"]) assert.deepEqual(reviewSpeech(line, ctx), { ok: true, say: line }, line);
  assert.equal((reviewSpeech("I AM NARRA, FIRST OF THE SIRGO.", ctx) as { say: string }).say, "I AM NARRA, FIRST OF THE SIRGO.");
  // only for an unnamed founder with an assigned surname, only where the setting is on (the trace format)
  assert.equal((reviewSpeech("I am Aoi.", { ...ctx, founderFormTolerant: false }) as { say: string }).say, "I am Aoi.", "the page format: sent as said, with its note as before");
  assert.deepEqual(reviewSpeech("I am Aoi.", { ...ctx, unnamedEve: false }), { ok: true, say: "I am Aoi." });
});

/** a founder (14) with an assigned family name and no first name, beside another founder; the fake game names her on the exact form, as the server does */
function founder(decisions: Parameters<typeof traceRig>[0]["decisions"], over: Record<string, unknown> = {}): TraceRig {
  const R = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 14, held: 0, female: true }, { id: 4, x: 3, y: 0, age: 14, held: 0, female: true }],
    tiles: [[0, 1, "Stone"]], food: 13, hooks: { flowerOf: (id: number) => FLOWERS[id] ?? null }, decisions, over,
  });
  const g = R.game as any, w = R.game.world;
  w.handle({ type: "NM", names: [{ id: 1, first: "?", last: "LAGRO" }, { id: 4, first: "?", last: "GOESCH" }] } as never);
  const on = g.onCommand.bind(g);
  g.onCommand = (cmd: string) => {
    on(cmd);
    const m = /^SAY 0 0 (.*)$/.exec(cmd);
    if (!m) return;
    w.handle({ type: "PS", says: [{ id: 1, isCurse: false, text: m[1] }] } as never);
    const first = /^I AM ([A-Z]{1,16})$/.exec(m[1]);
    if (first && !w.names.get(1)) w.handle({ type: "NM", names: [{ id: 1, first: first[1], last: "LAGRO" }] } as never);
  };
  return R;
}

test("an unnamed founder: ordinary speech gets no line about naming; a line that begins with I AM and does not name her does; the form with a full stop names her", async () => {
  const R = founder([call("say", { text: "Hello, I am Alina." }), call("say", { text: "I AM" }), call("say", { text: "I am Alina of the Lagro" }), call("look"), call("say", { text: "I am Alina." }), call("say", { text: "I am here." }), call("wait", { turns: 1 })]);
  await R.until(() => R.calls.length >= 7, 60_000);
  assert.match(body(R, 0), /\nYou are the first of the Lagro family\. To choose your first name, use say with "I AM" and one word\. The remember action only saves a private note\. You will remember this\.\n/);
  // a greeting: sent as she said it, names nobody, and nothing is said about naming
  assert.ok(R.game.sent.includes("SAY 0 0 HELLO, I AM ALINA."));
  assert.match(body(R, 1), /^You said "HELLO, I AM ALINA\."\.\n\nHands/);
  // a line that begins with I AM and does not name her
  assert.match(body(R, 2), /^You said "I AM"\.\nThat did not name you\. Say "I AM" and one word\.\n/);
  assert.match(body(R, 3), /^You said "I AM ALINA OF THE LAGRO"\.\nThat did not name you\. Say "I AM" and one word\.\n/);
  assert.doesNotMatch(body(R, 4), /did not name you/, "only after such a line");
  // the form with a full stop: the exact form went to the game, her result has her words, and nothing more
  assert.ok(R.game.sent.includes("SAY 0 0 I AM ALINA"));
  assert.ok(!R.game.sent.includes("SAY 0 0 I AM ALINA."));
  assert.match(body(R, 5), /^You said "I AM ALINA\."\.\nYour name is ALINA LAGRO\. You will remember this\.\n\nHands/);
  assert.equal(R.game.world.names.get(1), "ALINA LAGRO");
  // named: a later line that begins with I AM is ordinary speech
  assert.match(body(R, 6), /^You said "I AM HERE\."\.\n\nHands/);
  assert.ok(R.calls.every((_, i) => !/This named you/.test(body(R, i))));
  // the life log keeps what was sent
  assert.ok(R.events.some((e) => e.kind === "action" && /said "I AM ALINA\." \(sent to the game as "I AM ALINA", the form that names a founder\)/.test(e.text)));
});

test("the exact form is unchanged; a founder who is named, and anyone born into a family, never reads the line", async () => {
  const R = founder([call("say", { text: "I AM AOI" }), call("say", { text: "I AM AOI, DAUGHTER OF THE YOSHI." }), call("wait", { turns: 1 })]);
  await R.until(() => R.calls.length >= 3, 60_000);
  assert.match(body(R, 1), /^You said "I AM AOI"\.\nYour name is AOI LAGRO\. You will remember this\.\n\nHands/);
  assert.ok(R.game.sent.includes("SAY 0 0 I AM AOI, DAUGHTER OF THE YOSHI."));
  assert.doesNotMatch(body(R, 2), /named you|did not name/);
  const L = lena([call("say", { text: "I am Lena." }), call("wait", { turns: 1 })]);
  await L.until(() => L.calls.length >= 2, 30_000);
  assert.match(body(L, 1), /^You said "I AM LENA\."\.\n/);
  assert.ok(L.game.sent.includes("SAY 0 0 I AM LENA."), "not a founder without a name: nothing is changed");
  assert.doesNotMatch(body(L, 1), /did not name/);
});

// --- 5. which model writes the side calls

test("LLM_SIDE_MODEL: the year lines and the thinking call go to that model on the life's pod; unset, to the life's own as before", async () => {
  // which model: THINK_MODEL when it names one, else LLM_SIDE_MODEL; the year lines follow LLM_SIDE_MODEL alone
  assert.deepEqual([sideModel({ thinkModel: "route", llmSideModel: "" }, "think"), sideModel({ thinkModel: "route", llmSideModel: "" }, "summary")], [null, null]);
  assert.deepEqual([sideModel({ thinkModel: "route", llmSideModel: "base" }, "think"), sideModel({ thinkModel: "route", llmSideModel: "base" }, "summary")], ["base", "base"]);
  assert.deepEqual([sideModel({ thinkModel: "other", llmSideModel: "base" }, "think"), sideModel({ thinkModel: "other", llmSideModel: "" }, "summary")], ["other", null]);
  // how it goes out: the name alone without a route; with one, the same pod and no adapter tag
  const route = { model: "trace-p150", baseUrl: "http://pod1/v1", pod: "pilot1", kind: "control" as const };
  assert.deepEqual(sideModelOptions("base", null), { model: "base" });
  assert.deepEqual(sideModelOptions("base", route), { route: { model: "base", baseUrl: "http://pod1/v1", pod: "pilot1" } });
  assert.deepEqual(sideModelOptions(null, route), { route });
  assert.deepEqual(sideModelOptions(null, null), {});
  // in play, on a life with a route (as in the pilot: every life is routed to LLM_MODEL on its pod)
  const play = async (over: Record<string, unknown>) => {
    const R = lena([call("think"), call("wait", { turns: 1 })], over, { thinks: ['{"thought":"Water first","goal":"Find the pond."}'] });
    const seen: { kind: string; opts: any }[] = [];
    const chat = R.A.llm.chat;
    R.A.llm.chat = (m: unknown, o: any = {}) => (seen.push({ kind: o.accounting === "summary" ? "summary" : o.isolated ? "think" : "decision", opts: o }), chat(m, o));
    R.A.route = { lifeId: "t:1", route: () => route, wait: async () => route, held() {}, problem: () => null };
    await R.until(() => R.calls.length >= 2, 30_000);
    await R.A.mem.o.call([{ role: "user", content: "a year" }]);
    const of = (kind: string) => seen.find((s) => s.kind === kind)!.opts;
    return { decision: of("decision").route, think: of("think").route, summary: of("summary").route };
  };
  const side = await play({ llmSideModel: "base" });
  assert.deepEqual(side.decision, route, "the ordinary decision stays on the life's model");
  assert.deepEqual(side.think, { model: "base", baseUrl: "http://pod1/v1", pod: "pilot1" });
  assert.deepEqual(side.summary, { model: "base", baseUrl: "http://pod1/v1", pod: "pilot1" });
  const own = await play({});
  assert.deepEqual([own.decision, own.think, own.summary], [route, route, route]);
});

// --- 6. smaller things

test("a later hunger cry defers a due suggestion without blocking voluntary thinking", async () => {
  const food = 1;
  const R = lena([call("think"), call("look")], {
    thinkNudge: true, thinkNudgeEveryTurns: 20, thinkNudgeShare: 1, thinkNudgeText: "Scheduled.",
    thinkHint: true, thinkHintText: "Hint.",
  }, { hooks: { foodOf: (id: number) => id === 3 ? { food, cap: 5 } : null } });
  R.A.trace.dropped = TRACE_NUDGE_MIN_TURNS;
  R.A.cryAlerted.add(3);
  R.A.babyCryRound = 202;
  R.A.round = () => 207;
  R.A.trace.mem.cry["3"] = 203;
  R.A.gameTimeNow = () => (200 - R.A.nudgeFor(1).assignment.offset) * 2.4;
  await R.until(() => R.thinkCalls.length > 0);
  assert.match(body(R, 0), /Your baby LENA III is crying with hunger/);
  assert.doesNotMatch(body(R, 0), /Scheduled\.|Hint\./);
  const row = R.lines.find(l => l.observation);
  assert.equal(row?.nudge, false);
  assert.equal(row?.thinkContext, "open");
  assert.equal(R.thinkCalls.length, 1);
  assert.equal(R.A.hooks.thinkGate.counts().nudgesShown, 0);
});

test("a scheduled suggestion waits within its normal window while a dependent is hungry", async () => {
  let food = 2;
  const R = lena([call("look"), call("look")], {
    thinkNudge: true, thinkNudgeEveryTurns: 20, thinkNudgeShare: 1, thinkNudgeText: "Scheduled.",
  }, { hooks: { foodOf: (id: number) => id === 3 ? { food, cap: 5 } : null } });
  R.A.trace.dropped = TRACE_NUDGE_MIN_TURNS;
  let round = 200 - R.A.nudgeFor(1).assignment.offset;
  R.A.gameTimeNow = () => round * 2.4;
  await R.A.think();
  assert.doesNotMatch(body(R, 0), /Scheduled\./);
  food = 5;
  round++;
  await R.A.think();
  assert.match(body(R, 1), /Scheduled\./);
  assert.equal(R.A.hooks.thinkGate.counts().nudgesShown, 1);
});

test("early repeat and hint prompts defer only for one's own or carried hungry child", async () => {
  for (const mode of ["own", "carried", "fed", "nursing", "other", "cry", "unknown"] as const) {
    const R = lena([call("look")], {
      thinkHint: true, thinkHintText: "Hint.", thinkNudgeOnRepeat: 3, thinkNudgeRepeatWording: "b",
    }, { hooks: { foodOf: (id: number) => id !== 3 || mode === "cry" || mode === "unknown" ? null : { food: mode === "fed" ? 5 : 1, cap: 5 } } });
    const w = R.game.world;
    if (mode === "carried" || mode === "other") w.players.get(3)!.ancestors = [];
    if (mode === "carried" || mode === "nursing") w.self!.held.id = -3;
    if (mode === "carried") w.self!.age = 45;
    if (mode === "cry" || mode === "fed") w.handle({ type: "PS", says: [{ id: 3, isCurse: false, text: "F" }] } as never);
    R.A.repeatRun = { key: "look", desc: "look", n: 3 };
    await R.A.think();
    const defer = ["own", "carried", "cry"].includes(mode);
    assert.equal(R.lines.find(l => l.observation)?.repeatNudge, !defer, mode);
    assert.equal(body(R, 0).includes("stop and think"), !defer, mode);
    if (defer) {
      assert.doesNotMatch(body(R, 0), /Hint\./);
      assert.equal(R.A.repeatNudgeAt, -Infinity);
    }
  }
});

test("the scheduled thinking nudge is not shown before she has taken 10 turns in this life; it comes with the first one due after", async () => {
  const text = 'You could choose "think" to reflect on your goals and what you have learned.';
  const R = lena(Array.from({ length: 16 }, () => call("look")), { thinkNudge: true, thinkNudgeEveryTurns: 3, thinkNudgeShare: 1, thinkNudgeText: text });
  await R.until(() => R.calls.length >= 15, 60_000);
  const shown = R.calls.map((_, i) => body(R, i).includes(text));
  assert.equal(TRACE_NUDGE_MIN_TURNS, 10);
  assert.deepEqual(shown.slice(0, 10), Array(10).fill(false), "her first ten messages: no nudge, whatever the schedule");
  assert.ok(shown.slice(10, 14).some(Boolean), "the first nudge due from her eleventh message on is shown");
  // the same schedule without the trace format's rule would have shown one in the first ten (every 3 rounds)
  assert.ok(R.lines.some((l) => l.kind === "nudge" && l.outcome === "skipped"), "the nudges that fell due too early are recorded as skipped");
});

test("a missing target with the held item's name describes the ground search, including go with unused coordinates", async () => {
  const R = lena([
    call("use", { target: "Yew Shaft" }), call("use", { target: "Yew Shaft" }),
    call("go", { target: "Yew Shaft", x: 20, y: 30 }), call("go", { target: "Shaft" }), call("look"),
  ], {}, { tiles: [[0, 1, "Yew Shaft"], [2, 0, "Stone"]] });
  await R.until(() => R.calls.length >= 5);
  assert.match(body(R, 2), /^Nothing happened: you see nothing called "Yew Shaft" on the ground here; you are holding the Yew Shaft; close by: Stone.*\n[\s\S]*Hands: Yew Shaft\./);
  assert.match(body(R, 3), /^Nothing happened: you see nothing called "Yew Shaft" on the ground here and remember no location for one; you are holding the Yew Shaft; close by: Stone.*the x and y sent with the name were not used/);
  assert.match(body(R, 4), /^Nothing happened: you see nothing called "Shaft" here and remember none/, "a partial name alone does not imply a held match");
  assert.equal(R.game.world.self!.held.id, gd.idByName("Yew Shaft"));
});

test("a remembered location still appears when the matching item is in hand", async () => {
  const R = lena([call("use", { target: "Yew Shaft" }), call("use", { target: "Yew Shaft" }), call("look")],
    {}, { tiles: [[0, 1, "Yew Shaft"]] });
  R.agent.trace!.mem.places["Yew Shaft"] = { id: gd.idByName("Yew Shaft")!, at: [[42, 0]] };
  await R.until(() => R.calls.length >= 3);
  assert.match(body(R, 2), /^Nothing happened: no Yew Shaft is in view on the ground; you are holding the Yew Shaft; you last saw one at \(42, 0\)/);
});

test("another visible item with the same name stays a valid use target", async () => {
  const R = lena([call("use", { target: "Yew Shaft" }), call("use", { target: "Yew Shaft" }), call("look")],
    {}, { tiles: [[0, 1, "Yew Shaft"], [2, 0, "Yew Shaft"]] });
  await R.until(() => R.calls.length >= 3);
  assert.match(body(R, 2), /used the Yew Shaft on the Yew Shaft.*Pile of Yew Shafts/i);
});

test("go with a name and x,y: the name wins; a name that fits nothing is refused, and the line says the x and y were not used", async () => {
  // the Stone is at (0, 1); the coordinates sent with it point 300 tiles away
  const R = lena([call("go", { target: "Stone", x: 4, y: -300 }), call("go", { target: "ARIA", x: 4, y: -300 }), call("go", { target: "ARIA" }), call("go", { x: 2, y: 0 }), call("wait", { turns: 1 })]);
  await R.until(() => R.calls.length >= 5, 60_000);
  assert.match(body(R, 1), /^You walked 1 tile to the Stone/);
  assert.match(body(R, 2), /^Nothing happened: you see nothing called "ARIA" here and remember none; close by: [^\n]*; the x and y sent with the name were not used: to walk to a place, give x and y alone\.\n/);
  assert.match(body(R, 3), /^Nothing happened: you see nothing called "ARIA" here and remember none; close by: [^\n;]*\.\n/, "a name alone: the line as before");
  assert.match(body(R, 4), /^You walked \d tiles? to \(2, 0\)/);
  assert.deepEqual([R.game.world.self!.x, R.game.world.self!.y], [2, 0], "she never set out for (4, -300)");
});

test("adapters.jsonl: a control-arm life on a served model that is not 'base' is not recorded as plain base", () => {
  assert.equal(controlReason(false, "base"), "control arm, no control adapter: plain base");
  assert.equal(controlReason(false, "trace-p150"), 'control arm, no control adapter: LLM_MODEL=trace-p150, a served model other than "base"');
  assert.equal(controlReason(true, "concise"), "control arm");
});

test("trace repeat guard suppresses the fourth and fifth look before dispatch and sends the real alert and status", async () => {
  const looks = Array.from({ length: 5 }, (_, i) => call("look", {}, `Thought ${i + 1}.`));
  const R = lena([...looks, call("recall"), call("look"), call("wait")], { traceRepeatGuard: true });
  const execute = R.A.traceExecute.bind(R.agent);
  let executedLooks = 0;
  R.A.traceExecute = (action: { type: string }) => {
    if (action.type === "look") executedLooks++;
    return execute(action);
  };
  const apply = R.A.applyTrace.bind(R.agent);
  R.A.applyTrace = async (d: unknown) => {
    await apply(d);
    if (R.calls.length === 3) R.A.trace = readTrace(JSON.parse(JSON.stringify(R.A.trace)));
    if (R.calls.length === 4) R.game.world.handle({ type: "PS", says: [{ id: 3, isCurse: false, text: "F" }] } as never);
  };
  await R.until(() => R.calls.length >= 8);
  assert.equal(executedLooks, 4);
  for (const i of [1, 2, 3, 7]) assert.match(body(R, i), /^You are at .+\nPeople:/m);
  for (const i of [4, 5]) {
    const wire = R.world(i);
    assert.ok(wire.startsWith(`<tool_response>\n${TRACE_REPEAT_NOTICE}`));
    assert.match(wire, /Hands: empty\. Food: \d+ of \d+\. Weather: .*\n<\/tool_response>$/);
    assert.doesNotMatch(wire, /You are at|People:|Stone|Thought \d/);
    assert.ok(R.calls[i].messages.at(-2)!.content?.includes(call("look", {}, `Thought ${i}.`)));
  }
  assert.match(body(R, 4), /your baby .*crying for food/i);
  assert.deepEqual(R.events.filter((e) => e.data?.repeatSuppressed).map((e) => [e.data.tool, e.data.consecutive]), [["look", 4], ["look", 5]]);
  assert.equal(R.thinkCalls.length, 0);
});

test("trace repeat guard allows five waits, counts failed actions, and resets after real material or memory changes", async () => {
  const go = (i: number) => call("go", i % 2 ? { y: 0, x: 0 } : { x: 0, y: 0 });
  const note = call("remember", { text: "Meet at the Stone." });
  const R = lena([
    ...Array(5).fill(call("wait", { turns: 1 })),
    ...Array.from({ length: 4 }, (_, i) => go(i)),
    ...Array(4).fill(call("drop")),
    ...Array(5).fill(note),
    call("use", { target: "Stone" }), call("drop"), call("wait"),
  ], { traceRepeatGuard: true });
  await R.until(() => R.calls.length >= 21, 30_000);
  assert.deepEqual(R.events.filter((e) => e.data?.repeatSuppressed).map((e) => [e.data.tool, e.data.consecutive]), [["go", 4], ["drop", 4], ["remember", 4]]);
  assert.match(body(R, 14), /^Saved to your private memory\./);
  assert.match(body(R, 19), /Hands: Stone/);
  assert.match(body(R, 20), /Hands: empty/);
  assert.deepEqual(traceCallKey({ name: "go", args: { x: 1, y: 3, thought: "new" } }), traceCallKey({ name: "go", args: { y: 3, x: 1 } }));
  assert.notEqual(traceCallKey({ name: "go", args: { x: 1 } }), traceCallKey({ name: "go", args: { x: 2 } }));
  assert.equal(emptyTrace().repeatGuard, undefined);
});

test("trace repeat guard permits a look from a carried baby's new tile and starts fresh in an independent life", async () => {
  const R = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 1, held: 0, motherId: 2, female: false }, { id: 2, x: 0, y: 0, age: 24, held: -1, female: true }],
    decisions: [...Array(7).fill(call("look")), call("wait")], over: { traceRepeatGuard: true },
  });
  const apply = R.A.applyTrace.bind(R.agent);
  R.A.applyTrace = async (d: unknown) => {
    await apply(d);
    if (R.calls.length === 3) R.game.world.players.get(2)!.x = 4;
    R.agent.noteSalient({ reason: "your mother spoke to you", urgent: false, t: Date.now() });
  };
  await R.until(() => R.calls.length >= 8, 35_000);
  assert.match(body(R, 4), /You are at \(4, 0\)/);
  assert.deepEqual(R.events.filter((e) => e.data?.repeatSuppressed).map((e) => e.data.consecutive), [4]);
  const off = lena([...Array(5).fill(call("look")), call("wait")]);
  await off.until(() => off.calls.length >= 6);
  assert.equal(off.events.filter((e) => e.data?.repeatSuppressed).length, 0);
  assert.match(body(off, 5), /You are at/);
});

test("a starving infant can send the fourth F that the hunger notice asks for", async () => {
  const R = traceRig({ gd, players: [
    { id: 1, x: 0, y: 0, age: 0, held: 0, female: true, motherId: 2 },
    { id: 2, x: 2, y: 0, age: 25, held: 0, female: true },
  ], food: 2, decisions: [...Array(4).fill(call("say", { text: "F" })), call("wait", { turns: 1 })],
    over: { traceRepeatGuard: true, babyCryWhenNursed: false } });
  const apply = R.A.applyTrace.bind(R.agent);
  R.A.applyTrace = async (d: unknown) => {
    await apply(d);
    const w = R.game.world;
    w.foodCapacity = R.calls.length < 2 ? 4 : 5;
    if (R.calls.length === 2) w.food = 1;
    if (R.calls.length === 3) w.food = 0;
  };
  await R.until(() => R.calls.length >= 5, 30_000);
  assert.match(body(R, 3), /You are starving: 0 of 5\. Use say with "F"/);
  assert.equal(R.game.sent.filter(s => s === "SAY 0 0 F").length, 4);
  assert.match(body(R, 4), /You said "F" again/);
  assert.ok(!R.events.some(e => e.data?.repeatSuppressed));
});

test("the repeat exception is only for a bare F from a hungry baby who is not nursing", async () => {
  const fourth = async (age: number, food: number, text: string, carrier?: "nurse" | "other") => {
    const R = traceRig({ gd, players: [
      { id: 1, x: 0, y: 0, age, held: 0, female: true, motherId: 2 },
      { id: 2, x: 0, y: 0, age: 25, held: carrier ? -1 : 0, female: carrier !== "other" },
    ], food, decisions: [], over: { traceRepeatGuard: true } });
    const turn = { name: "say", args: { text }, thought: "", world: null, snap: null };
    R.agent.trace!.turns.push(turn);
    R.agent.trace!.repeatGuard = { key: traceCallKey(turn), count: 3, stage: age < 3 ? 0 : 3, listeners: [2] };
    let dispatched = false;
    R.A.runSteps = async () => { dispatched = true; return false; };
    await R.A.applyTrace({ kind: "reply", reply: { action: { type: "say", text } }, obsBuiltAt: Date.now() });
    assert.equal(R.events.some(e => e.data?.repeatSuppressed), !dispatched);
    return dispatched;
  };
  assert.equal(await fourth(2.99, 2, "f"), true);
  assert.equal(await fourth(1, 1, "F", "other"), true);
  assert.equal(await fourth(1, 1, "F", "nurse"), false);
  assert.equal(await fourth(1, 3, "F"), false);
  assert.equal(await fourth(3, 0, "F"), false);
  for (const text of ["M", "FF", "F!"]) assert.equal(await fourth(2, 0, text), false, text);
});

test("trace repeat guard allows a new listener to hear the same words, then counts uneventful rebroadcasts", async () => {
  const R = lena([...Array(7).fill(call("say", { text: "Hello" })), call("wait")], { traceRepeatGuard: true });
  R.game.world.players.get(4)!.x = 30;
  const apply = R.A.applyTrace.bind(R.agent);
  R.A.applyTrace = async (d: unknown) => {
    await apply(d);
    if (R.calls.length === 3) R.game.world.players.get(4)!.x = 6;
  };
  await R.until(() => R.calls.length >= 8, 30_000);
  assert.equal(R.game.sent.filter((s) => s === "SAY 0 0 HELLO").length, 6);
  assert.match(body(R, 4), /You said "HELLO" again/);
  assert.ok(body(R, 7).startsWith(TRACE_REPEAT_NOTICE));
});

test("trace repeat guard resets the same drop after a material change and preserves confirmed naming and visible emotes", async () => {
  const R = lena([...Array(7).fill(call("drop")), call("wait")], { traceRepeatGuard: true });
  const apply = R.A.applyTrace.bind(R.agent);
  R.A.applyTrace = async (d: unknown) => {
    await apply(d);
    if (R.calls.length === 2) {
      const me = R.game.players.get(1)!;
      me.held = gd.idByName("Stone")!;
      R.game.world.handle({ type: "PU", updates: [(R.game as any).pu(me)] });
    }
  };
  await R.until(() => R.calls.length >= 8, 20_000);
  assert.equal(R.game.sent.filter((s) => s.startsWith("DROP ")).length, 1);
  assert.match(body(R, 3), /Stone/);
  assert.deepEqual(R.events.filter((e) => e.data?.repeatSuppressed).map((e) => e.data.consecutive), [4]);
  assert.ok(body(R, 7).startsWith(TRACE_REPEAT_NOTICE));

  const F = founder([...Array(5).fill(call("say", { text: "I AM AOI" })), ...Array(5).fill(call("emote", { name: "happy" })), call("wait")], { traceRepeatGuard: true });
  await F.until(() => F.calls.length >= 11, 30_000);
  assert.equal(F.game.world.self!.name?.split(" ")[0], "AOI");
  assert.equal(F.game.sent.filter((s) => s.startsWith("SAY ")).length, 4);
  assert.equal(F.game.sent.filter((s) => s.startsWith("EMOT ")).length, 5);
  assert.deepEqual(F.events.filter((e) => e.data?.repeatSuppressed).map((e) => [e.data.tool, e.data.consecutive]), [["say", 4]]);
});

test("trace repeat guard reopens the same physical call on weaning, newly hungry food, or replenished stock", async () => {
  const run = async (R: TraceRig, change: () => void) => {
    const apply = R.A.applyTrace.bind(R.agent);
    R.A.applyTrace = async (d: unknown) => {
      await apply(d);
      if (R.calls.length === 3) {
        assert.equal(R.A.trace.repeatGuard.count, 3);
        change();
      }
      if (R.game.world.currentAge(R.game.world.self!) < 3) R.agent.noteSalient({ reason: "your mother spoke to you", urgent: false, t: Date.now() });
    };
    await R.until(() => R.calls.length >= 5, 30_000);
    assert.equal(R.events.filter((e) => e.data?.repeatSuppressed).length, 0);
    assert.equal(R.A.trace.turns.slice(0, 4).length, 4);
    return body(R, 4);
  };
  const four = (name: string, args = {}) => [...Array(4).fill(call(name, args)), call("wait")];
  const child = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 2.5, held: 0, female: true }], food: 6, tiles: [[1, 0, "Gooseberry"]],
    decisions: four("eat", { target: "Gooseberry" }), over: { traceRepeatGuard: true },
  });
  child.game.world.self!.ageRate = 0;
  const hungry = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: gd.idByName("Gooseberry")!, female: true }], food: 20,
    decisions: four("eat"), over: { traceRepeatGuard: true },
  });
  const stock = (args: Record<string, unknown>) => traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
    decisions: four("use", args), over: { traceRepeatGuard: true },
  });
  const carried = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 2, held: 0, motherId: 2, female: true }, { id: 2, x: 0, y: 0, age: 25, held: -1, female: true }],
    decisions: four("go", { x: 2, y: 0 }), over: { traceRepeatGuard: true },
  });
  carried.game.world.self!.ageRate = 0;
  const [weaned, ate, walked, ...picked] = await Promise.all([
    run(child, () => {
      const me = child.game.players.get(1)!;
      me.age = 3.01;
      child.game.world.handle({ type: "PU", updates: [(child.game as any).pu(me)] });
    }),
    run(hungry, () => {
      hungry.game.food = 7;
      hungry.game.world.handle((hungry.game as any).fx());
    }),
    run(carried, () => {
      const mother = carried.game.players.get(2)!;
      mother.held = 0;
      carried.game.world.handle({ type: "PU", updates: [(carried.game as any).pu(mother)] });
    }),
    ...[stock({ x: 1, y: 0 }), stock({ target: "Stone" })].map((R) => run(R, () => {
      R.game.setTile(1, 0, gd.idByName("Stone")!);
      R.game.world.handle((R.game as any).mx(1, 0));
    })),
  ]);
  assert.match(weaned, /you ate (?:the |a )?Gooseberry/i);
  assert.match(ate, /you ate (?:the |a )?Gooseberry/i);
  assert.deepEqual(carried.game.world.posOf(carried.game.world.self!), [2, 0]);
  assert.match(walked, /walked|arrived|reached/i);
  for (const message of picked) assert.match(message, /Hands: Stone/);
});

test("repeating eat reopens only for a food source the named target would use", async () => {
  async function afterThree(held: string, target: string, appears: string) {
    const R = traceRig({
      gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: gd.idByName(held)!, female: true }], food: 7,
      decisions: Array(4).fill(call("eat", { target })), over: { traceRepeatGuard: true },
    });
    const apply = R.A.applyTrace.bind(R.agent);
    R.A.applyTrace = async (d: unknown) => {
      await apply(d);
      if (R.calls.length === 3) {
        R.game.setTile(2, 0, gd.idByName(appears)!);
        R.game.world.handle((R.game as any).mx(2, 0));
      }
    };
    await R.until(() => R.calls.length >= 5);
    return body(R, 4);
  }
  const [sameName, partialFood, edible] = await Promise.all([
    afterThree("Wild Squash", "Wild Squash", "Wild Squash Plant"),
    afterThree("Shrimp", "Shrimp", "Cooked Shrimp"),
    afterThree("Gooseberry Seed", "Gooseberry", "Wild Gooseberry Bush"),
  ]);
  assert.ok(sameName.startsWith(TRACE_REPEAT_NOTICE));
  assert.ok(partialFood.startsWith(TRACE_REPEAT_NOTICE));
  assert.match(edible, /ate a Gooseberry/);
  assert.match(edible, /Hands: Gooseberry Seed\. Food: 10 of 20\./);
});

test("the fifth identical choice can prompt reflection even though the guard skipped dispatches four and five", async () => {
  const R = traceRig({ gd, players: [{id:1,x:0,y:0,age:21,held:0,female:true}], food:14,
    decisions:[...Array(5).fill(call("drop")),call("look"),call("wait",{turns:1})],
    over:{traceRepeatGuard:true,thinkNudge:false,thinkNudgeOnRepeat:5,thinkNudgeRepeatWording:"b"} });
  await R.until(()=>R.calls.length>=7);
  assert.equal(R.events.filter(e=>e.data?.repeatSuppressed).length,2);
  assert.match(R.world(5), /same thing .*5 times in a row.*think/);
  for (const i of [0,1,2,3,4,6]) assert.doesNotMatch(R.world(i), /5 times in a row/);
});

test("remember is private, and the server-assigned name replaces stale naming instructions in recall", async () => {
  const R = founder([call("remember", { text: "I AM Aoi." }), call("look"), call("recall"), call("wait", { turns: 1 })]);
  let assigned = false;
  await R.until(() => {
    if (!assigned && R.calls.length === 1) {
      assert.ok(!R.game.world.names.has(1));
      R.game.world.handle({ type: "NM", names: [{ id: 1, first: "CHASEY", last: "LAGRO" }] } as never);
      assigned = true;
    }
    return R.calls.length >= 4;
  });
  assert.ok(assigned);
  assert.ok(!R.game.sent.some(line => line.startsWith("SAY ")));
  assert.match(body(R, 1), /Your name is CHASEY LAGRO\./);
  assert.doesNotMatch(body(R, 2), /Your name is CHASEY LAGRO\./);
  assert.match(body(R, 3), /I AM Aoi\./);
  assert.match(body(R, 3), /Your name is CHASEY LAGRO\./);
  assert.doesNotMatch(body(R, 3), /To choose your first name/);
});

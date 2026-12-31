import test from "node:test";
import assert from "node:assert/strict";
import { callText, emptyTrace, renderTrace, traceMessages, traceNativeMessages, type TraceTurn } from "./trace.ts";

const use = (target: string): TraceTurn => ({ name: "use", args: { target }, thought: "I want the " + target + ".", world: "You picked it up.", snap: "old view" });
const saved = (turns: TraceTurn[]) => ({ ...emptyTrace(), opening: "first view", turns });
const render = (turns: TraceTurn[], compactThoughts = true, draft = "now") =>
  traceMessages("rules", saved(turns), draft, { toolResponse: true, compactThoughts });
const a = use("A"), b = use("B");

test("history omits punctuation-only action notes without changing calls, results, or saved replies", () => {
  const turns = [
    { ...a, name: "say", args: { text: "Hana: wait!" }, thought: ":", world: 'You said "HANA: WAIT!"' },
    { ...b, thought: " … ?!\u200b：" },
    { ...a, name: "think", args: {}, thought: "...", world: "You thought for 4 turns. I need a skewer." },
    { ...b, thought: "次：火。" },
    { ...a, thought: "🌱" },
    { ...b, thought: "2!", world: null },
  ];
  const tr = saved(turns), before = structuredClone(tr);
  const clean = saved(turns.map((turn, i) => i < 3 ? { ...turn, thought: "" } : turn));
  const draft = "Now: hunger.";
  for (const thoughtArg of [false, true]) {
    const options = { toolResponse: true, thoughtArg };
    const shown = renderTrace("rules", tr, draft, options);
    const expected = traceMessages("rules", clean, draft, options);
    assert.deepEqual(shown.messages, expected);
    for (const [i, turn] of clean.turns.entries()) {
      assert.equal(shown.messages[2 + i * 2].content, callText(turn, thoughtArg));
    }
    for (const cache of [false, true]) {
      const native = traceNativeMessages("rules", tr, draft, { cache });
      assert.deepEqual(native, shown.native(cache));
      assert.deepEqual(native, traceNativeMessages("rules", clean, draft, { cache }));
      assert.deepEqual(native.slice(2).filter((_, i) => i % 2 === 0).map(m => (m as { content: string | null }).content),
        [null, null, null, "次：火。", "🌱", "2!"]);
    }
  }
  assert.deepEqual(tr, before);
  assert.ok(callText(tr.turns[0]).startsWith(":\n"));
});

test("only duplicate thoughts disappear, preserving every result, call, order, and the earliest lap", () => {
  const xy = { ...a, args: { x: 2, y: 5 } };
  const yx = { ...a, args: { y: 5, x: 2 } };
  const put = { ...b, name: "drop", args: {} };
  const turns = [use("first"), xy, put, yx, put, xy, put, yx].map((turn, i) => ({
    ...turn, world: i === 7 ? null : "Result " + i + "\nA leaf dries in " + (8 - i) + " turns.\nFood: " + (18 - i),
  }));
  const tr = saved(turns), copy = structuredClone(tr);
  const draft = "You made it.\nTimer: 1 turn.";
  for (const toolResponse of [true, false]) {
    const original = traceMessages("rules", tr, draft, { toolResponse });
    const compact = traceMessages("rules", tr, draft, { toolResponse, compactThoughts: true });
    const expected = structuredClone(original);
    for (let i = 3; i < turns.length; i++) {
      expected[2 + 2 * i]!.content = callText({ ...turns[i]!, thought: "" });
    }
    assert.deepEqual(compact, expected);
    assert.deepEqual(tr, copy);
    assert.deepEqual(traceMessages("rules", tr, draft, { toolResponse, compactThoughts: false }), original);
  }
});

test("three complete laps, with a use, bounded to periods 1 through 16", () => {
  for (const n of [1, 2, 3, 16, 17]) {
    const lap = Array.from({ length: n }, (_, i) => ({ ...use(String(i)), name: i === 0 ? "use" : i % 2 ? "go" : "look" }));
    const full = [...lap, ...lap, ...lap];
    const short = full.slice(1);
    assert.deepEqual(render(short), render(short, false));
    const out = render(full);
    assert.deepEqual(out.slice(0, 2 + 2 * n), render(lap, false));
    assert.equal(out.at(-2)?.content, callText({ ...full.at(-1)!, thought: n > 16 ? full.at(-1)!.thought : "" }));
  }
  for (const name of ["go", "look", "drop"]) {
    const walk = Array(12).fill({ ...a, name });
    assert.deepEqual(render(walk), render(walk, false));
  }
});

test("a different call, thought, explicit project, care, speech or reflection breaks the match", () => {
  for (const change of [use("a"), { ...a, thought: a.thought + "!" }, { ...a, recipe: null }, { ...a, thought: "" },
    { ...a, args: { ...a.args, thought: "other" } }, { ...a, world: 'Ari said "Wait".' },
    ...["drop", "think", "give", "eat", "pick_up_baby", "say", "emote", "set_goal", "remember", "recall", "wait"].map(name => ({ ...a, name }))]) {
    const turns = [a, b, change, b, a, b];
    assert.deepEqual(render(turns), render(turns, false));
  }
  for (const name of ["think", "give", "eat", "pick_up_baby", "say", "emote", "set_goal", "remember", "recall", "wait"]) {
    const lap = [a, { ...b, name }];
    const turns = [...lap, ...lap, ...lap];
    assert.deepEqual(render(turns), render(turns, false));
  }
  for (const draft of ["You are thinking.", "You are very hungry.", "You are starving.", 'Mae said "Hello".', "The baby is crying with hunger.", "You are wounded."]) {
    const turns = [a, a, { ...a, world: null }];
    assert.deepEqual(render(turns, true, draft), render(turns, false, draft));
  }
});

test("no state crosses a request, a life or a window boundary, other wire modes stay unchanged", () => {
  const all = [a, b, a, b, a, b];
  assert.notDeepEqual(render(all), render(all, false));
  const after = [...all, use("elsewhere")];
  assert.deepEqual(render(after), render(after, false));
  const cut = { ...saved(all.slice(1)), dropped: 1, cuts: 1, results: [callText(a)] };
  assert.deepEqual(traceMessages("rules", cut, "now", { toolResponse: true, compactThoughts: true }), render(cut.turns, false));
  assert.deepEqual(render([a, b]), render([a, b], false));
  for (const extra of [{ thoughtArg: true }, { callsOnly: true }, { loopCompression: true }]) {
    const options = { toolResponse: false, ...extra };
    assert.deepEqual(traceMessages("rules", saved(all), "now", { ...options, compactThoughts: true }),
      traceMessages("rules", saved(all), "now", options));
  }
});

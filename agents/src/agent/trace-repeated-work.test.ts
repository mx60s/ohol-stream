import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { LlmHttpError } from "./llm.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";
import {
  callText, emptyTrace, hiddenFailedTurns, readTrace, renderTrace, requestChars, traceMessages, traceNativeMessages,
  type TraceSaved, type TraceTurn,
} from "./trace.ts";

const gd = new GameData();
const status = (held = "empty") => `Hands: ${held}. Food: 11 of 17. Heat: very cold.`;
const snap = (held = "empty") => "You are at (2, 2) on grass.\n\n" + status(held);
function turn(name: string, args: TraceTurn["args"], line: string, held = "empty"): TraceTurn {
  return { name, args, thought: "Checking " + name, snap: snap(held), world: line + "\n\n" + status(held) };
}
const visit = (n: number, item: string) => [
  turn("go", { x: n, y: n }, `You walked 2 tiles to (${n}, ${n}).`),
  turn("use", { target: item }, `You picked up the ${item}.`, item),
  turn("drop", { x: n, y: n }, `You put the ${item} down at (${n}, ${n}).`),
];
const lap = () => [...visit(1, "Rope"), ...visit(2, "Small Curved Shaft")];
function history(turns = [...lap(), ...lap()], hand?: string) {
  const draft = turns.at(-1)!.world!;
  Object.assign(turns.at(-1)!, { world: null, snap: null });
  const t: TraceSaved = { ...emptyTrace(), opening: snap(hand), dropped: 19, turns };
  return { t, draft };
}

test("the last trip keeps all results, with stable IDs and cache marks even if no calls remain", () => {
  for (const prefix of [[], [turn("look", {}, "You looked around.")]]) {
    for (const suffix of [[], [turn("recall", { topic: "water" }, "You recall a pond.")]]) {
      const { t, draft } = history([...prefix, ...lap(), ...lap(), ...suffix]);
      const before = structuredClone(t);
      const baseline = traceMessages("rules", t, draft, { toolResponse: false });
      const text = traceMessages("rules", t, draft, { toolResponse: false, repeatedWork: true });
      const native = traceNativeMessages("rules", t, draft, { cache: false, repeatedWork: true }) as any[];
      assert.equal(text.length, 2 + 2 * (prefix.length + suffix.length));
      assert.equal(native.length, text.length);
      const recap = text[1 + 2 * prefix.length].content;
      assert.match(recap, /\n\n[^\n]+6 actions 2 times/);
      assert.ok(recap.endsWith(lap().map(x => x.world).join("\n\n")));
      assert.doesNotMatch(JSON.stringify(native), /Checking (?:go|use|drop)/);
      for (const [i, m] of native.entries()) {
        if (m.role !== "assistant") {
          assert.equal(text[i].content, m.content);
          continue;
        }
        const index = i < 2 + prefix.length * 2 ? 0 : (i - 2) / 2 + 12;
        const id = "call_" + (t.dropped + index + 1);
        assert.equal(text[i].content, callText(t.turns[index]));
        assert.equal(m.tool_calls[0].id, id);
        assert.equal(native[i + 1].role, "tool");
        assert.equal(native[i + 1].tool_call_id, id);
      }
      assert.ok(native.at(-1).content.endsWith(draft));
      const cached = traceNativeMessages("rules", t, draft, { cache: true, repeatedWork: true }) as any[];
      assert.deepEqual(cached.slice(1, -1), native.slice(1, -1));
      for (const i of [0, cached.length - 1]) {
        assert.deepEqual(cached[i].content, [{ type: "text", text: native[i].content, cache_control: { type: "ephemeral" } }]);
      }
      assert.deepEqual(t, before);
      assert.deepEqual(traceMessages("rules", readTrace(JSON.parse(JSON.stringify(t)))!, draft,
        { toolResponse: false, repeatedWork: false }), baseline);
    }
  }
});

test("a partial next trip keeps the entire current draft exactly once", () => {
  const extra = lap().slice(0, 2);
  const { t, draft } = history([...lap(), ...lap(), ...extra]);
  const note = draft.replace("\n\n", "\nYou can now hold 17 food.\n\n");
  const view = renderTrace("rules", t, note, { toolResponse: true, repeatedWork: true });
  assert.equal(view.messages.length, 2);
  assert.deepEqual(view.omitted, { hiddenRepeatedWork: 14 });
  const text = view.messages[1].content;
  assert.ok(text.endsWith([extra[0].world, note].join("\n\n")));
  assert.equal(text.split(note).length, 2);
  assert.equal((view.native(false)[1] as any).content, text);
});

test("trying a tool on different targets keeps every command, action note and receipt", () => {
  const trials = Array.from({ length: 10 }, (_, i) => turn("use", { x: i, y: 1 },
    `You walked 1 tile. Nothing happened: a Leaf does nothing on a Stone ${i}.\nUpdate ${i}.`, "Leaf"));
  const { t, draft } = history(trials, "Leaf");
  for (const hideFailedRepeats of [false, true]) {
    const view = renderTrace("rules", t, draft, { toolResponse: true, repeatedWork: true, hideFailedRepeats });
    assert.deepEqual(view.omitted, {});
    assert.deepEqual(view.messages, traceMessages("rules", t, draft, { toolResponse: true }));
    assert.deepEqual(view.native(true), traceNativeMessages("rules", t, draft, { cache: true }));
  }
});

test("the independent failed-action filter keeps the latest identical refusal in full", () => {
  const misses = Array.from({ length: 9 }, (_, i) => turn("use", { target: "Stone" },
    `Nothing happened: a Leaf does nothing on a Stone.\nUpdate ${i}.`, "Leaf"));
  const { t, draft } = history(misses, "Leaf");
  assert.equal(hiddenFailedTurns(t, draft).size, 8);
  const baseline = renderTrace("rules", t, draft, { toolResponse: false, hideFailedRepeats: true });
  const view = renderTrace("rules", t, draft, { toolResponse: false, repeatedWork: true, hideFailedRepeats: true });
  assert.deepEqual(view.omitted, { hiddenFailedRepeats: 8 });
  assert.deepEqual(view.messages, baseline.messages);
  assert.deepEqual(view.native(true), baseline.native(true));
  assert.equal(view.messages.at(-2)!.content, callText(t.turns.at(-1)!));
  assert.equal(view.messages.at(-1)!.content, draft);
  assert.deepEqual(JSON.stringify(view.messages).match(/Update \d+\./g), Array.from({ length: 9 }, (_, i) => `Update ${i}.`));
});

test("only repeated pickup pairs contribute to the work counter alongside exact failures", () => {
  const miss = () => turn("use", { target: "Tree" }, "Nothing happened: a Leaf does nothing on a Tree.", "Leaf");
  const { t, draft } = history([miss(), miss(), turn("drop", {}, "You put the Leaf down at (2, 2)."), ...lap(), ...lap()], "Leaf");
  const view = renderTrace("rules", t, draft, { toolResponse: false, repeatedWork: true, hideFailedRepeats: true });
  assert.deepEqual(view.omitted, { hiddenFailedRepeats: 1, hiddenRepeatedWork: 12 });
  assert.equal(view.messages.length, 6);
  assert.equal(view.messages[3].content, t.turns[1].world);
  assert.ok(view.messages.at(-1)!.content.endsWith(draft));
});

function setup(decisions: Step[], o: { native?: boolean; age?: number; food?: number; baby?: boolean; enabled?: boolean } = {}) {
  const r = traceRig({
    gd, decisions, food: o.food ?? 11, players: [{ id: 1, age: o.age ?? 22, x: 2, y: 2, female: true, held: 0 }],
    setup: g => {
      g.cap = 17;
      if (o.baby) g.addPlayer({ id: 2, x: 3, y: 2, age: 1, female: true, motherId: 1, held: 0 });
    },
    hooks: { foodOf: (id: number) => id === 2 ? { food: 1, cap: 5 } : null },
    over: { traceWire: o.native ? "native" : "qwen", traceRepeatedWork: o.enabled ?? true,
      traceRecipeOnly: true, traceHideFailedRepeats: true, traceWorkingMemory: true, traceCraftingHelp: true },
  });
  const { t, draft } = history();
  r.A.traceNew = false;
  t.results.push(draft.split("\n")[0]);
  r.agent.trace = t;
  return r;
}
type Rig = ReturnType<typeof setup>;
const decide = (r: Rig) => r.A.traceDecision(r.game.world, [], null, null, undefined, r.game.world.now());
const logged = (r: Rig) => r.lines.find(l => l.trace && l.observation)!;
const nativeCall = (name: string) => ({ text: "", finishReason: "tool_calls",
  toolCalls: [{ type: "function", id: "test", function: { name, arguments: "{}" } }] });

test("the reply budget uses the shorter request in both formats, without dropping the earlier trip", async () => {
  for (const native of [false, true]) {
    const r = setup([native ? nativeCall("look") : call("look")], { native });
    const { system, wire, tools } = r.A.traceSetup(r.game.world);
    const draft = r.A.traceDraft(r.game.world, [], null).text;
    const tokens = (repeatedWork: boolean) => r.A.traceGauge.estimate(
      requestChars(traceMessages(system, r.agent.trace!, draft, { ...wire, repeatedWork }), tools));
    assert.ok(tokens(true) < tokens(false));
    r.A.cfg.llmMaxModelLen = tokens(true) + 400;
    await decide(r);
    assert.equal(r.calls[0].messages.length, 2);
    assert.equal(logged(r).trace.hiddenRepeatedWork, 12);
    assert.equal(logged(r).trace.hiddenFailedRepeats, undefined);
    assert.equal(r.agent.trace!.dropped, 19);
    assert.equal(r.agent.trace!.turns.length, 13);
    if (native) {
      assert.deepEqual(logged(r).canonical, r.calls[0].messages.slice(1));
      assert.equal(r.calls[0].opts.wire?.length, 2);
    }
  }
});

test("native retries reuse the same view unless a context cut removes the first trip", async () => {
  const r = setup(["A reply without a call", nativeCall("look")], { native: true });
  await decide(r);
  assert.deepEqual(r.calls[1].opts.wire?.slice(0, -2), r.calls[0].opts.wire);
  assert.equal(logged(r).trace.hiddenRepeatedWork, 12);
  const fail = new LlmHttpError(400, "This model's maximum context length is 4096 tokens. However, your prompt contains at least 5000 input tokens");
  const retry = setup([{ fail, text: "" }, nativeCall("look")], { native: true });
  await decide(retry);
  assert.equal(retry.calls.length, 2);
  const [a, b] = retry.calls;
  assert.match(a.messages[1].content, /6 actions 2 times/);
  assert.doesNotMatch(b.messages[1].content, /6 actions 2 times/);
  assert.equal(a.opts.wire?.length, 2);
  assert.deepEqual(b.opts.wire?.filter((_, i) => i >= 2 && i % 2 === 0).map((x: any) => x.tool_calls[0].id),
    ["call_26", "call_27", "call_28", "call_29", "call_30", "call_31"]);
  assert.equal(logged(retry).trace.hiddenRepeatedWork, undefined);
  assert.equal(logged(retry).trace.dropped, 25);
});

test("a full trip remains visible on urgent, care, medical, interrupted and under-three decisions", async () => {
  const urgent = setup([]), wounded = setup([]), interrupted = setup([]);
  urgent.A.obsUrgent = true;
  wounded.game.world.self!.dying = true;
  interrupted.agent.trace!.results.push("Your play was interrupted.");
  for (const r of [urgent, wounded, interrupted, setup([], { baby: true }), setup([], { food: 3 }),
      setup([], { age: 2 }), setup([], { enabled: false })]) {
    await decide(r);
    assert.equal(r.calls[0].messages.length, 26);
    assert.equal(logged(r).trace.hiddenRepeatedWork, undefined);
  }
});

test("the separate reflection request keeps both trips", async () => {
  const r = setup([call("think")]);
  await r.until(() => r.thinkCalls.length > 0);
  assert.equal(r.calls[0].messages.length, 2);
  assert.equal(r.thinkCalls[0].messages.length, 28);
  assert.doesNotMatch(JSON.stringify(r.thinkCalls[0].messages), /6 actions 2 times/);
});

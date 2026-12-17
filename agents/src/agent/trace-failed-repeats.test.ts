import assert from "node:assert/strict";
import test from "node:test";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import {
  cutWindow, emptyTrace, hiddenFailedTurns, readTrace, traceMessages, traceNativeMessages, TRACE_REPEAT_NOTICE,
  type TraceSaved, type TraceTurn,
} from "./trace.ts";

const failure = "Nothing happened: a Leaf does nothing on a Juniper Tree.";
const hands = "Hands: Leaf. Food: 6 of 13. Heat: normal.";
const place = "You are at (4, -3) on grass.";
const current = failure + "\n\n" + hands;
const use = (world: string | null = current, args: TraceTurn["args"] = { target: "Juniper Tree" }): TraceTurn =>
  ({ name: "use", args, thought: "Earlier.", world, snap: world ? place + "\n\n" + hands : null });
const saved = (...turns: TraceTurn[]): TraceSaved => ({ ...emptyTrace(), opening: place + "\n\n" + hands, turns });
const text = (t: TraceSaved, draft = current, on = true) =>
  traceMessages("rules", t, draft, { toolResponse: true, hideFailedRepeats: on });
const native = (t: TraceSaved, draft = current, cache = false) =>
  traceNativeMessages("rules", t, draft, { cache, hideFailedRepeats: true }) as any[];

test("only the latest of equivalent failed examples is replayed, opt-in per request", () => {
  const a = use(current, { target: "Juniper Tree", x: 2, y: 3 });
  const b = use(null, { y: 3, x: 2, target: "Juniper Tree" });
  b.thought = "Latest.";
  const t = saved(a, a, b);
  const before = structuredClone(t);
  const draft = current.replace("6 of 13", "5 of 13");
  const baseline = traceMessages("rules", t, draft, { toolResponse: true });
  assert.deepEqual(text(t, draft, false), baseline);
  assert.deepEqual([...hiddenFailedTurns(t, draft)], [0, 1]);
  const shown = text(t, draft);
  assert.equal(shown.length, 4);
  assert.deepEqual(shown.slice(-2), baseline.slice(-2));
  assert.equal(JSON.stringify(shown).includes("Earlier."), false);
  assert.equal(JSON.stringify(shown).split(failure).length - 1, 1);
  assert.equal(text(t, "You picked up a Leaf.").length, 6);
  assert.deepEqual(text(t, draft, false), baseline);
  assert.deepEqual(t, before);
});

test("all intervening updates, social calls, alerts, recipe, timers and reflection survive in order", () => {
  const heard = 'Meanwhile: Mae said "Hello."';
  const cue = "Your baby is crying with hunger.";
  const timer = "Fire at (3, 4) becomes Hot Coals in about 2 turns.";
  const page = "Your open recipe: Basket.\n- First row";
  const t = saved(
    { ...use(page), name: "recall", args: { topic: "Basket" }, recipe: { title: "Basket", steps: ["- First row"] } },
    use([failure, heard, "", hands].join("\n")), use([failure, cue, timer, "", hands].join("\n")),
    { ...use("You said hello."), name: "say", args: { text: "hello" } },
    use(), { ...use(null), name: "think", args: {} },
  );
  const before = structuredClone(t);
  const draft = "You are thinking. Your body stands still.\n\nA new observation.";
  assert.deepEqual([...hiddenFailedTurns(t, draft)], [1, 2]);
  for (const toolResponse of [false, true]) {
    const rendered = traceMessages("rules", t, draft, { toolResponse, hideFailedRepeats: true });
    assert.deepEqual(rendered.slice(-2), traceMessages("rules", t, draft, { toolResponse }).slice(-2));
    const body = rendered.map(m => m.content).join("\n");
    let start = 0;
    for (const fragment of [page, heard, hands, cue, timer, hands, "You said hello.", current, draft]) {
      const at = body.indexOf(fragment, start);
      assert.ok(at >= start, fragment);
      start = at + fragment.length;
    }
    assert.equal(body.split(failure).length - 1, 1);
  }
  assert.deepEqual(t, before);
});

test("new outcome, held item, position, target, interruptions or a productive retry remain distinct", () => {
  const a = use();
  for (const other of [
    use("You walked 1 tile. " + current), use("You picked up the Leaf."),
    use(current.replace("Leaf", "Maple Leaf")), use(current.replace("Hands: Leaf", "Hands: empty")),
    use(current, { target: "Tree" }), use(current, { target: "Juniper Tree", x: 1, y: 2 }),
    use(TRACE_REPEAT_NOTICE), use('Meanwhile: Mae said "' + failure + '"'),
    { ...a, recipe: null }, { ...a, name: "drop" },
  ]) {
    const t = saved(a, other);
    assert.deepEqual(text(t), text(t, current, false));
  }
  for (const middle of [use("You made a Torch."), use("Nothing happened: another reason."), use(TRACE_REPEAT_NOTICE)]) {
    const t = saved(a, middle, use(null));
    assert.deepEqual(text(t), text(t, current, false));
  }
  const moved = saved({ ...a, snap: "You are at (1, 4) on grass.\n\n" + hands }, use(null));
  assert.equal(hiddenFailedTurns(moved, current).size, 0);
  for (const snap of [null, "Unknown.", place, hands]) {
    const t = saved({ ...a, snap }, { ...a, snap }, use(null));
    assert.equal(hiddenFailedTurns({ ...t, opening: snap }, current).size, 0);
  }
  assert.equal(hiddenFailedTurns(saved(use(failure), use(failure)), current).size, 0);
  for (const line of ["Nothing happened: play was interrupted before your action ran.",
    "Nothing happened: the Leaf is gone by the time you acted.", "Nothing happened.", "You picked up the Leaf."]) {
    assert.equal(hiddenFailedTurns(saved(use(line), use(line)), current).size, 0);
  }
});

test("the same rule for physical refusals only, with a valid call and an actual receipt", () => {
  for (const name of ["go", "use", "drop", "eat", "look", "give", "pick_up_baby", "wait", "recall",
    "remember", "think", "set_goal", "say", "emote", "jump"]) {
    const a = { ...use(), name };
    const t = saved(a, a);
    assert.equal(hiddenFailedTurns(t, current).size, ["go", "use", "drop", "eat"].includes(name) ? 1 : 0);
  }
  assert.equal(hiddenFailedTurns(saved(use(current, {}), use(current, {})), current).size, 0);
  assert.equal(hiddenFailedTurns(saved(use(), use(null)), "").size, 0);
});

test("native IDs agree with the original life across cuts, cache markers, and restart", () => {
  const t = saved(use(), { ...use("You looked."), name: "look", args: {} }, use(), use(null));
  t.dropped = 24;
  const before = structuredClone(t);
  const baseline = traceNativeMessages("rules", t, current, { cache: true });
  assert.deepEqual(traceNativeMessages("rules", t, current, { cache: true, hideFailedRepeats: false }), baseline);
  const check = (s: TraceSaved) => {
    const out = native(s, current, true);
    assert.deepEqual(out.filter(m => m.role === "assistant").map(m => m.tool_calls[0].id), ["call_26", "call_28"]);
    assert.deepEqual(out.filter(m => m.role === "tool").map(m => m.tool_call_id), ["call_26", "call_28"]);
    assert.deepEqual(out.slice(-2), baseline.slice(-2));
    assert.deepEqual(native(s).filter(m => m.role !== "assistant").map(m => m.content),
      traceMessages("rules", s, current, { toolResponse: false, hideFailedRepeats: true })
        .filter(m => m.role !== "assistant").map(m => m.content));
  };
  check(t);
  assert.deepEqual(t, before);
  assert.equal(cutWindow(t, { max: 2, keep: 2, years: "" }), 1);
  check(readTrace(JSON.parse(JSON.stringify(t)))!);
});

test("three real refusals, one guard skip, and thinking share the shortened view while the life keeps every choice", async () => {
  const gd = new GameData();
  for (const traceWire of ["qwen", "native"]) {
    const choice = (name: string, args = {}) => traceWire === "native" ? {
      text: "", toolCalls: [{ type: "function", id: "test", function: { name, arguments: JSON.stringify(args) } }],
      finishReason: "tool_calls",
    } : call(name, args);
    const attempt = choice("use", { target: "Stone" });
    const r = traceRig({
      gd, players: [{ id: 1, age: 24, x: 0, y: 0, female: true, held: 0 }], tiles: [[1, 0, "Leaf"]],
      over: { traceRecipeOnly: true, traceCraftingHelp: true, traceWorkingMemory: true, traceRepeatGuard: true,
        traceHideFailedRepeats: true, traceWire },
      decisions: [attempt, attempt, attempt, attempt, choice("think")],
    });
    await r.until(() => r.thinkCalls.length > 0);
    const tr = r.agent.trace!;
    assert.deepEqual(tr.turns.slice(0, 5).map(t => t.name), ["use", "use", "use", "use", "think"]);
    for (const t of tr.turns.slice(0, 3)) assert.match(t.world!, /^Nothing happened:/);
    assert.ok(tr.turns[3].world!.startsWith(TRACE_REPEAT_NOTICE));
    assert.deepEqual(r.lines.filter(l => l.observation && l.trace).slice(0, 5).map(l => l.trace.hiddenFailedRepeats ?? 0),
      [0, 0, 1, 2, 2]);
    for (const request of [r.calls[4], r.thinkCalls[0]]) {
      const body = request.messages.map(m => m.content).join("\n");
      assert.equal(body.split("Nothing happened:").length - 1, 1);
      assert.equal(body.split(TRACE_REPEAT_NOTICE).length - 1, 1);
    }
    if (traceWire === "native") assert.deepEqual(
      (r.calls[4].opts.wire as any[]).filter(m => m.role === "tool").map(m => m.tool_call_id), ["call_3", "call_4"]);
  }
});

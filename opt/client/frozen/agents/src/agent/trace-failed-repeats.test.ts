import assert from "node:assert/strict";
import test from "node:test";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import {
  commitTurn, cutWindow, emptyTrace, hiddenFailedTurns, readTrace, renderTrace, traceMessages, traceNativeMessages, TRACE_REPEAT_NOTICE,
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

const stalk = "Hands: Milkweed Stalk. Food: 14 of 20. Weather: cold.";
const shaft = { target: "Small Curved Shaft", at: "(-482, 288)" };
const stone = { target: "Sharp Stone", at: "(-478, 291)" };
const snapshot = (site: typeof shaft) => `You are at ${site.at} on grass.\n\n${stalk}`;
const walk = (site: typeof shaft) => `You walked 4 tiles to ${site.at}. `;
const miss = (site: typeof shaft) => `Nothing happened: a Milkweed Stalk does nothing on a ${site.target}.`;
const receipt = (site: typeof shaft, i: number) => walk(site) + miss(site) + `\nUpdate ${i}.\n\n` + stalk;

test("Yumi's alternating failed uses keep each walk and update, with the latest refusal at each site", () => {
  const t = emptyTrace();
  t.dropped = 40;
  const options = { max: 75, keep: 50, years: "" };
  const sites = [shaft, stone, shaft, stone, shaft, stone];
  for (const [i, site] of sites.entries()) {
    const prior = i ? sites[i - 1] : stone;
    commitTurn(t, i ? receipt(prior, i) : snapshot(prior), snapshot(prior),
      { name: "use", args: { target: site.target }, thought: `Attempt ${i + 1}.` }, options);
  }
  const draft = receipt(stone, 6);
  const before = structuredClone(t);
  assert.deepEqual([...hiddenFailedTurns(t, draft)], [0, 1, 2, 3]);
  const view = renderTrace("rules", t, draft, { toolResponse: false, hideFailedRepeats: true, repeatedWork: true });
  assert.deepEqual(view.omitted, { hiddenFailedRepeats: 4 });
  assert.deepEqual(view.messages.slice(-4), traceMessages("rules", t, draft, { toolResponse: false }).slice(-4));
  const recap = sites.slice(0, 4).map((site, i) =>
    walk(site) + "[Repeated failed action omitted.]" + `\nUpdate ${i + 1}.\n\n` + stalk);
  assert.equal(view.messages[1].content, [snapshot(stone), ...recap].join("\n\n"));
  assert.equal(view.messages.length, 6);
  const wire = view.native(true) as any[];
  assert.equal(wire[1].content, view.messages[1].content);
  assert.deepEqual(wire.slice(-4), traceNativeMessages("rules", t, draft, { cache: true }).slice(-4));
  assert.deepEqual(wire.filter(m => m.role === "tool").map(m => m.tool_call_id), ["call_45", "call_46"]);
  assert.deepEqual(t, before);
  // The pending receipt becomes a stored world on the next decision.
  commitTurn(t, draft, snapshot(stone), { name: "look", args: {}, thought: "" }, options);
  assert.deepEqual([...hiddenFailedTurns(t, "You looked.")], [0, 1, 2, 3]);
  assert.deepEqual(t.turns.slice(0, 6).map(turn => turn.world), sites.map((site, i) => receipt(site, i + 1)));
});

test("walked uses require the same origin, hands, destination, refusal and valid call", () => {
  const a = { ...use(receipt(shaft, 1), { target: shaft.target }), snap: snapshot(shaft) };
  const back = { ...use(receipt(stone, 2), { target: stone.target }), snap: snapshot(stone) };
  const retry = { ...a, world: null, snap: null };
  const t = { ...saved(a, back, retry), opening: snapshot(stone) };
  const draft = receipt(shaft, 3);
  const oneStep = draft.replace("4 tiles", "1 tile");
  const short = { ...t, turns: [{ ...a, world: oneStep }, back, retry] };
  assert.deepEqual([...hiddenFailedTurns(short, oneStep)], [0]);
  assert.equal(hiddenFailedTurns(short, oneStep.replace("(-482, 288)", "(-482, 287)")).size, 0);
  assert.deepEqual([...hiddenFailedTurns(t, draft)], [0]);
  for (const changed of [
    draft.replace("(-482, 288)", "(-482, 287)"), draft.replace("4 tiles", "5 tiles"),
    draft.replace(walk(shaft), ""), draft.replace(walk(shaft), "You walked 1 tile. "),
    draft.replace(miss(shaft), "Nothing happened: no path found."),
    draft.replace(miss(shaft), "You picked up the Small Curved Shaft."),
    draft.replace(stalk, hands),
  ]) assert.equal(hiddenFailedTurns(t, changed).size, 0);
  for (const snap of [null, stalk, snapshot(shaft), snapshot(stone).replace(stalk, hands)]) {
    assert.equal(hiddenFailedTurns({ ...t, turns: [a, { ...back, snap }, retry] }, draft).size, 0);
  }
  for (const line of [
    "You walked 1 tile. " + miss(shaft), "You walked 4 tiles. " + miss(shaft),
    walk(shaft) + "Nothing happened: play was interrupted before your action ran.",
    walk(shaft) + "Nothing happened: the tile changed by the time you acted.",
    walk(shaft) + "You picked up the Small Curved Shaft.", 'Meanwhile: Mae said "' + walk(shaft) + miss(shaft) + '"',
    "You looked.\n" + walk(shaft) + miss(shaft),
  ]) {
    const world = line + "\n\n" + stalk;
    assert.equal(hiddenFailedTurns({ ...t, turns: [{ ...a, world }, back, retry] }, world).size, 0);
  }
  for (const change of [{ name: "drop" }, { args: {} }, { recipe: null }]) {
    assert.equal(hiddenFailedTurns({ ...t, turns: [{ ...a, ...change }, back, { ...retry, ...change }] }, draft).size, 0);
  }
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

// The trace format, fixes after the second run on the real model (212 turns, six founders, both babies starved) and its
// second review: a hungry baby is told to the people near it; her own child by "your baby"; naming with empty arms; a
// drop whose target is the thing in hand; a go's cap, its arrivals and its stops; speech cut by age; deaths and graves;
// hunger notices worded from her food now; a go to a person who walked on; the token gauge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PEOPLE_RADIUS } from "../config.ts";
import { GameData } from "../game/gameData.ts";
import type { Heard, SeenEvent, World } from "../game/world.ts";
import { dangerEvents } from "./salience.ts";
import { emptyTrace, readTrace, requestChars, TokenGauge, traceTools } from "./trace.ts";
import { heardText, NOTICE, newInView, alertText, babyLines, compassDestination, deathText, kinTarget, meanwhileText, namedText, namesCuedFood, noticesDue, personText, resultText, emptyMemory, keptMarked, speechLetters, tellNotices, type ViewCtx } from "./traceview.ts";
import { call, sleep, traceRig, type TraceRig } from "./trace-rig.ts";

const gd = new GameData();
const FLOWERS: Record<number, string> = { 1: "purple lily", 2: "orange iris", 3: "blue milkweed", 4: "white poppy", 5: "pink iris" };
type More = Partial<Parameters<typeof traceRig>[0]> & { names?: [number, string][] };

/** LENA (23) with her daughter LENA II (4, 8 east), her baby LENA III (1, on her tile) and a stranger 9 west */
function lena(decisions: Parameters<typeof traceRig>[0]["decisions"], more: More = {}): TraceRig {
  const { names, hooks, ...rest } = more;
  const R = traceRig({
    gd,
    players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }, { id: 2, x: 8, y: 0, age: 4, held: 0, female: true, motherId: 1 }, { id: 3, x: 0, y: 0, age: 1, held: 0, female: true, motherId: 1 }, { id: 4, x: -9, y: 0, age: 23, held: 0, female: true }],
    tiles: [[0, 1, "Stone"], [5, -5, "Big Hard Rock"], [4, 3, "Wild Onion"], [0, -2, "Maple Tree"]],
    food: 13, hooks: { flowerOf: (id: number) => FLOWERS[id] ?? null, ...(hooks ?? {}) }, decisions, ...rest,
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
const ctx = (R: TraceRig): ViewCtx => R.A.viewCtx(R.game.world);
const heard = (speakerId: number, text: string): Heard => ({ t: 0, speakerId, x: 0, y: 0, text });
const place = (w: World, id: number, x: number, y: number) => Object.assign(w.players.get(id)!, { x, y });

// A previous answered view, with the clock under our control for interpolated PM walks.
function eyeline(x: number, y: number) {
  const R = lena([], { names: [[1, "LENA KRETZSCHMER"], [2, "ARIA KRETZSCHMER"], [4, "SECRET NAME"]] });
  const w = R.game.world;
  let now = w.now();
  Object.assign(w, { now: () => now });
  place(w, 2, x, y);
  const draft = () => R.A.traceDraft(w, [], null);
  const commit = (d: ReturnType<typeof draft>) => R.A.traceCommit(d, { name: "wait", args: { turns: 1 }, thought: "" });
  const first = draft();
  assert.doesNotMatch(first.text, /left your eyeline/);
  commit(first);
  const walk = (path: [number, number][]) => w.handle({ type: "PM", moves: [
    { id: 2, start: [x, y], totalSec: path.length, etaSec: path.length, truncated: false, path },
  ] });
  return { R, w, draft, commit, walk, advance: (ms: number) => { now += ms; } };
}

test("eyeline: last visible step, never a later turn or hidden destination, once per answered view", () => {
  const edge = -PEOPLE_RADIUS;
  const { w, draft, commit, walk, advance } = eyeline(edge + 2, 0);
  walk([[edge + 1, 0], [edge, 0], [edge - 1, 0], [edge - 1, 1], [edge - 1, 2], [edge - 1, 3]]);
  assert.doesNotMatch(draft().text, /left your eyeline/, "the full path is known to the client before it is walked");
  advance(6200);
  const next = draft();
  assert.match(next.text, /^ARIA left your eyeline, going west\.$/m);
  assert.doesNotMatch(next.text, /going north|going north-west/);
  w.handle({ type: "PO", ids: [2] });
  assert.match(draft().text, /^ARIA left your eyeline, going west\.$/m, "a retried draft still gets the event");
  commit(next);
  assert.doesNotMatch(draft().text, /left your eyeline/);
});

test("eyeline: own motion or one visible point gives no heading, even with a known bearing", () => {
  const east = PEOPLE_RADIUS;
  const { w, draft, R } = eyeline(east, 0);
  R.A.trace = readTrace(JSON.parse(JSON.stringify(R.A.trace)));
  place(w, 1, -1, 0);
  assert.match(draft().text, /^ARIA left your eyeline\.$/m);
  const other = eyeline(east, 0);
  other.walk([[east + 1, 0], [east + 2, 0]]);
  other.advance(2500);
  assert.match(other.draft().text, /^ARIA left your eyeline\.$/m);
});

test("eyeline: the observer can also move, without changing an already observed heading", () => {
  const { w, walk, draft, advance } = eyeline(PEOPLE_RADIUS - 1, 0);
  walk([[PEOPLE_RADIUS - 1, 1], [PEOPLE_RADIUS - 1, 2], [PEOPLE_RADIUS - 1, 3]]);
  advance(1250);
  w.updateView();
  place(w, 1, -3, 0);
  assert.match(draft().text, /^ARIA left your eyeline, going north\.$/m);
});

test("eyeline: do not announce a return, a carried child, a baby, an unknown name or a death", () => {
  const { w, draft } = eyeline(6, 0);
  place(w, 2, 100, 0);
  w.updateView();
  place(w, 2, 5, 0);
  w.handle({ type: "PO", ids: [3, 4] });
  assert.match(draft().text, /^The woman with the white poppy left your eyeline\.$/m);
  assert.doesNotMatch(draft().text, /SECRET NAME|ARIA left|baby left|milkweed left/);
  const held = eyeline(2, 0);
  held.w.players.get(4)!.held = { id: -2, contained: [] };
  held.w.updateView();
  place(held.w, 4, -50, 0);
  assert.doesNotMatch(held.draft().text, /ARIA left/);
  const dead = eyeline(2, 0);
  dead.w.handle({ type: "PU", updates: [{ x: null, y: null, id: 2, age: 4, deathReason: "hunger" } as never] });
  assert.match(dead.draft().text, /ARIA died/);
  assert.doesNotMatch(dead.draft().text, /ARIA left/);
});

// --- 1. a hungry baby

test("a mother is told when her baby becomes hungry, again every few rounds within hearing, and not while it is full", () => {
  const food: Record<number, number> = { 3: 5 };
  const R = lena([], { hooks: { foodOf: (id: number) => (id in food ? { food: food[id], cap: 5 } : null) } });
  const w = R.game.world, c = ctx(R);
  place(w, 3, 3, 0);
  const told = { cry: {}, ground: {} };
  assert.deepEqual(babyLines(c, told, { heard: [], seen: [], round: 10 }).lines, [], "a full baby: nothing");
  // her food reaches the level at which a pick-up feeds her (the server's babyFeedingLevel, 2)
  food[3] = 2;
  const first = babyLines(c, told, { heard: [], seen: [], round: 10 });
  assert.deepEqual(first.lines, ["Your baby LENA III is crying with hunger, 3 tiles east. Pick her up to feed her."]);
  assert.equal(first.cry["3"], 10);
  assert.deepEqual(babyLines(c, first, { heard: [], seen: [], round: 12 }).lines, [], "not every round");
  assert.equal(babyLines(c, first, { heard: [], seen: [], round: 13 }).lines.length, 1, "again after 3 rounds");
  // out of hearing: the first telling still comes, without the crying; no repeats from there
  place(w, 3, 20, 0);
  assert.deepEqual(babyLines(c, told, { heard: [], seen: [], round: 10 }).lines, ["Your baby LENA III is hungry, 20 tiles east. Pick her up to feed her."]);
  assert.deepEqual(babyLines(c, first, { heard: [], seen: [], round: 30 }).lines, []);
  // fed again: the telling starts over
  food[3] = 5;
  assert.deepEqual(babyLines(c, first, { heard: [], seen: [], round: 14 }).cry, {});
  // the look says it too
  place(w, 3, 3, 0);
  food[3] = 1;
  assert.match(personText(c, w.players.get(3)!), /^LENA III \(your baby, 1, blue milkweed in hair\) on the ground 3 tiles east, crying with hunger\.$/);
  // a mother past 40 cannot nurse: she is not told to pick her up
  w.players.get(1)!.age = 45;
  assert.deepEqual(babyLines(c, told, { heard: [], seen: [], round: 10 }).lines, ["Your baby LENA III is crying with hunger, 3 tiles east. You cannot nurse her. Once she is on the ground, give her food or let a nursing woman pick her up."]);
});

test("her baby's first hunger alert during the pickup walk does not stop her from picking up that child", async () => {
  const R = lena([call("pick_up_baby", { person: "my baby" }), call("look")], {
    players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }, { id: 3, x: 3, y: 0, age: 1, held: 0, female: true, motherId: 1 }],
    names: [[1, "LENA KRETZSCHMER"]], tiles: [],
    hooks: { foodOf: (id: number) => id === 3 ? { food: 2, cap: 5 } : null },
  });
  const w = R.game.world;
  const stops: (string | null)[] = [];
  R.A.body.interrupt = () => R.A.urgentSinceActionStart();
  R.A.body.onWalk = () => {
    // The observation already reports hunger. The first server update during the walk raises the keyed alert.
    R.A.cryCheck(w, w.self);
    stops.push(R.A.body.interruptReason());
  };
  await R.until(() => R.calls.length >= 2);
  assert.match(body(R, 0), /crying with hunger, 3 tiles east/);
  assert.deepEqual(stops, [null]);
  assert.equal(w.self!.held.id, -3);
});

test("a sibling's cry or other urgent news still stops the pickup walk and a failed pickup leaves the child's alert pending", async () => {
  for (const key of ["cry:30", "danger:wolf"]) {
    const R = lena([], { hooks: { foodOf: (id: number) => id === 3 ? { food: 1, cap: 5 } : null } });
    const w = R.game.world;
    R.A.startAction();
    R.A.body.pickUpBaby = async (id: number) => {
      R.A.cryCheck(w, w.self);
      R.agent.noteSalient({ key, reason: "other news", urgent: true, t: Date.now() });
      return `couldn't reach ${id}: ${R.A.urgentSinceActionStart()}`;
    };
    assert.equal(await R.A.execute({ type: "pick_up_baby", who: "LENA III" }), "couldn't reach 3: other news");
    assert.equal(R.A.pending[0].key, "cry:3");
    assert.match(R.A.urgentSinceActionStart(), /crying with hunger/);
  }
});

test("any sound a hungry baby makes is told as hungry crying, not quoted; other adults get a shorter line", () => {
  const food: Record<number, number> = { 3: 1, 5: 2 };
  const R = lena([], {
    players: [{ id: 1, x: 0, y: 0, age: 23, held: 0, female: true }, { id: 3, x: 2, y: 0, age: 1, held: 0, female: true, motherId: 1 }, { id: 4, x: -9, y: 0, age: 23, held: 0, female: true }, { id: 5, x: -5, y: 0, age: 1, held: 0, female: true, motherId: 4 }],
    names: [[1, "LENA KRETZSCHMER"], [3, "LENA III KRETZSCHMER"]],
    hooks: { foodOf: (id: number) => (id in food ? { food: food[id], cap: 5 } : null) },
  });
  const w = R.game.world, c = ctx(R);
  const fe = heard(3, "FE"), m = heard(3, "M");
  const ill: SeenEvent = { t: 0, kind: "emote", text: '{0} made the "ill" emote', people: [w.players.get(3)!] };
  const told = { cry: { "3": 10, "5": 10 }, ground: {} };
  // one round after she was told: a sound is the crying, at once
  const b = babyLines(c, told, { heard: [fe, m], seen: [ill], round: 11 });
  assert.deepEqual(b.lines, ["Your baby LENA III is crying with hunger, 2 tiles east. Pick her up to feed her."]);
  const mw = meanwhileText(c, { heard: [fe, m], seen: [ill], alerts: [], othersActions: false, babies: b })!;
  assert.equal(mw, "Meanwhile: Your baby LENA III is crying with hunger, 2 tiles east. Pick her up to feed her.");
  assert.doesNotMatch(mw, /"FE"|"M"|ill/);
  // another woman's baby: a shorter line, every 5 rounds
  assert.deepEqual(babyLines(c, { cry: { "3": 14 }, ground: {} }, { heard: [], seen: [], round: 15 }).lines, ["The baby girl with the pink iris is crying with hunger, 5 tiles west."]);
  assert.deepEqual(babyLines(c, { cry: { "3": 14, "5": 12 }, ground: {} }, { heard: [], seen: [], round: 15 }).lines, []);
  assert.equal(babyLines(c, { cry: { "3": 14, "5": 10 }, ground: {} }, { heard: [], seen: [], round: 15 }).lines.length, 1);
  // a baby that is not hungry is quoted as anyone is
  food[3] = 5;
  const full = babyLines(c, told, { heard: [m], seen: [], round: 11 });
  assert.equal(meanwhileText(c, { heard: [m], seen: [], alerts: [], othersActions: false, babies: full }), 'Meanwhile: LENA III said "M", 2 tiles east.');
  // a baby whose food nobody here knows: a food cry is the sign
  delete food[3];
  food[5] = 5;
  assert.deepEqual(babyLines(c, { cry: {}, ground: {} }, { heard: [heard(3, "FEE")], seen: [], round: 11 }).lines, ["Your baby LENA III is crying for food, 2 tiles east. Pick her up to feed her."], "worded as a cry, not as a fact");
  assert.deepEqual(babyLines(c, { cry: {}, ground: {} }, { heard: [heard(3, "MAMA")], seen: [], round: 11 }).lines, []);
});

test("when her estimate of time before her baby gets hungry runs out she is told once; in trace mode the estimate counts down", async () => {
  const R = lena([]);
  const w = R.game.world, c = ctx(R);
  (w as unknown as { foodTime: number }).foodTime = 10;
  // set down 50 s ago with 3 pips over the feeding level: 30 s of fullness, gone
  w.babyCare.set(3, { food: 5, cap: 5, downAt: w.now() - 50_000 });
  const b = babyLines(c, { cry: {}, ground: {} }, { heard: [], seen: [], round: 5 });
  assert.equal(b.lines.length, 1);
  assert.match(b.lines[0], /^LENA III has been on the ground for about \d+ turns and will be getting hungry\.$/);
  assert.deepEqual(babyLines(c, b, { heard: [], seen: [], round: 6 }).lines, [], "once per time she is set down");
  // the life in play: after her pick-up and drop the look's "may get hungry in about N turns" comes from a record that is kept
  // current in trace mode (it was only kept current when a page was built, so it never ran out)
  const L = lena([call("pick_up_baby", { person: "LENA III" }), call("drop", {}), call("wait", { turns: 1 }), call("wait", { turns: 1 })]);
  await L.until(() => L.calls.length >= 4, 30_000);
  assert.notEqual(L.game.world.babyCare.get(3)?.downAt ?? null, null, "the time she was set down is recorded");
});

test("a baby is told it is hungry each time its food drops to 2 or lower, and a full baby is not told to cry", () => {
  const R = traceRig({ gd, players: [{ id: 1, x: 0, y: 0, age: 1.2, held: 0, female: true, motherId: 2 }, { id: 2, x: 3, y: 0, age: 25, held: 0, female: true }], food: 3, decisions: [] });
  const w = R.game.world, c = ctx(R);
  const due = (food: number, last: number | null, alerts: string[] = []) => {
    (w as unknown as { food: number; foodCapacity: number }).food = food;
    (w as unknown as { foodCapacity: number }).foodCapacity = 5;
    return noticesDue(c, { ...emptyMemory(), told: ["start"], food: last, age: 1, cap: 5, heat: 0 }, { newLife: false, alerts, heard: [], foreign: () => false, assignedSurnames: true }).notices.map((n) => n.text);
  };
  assert.deepEqual(due(3, 4, ["your food fell to half (3/5)"]), [], "above the feeding level: crying would not get her fed");
  assert.deepEqual(due(2, 3, ["you are STARVING (2/5)"]), ["You are hungry: your food is down to 2 of 5. Use say with \"F\" so someone feeds you."]);
  assert.deepEqual(due(2, 2), [], "no drop, no repeat");
  assert.deepEqual(due(1, 2), ["You are starving: 1 of 5. Use say with \"F\" so someone feeds you."]);
  assert.deepEqual(due(0, 1), ["You are starving: 0 of 5. Use say with \"F\" so someone feeds you."]);
});

test("a man who picks up a child gets a factual nursing result once in the next model message", async () => {
  const R = lena([call("pick_up_baby", { person: "the baby girl with the blue milkweed" }), call("look"), call("look")], {
    players: [{ id: 1, x: 0, y: 0, age: 24, held: 0, female: false }, { id: 3, x: 0, y: 0, age: 1, held: 0, female: true }],
    names: [[1, "ETHAN SIRGO"], [3, "LENA III KRETZSCHMER"]],
  });
  await R.until(() => R.calls.length >= 3);
  assert.match(body(R, 1), /You picked up the baby girl with the blue milkweed\.[\s\S]*You cannot nurse this baby\. Their food still drains in your arms/);
  assert.match(body(R, 1), /Set them down beside a woman who can nurse/);
  assert.doesNotMatch(body(R, 2), /You cannot nurse this baby/);
  assert.ok(R.A.trace.mem.nursing, "the accepted observation records the pair");
});

test("both sides learn when nursing changes while held, including weaning, a birthday, release and reload", () => {
  const R = lena([]), w = R.game.world, adult = w.self!, child = w.players.get(3)!;
  adult.held.id = -child.id;
  adult.ageRate = child.ageRate = 0;
  const input = { newLife: false, alerts: [], heard: [], foreign: () => false, assignedSurnames: true };
  let mem = emptyMemory();
  const message = () => {
    const due = noticesDue(ctx(R), mem, input);
    mem.nursing = due.nursing;
    return due.notices.map(n => n.text).filter(t => /food (?:does not|still) drain/.test(t)).join(" ");
  };
  adult.age = 40;
  child.age = 2.99;
  assert.match(message(), /baby's food does not drain/);
  assert.equal(message(), "");
  adult.age = 40.01;
  assert.match(message(), /cannot nurse this baby/);
  child.age = 3;
  assert.match(message(), /Set them down near food so they can eat/);
  const saved = emptyTrace();
  saved.mem = mem;
  mem = readTrace(JSON.parse(JSON.stringify(saved)))!.mem;
  assert.equal(message(), "");
  adult.held.id = 0;
  assert.equal(message(), "");
  adult.held.id = -child.id;
  assert.match(message(), /cannot nurse this child/);

  w.selfId = child.id;
  mem = emptyMemory();
  assert.match(message(), /Your food still drains in their arms\. You can jump down and eat/);
  adult.age = 14;
  assert.match(message(), /Your food does not drain while she holds you/);
  adult.age = 13.99;
  child.age = 2;
  assert.match(message(), /Your food still drains in their arms\. Use say with "F" when hungry/);
  adult.female = false;
  adult.age = 24;
  assert.equal(message(), "", "a change with the same feeding capability adds no chatter");
});

test("a carried child turning three can use the offered jump under the strict grammar and then eat", async () => {
  const R = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 3, held: 0, female: true, motherId: 2 }, { id: 2, x: 0, y: 0, age: 41, held: -1, female: true }],
    tiles: [[1, 0, "Wild Gooseberry Bush"]], food: 1,
    decisions: [call("jump", {}, "I must get down to eat."), call("look", {}, "I can look now.")],
    over: { traceHungerAssist: true, traceStrictReply: true, traceSingleSentence: true, traceThought: "required" },
  });
  R.A.traceNew = false;
  R.A.trace.mem.age = 2;
  R.A.trace.mem.nursing = "2:1:false:false";
  await R.until(() => R.calls.length >= 2);
  assert.match(body(R, 0), /You are now 3[\s\S]*You can jump down and eat[\s\S]*Use jump to get down/);
  const hasJump = (i: number) => (R.calls[i].opts.extra as any).tools.some((t: any) => t.function.name === "jump");
  assert.ok(hasJump(0));
  assert.ok(R.game.sent.includes("JUMP 0 0"));
  assert.ok(!hasJump(1), "jump leaves the menu after release");
  assert.match(body(R, 1), /tried to wriggle out[\s\S]*ate a Gooseberry/);
  assert.doesNotMatch(body(R, 1), /put you down|You wriggled out/);
  assert.equal(body(R, 1).split("stopped carrying you").length - 1, 1);
  assert.ok(R.game.food > 1);
  assert.equal(R.events.filter(e => e.data?.reflex).length, 1, "no reflex while held");
});

test("giving a child to herself is a drop, without a second recipient notice", async () => {
  const notices: unknown[] = [];
  const R = lena([call("give", { person: "LENA III" }), call("look")], {
    players: [{ id: 1, age: 20, x: 0, y: 0, female: true, held: -3 }, { id: 3, age: 1, x: 0, y: 0, female: true, held: 0, motherId: 1 }],
    names: [[1, "LENA KRETZSCHMER"], [3, "LENA III KRETZSCHMER"]],
    hooks: { gave: () => notices.push(true) },
  });
  await R.until(() => R.calls.length >= 2);
  assert.deepEqual(R.game.sent.filter(s => s.startsWith("DROP ")), ["DROP 0 0 -1"]);
  assert.equal(R.game.world.self!.held.id, 0);
  assert.deepEqual(notices, []);
  assert.match(body(R, 1), /You set LENA III down at \(0, 0\)\./);
  assert.doesNotMatch(body(R, 1), /beside LENA III/);
});

test("an untargeted drop from a blocked tile reports the actual child position", async () => {
  const R = traceRig({
    gd, players: [{ id: 1, age: 20, x: 0, y: 0, female: true, held: -2 }, { id: 2, age: 1, x: 0, y: 0, female: true, held: 0, motherId: 1 }],
    tiles: [[0, 0, "Pile of Yew Branches"], [1, 0, "Wild Gooseberry Bush"]], decisions: [call("drop"), call("look")],
  });
  await R.until(() => R.calls.length >= 2);
  assert.equal(R.game.world.self!.held.id, 0);
  const child = R.game.world.players.get(2)!;
  assert.deepEqual(R.game.world.posOf(child), [-1, 0]);
  assert.match(body(R, 1), /You set .* down at \(-1, 0\)\./);
});

test("a nursing woman picking up a four-year-old sees both the refill and the child's ability to self-feed", async () => {
  const R = lena([call("pick_up_baby", { person: "LENA II" }), call("look")]);
  await R.until(() => R.calls.length >= 2);
  assert.match(body(R, 1), /picked up LENA II\. She fed and is full now\./);
  assert.match(body(R, 1), /This child's food does not drain in your arms\. At 3 a child can also eat independently once set down/);
});

test("hunger assist reaches the first, incremental and compacted requests until the player eats", async () => {
  const R = lena([call("look"), call("look"), call("look"), call("look"), call("eat"), call("look")], {
    food: 5, over: { traceHungerAssist: true, traceTurnsMax: 2, traceTurnsKeep: 1 },
  });
  const decisions = () => R.lines.filter(l => typeof l.observation === "string" && l.trace);
  await R.until(() => decisions().length >= 6, 30_000);
  const rows = decisions().slice(0, 6);
  assert.equal(rows.length, 6);
  const advice = "You are very hungry. Use eat with no target now. The nearest food you can pick by hand on your map is Wild Onion (plant) 4 north-east.";
  for (const [i, row] of rows.slice(0, 5).entries()) {
    assert.equal(row.observation.split(advice).length - 1, 1);
    assert.equal(row.observation, body(R, i));
    assert.match(row.observation, /Food: 5 of 20\./);
  }
  assert.ok(rows[4].trace.cuts >= 1);
  assert.ok(rows[4].messages[1].content.includes(advice), "the rebuilt opening retains the advice at that historical point");
  assert.match(rows[5].observation, /ate a Wild Onion/);
  assert.doesNotMatch(rows[5].observation, /Use eat with no target|Eat now/);
  assert.ok(R.game.world.foodShown.has("4,3"), "a named source can be remembered when out of range");
});

test("hunger assist uses the current ability to eat, including hand, age, capacity and carrying", (t) => {
  const R = lena([], { over: { traceHungerAssist: true } });
  const w = R.game.world, me = w.self!;
  const scan = t.mock.method(R.A.body, "foodSources");
  const draft = (food: number, cap: number, alerts: string[] = []): string => {
    Object.assign(w, { food, foodCapacity: cap });
    return R.A.traceDraft(w, alerts.map(reason => ({ reason })), null).text;
  };
  const alert = ["you are STARVING (3/8)"];
  Object.assign(me, { age: 3, ageRate: 0 });
  me.held.id = gd.idByName("Gooseberry")!;
  assert.match(draft(3, 8, alert), /You are starving\. Use eat with no target now to eat the Gooseberry in your hands\./);
  assert.doesNotMatch(draft(3, 8, alert), /Eat now\.|you are STARVING \(/);
  assert.doesNotMatch(draft(4, 8), /Use eat|You are starving\.|You are very hungry\./);
  assert.doesNotMatch(draft(3, 3, alert), /[Ss]tarving|Use eat|Eat now/);
  assert.doesNotMatch(draft(0, 0, alert), /[Ss]tarving|Use eat|Eat now/);
  me.held.id = gd.idByName("Hog Cut")!;
  assert.match(draft(3, 8), /Your hands are taken by the Hog Cut\. Ask for help getting food\./);
  me.held.id = 0;
  w.players.get(4)!.held.id = -me.id;
  assert.match(draft(3, 8), /Use jump to get down so you can get food\./);
  w.players.get(4)!.held.id = 0;
  me.age = 2.999;
  assert.match(draft(1, 8), /Use say with "F" so someone feeds you\./);
  assert.doesNotMatch(draft(1, 8), /Use eat|within 20 tiles/);
  assert.equal(scan.mock.callCount(), 0, "ineligible players, held meals and physical restrictions do not scan the map");
  me.age = 3;
  assert.match(draft(4, 17), /You are very hungry\. Use eat with no target now/);
  assert.doesNotMatch(draft(5, 17), /Use eat/);
  R.A.cfg.traceHungerAssist = false;
  assert.doesNotMatch(draft(3, 8), /You are starving|Use eat/);
  assert.match(draft(3, 8, alert), /You are starving: 3 of 8\. Eat now\./);
  assert.equal(scan.mock.callCount(), 1);
});

test("hunger assist limits targetless eat to 20 tiles and uses the player's own previous sighting beyond that", () => {
  const R = lena([], { tiles: [[20, 0, "Wild Gooseberry Bush"]], food: 4, over: { traceHungerAssist: true } });
  const w = R.game.world, me = w.self!;
  const draft = () => R.A.traceDraft(w, [], null);
  const near = draft();
  assert.match(near.text, /Use eat with no target now\..*Wild Gooseberry Bush 20 east\./);
  me.x = -1;
  assert.match(draft().text, /Your current map shows no food you can pick by hand within 20 tiles\. Walk further to see new ground/);
  assert.doesNotMatch(draft().text, /You saw a Wild Gooseberry Bush|Use eat with no target/);
  me.x = 0;
  R.A.traceCommit(near, { name: "look", args: {}, thought: "" });
  me.x = -1;
  assert.match(draft().text, /within 20 tiles\. You saw a Wild Gooseberry Bush at \(20,0\), 21 tiles away, earlier \(it may have changed since\)/);
});

// AUDRIE, round 431: the empty bush was 7 tiles away in the ordinary view, the fruiting bush 15 away on her map.
const berryBush = (stock: number) => [...gd.objects.keys()].find(id => gd.name(id) === `Wild Gooseberry Bush (${stock}/6 left)`)!;
function audrie(target: Record<string, unknown>, food = 3, assist = true) {
  return traceRig({
    gd, players: [{ id: 1, x: -314, y: 458, age: 6, held: 0, female: true }],
    tiles: [[-312, 465, "Empty Wild Gooseberry Bush"]], food,
    setup: g => { g.cap = 10; g.setTile(-322, 443, berryBush(5)); },
    decisions: [call("go", target), call("look")], over: { traceHungerAssist: assist, traceRepeatGuard: true },
  });
}

test("a hungry player's bare plant name reaches the fruiting bush shown in this decision, despite the closer empty bush", async () => {
  const R = audrie({ target: "Wild Gooseberry Bush" });
  await R.until(() => R.calls.length >= 2);
  assert.match(body(R, 0), /Wild Gooseberry Bush \(5\/6 left\) 15 south-west\./);
  const walk = R.events.find(e => e.data?.action?.type === "go")!;
  assert.deepEqual(walk.data.action, { type: "go", target: "Wild Gooseberry Bush", x: -322, y: 443 });
  assert.deepEqual(walk.data.to, [-322, 443]);
  assert.match(body(R, 1), /to the Wild Gooseberry Bush \(5\/6 left\) at \(-322, 443\)/);
  assert.deepEqual(R.agent.trace!.turns[0].args, { target: "Wild Gooseberry Bush" });
});

// A map change reaches this client after the target resolves, by the time the walk finishes.
function changeOnArrival(R: TraceRig, replacement?: number) {
  const go = R.A.body.go.bind(R.A.body);
  R.A.body.go = async (x: number, y: number, limit: number) => {
    const reply = await go(x, y, limit);
    if (replacement === undefined) R.game.world.cells.delete(`${x},${y}`);
    else R.game.world.handle({ type: "MX", changes: [
      { x, y, floor: 0, obj: { id: replacement, contained: [] }, responsibleId: 2 },
    ] });
    return reply;
  };
}

test("arriving on a named object's old tile reports only what is visible now", async () => {
  for (const [target, now, expected] of [
    ["Dug Wild Carrot", 0, "where the Dug Wild Carrot was, at (2, 0). There is no object there now."],
    ["Carrot", gd.idByName("Stone")!, "where the Dug Wild Carrot was, at (2, 0). The tile now holds a Stone."],
    ["Dug Wild Carrot", gd.idByName("Dug Wild Carrot")!, "the Dug Wild Carrot at (2, 0)."],
  ] as const) {
    const R = traceRig({
      gd, players: [{ id: 1, x: 0, y: 0, age: 22, female: true, held: 0 }],
      tiles: [[2, 0, "Dug Wild Carrot"]], decisions: [call("go", { target }), call("look")],
    });
    changeOnArrival(R, now);
    await R.until(() => R.calls.length >= 2);
    assert.equal(body(R, 1).split("\n")[0], "You walked 2 tiles to " + expected);
  }
});

test("a plant that disappears during a long food-guided walk is not reported as still there", async () => {
  const R = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 22, female: true, held: 0 }],
    setup: g => g.setTile(19, 0, 805), // Wild Onion (plant)
    food: 3, over: { traceHungerAssist: true },
    decisions: [call("go", { target: "Wild Onion" }), call("look")],
  });
  changeOnArrival(R, 0);
  await R.until(() => R.calls.length >= 2);
  assert.equal(body(R, 1).split("\n")[0], "You walked 19 tiles to where the Wild Onion (plant) was, at (19, 0). There is no object there now.");
});

test("food-guided arrivals distinguish changed stock, empty bushes and unknown cells", async () => {
  for (const now of [berryBush(1), gd.idByName("Empty Wild Gooseberry Bush")!, 0, undefined]) {
    const R = audrie({ target: "Wild Gooseberry Bush" });
    changeOnArrival(R, now);
    await R.until(() => R.calls.length >= 2);
    const arrival = body(R, 1).split("\n")[0];
    if (now === berryBush(1)) assert.equal(arrival, "You walked 15 tiles to the Wild Gooseberry Bush (1/6 left) at (-322, 443).");
    else if (now === undefined) assert.equal(arrival, "You walked 15 tiles to where you saw the Wild Gooseberry Bush (5/6 left) at (-322, 443).");
    else assert.equal(arrival, "You walked 15 tiles to where the Wild Gooseberry Bush (5/6 left) was, at (-322, 443). " +
      (now ? "The tile now holds an Empty Wild Gooseberry Bush." : "There is no object there now."));
  }
});

test("a cued walk checks the same tile when the act window opens, even if someone has picked fruit since the decision", async () => {
  for (const [id, available] of [[berryBush(4), true], [gd.idByName("Empty Wild Gooseberry Bush")!, false], [gd.idByName("Wild Onion")!, false], [0, false]] as const) {
    const R = audrie({ target: "Wild Gooseberry Bush (5/6 left) 15 south-west" });
    const d = await R.agent.decideTurn();
    assert.ok(d && d.kind === "reply" && d.cuedWalk);
    R.game.world.handle({ type: "MX", changes: [{ x: -322, y: 443, floor: 0, obj: { id, contained: [] }, responsibleId: 3 }] });
    const action = d.reply.action;
    const result = await R.A.traceExecute(action, d.cuedWalk);
    if (available) {
      assert.equal(result, null);
      assert.deepEqual([action.x, action.y], [-322, 443]);
      assert.equal(R.A.traceReached, "the Wild Gooseberry Bush (4/6 left)");
    } else {
      assert.match(result, /you were shown at \(-322, 443\) no longer offers that food there/);
      assert.deepEqual([action.x, action.y], [undefined, undefined]);
    }
  }
});

test("only a name that identifies the current cue binds a walk; other coordinates, names, and decisions use normal navigation", async () => {
  const matched = (q: string) => namesCuedFood(q, "Wild Gooseberry Bush (5/6 left)", "15 south-west");
  assert.ok(matched("Wild Gooseberry Bush") && matched("Wild Gooseberry Bush (5/6 left)"));
  assert.ok(matched("the Wild Gooseberry Bush, 15 tiles south-west") && matched("Wild Gooseberry Bush (5/6 left) 15 south-west"));
  for (const q of ["Gooseberry", "Bush", "Empty Wild Gooseberry Bush", "Wild Gooseberry Bush (0/6 left)", "Wild Gooseberry Bush (4/6 left)", "Wild Gooseberry Bush 14 south-west", "15 south-west"]) assert.equal(matched(q), false, q);
  assert.ok(namesCuedFood("Wild Onion", "Wild Onion (plant)", "here"));
  assert.ok(namesCuedFood("Wild Onion (plant) here", "Wild Onion (plant)", "here"));
  assert.equal(namesCuedFood("Wild Onion (not edible yet)", "Wild Onion (plant)", "here"), false);
  for (const [target, food, assist, expected] of [
    [{ target: "Wild Gooseberry Bush" }, 10, true, [-312, 465]],
    [{ target: "Wild Gooseberry Bush" }, 3, false, [-312, 465]],
    [{ target: "Empty Wild Gooseberry Bush" }, 3, true, [-312, 465]],
    [{ target: "Wild Gooseberry Bush", x: -312, y: 465 }, 3, true, [-312, 465]],
    [{ x: -311, y: 459 }, 3, true, [-311, 459]],
    [{ target: "15 south-west" }, 3, true, [-329, 443]],
  ] as const) {
    const R = audrie(target, food, assist);
    R.game.world.foodShown.set("-322,443", { x: -322, y: 443, id: berryBush(5) });
    const d = await R.agent.decideTurn();
    assert.ok(d && d.kind === "reply" && !d.cuedWalk);
    const action = d.reply.action;
    assert.equal(await R.A.traceExecute(action, d.cuedWalk), null);
    assert.deepEqual([action.x, action.y], expected);
  }
});

// FELICITY, round 786: an empty bush in view, no food within 20 tiles, one earlier sighting 24 tiles away.
function felicity(target: Record<string, unknown> = { target: "Wild Gooseberry Bush" }, assist = true) {
  const R = traceRig({
    gd, players: [{ id: 1, x: -312, y: 450, age: 15.95, held: 0, female: true }],
    tiles: [[-320, 447, "Empty Wild Gooseberry Bush"]], food: 0,
    setup: g => g.setTile(-288, 470, berryBush(1)),
    decisions: [call("go", target), call("look")], over: { traceHungerAssist: assist, traceRepeatGuard: true },
  });
  const w = R.game.world;
  w.foodShown.set("-288,470", { x: -288, y: 470, id: berryBush(1), seenAt: w.cell(-288, 470)!.t });
  R.A.lastReflexGameS = R.A.gameTimeNow();
  return R;
}

test("a hungry player's named walk follows the specific earlier food sighting and still stops after 20 tiles", async () => {
  const R = felicity();
  await R.until(() => R.calls.length >= 2);
  assert.match(body(R, 0), /You saw a Wild Gooseberry Bush \(1\/6 left\) at \(-288,470\), 24 tiles away, earlier \(it may have changed since\)/);
  const walk = R.events.find(e => e.data?.action?.type === "go")!;
  assert.deepEqual(walk.data.action, { type: "go", target: "Wild Gooseberry Bush", x: -288, y: 470 });
  assert.match(body(R, 1), /You walked 20 tiles toward where you saw a Wild Gooseberry Bush \(1\/6 left\)\. You are at \(-?\d+, -?\d+\)\. 4 tiles to go\./);
  assert.deepEqual(R.agent.trace!.turns[0].args, { target: "Wild Gooseberry Bush" });
});

test("a remembered walk retains its original sighting when the map is cropped and never changes to another plant", async () => {
  for (const [newId, canVisit] of [[undefined, true], [berryBush(3), true], [gd.idByName("Empty Wild Gooseberry Bush")!, false], [0, false], [gd.idByName("Wild Onion")!, false]] as const) {
    const R = felicity({ target: "Wild Gooseberry Bush (1/6 left)" });
    const w = R.game.world, sighting = w.foodShown.get("-288,470")!;
    // The client has lost the map cell, but the player was explicitly shown this location earlier.
    w.cells.delete("-288,470");
    const d = await R.agent.decideTurn();
    assert.ok(d && d.kind === "reply" && d.cuedWalk?.kind === "remembered");
    assert.deepEqual(d.cuedWalk, { ...sighting, kind: "remembered" });
    assert.equal(w.foodShown.get("-288,470"), sighting, "repeating a memory is not a new sighting");
    if (newId !== undefined) w.handle({ type: "MX", changes: [{ x: -288, y: 470, floor: 0, obj: { id: newId, contained: [] }, responsibleId: 2 }] });
    const action = d.reply.action;
    const result = await R.A.traceExecute(action, d.cuedWalk);
    if (canVisit) {
      assert.equal(result, null);
      assert.deepEqual([action.x, action.y], [-288, 470]);
      assert.equal(R.A.traceReached, "where you saw a Wild Gooseberry Bush (1/6 left)");
    } else {
      assert.match(result, /at \(-288, 470\) no longer offers that food there/);
      assert.deepEqual([action.x, action.y], [undefined, undefined]);
      const next = R.A.traceDraft(w, [], null);
      assert.match(next.text, /within 20 tiles\. Walk further to see new ground/);
      assert.equal(next.foodShown, undefined, "an edible replacement was never shown as the original sighting");
    }
  }
});

test("an old food sighting never overrides explicit coordinates, an empty bush, a full stomach, or the disabled assist", async () => {
  for (const [target, assist, food, expected] of [
    [{ x: -304, y: 448 }, true, 0, [-304, 448]],
    [{ target: "Empty Wild Gooseberry Bush" }, true, 0, [-320, 447]],
    [{ target: "Wild Gooseberry Bush" }, false, 0, [-320, 447]],
    [{ target: "Wild Gooseberry Bush" }, true, 12, [-320, 447]],
  ] as const) {
    const R = felicity(target, assist);
    R.game.world.food = food;
    const d = await R.agent.decideTurn();
    assert.ok(d && d.kind === "reply" && !d.cuedWalk);
    const action = d.reply.action;
    assert.equal(await R.A.traceExecute(action, d.cuedWalk), null);
    assert.deepEqual([action.x, action.y], expected);
  }
});

// --- 2. her own child by the words the look uses

test("'your baby', 'my baby', 'baby', 'my daughter' pick out her own child; several are listed; a named child shows her name", async () => {
  const R = lena([call("pick_up_baby", { person: "your baby" }), call("use", { target: "Stone" }), call("drop", { target: "your baby" }), call("go", { target: "my daughter" })]);
  const w = R.game.world, c = ctx(R);
  const others = [...w.players.values()].filter((p) => p.id !== 1);
  assert.deepEqual(kinTarget(c, "your baby", others), { kind: "one", id: 3 });
  assert.deepEqual(kinTarget(c, "my baby", others), { kind: "one", id: 3 });
  assert.deepEqual(kinTarget(c, "Baby", others), { kind: "one", id: 3 });
  assert.deepEqual(kinTarget(c, "my daughter", others).kind, "several", "LENA II and LENA III are both her daughters");
  assert.deepEqual(kinTarget(c, "my son", others), { kind: "none" });
  assert.deepEqual(kinTarget(c, "the girl", others), { kind: "none" }, "a description, not a kin word");
  assert.deepEqual(kinTarget(c, "Stone", others), { kind: "none" });
  await R.until(() => R.calls.length >= 5, 30_000);
  assert.match(body(R, 0), /People: LENA III \(your baby, 1, blue milkweed in hair\) on the ground beside you/, "the look shows her name");
  assert.match(body(R, 1), /^You picked up LENA III\./);
  // with her in her arms: the refusal names her plainly, and a drop that names her sets her down
  assert.match(body(R, 2), /^Nothing happened: your arms are full: you are carrying baby LENA III; put the baby down first\./);
  assert.match(body(R, 3), /^You set LENA III down at \(0, 0\)\./);
  assert.match(body(R, 4), /^Nothing happened: "my daughter" fits more than one person: LENA III, LENA II; say which\./);
});

test("an unnamed baby is 'your baby' in every result, never 'baby your baby'", async () => {
  const R = lena([call("pick_up_baby", { person: "your baby" }), call("use", { target: "Stone" }), call("drop", { target: "my baby" })], { names: [[1, "LENA KRETZSCHMER"], [2, "LENA II KRETZSCHMER"]] });
  await R.until(() => R.calls.length >= 4, 30_000);
  assert.match(body(R, 1), /^You picked up your baby\./);
  assert.match(body(R, 2), /^Nothing happened: your arms are full: you are carrying your baby; put the baby down first\./);
  assert.match(body(R, 3), /^You set your baby down at \(0, 0\)\./);
  assert.doesNotMatch(R.calls.at(-1)!.messages.map((m) => m.content).join("\n"), /baby your baby|nobody in view is/);
});

// --- 3. naming with empty arms

test("a naming phrase says who was named and where the child is", () => {
  const R = lena([], { names: [[1, "LENA KRETZSCHMER"], [3, "ELIRA KRETZSCHMER"]] });
  const w = R.game.world, c = ctx(R);
  place(w, 3, 1, 0);
  assert.equal(namedText(c, [3]), "You named your baby ELIRA. She is on the ground 1 tile east, not in your arms.");
  assert.equal(
    resultText('say "YOU ARE ELIRA"', 'said "YOU ARE ELIRA"; this named ELIRA KRETZSCHMER', { action: { type: "say" }, named: namedText(c, [3]) }),
    'You said "YOU ARE ELIRA". You named your baby ELIRA. She is on the ground 1 tile east, not in your arms.',
  );
  w.players.get(1)!.held = { id: -3, contained: [] } as never;
  if (w.carrierOf(w.players.get(3)!)?.id === 1) assert.equal(namedText(c, [3]), "You named your baby ELIRA. She is in your arms.");
});

// --- 4. drop

test("drop: a target that names what she holds is a plain drop next to her, and the description says what a target is", async () => {
  const R = lena([call("use", { target: "Stone" }), call("drop", { target: "Stone" }), call("use", { target: "Stone" }), call("drop", { target: "the stone", x: 0, y: 0 })]);
  await R.until(() => R.calls.length >= 5, 30_000);
  assert.match(body(R, 2), /^You put the Stone down at \(-?\d, -?\d\)\./);
  assert.match(body(R, 4), /^You put the Stone down at \(-?\d, -?\d\)\./);
  assert.doesNotMatch(body(R, 2) + body(R, 4), /Nothing happened|nothing called/);
  const drop = traceTools({ age: 23, thinkTurns: 6 }).find((t) => t.function.name === "drop")!.function.description;
  assert.match(drop, /the target is the container or place it goes to, not the thing you hold/);
});

// --- 5. go

test("go: one call walks at most 20 tiles and says how far is left", async () => {
  const R = lena([call("go", { x: 70, y: 0 }), call("go", { x: 70, y: 0 }), call("go", { x: 70, y: 0 }), call("go", { x: 70, y: 0 })], { over: { thinkNudgeOnRepeat: 3, thinkNudgeRepeatWording: "b", thinkNudgeRepeatGap: 15 } });
  await R.until(() => R.calls.length >= 5, 60_000);
  assert.equal(body(R, 1).split("\n")[0], "You walked 20 tiles toward (70, 0). You are at (20, 0). 50 tiles to go.");
  assert.equal(body(R, 2).split("\n")[0], "You walked 20 tiles toward (70, 0). You are at (40, 0). 30 tiles to go.");
  assert.equal(body(R, 3).split("\n")[0], "You walked 20 tiles toward (70, 0). You are at (60, 0). 10 tiles to go.");
  assert.equal(body(R, 4).split("\n")[0], "You walked 10 tiles to (70, 0).");
  assert.doesNotMatch(R.calls.at(-1)!.messages.map((m) => m.content).join("\n"), /same thing/, "walking on is not a repeat that changed nothing");
});

test("a blocked one-tile compass walk says the player stayed put and counts toward the repeat guard", async () => {
  // SERAPHINA SIRGO, round 1012: the adjacent Bald Cypress Tree was exactly one tile north.
  const R = traceRig({
    gd, players: [{ id: 1, x: -311, y: 472, age: 54.45, held: 0, female: true }],
    tiles: [[-311, 473, "Bald Cypress Tree"]], food: 0, setup: g => { g.cap = 10; },
    decisions: [...Array(4).fill(call("go", { target: "north" })), call("look")], over: { traceRepeatGuard: true },
  });
  R.A.lastReflexGameS = R.A.gameTimeNow();
  await R.until(() => R.calls.length >= 5);
  const stays = "You stayed at (-311, 472). The Bald Cypress Tree at (-311, 473) blocked your walk north.";
  for (const i of [1, 2, 3]) assert.equal(body(R, i).split("\n")[0], stays);
  const walks = R.events.filter(e => e.data?.action?.type === "go");
  assert.equal(walks.length, 3);
  for (const walk of walks) {
    assert.deepEqual(walk.data.from, [-311, 472]);
    assert.deepEqual(walk.data.from, walk.data.to);
    assert.match(walk.text, /blocks walking; you're next to it/);
  }
  assert.ok(R.events.some(e => e.data?.repeatSuppressed && e.data.tool === "go" && e.data.consecutive === 4));
});

test("a child's partial compass walk reports actual displacement and the blocked goal; a named approach reports arrival", async () => {
  // LIA LAGRO, round 1075: she asked for four tiles north and reached the third.
  const R = traceRig({
    gd, players: [{ id: 1, x: -281, y: 485, age: 8.08, held: gd.idByName("Flint Chip")!, female: true }],
    food: 9, setup: g => {
      g.cap = 12;
      g.setTile(-281, 489, [...gd.objects.keys()].find(id => gd.name(id) === "Lombardy Poplar Tree (with branch)")!);
    },
    decisions: [call("go", { target: "4 tiles north", x: -281, y: 485 }), call("go", { target: "Lombardy Poplar Tree" }), call("look")],
  });
  await R.until(() => R.calls.length >= 3);
  assert.equal(body(R, 1).split("\n")[0], "You walked 3 tiles from (-281, 485) to (-281, 488). The Lombardy Poplar Tree with a branch at (-281, 489) blocked your walk north.");
  assert.equal(body(R, 2).split("\n")[0], "You are already next to the Lombardy Poplar Tree with a branch. You are at (-281, 488).");
});

test("go: arriving next to a thing that cannot be walked on is an arrival; a stop says how far she got, why, and what is left", () => {
  const go = { action: { type: "go" } };
  assert.equal(resultText('go "Canada Goose Pond"', "the Canada Goose Pond with Egg at (-312,480) blocks walking; you're next to it at (-311,480)", { ...go, from: [-304, 472], to: [-311, 480], reached: "the Canada Goose Pond with Egg", goal: [-312, 480] }),
    "You walked 8 tiles to the Canada Goose Pond with Egg. You are next to it, at (-311, 480).");
  assert.equal(resultText("go", "the Maple Tree (with branch) at (0,-2) blocks walking; you're next to it at (0,-1)", { ...go, from: [0, -1], to: [0, -1], goal: [0, -2] }), "You are already next to the Maple Tree with a branch. You are at (0, -1).");
  // a wound on the way, with the body's notes about the animals the way passed
  assert.equal(
    resultText("go (0,-1)", "stopped: a Wolf wounded you at (-224,394) (Bite Wound) (your path passed within 2 tiles of a Wolf at (-237,405); no safer way around; your path passed through a Wolf at (-228,398); no safer way around)", { ...go, from: [-250, 420], to: [-224, 394], goal: [0, -1] }),
    "You walked 26 tiles toward (0, -1) and stopped at (-224, 394). A Wolf wounded you (Bite Wound). 395 tiles to go.",
  );
  assert.equal(resultText("go", "arrived (your path passed within 2 tiles of a Wolf at (5,5); no safer way around)", { ...go, from: [0, 0], to: [9, 9] }), "You walked 9 tiles to (9, 9). Your way passed within 2 tiles of a Wolf.");
  // she could not get next to it: an unfinished walk, not "Nothing happened"
  assert.equal(
    resultText("go", "the Tule Reeds at (-317,471) blocks walking, and you couldn't get next to it: stopped walking at (-299,460): your food fell to a quarter (5/20)", { ...go, from: [-298, 460], to: [-299, 460], reached: "the Tule Reeds", goal: [-317, 471] }),
    "You walked 1 tile toward the Tule Reeds and stopped at (-299, 460). Your food fell to a quarter (5/20). 18 tiles to go.",
  );
  // F: a carried baby's move is not her walk, and it did not "stop"
  assert.equal(resultText("go", "stopped walking at (3,-3): a wolf is 2 tiles away to the east, at (5, -3)", { ...go, from: [0, 0], to: [3, -3], carriedBy: "LENA", goal: [9, -3], alert: () => "A wolf is 2 tiles away, to the east." }), "LENA carried you 3 tiles to (3, -3). A wolf is 2 tiles away, to the east. 6 tiles to go.");
});

test("a dangerous animal is told from where she stands, and a walk under way is warned from where she is on it", () => {
  const wolf = gd.idByName("Wolf")!;
  const R = lena([]);
  const g = R.game, w = g.world, c = ctx(R);
  g.setTile(15, 0, wolf);
  w.handle({ type: "MX", changes: [{ x: 15, y: 0, floor: 0, obj: { id: wolf, contained: [] }, responsibleId: -1 }] });
  // on a walk east the client holds the leg's end (14, 0) as her place: the wolf would be "1 tile away" while she is 15 off
  place(w, 1, 14, 0);
  const stale = dangerEvents(w, gd, new Map(), 1, { radius: 5, cooldownRounds: 5 });
  assert.match(stale[0].reason, /^a wolf is 1 tile away to the east, at \(15, 0\)$/);
  assert.deepEqual(dangerEvents(w, gd, new Map(), 1, { radius: 5, cooldownRounds: 5, from: [2, 0] }), [], "from where she really is, it is not near yet");
  assert.match(dangerEvents(w, gd, new Map(), 1, { radius: 5, cooldownRounds: 5, from: [11, 0] })[0].reason, /^a wolf is 4 tiles away to the east/);
  // and whatever the alert said, the message words it from where she stands when it is built
  place(w, 1, 9, 0);
  assert.equal(alertText(c, stale[0].reason), "A wolf is 6 tiles away, to the east.");
  place(w, 1, -20, 0);
  assert.equal(alertText(c, stale[0].reason), "A wolf came near and is out of sight now.");
  assert.equal(alertText(c, "your food fell to half (10/20)"), "Your food fell to half (10 of 20).");
  // a walk stopped by her baby's cry says it in the same words as Meanwhile
  assert.equal(alertText(c, 'your baby LENA III says "F" (hungry; holding it nurses it)'), "Your baby LENA III is crying for food.");
});

// --- 6. speech cut by age, every time

test("a line cut by her age shows what was said and the limit each time, and the limit is kept for recall once", async () => {
  const long = "Elara, would you like to collect more clay or explore the forest with me today?";
  const R = lena([call("say", { text: long }), call("say", { text: long }), call("recall")], { players: [{ id: 1, x: 0, y: 0, age: 14.2, held: 0, female: true }] , names: [[1, "LENA KRETZSCHMER"]] });
  await R.until(() => R.calls.length >= 4, 30_000);
  // the limit every time; "You will remember this." with the first cut only (the limit is the same at the second)
  assert.match(body(R, 1), /^You said: "ELARA, WOULD YOU LIKE TO COLLECT MORE CLAY OR EXPLORE THE F[A-Z ]*"\. You can say about \d+ letters at a time at your age\. You will remember this\.\n/);
  // (the same words as her previous say: "again")
  assert.match(body(R, 2), /^You said: "ELARA, WOULD YOU LIKE TO COLLECT MORE CLAY OR EXPLORE THE F[A-Z ]*" again\. You can say about \d+ letters at a time at your age\.\n/);
  assert.doesNotMatch(body(R, 1) + body(R, 2), /cut short|for now/);
  assert.equal(body(R, 3).split("you can say about").length - 1, 1, "one line in what she has learned");
});

// --- 7. recall

test("recall's description leads with looking a thing up; the system prompt's sentence about recall is unchanged", () => {
  const recall = traceTools({ age: 23, thinkTurns: 6 }).find((t) => t.function.name === "recall")!.function.description;
  assert.match(recall, /^Look up how a thing is made, and bring back what you know: /);
  assert.match(recall, /With no topic, bring to mind all of your memories/);
});

// --- 8. a death and its grave

test("a child's death is told plainly, with the cause and the grave; the grave is not something the dead child put down", () => {
  const R = lena([], { names: [[1, "LENA KRETZSCHMER"], [3, "ELIRA KRETZSCHMER"]] });
  const w = R.game.world, c = ctx(R);
  const grave = gd.idByName("Fresh Grave")!;
  R.game.setTile(-4, -4, grave);
  w.handle({ type: "MX", changes: [{ x: -4, y: -4, floor: 0, obj: { id: grave, contained: [] }, responsibleId: 3 }] });
  const baby = { ...w.players.get(3)!, x: -4, y: -4 };
  const died: SeenEvent = { t: 2, kind: "died", text: "{0} died at (-4, -4): starved", people: [baby] };
  const put: SeenEvent = { t: 1, kind: "did", text: "{0} put down a Fresh Grave at (-4, -4)", people: [baby] };
  assert.equal(deathText(c, died), "Your baby ELIRA died of hunger. Her grave is 4 tiles south-west.");
  const mw = meanwhileText(c, { heard: [], seen: [put, died], alerts: ["ELIRA died 4 tiles away"], othersActions: false })!;
  assert.equal(mw, "Meanwhile: Your baby ELIRA died of hunger. Her grave is 4 tiles south-west.");
  // a death out of sight has only its alert, as a sentence
  assert.equal(meanwhileText(c, { heard: [], seen: [], alerts: ["ELIRA died 14 tiles away"], othersActions: false }), "Meanwhile: ELIRA died, 14 tiles away.");
});

// --- A. the hunger notice is of her food now

test("a hunger notice is worded from her food at the moment of the message, and dropped when she has eaten past the band", () => {
  const R = lena([]);
  const w = R.game.world, c = ctx(R);
  const due = (food: number, alerts: string[]) => {
    (w as unknown as { food: number }).food = food;
    (w as unknown as { foodCapacity: number }).foodCapacity = 20;
    const d = noticesDue(c, { ...emptyMemory(), told: ["start", "carrying"], food: null, age: 23, cap: 20, heat: 0 }, { newLife: false, alerts, heard: [], foreign: () => false, assignedSurnames: true });
    return { texts: d.notices.map((n) => n.text), skip: d.skip };
  };
  assert.deepEqual(due(10, ["your food fell to half (10/20)"]).texts, ["You are getting hungry: your food is down to 10 of 20. eat picks and eats the nearest food."]);
  // she ate in the same window: the alert's numbers are stale
  assert.deepEqual(due(14, ["your food fell to half (10/20)"]).texts, []);
  // the reflex fed her from 2 to 6: not "starving: 2 of 20" above "Food: 6 of 20"
  assert.deepEqual(due(6, ["you are STARVING (2/20)"]).texts, ["You are getting hungry: your food is down to 6 of 20. eat picks and eats the nearest food."]);
  assert.deepEqual(due(2, ["you are STARVING (2/20)"]).texts, ["You are starving: 2 of 20. Eat now."]);
  // and the stale alert itself stays out of Meanwhile
  assert.equal(meanwhileText(c, { heard: [], seen: [], alerts: ["you are STARVING (2/20)"], othersActions: false, skip: due(14, ["you are STARVING (2/20)"]).skip }), null);
});

// --- B. a go to a person who walked on

test("go to a person who walked on meanwhile says where she was and where she is now", async () => {
  const R = lena([call("go", { target: "LENA II" }), call("go", { target: "LENA III" })]);
  const w = R.game.world;
  R.coord.start();
  // LENA II walks 7 tiles north while her mother is on the way
  const end = Date.now() + 20_000;
  while (!R.game.sent.some((s) => s.startsWith("MOVE")) && Date.now() < end) await sleep(2);
  place(w, 2, 8, 7);
  while (R.calls.length < 3 && Date.now() < end) await sleep(5);
  await R.coord.stop();
  assert.equal(body(R, 1).split("\n")[0], "You walked 8 tiles to where LENA II was, at (8, 0). She is now 7 tiles north.");
  assert.equal(body(R, 2).split("\n")[0], "You walked 8 tiles to LENA III at (0, 0).", "someone who stayed is reached");
  assert.equal(resultText('go "LENA II"', "arrived", { action: { type: "go" }, from: [0, 0], to: [8, 0], reached: "LENA II" }), "You walked 8 tiles to LENA II at (8, 0).");
});

// --- C, D, E. the window and the token gauge

test("the token gauge keeps its wider margin after a refusal, and is saved with the conversation", () => {
  const g = new TokenGauge();
  const before = g.estimate(10_000);
  g.refused();
  g.observe(10_000, 3200);
  assert.ok(g.estimate(10_000) > before * 1.05, "the next reply's token count does not erase the margin");
  const t = emptyTrace();
  t.gauge = { ratio: 0.27, margin: g.margin };
  assert.deepEqual(readTrace(JSON.parse(JSON.stringify(t)))!.gauge, { ratio: 0.27, margin: g.margin });
  assert.equal(readTrace(JSON.parse(JSON.stringify(emptyTrace())))!.gauge, undefined);
});

test("after a cut for the token budget the kinds she was told of start again, as after a cut for the turn cap", async () => {
  const steps = Array.from({ length: 14 }, () => call("wait", { turns: 1 }));
  // Keep the same narrow history budget when the tool menu grows. The uncut opening must still fit.
  const tokensPerChar = 0.3;
  const limit = Math.ceil(requestChars([], traceTools({ age: 23, thinkTurns: 6 })) * tokensPerChar) + 950;
  const R = lena(steps, { over: { llmMaxModelLen: limit }, server: { limit, tokensPerChar } });
  await R.until(() => R.calls.length >= 14 || R.A.trace.cuts > 0, 60_000);
  assert.ok(R.A.trace.cuts > 0, "the budget cut the window");
  assert.equal(R.refused, 0);
  // right after the answered message that followed the cut, only that message's kinds are held as told
  assert.equal(R.A.traceBudgetCut, false);
  assert.deepEqual(R.A.trace.mem.kinds, [], "the kinds told before the cut are no longer held as told");
});

test("'where you left it' is said of things she put down, not of a tree she took a branch from", () => {
  const R = lena([]);
  const g = R.game, w = g.world, c = ctx(R);
  const tree = gd.idByName("Maple Tree")!, stone = gd.idByName("Stone")!;
  for (const [x, y, id] of [[3, 3, tree], [4, 3, stone]] as const) {
    g.setTile(x, y, id);
    w.handle({ type: "MX", changes: [{ x, y, floor: 0, obj: { id, contained: [] }, responsibleId: 1 }] });
  }
  const nv = newInView(c, [], [])!.text!;
  assert.match(nv, /Stone 4 north-east, where you left it\./);
  assert.doesNotMatch(nv, /Maple Tree[^.]*where you left it/);
  assert.match(nv, /Maple Tree/);
});

test("West 84, Sage Lagro r1142: a one-tile diagonal move gives the actual final tile", () => {
  const go = { action: { type: "go", target: "northwest" }, from: [-605, 443] as [number, number] };
  assert.equal(resultText('go "northwest"', "arrived", { ...go, to: [-606, 444] }), "You walked 1 tile to (-606, 444).");
  assert.equal(resultText('go "northwest"', "no path found", { ...go, to: go.from }),
    "Nothing happened: there is no way to walk there from here. You are at (-605, 443).");
  assert.equal(resultText('go "northwest"', "the Maple Tree at (-606,444) blocks walking; you're next to it", { ...go, to: go.from }),
    "You stayed at (-605, 443). The Maple Tree at (-606, 444) blocked your walk north-west.");
  assert.equal(resultText('go "northwest"', "no path found", { ...go, goal: [-606, 444] }),
    "Nothing happened: there is no way to walk there from here.");
});

test("go resolves compass targets from the player's current tile and keeps the usual walking limit", async () => {
  const R = lena([
    call("go", { target: "west" }),
    call("go", { target: "2 north-east" }),
    call("go", { target: "13 tiles east", x: 400, y: -300 }),
    call("go", { target: "25 south" }),
    call("go", { target: "0 west" }),
    call("wait"),
  ]);
  await R.until(() => R.calls.length >= 6, 60_000);
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => body(R, i).split("\n")[0]), [
    "You walked 1 tile to (-1, 0).",
    "You walked 2 tiles to (1, 2).",
    "You walked 13 tiles to (14, 2).",
    "You walked 20 tiles toward (14, -23). You are at (14, -18). 5 tiles to go.",
    "Nothing happened: give a positive whole number of tiles for a compass walk.",
  ]);
});

test("compass targets accept the world's eight directions and leave other names for the name resolver", () => {
  for (const [target, dx, dy] of [
    ["north", 0, 1], ["13 tiles east", 13, 0], ["south", 0, -1], ["1 west", -1, 0],
    ["2 north-east", 2, 2], ["3 steps NW", -3, 3], ["12 tiles north-west", -12, 12], ["southeast", 1, -1], ["south west", -1, -1],
  ] as const) assert.deepEqual(compassDestination([9, -4], target), [9 + dx, -4 + dy]);
  for (const name of ["West Marker", "Juniper Tree 2 north-east", "Turkey", "(3, 4)"]) assert.equal(compassDestination([9, -4], name), null);
  for (const bad of ["-2 east", "1.5 west", "9007199254740992 north"]) assert.match(String(compassDestination([9, -4], bad)), /positive whole number/);
});

test("go describes how to explore by compass and how far one call can walk", () => {
  for (const age of [1, 4, 23]) {
    const go = traceTools({ age, thinkTurns: 6 }).find((t) => t.function.name === "go")!.function.description;
    assert.match(go, /named thing or person, or absolute coordinates x,y/);
    assert.match(go, /east increases x, west decreases x, north increases y and south decreases y/);
    assert.match(go, /"west" aims one tile away/);
    assert.match(go, /explore new ground, try "12 tiles north-west"/);
    assert.match(go, /up to 20 steps along the path and may stop early at an obstacle/);
  }
});

test("her baby becoming hungry ends a mother's wait early and stops her thinking turn, once per hungry spell", async () => {
  const food: Record<number, number> = { 3: 5 };
  const R = lena([call("wait", { turns: 4 }), call("wait", { turns: 4 }), call("wait", { turns: 4 }), call("think"), call("wait", { turns: 1 })], { thinks: [{ hang: true, text: "" }], hooks: { foodOf: (id: number) => (id in food ? { food: food[id], cap: 5 } : null) } });
  const g = R.game, w = g.world;
  place(w, 3, 4, 0);
  const cries: { urgent: boolean }[] = [];
  const note = R.A.noteSalient.bind(R.A);
  R.A.noteSalient = (s: { reason: string; urgent: boolean } | null) => {
    note(s);
    if (s && /crying with hunger/.test(s.reason)) cries.push({ urgent: R.A.pending.at(-1)?.urgent ?? s.urgent });
  };
  // (the rig's world is not wired to the agent as a login's is: this is what runs after each server message)
  const tick = () => R.A.cryCheck(w, w.self);
  void g;
  R.coord.start();
  const end = Date.now() + 40_000;
  const upTo = async (n: number) => {
    while (R.calls.length < n && Date.now() < end) await sleep(5);
  };
  try {
  await upTo(1);
  // she waits; her baby's food falls to the feeding level
  await sleep(5);
  food[3] = 2;
  while (R.calls.length < 2 && Date.now() < end) {
    tick();
    await sleep(3);
  }
  assert.match(body(R, 1), /^You waited \d of 4 turns and were woken\.\nMeanwhile: Your baby LENA III is crying with hunger, 4 tiles east\. Pick her up to feed her\.\n\nHands/);
  assert.equal(cries.length, 1);
  // the same spell goes on: more news from the world does not make it urgent again
  tick();
  tick();
  assert.equal(cries.length, 1, "once per hungry spell");
  // fed; some rounds later her mother thinks, and the baby becomes hungry again: the thinking turn ends at once
  food[3] = 5;
  tick();
  while (!R.thinkCalls.length && Date.now() < end) await sleep(5);
  await sleep(40);
  food[3] = 2;
  tick();
  await upTo(5);
  } finally {
    await R.coord.stop();
    for (const th of R.thinkCalls) (th.opts.signal as AbortSignal | undefined)?.dispatchEvent?.(new Event("abort"));
  }
  assert.equal(cries.length, 2, "a new spell is urgent again");
  assert.ok(cries.every((c) => c.urgent));
  assert.match(body(R, 4), /Meanwhile: Your baby LENA III is crying with hunger, 4 tiles east\. Pick her up to feed her\./);
  assert.doesNotMatch(body(R, 4), /^You thought for 6 turns/);
  assert.match(body(R, 4), /^(Interrupted|You were interrupted|Your thoughts)/i);
});

// --- after the third run on the real model (402 turns): a fed baby said "F" and its mother was told it was hungry

test("a fed baby that cries F is not hungry: its mother is told so, nothing is urgent, and she is not sent to pick it up", async () => {
  const food: Record<number, number> = { 3: 4 };
  const R = lena([call("wait", { turns: 4 }), call("wait", { turns: 1 })], { hooks: { foodOf: (id: number) => (id in food ? { food: food[id], cap: 4 } : null) } });
  const w = R.game.world, c = ctx(R);
  place(w, 3, 2, 0);
  const f = heard(3, "F");
  // her real food is known and above the feeding level: no hunger line, and the cry is speech
  const b = babyLines(c, { cry: {}, ground: {} }, { heard: [f], seen: [], round: 5 });
  assert.deepEqual(b.lines, []);
  assert.equal(heardText(c, f), 'LENA III said "F", 2 tiles east. She is not hungry.');
  assert.equal(meanwhileText(c, { heard: [f], seen: [], alerts: [], othersActions: false, babies: b }), 'Meanwhile: LENA III said "F", 2 tiles east. She is not hungry.');
  // in play: the cry is no event for her mother, so it ends no wait and stops no walk
  const before = R.A.salientCount;
  R.A.heardLine(w, f);
  assert.equal(R.A.salientCount, before, "no event at all");
  assert.equal(R.A.pending.some((p: { urgent: boolean }) => p.urgent), false);
  // at 2 or lower the same cry is hunger, from her food
  food[3] = 2;
  assert.deepEqual(babyLines(c, { cry: {}, ground: {} }, { heard: [f], seen: [], round: 5 }).lines, ["Your baby LENA III is crying with hunger, 2 tiles east. Pick her up to feed her."]);
  assert.equal(heardText(c, f), 'LENA III cried "F", 2 tiles east.');
  R.A.heardLine(w, f);
  assert.equal(R.A.pending.filter((p: { urgent: boolean }) => p.urgent).length, 1);
  await R.coord.stop();
});

test("a baby that has been fed is told so once, and a full baby is never told to cry", () => {
  const R = traceRig({ gd, players: [{ id: 1, x: 0, y: 0, age: 1.2, held: 0, female: true, motherId: 2 }, { id: 2, x: 3, y: 0, age: 25, held: 0, female: true }], food: 3, decisions: [] });
  const w = R.game.world, c = ctx(R);
  const due = (food: number, last: number | null) => {
    (w as unknown as { food: number }).food = food;
    (w as unknown as { foodCapacity: number }).foodCapacity = 4;
    return noticesDue(c, { ...emptyMemory(), told: ["start"], food: last, age: 1, cap: 4, heat: 0 }, { newLife: false, alerts: [], heard: [], foreign: () => false, assignedSurnames: true }).notices.map((n) => n.text);
  };
  assert.deepEqual(due(4, 2), ["You were fed: your food is 4 of 4. You are not hungry now, and crying F will not get you more."]);
  assert.deepEqual(due(4, 4), []);
  assert.deepEqual(due(3, 4), [], "above the feeding level nothing nudges her to cry");
  assert.doesNotMatch(NOTICE.babyFed(4, 4), /Use say with "F" so/);
});

test("drop on 'ground' or 'beside you' is a plain drop; pick_up_baby on a thing says what it is for", async () => {
  const R = lena([call("use", { target: "Stone" }), call("drop", { target: "ground" }), call("use", { target: "Stone" }), call("drop", { target: "beside you" }), call("pick_up_baby", { person: "Stone" }), call("pick_up_baby", { person: "Unicorn" })]);
  await R.until(() => R.calls.length >= 7, 30_000);
  assert.match(body(R, 2), /^You put the Stone down at /);
  assert.match(body(R, 4), /^You put the Stone down at /);
  assert.equal(body(R, 5).split("\n")[0], "Nothing happened: pick_up_baby is only for a baby or a small child. The Stone is a thing: use picks up a thing.");
  assert.match(body(R, 6), /^Nothing happened: nobody in view is "Unicorn"/, "a name that is no thing keeps the ordinary refusal");
});

test("after a use that does nothing she is pointed to recall, at most once every five rounds", async () => {
  const steps = Array.from({ length: 5 }, () => call("use", { target: "Big Hard Rock" }));
  const R = lena(steps);
  await R.until(() => R.calls.length >= 6, 40_000);
  const all = [1, 2, 3, 4, 5].map((i) => body(R, i));
  assert.match(all[0], /^(You walked [^\n]*\. )?Nothing happened: bare hands do nothing on a Big Hard Rock[^\n]*\nFor a recipe, use recall with the name of what you want to make as the topic\.\n/);
  const rounds = R.calls.slice(1, 6).map((x) => x.turn);
  const told = all.map((t, i) => (/\nFor a recipe, use recall/.test(t) ? rounds[i] : null)).filter((x): x is number => x != null);
  for (let i = 1; i < told.length; i++) assert.ok(told[i] - told[i - 1] >= 5, `pointers ${told.join(", ")} are at least five rounds apart`);
  assert.ok(told.length < 5, "not after every failure");
});

// --- births: told from the world, with the naming line every time

const dueBirths = (R: TraceRig, mem: Partial<ReturnType<typeof emptyMemory>>, alerts: string[] = []) => {
  const w = R.game.world;
  (w as unknown as { foodCapacity: number }).foodCapacity = 20;
  return noticesDue(ctx(R), { ...emptyMemory(), told: ["start", "carrying"], age: 23, cap: 20, heat: 0, ...mem }, { newLife: false, alerts, heard: [], foreign: () => false, assignedSurnames: true });
};
const BIRTH_ALERT_TEXT = 'you gave birth to LENA III: pick the baby up now, and name her or him while you hold the baby by saying "YOU ARE <FIRST NAME>"';

test("every birth says how to name the baby; the first keeps its long notice", () => {
  assert.equal(NOTICE.birth(true), 'You gave birth to a baby girl. Name her by saying "YOU ARE" and one word while you hold her.');
  assert.equal(NOTICE.birth(false), 'You gave birth to a baby boy. Name him by saying "YOU ARE" and one word while you hold him.');
  assert.equal(NOTICE.firstBirth(true), 'You gave birth to a baby girl. Name her by saying "YOU ARE" and one word while you hold her. Her food stops draining in your arms while you can nurse. Once fed she can lie beside you while you work; on the ground her food drains again, and she cries F when hungry.');
  const R = lena([]);
  // she knows of her daughter (2); the baby (3) is new: a later birth
  const later = dueBirths(R, { kids: [2], births: 1, told: ["start", "carrying", "firstBirth"] }, [BIRTH_ALERT_TEXT]);
  assert.deepEqual(later.notices, [{ key: "", text: NOTICE.birth(true) }]);
  assert.deepEqual([later.kids, later.births], [[2, 3], 2]);
  R.game.world.players.get(3)!.female = false;
  assert.deepEqual(dueBirths(R, { kids: [2], births: 1 }).notices.map((n) => n.text), [NOTICE.birth(false)]);
  R.game.world.players.get(3)!.female = true;
  // her first: the long notice, kept for recall; the older child she had not been told of is no birth
  const first = dueBirths(R, { kids: [], births: 0 });
  assert.deepEqual(first.notices, [{ key: "firstBirth", text: NOTICE.firstBirth(true), learn: "firstBirth" }]);
  assert.deepEqual(first.kids, [2, 3]);
});

test("an unrelated speaker learns once that the unnamed one-year-old nearby can be named", () => {
  const R = lena([]);
  const w = R.game.world, c = ctx(R), baby = w.players.get(3)!;
  baby.ancestors = [4];
  baby.name = null;
  w.names.delete(3);
  const mem = emptyMemory();
  const naming = () => noticesDue(c, mem, {newLife:false, alerts:[], heard:[], foreign:() => false, assignedSurnames:true}).notices.filter(n => n.key === "nearbyNaming");
  baby.age = 0.5;
  assert.equal(naming().length, 0);
  baby.age = 1.5;
  place(w, 3, 5, 0);
  assert.equal(naming().length, 0);
  place(w, 3, 2, 0);
  w.self!.held.id = 3;
  assert.equal(naming().length, 0);
  w.self!.held.id = 0;
  assert.match(naming()[0].text, /Anyone can name/);
  tellNotices(mem, naming());
  assert.equal(naming().length, 0);
});

test("a birthday replaces the old age in recall, including when a milestone falls between ordinary birthdays", () => {
  const mem = emptyMemory();
  const learned = (age: number, key: string) => tellNotices(mem, [{key:"", text:NOTICE.birthday(age,true), learn:key}]);
  learned(1,"age:1"); learned(2,"age"); learned(3,"age:3");
  assert.deepEqual(mem.learned.map(n => n.key), ["age:1", "age:3"]);
  learned(4,"age"); learned(5,"age");
  assert.deepEqual(mem.learned.filter(n => n.key === "age").map(n => n.text), ["You are now 5."]);
});

test("the 55th birthday tells the player about death at 60 and remains in recall after later birthdays", async () => {
  const R = traceRig({ gd, decisions: [call("recall", {}), call("wait", { turns: 1 })],
    players: [{ id: 1, x: 0, y: 0, age: 55, held: 0, female: false }],
  });
  R.A.trace.mem.age = 54;
  R.A.traceNew = false;
  R.game.world.self!.ageRate = 0;
  await R.until(() => R.calls.length >= 2);
  assert.match(R.world(0), /You are now 55\. You will die of old age at 60\. You will remember this\./);
  assert.match(R.world(1), /What you have learned:[\s\S]*- You are now 55\. You will die of old age at 60\./);

  const resumed = readTrace(JSON.parse(JSON.stringify(R.A.trace)))!;
  R.game.world.self!.age = 59;
  const due = noticesDue(ctx(R), resumed.mem, { newLife: false, alerts: [], heard: [], foreign: () => false, assignedSurnames: true });
  const last = "You are now 59. You will die of old age at 60.";
  assert.deepEqual(due.notices.map(n => n.text), ["You are now 56.", "You are now 57.", "You are now 58.", last]);
  tellNotices(resumed.mem, due.notices);
  assert.deepEqual(resumed.mem.learned.map(n => n.text), ["You are now 55. You will die of old age at 60.", last]);
});

test("a life resumed midway through age 59 receives the final warning exactly once", () => {
  const R = lena([]);
  R.game.world.self!.ageRate = 0;
  R.game.world.self!.age = 59.5;
  const notice = "You are now 59. You will die of old age at 60.";
  const saved = emptyTrace();
  saved.mem.age = 59;
  tellNotices(saved.mem, [
    { key: "age:55", learn: "age:55", text: NOTICE.birthday(55, true) },
    { key: "", learn: "age", text: "You are now 59." },
  ]);
  const due = () => noticesDue(ctx(R), readTrace(JSON.parse(JSON.stringify(saved)))!.mem,
    { newLife: false, alerts: [], heard: [], foreign: () => false, assignedSurnames: true })
    .notices.filter(n => n.text.includes("old age"));
  const first = due();
  assert.deepEqual(first, [{ key: "age:59", learn: "age:59", text: notice }]);
  tellNotices(saved.mem, first);
  assert.deepEqual(due(), []);
  assert.deepEqual(saved.mem.learned.map(n => n.key), ["age:55", "age:59"]);
  // Some older saves already displayed this exact warning when first resumed at 59.
  saved.mem = emptyMemory();
  saved.mem.age = 59;
  tellNotices(saved.mem, [{ key: "age:55", learn: "age:55", text: notice }]);
  assert.deepEqual(due(), []);
});

test("a pre-update life aged 55–59 gets one truthful warning even after another restart", () => {
  const R = lena([]);
  const me = R.game.world.self!;
  me.ageRate = 0;
  for (const [previous, age] of [[54, 54], [54, 56], [55, 55], [56, 57], [54, 59], [59, 59], [58, 60], [59, 60]] as const) {
    const old = emptyTrace();
    old.mem.age = previous;
    old.mem.learned.push({ key: "age", text: `You are now ${previous}.` });
    let saved = readTrace(JSON.parse(JSON.stringify(old)))!;
    me.age = age;
    const due = () => noticesDue(ctx(R), saved.mem, { newLife: false, alerts: [], heard: [], foreign: () => false, assignedSurnames: true });
    const first = due();
    const expected = age >= 55 && age < 60 ? [`You are now ${age}. You will die of old age at 60.`] : [];
    assert.deepEqual(first.notices.filter(n => n.text.includes("old age")).map(n => n.text), expected);
    assert.ok(first.notices.filter(n => n.text.startsWith(`You are now ${age}.`)).length <= 1);
    tellNotices(saved.mem, first.notices);
    saved.mem.age = first.age;
    saved = readTrace(JSON.parse(JSON.stringify(saved)))!;
    const key = age === 59 ? "age:59" : "age:55";
    assert.deepEqual(saved.mem.learned.filter(n => n.key === key).map(n => n.text), expected);
    assert.ok(!due().notices.some(n => n.text.includes("old age")));
  }
});

test("a birth is told only for a live baby she does not know of: not again after a restart, and a baby that died at once is told as both", () => {
  const R = lena([]);
  const w = R.game.world;
  // after a restart the game shows her every living child anew and the birth alert fires for each (in the run this
  // comes from, a mother of a six-year-old read "You gave birth to a baby girl."): she knows them, so nothing is told
  const again = dueBirths(R, { kids: [2, 3], births: 2 }, [BIRTH_ALERT_TEXT, BIRTH_ALERT_TEXT.replace("LENA III", "LENA II")]);
  assert.deepEqual(again.notices, []);
  assert.deepEqual([again.kids, again.births], [[2, 3], 2]);
  assert.equal(meanwhileText(ctx(R), { heard: [], seen: [], alerts: [BIRTH_ALERT_TEXT], othersActions: false, skip: again.skip }), null, "nor is the alert told in its own words");
  // a conversation saved before the children were kept: they are noted, not told
  const old = dueBirths(R, { kids: null, births: 0 }, [BIRTH_ALERT_TEXT]);
  assert.deepEqual([old.notices, old.kids], [[], [2, 3]]);
  // the alert alone, with no baby of hers in the world, tells nothing
  const baby = w.players.get(3)!;
  w.players.delete(3);
  assert.deepEqual(dueBirths(R, { kids: [2], births: 1 }, [BIRTH_ALERT_TEXT]).notices, []);
  // born and dead before her next message: both, plainly; her first live birth still gets the long notice later
  w.deaths.push({ t: 0, id: 3, name: null, female: true, age: 0.1, x: 0, y: 0, ancestors: [1], eveId: baby.eveId });
  const dead = dueBirths(R, { kids: [2], births: 0 }, [BIRTH_ALERT_TEXT]);
  assert.deepEqual(dead.notices, [{ key: "", text: "You gave birth to a baby girl. She died straight away." }]);
  assert.deepEqual([dead.kids, dead.births], [[2, 3], 0]);
  assert.equal(NOTICE.bornDead(false), "You gave birth to a baby boy. He died straight away.");
  // a child she knew who dies later is a death, not a birth
  assert.deepEqual(dueBirths(R, { kids: [2, 3], births: 2 }).notices, []);
});

test("the first message of a conversation tells no birth for the children she already has; a baby born later is told once, and one that died at once as both", async () => {
  const R = lena([]);
  const run = R.until(() => R.calls.length >= 6, 30_000);
  while (R.calls.length < 2) await sleep(5);
  const w = R.game.world;
  // she had a daughter and a baby when the conversation began (as after a restart): noted, not told
  assert.doesNotMatch(String(R.calls[0].messages.at(-1)!.content), /gave birth/);
  assert.doesNotMatch(body(R, 1), /gave birth/);
  assert.deepEqual([...R.A.trace.mem.kids].sort(), [2, 3]);
  // the game sends a newborn girl of hers, and a newborn boy who dies at once
  const g = R.game as unknown as { addPlayer(p: object): void; pu(p: object): Record<string, unknown> };
  const born = (id: number, female: boolean) => {
    const p = { id, x: 0, y: 0, age: 0, held: 0, female, motherId: 1 };
    g.addPlayer(p);
    w.handle({ type: "LN", lineages: [{ id, ancestors: [1], eveId: 1 }] });
    w.handle({ type: "PU", updates: [g.pu(p)] } as never);
    return p;
  };
  born(9, true);
  const boy = born(10, false);
  w.handle({ type: "PU", updates: [{ ...g.pu(boy), x: null, y: null, deathReason: "reason_hunger" }] } as never);
  await run;
  const all = R.calls.at(-1)!.messages.map((m) => m.content).join("\n");
  // her first live birth in this conversation: the long notice, kept; then the one that did not live
  assert.match(all, /\nYou gave birth to a baby girl\. Name her by saying "YOU ARE" and one word while you hold her\. Her food stops draining[^\n]*cries F when hungry\. You will remember this\.\nYou gave birth to a baby boy\. He died straight away\.\n/);
  assert.equal(all.split("You gave birth to").length - 1, 2, "each once in the conversation");
  assert.deepEqual([...R.A.trace.mem.kids].sort((a: number, b: number) => a - b), [2, 3, 9, 10]);
});

// --- a line kept for her recall says so

test("a notice that is kept for recall ends with 'You will remember this.'; several in one message say it once, after the last", () => {
  const kept = (text: string) => ({ key: "", text, learn: "k" });
  const plain = (text: string) => ({ key: "", text });
  assert.deepEqual(keptMarked(["You picked up the Stone."], [kept("You are now 7.")]), ["You picked up the Stone.", "You are now 7. You will remember this."]);
  assert.deepEqual(keptMarked([], [kept("You are now 14, and can give birth to children."), plain("You are no longer cold."), kept("You can now hold 20 food, up from 19."), plain(NOTICE.birth(true))]),
    ["You are now 14, and can give birth to children.", "You are no longer cold.", "You can now hold 20 food, up from 19. You will remember these.", NOTICE.birth(true)]);
  assert.deepEqual(keptMarked(["You walked 1 tile."], [plain("You are very hungry: 5 of 20. Eat now.")]), ["You walked 1 tile.", "You are very hungry: 5 of 20. Eat now."], "lines that are not kept get nothing");
  // the length of her speech is kept from the result of a say that was cut
  const cut = 'You said: "HELLO THERE". You can say about 59 letters at a time at your age.';
  assert.deepEqual(keptMarked([cut], []), [`${cut} You will remember this.`]);
  assert.deepEqual(keptMarked([cut], [kept("You are now 15.")]), [cut, "You are now 15. You will remember these."]);
  // only when the length differs from the one she was last told: the first cut, and again when the limit has grown
  assert.deepEqual(keptMarked([cut], [], 59), [cut], "the same limit again: the result alone");
  assert.deepEqual(keptMarked([cut], [kept("You are now 15.")], 59), [cut, "You are now 15. You will remember this."]);
  assert.deepEqual(keptMarked([cut], [], 57), [`${cut} You will remember this.`], "the limit has grown");
  assert.equal(speechLetters([cut]), 59);
  assert.equal(speechLetters(["You waited 1 turn."]), null);
  // what recall gives back is the line itself
  const mem = emptyMemory();
  tellNotices(mem, [kept("You are now 7.")]);
  assert.deepEqual(mem.learned, [{ key: "k", text: "You are now 7." }]);
});

test("concurrent drops onto an empty tile disclose only each player's resulting hand", () => {
  // Pilot 12, events 4678 and 4679. Both saw the same empty tile before acting.
  const first = "drop: tile (-287,465) nothing -> Leaf; holding Straight Branch -> nothing";
  const second = "drop: tile (-287,465) nothing -> Leaf; holding Leaf -> Straight Branch";
  assert.equal(resultText("drop", first), "You tried to put the Straight Branch down at (-287, 465). Your hands are now empty.");
  const receipt = "You tried to put the Leaf down at (-287, 465). You now hold a Straight Branch.";
  assert.equal(resultText("drop", second), receipt);
  assert.equal(resultText("drop", second + " (your path passed within 2 tiles of a Bear at (1,2); no safer way around)"), receipt);
  assert.equal(resultText("drop", second + " (the tile at (1,2) has a Stone, so you put it on the empty tile at (-287,465))"), receipt);
  assert.equal(resultText("drop", "drop: tile (1,0) nothing -> Leaf; holding Leaf -> nothing"), "You put the Leaf down at (1, 0).");
  assert.equal(resultText("drop", "drop: tile (1,0) Basket -> Basket containing Leaf; holding Leaf -> nothing"), "You put the Leaf into the Basket at (1, 0).");
});

test("a failed pickup after a meal does not turn the meal into a refusal", () => {
  const meal = "ate Wild Onion; food 5 -> 11/20";
  const pickup = "tried to pick up LENA: nothing happened (LENA is 6: only someone under 5 can be carried)";
  const raw = `${meal}; COULDN'T PICK THE BABY BACK UP (${pickup}); baby LENA is at (-301,461)`;
  const text = resultText("eat", raw, { from: [-300, 461], to: [-302, 461], heldBefore: "baby #9", pronoun: "she" });
  assert.equal(text, "You walked 2 tiles to (-302, 461) and ate a Wild Onion. You could not pick LENA back up. LENA is 6. Only someone under 5 can be carried. Last seen at (-301, 461).");
  assert.equal(resultText("pick_up_baby", pickup), "Nothing happened: LENA is 6: only someone under 5 can be carried.");
  assert.equal(resultText("eat", meal + "; COULDN'T PICK THE BABY BACK UP (someone is not in view)"),
    "You ate a Wild Onion. You could not pick the child back up.");
  assert.equal(resultText("eat", meal + "; COULDN'T PICK THE BABY BACK UP (tried to pick up TOM: nothing happened (TOM is at (8,9), 3 tiles from you)); baby TOM is at (10,11)"),
    "You ate a Wild Onion. You could not pick TOM back up. Last seen at (10, 11).");
  assert.match(resultText("eat", "tried to get food at (1,2): nothing happened (it is gone)"), /^Nothing happened: it is gone\./);
});

test("a parent eats while carrying a child who is now too old to pick up", async () => {
  const r = lena([call("eat", { target: "Wild Onion" }), call("look")], {
    players: [{ id: 1, x: 0, y: 0, age: 23, held: -2, female: true },
      { id: 2, x: 0, y: 0, age: 6, held: 0, female: true, motherId: 1 }],
    names: [[1, "ANNA KRETZSCHMER"], [2, "LENA KRETZSCHMER"]], food: 5, tiles: [[1, 0, "Wild Onion"]],
  });
  await r.until(() => r.calls.length >= 2);
  assert.match(body(r, 1), /ate a Wild Onion\. You could not pick LENA back up\. LENA is 6\. Only someone under 5 can be carried\. Last seen at \(-?\d+, -?\d+\)\./);
  assert.match(body(r, 1), /Hands: empty\./);
  assert.ok(r.game.food > 5);
});

test("manual meals let a starving player choose a different action, then eat on purpose", async () => {
  const R = traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 3, held: 0, female: true }],
    tiles: [[1, 0, "Wild Gooseberry Bush"]], food: 2,
    decisions: [call("look", {}, "I look around."), call("eat", {}, "I need food."), call("look", {}, "I look again.")],
    over: { autoForage: false, traceHungerAssist: true },
  });
  await R.until(() => R.calls.length >= 3);
  assert.match(body(R, 0), /You are starving/);
  assert.match(body(R, 1), /Use eat with no target now/);
  assert.ok(R.game.food > 2);
  assert.equal(R.events.filter(e => e.data?.reflex).length, 0);
});

test("the receiver sees one explicit gift, with the original location even if someone moved", () => {
  const R = lena([]), c = ctx(R);
  const giver = c.pv.ref(2);
  const place = (x: number, id = 2): SeenEvent => ({
    t: 0, kind: "did", text: `{0} put down a Cold Goose Egg at (${x}, 0)`, people: [{ id }],
  });
  const gift = `${giver} gave you a Cold Goose Egg. It was set down beside you at (-1, 0)`;
  const render = (seen: SeenEvent[], alerts: string[]) => meanwhileText(c, { heard: [], seen, alerts, othersActions: true })!;
  const message = render([], [gift]);
  assert.match(message, /gave you a Cold Goose Egg\. It was set down beside you at \(-1, 0\)\.$/);
  assert.equal(render([place(-1)], [gift]), message);
  assert.doesNotMatch(render([place(-1)], []), /gave you/);
  for (const different of [place(1), place(-1, 3), { ...place(-1), text: "{0} put down a Basket at (-1, 0)" }]) {
    assert.match(render([different], [gift]), /put down/);
  }
  const far = gift.replace(" beside you", "").replace("(-1,", "(-9,");
  assert.equal(render([place(-9)], [far]), render([], [far]));
  assert.doesNotMatch(render([place(-9)], [far]), /set down beside you/);
  const take: SeenEvent = { t: 1, kind: "did", text: "{0} picked up a Cold Goose Egg at (-1, 0)", people: [{ id: 3 }] };
  assert.match(render([place(-1), take], [gift]), /gave you .*picked up/);
});

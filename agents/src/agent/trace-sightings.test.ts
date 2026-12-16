import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { PeopleView } from "./people.ts";
import { call, traceRig } from "./trace-rig.ts";
import { turnClock } from "./turns.ts";
import { babyLines, keepFarPlaces, lookText, notePlaces, recallTopic, rememberedPlace, snapText, type FarSight, type RecallCtx } from "./traceview.ts";

const gd = new GameData();
const pond = "Canada Goose Pond with Egg";

function view(tiles: [number, number, string][], babies = false): RecallCtx {
  const game = new FakeGame(gd, 1, 1, () => 1000);
  game.addPlayer({ id: 1, x: 0, y: 0, female: true, age: 23, held: 0 });
  if (babies) for (const id of [2, 3])
    game.addPlayer({ id, x: id, y: 0, age: 2.9, held: 0, motherId: 1, female: true });
  for (const [x, y, name] of tiles) {
    const id = gd.idByName(name);
    assert.ok(id, name);
    game.setTile(x, y, id);
  }
  game.start();
  const w = game.world;
  return { w, gd, pv: new PeopleView(w, gd), clock: turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 1 }),
    traceWorkingMemory: true, held: [], learned: [], kept: [], places: {}, people: {}, lookups: {}, goal: null, years: "" };
}

test("a dense patch keeps the six nearest copies, including the one reported in a look", () => {
  const c = view(Array.from({ length: 8 }, (_, i) => [i + 1, 0, "Stone"]));
  assert.match(lookText(c), /nearest 1 east/);
  for (let i = 0; i < 2; i++) notePlaces(c, c.places, c.people);
  assert.deepEqual(c.places.Stone.at, [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0]]);
  assert.deepEqual(rememberedPlace("Stone", c.places, [0, 0])?.at, [1, 0]);
});

test("only the reported distant resources enter memory, after the prompt is answered", () => {
  const c = view([[0, 12, pond], [0, 13, "Canada Goose Pond"], [10, 0, "Fire"], [14, 0, "Fire"], [11, 0, "Stone"]]);
  notePlaces(c, c.places, c.people);
  const far: FarSight[] = [];
  const before = lookText(c);
  assert.equal(lookText(c, far), before);
  assert.match(before, /Water: Canada Goose Pond with Egg 12 north/);
  assert.match(before, /Warmth: Fire 10 east/);
  snapText(c);
  assert.deepEqual(c.places, {});
  keepFarPlaces(c.w, c.places, far);
  assert.deepEqual(Object.keys(c.places).sort(), [pond, "Fire"]);
  assert.deepEqual(c.places.Fire.at, [[10, 0]]);
  assert.match(recallTopic("water", c, 23), /Canada Goose Pond with Egg at \(0, 12\)/);
  assert.match(recallTopic("warmth", c, 23), /Fire at \(10, 0\)/);
});

test("a changed cell never substitutes an unreported resource during the model call", () => {
  const c = view([[0, 12, pond]]);
  const far: FarSight[] = [];
  lookText(c, far);
  c.w.handle({ type: "MX", changes: [{ x: 0, y: 12, floor: 0, obj: { id: gd.idByName("Fire")!, contained: [] }, responsibleId: -1 }] });
  keepFarPlaces(c.w, c.places, far);
  assert.deepEqual(c.places, {});
  const fresh: FarSight[] = [];
  lookText(c, fresh);
  c.places[pond] = { id: gd.idByName(pond)!, at: [[0, 12], [0, 22]] };
  keepFarPlaces(c.w, c.places, fresh);
  assert.deepEqual(c.places[pond].at, [[0, 22]]);
  assert.deepEqual(c.places.Fire.at, [[0, 12]]);
  c.w.handle({ type: "MX", changes: [{ x: 0, y: 12, floor: 0, obj: { id: 0, contained: [] }, responsibleId: -1 }] });
  notePlaces(c, c.places, c.people);
  assert.ok(c.places.Fire, "unreported changes outside ordinary sight do not erase a memory");
  c.w.self!.y = 10;
  notePlaces(c, c.places, c.people);
  assert.equal(c.places.Fire, undefined, "revisiting the empty tile clears the memory");
});

test("weaning in sight clears the child's hunger and ground state without clearing a sibling", () => {
  const c = view([], true);
  c.foodOf = () => ({ food: 1, cap: 5 });
  const before = babyLines(c, { cry: {}, ground: { "2": 10, "3": 20 } }, { heard: [], seen: [], round: 10 });
  assert.deepEqual(before.cry, { "2": 10, "3": 10 });
  c.w.players.get(2)!.age = 3;
  const after = babyLines(c, before, { heard: [], seen: [], round: 11 });
  assert.deepEqual(after.cry, { "3": 10 });
  assert.deepEqual(after.ground, { "3": 20 });
  assert.deepEqual(after.lines, []);
  assert.deepEqual(before.cry, { "2": 10, "3": 10 });
});

function life(enabled: boolean, decisions: string[] = [], thinks?: string[]) {
  return traceRig({ gd, players: [{ id: 1, x: 0, y: 0, female: true, age: 23, held: 0 }],
    tiles: [[0, 12, pond]], over: { traceWorkingMemory: enabled, thinkTurns: 2 }, decisions, thinks });
}

test("the same opening only supplies a distant named target after an answer and with memory enabled", () => {
  const openings = [];
  for (const enabled of [false, true]) {
    const r = life(enabled);
    const draft = r.A.traceDraft(r.game.world, [], null);
    openings.push(draft.text);
    assert.equal(r.agent.trace!.mem.places[pond], undefined);
    r.A.traceCommit(draft, { name: "wait", args: { turns: 1 }, thought: "" });
    const go = { type: "go", target: pond };
    const refusal = r.A.traceTarget(go, "go");
    if (enabled) {
      assert.equal(refusal, null);
      assert.deepEqual(go, { type: "go", target: pond, x: 0, y: 12 });
    } else {
      assert.equal(r.agent.trace!.mem.places[pond], undefined);
      assert.match(refusal, /remember none/);
    }
  }
  assert.equal(openings[0], openings[1]);
});

test("a look and a completed think record the reported pond, but a hidden snapshot or failed think never does", async () => {
  for (const mode of ["look", "think", "unreadable", "wait"]) {
    const r = life(true, [mode === "wait" ? call("wait", { turns: 1 }) : call(mode === "look" ? "look" : "think"),
      call("recall", { topic: "water" }), call("wait", { turns: 1 })],
    [mode === "unreadable" ? "not JSON" : '{"goal":"Find water."}']);
    // The pond appears after the opening, out of ordinary sight.
    const set = (id: number) => r.game.world.handle({ type: "MX", changes: [
      { x: 0, y: 12, floor: 0, obj: { id, contained: [] }, responsibleId: -1 },
    ] });
    set(0);
    const initial = r.A.traceDraft(r.game.world, [], null);
    r.A.traceCommit(initial, { name: "wait", args: { turns: 1 }, thought: "" });
    set(gd.idByName(pond)!);
    await r.until(() => r.calls.length >= 3);
    if (mode === "look") assert.match(r.world(1), /Water: Canada Goose Pond with Egg/);
    if (mode === "think" || mode === "unreadable")
      assert.match(r.thinkCalls[0].messages.at(-1)!.content, /Water: Canada Goose Pond with Egg/);
    if (mode === "look" || mode === "think") assert.match(r.world(2), /Canada Goose Pond with Egg at \(0, 12\)/);
    else assert.match(r.world(2), /not seen any water/);
  }
});

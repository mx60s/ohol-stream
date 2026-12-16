import assert from "node:assert/strict";
import test from "node:test";
import { GameData } from "../game/gameData.ts";
import { call, traceRig, type RigOptions } from "./trace-rig.ts";
import { compassDestination } from "./traceview.ts";

const gd = new GameData();
const adult = { id: 1, x: 0, y: 0, age: 20, held: 0, female: true };
function scene(extra: Partial<RigOptions> = {}) {
  const r = traceRig({ gd, players: [{ ...adult }], tiles: [[1, 0, "Maple Tree"]], food: 15, decisions: [], over: { traceCraftingHelp: true }, ...extra });
  const failed = (target: string, type = "go"): string => {
    const action = { type, target };
    const result = r.A.traceTarget(action, type);
    assert.deepEqual(action, { type, target });
    assert.match(result, /^nothing happened \(you see nothing called/);
    return result;
  };
  return { ...r, failed };
}

test("the missing qualifier matters for all three tree types, and the current hand yield is accurate", () => {
  for (const tree of ["Maple Tree", "Lombardy Poplar Tree", "Yew Tree"]) {
    const r = scene({ tiles: [[1, 0, tree]] });
    for (const suffix of [" with a branch", " with branch", " (with branch)"]) {
      const message = r.failed(tree + suffix);
      assert.ok(message.includes("The nearby " + tree + " has no branch."));
      assert.equal(message.includes("Bare hands take only a Leaf."), tree !== "Yew Tree");
      assert.match(message, /To explore/);
    }
    const go = { type: "go", target: tree };
    assert.equal(r.A.traceTarget(go, "go"), null);
    assert.deepEqual(go, { type: "go", target: tree, x: 1, y: 0 });
  }
  assert.doesNotMatch(scene().failed("Yew Tree with branch"), /has no branch|take only/);
});

test("an actual sighting or a remembered location still resolves and an exhausted location never substitutes", () => {
  const target = "Maple Tree (with branch)";
  for (const seen of [true, false]) {
    const r = scene({ setup: g => { if (seen) g.setTile(3, 0, 63); } });
    r.agent.trace!.mem.places["Maple Tree"] = { id: 48, at: [[-9, 1]] };
    r.agent.trace!.mem.places[target] = { id: 63, at: [[15, 1]] };
    const action = { type: "go", target };
    assert.equal(r.A.traceTarget(action, "go"), null);
    assert.deepEqual(action, { type: "go", target, x: seen ? 3 : 15, y: seen ? 0 : 1 });
  }
  const absent = scene({ tiles: [] });
  absent.agent.trace!.mem.places["Maple Tree"] = { id: 48, at: [[-9, 1]] };
  assert.doesNotMatch(absent.failed(target), /nearby Maple Tree/);
});

test("exploration syntax only uses observed position reports, ignoring unexecuted plans and hidden map cells", () => {
  const r = scene({ setup: g => g.setTile(-21, 0, 63) });
  const tr = r.agent.trace!;
  tr.turns.push({ name: "look", args: {}, thought: "", world: "You are at (-7, -8) on grassland.", snap: null });
  tr.turns.push({ name: "go", args: { x: 20, y: 20 }, thought: "", world: "Nothing happened.", snap: "You are at (20, 20) on grassland." });
  const before = structuredClone(tr);
  const hint = r.failed("Maple Tree with a branch");
  assert.match(hint, /"10 tiles north-east"/);
  assert.deepEqual(compassDestination([0, 0], /"(\d+ tiles [^"]+)"/.exec(hint)![1]), [10, 10]);
  assert.deepEqual(tr, before);
  assert.deepEqual(r.game.world.posOf(r.game.world.self!), [0, 0]);
  assert.doesNotMatch(hint, /-21|ask someone/);
});

test("recognise only the exact item in a visible person's hands and don't suggest scouting for loose crafted tools", () => {
  const other = { ...adult, id: 2, x: 2, held: gd.idByName("Sharp Stone")! };
  const r = scene({ players: [{ ...adult }, other] });
  assert.match(r.failed("Sharp Stone"), /on the ground here.*Someone 2 tiles east is holding the Sharp Stone\. You can ask them/);
  assert.doesNotMatch(r.failed("Stone"), /is holding/);
  assert.match(r.failed("Rope"), /made or gathered\. You can ask someone/);
  assert.doesNotMatch(r.failed("Rope"), /To explore|recall/);
  assert.doesNotMatch(scene({ players: [{ ...adult }, { ...other, x: 50 }] }).failed("Sharp Stone"), /holding|ask|explore/);
});

test("correct pasted location syntax without silently stripping the name or walking to the coordinates", async () => {
  const r = scene();
  assert.match(r.failed("Flint 8 south-west"), /just the name or just the distance and direction/);
  assert.match(r.failed("Wild Onion (plant) at (-454, 369)"), /x and y without a target/);
  const both = await r.A.traceExecute({ type: "go", target: "Stone", x: -2, y: 0 });
  assert.match(both, /x and y sent with the name were not used/);
  assert.doesNotMatch(both, /To explore/);
});

test("no scouting nudge during care, hunger, disabled assistance, other actions or for the held item", () => {
  const target = "Maple Tree with branch";
  const ordinary = scene();
  assert.doesNotMatch(ordinary.failed(target, "use"), /To explore/);
  assert.doesNotMatch(ordinary.failed(target, "drop"), /To explore/);
  ordinary.agent.trace!.mem.cry["2"] = 1;
  assert.doesNotMatch(ordinary.failed(target), /To explore/);
  assert.doesNotMatch(scene({ food: 3 }).failed(target), /To explore/);
  assert.doesNotMatch(scene({ players: [{ ...adult, held: gd.idByName("Ember Leaf")! }] }).failed(target), /To explore/);
  assert.match(scene({ players: [{ ...adult, held: gd.idByName("Leaf")! }] }).failed(target), /has no branch/);
  assert.doesNotMatch(scene({ over: { traceCraftingHelp: false } }).failed(target), /has no branch|To explore/);
  const holding = scene({ players: [{ ...adult, held: gd.idByName("Sharp Stone")! }] });
  assert.match(holding.failed("Sharp Stone"), /you are holding/);
  assert.doesNotMatch(holding.failed("Sharp Stone"), /To explore|made or gathered/);
});

test("a real failed go leaves the player in place with a voluntary compass example", async () => {
  const r = scene({ decisions: [call("go", { target: "Maple Tree with branch" }), call("look")] });
  await r.until(() => r.calls.length >= 2);
  assert.match(r.world(1), /^<tool_response>\nNothing happened: .*has no branch\. Bare hands take only a Leaf\. .*To explore.*\n/);
  assert.deepEqual(r.game.world.posOf(r.game.world.self!), [0, 0]);
});

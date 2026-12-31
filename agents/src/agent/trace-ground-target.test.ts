// Offline trace-tool integration. FakeGame checks the actual USE command and the game data transition.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { call, traceRig, type TraceRig } from "./trace-rig.ts";

const gd = new GameData();
const id = (name: string) => {
  const n = gd.idByName(name);
  assert.ok(n, name);
  return n;
};
type Tile = [number, number, string];
function rig(args: { target: string; x?: number; y?: number }, tiles: Tile[] = [], held = "Basket of Soil", tool = "use") {
  return traceRig({
    gd, players: [{ id: 1, x: 0, y: 0, age: 20, female: true, held: held ? id(held) : 0 }],
    tiles, food: 15, decisions: [call(tool, args), call("look")],
  });
}
async function act(r: TraceRig) {
  await r.until(() => r.calls.length >= 2);
  assert.ok(r.calls.length >= 2);
  return r.world(1).replace(/^<tool_response>\n/, "").split("\n")[0];
}

test("named ground uses the nearest free tile, not an occupied one or a name containing ground", async () => {
  const tiles: Tile[] = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++)
    if (x !== 1 || y !== 0) tiles.push([x, y, "Stone"]);
  tiles.push([2, 0, "Bowl of Ground Pepper"]);
  for (const target of ["ground", "the ground", "bare ground", "empty ground"]) {
    const r = rig({ target }, tiles);
    const first = await act(r);
    assert.deepEqual(r.game.sent.filter(s => s.startsWith("USE ")), ["USE 1 0"], target);
    assert.equal(r.game.tile(1, 0), id("Fertile Soil Pile"));
    assert.equal(r.game.world.self!.held.id, id("Basket"));
    assert.match(first, /Fertile Soil Pile/);
    for (const [x, y, name] of tiles) assert.equal(r.game.tile(x, y), id(name));
  }
});

test("explicit ground coordinates are honored even with nearer empty tiles", async () => {
  const r = rig({ target: "the ground", x: -3, y: 1 });
  await act(r);
  assert.deepEqual(r.game.sent.filter(s => s.startsWith("USE ")), ["USE -3 1"]);
  assert.equal(r.game.tile(-3, 1), id("Fertile Soil Pile"));
  assert.equal(r.game.tile(0, 0), 0);
  assert.equal(r.game.world.self!.held.id, id("Basket"));
});

test("an occupied explicit ground tile is reported without a move, swap, or retarget", async () => {
  const r = rig({ target: "ground", x: 4, y: -2 }, [[4, -2, "Stone"]]);
  const first = await act(r);
  assert.match(first, /\(4, ?-2\)/);
  assert.match(first, /Stone/);
  assert.doesNotMatch(first, /what works|recipe|try using/i);
  assert.deepEqual(r.game.sent, []);
  assert.equal(r.game.tile(4, -2), id("Stone"));
  assert.equal(r.game.world.self!.held.id, id("Basket of Soil"));
});

test("a newly occupied tile is rechecked just before USE", async () => {
  const r = rig({ target: "empty ground", x: 1, y: 0 });
  let changed = false;
  r.A.body.actionWindow = async () => {
    changed = true;
    r.game.setTile(1, 0, id("Stone"));
    r.game.world.handle({ type: "MX", changes: [{ x: 1, y: 0, floor: 0,
      obj: { id: id("Stone"), contained: [] }, responsibleId: 7 }] });
  };
  const first = await act(r);
  assert.ok(changed);
  assert.match(first, /\(1, ?0\)/);
  assert.match(first, /Stone/);
  assert.deepEqual(r.game.sent, []);
  assert.equal(r.game.world.self!.held.id, id("Basket of Soil"));
  assert.equal(r.game.tile(1, 0), id("Stone"));
});

test("ground is generic, including unloading fired pottery", async () => {
  const r = rig({ target: "bare ground", x: 1, y: 0 }, [], "Wooden Tongs with Fired Bowl");
  await act(r);
  assert.deepEqual(r.game.sent.filter(s => s.startsWith("USE ")), ["USE 1 0"]);
  assert.equal(r.game.tile(1, 0), id("Clay Bowl"));
  assert.equal(r.game.world.self!.held.id, id("Wooden Tongs"));
});

test("a drop still leaves the whole loaded basket, and real ground-named objects resolve normally", async () => {
  const r = rig({ target: "ground" }, [], "Basket of Soil", "drop");
  await act(r);
  assert.equal(r.game.world.self!.held.id, 0);
  assert.equal(r.game.tile(0, 0), id("Basket of Soil"));
  assert.ok(r.game.sent.some(s => s.startsWith("DROP ")));
  const item = "Bowl of Ground Pepper";
  const s = rig({ target: item }, [[0, 1, item]], "");
  await act(s);
  assert.equal(s.game.world.self!.held.id, id(item));
  assert.equal(s.game.tile(0, 1), 0);
});

test("a hidden cell or an unseen coordinate cannot be used as confirmed bare ground", async () => {
  const r = rig({ target:"ground", x: 900, y: 40 });
  assert.match(await act(r), /not in view/);
  assert.deepEqual(r.game.sent, []);
  assert.equal(r.game.world.self!.held.id, id("Basket of Soil"));
});

test("a player can pour, till, sow and water in the single-page interface with supplied materials", async () => {
  // Test the physical interface, not model behavior or item acquisition.
  const r = traceRig({
    gd, players: [{id:1, x:0, y:0, age:20, female:true, held:id("Basket of Soil")}],
    tiles:[[0,1,"Skewer"],[-1,0,"Wheat Seed Head"],[0,-1,"Bowl of Water"]],
    food:15, over:{traceRecipeOnly:true,traceWorkingMemory:true,traceCraftingHelp:true},
    decisions: [
      call("recall",{topic:"planting wheat"}), call("recall",{topic:"Wet Planted Wheat"}),
      call("use",{target:"ground", x:1, y:0}), call("drop",{x:-1,y:-1}),
      call("use",{target:"Skewer"}), call("use",{target:"Fertile Soil Pile"}),
      call("drop",{x:0,y:1}), call("use",{target:"Wheat Seed Head"}),
      call("use",{target:"Deep Tilled Row"}), call("use",{target:"Bowl of Water"}),
      call("use",{target:"Dry Planted Wheat"}), call("look"),
    ],
  });
  await r.until(() => r.calls.length >= 12);
  assert.equal(r.game.tile(1,0),id("Wet Planted Wheat"));
  assert.equal(r.game.world.self!.held.id,id("Clay Bowl"));
  assert.match(r.world(1),/Dry Planted Wheat, Wet Planted Wheat/);
  assert.match(r.world(2),/Your open recipe: Wet Planted Wheat/);
  for (const reply of r.calls) {
    assert.doesNotMatch(reply.messages.at(-1)!.content, /Possible uses nearby|What works on it|Nothing happened/);
  }
});

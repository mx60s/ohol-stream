import assert from "node:assert/strict";
import { test } from "node:test";
import { Body } from "../game/body.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import { parseStrictTraceReply, traceAction, traceTools, type ToolDef } from "./trace.ts";

const gd = new GameData();
const shoe = gd.idByName("Rabbit Fur Shoe")!;
const skirt = gd.idByName("Reed Skirt")!;
const food = gd.idByName("Gooseberry")!;
const player = { id: 1, age: 28, x: 0, y: 0, held: 0, female: true };

test("clothing tools are available from three on the ground and require a valid removal slot", () => {
  const tools = (age: number, carried = false) => traceTools({ age, carried, thinkTurns: 6 });
  const names = (menu: ToolDef[]) => menu.map((t) => t.function.name);
  for (const name of ["wear", "undress"]) {
    assert.ok(!names(tools(2.99)).includes(name));
    assert.ok(!names(tools(3, true)).includes(name));
    assert.ok(names(tools(3)).includes(name));
  }
  const menu = tools(28);
  for (const slot of [0, 1, 2, 3, 4, 5, -1, 2.9, 6, null, undefined]) {
    const valid = typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot <= 5;
    const reply = { text: call("undress", { slot }, "Taking this off."), finishReason: "stop" };
    assert.equal(parseStrictTraceReply(reply, menu, 200).ok, valid);
    const parsed = traceAction({ name: "undress", args: { slot }, thought: "" }, names(menu));
    assert.equal("action" in parsed, valid);
    if ("action" in parsed) assert.equal(parsed.action.slot, slot);
  }
});

test("native trace puts on two shoes, removes the chosen shoe, and requires empty hands for the next", async () => {
  const native = (name: string, args = {}) => ({
    text: "Changing shoes.", finishReason: "tool_calls",
    toolCalls: [{ function: { name, arguments: JSON.stringify(args) } }],
  });
  const R = traceRig({
    gd, food: 20, players: [{ ...player, held: shoe }], tiles: [[1, 0, "Rabbit Fur Shoe"]],
    decisions: [native("wear"), native("use", { x: 1, y: 0 }), native("wear"),
      native("undress", { slot: 3 }), native("undress", { slot: 2 }), native("look")],
    over: { traceRepeatGuard: true, traceWire: "native", traceNativeToolChoice: "required", autoForage: false },
  });
  await R.until(() => R.calls.length >= 6);
  assert.match(R.world(1), /You put on the Rabbit Fur Shoe\.[\s\S]*3 Rabbit Fur Shoe\.\nHands: empty/);
  assert.match(R.world(3), /2 Rabbit Fur Shoe, 3 Rabbit Fur Shoe\.\nHands: empty/);
  assert.match(R.world(4), /You took off the Rabbit Fur Shoe\.[\s\S]*2 Rabbit Fur Shoe\.\nHands: Rabbit Fur Shoe/);
  assert.match(R.world(5), /Nothing happened: you need empty hands/);
  assert.deepEqual(R.game.sent.filter(c => c.startsWith("SELF ")), ["SELF 0 0 -1", "SELF 0 0 -1", "SELF 0 0 3"]);
});

test("wearing a replacement swaps garments, then an empty slot is reported without a server action", async () => {
  const old = gd.idByName("Rabbit Fur Loincloth")!;
  const R = traceRig({
    gd, players: [{ ...player, held: skirt, clothing: [0, 0, 0, 0, old, 0] }],
    decisions: [call("wear"), call("drop"), call("undress", { slot: 0 }), call("look")],
  });
  await R.until(() => R.calls.length >= 4);
  assert.match(R.world(1), /You put on the Reed Skirt\. You now hold a Rabbit Fur Loincloth/);
  assert.match(R.world(3), /Nothing happened: .*slot 0, hat/);
  assert.deepEqual(R.game.sent.filter(c => c.startsWith("SELF ")), ["SELF 0 0 -1"]);
});

test("wear and undress cannot consume food, but eat still can", async () => {
  const R = traceRig({
    gd, food: 10, players: [{ ...player, held: food, clothing: [0, 0, 0, 0, skirt, 0] }],
    decisions: [call("wear"), call("undress", { slot: 4 }), call("eat"), call("look")],
  });
  await R.until(() => R.calls.length >= 4);
  assert.match(R.world(1), /Nothing happened: you cannot wear the Gooseberry/);
  assert.match(R.world(2), /Nothing happened: you need empty hands/);
  assert.match(R.world(3), /ate a Gooseberry/);
  assert.ok(R.game.food > 10);
  assert.deepEqual(R.game.sent.filter(c => c.startsWith("SELF ")), ["SELF 0 0 -1"]);
});

test("a change in hand during the action window cannot redirect SELF to eating", async () => {
  const game = new FakeGame(gd);
  game.addPlayer({ ...player, held: shoe });
  game.start();
  const body = new Body(game.conn, game.world, gd);
  body.actionWindow = async () => { game.world.self!.held = { id: food, contained: [] }; };
  assert.match(await body.self("wear"), /hands changed/);
  assert.deepEqual(game.sent, []);
});

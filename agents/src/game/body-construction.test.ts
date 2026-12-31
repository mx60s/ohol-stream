import { test } from "node:test";
import assert from "node:assert/strict";
import { Body } from "./body.ts";
import { GameData } from "./gameData.ts";
import { FakeGame } from "./fakeGame.ts";

const gd = new GameData();
const id = (name: string) => gd.idByName(name)!;

function build(x = 0, y = 0, tool = "Pine Panel", target = "Auto-Orienting Wall Stakes") {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x, y, held: id(tool), female: true, age: 22 });
  g.setTile(0, 0, id(target));
  g.start();
  const clicks: number[][] = [];
  const body = new Body({ send(command: string) {
    if (command.startsWith("USE ")) clicks.push([...g.world.posOf(g.world.self!)]);
    g.conn.send(command);
  } }, g.world, gd);
  return { g, body, clicks };
}

test("wall construction steps off the future wall before the one requested use", async () => {
  const { g, body, clicks } = build();
  const answer = await body.use(0, 0);
  assert.equal(clicks.length, 1);
  const [x,y] = clicks[0];
  assert.equal(Math.abs(x) + Math.abs(y), 1);
  assert.match(answer, /Pine Wall/);
  assert.equal(g.world.self!.held.id, id("Stakes"));
  assert.equal(gd.name(g.world.objAt(0, 0).id), "Pine Wall");
});

test("an adjacent builder stays still, and a changed target cancels a click after stepping away", async () => {
  const { g, body, clicks } = build(1, 0);
  await body.use(0, 0);
  assert.deepEqual(clicks, [[1, 0]]);
  assert.deepEqual(g.sent.map(s => s.split(" ")[0]), ["USE"]);
  const b = build();
  const msg = await b.body.use(0, 0, undefined, () => "changed while walking");
  assert.equal(msg, "changed while walking");
  assert.deepEqual(b.clicks, []);
  assert.equal(b.g.world.self!.held.id, id("Pine Panel"));
});

test("ordinary use on one's own tile does not add a walk", async () => {
  const { body, clicks } = build(0, 0, "Sharp Stone", "Straight Branch");
  assert.match(await body.use(0, 0), /Long Straight Shaft/);
  assert.deepEqual(clicks, [[0, 0]]);
});

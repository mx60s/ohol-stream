import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { call, traceRig } from "./trace-rig.ts";
import { readTrace } from "./trace.ts";
import { emptyMemory, noticesDue, readMemory, recallTopic, tellNotices, type TraceMemory, type ViewCtx } from "./traceview.ts";

const gd = new GameData();
const rig = (topics: string[] = []) => traceRig({
  gd, players: [{ id: 1, x: 0, y: 0, age: 20, held: 0, female: true }],
  tiles: [[1, 0, "Canada Goose Pond"]],
  over: { traceRecipeOnly: true, traceCraftingHelp: true },
  decisions: [...topics.map(topic => call("recall", { topic })), call("look")],
});

function steps(name: string, mode: "agent" | "client" = "agent") {
  const r = search(gd, name, mode);
  assert.equal(r.kind, "steps", name);
  return r.steps;
}

const impossible = /(?:Well Site|Shallow Well) on |(?:Ready Well Site|Shallow Well) is used up/;
const correction = /Recipe correction for Iron Ore/;

test("the stone and ore quantities in the book agree with the native use states", () => {
  let site = 3030; // Natural Spring
  for (let n = 1; n <= 9; n++) {
    site = gd.transition(33, site)!.newTarget;
    assert.equal(gd.base(site), 1096);
    assert.equal(site === 1096, n === 9);
  }
  const ready = gd.transition(33, site)!.newTarget;
  assert.equal(ready, 3963);
  assert.equal(gd.transition(0, ready)?.newTarget, site);
  assert.equal(gd.transition(0, ready)?.newActor, 33);
  assert.equal(gd.transition(502, ready)?.newTarget, 662); // Shovel → Shallow Well
  assert.equal(gd.transition(235, 662)?.newActor, 382); // Clay Bowl → Bowl of Water
  let vein = 3962; // Loose Muddy Iron Vein
  for (let n = 1; n <= 4; n++) {
    const t = gd.transition(0, vein)!;
    assert.equal(t.newActor, 290);
    vein = t.newTarget;
  }
  assert.equal(vein, 3953); // stripped
  const well = steps("Well Site"), full = steps("Ready Well Site"), ore = steps("Iron Ore");
  assert.deepEqual([well.length, full.length, ore.length], [1, 4, 4]);
  assert.match(well[0], /9 Stones to one Natural Spring.*9\/9/);
  assert.equal(full[0], well[0]);
  assert.match(full[1], /tenth Stone.*stays in place.*Bare hands remove a Stone/);
  assert.match(full[2], /automatically loosen.*40, 80, 120 or 160 tiles directly east or west.*no primary homeland/);
  assert.match(full[3], /Shovel.*Shallow Well.*Clay Bowl or an Empty Water Pouch/);
  assert.deepEqual(ore.slice(0, 2), full.slice(0, 2));
  assert.deepEqual(ore.slice(0, 3), steps("Loose Muddy Iron Vein"));
  assert.match(ore[3], /bare hands.*up to four pieces/);
  assert.equal(steps("Iron Ore", "client").length, 3);
});

test("downstream recipes distinguish map changes from tools held in the hand", () => {
  const ore = steps("Iron Ore").join("\n");
  for (const name of ["Steel Ingot", "Shovel", "Shallow Well", "Deep Well", "Iron Vein", "Sunken Iron Vein", "Iron Mine"]) {
    const text = steps(name).join("\n");
    assert.doesNotMatch(text, impossible, name);
    assert.ok(text.includes(ore), name);
  }
  assert.match(steps("Shallow Well").at(-1)!, /Shovel on Ready Well Site.*Shallow Well/);
  assert.match(steps("Iron Vein").at(-1)!, /Digging a Shallow Well can automatically change.*Stripped Muddy Iron Vein/);
  assert.match(steps("Sunken Iron Vein").at(-1)!, /automatically change.*Muddy Iron Vein into Sunken Iron Vein/);
  assert.match(steps("Dry Well Site").at(-1)!, /automatically change.*Well Site into Dry Well Site/);
});

test("spring and vein lookups link to the actual book pages, including valid site counters", () => {
  const { A, game } = rig();
  const c = A.recallCtx(A.viewCtx(game.world));
  const read = (topic: string) => recallTopic(topic, c, 20);
  assert.match(read("Natural Spring"), /See also Well Site, Ready Well Site/);
  assert.match(read("Muddy Iron Vein"), /automatically loosen.*no primary homeland[\s\S]*See also Iron Ore, Ready Well Site/);
  for (const query of ["iron well", "loosen iron", "mine iron", "loosen muddy iron vein"])
    assert.match(read(query), /Iron Ore, Ready Well Site, Muddy Iron Vein/, query);
  for (const state of ["1/9", "9/9"]) assert.equal(read("Well Site (" + state + " left)"), read("Well Site"));
  for (const state of ["0/9", "10/9", "3/5"]) assert.doesNotMatch(read("Well Site (" + state + " left)"), /9 Stones/);
});

test("actual recall pins complete well pages and records canonical lookup keys without correcting new readers", async () => {
  const titles = ["Well Site", "Ready Well Site", "Loose Muddy Iron Vein", "Iron Ore", "Shovel"];
  const r = rig(["Well Site (3/9 left)", ...titles.slice(1)]);
  await r.until(() => r.calls.length > titles.length);
  titles.forEach((title, i) => {
    const world = r.world(i + 1);
    assert.ok(world.includes("Your open recipe: " + title), title);
    assert.doesNotMatch(world, impossible);
    assert.doesNotMatch(world, correction);
    if (title === "Shovel") assert.match(world, /automatically loosen Muddy Iron Veins/);
    else {
      assert.doesNotMatch(world, /In "A on B"/);
      for (const step of steps(title)) assert.ok(world.includes(step), step);
    }
    assert.equal(r.A.trace.mem.lookups[title.toLowerCase()], 20);
  });
});

test("well still recalls water sightings and leaves the open recipe alone", async () => {
  const r = rig(["Iron Ore", "well", "where is the well", "clear recipe"]);
  await r.until(() => r.calls.length >= 5);
  for (const i of [2, 3]) assert.match(r.world(i), /Water you have seen: Canada Goose Pond at \(1, 0\)/);
  assert.match(r.world(2), /Well recipes in the book: Well Site, Ready Well Site, Shallow Well, Deep Well/);
  assert.doesNotMatch(r.world(3), /Well recipes in the book/);
  assert.match(r.world(4), /You closed the Iron Ore recipe/);
});

function corrections(c: ViewCtx, m: TraceMemory, newLife = false) {
  return noticesDue(c, m, { newLife, heard: [], alerts: [], assignedSurnames: false, foreign: () => false })
    .notices.filter(n => correction.test(n.text));
}

test("only prior readers of affected recipes qualify, and previewing a notice does not consume it", () => {
  const { A, game } = rig();
  const c: ViewCtx = A.viewCtx(game.world);
  const m = emptyMemory();
  m.age = 20;
  for (const topics of [[], ["shovel"], ["ready well site"], ["muddy iron vein"], ["well site", "muddy iron vein"]]) {
    m.lookups = Object.fromEntries(topics.map(t => [t, 19]));
    assert.equal(corrections(c, m).length, 0);
  }
  for (const topics of [["iron ore"], ["loose muddy iron vein"], ["ready well site", "muddy iron vein"]]) {
    m.lookups = Object.fromEntries(topics.map(t => [t, 0]));
    assert.equal(corrections(c, m).length, 1);
    assert.equal(corrections(c, readMemory(JSON.parse(JSON.stringify(m)))).length, 1);
    assert.equal(corrections(c, m, true).length, 0);
    assert.equal(corrections(c, { ...m, age: null }).length, 0);
    assert.equal(corrections({ ...c, traceRecipeOnly: false }, m).length, 0);
  }
  tellNotices(m, []);
  assert.equal(corrections(c, m).length, 0);
});

test("a resumed reader gets one correction and the receipt survives another save", async () => {
  const r = rig();
  r.A.traceNew = false;
  r.A.trace.mem.age = 20;
  r.A.trace.mem.lookups = { "iron ore": 18 };
  await r.until(() => r.calls.length >= 3);
  assert.match(r.world(0), /Recipe correction for Iron Ore: The Ready Well Site cannot be carried.*10 Stones.*automatically loosen/);
  for (const i of [1, 2]) assert.doesNotMatch(r.world(i), correction);
  const restored = readTrace(JSON.parse(JSON.stringify(r.A.trace)))!;
  assert.equal(restored.mem.correctedWellBook, true);
  assert.equal(restored.mem.lookups["iron ore"], 18);
  assert.equal(corrections(r.A.viewCtx(r.game.world), restored.mem).length, 0);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { emptyMemory, noticesDue, readMemory, recallTopic, tellNotices, type RecallCtx } from "./traceview.ts";
import { traceRig, call } from "./trace-rig.ts";
const gd = new GameData();
function rig(name: string, decisions: string[] = []) {
  return traceRig({ gd, decisions, players: [{ id: 1, x: 0, y: 0, age: 22, held: gd.idByName(name)!, female: true }],
    over: { traceCraftingHelp: true, traceRecipeOnly: true, traceWorkingMemory: true } });
}
function notices(name: string, mem = emptyMemory()) {
  const r = rig(name);
  return noticesDue(r.A.viewCtx(r.game.world), mem, { newLife: false, heard: [], alerts: [], assignedSurnames: false, foreign: () => false })
    .notices.filter(n => n.key.startsWith("weapon"));
}

test("a weapon introduces its actual animal uses once and the speech rule once per lifetime", () => {
  const m = emptyMemory();
  const first = notices("Knife", m);
  assert.equal(first.length, 2);
  assert.match(first[0].text, /Knife.*Rattle Snake.*Domestic Sheep.*Domestic Pig.*Domestic Mouflon.*carcasses.*1 tile\./);
  assert.doesNotMatch(first[0].text, /Turkey|Wolf|Wild Boar/);
  assert.match(first[1].text, /"YOU WILL DIE".*nearest person/);
  tellNotices(m, first);
  const saved = readMemory(JSON.parse(JSON.stringify(m)));
  assert.equal(notices("Knife", saved).length, 0);
  const bow = notices("Bow and Arrow", saved);
  assert.equal(bow.length, 1);
  assert.match(bow[0].text, /Wolf.*Wild Boar.*Grizzly Bear.*Bison.*Mouflon.*Turkey.*Canada Goose Pond.*Pit Bull.*5 tiles.*3 tiles/);
  assert.doesNotMatch(bow[0].text, /YOU WILL DIE|Rabbit|Knife/);
  tellNotices(saved, bow);
  assert.equal(notices("Bow and Arrow", saved).length, 0);
  assert.equal(saved.learned.filter(x => x.key.startsWith("weapon")).length, 3);
  assert.match(notices("War Sword", saved)[0].text, /family at war/);
  assert.match(notices("Bow and Arrow with Note", saved)[0].text, /cannot hunt/);
  for (const name of ["Snowball", "Yew Bow", "Sharp Stone", "Arrow"]) assert.deepEqual(notices(name, saved), []);
});
test("no animal sees an invented target when the underlying use disappears", () => {
  const r = rig("Bow and Arrow"), ctx = r.A.viewCtx(r.game.world);
  const local = new GameData(), old = local.transition.bind(local);
  local.transition = (a,b) => a === 152 && b === 418 ? undefined : old(a,b);
  const n = noticesDue({ ...ctx, gd: local }, emptyMemory(), { newLife: false, heard: [], alerts: [], assignedSurnames: false, foreign: () => false });
  const text = n.notices.find(x => x.key.startsWith("weapon:"))!.text;
  assert.doesNotMatch(text,/Wolf/);
  assert.match(text,/Turkey/);
});
test("a live trace presents the non-naming threat, reports the attempt, and never repeats the warning", async () => {
  const r = rig("Bow and Arrow", [call("say", { text: "you will die" }), call("look")]);
  await r.until(() => r.calls.length >= 2);
  assert.match(r.world(0), /Bow and Arrow.*hunting/);
  assert.match(r.world(0), /YOU WILL DIE/);
  assert.equal(r.game.sent.filter(x => x === "SAY 0 0 YOU WILL DIE").length, 1);
  assert.match(r.world(1), /tried to start an attack/);
  assert.doesNotMatch(r.world(1), /Nobody was named|You hold a weapon|blow can land/);
});
test("animal processing and arrow retrieval searches stay on species and preserve the book", () => {
  const r = rig("Sharp Stone");
  const c = r.A.recallCtx(r.A.viewCtx(r.game.world)) as RecallCtx;
  for (const [q, title] of [
    ["wolf pelt","Wolf Skin"], ["how to skin a wolf", "Wolf Skin"], ["process wolf", "Wolf Skin"],
    ["butcher a dead wolf", "Wolf Skin"], ["remove arrow from wolf","Dead Wolf"], ["bear hide", "Bear Skin"],
    ["skin boar","Butchered Pig"], ["mouflon meat", "Cooked Mutton"], ["plucking turkey","Turkey Slice on Plate"],
    ["seal pelt","Seal Skin"], ["pull arrow from goose", "Dead Canada Goose"],
  ]) {
    const reply = recallTopic(q, c, 21, () => assert.fail(q));
    assert.ok(reply.includes(title), q + " " + reply);
    assert.doesNotMatch(reply, /How it is made|Your open recipe/);
    if (q.includes("boar")) assert.doesNotMatch(reply, /Bear Skin/);
  }
  for (const q of ["wolf meat", "bear meat", "bison meat", "seal meat"]) assert.match(recallTopic(q,c,21), /know nothing/);
  const pages: string[] = [];
  for (const title of ["Wolf Skin","Dead Wolf with Arrow","Dead Wolf","Mouflon Hide"]) {
    recallTopic(title,c,21,name => { pages.push(name); return false; });
  }
  assert.deepEqual(pages, ["Wolf Skin","Dead Wolf with Arrow","Dead Wolf","Mouflon Hide"]);
});

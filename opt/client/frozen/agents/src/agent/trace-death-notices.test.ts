import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import type { Heard, SeenEvent } from "../game/world.ts";
import { deathEvent, type Salient } from "./salience.ts";
import { traceRig } from "./trace-rig.ts";
import { meanwhileText, shortRef, type ViewCtx } from "./traceview.ts";

const gd = new GameData();
const inherit = "YOUR LADY HANA YOSHITAKE HAS DIED. / YOU HAVE INHERITED HER POSITION.";
const follow = "YOUR LADY HANA YOSHITAKE HAS DIED. / YOU NOW FOLLOW YOUR LADY SAKURA YOSHITAKE.";
const pointer = "Your leader is SAKURA (your lady sakura yoshitake). They are at (-510, 276), 0 tiles from you.";
const notice = (text: string): Heard => ({ t: 1, x: 0, y: 0, speakerId: null, notice: true, text });
const count = (s: string, re: RegExp, n = 1) => assert.equal(s.match(re)?.length ?? 0, n, s);

function village(observer = "SAKURA", neighbor = "ARIA YOSHITAKE") {
  const rig = traceRig({
    gd, decisions: [],
    players: [
      { id: 1, x: -510, y: 276, held: 0, female: true, age: 32, motherId: 3 },
      { id: 2, x: -509, y: 276, held: 0, female: true, age: 60 },
      { id: 3, x: -507, y: 279, held: 0, female: true, age: 60 },
      { id: 4, x: -514, y: 276, held: 0, female: true, age: 60 },
      { id: 5, x: -510, y: 275, held: 0, female: true, age: 24 },
    ],
  });
  const w = rig.game.world;
  const names = [observer + " YOSHITAKE", neighbor, "HANA YOSHITAKE", "SECRET STRANGER", "MIA YOSHITAKE"];
  names.forEach((name, i) => {
    const id = i + 1;
    w.names.set(id, name);
    w.players.get(id)!.name = name;
    if (id !== 4) rig.A.acq.learn(id, name);
  });
  const c: ViewCtx = rig.A.viewCtx(w);
  const seen: SeenEvent[] = [], alerts: Pick<Salient, "reason" | "deathId">[] = [];
  function death(id: number) {
    const p = w.players.get(id)!;
    const alert = deathEvent(w, p, 1, who => shortRef(c, who));
    assert.equal(alert?.deathId, id);
    alerts.push(alert!);
    seen.push({ kind: "died", t: 1, people: [{ ...p }], text: `{0} died at (${p.x}, ${p.y}): old age` });
    w.players.delete(id);
  }
  function text(...heard: Heard[]) {
    const out = meanwhileText(c, {
      seen, heard, othersActions: false,
      alerts: alerts.map(a => a.reason), deathIds: alerts.map(a => a.deathId),
    });
    assert.ok(out);
    return out;
  }
  return { death, text, alerts };
}

test("two simultaneous deaths and a succession retain both places and report each death once", () => {
  const v = village();
  v.death(2);
  v.death(3);
  const text = v.text(notice(inherit));
  count(text, /\bdied\b/gi, 2);
  count(text, /\bdied of old age\b/gi, 2);
  count(text, /\bARIA\b/gi);
  count(text, /\bHANA\b/gi);
  assert.match(text, /mother/i);
  count(text, /\binherit\w*\b/gi);
  assert.match(text, /ARIA(?:(?!HANA).)*beside you/is);
  assert.match(text, /HANA(?:(?!ARIA).)*3 tiles north[- ]?east/is);
});

test("a follower gets the new leader's name and location once, in either delivery order", () => {
  const v = village("LIRA");
  v.death(3);
  for (const text of [v.text(notice(follow), notice(pointer)), v.text(notice(pointer), notice(follow))]) {
    count(text, /\bdied\b/gi);
    count(text, /\bdied of old age\b/gi);
    count(text, /\bSAKURA\b/gi);
    count(text, /\(-510,\s*276\)/g);
    assert.match(text, /follow|leader|lady sakura/i);
    assert.doesNotMatch(text, /inherit/i);
  }
});

test("a player's words that resemble a succession notice remain quoted speech", () => {
  const v = village();
  v.death(3);
  const text = v.text({ t: 1, x: -510, y: 275, speakerId: 5, text: inherit }, notice(inherit));
  assert.ok(text.includes(`said "${inherit}"`), text);
  count(text, /\binherit\w*\b/gi, 2);
});

test("a stranger's unseen name stays private and another death outside sight is not discarded", () => {
  const v = village();
  v.death(4);
  v.alerts.push({ reason: "ELIRA died 14 tiles away", deathId: 80 });
  const text = v.text();
  assert.doesNotMatch(text, /SECRET|STRANGER/i);
  count(text, /\bdied of old age\b/gi);
  count(text, /\bdied\b/gi, 2);
  assert.match(text, /4 tiles west/i);
  assert.match(text, /ELIRA[^.]*14 tiles away/i);
});

test("leadership news outside sight does not borrow the cause or location of a different Hana", () => {
  const v = village("SAKURA", "HANA PARK");
  v.death(2);
  const text = v.text(notice(inherit));
  count(text, /\binherit\w*\b/gi);
  count(text, /\bdied\b/gi, 2);
  count(text, /\bdied of old age\b/gi);
  assert.match(text, /HANA PARK[^.]*died of old age/i);
  assert.doesNotMatch(text, /(?:lady|leader) HANA PARK|HANA YOSHITAKE[^.]*old age/i);
});

test("two indistinguishable names do not force a guess about which death transferred leadership", () => {
  const v = village("SAKURA", "HANA YOSHITAKE");
  v.death(2);
  v.death(3);
  const text = v.text(notice(inherit));
  count(text, /\binherit\w*\b/gi);
  count(text, /\bdied of old age\b/gi, 2);
  assert.match(text, /beside you/i);
  assert.match(text, /3 tiles north[- ]?east/i);
  assert.doesNotMatch(text, /(?:leader|lady)[^.]*died of old age|(?:beside you|north[- ]?east)[^.]*inherit/i);
});

test("a distant death alert survives a matching name in sight when the two player IDs differ", () => {
  const v = village();
  v.alerts.push({ reason: "ARIA died 14 tiles away", deathId: 82 });
  v.death(2);
  const text = v.text();
  count(text, /\bdied\b/gi, 2);
  count(text, /\bdied of old age\b/gi);
  assert.match(text, /14 tiles away/i);
  assert.match(text, /beside you/i);
});

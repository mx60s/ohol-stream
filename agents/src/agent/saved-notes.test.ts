import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import { savedNotesText } from "./saved-notes.ts";
import { emptyTrace, renderTrace } from "./trace.ts";

const gd = new GameData();
const first = "There were three baskets near the spring.";
test("dated whole notes, newest by save time even after a correction in place", () => {
  const notes = [4, 1, 3, 2].map(t => ({ t: t * 60000, text: "note " + t }));
  const before = structuredClone(notes);
  const text = savedNotesText(notes, 15, 5 * 60000, 60);
  assert.match(text, /shows all 4/);
  assert.match(text, /4 \(age 12\) note 2\n- 3 \(age 13\) note 3\n- 1 \(age 14\) note 4$/);
  assert.doesNotMatch(text, /note 1/);
  assert.deepEqual(notes, before);
  assert.equal(savedNotesText([], 2, 3, 60), "");
  assert.doesNotMatch(savedNotesText(notes, 2, 0, 0), /age |Infinity|NaN/);
  const long = savedNotesText(notes.map(n => ({ ...n, text: "z".repeat(250) })), 15, 300000, 60);
  assert.equal(long.match(/z{250}/g)?.length, 2);
});
test("opening notes stay out of the saved trace, system and current result on both wires", () => {
  const t = emptyTrace();
  t.opening = "Your earlier years:\n- Age 8: Went to the river.";
  t.turns.push({ name: "look", args: {}, thought: "", world: null, snap: null });
  const before = structuredClone(t);
  const rendered = renderTrace("system", t, "Now", { toolResponse: false, savedNotes: first });
  for (const msgs of [rendered.messages, rendered.native(false)] as any[]) {
    assert.equal(msgs[0].content, "system");
    assert.equal(msgs[1].content, first + "\n\n" + t.opening);
    assert.equal(msgs.at(-1).content, "Now");
  }
  assert.deepEqual(t, before);
});
for (const on of [false, true]) test("ordinary trace, full recall, cut and new life, prefix " + on, async () => {
  const r = traceRig({ gd, players: [{id: 1, x: 0, y: 0, female: true, age: 21, held: 0}],
    decisions: ["look", "recall", "look", "look", "look"].map(x => call(x)),
    over: { traceSavedNotes: on, traceRecipeOnly: true, traceTurnsMax: 2, traceTurnsKeep: 1 } });
  r.A.kept.reset(1);
  r.A.kept.remember(first, r.game.world.now());
  await r.until(() => r.calls.length >= 5);
  assert.equal(r.calls[0].messages[1].content.includes(first), on);
  assert.equal(r.calls[1].messages[1].content.includes(first), on);
  assert.doesNotMatch(r.calls[2].messages[1].content, /Notes you wrote earlier/);
  assert.match(r.world(2), /What you saved:/);
  assert.equal(r.calls[4].messages[1].content.includes(first), on);
  assert.doesNotMatch(r.A.trace.opening, /Notes you wrote earlier/);
  r.A.kept.reset(2);
  assert.equal(savedNotesText(r.A.kept.entries, 0, 0, 60), "");
});

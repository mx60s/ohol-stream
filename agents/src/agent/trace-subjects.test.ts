import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";
import { traceRig } from "./trace-rig.ts";

const gd = new GameData();
function context() {
  const r = traceRig({ gd, decisions: [], players: [{ id: 1, age: 21, x: 0, y: 0, female: true, held: 0 }],
    over: { traceCraftingHelp: true, traceRecipeOnly: true, traceWorkingMemory: true } });
  return r.A.recallCtx(r.A.viewCtx(r.game.world)) as RecallCtx;
}
function offer(q: string, c = context()) {
  return recallTopic(q, c, 21, title => assert.fail(q + " opened " + title));
}
test("early subject synonyms offer verified titles while preserving the current book", () => {
  const c = context(), before = { ...c.lookups };
  for (const [family, title] of [
    [["fishing rod", "fishing hook", "hook", "fish hook", "fishing pole with hook"], "Fishing Pole"],
    [["rabbit snare", "rabbit trap", "trapping"], "Snare"],
    [["tool", "small stone tool", "basic tools"], "Sharp Stone"],
    [["stick", "wood", "branches"], "Straight Branch"],
    [["clay pot", "clay container", "pottery"], "Clay Crock"],
    [["water bowl", "bowl filled with water"], "Bowl of Water"],
    [["jacket", "warm coat"], "Rabbit Fur Coat"],
    [["water wheat", "water dry planted wheat", "watered wheat"], "Wet Planted Wheat"],
    [["watering carrots", "water carrots"], "Wet Planted Carrots"],
    [["roast rabbit", "grilled rabbit"], "Cooked Rabbit"],
    [["light the kiln", "firing kiln"], "Firing Adobe Kiln"],
    [["hunt wolf", "shoot a wolf"], "Shot Wolf"],
  ] as const) {
    for (const query of family) {
      const result = offer(query, c);
      const shown = result.match(/Related recipes: (.+?)\. Recall/)?.[1].split(", ") ?? [];
      assert.ok(shown.includes(title), result);
      assert.doesNotMatch(result, /without Hook|Used Snare|Broken|Pump Valve|Drum Stick|How it is made|Your open recipe|\buse .+ on\b/i);
      for (const name of shown) {
        const picked: string[] = [];
        recallTopic(name, context(), 21, t => { picked.push(t); return false; });
        assert.deepEqual(picked, [name], query);
      }
    }
  }
  assert.deepEqual(c.lookups, before);
});
test("subject searches leave people, places, exact unfinished items and unrelated words alone", () => {
  const c = context();
  c.kept = [{ t: 1, text: "Check on the fishing rod." }];
  assert.match(offer("fishing rod", c), /Your notes: 1\. Check on/);
  c.people["2"] = { name: "HOOK CAMP", x: 1, y: 6 };
  assert.match(offer("hook", c), /last saw them at \(1, 6\)/);
  for (const q of ["baby", "my mother", "hungry", "nurse"]) assert.doesNotMatch(offer(q, c), /Grave|Bones|Bear/);
  assert.doesNotMatch(recallTopic("water bottle", c, 21), /Wet Planted/);
  assert.match(offer("water", c), /not seen any water/);
  assert.match(offer("soil deposit", c), /Related titles: Fertile Soil Deposit/);
  assert.match(offer("Fertile Soil Deposit", c), /found in the wild/);
  for (const title of ["Fishing Pole without Hook", "Fishing Pole", "Bowl of Water", "Raw Rabbit Pie", "Wild Carrot (plant)"]) {
    const picked: string[] = [];
    recallTopic(title, c, 21, name => { picked.push(name); return false; });
    assert.deepEqual(picked, [title]);
  }
});

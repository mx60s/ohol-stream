import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";
import { traceRig } from "./trace-rig.ts";

const gd = new GameData();
function context(): RecallCtx {
  const r = traceRig({ gd, decisions: [], players: [{ id: 1, age: 21, x: 0, y: 0, female: true, held: 0 }],
    over: { traceCraftingHelp: true, traceRecipeOnly: true, traceWorkingMemory: true } });
  return r.A.recallCtx(r.A.viewCtx(r.game.world));
}
function exact(title: string) {
  const result = search(gd, title);
  assert.ok(result.kind === "steps" && result.goals.length && result.goals.every(id => gd.name(id) === title), title);
  if (title !== "Wild Bean Plant") assert.ok(result.steps.length, title);
}

test("bean and seed aliases list the source, planting stages and edible harvest without selecting a page", () => {
  const c = context(), before = { ...c.lookups };
  const names = ["Wild Bean Plant", "Dry Bean Pod", "Dry Planted Beans", "Wet Planted Beans", "Bowl of Green Beans"];
  names.forEach(exact);
  c.places["Wild Bean Plant"] = { id: gd.idByName("Wild Bean Plant")!, at: [[3, 2]] };
  for (const q of ["bean", "beans", "Bean Seed", "bean seeds"]) {
    const answer = recallTopic(q, c, 21, title => assert.fail("opened " + title));
    assert.ok(answer.replaceAll(" (edible)", "").includes(names.join(", ")), answer);
    assert.doesNotMatch(answer, /Your open recipe|How it is made| on Deep Tilled Row/);
    if (q === "bean") assert.match(answer, /Wild Bean Plant: .*\(3, 2\)/);
  }
  assert.deepEqual(c.lookups, before);
  assert.doesNotMatch(recallTopic("where is Wild Bean Plant", c, 21), /Dry Planted Beans/);
  assert.doesNotMatch(recallTopic("bean", { ...c, traceRecipeOnly: false }, 21), /Bowl of Green Beans/);
  c.people["2"] = { name: "BEAN LAGRO", x: 1, y: 6 };
  assert.match(recallTopic("Bean", c, 21), /last saw them at \(1, 6\)/);
});

test("planting aliases reach the same catalog stages as the corresponding crop", () => {
  const c = context();
  for (const [query, crop] of [
    ["plant bean seeds", "Beans"], ["how do I grow a bean seed?", "Beans"],
    ["sow teosinte", "Corn Seed"], ["planting teosinte seeds", "Corn Seed"], ["grow Teosinte Seed Head", "Corn Seed"],
  ]) {
    const answer = recallTopic(query, c, 21, title => assert.fail("opened " + title));
    const titles = ["Dry Planted " + crop, "Wet Planted " + crop];
    titles.forEach(exact);
    assert.ok(answer.includes(titles.join(", ")), answer);
  }
  assert.doesNotMatch(recallTopic("grow bean seeds in pit", c, 21), /Dry Planted Beans/);
});

test("seed cross-references stay in explicit lookup answers and point at real sowing transitions", () => {
  const c = context();
  for (const [seed, planted] of [
    ["Wheat Seed Head", "Dry Planted Wheat"], ["Carrot Seed Head", "Dry Planted Carrots"],
    ["Teosinte Seed Head", "Dry Planted Corn Seed"], ["Dry Bean Pod", "Dry Planted Beans"],
  ]) {
    exact(planted);
    assert.equal(gd.transition(gd.idByName(seed)!, gd.idByName("Deep Tilled Row")!)?.newTarget, gd.idByName(planted));
    let kept: string[] = [];
    const answer = recallTopic(seed, c, 21, (title, steps) => {
      assert.equal(title, seed);
      kept = steps;
      return false;
    });
    assert.ok(answer.includes("See also " + planted), answer);
    assert.ok(kept.length);
    assert.doesNotMatch(kept.join("\n"), /See also|Dry Planted/);
    if (seed === "Dry Bean Pod") {
      assert.match(answer, /cannot be eaten directly/);
      assert.match(answer, /Bowl of Dry Beans, Bowl of Green Beans/);
    }
  }
  assert.match(recallTopic("Teosinte", c, 21), /found in the wild[\s\S]*See also Teosinte Seed Head, Dry Planted Corn Seed/);
  assert.doesNotMatch(recallTopic("Carrot Seed Head", { ...c, traceRecipeOnly: false }, 21), /See also/);
});

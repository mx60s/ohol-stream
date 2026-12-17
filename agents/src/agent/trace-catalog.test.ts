import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";
import { call, traceRig } from "./trace-rig.ts";

const gd = new GameData();
function rig(topics: string[] = []) {
  return traceRig({gd, players:[{ id:1, age:21, x:0, y:0, female:true, held:0 }],
    over:{traceCraftingHelp:true,traceRecipeOnly:true,traceWorkingMemory:true},
    decisions:topics.map(topic=>call("recall",{topic}))});
}
function context() {
  const r = rig();
  return r.A.recallCtx(r.A.viewCtx(r.game.world)) as RecallCtx;
}

test("unmatched activity names return catalog titles drawn from multiple crafts without choosing a page", () => {
  const c = context();
  for (const [q, title] of [
    ["planting wheat","Dry Planted Wheat, Wet Planted Wheat"],
    ["how do I plant carrots?","Dry Planted Carrots, Wet Planted Carrots"],
    ["planting milkweed seed","Dry Planted Milkweed Seed, Wet Planted Milkweed Seed"],
    ["planting wheat seed head","Dry Planted Wheat"],
    ["planting wheat seeds","Dry Planted Wheat"],
    ["till a row","Deep Tilled Row, Shallow Tilled Row"],
    ["bake bread","Baked Bread"],
    ["thresh wheat","Threshed Wheat"],
  ]) {
    const shown = recallTopic(q, c, 21, () => assert.fail("a search selected a recipe"));
    assert.ok(shown.includes(title), shown);
    assert.doesNotMatch(shown, / on |Use |Your open recipe|Where you have seen|\d+, \d+/);
    for (const option of title.split(", ")) {
      const exact = search(gd, option);
      assert.ok(exact.kind === "steps" && exact.steps.length > 0);
    }
  }
  for (const q of ["planting a seed","plant seeds"]) {
    assert.match(recallTopic(q, c, 21), /Too many things.*Planted/);
  }
  for (const q of ["plant a basket", "plant fire", "plant wheat seed head in fertile soil pit", "planting with fertile soil deposit", "plant unlisted seedlings"]) {
    assert.match(recallTopic(q, c, 21), /know nothing called/);
  }
});

test("only an explicit choice of a search result switches the current book", async () => {
  const r = rig(["Fire", "planting wheat", "Wet Planted Wheat", "clear recipe", "water"]);
  await r.until(() => r.calls.length >= 5);
  assert.match(r.world(2), /Dry Planted Wheat, Wet Planted Wheat/);
  const text = (i: number) => r.calls[i].messages.map(m => m.content).join("\n");
  assert.match(text(2), /Your open recipe: Fire\./);
  assert.doesNotMatch(text(2), /Your open recipe: Wet Planted Wheat\./);
  assert.match(text(3), /Your open recipe: Wet Planted Wheat\./);
  assert.doesNotMatch(text(3), /Your open recipe: Fire\./);
  assert.doesNotMatch(text(4), /Your open recipe:/);
});

test("displayed plant labels are distinct from food, and client matching remains independent", () => {
  for (const name of ["Wild Carrot", "Wild Onion", "Wild Garlic"]) {
    for (const plant of [true, false]) {
      const query = name + (plant ? " (plant)" : "");
      const book = search(gd,query);
      assert.equal(book.kind,"steps",query);
      assert.ok(book.goals.every(id => gd.name(id) === query && gd.isFood(id) !== plant));
      if (plant) assert.equal(search(gd,query,"client").kind,"none");
    }
  }
  const legacy = search(gd,"Wild Carrot","client");
  assert.equal(legacy.kind,"steps");
  assert.deepEqual(legacy.goals,[404]);
});

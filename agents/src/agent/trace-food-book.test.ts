import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { call, traceRig } from "./trace-rig.ts";
import { cutWindow, readTrace, traceSystem } from "./trace.ts";
import { recallTopic, resultText } from "./traceview.ts";
import { foodLabel } from "./food-labels.ts";

const gd = new GameData();
const players = [{ id: 1, age: 21, x: 0, y: 0, female: true, held: 0 }];
const over = { traceCraftingHelp: true, traceRecipeOnly: true, traceWorkingMemory: true, traceDecayInfo: true };
function marks(t: TestContext) {
  const old = process.env.OHOL_FOOD_MARKS;
  t.after(() => {
    if (old === undefined) delete process.env.OHOL_FOOD_MARKS;
    else process.env.OHOL_FOOD_MARKS = old;
  });
  process.env.OHOL_FOOD_MARKS = "1";
}

test("food markers follow each object's state through the recipe, including all six servings", t => {
  marks(t);
  const r = traceRig({ gd, players, over, decisions: [] });
  const c = r.A.recallCtx(r.A.viewCtx(r.game.world));
  const book = (name: string) => recallTopic(name, c, 21, () => false);
  assert.match(book("beans"), /Bowl of Green Beans \(edible\)/);
  assert.match(book("bean seeds"), /Bowl of Green Beans \(edible\)/);
  const marked = book("Bowl of Green Beans (edible)");
  assert.match(marked, /Bowl of Green Beans \(not edible yet\) turns into Bowl of Green Beans \(edible\) by itself/);
  assert.doesNotMatch(marked, /(?:Green Bean Plants|Bowl of Green Beans \(not edible yet\)|Dry Bean Pod) \(edible\)/);
  assert.match(book("Omelette"), /Clay Plate on Cooked Omelette \(still on hot rock\): you get Omelette \(edible\)/);
  assert.match(book("Carrot"), /bare hands on Carrot Row: you get Carrot \(edible\)/);
  assert.match(book("Cooked Rabbit"), /Cooked Rabbit \(not edible on skewer\) on the ground: .*Cooked Rabbit \(edible\)/);
  const picked = gd.transition(235, 1173)!.newActor;
  assert.equal(picked, 4788);
  assert.equal(gd.isFood(picked), false);
  const wait = gd.transition(-1, picked)!;
  assert.equal(wait.autoDecaySeconds, 1);
  let bowl = wait.newTarget;
  for (let i=0; i<6; ++i) {
    assert.ok(foodLabel(gd, bowl).endsWith(" (edible)"));
    const serving = gd.transition(0, bowl)!;
    assert.ok(gd.isFood(serving.newActor));
    assert.equal(serving.newTarget, gd.transition(bowl, -1)!.newActor);
    bowl = serving.newTarget;
  }
  assert.equal(foodLabel(gd, bowl), "Clay Bowl");
  assert.ok(!JSON.stringify(search(gd, "Bowl of Green Beans")).includes(" (edible)"));
  delete process.env.OHOL_FOOD_MARKS;
  assert.equal(book("Bowl of Green Beans"), marked.replaceAll(" (edible)", ""));
  assert.doesNotMatch(traceSystem("required"), /labeled \(edible\) can be eaten as is/);
});

test("mark exact receipts but leave speech and partial names untouched", t => {
  marks(t);
  const result = (raw: string) => resultText("use", raw, {recipeData: gd});
  assert.match(result("use: tile (1,1) Carrot -> nothing; holding nothing -> Carrot"), /picked up the Carrot \(edible\)\./);
  assert.doesNotMatch(result("use: tile (1,1) Carrot Seed Head -> nothing; holding nothing -> Carrot Seed Head"), / \(edible\)/);
  assert.equal(resultText("say", 'said "Carrot"', {recipeData: gd}), 'You said "Carrot".');
});

test("copying a marked title, saving it through a cut and completing it keeps just one page", async t => {
  marks(t);
  const r = traceRig({ gd, players, tiles: [[1, 0, "Wild Gooseberry Bush"]],
    over: {...over, traceTurnsMax: 3, traceTurnsKeep: 1},
    decisions: [call("recall", {topic:"Gooseberry (edible)"}), call("look"), call("look"), call("look"),
      call("look"), call("use", {x:1,y:0}), call("look"), call("look"), call("look")] });
  await r.until(()=>r.calls.length>=9);
  const view = (i: number) => r.calls[i].messages.map(m=>m.content).join("\n");
  assert.match(view(0), /labeled \(edible\) can be eaten as is/);
  for(let i=1;i<=5;++i) {
    assert.equal(view(i).split("Your open recipe: Gooseberry (edible).").length,2);
    assert.match(view(i), /Wild Gooseberry Bush: you get Gooseberry \(edible\)/);
  }
  assert.match(r.world(6), /You made Gooseberry \(edible\)\. The Gooseberry recipe is closed/);
  for(let i=6;i<=8;++i) assert.doesNotMatch(view(i), /Your open recipe:/);
  const saved = readTrace(JSON.parse(JSON.stringify(r.agent.trace)))!;
  assert.ok(saved.cuts > 0);
  assert.equal(saved.recipe, undefined);
  cutWindow(saved, {max:0,keep:0,years:""});
  assert.doesNotMatch(saved.opening!, /Your open recipe:/);
});

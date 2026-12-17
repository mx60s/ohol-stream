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

test("loose recipe searches offer real catalog names without steps, directions or an automatic choice", () => {
  const c = context();
  for (const [query, expected] of [
    ["cooked egg", /\bCooked Omelette\b/],
    ["cooked eggs", /\bCooked Omelette\b/],
    ["clay pot", /\b(?:Wet )?Clay Bowl\b/],
  ] as const) {
    const shown = recallTopic(query, c, 21, () => assert.fail("a loose match selected a recipe"));
    const title = shown.match(expected)?.[0];
    assert.ok(title, shown);
    const exact = search(gd, title);
    assert.ok(exact.kind === "steps" && exact.steps.length > 0, title);
    assert.doesNotMatch(shown, /Your open recipe|How it is made|Where you have seen|^- .+ on .+:|\buse .+ on |\(-?\d+,\s*-?\d+\)/im);
  }
});

test("broad activities, containers and misspellings offer craftable titles without opening a page", () => {
  const c = context();
  function titles(query: string) {
    const shown = recallTopic(query, c, 21, title => assert.fail(`${query} opened ${title}`));
    assert.doesNotMatch(shown, /Your open recipe|How it is made|Where you have seen|^- .+ on .+:/m);
    // Count complete catalog titles only, so a single long title cannot match multiple short ones.
    const options = new Set(shown.split(/[:,.\n]/).map(s => s.trim()).filter(name => gd.idByName(name) != null));
    assert.ok(options.size, shown);
    for (const title of options) {
      const exact = search(gd, title);
      assert.ok(exact.kind === "steps" && exact.steps.length && exact.goals.every(id => gd.name(id) === title), title);
    }
    return [...options];
  }
  for (const q of ["cook", "cooking"]) {
    const choices = titles(q);
    assert.ok(choices.filter(title => /^Cooked /.test(title)).length >= 2, choices.join(", "));
  }
  const pots = titles("pot");
  assert.ok(pots.some(t => /\bBowl\b/.test(t)), pots.join(", "));
  assert.ok(pots.some(t => /\bCrock\b/.test(t)), pots.join(", "));
  assert.ok(titles("kindlng").includes("Kindling"));
  for (const q of ["farm", "farming", "agriculture"]) {
    assert.ok(titles(q).some(t => /\b(?:Tilled|Planted|Sprouts)\b/.test(t)), q);
  }
  assert.ok(titles("wheat farm").some(t => /\bPlanted Wheat\b/.test(t)));
});

test("full names still select their page and legacy searches retain the original partial hits", () => {
  const c = context();
  function selected(query: string, recipeOnly: boolean) {
    const names: string[] = [];
    recallTopic(query, { ...c, traceRecipeOnly: recipeOnly }, 21, title => { names.push(title); return false; });
    return names;
  }
  for (const title of ["Cooking Turkey Broth", "Copper Pot", "Kindling", "Clay Bowl"]) {
    assert.deepEqual(selected(title, true), [title]);
  }
  assert.deepEqual(selected("cooking", false), ["Cooking Turkey Broth"]);
  assert.deepEqual(selected("pot", false), ["Copper Pot"]);
});

test("a loose search leaves the book closed or keeps the same page until explicit selection or close", async () => {
  const r = rig(["cooked eggs", "Fire", "clay pot", "cooked egg", "Cooked Omelette", "clear recipe", "water"]);
  await r.until(() => r.calls.length >= 7);
  const pages = (i: number) => r.calls[i].messages.map(m => m.content).join("\n").match(/Your open recipe: .+\./g) ?? [];
  assert.match(r.world(1), /Cooked Omelette/);
  assert.deepEqual(pages(1), []);
  assert.match(r.world(3), /Clay Bowl/);
  assert.match(r.world(4), /Cooked Omelette/);
  for (const i of [2, 3, 4]) assert.deepEqual(pages(i), ["Your open recipe: Fire."]);
  assert.deepEqual(pages(5), ["Your open recipe: Cooked Omelette."]);
  assert.deepEqual(pages(6), []);
});

test("loose matches preserve notes and place recall and leave legacy misses and nonsense alone", () => {
  const c = context();
  c.kept = [{ t: 1, text: "Ask Rosa about a clay pot." }];
  c.places["Canada Goose Pond"] = { id: gd.idByName("Canada Goose Pond")!, at: [[4, 3]] };
  const shown = recallTopic("clay pot", c, 21);
  assert.match(shown, /Clay Bowl/);
  assert.match(shown, /Your notes: 1\. Ask Rosa about a clay pot\./);
  const legacy = { ...c, traceRecipeOnly: false };
  for (const q of ["cooked egg", "cooked eggs", "clay pot"]) {
    const old = recallTopic(q, legacy, 21);
    assert.match(old, /know nothing called/);
    assert.doesNotMatch(old, /Cooked Omelette|Clay Bowl/);
  }
  for (const q of ["where is water", "blortzish qwertz"]) {
    assert.equal(recallTopic(q, c, 21), recallTopic(q, legacy, 21));
  }
  assert.match(recallTopic("water", c, 21), /Canada Goose Pond at \(4, 3\)/);
  assert.match(recallTopic("blortzish qwertz", c, 21), /know nothing called/);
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

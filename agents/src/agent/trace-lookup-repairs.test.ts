import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { traceRig } from "./trace-rig.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";

const gd = new GameData();
function reader() {
  const { A, game } = traceRig({ gd, decisions: [],
    players: [{ id: 1, age: 21, x: 0, y: 0, female: true, held: 0 }],
    over: { traceRecipeOnly: true, traceCraftingHelp: true, traceDecayInfo: true } });
  return A.recallCtx(A.viewCtx(game.world)) as RecallCtx;
}
function suggest(q: string, c: RecallCtx) {
  return recallTopic(q, c, 21, title => assert.fail(q + " opened " + title));
}

test("actions and common material names offer useful titles without opening unrelated recipes", () => {
  const c = reader();
  for (const [queries, expected] of [
    [["planks", "wooden board", "wood planks", "wooden boards"], "Boards"],
    [["smelt iron", "smelt iron ore", "how do I smelt iron?"], "Wrought Iron"],
    [["iron mining", "mine iron ore"], "Iron Ore"],
    [["loosen vein", "loosen iron vein"], "Loose Muddy Iron Vein"],
    [["wooden mallet"], "Mallet"],
    [["winter coat"], "Rabbit Fur Coat"],
    [["satchel", "carry bag", "rabbit fur backpack"], "Backpack"],
    [["shear sheep", "sheep wool", "get wool"], "Fleece"],
    [["spin wool", "wool yarn"], "Small Ball of Yarn"],
    [["fuel oil"], "Tank of Kerosene"],
    [["iron pick", "steel pickaxe"], "Steel Mining Pick"],
    [["water bottle", "water jug", "draw water", "how do I get water?", "collect pond water"], "Bowl of Water"],
    [["manure", "sheep manure"], "Shovel of Dung"],
    [["sew"], "Needle and Thread"],
    [["light the kiln"], "Firing Adobe Kiln"],
    [["water bushes", "revive bush"], "Dry Domestic Gooseberry Bush"],
  ] as const) {
    for (const q of queries) {
      const response = suggest(q, c);
      assert.ok(response.includes(expected), response);
      assert.doesNotMatch(response, /Potato Plants|Rose in Bottle|Garlic|Wooden Box|Diesel|@/);
    }
  }
  assert.deepEqual(c.lookups, {});
  for (const q of ["Light Bulb", "light bulb recipe", "how do I make a light bulb?"]) {
    const response = recallTopic(q, c, 21, () => false);
    assert.match(response, /Your open recipe: Light Bulb\./);
  }
  assert.match(recallTopic("light a fire", c, 21, () => false), /Your open recipe: Fire\./);
});

test("no catalog internals, dropped verbs or unsolicited animal advice", () => {
  const c = reader();
  for (const q of ["breed sheep", "raise sheep", "feed sheep", "lamb food", "feed a lamb", "sheep breeding", "feed shorn sheep", "@ Lamb Food Bowl", "breed giant sheep"]) {
    assert.doesNotMatch(suggest(q, c), /@|Dead|Skinned|Butchered|Fed |Gooseberries|Related |could be:|How it is made/);
  }
  assert.match(suggest("kindlng", c), /Kindling/);
});

test("real use counters recall the parent, retain a stage, and do not override a location request", () => {
  const c = reader();
  for (const id of [5143, 5155, 5446, 5037, 5046]) {
    const label = gd.name(id), name = gd.name(gd.base(id));
    c.places[label] = { id, at: [[5, 2]] };
    const opened: string[] = [];
    const answer = recallTopic(label, c, 21, title => { opened.push(title); return false; });
    assert.ok(answer.includes(name), answer);
    assert.deepEqual(opened, [name]);
    assert.ok(answer.includes(label + " at (5, 2)"), answer);
    assert.match(suggest("where is " + label + "?", c), /you have seen one at \(5, 2\)/);
  }
  for (const q of ["Steel Chisel (9/5 left)", "Boards with Froe (1/2 left)", "Well Site (0/9 left)"]) {
    assert.doesNotMatch(suggest(q, c), /Your open recipe|How it is made/);
  }
  assert.doesNotMatch(suggest("where is water", c), /recipes|on Canada Goose Pond/);
  assert.doesNotMatch(suggest("find iron", c), /Well Site|Related/);
  assert.match(suggest("water", c), /Water recipes in the book: Bowl of Water/);
});

test("lookup notes explain active opportunities, injuries and renewal without polluting retained steps", () => {
  const c = reader();
  for (const [q, expected] of [
    ["Goose Feather", /bare hands again.*swimming.*draw water/],
    ["Rabbit Hole", /Set a Snare.*peeking.*regrowing.*Rabbit Bait/],
    ["Rabbit Family Hole", /Set a Snare.*Rabbit Bait/],
    ["Snare", /unbaited snare catches nothing/],
    ["Empty Domestic Gooseberry Bush", /languishing.*Bowl of Soil.*Bowl of Water/],
    ["Dying Gooseberry Bush", /Bowl of Soil.*Bowl of Water/],
    ["Empty Wild Gooseberry Bush", /Bowl of Water.*watered bush regrows/],
    ["Carrot Seed Head", /Carrot Row.*Seeding Carrots.*7 from an untouched row/],
    ["Dry Bean Pod", /Green Bean Plants.*Dry Bean Plants.*6 Dry Bean Pods/],
    ["Hog Cut", /Sterile Wool Pad.*use_on_person.*Clean Hog Cut/],
    ["Clean Bite Wound", /close this wound with Needle and Thread/],
    ["Snake Bite", /Clean Snake Bite.*\nSee also.*Antivenom Knife/],
    ["wound treatment", /Sterile Wool Pad/],
  ] as const) {
    const text = recallTopic(q, c, 21, (_title, steps) => {
      assert.doesNotMatch(steps.join("\n"), /use_on_person|untouched row|unbaited snare catches|See also/);
      return false;
    });
    assert.match(text, expected);
    assert.doesNotMatch(text, /do not know how it is made/);
  }
  const seconds = gd.transition(-1, 400)!.autoDecaySeconds;
  assert.ok(suggest("how long does a carrot row last?", c).includes("Seeding Carrots about " + seconds / 2.4 + " turns"));
  c.clock = { cycleMs: 5000, timeScale: 1 };
  assert.ok(suggest("Carrot Row timer", c).includes("Seeding Carrots about " + seconds / 5 + " turns"));
  assert.ok(recallTopic("Carrot Seed Head", c, 21).includes("Seeding Carrots after about " + seconds / 5 + " turns"));
  assert.doesNotMatch(suggest("where is a carrot row?", c), /Seeding Carrots|seed heads/);
});


test("random outcomes stay separate from recipe titles and timers", () => {
  const c = reader();
  for (const q of ["Perhaps a Pumpkin", "Blooming Squash Plant timer"]) {
    const reply = suggest(q, c);
    assert.match(reply, /Blooming Squash Plant.*80% Ripe Squash Plant.*20% Ripe Pumpkin Plant/);
    assert.doesNotMatch(reply, /Perhaps a Pumpkin/);
  }
});

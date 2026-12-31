import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { foodLabel, foodMarksEnabled, foodTitle } from "./food-labels.ts";
import { PeopleView } from "./people.ts";
import { traceAction } from "./trace.ts";
import { turnClock } from "./turns.ts";
import { chooseThing, handsText, kindsInView, lookText, meanwhileText, nearbyNames, newInView,
  notePlaces, namesCuedFood, seenClause, thingsAround, viewKeys, type Places } from "./traceview.ts";

const gd = new GameData();
function enable(t: TestContext) {
  const old = process.env.OHOL_FOOD_MARKS;
  t.after(() => {
    if (old === undefined) delete process.env.OHOL_FOOD_MARKS;
    else process.env.OHOL_FOOD_MARKS = old;
  });
  process.env.OHOL_FOOD_MARKS = "1";
}

function scene() {
  const game = new FakeGame(gd, 1, 1, () => 1000);
  game.addPlayer({ id: 1, x: 0, y: 0, female: true, age: 22, held: 4787 });
  game.addPlayer({ id: 2, x: 0, y: 1, female: true, age: 27, held: 1285 });
  for (const [x, y, id] of [[0, 0, 30], [1, 0, 31], [2, 0, 31], [0, 1, 404], [1, 1, 292],
    [2, 1, 4788], [0, 2, 1175], [1, 2, 1173], [2, 2, 1281], [6, 6, 518]]) game.setTile(x, y, id);
  game.contents.set("1,1", [4787, 4787, 1160]);
  game.start();
  const w = game.world;
  return { w, gd, pv: new PeopleView(w, gd), clock: turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 1 }) };
}

test("only directly edible catalog IDs and exact unambiguous titles get the edible mark", t => {
  enable(t);
  for (const id of gd.objects.keys()) {
    const name = gd.name(id);
    const expected = gd.isFood(id) ? name + " (edible)" : name;
    assert.equal(foodLabel(gd, id), expected);
    assert.equal(foodTitle(gd, name), expected);
    assert.equal(foodTitle(gd, expected), expected);
  }
  assert.equal(foodTitle(gd, "I brought a Carrot"), "I brought a Carrot");
  const ambiguous = new GameData();
  ambiguous.name = () => "Same name";
  assert.equal(foodTitle(ambiguous, "Same name"), "Same name");
  assert.equal(foodLabel(ambiguous, 31), "Same name (edible)");
  assert.equal(foodLabel(ambiguous, 30), "Same name");
});

test("look, new arrivals, containers and hands label edible states without changing keys or tool targets", t => {
  enable(t);
  const c = scene();
  const marked = lookText(c);
  assert.match(marked, /holding an Omelette \(edible\)/);
  assert.match(marked, /2 Gooseberry \(edible\), nearest 1 east/);
  assert.match(marked, /Basket containing 2 Green Bean \(edible\), Dry Bean Pod /);
  assert.match(marked, /Bowl of Green Beans \(edible\) /);
  assert.match(marked, /Bowl of Green Beans \(not edible yet\) /);
  assert.match(marked, /Farther off: Cooked Goose \(edible\)\./);
  assert.doesNotMatch(marked, /(?:Wild Gooseberry Bush|Wild Carrot \(plant\)|Green Bean Plants|Cooked Omelette \(still on hot rock\)) \(edible\)/);
  assert.equal(handsText(c), "Green Bean (edible)");
  c.w.self!.held = c.w.objAt(1, 1);
  assert.equal(handsText(c), "Basket containing 2 Green Bean (edible), Dry Bean Pod");
  assert.equal(gd.describeStack(c.w.self!.held), "Basket containing 2 Green Bean, Dry Bean Pod");
  const fresh = newInView(c, [], [], 12);
  assert.match(fresh.text!, /2 Gooseberry \(edible\), nearest 1 east/);
  const things = thingsAround(c);
  assert.match(nearbyNames([0, 0], things), /Gooseberry \(edible\) 1 east/);
  const choice = chooseThing("Gooseberry (edible)", things);
  assert.ok(choice.kind === "one");
  assert.equal(choice.thing.name, "Gooseberry");
  assert.deepEqual(traceAction({ name: "eat", thought: "", args: { target: "Gooseberry (edible)" } }, ["eat"]),
    { action: { type: "eat", target: "Gooseberry" } });
  assert.deepEqual(traceAction({ name: "recall", thought: "", args: { topic: "Green Bean (edible)" } }, ["recall"]),
    { action: { type: "recall", what: "Green Bean" } });
  const places: Places = {};
  notePlaces(c, places, {});
  assert.ok(places.Gooseberry);
  const keys = viewKeys(c);
  assert.doesNotMatch([...keys, ...fresh.kinds, ...kindsInView(c), ...Object.keys(places)].join("|"), / \(edible\)/);
  delete process.env.OHOL_FOOD_MARKS;
  assert.equal(foodMarksEnabled(), false);
  assert.deepEqual(keys, viewKeys(c));
  assert.equal(lookText(c), marked.replaceAll(" (edible)", ""));
  assert.equal(foodLabel(gd, 31), "Gooseberry");
  assert.equal(foodTitle(gd, "Gooseberry"), "Gooseberry");
  assert.equal(handsText(c), "Basket containing 2 Green Bean, Dry Bean Pod");
});

test("a confirmed gift stays a single notice and marks only its exact item", t => {
  enable(t);
  const c = scene();
  const who = c.pv.ref(2);
  const event = { t: 0, kind: "did" as const, text: "{0} put down a Carrot at (-1, 0)", people: [{ id: 2 }] };
  assert.match(seenClause(c, event), /put down a Carrot \(edible\) beside you/);
  const alert = who + " gave you a Carrot. It was set down beside you at (-1, 0)";
  const text = meanwhileText(c, { seen: [event], heard: [], alerts: [alert], othersActions: true })!;
  assert.match(text, /gave you a Carrot \(edible\)\. It was set down/);
  assert.doesNotMatch(text, /put down/);
  assert.equal(text.split(" (edible)").length, 2);
  assert.doesNotMatch(seenClause(c, { ...event, text: "{0} put down a Carrot Seed Head at (-1, 0)" }), / \(edible\)/);
});

test("copied edible names keep directions, real qualifiers, and the original length budget", t => {
  enable(t);
  const act = (name: string, args: Record<string, string>) => traceAction({ name, thought: "", args }, [name]);
  for (const name of ["eat", "go", "use", "drop"]) {
    for (const item of ["Wild Onion", "A".repeat(60), "Cooked Rabbit (not edible on skewer)"]) {
      assert.deepEqual(act(name, { target: item + " (edible)" }), { action: { type: name, target: item } });
    }
    assert.ok("error" in act(name, { target: "A".repeat(61) + " (edible)" }));
  }
  assert.deepEqual(act("recall", { topic: "Gooseberry*" }), { action: { type: "recall", what: "Gooseberry" } });
  assert.deepEqual(act("recall", { topic: "Green Bean (EDIBLE)" }), { action: { type: "recall", what: "Green Bean" } });
  assert.ok(namesCuedFood("Wild Onion (edible) 2 east", "Wild Onion", "2 east"));
  assert.ok(!namesCuedFood("Wild Onion (edible) 2 west", "Wild Onion", "2 east"));
  assert.ok(!namesCuedFood("Bowl of Green Beans (not edible yet)", "Bowl of Green Beans"));
  const text = "Carrot (edible)";
  assert.deepEqual(act("say", { text }), { action: { type: "say", text } });
  assert.deepEqual(act("give", { person: text }), { action: { type: "give", who: text } });
});

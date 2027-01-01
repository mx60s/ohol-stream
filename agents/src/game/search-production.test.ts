import assert from "node:assert/strict";
import { test } from "node:test";
import { GameData } from "./gameData.ts";
import { matchObjects, search, walkBack } from "./search.ts";

const gd = new GameData();
function page(query: string, mode: "agent" | "client" = "agent") {
  const r = search(gd, query, mode);
  assert.equal(r.kind, "steps", query);
  return r;
}

test("the plain tool title leads to a usable tool, while the displayed anvil state still works", () => {
  for (const [rock, tool] of [[450, 457], [451, 455], [452, 459], [500, 501], [683, 684]]) {
    const title = gd.name(tool);
    assert.deepEqual(page(title).goals, [tool]);
    assert.deepEqual(page(gd.name(rock)).goals, [rock]);
    assert.deepEqual(page(title, "client").goals, [rock]);
    assert.ok(page(title).steps.some(line => line.includes("bare hands on " + gd.name(rock))));
  }
  assert.match(page("Steel Mining Pick").steps.at(-1)!, /Long Straight Shaft on Steel Mining Pick Head/);
  assert.deepEqual(page("Rabbit Hole").goals, [164]);
  assert.deepEqual(matchObjects(gd, "Rabbit Hole"), [161]);
  const feather = page("Goose Feather");
  assert.match(feather.steps.at(-2)!, /bare hands on Canada Goose Pond: it becomes .*feather available/);
  assert.match(feather.steps.at(-1)!, /feather available.*you get Goose Feather/);
  assert.equal(matchObjects(gd, "Build", "agent").some(id => gd.isPlaceholder(id)), false);
});

test("striking and then recovering a worn tool uses the actual intermediate state", () => {
  for (const [tool, work, stage, product] of [[467,468,469,470],[441,465,466,458],[467,508,546,506],[467,811,813,812],[467,882,883,881]]) {
    const hit = gd.transition(tool, work)!;
    assert.equal(gd.get(hit.newTarget)?.parent, stage);
    const lift = gd.transition(0, hit.newTarget)!;
    assert.equal(lift.newTarget, product);
    const route = walkBack(gd, [product], "agent");
    assert.equal(route[0].t, lift);
    assert.ok(route.some(s => s.t === hit));
    assert.ok(page(gd.name(stage)).steps.at(-1)!.includes(gd.name(tool) + " on "));
    assert.ok(page(gd.name(product)).steps.at(-1)!.endsWith("it becomes " + gd.name(product)));
  }
  assert.deepEqual(page("Split Big Rock").goals, [506]);
  assert.equal(gd.name(5240), "Split Big Rock (embedded chisel) (4/5 left)");
  const block = page("Stone Block").steps;
  assert.ok(block.some(line => line.includes("Mallet on Dug Big Rock with Chisel")));
  assert.ok(block.some(line => line.includes("bare hands on Split Big Rock (embedded chisel)")));
  const mark = walkBack(gd, [4053], "agent");
  assert.equal(mark[0].t, gd.transition(1617, 5446));
  assert.ok(mark.some(s => s.t.newTarget === 5446));
  const wheel = page("Wooden Wheel");
  assert.match(wheel.steps.at(-1)!, /Flint-tipped Bow Drill on Wooden Disk: it becomes Wooden Wheel/);
  assert.deepEqual(page("Wooden Wheel", "client").steps, []);
  assert.ok(page("Hand Cart").steps.includes(wheel.steps.at(-1)!));
});

test("water and iron sources must be worked down before the next upgrade", () => {
  for (const [s, target] of [[662,664],[663,665],[3962,3953],[3961,3944]]) {
    const flow = walkBack(gd, [target], "agent")[0].fill!;
    assert.equal(flow.length, gd.get(s)!.numUses);
    assert.equal(flow[0].target, s);
    for (const [i, t] of flow.entries()) {
      assert.equal(t, gd.transition(t.actor, i ? flow[i - 1].newTarget : s));
    }
    assert.equal(flow.at(-1)!.newTarget, target);
    const last = page(gd.name(target)).steps.at(-1)!;
    assert.match(last, /until it becomes/);
    assert.doesNotMatch(last, /five|5 draws/i);
  }
  for (const id of [3958,3959,3960]) {
    const turns = walkBack(gd,[id],"agent")[0].fill!;
    assert.equal(gd.base(turns.at(-1)!.newTarget), id);
    assert.ok(turns.every(t => t === gd.transition(t.actor, t.target)));
    assert.match(page(gd.name(id)).steps.at(-1)!, /Steel Mining Pick/);
  }
  assert.match(page("Iron Mine").steps.join("\n"), /Steel Mining Pick on Shallow Iron Pit.*Deep Pit with Ore/);
});

test("water can be poured ten times without building a deep well", t => {
  const pageText = () => page("Full Bucket of Water").steps.at(-1)!;
  assert.match(pageText(), /Bowl of Water or Full Water Pouch.*10 times.*Deep Well/);
  assert.match(page("Partial Bucket of Water").steps.at(-1)!, /9 times/);
  const flow = walkBack(gd, [660], "agent")[0].fill!;
  assert.equal(flow.length, 10);
  assert.equal(flow[0].target, 659);
  assert.equal(flow.at(-1)!.newTarget, 660);
  const lookup = gd.transition.bind(gd);
  t.mock.method(gd, "transition", (a: number, b: number) => b === flow[4].target ? undefined : lookup(a, b));
  assert.doesNotMatch(pageText(), /10 times/);
});

test("finished servings are reachable even when their containers are deeper", () => {
  const taco = page("Bean Taco").steps;
  assert.match(taco.at(-3)!, /Bowl of Cooked Beans on Stack of Corn Tortillas/);
  assert.match(taco.at(-2)!, /Wait/);
  assert.match(taco.at(-1)!, /bare hands on Stack of Bean Tacos: you get Bean Taco/);
  for (const kind of ["Whole", "Skim"]) {
    const title = "Glass of " + kind + " Milk";
    assert.ok(page(title).steps.at(-1)!.includes(kind + " Milk Bottle on Empty Wine Glass"));
    assert.deepEqual(page(title, "client").steps, []);
  }
});

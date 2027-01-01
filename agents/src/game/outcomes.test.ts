import assert from "node:assert/strict";
import { test } from "node:test";
import { decayTimer } from "../agent/observe.ts";
import { GameData } from "./gameData.ts";
import { outcomeProducer, outcomeText } from "./outcomes.ts";
import { firstStepFirst, search, walkBack } from "./search.ts";

const gd = new GameData();

test("each native probability set shows its actual odds in countdowns and excludes the category from agent search", () => {
  const cases: [number, number, string][] = [
    [2101, 2095, "2.5% Fishing Pole without Hook, 15% Fishing Pole, 60% Baited Fishing Pole, 15% Fishing Pole with Char, 7.5% Fishing Pole with Old Boot"],
    [2810, 2811, "75% Net, 20% Net of Shrimp, 5% Holey Net"],
    [1195, 3221, "80% Ripe Squash Plant, 20% Ripe Pumpkin Plant"],
    [3232, 3233, "20% Ripe Squash Plant, 80% Ripe Pumpkin Plant"],
    [2303, 2328, "80% Dry Oil Drilling Rig, 20% Gushing Oil Rig"],
    [2331, 2328, "80% Dry Oil Drilling Rig, 20% Gushing Oil Rig"],
  ];
  for (const [id, category, odds] of cases) {
    const t = gd.transition(-1, id)!;
    assert.equal(t.newTarget, category);
    const result = "random result (" + odds + ")";
    assert.equal(outcomeText(gd, t), result);
    assert.equal(search(gd, gd.name(category)).kind, "none");
    assert.equal(search(gd, gd.name(category), "client").kind, category === 3233 ? "unmakeable" : "steps");
    const clock = { cycleMs: 1000, timeScale: 1 };
    for (const exact of [true, false]) for (const detailed of [true, false]) {
      for (const now of [0, t.autoDecaySeconds * 1000 - 500])
        assert.ok(decayTimer(gd, id, { t: 0, exact }, now, clock, detailed)?.includes(result));
    }
  }
});

test("all seven previously unreachable foods and oil products retain real, ordered timer edges", () => {
  for (const [goal, timer, product] of [
    [1251,1195,1196], [2106,2101,2097], [2823,2810,2812], [3370,1195,3220],
    [3375,1195,3220], [4325,2810,2812], [4328,2810,2812], [4528,2303,2306], [2334,2303,2306], [2343,2303,2306],
  ]) {
    const title = gd.name(goal);
    assert.equal(search(gd, title, "client").kind, "unmakeable", title);
    const result = search(gd, title);
    assert.equal(result.kind, "steps", title);
    assert.ok(result.goals.includes(goal));
    const t = gd.transition(-1, timer)!;
    assert.ok(result.steps.some(line => line.includes(outcomeText(gd, t)!)));
    assert.doesNotMatch(result.steps.join("\n"), /Perhaps |@ |Blocker Remover/);
    const path = firstStepFirst(gd, walkBack(gd, [goal], "agent"));
    const at = path.findIndex(c => c.makes === product && c.t === t);
    assert.ok(at >= 0 && path.findIndex(c => c.t.actor === product || c.t.target === product) > at, title);
    for (const c of path.filter(c => outcomeProducer(gd, c.makes)))
      assert.equal(c.t, gd.transition(c.t.actor, c.t.target));
  }
  assert.deepEqual(walkBack(gd, [2106], "agent").find(c => c.makes === 410)?.fill?.map(t => t.actor), Array(9).fill(292));
});

test("removing the cast timer blocks the catch and downstream recipes", () => {
  const missing = Object.create(gd) as GameData;
  missing.transition = (a, b) => a === -1 && b === 2101 ? undefined : gd.transition(a, b);
  assert.equal(search(missing, "Cooked Fish").kind, "unmakeable");
  assert.equal(search(missing, "Cooked Shrimp").kind, "steps");
});

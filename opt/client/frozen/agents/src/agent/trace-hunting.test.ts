import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { recallTopic, resultText } from "./traceview.ts";
import { traceRig } from "./trace-rig.ts";
import { traceStall } from "./trace-stall.ts";

const gd = new GameData();
const id = (name: string) => gd.idByName(name)!;
const context = () => {
  const r = traceRig({ gd, decisions: [], players: [{ id: 1, age: 20, x: 0, y: 0, female: true, held: 0 }],
    over: { traceRecipeOnly: true, traceCraftingHelp: true, traceWorkingMemory: true } });
  return r.A.recallCtx(r.A.viewCtx(r.game.world));
};

function steps(title: string) {
  const r = search(gd, title);
  assert.equal(r.kind, "steps", title);
  return r.steps;
}
function use(actor: number, target: number) {
  const t = gd.transition(actor, target)!;
  assert.ok(t);
  const raw = `use: tile (1,1) ${gd.name(target)} -> ${gd.name(t.newTarget)}; holding ${gd.name(actor)} -> ${gd.name(t.newActor)}`;
  return resultText("use", raw);
}

test("a snare left without bait has no clock and bare hands remove it, rather than checking it", () => {
  const snare = id("Snare");
  for (const hole of ["Rabbit Hole", "Rabbit Family Hole"]) {
    const open = [...gd.objects.values()].find(o => o.name.startsWith(hole + "#out"))!.id;
    const trap = gd.transition(snare, open)!.newTarget;
    const label = "Snared " + hole + " (unbaited)";
    assert.equal(gd.name(trap), label);
    assert.equal(gd.transition(-1, trap), undefined);
    const set = use(snare, open), remove = use(0, trap);
    assert.equal(set, `You set the Snare on the ${hole}. It is now a ${label}.`);
    assert.equal(remove, `You removed the Snare from the ${label}. It is now a ${hole} (rabbit hiding).`);
    assert.ok(steps(label).at(-1)!.includes("the Snare is set"));
    const baited = "Baited Snared " + hole;
    assert.equal(gd.name(gd.transition(id("Flat Rock with Rabbit Bait"), trap)!.newTarget), baited);
    assert.equal(steps(baited).at(-1), `- Flat Rock with Rabbit Bait on ${label}: it becomes ${baited}`);
    const ctx = context();
    const reply = recallTopic(label, ctx, 20, (title, lines) => {
      assert.equal(title, label);
      assert.ok(lines.every(line => !line.includes("See also")));
      return false;
    });
    assert.ok(reply.includes("See also " + baited + "."), reply);
  }
});

test("the reformatted reversible snare actions still count as a loop", () => {
  const set = use(id("Snare"), 173);
  const remove = use(0, 163);
  const lap = [set,remove].map(world => ({name:"use",world,args:{},snap:null,thought:""}));
  assert.equal(traceStall([...lap, ...lap], ""), 2);
});

test("explicit hunting subjects include bait and recovery pages without selecting a recipe", () => {
  const ctx = context();
  const lookup = (q: string) => recallTopic(q, ctx, 20, () => assert.fail(q));
  for (const q of ["rabbit hunting", "trapping rabbits", "snare rabbit", "rabbit trap"])
    assert.match(lookup(q), /Baited Snared Rabbit Hole, Baited Snared Rabbit Family Hole/);
  assert.match(lookup("hunt turkey"), /Shot Turkey \(arrow embedded\).*Plucked Turkey/);
  assert.match(lookup("remove arrow from turkey"), /Shot Turkey \(arrow removed\)/);
  assert.match(lookup("Turkey"), /found in the wild.*\nSee also Shot Turkey \(arrow embedded\).*Cooked Turkey/s);
  assert.doesNotMatch(lookup("where is turkey"), /See also|Plucked Turkey/);
  const rabbit = steps("Cooked Rabbit").join("\n");
  assert.match(rabbit, /Snared Rabbit \(alive\) turns into Snared Rabbit \(dead\)/);
  assert.match(rabbit, /bare hands on Snared Rabbit \(dead\): you get Dead Rabbit/);
  assert.match(rabbit, /Skewer on Skinned Rabbit \(fur removed\)/);
  assert.doesNotMatch(rabbit, /^- (.+) turns into \1 by itself$/m);
});

test("the shot kills the turkey, the recovered arrow changes its state, feathers are optional", () => {
  const shot = gd.transition(id("Bow and Arrow"), id("Turkey"))!.newTarget;
  const arrow = gd.transition(0, shot)!;
  const flint = id("Flint Chip");
  assert.equal(gd.name(arrow.newActor), "Arrow");
  assert.equal(gd.transition(-1, arrow.newActor)?.newTarget, id("Arrow")); // briefly flagged as just pulled
  assert.equal(gd.name(shot), "Shot Turkey (arrow embedded)");
  assert.equal(gd.name(arrow.newTarget), "Shot Turkey (arrow removed)");
  assert.match(use(0, shot), /Arrow from the Shot Turkey \(arrow embedded\). It is now a Shot Turkey \(arrow removed\)/);
  assert.equal(gd.transition(flint, shot), undefined);
  assert.deepEqual(steps("Shot Turkey"), steps(gd.name(shot)));
  const prep = steps("Plucked Turkey");
  assert.match(prep.at(-2)!, /bare hands on Shot Turkey \(arrow embedded\): you get Arrow, it becomes Shot Turkey \(arrow removed\)/);
  assert.equal(prep.at(-1), "- Flint Chip on Shot Turkey (arrow removed): it becomes Plucked Turkey");
  let carcass = arrow.newTarget;
  const feathers = gd.get(carcass)!.numUses;
  assert.equal(feathers, 18);
  for (let i = 0; i <= feathers; ++i) {
    assert.equal(gd.transition(flint, carcass)?.newTarget, id("Plucked Turkey"));
    if (i === feathers) break;
    if (i) {
      assert.equal(gd.name(carcass), `Shot Turkey (${feathers - i}/18 feathers left)`);
      assert.deepEqual(steps(gd.name(carcass)), steps(gd.name(arrow.newTarget)));
    }
    carcass = gd.transition(0, carcass)!.newTarget;
  }
  assert.equal(gd.name(carcass), "Shot Turkey (no feathers)");
  assert.match(recallTopic(gd.name(carcass), context(), 20), /dead turkey.*See also Plucked Turkey/s);
});

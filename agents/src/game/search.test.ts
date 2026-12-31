// The client's hint search ("/fire" in chat -> "MAKING: FIRE"), against the real game data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "./gameData.ts";
import { firstStepFirst, matchObjects, repeatsIngredient, search, searchSection, searchSummary, stepLine, walkBack, SEARCH_SHOWN } from "./search.ts";

const gd = new GameData();
const id = (n: string) => gd.idByName(n)!;

test("a lookup can hide repeated production when separate steps consume the same part", () => {
  const needsCopies = (name: string) => repeatsIngredient(gd, walkBack(gd, [id(name)], "agent"));
  assert.equal(needsCopies("Ember Shaft"), true); // one shaft is shortened, another is used directly
  assert.equal(needsCopies("Adobe Oven"), true); // Adobe is used as both target and actor
  assert.equal(needsCopies("Fire"), true);
  assert.equal(needsCopies("Fire Bow Drill"), false); // multiple uses of the same intact Sharp Stone
  assert.equal(needsCopies("Stone Hatchet"), false); // intact until its final use
  assert.equal(needsCopies("Rope"), false); // explicit "another" within one step
  assert.equal(needsCopies("Pile of Clay"), false); // already counted in a fill
});

test("fire: steps first step first, each step's ingredients found in the wild or made by an earlier step", () => {
  const r = search(gd, "fire");
  assert.equal(r.kind, "steps");
  if (r.kind !== "steps") return;
  assert.deepEqual(r.goals.map((g) => gd.name(g)), ["Fire"]);
  assert.match(searchSummary(gd, r), /^MAKING FIRE: \d+ steps \(see SEARCH\)$/);
  assert.match(r.steps.at(-1)!, /: .*it becomes Fire$/);
  assert.ok(r.steps.includes("- Sharp Stone on Straight Branch: it becomes Long Straight Shaft"), r.steps.join("\n"));
  assert.ok(r.steps.includes("- bare hands on Milkweed: you get Milkweed Stalk, it becomes Milkweed Debris"));
  assert.ok(r.steps.includes("- Smoldering Tinder turns into Burning Tinder by itself"));
  assert.ok(r.steps.includes("- Milkweed Stalk on another Milkweed Stalk: it becomes Thread"));
  // dependency order: by depth of what each step makes
  const chosen = walkBack(gd, r.goals);
  // a step makes its newActor and its newTarget (one step can serve two frontier objects, as in the client)
  const made = new Map(chosen.flatMap((c) => [[c.t.newActor, c], [c.t.newTarget, c]] as const).filter(([x]) => x > 0));
  const at = (c: { t: Parameters<typeof stepLine>[1] }) => r.steps.indexOf(stepLine(gd, c.t));
  for (const c of chosen)
    for (const ing of [c.t.actor, c.t.target]) {
      const dep = made.get(ing);
      if (dep === c) continue; // a tool it keeps (Stone on Big Hard Rock)
      if (dep) assert.ok(at(dep) < at(c), `${stepLine(gd, dep.t)} before ${stepLine(gd, c.t)}`);
      else if (ing > 0) assert.equal(gd.depth(ing), 0, `${gd.name(ing)} is natural`);
    }
  // no notes, no use counts, no coordinates or "in view"
  for (const s of r.steps) assert.doesNotMatch(s, /#|\d+\/\d+ left|\(-?\d+, ?-?\d+\)|in view/, s);
});

test("the walk mirrors the client: no last-use or dummy transitions, ingredients shallower than the product", () => {
  for (const q of ["fire", "Reed Skirt", "basket", "knife", "berry"]) {
    const goals = matchObjects(gd, q);
    for (const { t, makes } of walkBack(gd, goals)) {
      assert.ok(!t.lastUseActor && !t.lastUseTarget, q);
      for (const x of [t.actor, t.target]) if (x > 0) assert.ok(!gd.get(x)!.parent, `${q}: ${gd.name(x)} is a dummy`);
      assert.ok(t.newActor === makes || t.newTarget === makes);
      if (t.actor > 0) assert.ok(gd.depth(t.actor) < gd.depth(makes));
      if (t.target > 0) assert.ok(gd.depth(t.target) < gd.depth(makes));
    }
  }
});

test("generic debris keeps the client recipe while the displayed stages can be looked up", () => {
  assert.deepEqual(search(gd, "Milkweed Debris"), {
    kind: "steps", query: "Milkweed Debris", goals: [53],
    steps: ["- bare hands on Milkweed: you get Milkweed Stalk, it becomes Milkweed Debris"],
  });
  for (const id of [54, 55]) {
    const label = gd.name(id);
    for (const query of [label, label.replace(/[()]/g, "")]) {
      const r = search(gd, query);
      assert.equal(r.kind, "steps");
      assert.deepEqual(r.goals, [id]);
      assert.ok(r.steps.at(-1)?.endsWith("it becomes " + label));
    }
  }
  assert.equal(search(gd, "Milkweed Debris (with seeds)").kind, "none");
  const seeds = search(gd, "Milkweed Seed");
  assert.equal(seeds.kind, "steps");
  assert.equal(seeds.steps.at(-1), "- bare hands on Milkweed Debris (with pods): you get Milkweed Seed");
});

test("matching: whole words, case-insensitive; the shallowest matches; an exact full name wins", () => {
  // "skirt": of the whole-word matches only the shallowest (findObjectsMatchingWords), here just the Reed Skirt
  const skirt = search(gd, "skirt");
  assert.equal(skirt.kind, "steps");
  assert.equal(searchSummary(gd, skirt), `MAKING SKIRT (Reed Skirt): ${(skirt as { steps: string[] }).steps.length} steps (see SEARCH)`);
  const reed = search(gd, "reed  SKIRT");
  assert.equal(reed.kind, "steps");
  assert.match(searchSummary(gd, reed), /^MAKING REED SKIRT: \d+ steps/);
  assert.match((reed as { steps: string[] }).steps.at(-1)!, /it becomes Reed Skirt$/);
  // a whole word only: "kirt" is no word
  assert.equal(search(gd, "kirt").kind, "none");
  assert.equal(searchSummary(gd, search(gd, "clothes")), 'nothing is called "clothes"');
  // 2-9 different names: listed, no steps
  const hat = search(gd, "hat");
  assert.equal(hat.kind, "several");
  assert.match(searchSummary(gd, hat), /^"hat" matches: .*Straw Hat.*; search one by its full name$/);
  assert.equal(searchSection(hat), null);
  // 10 or more: too many, up to 12 names
  const tree = search(gd, "tree");
  assert.equal(tree.kind, "tooMany");
  assert.match(searchSummary(gd, tree), /^too many things match "tree" \(\d+\); for example: Juniper Tree, /);
  assert.ok((tree as { names: string[] }).names.length <= 12);
  // dummies are not searchable: one Wild Gooseberry Bush, not one per use count
  assert.deepEqual(matchObjects(gd, "Wild Gooseberry Bush"), [id("Wild Gooseberry Bush")]);
});

test("ember: the shallowest match (Ember Shaft), named in the summary", () => {
  const r = search(gd, "ember");
  assert.match(searchSummary(gd, r), /^MAKING EMBER \(Ember Shaft\): \d+ steps \(see SEARCH\)$/);
});

test("natural things and things nothing makes", () => {
  assert.equal(searchSummary(gd, search(gd, "Milkweed")), "MAKING MILKWEED: Milkweed is found in the wild; no steps");
  const never = [...gd.objects.values()].find((o) => !o.parent && !o.person && !o.name.startsWith("@") && !Number.isFinite(gd.depth(o.id)) && matchObjects(gd, o.name.split("#")[0]).length === 1)!;
  const q = never.name.split("#")[0].trim();
  const r = search(gd, q);
  assert.equal(r.kind, "unmakeable", q);
  assert.match(searchSummary(gd, r), /can't be made/);
});

test("the SEARCH section: at most 40 step lines, then how many more", () => {
  const r = search(gd, "knife");
  assert.equal(r.kind, "steps");
  const steps = (r as { steps: string[] }).steps;
  assert.ok(steps.length > SEARCH_SHOWN, `${steps.length}`);
  const s = searchSection(r)!;
  assert.equal(s.title, "MAKING KNIFE");
  assert.equal(s.lines.length, SEARCH_SHOWN + 1);
  assert.equal(s.lines.at(-1), `... and ${steps.length - SEARCH_SHOWN} more steps`);
  assert.deepEqual(s.lines.slice(0, SEARCH_SHOWN), steps.slice(0, SEARCH_SHOWN));
});

test("six real berry additions follow the fired bowl and precede the carrot recipe", () => {
  const full = id("Bowl of Gooseberries"), bowl = id("Clay Bowl"), berry = id("Gooseberry");
  const recipe = firstStepFirst(gd, walkBack(gd, [id("Bowl of Gooseberries and Carrot")], "agent"));
  const fills = recipe.filter((c) => c.fill);
  assert.equal(fills.length, 6);
  const fired = recipe.find((c) => c.t.newTarget === bowl && c.t.target !== bowl);
  assert.ok(fired && recipe.indexOf(fired) < recipe.indexOf(fills[0]));
  let target = bowl;
  for (const [i, { t }] of fills.entries()) {
    assert.equal(t, gd.transition(berry, target), `addition ${i + 1}`);
    assert.equal(t.newActor, 0);
    target = t.newTarget;
    if (i < 5) {
      assert.equal(gd.get(target)?.parent, full);
      assert.equal(gd.get(target)?.useIndex, i);
      assert.deepEqual(matchObjects(gd, gd.name(target)), []);
    }
  }
  assert.equal(target, full);
  assert.ok(recipe.findIndex(({ t }) => t.actor === full || t.target === full) > recipe.indexOf(fills[5]));
  assert.deepEqual(matchObjects(gd, "Bowl of Gooseberries"), [full]);
  const direct = search(gd, "Bowl of Gooseberries");
  assert.equal(direct.kind, "steps");
  assert.match(direct.steps.at(-1)!, /Gooseberry.*Clay Bowl.*5 more.*Bowl of Gooseberries/);
  const client = search(gd, "Bowl of Gooseberries", "client");
  assert.equal(client.kind, "steps");
  assert.deepEqual(client.steps, []);
  assert.equal(searchSection(client), null);
});

test("the capped display keeps one fill count and the final combination for each recipe", () => {
  for (const [query, item, count] of [
    ["Bowl of Gooseberries and Carrot", "Gooseberry", 6],
    ["Bowl of Cabbage Seeds", "Cabbage Seed", 5],
  ] as const) {
    const r = search(gd, query);
    assert.equal(r.kind, "steps");
    assert.ok(r.steps.length > SEARCH_SHOWN);
    const lines = searchSection(r)!.lines;
    assert.equal(lines.filter((l) => r.steps.includes(l)).length, SEARCH_SHOWN);
    assert.ok(lines.length > SEARCH_SHOWN);
    const fills = lines.filter((l) => l.includes(item) && l.includes("Clay Bowl"));
    assert.equal(fills.length, 1);
    assert.equal(walkBack(gd, r.goals, "agent").filter((c) => c.fill).length, count);
    assert.match(fills[0], new RegExp(`1/${count}\\b`));
    assert.match(fills[0], new RegExp(`\\b${count - 1} more\\b`));
    assert.ok(lines.includes(r.steps.at(-1)!));
    assert.ok(lines.indexOf(fills[0]) <= lines.indexOf(r.steps.at(-1)!));
    assert.doesNotMatch(lines.join("\n"), /\d+\/\d+ left/);
  }
});

test("a pile of clay starts with two pieces and takes four more", () => {
  const r = search(gd, "Pile of Clay");
  assert.equal(r.kind, "steps");
  assert.match(r.steps.at(-1)!, /Clay on another Clay.*4 more/i);
});

test("ordinary recipes still win, with a real water source in place of an unplayable ground use", () => {
  for (const q of ["Bowl of Popcorn", "Bowl of Dough", "Bowl of Water", "Wet Planted Carrots"]) {
    const agent = search(gd, q), client = search(gd, q, "client");
    assert.equal(agent.kind, "steps");
    assert.equal(client.kind, "steps");
    assert.ok(client.steps.includes("- Clay Bowl on the ground: you get Bowl of Water"));
    assert.deepEqual(agent, { ...client, steps: client.steps.map(line =>
      line.replace("Clay Bowl on the ground:", "Clay Bowl on Canada Goose Pond (with or without an egg):")) });
  }
});

test("do not prepare a pond just to fill a vessel, but keep the prerequisite for hunting the goose", () => {
  const egg = id("Canada Goose Pond with Egg"), bare = id("Canada Goose Pond");
  for (const [vessel, target] of [["Clay Bowl", "Bowl of Water"], ["Empty Water Pouch", "Full Water Pouch"]]) {
    for (const pond of [egg, bare]) assert.equal(gd.transition(id(vessel), pond)?.newActor, id(target));
    const path = walkBack(gd, [id(target)], "agent");
    assert.equal(path[0].t, gd.transition(id(vessel), egg));
    for (const topic of [target, "Wet Planted Wheat"]) {
      const page = search(gd, topic);
      assert.equal(page.kind, "steps");
      assert.ok(page.steps.some(s => s.includes("Canada Goose Pond (with or without an egg)")));
      assert.ok(page.steps.every(s => !s.includes("Cold Goose Egg")));
    }
  }
  assert.equal(gd.transition(id("Bow and Arrow"), egg), undefined);
  const hunt = search(gd, "Pond with Dead Goose");
  assert.equal(hunt.kind, "steps");
  assert.ok(hunt.steps.includes(stepLine(gd, gd.transition(0, egg)!)));
  assert.match(hunt.steps.at(-1)!, /Bow and Arrow on Canada Goose Pond:/);
});

test("the wild ingredient tie-breaker requires a working transition for the held item", (ctx) => {
  const lookup = gd.transition.bind(gd);
  const bowl = id("Clay Bowl"), pond = id("Canada Goose Pond with Egg");
  ctx.mock.method(gd, "transition", (a: number, b: number) => a === bowl && b === pond ? undefined : lookup(a, b));
  const water = search(gd, "Bowl of Water");
  assert.equal(water.kind, "steps");
  assert.ok(water.steps.includes(stepLine(gd, lookup(0, pond)!)));
  assert.match(water.steps.at(-1)!, /Clay Bowl on Canada Goose Pond: you get Bowl of Water/);
});

test("a missing middle transition invalidates the entire repeated fill", (ctx) => {
  const lookup = gd.transition.bind(gd);
  const berry = id("Gooseberry");
  const first = lookup(berry, id("Clay Bowl"))!.newTarget;
  const second = lookup(berry, first)!.newTarget;
  ctx.mock.method(gd, "transition", (a: number, b: number) => a === berry && b === second ? undefined : lookup(a, b));
  assert.deepEqual(search(gd, "Bowl of Gooseberries"), search(gd, "Bowl of Gooseberries", "client"));
});

test("an equal-depth pour supplies the missing soil and keeps the earlier vessel recipe", () => {
  const soil = id("Fertile Soil"), bowl = id("Bowl of Soil");
  const t = gd.groundUse(bowl)!;
  assert.equal(t.newTarget, soil);
  assert.equal(t.newActor, id("Clay Bowl"));
  assert.equal(gd.depth(bowl), gd.depth(soil));
  const row = search(gd, "Shallow Tilled Row");
  assert.equal(row.kind, "steps");
  const i = row.steps.indexOf(stepLine(gd, t));
  assert.ok(i > 0 && row.steps.slice(0, i).some(line => line.endsWith("you get Bowl of Soil")));
  assert.ok(row.steps.slice(i + 1).some(line => line.includes("Skewer on Fertile Soil:")));
  assert.equal(row.steps.filter(s => s === stepLine(gd,t)).length, 1);
  const client = search(gd, "Fertile Soil","client");
  assert.equal(client.kind, "steps");
  assert.deepEqual(client.steps, []);
  const noPour = Object.create(gd) as GameData;
  noPour.groundUse = i => i === bowl ? undefined : gd.groundUse(i);
  assert.equal(walkBack(noPour,[soil],"agent").length,0);
});

test("eating byproducts are named as such and do not appear as fake ground recipes", () => {
  const pouch = search(gd, "Full Water Pouch");
  assert.equal(pouch.kind, "steps");
  const k = pouch.steps.indexOf("- Eating Cooked Rabbit leaves Rabbit Bones in your hand");
  assert.ok(k > 0 && pouch.steps.slice(0,k).some(line => line.endsWith("it leaves Cooked Rabbit")));
  assert.ok(pouch.steps.slice(k+1).some(line=>line.includes("Rabbit Bones")));
  assert.ok(!pouch.steps.some(line=>line.includes("Cooked Rabbit on the ground")));
  const edible = search(gd, "Cooked Rabbit");
  assert.equal(edible.kind, "steps");
  const [food] = edible.goals;
  assert.ok(gd.isFood(food));
  assert.equal(gd.groundUse(food), undefined);
  assert.equal(gd.name(gd.transition(food, -1)!.newActor), "Rabbit Bones");
  const peel = search(gd, "Banana Peel");
  assert.equal(peel.kind,"steps");
  assert.equal(peel.steps.at(-1),"- Eating Banana leaves Banana Peel in your hand");
});

test("a generic tree lookup still finds the natural tree while a detailed visible label resolves exactly", () => {
  for (const q of ["Maple Tree","Maple Tree (with branch)"]) {
    const found = search(gd,q);
    assert.equal(found.kind,"steps");
    assert.deepEqual(found.goals.map(n=>gd.name(n)), ["Maple Tree (with branch)"]);
    assert.deepEqual(found.steps,[]);
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { decayTimer } from "./observe.ts";
import { PeopleView } from "./people.ts";
import { traceCraftingPanel } from "./trace-crafting.ts";
import { call, sleep, traceRig } from "./trace-rig.ts";
import { traceStall } from "./trace-stall.ts";
import { recallTopic, type RecallCtx } from "./traceview.ts";
import { realMs, turnClock } from "./turns.ts";

const gd = new GameData();
const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
const id = (name: string) => gd.idByName(name)!;
const me = { id: 1, age: 23, female: true, x: 0, y: 0, held: id("Leaf") };
const soon = "Ember Leaf in your hands becomes Leaf in less than 1 turn (about 0.4 game s).";

test("a new Ember Leaf retains its origin through drop and pickup, then the timer expires", async () => {
  let now = 1000;
  const game = new FakeGame(gd, 1, 1, () => now);
  game.addPlayer({ ...me });
  game.setTile(1, 0, id("Ember Shaft"));
  game.start();
  const w = game.world;
  const timer = (traceDecayInfo?: boolean) => traceCraftingPanel({ w, gd, pv: new PeopleView(w, gd), clock, traceDecayInfo }, null, []).timers;
  game.conn.send("USE 1 0");
  await sleep(6);
  assert.equal(timer(true), "Ember Leaf in your hands becomes Leaf in about 4 turns.");
  now += 6 * 330;
  game.conn.send("DROP 0 1 -1");
  await sleep(6);
  assert.equal(timer(true), "Ember Leaf at (0, 1) becomes Leaf in about 2 turns.");
  now += 3.6 * 330;
  game.conn.send("USE 0 1");
  await sleep(6);
  assert.equal(timer(true), soon);
  assert.equal(timer(), "Ember Leaf in your hands may become Leaf soon.");
  assert.equal(timer(false), timer());
  now += 132;
  assert.equal(timer(true), "");
});

test("upper bounds, sub-turn estimates and same loop exemptions as before", () => {
  const fail = { name: "use", args: { target: "Leaf" }, snap: null, thought: "", world: "Nothing happened: no such item." };
  const stall = (timer: string) => traceStall([fail, { ...fail, world: null }], fail.world + "\n" + timer);
  const label = (name: string, exact: boolean, ms: number, details = true) =>
    decayTimer(gd, id(name), { t: 0, exact }, ms, clock, details);
  assert.equal(label("Ember Leaf", false, 0), "becomes Leaf within 5 turns, possibly sooner");
  assert.equal(label("Ember Leaf", false, 3168), "becomes Leaf within 1 turn, possibly sooner");
  assert.equal(label("Ember Leaf", false, 2508), "becomes Leaf within 1 turn, possibly sooner");
  assert.equal(label("Ember Leaf", true, 2508), "becomes Leaf in 1 turn");
  assert.equal(label("Ember Leaf", true, 3299), "becomes Leaf in less than 1 turn (<0.1 game s)");
  assert.equal(label("Leaf", true, 39468), "gone in less than 1 turn (about 0.4 game s)");
  assert.equal(label("Ember Leaf", false, 3300), null);
  assert.equal(label("Sharp Stone", true, 0), null);
  assert.equal(label("Cooked Omelette", true, 2508), "becomes Burned Omelette (still on hot rock) in 1 turn");
  assert.equal(stall(soon), 0);
  for (const name of ["Ember Leaf", "Leaf"]) for (const exact of [true, false]) {
    const total = realMs(name === "Leaf" ? 120 : 10, clock);
    for (const left of [1, 132, 791, 792, 793, 1584, 3000]) {
      const draft = (on: boolean) => `${name} in your hands ${label(name, exact, total - left, on)}.`;
      assert.equal(stall(draft(true)), stall(draft(false)), draft(true));
    }
  }
});

test("ordinary lookups, think and switching tasks preserve the chosen recipe, menus and system", async () => {
  const lives = [];
  for (const traceDecayInfo of [false, true]) {
    const r = traceRig({
      gd, players: [{ ...me }], tiles: [[1, 0, "Ember Shaft"]],
      over: { traceCraftingHelp: true, traceMenuOnLook: true, traceWorkingMemory: true, traceDecayInfo, thinkTurns: 2,
        traceStrictReply: true, traceSingleSentence: true, traceThought: "required", traceHomeBase: true },
      decisions: [call("recall", { topic: "Fire" }, "Fire."), call("use", { x: 1, y: 0 }, "Use the leaf."),
        call("think", {}, "Pause."), call("recall", { topic: "Sharp Stone" }, "Sharp Stone."),
        call("recall", { topic: "clear recipe" }, "Close it."), call("look", {}, "Look.")],
      thinks: ['{"goal":"Continue."}'],
    });
    await r.until(() => r.calls.length >= 6);
    assert.ok(r.world(0).includes("possibly sooner") === traceDecayInfo);
    assert.doesNotMatch(r.world(0), /lifetimes|Possible uses nearby/);
    assert.equal(r.world(1).includes("Ember Leaf 4.2"), traceDecayInfo);
    assert.equal(r.world(1).includes("Smoldering Tinder 2.1"), traceDecayInfo);
    assert.ok(r.world(4).includes(traceDecayInfo ? "less than 1 turn" : "may become Leaf soon"));
    assert.doesNotMatch(r.world(4), /lifetimes/);
    assert.match(r.world(5), /You closed the Sharp Stone recipe/);
    assert.doesNotMatch(r.world(5), /lifetimes/);
    assert.match(r.thinkCalls[0].messages.at(-1)!.content, /Ember Leaf in your hands becomes Leaf/);
    lives.push({ system: r.calls[0].messages[0], menus: r.calls.slice(0, 6).map((_, i) => r.world(i).split("\n").filter(x => /^Use |^Drop |^Possible uses/.test(x))),
      books: r.agent.trace!.turns.map(t => t.recipe) });
  }
  assert.deepEqual(lives[1], lives[0]);
});

test("other chosen crafts use only printed names and respect the current turn length", () => {
  const game = new FakeGame(gd);
  game.addPlayer({ ...me });
  game.start();
  const w = game.world;
  const c: RecallCtx = { w, gd, pv: new PeopleView(w, gd), clock, traceDecayInfo: true,
    kept: [], learned: [], goal: null, years: "", places: {}, people: {}, held: [], lookups: {} };
  for (const topic of ["Fire", "Clay Bowl", "Hot Steel Ingot", "Wet Planted Wheat", "Pile of Shucked Corn"]) {
    const before = recallTopic(topic, { ...c, traceDecayInfo: false }, 23, () => false);
    const text = recallTopic(topic, c, 23, () => false);
    assert.ok(text.startsWith(before + "\n"));
    const extra = text.slice(before.length + 1);
    assert.ok(extra.length <= 240 && !extra.includes("\n"));
    if (topic === "Clay Bowl") assert.match(extra, /Firing Adobe Kiln 12\.5/);
    else assert.ok(extra.includes(topic + " "));
    for (const [, name] of extra.matchAll(/(?:\: |, )([^,]+?) <?\d+(?:\.\d)?/g)) assert.ok(before.includes(name), name);
  }
  c.clock = turnClock({ turnClock: true, turnGameS: 5, timeScale: 1.7 });
  assert.match(recallTopic("Fire", c, 23, () => false), /Ember Leaf 2,/);
  assert.doesNotMatch(recallTopic("Snared Rabbit Hole", c, 23, () => false), /Snared Rabbit Hole \d/);
  assert.doesNotMatch(recallTopic("where is Fire", c, 23, () => false), /lifetimes/);
  assert.doesNotMatch(recallTopic("Sharp Stone", c, 23, () => false), /lifetimes/);
});

test("optional, validated with trace crafting and reads the active game data", () => {
  const check = (env: Record<string, string>) => spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { config } from "./src/config.ts";
    import { GameData } from "./src/game/gameData.ts";
    import { traceRig, call } from "./src/agent/trace-rig.ts";
    const r = traceRig({gd:new GameData(), players:[{id:1,x:0,y:0,age:22,female:true,held:0}],
      over:{traceDecayInfo:config.traceDecayInfo,traceCraftingHelp:true}, decisions:[call("recall",{topic:"Fire"}),call("look")]});
    await r.until(()=>r.calls.length>=2);
    console.log(config.traceDecayInfo, /Ember Shaft 6\\.7/.test(r.world(1)));
  `], { cwd: new URL("../../", import.meta.url), encoding: "utf8", env: {
    TMPDIR: process.env.TMPDIR, TSX_DISABLE_CACHE: "1", OHOL_NO_DOTENV: "1", TRACE_FORMAT: "1",
    PERSON_NAMES: "1", EXCLUSIVE_ACTIONS: "1", ACTION_LIST: "0", TRACE_CRAFTING_HELP: "1",
    OHOL_SETTING_mtsEmberShaftSeconds: "16", ...env,
  } });
  assert.equal(check({}).stdout.trim(), "false false");
  assert.equal(check({ TRACE_DECAY_INFO: "1" }).stdout.trim(), "true true");
  assert.match(check({ TRACE_DECAY_INFO: "1", TRACE_CRAFTING_HELP: "0" }).stderr, /TRACE_DECAY_INFO=1 requires/);
  assert.match(check({ TRACE_DECAY_INFO: "yes" }).stderr, /TRACE_DECAY_INFO must be 0 or 1/);
});

test("the optional recipe-only lookup includes short-lived early ingredients and flags incomplete lists", () => {
  const heading = "These items change after these many turns, approximately: ";
  const legacy = "Usual lifetimes from creation (approx. turns): ";
  const game = new FakeGame(gd);
  game.addPlayer({ ...me });
  game.start();
  const w = game.world;
  const c: RecallCtx = { w, gd, pv: new PeopleView(w, gd), clock, traceDecayInfo: true, traceRecipeOnly: true,
    kept: [], learned: [], goal: null, years: "", places: {}, people: {}, held: [], lookups: {} };
  const lookup = (topic: string, ctx = c) => {
    let page: string[] | undefined;
    const text = recallTopic(topic, ctx, 23, (_, steps) => { page = steps; return false; });
    const footer = text.split("\n").find(t => t.startsWith(heading) || t.startsWith(legacy));
    assert.ok(page);
    assert.doesNotMatch(page.join("\n"), /lifetimes from creation|These items change/);
    if (footer) {
      assert.ok(footer.startsWith(ctx.traceRecipeOnly ? heading : legacy));
      assert.ok(footer.length <= (ctx.traceRecipeOnly ? 300 : 240));
    }
    return { footer, page };
  };
  for (const q of ["Wet Planted Wheat", "Carrot Row", "Bowl of Water"]) {
    const { footer, page } = lookup(q);
    assert.ok(footer!.endsWith("."));
    for (const item of ["Leaf 50", "Juniper Tinder 50", "Ember Shaft ", "Ember Leaf 4.2"]) {
      assert.ok(footer!.split(": ")[1].split(", ").some(s => s.startsWith(item)), item);
    }
    const old = lookup(q, { ...c, traceRecipeOnly: false }).footer!;
    assert.doesNotMatch(old, /Ember Shaft /);
    if (q === "Bowl of Water") assert.match(old, /Juniper Tinder 50/);
    else assert.doesNotMatch(old, /Juniper Tinder 50/);
    assert.deepEqual(lookup(q, { ...c, traceDecayInfo: false }), { footer: undefined, page });
  }
  const long = lookup("Loom");
  assert.match(long.footer!, /\d …$/);
  assert.ok(long.footer!.slice(heading.length, -2).length <= 240);
  const oldFire = lookup("Fire", { ...c, traceRecipeOnly: false }).footer!;
  assert.equal(lookup("Fire").footer, oldFire.replace(legacy, heading));
});

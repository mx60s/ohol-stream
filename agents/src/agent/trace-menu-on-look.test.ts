import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { cutWindow, readTrace } from "./trace.ts";
import { call, traceRig } from "./trace-rig.ts";

const gd = new GameData();
const menu = "Possible uses nearby:\nUse Sharp Stone on Straight Branch at (1, 0): it becomes Long Straight Shaft.\n";
const timer = /Fire at \(2, 0\) becomes Hot Coals within \d+ turns\./;

function life(traceMenuOnLook?: boolean, decisions: string[] = []) {
  return traceRig({
    gd, players: [{ id: 1, age: 23, x: 0, y: 0, female: true, held: gd.idByName("Sharp Stone")! }],
    tiles: [[1, 0, "Straight Branch"], [2, 0, "Fire"]],
    over: { traceCraftingHelp: true, traceMenuOnLook, traceWorkingMemory: true, thinkTurns: 2 },
    decisions, thinks: ['{"goal":"Find water."}'],
  });
}

test("on-demand crafting removes only the menu, with no automatic look on birth, failure or retry", () => {
  function sample(enabled?: boolean) {
    const r = life(enabled);
    const draft = () => r.A.traceDraft(r.game.world, [], null);
    const first = draft();
    r.A.traceCommit(first, { name: "look", args: {}, thought: "" });
    const tr = r.agent.trace!;
    tr.results = ["Your last action was interrupted."];
    const failed = draft();
    tr.results = ["You looked around."];
    const look = draft();
    assert.equal(draft().text, look.text); // pending until the model answers
    tr.results = ["You are at (9, 9).\nPeople: nobody.\nClose by: nothing."];
    assert.equal(draft().text, look.text); // older pending look, refreshed at delivery
    return { opening: first.text, openingSnap: first.snap, failed: failed.text, look: look.text, lookSnap: look.snap };
  }
  const original = sample();
  assert.deepEqual(sample(false), original);
  const changed = sample(true);
  for (const key of ["opening", "openingSnap", "failed", "look", "lookSnap"] as const) {
    assert.ok(original[key].includes(menu), key);
    assert.match(changed[key], timer);
    assert.equal(changed[key], key === "look" ? original[key] : original[key].replace(menu, ""), key);
  }
});

test("answered look stays in history and leaves timers and the book at a cut, without a new menu in think", async () => {
  const r = life(true, [call("recall", { topic: "Rope" }), call("look"), call("think"),
    call("wait", { turns: 1 }), call("wait", { turns: 1 })]);
  await r.until(() => r.calls.length >= 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(r.world(i).includes("Possible uses nearby:"), i === 2);
    assert.match(r.world(i), timer);
  }
  assert.match(r.world(1), /keep this recipe open/);
  assert.ok(r.world(2).includes(menu));
  const thinking = r.thinkCalls[0].messages;
  assert.match(thinking.at(-1)!.content, timer);
  assert.doesNotMatch(thinking.at(-1)!.content, /Possible uses nearby/);
  for (const history of [thinking, r.calls[4].messages]) {
    assert.equal(history.filter(m => m.content.includes(menu)).length, 1);
  }
  const tr = readTrace(JSON.parse(JSON.stringify(r.agent.trace)))!;
  assert.ok(tr.turns[1].world?.includes(menu));
  assert.doesNotMatch(tr.turns[1].snap!, /Possible uses nearby/);
  const keep = tr.turns.filter(t => t.world != null).length - 2;
  assert.equal(cutWindow(tr, { max: keep, keep, years: "" }), 2);
  assert.match(tr.opening!, timer);
  assert.ok(tr.opening!.includes(tr.recipe!.steps.join("\n")));
  assert.doesNotMatch(tr.opening!, /Possible uses nearby/);
});

test("TRACE_MENU_ON_LOOK defaults off and requires enabled trace crafting", () => {
  const url = new URL("../config.ts", import.meta.url);
  const check = (over: Record<string, string>) => spawnSync(process.execPath, [
    "--import", "tsx", "--input-type=module", "-e",
    `import { config } from "${url}"; console.log(config.traceMenuOnLook)`,
  ], { cwd: new URL("../../", import.meta.url), encoding: "utf8", env: {
    TMPDIR: process.env.TMPDIR, TSX_DISABLE_CACHE: "1", OHOL_NO_DOTENV: "1", TRACE_FORMAT: "1",
    PERSON_NAMES: "1", EXCLUSIVE_ACTIONS: "1", ACTION_LIST: "0", TRACE_CRAFTING_HELP: "1", ...over,
  } });
  assert.equal(check({}).stdout.trim(), "false");
  assert.equal(check({ TRACE_MENU_ON_LOOK: "0" }).stdout.trim(), "false");
  assert.equal(check({ TRACE_MENU_ON_LOOK: "1" }).stdout.trim(), "true");
  assert.match(check({ TRACE_MENU_ON_LOOK: "yes" }).stderr, /TRACE_MENU_ON_LOOK must be 0 or 1/);
  assert.match(check({ TRACE_MENU_ON_LOOK: "1", TRACE_CRAFTING_HELP: "0" }).stderr, /TRACE_MENU_ON_LOOK=1 requires/);
});

test("ordinary menus are a strict subset of the original, including only a direct step the player read", async () => {
  const decisions = [call("recall", { topic: "Fire" }), call("look"), call("recall", { topic: "clear recipe" }), call("look")];
  const r = traceRig({
    gd, players: [{ id: 1, age: 23, x: 0, y: 0, female: true, held: gd.idByName("Sharp Stone")! }],
    tiles: [[1, 0, "Straight Branch"], [2, 0, "Flint"]],
    over: { traceCraftingHelp: true, traceMenuOnLook: true, traceWorkingMemory: true }, decisions,
  });
  await r.until(() => r.calls.length >= 4);
  const direct = "Use Sharp Stone on Straight Branch at (1, 0): it becomes Long Straight Shaft.";
  assert.doesNotMatch(r.world(0), /Possible uses nearby:/);
  assert.ok(r.world(1).includes(direct));
  assert.doesNotMatch(r.world(1), /Use Sharp Stone on Flint at/);
  assert.ok(r.world(2).includes(direct));
  assert.match(r.world(2), /Use Sharp Stone on Flint at/);
  assert.doesNotMatch(r.world(3), /Possible uses nearby:/);
});

test("an unrelated tool conversion is available on request and never blocked", async () => {
  const r = traceRig({
    gd, players: [{ id: 1, age: 23, x: 0, y: 0, female: true, held: gd.idByName("Flint Chip")! }],
    tiles: [[1, 0, "Bow Drill Bow"]], over: { traceCraftingHelp: true, traceMenuOnLook: true, traceWorkingMemory: true },
    decisions: [call("recall", { topic: "Fire" }), call("look"), call("use", { x: 1, y: 0 }), call("look")],
  });
  await r.until(() => r.calls.length >= 4);
  assert.doesNotMatch(r.world(1), /Use Flint Chip on Bow Drill Bow at/);
  assert.match(r.world(2), /Use Flint Chip on Bow Drill Bow at/);
  assert.match(r.world(3), /Small Curved Shaft with Rope/);
});

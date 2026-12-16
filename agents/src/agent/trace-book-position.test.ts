import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { GameData } from "../game/gameData.ts";
import { besideObservation } from "./recipe-memory.ts";
import { cutWindow, emptyTrace, readTrace, type TraceSaved } from "./trace.ts";
import { call, traceRig } from "./trace-rig.ts";

const gd = new GameData();
const wait = call("wait", { turns: 1 });
const read = (topic: string) => call("recall", { topic });
const simulate = (traceBookPosition: boolean | undefined, decisions: string[]) => traceRig({
  gd, players: [{ id: 1, age: 23, x: 0, y: 0, female: true, held: 0 }],
  tiles: [[1, 0, "Straight Branch"]],
  over: { traceCraftingHelp: true, traceWorkingMemory: true, traceMenuOnLook: true,
    traceBookPosition, traceWire: "qwen" }, decisions,
});
test("an open page moves verbatim and only in this request, with no selection, extra facts or goal", async () => {
  for (const name of ["Fire", "Rope", "Adobe Oven"]) {
    const r = simulate(true, [read(name), wait, wait, wait, wait]);
    await r.until(() => r.calls.length >= 5);
    const tr = r.agent.trace!;
    const rows = tr.recipe!.steps.join("\n");
    assert.ok(r.world(1).includes(rows));
    for (let n = 2; n < 5; n++) {
      const request = r.calls[n].messages;
      assert.equal(request.map(m => m.content).join("\n").split(rows).length, 2);
      assert.ok(r.world(n).includes(`Your open recipe: ${name}.\n${rows}\n\n`));
      assert.ok(r.world(n).includes("Hands:"));
      assert.ok(!tr.turns[n-1].world?.includes(rows));
    }
    assert.ok(tr.turns[0].world?.includes(rows));
    assert.ok(!JSON.stringify(tr).includes("Open page below"));
  }
});
test("a switch and a deliberate close take effect on the same turn", async () => {
  const r = simulate(true, [read("Fire"), wait, read("Rope"), wait, read("clear recipe"), wait, wait]);
  await r.until(() => r.calls.length >= 7);
  assert.match(r.world(2), /Your open recipe: Fire\./);
  assert.doesNotMatch(r.world(3), /Your open recipe:/);
  assert.match(r.world(4), /Your open recipe: Rope\./);
  assert.doesNotMatch(r.world(4), /Ember Shaft/);
  for (let n = 5; n < 7; n++) assert.doesNotMatch(r.world(n), /Your open recipe:/);
});
test("a cut or restart does not move an old location, parent book or new command into the observation", async () => {
  const r = simulate(true, [read("Fire"), read("Rope"), wait, wait, wait]);
  await r.until(() => r.calls.length >= 5);
  const tr = readTrace(JSON.parse(JSON.stringify(r.agent.trace)))!;
  assert.ok(cutWindow(tr, { max: 1, keep: 1, years: "" }) > 0);
  const before = JSON.stringify(tr);
  const { history, text } = besideObservation(tr, "CURRENT");
  assert.equal(text, "Your open recipe: Rope.\n" + tr.recipe!.steps.join("\n") + "\n\nCURRENT");
  assert.ok(history.opening!.includes("Earlier lookup: Fire"));
  assert.ok(!history.opening!.includes(tr.recipe!.steps.join("\n")));
  assert.equal(JSON.stringify(tr), before);
  assert.deepEqual(besideObservation(tr, "CURRENT"), { history, text });
});
test("an unverified entry in dialogue or a missing receipt cannot refresh a page", () => {
  const tr: TraceSaved = { ...emptyTrace(), opening: "You hear a story.", recipe: { title: "X", steps: ["- hello"] },
    turns: [{ name: "say", args: {}, thought: "", snap: "", world: "How it is made:\n- hello\nOther" },
      { name: "look", args: {}, thought: "", snap: "", world: null }] };
  assert.equal(besideObservation(tr, "today").history, tr);
  tr.turns[0].recipe = tr.recipe;
  assert.equal(besideObservation(tr, "today").history, tr);
  tr.turns[0].name = "recall";
  tr.turns[0].world = "How it is made:\n- hello extra";
  assert.equal(besideObservation(tr, "today").history, tr);
});
test("ordinary memory remains unchanged with repositioning off", async () => {
  for (const enabled of [undefined, false]) {
    const r = simulate(enabled, [read("Fire"), wait, wait]);
    await r.until(() => r.calls.length >= 3);
    assert.ok(r.world(1).includes("Ember Shaft"));
    assert.doesNotMatch(r.world(2), /Ember Shaft|Your open recipe/);
    assert.ok(!JSON.stringify(r.calls[2].messages).includes("Open page below"));
  }
});

test("TRACE_BOOK_POSITION defaults off and requires enabled trace crafting", () => {
  const url = new URL("../config.ts", import.meta.url);
  const check = (over: Record<string, string>) => spawnSync(process.execPath, [
    "--import", "tsx", "--input-type=module", "-e",
    `import { config } from "${url}"; console.log(config.traceBookPosition)`,
  ], { cwd: new URL("../../", import.meta.url), encoding: "utf8", env: {
    TMPDIR: process.env.TMPDIR, TSX_DISABLE_CACHE: "1", OHOL_NO_DOTENV: "1", TRACE_FORMAT: "1",
    PERSON_NAMES: "1", EXCLUSIVE_ACTIONS: "1", ACTION_LIST: "0", TRACE_CRAFTING_HELP: "1", TRACE_WORKING_MEMORY: "1", ...over,
  } });
  assert.equal(check({}).stdout.trim(), "false");
  assert.equal(check({ TRACE_BOOK_POSITION: "0" }).stdout.trim(), "false");
  assert.equal(check({ TRACE_BOOK_POSITION: "1" }).stdout.trim(), "true");
  assert.match(check({ TRACE_BOOK_POSITION: "yes" }).stderr, /TRACE_BOOK_POSITION must be 0 or 1/);
  assert.match(check({ TRACE_BOOK_POSITION: "1", TRACE_CRAFTING_HELP: "0" }).stderr, /TRACE_BOOK_POSITION=1 requires/);
});

test("urgent hunger leaves the page in its original place", async () => {
  const r = traceRig({ gd, players: [{ id: 1, age: 23, x: 0, y: 0, female: true, held: 0 }], food: 2,
    tiles: [[1, 0, "Wild Gooseberry Bush"]],
    over: { traceHungerAssist: true, traceCraftingHelp: true, traceWorkingMemory: true,
      traceMenuOnLook: true, traceBookPosition: true, traceWire: "qwen" },
    decisions: [read("Fire"), wait, wait] });
  await r.until(() => r.calls.length >= 3);
  assert.match(r.world(1), /Ember Shaft/);
  assert.doesNotMatch(r.world(2), /Your open recipe:/);
  assert.match(r.world(2), /eat/i);
});

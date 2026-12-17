import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { call, traceRig, type Step } from "./trace-rig.ts";
import { readTrace, singleRecipeView, traceSystem, cutWindow } from "./trace.ts";
import { traceProbeRequest } from "./agent.ts";

const gd = new GameData();
const players = [{ id: 1, age: 23, x: 0, y: 0, female: true, held: gd.idByName("Kindling")! }];
const base = { traceCraftingHelp: true, traceRecipeOnly: true, traceWorkingMemory: true, thinkTurns: 2 };
const hints = /Possible uses nearby|[Ww]hat works on it|For a recipe, use recall|Earlier lookup:|Use Kindling on Burning Tinder at/;
const page = (name: string) => {
  const result = search(gd, name);
  assert.equal(result.kind, "steps");
  return result.steps.join("\n");
};
const fire = page("Fire"), rope = page("Rope");

test("the system and preflight describe the same book, with no named craft", () => {
  for (const thought of ["arg","text","required"] as const) {
    const off = traceSystem(thought);
    assert.equal(traceSystem(thought, false, false, false, false), off);
    const system = traceSystem(thought, false, true, false, true);
    assert.equal(traceProbeRequest({ ...base, traceHomeBase: true, traceThought: thought }).messages[0].content, system);
    assert.match(system, /Recipe book\n.*"topic":"clear recipe".*saved memories are separate/);
    assert.doesNotMatch(system, /Fire|Kindling|To look up a recipe,/);
    assert.match(system, /With no topic, recall brings back your memories/);
  }
});

for (const native of [false, true]) for (const short of [false, true]) {
  const step = (name: string, args = {}): Step => native
    ? { text: "", toolCalls: [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }], finishReason: "tool_calls" }
    : call(name, args, "One action.");
  const recall = (topic: string) => step("recall", { topic });
  test(`one selected page in ${native ? "native" : "Qwen"} history, with cuts ${short}`, async () => {
    const r = traceRig({
      gd, players, tiles: [[1,0,"Burning Tinder"], [2,0,"Fire"], [0,1,"Big Hard Rock"]],
      over: { ...base, traceMenuOnLook: short, ...(short && {traceTurnsMax: 3, traceTurnsKeep: 1}),
        ...(native ? {traceWire: "native", llmReasoningStyle: "openrouter"} :
          {traceWire:"qwen", traceStrictReply:true, traceSingleSentence:true, traceThought:"required"}) },
      decisions: [recall("Fire"), step("look"), step("use",{x:0,y:1}), recall("Fire"), recall("clothes"),
        recall("water"), recall("Rope"), step("look"), step("look"), step("look"), recall("clear recipe"),
        step("look"), step("look"), step("look"), step("look"), step("look")],
    });
    await r.until(() => r.calls.length >= 16);
    for (const [i, c] of r.calls.entries()) {
      const wire = native ? c.opts.wire! : c.messages;
      const text = wire.map((m: any) => Array.isArray(m.content) ? m.content[0].text : m.content ?? "").join("\n");
      assert.doesNotMatch(text, hints);
      assert.equal(text.split(fire).length - 1, Number(i >= 1 && i <= 6), "Fire at " + i);
      const title = i >= 1 && i <= 6 ? "Fire" : i >= 7 && i <= 10 ? "Rope" : "";
      assert.deepEqual(text.match(/Your open recipe: .+\./g) ?? [], title ? ["Your open recipe: " + title + "."] : []);
      if (title === "Rope") assert.ok(text.includes(rope));
      if (i === 0) assert.match(text, /Burning Tinder at \(1, 0\)/);
    }
    assert.match(r.world(3), /does nothing on/);
    assert.match(r.world(5), /Things you can wear include .*How it is made/s);
    assert.match(r.world(11), /You closed the Rope recipe/);
    assert.equal(r.agent.trace!.recipe, undefined);
    assert.equal(r.agent.trace!.cuts > 0, short);
  });
}

test("reflection, a save, and a cut preserve the selected page alone and leave the actual log intact", async () => {
  const r = traceRig({gd, players, tiles: [[1,0,"Burning Tinder"]], over: base,
    decisions: [call("recall",{topic:"Fire"}),call("recall",{topic:"Rope"}),call("think"),call("look"),call("look")],
    thinks: ['{"goal":"Find water."}']});
  await r.until(() => r.calls.length >= 5);
  const text = r.thinkCalls[0].messages.map(m => m.content).join("\n");
  assert.doesNotMatch(text, hints);
  assert.ok(text.includes(rope) && !text.includes(fire));
  const saved = readTrace(JSON.parse(JSON.stringify(r.agent.trace)))!;
  assert.equal(saved.recipe?.parent, undefined);
  assert.ok(saved.turns[0].world!.includes(fire));
  const original = JSON.stringify(saved);
  assert.ok(!singleRecipeView(saved).turns[0].world!.includes(fire));
  assert.equal(JSON.stringify(saved), original);
  cutWindow(saved, {max: 0,keep: 0,years:""});
  assert.ok(saved.opening!.includes(rope) && !saved.opening!.includes(fire));
});

test("recipe-only sessions require trace crafting and cannot also move the page to the newest message", () => {
  const url = new URL("../config.ts", import.meta.url);
  const check = (more: Record<string,string>) => spawnSync(process.execPath,
    ["--import","tsx","--input-type=module","-e", `import { config } from "${url}"; console.log(config.traceRecipeOnly)`],
    {cwd:new URL("../../",import.meta.url),encoding:"utf8",env:{TMPDIR:process.env.TMPDIR, TSX_DISABLE_CACHE:"1", OHOL_NO_DOTENV:"1",
      TRACE_FORMAT:"1", PERSON_NAMES:"1", EXCLUSIVE_ACTIONS:"1", ACTION_LIST:"0", TRACE_CRAFTING_HELP:"1",...more}});
  assert.equal(check({}).stdout.trim(), "false");
  assert.equal(check({TRACE_RECIPE_ONLY:"1",TRACE_MENU_ON_LOOK:"1"}).stdout.trim(), "true");
  assert.match(check({TRACE_RECIPE_ONLY:"1",TRACE_CRAFTING_HELP:"0"}).stderr,/TRACE_RECIPE_ONLY=1 requires/);
  assert.match(check({TRACE_RECIPE_ONLY:"1",TRACE_BOOK_POSITION:"1"}).stderr,/incompatible with TRACE_BOOK_POSITION/);
  assert.match(check({TRACE_RECIPE_ONLY:"yes"}).stderr,/TRACE_RECIPE_ONLY must be/);
});

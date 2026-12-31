import { test } from "node:test";
import assert from "node:assert/strict";
import { Body } from "../game/body.ts";
import { FakeGame } from "../game/fakeGame.ts";
import { GameData } from "../game/gameData.ts";
import { call, traceRig } from "./trace-rig.ts";
import { traceAction, traceTools, type ToolDef } from "./trace.ts";

const gd = new GameData();

test("use_on_person is available from age three and requires an untruncated name", () => {
  const menu = (age: number) => traceTools({ age, thinkTurns: 6 }).find((t) => t.function.name === "use_on_person");
  assert.equal(menu(2.99), undefined);
  assert.deepEqual(menu(3)!.function.parameters.required, ["person"]);
  const apply = (person: string) => traceAction({ name: "use_on_person", args: { person }, thought: "" }, ["use_on_person"]);
  assert.deepEqual(apply("Aya"), { action: { type: "use_on_person", who: "Aya" } });
  assert.match((apply("a".repeat(61)) as { error: string }).error, /person was too long/);
  assert.match((apply("") as { error: string }).error, /needs a person/);
});

test("trace dispatch targets a named patient and keeps ordinary handoffs separate", async () => {
  const R = traceRig({
    gd, food: 15,
    decisions: [
      call("use_on_person", { person: "Aya" }), call("give", { person: "Aya" }),
      call("use_on_person", { person: "Unknown" }), call("look"),
    ],
    players: [
      { id: 1, x: 0, y: 0, age: 28, female: true, held: gd.idByName("Sterile Wool Pad")! },
      { id: 2, x: 1, y: 0, age: 21, female: true, held: gd.idByName("Bite Wound")! },
    ],
    over: { traceRepeatGuard: true, traceWire: "native", traceNativeToolChoice: "required", autoForage: false },
  });
  const w = R.game.world;
  w.players.get(2)!.name = "AYA";
  w.names.set(2, "AYA");
  R.A.acq.sync(w);
  R.A.acq.learn(2, "AYA");
  const seen: string[] = [];
  R.A.body.useOnPerson = async (id: number) => {
    seen.push("care " + id);
    return "Aya's Bite Wound changed to Clean Bite Wound";
  };
  R.A.body.give = async (id: number) => {
    seen.push("give " + id);
    return { text: "handed over", at: null, item: null };
  };
  await R.until(() => R.calls.length >= 4);
  const { tools } = R.calls[0].opts.extra as { tools: ToolDef[] };
  assert.ok(tools.some((t) => t.function.name === "use_on_person"));
  assert.match(R.world(0), /wounded \(Bite Wound\)/);
  assert.deepEqual(seen, ["care 2", "give 2"]);
  assert.match(R.world(1), /Clean Bite Wound/);

  // The same action can now have a different outcome, even if nobody moved.
  const signature = () => R.A.tracePhysicalConditions(w, { type: "use_on_person", who: "Aya" });
  const original = signature();
  w.players.get(2)!.held.id = gd.idByName("Clean Bite Wound")!;
  assert.notEqual(signature(), original);
});

function carePair(held: string | null, injury: string) {
  const g = new FakeGame(gd);
  g.addPlayer({ id: 1, x: 0, y: 0, age: 23, female: true, held: held ? gd.idByName(held)! : 0 });
  g.addPlayer({ id: 2, x: 1, y: 0, age: 23, female: true, held: gd.idByName(injury)! });
  g.start();
  const patient = g.world.players.get(2)!;
  patient.dying = true;
  return { g, patient };
}

test("direct care checks the person and the helper's hands again at the action window", async () => {
  const { g, patient } = carePair("Sterile Wool Pad", "Bite Wound");
  const body = new Body(g.conn, g.world, gd);
  body.actionWindow = async () => { patient.x = 3; };
  assert.match(await body.useOnPerson(2), /moved away/);
  patient.x = 1;
  body.actionWindow = async () => { g.world.self!.held.id = 0; };
  assert.match(await body.useOnPerson(2), /hands changed/);
  assert.deepEqual(g.sent, []);
});

test("bare hands can remove an arrow and leave a wound that still needs treatment", async () => {
  const { g, patient } = carePair(null, "Arrow Wound");
  const body = new Body({
    send(cmd) {
      assert.equal(cmd, "UBABY 1 0 -1 2");
      patient.held.id = gd.idByName("Embedded Arrowhead Wound")!;
      g.world.self!.held.id = gd.idByName("Headless Arrow")!;
      g.world.selfUpdates++;
    },
  }, g.world, gd);
  assert.equal(await body.useOnPerson(2), "#2's Arrow Wound changed to Embedded Arrowhead Wound");
  assert.equal(patient.dying, true);
});

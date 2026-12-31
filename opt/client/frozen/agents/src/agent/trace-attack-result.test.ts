import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { resultText } from "./traceview.ts";
import { traceRig, call } from "./trace-rig.ts";

const gd = new GameData();
const noName = ": nobody was named: no one eligible was in reach";
const attempt = "You tried to start an attack on the nearest person.";

test("only the exact overlap with an equipped weapon substitutes for the inferred miss", () => {
  for (const words of ["YOU'RE DEAD", "YOU ARE DEAD", "YOU'RE GONNA DIE", "YOU ARE GONNA DIE"]) {
    const raw = 'said "' + words + '"';
    for (const suffix of [noName, "", ": nobody was named: founders choose their own first names"]) {
      assert.equal(resultText("say", raw + suffix, { armed: true }), "You " + raw + ". " + attempt);
    }
    assert.match(resultText("say", raw + noName, { armed: false }), /Nobody was named/);
  }
  for (const words of ["YOU ARE RAE", "YOU'RE DEAD!", "YOU'RE DEAD NOW", "YOU'RE DEA", 'YOU\'RE DEAD" OR NOT']) {
    const line = resultText("say", 'said "' + words + '"' + noName, { armed: true });
    assert.doesNotMatch(line, /attack/);
  }
});

test("a second, positive naming mark survives the same attack request", () => {
  const raw = 'said "YOU ARE DEAD"; this named DEAD DAWN';
  const line = resultText("say", raw, { armed: true, named: "You named your baby DEAD." });
  assert.equal(line, 'You said "YOU ARE DEAD". ' + attempt + ' You named your baby DEAD.');
  assert.equal(resultText("say", raw, { armed: false }), 'You said "YOU ARE DEAD". This named DEAD DAWN.');
});

test("the exact spoken line and raw record are unchanged for a knife, an ordinary tool and a snowball", async () => {
  for (const name of ["Knife", "Bow and Arrow", "Sharp Stone", "Snowball"]) {
    const r = traceRig({
      gd, players: [{ id: 1, x: 0, y: 0, age: 22, held: gd.idByName(name)!, female: true },
        { id: 2, x: 1, y: 0, age: 22, held: 0, female: true }],
      decisions: [call("say", { text: "you're dead" }), call("look")],
    });
    for (const id of [1, 2]) {
      const w = r.game.world;
      const who = id === 1 ? "MIRA RAY" : "ELLA RAY";
      w.players.get(id)!.name = who;
      w.names.set(id, who);
    }
    r.A.acq.sync(r.game.world);
    await r.until(() => r.calls.length >= 2);
    assert.equal(r.game.sent.filter(line => line === "SAY 0 0 YOU'RE DEAD").length, 1);
    assert.ok(r.events.some(e => e.kind === "action" && e.text.includes(noName)));
    const line = r.world(1).replace(/^<tool_response>\n/, "").split("\n")[0];
    assert.equal(line, 'You said "YOU\'RE DEAD". ' + (name === "Knife" || name === "Bow and Arrow" ? attempt : "Nobody was named: no one eligible was in reach."));
  }
});

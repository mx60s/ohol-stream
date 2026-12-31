import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The native setting is read once, when the agent process starts.
function probe(seconds?: string) {
  return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { GameData } from "./src/game/gameData.ts";
    import { decayTimer } from "./src/agent/observe.ts";
    import { turnClock } from "./src/agent/turns.ts";
    const gd = new GameData();
    const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
    const durations = [75, 78, 80].map(id => gd.transition(-1, id).autoDecaySeconds);
    const labels = [1, 5, 6, 7].map(n => decayTimer(gd, 75, { t: 0, exact: true }, n * clock.cycleMs, clock));
    console.log(JSON.stringify({ durations, labels }));
  `], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, OHOL_NO_DOTENV: "1", OHOL_SETTING_mtsEmberShaftSeconds: seconds },
  });
}

test("Ember Shaft opt-in extends its visible countdown, leaving both tinder timers alone", () => {
  const stock = probe();
  assert.equal(stock.status, 0, stock.stderr);
  assert.deepEqual(JSON.parse(stock.stdout), {
    durations: [10, 5, 10],
    labels: ["becomes Long Straight Shaft in about 3 turns", null, null, null],
  });
  const extended = probe("16");
  assert.equal(extended.status, 0, extended.stderr);
  assert.deepEqual(JSON.parse(extended.stdout), {
    durations: [16, 5, 10],
    labels: ["becomes Long Straight Shaft in about 6 turns", "becomes Long Straight Shaft in about 2 turns",
      "may become Long Straight Shaft soon", null],
  });
});

test("reject unsupported Ember Shaft timers before play", () => {
  const invalid = probe("15");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /OHOL_SETTING_mtsEmberShaftSeconds must be 10 or 16/);
});

test("the visible work windows match West's doubled native game seconds", () => {
  const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { GameData } from "./src/game/gameData.ts";
    import { decayTimer } from "./src/agent/observe.ts";
    import { turnClock } from "./src/agent/turns.ts";
    const gd = new GameData();
    const clock = turnClock({ turnClock: true, turnGameS: 2.4, timeScale: 0.33 });
    const durations = [75, 78, 80, 82, 1281].map(id => gd.transition(-1, id).autoDecaySeconds);
    const labels = [75, 80, 82, 1281].map(id => decayTimer(gd, id, { t: 0, exact: true }, 0, clock, true));
    console.log(JSON.stringify({ durations, labels }));
  `], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, OHOL_NO_DOTENV: "1",
      OHOL_SETTING_mtsEmberShaftSeconds: "16", OHOL_SETTING_mtsObjectTimerMultiplier: "2" },
  });
  assert.equal(run.status, 0, run.stderr);
  const { durations, labels } = JSON.parse(run.stdout);
  assert.deepEqual(durations, [32, 5, 20, 120, 20]);
  assert.match(labels[0], /13\.3 turns/);
  assert.match(labels[1], /8\.3 turns/);
  assert.match(labels[2], /Hot Coals in about 50 turns/);
  assert.match(labels[3], /Burned Omelette.*8\.3 turns/);
});

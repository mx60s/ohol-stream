// Keep the original camp fixtures from 39c621d. Only birth and nursing ages have changed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "fixtures/legacy-obs.json");
const script = path.join(here, "../tools/legacy-fixtures.ts");

function renderWith(env: Record<string, string>) {
  const r = spawnSync(process.execPath, ["--import", "tsx", script, "check", fixture], {
    env: { ...process.env, TURN_CLOCK: "0", TIME_SCALE: "1", DECISION_CYCLE_MS: "8000", VIEW_RADIUS: "", PEOPLE_RADIUS: "", OBS_MAX_KINDS: "", OBS_MAX_PEOPLE: "", ...env },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as { name: string; observation: string; systemPrompt: string }[];
}

test("OBS_LEGACY=1: the stored camps and system prompt still match after updating birth and nursing ages", () => {
  const expected = JSON.parse(readFileSync(fixture, "utf8")) as { name: string; expected: { observation: string; systemPrompt: string } }[];
  const got = renderWith({ OBS_LEGACY: "1" });
  assert.equal(got.length, expected.length);
  expected.forEach((e, i) => {
    assert.equal(got[i].observation, e.expected.observation, e.name);
    const prompt = e.expected.systemPrompt
      .replace("Women aged 14 to 40 give birth from time to time.", "Women aged 25 to 37 can give birth.")
      .replace("Women aged 14 to 40 have babies, and nurse", "Women aged 14 to 40 nurse");
    assert.equal(got[i].systemPrompt, prompt, e.name);
  });
  // and the switch matters: without it the same camps render differently
  const now = renderWith({ OBS_LEGACY: "0" });
  assert.notEqual(now[0].observation, expected[0].expected.observation);
  assert.match(now[0].observation, /== THINGS \(within 8, nearest first\) ==/);
});

test("env settings: VIEW_RADIUS, PEOPLE_RADIUS and the listing caps change the observation", () => {
  const [a] = renderWith({ VIEW_RADIUS: "5", PEOPLE_RADIUS: "3", OBS_MAX_KINDS: "4", OBS_MAX_PEOPLE: "2" });
  assert.match(a.observation, /== THINGS \(within 5, nearest first\) ==/);
  assert.equal((a.observation.split("== THINGS")[1].split("\n\n")[0].match(/^- (?!\.\.\.)/gm) ?? []).length, 4);
  assert.match(a.observation, /^- \.\.\.and \d+ more kinds$/m);
  assert.equal((a.observation.split("== PEOPLE ==")[1].split("\n\n")[0].match(/^- (?!\.\.\.)/gm) ?? []).length, 2);
});

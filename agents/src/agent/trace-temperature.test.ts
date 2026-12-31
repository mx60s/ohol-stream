import test from "node:test";
import assert from "node:assert/strict";
import { traceWeather } from "./traceview.ts";

test("weather preserves five local heat bands and leaves the hunger explanation to the notice", () => {
  assert.deepEqual([0, 0.1999, 0.2, 0.3499, 0.35, 0.5, 0.65, 0.6501, 0.8, 0.8001, 1].map(traceWeather), [
    "cold.", "cold.", "cool.", "cool.",
    "comfortable.", "comfortable.", "comfortable.",
    "warm.", "warm.", "hot.", "hot.",
  ]);
});

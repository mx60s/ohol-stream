import test from "node:test";
import assert from "node:assert/strict";
import { traceHeat } from "./traceview.ts";

test("temperature describes food drain on either side of the comfortable range", () => {
  assert.deepEqual([0, 0.1999, 0.2, 0.3499, 0.35, 0.5, 0.65, 0.6501, 0.8, 0.8001, 1].map(traceHeat), [
    "cold. Food drains faster.", "cold. Food drains faster.", "cool. Food drains faster.", "cool. Food drains faster.",
    "comfortable.", "comfortable.", "comfortable.",
    "warm. Food drains faster.", "warm. Food drains faster.", "hot. Food drains faster.", "hot. Food drains faster.",
  ]);
});

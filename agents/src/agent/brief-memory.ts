import { cutWindow, traceCallKey, type TraceSaved, type TraceTurn } from "./trace.ts";

/**
 * A repeated verb alone covers e.g. a whole crafting chain. Look for repeated
 * handling of the same target. Placements may move as ground fills up. A match
 * is evidence of repetition only, not of failure or a reason to block a call.
 */
export function sameWorkPeriod(turns: readonly TraceTurn[]): number {
  for (let period = 1; period <= 4; period++) {
    const n = Math.max(6, 3 * period);
    if (turns.length < n) break;
    const tail = turns.slice(-n);
    if (!tail.every((t, i) => (t.name === "use" || t.name === "drop") &&
        t.name === tail[i % period].name && t.recipe === undefined)) continue;
    const use = tail.find(t => t.name === "use");
    if (!use) continue;
    const { x, y, target } = use.args;
    if (!(typeof target === "string" && target.trim()) &&
        !(Number.isSafeInteger(x) && Number.isSafeInteger(y))) continue;
    const key = traceCallKey(use);
    if (tail.every(t => t.name === "drop" || traceCallKey(t) === key)) return period;
  }
  return 0;
}

/** The first match always gets its full decision. The next one may be short.
 * Use the snapshot just before the final action, including the page open then.
 * Never splice the real conversation or replay its potentially stale opening. */
export function briefHistory(t: TraceSaved, years: string): TraceSaved | null {
  const prior = t.turns.at(-2);
  if (!t.briefMemory || t.briefMemory === "used" || !t.opening ||
      t.turns.at(-1)?.world !== null || !prior?.snap) return null;
  const copy = { ...t, turns: t.turns.slice() };
  // The current observation has its own food cue. Strip only the exact
  // generated line that closed BOTH the prior receipt and its snapshot.
  // Do not hide a similar line quoted by a player or a remembered location.
  const cue = t.briefMemory.cue;
  const i = prior.snap.lastIndexOf("\n" + cue + "\n\n");
  if (i >= 0 && prior.world?.endsWith(prior.snap.slice(i + 1))) {
    const snap = prior.snap.slice(0, i) + prior.snap.slice(i + 1 + cue.length);
    copy.turns[copy.turns.length - 2] = { ...prior, snap };
  }
  cutWindow(copy, { max: 0, keep: 0, years });
  return copy.turns.length === 1 ? copy : null;
}

/** Called only after an accepted answer. Retries and malformed responses do
 * not count. A new episode starts after the usual hunger advice clears. */
export function recordBriefMemory(t: TraceSaved, cue: string | undefined, period: number, shown: boolean): void {
  if (!cue) delete t.briefMemory;
  else if (shown) t.briefMemory = "used";
  else if (t.briefMemory !== "used") {
    if (period) t.briefMemory = { cue };
    else delete t.briefMemory;
  }
}

import type { TraceSaved, TraceTurn } from "./trace.ts";

type Summary = {
  hidden: Set<number>;
  resultsOnly: Set<number>;
  recaps: Map<number, string>;
};
type Receipt = { line: string; rest: string; hand: string; turn: TraceTurn };
const WALK = /^You walked \d+ tiles?(?: to \(-?\d+, -?\d+\))?\. /;
const HAND = /^Hands: (.+?)\. Food: (\d+) of (\d+)\./;
const CARE = /\b(?:hungry|hunger|starving|crying|baby|babies|nurs(?:e|ing)|birth|wound(?:ed)?|bleeding|attacked|died|dying|sick)\b/i;
const TIMER = /\b(?:becomes?|disappears?|gone|expires?) (?:soon|[^.\n]*?\b(?:within|in) .*?turns?\b)|\bmay (?:become|disappear) .+soon\./i;

// Read only the game receipt. Never classify by the player's rationale or
// reconstruct unseen tiles. A different result or any uncertain state breaks a run.
function receipt(turn: TraceTurn, text: string): Receipt | null {
  if (turn.recipe !== undefined || !["go", "use", "drop"].includes(turn.name) ||
      CARE.test(text) || /changed the tile|play was interrupted/.test(text)) return null;
  const status = HAND.exec(text.slice(text.lastIndexOf("\n") + 1));
  if (!status || Number(status[2]) <= Math.max(3, Number(status[3]) / 4)) return null;
  const [line, ...rest] = text.split("\n");
  const result = { turn, line, rest: rest.join("\n").trim(), hand: status[1] };
  // On failed experiments, incidental timers and speech stay in the recap
  // verbatim. Only permit a timer for another, clearly named ground item.
  // Keep the complete action if a timer could concern the tool or target.
  if (TIMER.test(text) || /\b(?:said|cried|says) "/.test(text)) {
    const miss = refusal(result);
    if (!miss || TIMER.test(line)) return null;
    for (const update of rest) {
      if (!TIMER.test(update)) continue;
      const item = /^(.+?) at \(-?\d+, -?\d+\) /.exec(update)?.[1];
      if (!item || miss.item.includes(item) || miss.target.includes(item)) return null;
    }
  }
  return result;
}

// A series of failed experiments on different targets can evade exact call
// matching. Preserve the target of each refusal, movement, local changes and
// all notices, and keep the newest reply intact.
function refusal(r: Receipt | null) {
  if (!r || r.turn.name !== "use" || r.hand === "empty") return null;
  const line = r.line.replace(WALK, "");
  const hit = /^Nothing happened: (?:a|an|the) (.+?) does nothing on (?:a|an|the) (.+)\.$/.exec(line);
  if (!hit || hit[1] !== r.hand) return null;
  return { item: hit[1], target: hit[2], walked: r.line.slice(0, r.line.length - line.length).trim() };
}

// A completed visit consists of an optional walk to a specific tile, then
// picking up and setting down an item. Use the actual drop, never its intended
// location. A changed destination, acquisition or productive craft breaks it.
function visit(rows: (Receipt | null)[], i: number) {
  const step = rows[i];
  let walk = "";
  if (step?.turn.name === "go") {
    if (step.hand !== "empty" || !/^You walked \d+ tiles? to \(-?\d+, -?\d+\)\.$/.test(step.line)) return null;
    walk = step.line;
    i++;
  }
  const a = rows[i], b = rows[i + 1];
  if (!a || !b || a.turn.name !== "use" || b.turn.name !== "drop" || b.hand !== "empty") return null;
  const lift = /^You picked up the (.+)\.$/.exec(a.line);
  const put = /^You put the (.+) down at (\(-?\d+, -?\d+\))\.$/.exec(b.line);
  if (!lift || !put || lift[1] !== put[1] || lift[1] !== a.hand) return null;
  return { key: JSON.stringify([walk, lift[1], put[2]]), end: i + 2 };
}

/**
 * A temporary history view for ordinary decisions. Condense older repetitions
 * and show only the game receipts for the latest repetition. Never edit the
 * trace used for reflection, budgets after a cut, saving, or the reader.
 */
export function repeatedWorkView(t: TraceSaved, draft: string): Summary {
  const hidden = new Set<number>(), resultsOnly = new Set<number>(), recaps = new Map<number, string>();
  const summary = { hidden, resultsOnly, recaps };
  const turns = t.turns;
  if (!t.opening || turns.length < 4) return summary;
  const rows = turns.map((turn, i) => receipt(turn, turn.world ?? (i === turns.length - 1 ? draft : "")));
  const misses = rows.map(refusal);
  const visits = rows.map((_, i) => visit(rows, i));
  function summarize(start: number, end: number, label: string) {
    const lines = [label];
    // Preserve each new status, but do not turn a trip into a long list
    // of alternating empty/full hands. The complete last pass shows those.
    let previous = "";
    for (let k = start; k < end; k++) {
      hidden.add(k);
      const rest = rows[k]!.rest;
      if (misses[k]?.walked) lines.push(misses[k]!.walked);
      const body = rest.split("\n");
      const tail = body.at(-1)!;
      const status = HAND.test(tail) ? tail.slice(tail.indexOf(". Food:")) : "";
      if (status && status === previous && k !== end - 1) body.pop();
      const kept = body.join("\n").trim();
      if (kept) lines.push(kept);
      previous = status;
    }
    recaps.set(start, lines.join("\n"));
  }
  for (let i = 0; i < rows.length;) {
    const miss = misses[i];
    if (miss) {
      let end = i + 1;
      while (misses[end]?.item === miss.item) end++;
      if (end - i >= 8) {
        const names = misses.slice(i, end - 1).map(m => m!.target);
        summarize(i, end - 1, "You tried " + miss.item + " " + names.length +
          " times without affecting the targets (" + names.join(", ") + ").");
        resultsOnly.add(end - 1);
      }
      i = end;
      continue;
    }
    // Look for the shortest repeated route of up to four pickup/drop pairs.
    // Keep the latest pass's results, including any matching unfinished pass.
    let done = false;
    const cycle: string[] = [];
    for (let j = i; visits[j] && cycle.length < 4;) {
      const v = visits[j]!;
      cycle.push(v.key);
      j = v.end;
      let k = j, passes = 1;
      while (visits[k]) {
        let next = k;
        for (const key of cycle) {
          if (visits[next]?.key !== key) break;
          next = visits[next]!.end;
        }
        if (next - k !== j - i) break;
        k = next;
        passes++;
      }
      if (passes < 2 || (passes === 2 && cycle.length === 1)) continue;
      const last = k - (j - i);
      summarize(i, last, "You performed the same " + (j - i) + " actions " + passes +
        " times, picking things up and putting them down. The latest results follow.");
      // A new walk or pickup may be the beginning of a delivery. Only treat
      // the trailing fragment as repetition while every result still matches
      // and no subsequent action provides evidence of a different route.
      let end = k;
      while (end < rows.length && end - k < j - i) {
        const row = rows[end], prior = rows[last + end - k]!;
        if (!row || row.turn.name !== prior.turn.name || row.line !== prior.line || row.hand !== prior.hand) break;
        end++;
      }
      i = end === rows.length ? end : k;
      for (let n = last; n < i; n++) resultsOnly.add(n);
      done = true;
      break;
    }
    if (!done) i++;
  }
  return summary;
}

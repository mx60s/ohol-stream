import type { TraceSaved, TraceTurn } from "./trace.ts";

type Summary = {
  hidden: Set<number>;
  resultsOnly: Set<number>;
  recaps: Map<number, string>;
};
type Receipt = { line: string; rest: string; hand: string; name: string };
const HAND = /^Hands: (.+?)\. Food: (\d+) of (\d+)\./;
const CARE = /\b(?:hungry|hunger|starving|crying|baby|babies|nurs(?:e|ing)|birth|wound(?:ed)?|bleeding|attacked|died|dying|sick)\b/i;
const TIMER = /\b(?:becomes?|disappears?|gone|expires?) (?:soon|[^.\n]*?\b(?:within|in) .*?turns?\b)|\bmay (?:become|disappear) .+soon\./i;

// Read only the game receipt. Never classify by the player's rationale or
// reconstruct unseen tiles. A different result or any uncertain state breaks a run.
function receipt(turn: TraceTurn, text: string): Receipt | null {
  if (turn.recipe !== undefined || !["go", "use", "drop"].includes(turn.name) ||
      CARE.test(text) || TIMER.test(text) || /\b(?:said|cried|says) "|changed the tile|play was interrupted/.test(text)) return null;
  const status = HAND.exec(text.slice(text.lastIndexOf("\n") + 1));
  if (!status || Number(status[2]) <= Math.max(3, Number(status[3]) / 4)) return null;
  const [line, ...rest] = text.split("\n");
  return { name: turn.name, line, rest: rest.join("\n").trim(), hand: status[1] };
}

// A completed visit consists of an optional walk to a specific tile, then
// picking up and setting down an item. Use the actual drop, never its intended
// location. A changed destination, acquisition or productive craft breaks it.
function visit(rows: (Receipt | null)[], i: number) {
  const step = rows[i];
  let walk = "";
  if (step?.name === "go") {
    if (step.hand !== "empty" || !/^You walked \d+ tiles? to \(-?\d+, -?\d+\)\.$/.test(step.line)) return null;
    walk = step.line;
    i++;
  }
  const a = rows[i], b = rows[i + 1];
  if (!a || !b || a.name !== "use" || b.name !== "drop" || b.hand !== "empty") return null;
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
  if (!t.opening || turns.length < 6) return summary;
  const rows = turns.map((turn, i) => receipt(turn, turn.world ?? (i === turns.length - 1 ? draft : "")));
  const visits = rows.map((_, i) => visit(rows, i));
  function summarize(start: number, end: number, label: string) {
    const lines = [label];
    // Preserve each new status, but do not turn a trip into a long list
    // of alternating empty/full hands. The complete last pass shows those.
    let previous = "";
    for (let k = start; k < end; k++) {
      hidden.add(k);
      const rest = rows[k]!.rest;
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
        if (!row || row.name !== prior.name || row.line !== prior.line || row.hand !== prior.hand) break;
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

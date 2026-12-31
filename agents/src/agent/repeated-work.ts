import type { TraceSaved, TraceTurn } from "./trace.ts";

type Summary = {
  hidden: Set<number>;
  resultsOnly: Set<number>;
  recaps: Map<number, string>;
};
type Receipt = { line: string; rest: string; hand: string; name: string; timers: string[] };
const HAND = /^Hands: (.+?)\. Food: (\d+) of (\d+)\./;
const CARE = /\b(?:hungry|hunger|starving|crying|baby|babies|nurs(?:e|ing)|birth|wound(?:ed)?|bleeding|attacked|died|dying|sick)\b/i;
const TIMER = /\b(?:becomes?|disappears?|gone|expires?) (?:soon|[^.\n]*?\b(?:within|in) .*?turns?\b)|\bmay (?:become|disappear) .+soon\./i;

// Read only the game receipt. Never classify by the player's rationale or
// reconstruct unseen tiles. A different result or any uncertain state breaks a run.
function receipt(turn: TraceTurn, text: string, detectLoop = false): Receipt | null {
  if (turn.recipe !== undefined || !["go", "use", "drop"].includes(turn.name) ||
      /\bcried "|changed the tile|play was interrupted/.test(text)) return null;
  if (detectLoop) {
    // A grave coming back into view on each lap is not a new death.
    const events = text.replace(/\b(Grave of [^.\n]*? - )died (?=\d+ years? ago\b)/g, "$1");
    if (CARE.test(events) || /\bYou (?:said|say) "|\b(?:said|says) "F+"|\b(?:fed|feed|injured|bitten|poisoned|gave you)\b/i.test(text)) return null;
  } else if (CARE.test(text) || /\b(?:said|says) "/.test(text)) return null;
  const status = HAND.exec(text.slice(text.lastIndexOf("\n") + 1));
  if (!status || Number(status[2]) <= Math.max(3, Number(status[3]) / 4)) return null;
  const [line, ...rest] = text.split("\n");
  const timers = rest.filter(row => TIMER.test(row));
  // A timer in hand, or one whose location is unknown, always breaks a route.
  if (timers.some(row => !/^.+ at \(-?\d+, -?\d+\) (?:becomes |gone |may )/.test(row))) return null;
  return { name: turn.name, line, rest: rest.join("\n").trim(), hand: status[1], timers };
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
  const lift = /^You (?:walked \d+ tiles? to (\(-?\d+, -?\d+\)) and )?picked up the (.+)\.$/.exec(a.line);
  const put = /^You put the (.+) down at (\(-?\d+, -?\d+\))\.$/.exec(b.line);
  if (!lift || !put || lift[2] !== put[1] || lift[2] !== a.hand) return null;
  // An automatic walk must end at the actual drop site. Keep its distance
  // and destination in the key, just as for a separate walk.
  if (lift[1] && lift[1] !== put[2]) return null;
  return { key: JSON.stringify([walk, a.line, put[2]]), end: i + 2, item: lift[2], site: put[2],
    located: lift[1] === put[2] || walk.endsWith(" to " + put[2] + ".") };
}

type Visit = NonNullable<ReturnType<typeof visit>>;

function unrelatedTimers(row: Receipt, cycle: Visit[]): boolean {
  return !row.timers.length || cycle.every(({ located, site, item }) => located &&
    row.timers.every(timer => !timer.includes(site) && !timer.includes(item)));
}

/** A completed loop at the current decision, never a partial lap or an older stall.
 * Unlike the compressed history, this detector does not remove any utterances. */
export function repeatedWorkLoop(t: TraceSaved, draft: string):
    { key: string; passes: number; turns: number; items: string[] } | null {
  const n = t.turns.length;
  if (!t.opening || n < 12 || t.turns[n - 1].name !== "drop") return null;
  const rows = t.turns.map((turn, i) => receipt(turn, turn.world ?? (i === n - 1 ? draft : ""), true));
  // Work backwards from the last drop. Never skip a failed or unlocated walk
  // and reinterpret its pickup as a stationary one.
  const suffix: (Visit & { start: number })[] = [];
  for (let end = n; end >= 2;) {
    const walked = t.turns[end - 3]?.name === "go";
    const start = end - (walked ? 3 : 2);
    const v = visit(rows, start);
    if (!v || v.end !== end || (walked && (!v.located || rows[end - 2]!.line.startsWith("You walked ")))) break;
    // Explicit targets can contradict an apparent return, but never establish
    // one on their own. The receipt supplies the actual final location.
    const { x, y } = t.turns[end - 2].args;
    if ((x != null || y != null) && `(${x}, ${y})` !== v.site) break;
    suffix.push({ ...v, start });
    end = start;
  }
  for (let size = 1; size <= 4 && size * 4 <= suffix.length; size++) {
    const cycle = suffix.slice(0, size);
    // Plain pickups omit their coordinates. Accept only uninterrupted
    // repetitions of a single item dropped at one identical location.
    if (size > 1 && cycle.some(v => !v.located)) continue;
    if (new Set(cycle.map(v => v.site)).size !== size || new Set(cycle.map(v => v.item)).size !== size) continue;
    let matched = 0;
    for (const v of suffix) {
      if (v.key !== cycle[matched % size].key) break;
      const touched = rows.slice(v.start, v.end).some(row => !row || !unrelatedTimers(row, cycle) ||
        row.rest.split("\n").some(line => line.startsWith("Meanwhile:") &&
          cycle.some(({ item, site }) => line.includes(item) || line.includes(site))));
      if (touched) break;
      matched++;
    }
    const passes = Math.floor(matched / size);
    if (passes < 4) continue;
    const turns = n - suffix[passes * size - 1].start;
    if (turns < 12) continue;
    // Observations can begin on either side of a two-site loop. The same
    // route should have one identity, independent of the last item dropped.
    const ordered = cycle.reverse();
    const keys = ordered.map(v => v.key);
    const key = keys.map((_, i) => JSON.stringify(keys.slice(i).concat(keys.slice(0, i)))).sort()[0];
    return { key, passes, turns, items: ordered.map(v => v.item) };
  }
  return null;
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
    const cycle: Visit[] = [];
    for (let j = i; visits[j] && cycle.length < 4;) {
      const v = visits[j]!;
      cycle.push(v);
      j = v.end;
      let k = j, passes = 1;
      while (visits[k]) {
        let next = k;
        for (const { key } of cycle) {
          if (visits[next]?.key !== key) break;
          next = visits[next]!.end;
        }
        if (next - k !== j - i) break;
        k = next;
        passes++;
      }
      if (passes < 2 || (passes === 2 && cycle.length === 1)) continue;
      // A nearby item's countdown need not keep a different, stationary loop
      // in view forever. Keep every timer line. Allow this only after three
      // complete passes with explicit destinations and no overlapping timers.
      const safeTimers = (row: Receipt) => !row.timers.length || (passes >= 3 && unrelatedTimers(row, cycle));
      if (rows.slice(i, k).some(row => !safeTimers(row!))) continue;
      const last = k - (j - i);
      summarize(i, last, "You performed the same " + (j - i) + " actions " + passes +
        " times, picking things up and putting them down. The latest results follow.");
      // A new walk or pickup may be the beginning of a delivery. Only treat
      // the trailing fragment as repetition while every result still matches
      // and no subsequent action provides evidence of a different route.
      let end = k;
      while (end < rows.length && end - k < j - i) {
        const row = rows[end], prior = rows[last + end - k]!;
        if (!row || !safeTimers(row) || row.name !== prior.name || row.line !== prior.line || row.hand !== prior.hand) break;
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

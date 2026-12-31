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
type Site = Pick<Visit, "located" | "item" | "site">;

function unrelatedTimers(row: Receipt, cycle: Site[]): boolean {
  return !row.timers.length || cycle.every(({ located, site, item }) => located &&
    row.timers.every(timer => !timer.includes(site) && !timer.includes(item)));
}

function undisturbed(row: Receipt | null, cycle: Site[]): boolean {
  return !!row && unrelatedTimers(row, cycle) &&
    !row.rest.split("\n").some(line => line.startsWith("Meanwhile:") &&
      cycle.some(({ item, site }) => line.includes(item) || line.includes(site)));
}

// Carried returns can be mistaken for attempted deliveries. Keep them separate
// from the older routes, including in saved recovery records.
export const CARRIED_RETURN = "carried-return:";
export const PINE_REVERSAL = CARRIED_RETURN + "pine:";
export const ALTERNATING_PICKUPS = CARRIED_RETURN + "alternating:";
export const FAILED_USES = "failed-coordinate-uses";
const FAILED_COUNT = 16;

// A different target can be a useful experiment. Require a long uninterrupted
// series of explicit failures AND the same stated intent. Never echo the note,
// extract instructions from it or use this signal to authorize retirement.
function failedCoordinateUses(turns: TraceTurn[], draft: string) {
  if (turns.length < FAILED_COUNT) return null;
  const tail = turns.slice(-FAILED_COUNT);
  const targets = new Set<string>();
  const intent = (t: TraceTurn) => (t.thought ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  const repeated = intent(tail[0]);
  if (repeated.split(" ").length < 3) return null;
  for (const [i, t] of tail.entries()) {
    const { x, y } = t.args;
    if (t.name !== "use" || t.recipe !== undefined || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) ||
        Object.keys(t.args).length !== 2 || intent(t) !== repeated) return null;
    const text = t.world ?? (i === tail.length - 1 ? draft : "");
    if (!/^(?:You walked \d+ tiles? to \(-?\d+, -?\d+\)\. )?Nothing happened: /.test(text) ||
        /play was interrupted|changed the tile/.test(text)) return null;
    targets.add(JSON.stringify([x, y]));
  }
  if (targets.size < 6) return null;
  // The live controller separately checks current danger, care, hunger and
  // whether the held object is safe to keep through a thinking turn.
  const latest = tail.at(-1)!.world ?? draft;
  const status = HAND.exec(latest.slice(latest.lastIndexOf("\n") + 1));
  if (!status || +status[2] <= Math.max(3, +status[3] / 4) || /cried "|\bwound(ed)?\b/i.test(latest)) return null;
  return { key: FAILED_USES, passes: FAILED_COUNT, turns: FAILED_COUNT, items: [] };
}
const TAKEN = " The place you named was taken, so it went on the nearest empty tile.";
const FEED_FIRE = /\bfeed (?=(?:(?:(?:your|the) )?(?:kindling|wood|fuel|(?:juniper )?tinder|pine needles|leaves(?: or needles)?|it) to )?(?:the |our )?fire\b)/gi;

// Plain pickups don't say where they happened. Six uninterrupted exchanges
// between the same two items and drop sites merit a fresh decision, but never
// retirement. Preserve the original speech and all evidence for the strict rule.
function alternatingPickups(turns: TraceTurn[], draft: string) {
  const passes = 6, count = 4 * passes;
  if (turns.length < count) return null;
  const tail = turns.slice(-count);
  if (!tail.every((t, i) => i % 2 === 0
    ? t.name === "use" && typeof t.args.target === "string" && Object.keys(t.args).length === 1
    : t.name === "drop" && !Object.keys(t.args).length)) return null;

  const rows = tail.map((t, i) => {
    const text = t.world ?? (i === count - 1 ? draft : "");
    // A neighbor saying "feed the fire" isn't a request to feed a child.
    // Only discount those words inside speech. Keep cries, care and danger.
    const events = text.replace(/\b(?:said|says) "[^"\n]*"/gi, quote => quote.replace(FEED_FIRE, "fuel "));
    return receipt(t, events, true);
  });
  const pair: Visit[] = [];
  for (let i = 0; i < count; i += 2) {
    const v = visit(rows, i);
    if (!v || v.item !== tail[i].args.target) return null;
    if (i < 4) pair.push(v);
    else if (v.key !== pair[(i / 2) % 2].key) return null;
  }
  if (pair[0].item === pair[1].item || pair[0].site === pair[1].site) return null;
  // Even for an unlocated pickup the named items and their drop sites are
  // known. A timer on either or someone else's work with them vetoes the cut.
  for (const row of rows) {
    if (!row || row.rest.split("\n").some(line => (TIMER.test(line) || line.startsWith("Meanwhile:")) &&
      pair.some(v => line.includes(v.site) || line.includes(v.item)))) return null;
  }
  const key = ALTERNATING_PICKUPS + JSON.stringify(pair.map(v => v.key).sort());
  return { key, passes, turns: count, items: pair.map(v => v.item) };
}

/** Two narrow routes with a walk *between* pickup and drop. The final receipts
 * propose a pattern. Each pickup site must then be proved by a named arrival
 * and each actual drop must match that site, regardless of the intended target. */
function carriedReturn(turns: TraceTurn[], rows: (Receipt | null)[]) {
  const end = rows.length;
  const walk = /^You walked 1 tile to the ([A-Za-z ]+)(?:\. You are next to it,)? at (\((-?\d+), (-?\d+)\))\.$/.exec(rows[end - 2]?.line ?? "");
  const put = /^You put the ([A-Za-z ]+) down at (\((-?\d+), (-?\d+)\))\.(.*)$/.exec(rows[end - 1]?.line ?? "");
  if (!walk || !put || walk[1] === put[1] ||
      Math.max(Math.abs(+walk[3] - +put[3]), Math.abs(+walk[4] - +put[4])) !== 1) return null;
  const fallback = put[5] === TAKEN;
  const a = { item: put[1], site: put[2], located: true };
  // In the fallback case this is where we stood beside the obstacle, not its tile.
  const b = { item: walk[1], site: walk[2], located: true };
  const sites = [a, b];
  const go = (to: Site, hand: string, beside = false) => ({
    name: "go", target: to.item, hand,
    line: "You walked 1 tile to the " + to.item + (beside ? ". You are next to it," : "") + " at " + to.site + ".",
  });
  const lift = (s: Site) => ({
    name: "use", target: s.item, hand: s.item, line: "You picked up the " + s.item + ".",
  });
  const drop = (s: Site, target?: string) => ({
    name: "drop", target, hand: "empty", line: "You put the " + s.item + " down at " + s.site + "." + (target ? TAKEN : ""),
  });
  const lap = fallback
    ? [go(a, "empty"), lift(a), go(b, a.item, true), drop(a, b.item)]
    : [lift(b), go(a, b.item), drop(b), lift(a), go(b, a.item), drop(a)];
  function matches(start: number, pattern: typeof lap) {
    return start >= 0 && pattern.every((step, offset) => {
      const i = start + offset, row = rows[i], args = turns[i].args;
      return row?.name === step.name && row.line === step.line && row.hand === step.hand &&
        args.target === step.target && Object.keys(args).length === (step.target ? 1 : 0) && undisturbed(row, sites);
    });
  }
  // In the two-item route the preceding walk located B. Dropping A did
  // not move us. Without both receipts the first pickup would be unlocated.
  const anchor = fallback ? [] : lap.slice(-2);
  let passes = 0;
  for (let i = end - lap.length; matches(i, lap) && matches(i - anchor.length, anchor); i -= lap.length) passes++;
  const count = passes * lap.length;
  if (passes < 4 || count < 12) return null;
  const keys = sites.map(s => [s.item, s.site]);
  const key = CARRIED_RETURN + (fallback ? "fallback:" + JSON.stringify(keys) : "pair:" + JSON.stringify(keys.sort()));
  return { key, passes, turns: count, items: fallback ? [a.item] : [b.item, a.item] };
}

const SHAFT = "Long Straight Shaft", NEEDLES = "Pine Needles", JOINED = "Shaft with Pine Needles";
const JOIN = "You used the Long Straight Shaft on the Pine Needles. The Pine Needles became a Shaft with Pine Needles, and the Long Straight Shaft was used up.";
const UNDO = "You took a Pine Needles from the Shaft with Pine Needles. It is now a Long Straight Shaft.";
const MISSING = 'Nothing happened: you see nothing called "Shaft with Pine Needles" here; close by: ';

// A missed lookup can locate both items when standing between them or on
// one of them. Insist on unambiguous, adjacent cardinal sightings only.
function seesPair(line: string, dx: number, dy: number): boolean {
  if (!line.startsWith(MISSING) || !line.endsWith(".")) return false;
  const nearby = line.slice(MISSING.length, -1).split(", ");
  function offset(item: string) {
    const matches = nearby.filter(s => s.startsWith(item + " "));
    if (matches.length !== 1) return null;
    switch (matches[0].slice(item.length + 1)) {
      case "here": return [0, 0];
      case "1 west": return [-1, 0];
      case "1 east": return [1, 0];
      case "1 south": return [0, -1];
      case "1 north": return [0, 1];
      default: return null;
    }
  }
  const shaft = offset(SHAFT), needles = offset(NEEDLES);
  return !!shaft && !!needles && shaft[0] - needles[0] === dx && shaft[1] - needles[1] === dy;
}

// Making a panel component is normally progress. Here the next command
// undoes the craft, then the two materials trade places. A full lap must
// trade them back, with the original pair of drop sites unchanged.
function pineReversal(turns: TraceTurn[], rows: (Receipt | null)[]) {
  const n = rows.length;
  if (n < 41 || rows[n - 2]?.line !== UNDO) return null;
  const site = (i: number) => {
    const m = /^You put the Pine Needles down at (\((-?\d+), (-?\d+)\))\.$/.exec(rows[i]?.line ?? "");
    return m && { site: m[1], x: +m[2], y: +m[3] };
  };
  const a = site(n - 1), b = site(n - 6);
  if (!a || !b || a.site === b.site) return null;
  const sites = [a, b], walked = turns[n - 4].name === "go";
  const route = [{ item: NEEDLES, site: a.site, located: true }, { item: SHAFT, site: b.site, located: true }];
  function uses(i: number, target: string, hand: string, line?: string) {
    const row = rows[i], args = turns[i].args;
    return row?.name === "use" && row.hand === hand && (!line || row.line === line) &&
      args.target === target && Object.keys(args).length === 1;
  }
  function dropped(i: number, at: string) {
    return rows[i]?.name === "drop" && rows[i]?.hand === "empty" &&
      Object.keys(turns[i].args).length === 0 && site(i)?.site === at;
  }
  let legs = 0;
  for (let i = n - 5; i >= 1; i -= 5) {
    const from = sites[legs % 2], to = sites[1 - legs % 2];
    const dx = from.x - to.x, dy = from.y - to.y;
    if (rows.slice(i - 1, i + 5).some(row => !undisturbed(row, route)) ||
        !dropped(i - 1, to.site) || !dropped(i + 4, from.site) ||
        !uses(i + 2, NEEDLES, "empty", JOIN) || !uses(i + 3, JOINED, NEEDLES, UNDO) ||
        !uses(i + (walked ? 0 : 1), SHAFT, SHAFT, "You picked up the Long Straight Shaft.")) break;
    if (walked) {
      // The walk alone is never evidence. Match its exact coordinate call to
      // the preceding needle drop, then require the successful craft and undo.
      const walk = rows[i + 1]!, args = turns[i + 1].args;
      if (walk.name !== "go" || (walk.line !== "You walked 1 tile." && walk.line !== `You walked 1 tile to ${to.site}.`) || walk.hand !== SHAFT ||
          Math.abs(dx) + Math.abs(dy) !== 1 || args.x !== to.x || args.y !== to.y || Object.keys(args).length !== 2) break;
    } else if (!uses(i, JOINED, "empty") || !seesPair(rows[i]!.line, dx, dy)) break;
    legs++;
  }
  const passes = Math.floor(legs / 2);
  if (passes < 4) return null;
  const key = PINE_REVERSAL + JSON.stringify([walked, sites.map(s => s.site).sort()]);
  return { key, passes, turns: passes * 10, items: [SHAFT, NEEDLES] };
}

/** A completed loop at the current decision, never a partial lap or an older stall.
 * Unlike the compressed history, this detector does not remove any utterances. */
export function repeatedWorkLoop(t: TraceSaved, draft: string):
    { key: string; passes: number; turns: number; items: string[] } | null {
  const n = t.turns.length;
  if (!t.opening || n < 12) return null;
  if (t.turns[n - 1].name === "use") return failedCoordinateUses(t.turns, draft);
  if (t.turns[n - 1].name !== "drop") return null;
  const rows = t.turns.map((turn, i) => receipt(turn, turn.world ?? (i === n - 1 ? draft : ""), true));
  if (t.turns[n - 2].name === "go") return carriedReturn(t.turns, rows);
  if (rows[n - 2]?.line === UNDO) return pineReversal(t.turns, rows);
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
      const touched = rows.slice(v.start, v.end).some(row => !undisturbed(row, cycle));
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
  return alternatingPickups(t.turns, draft);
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

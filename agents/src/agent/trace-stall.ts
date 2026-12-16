import { traceCallKey, type TraceTurn } from "./trace.ts";

const WALK = /^You walked \d+ tiles?(?: to \(-?\d+, -?\d+\))? and /;
const SWAP = /^You put (.+?) down at \((-?\d+), (-?\d+)\) and picked up (.+?) that was lying there\.$/;
const EXPIRING = /^(.+?) (?:at \((-?\d+), (-?\d+)\)|in your hands) (?:may (?:become .+|disappear) soon|(?:becomes .+ in|gone (?:in|within)) (?:about |less than )?[123] turns?)\.$/gm;

// A targeted drop onto a loose item swaps it. Distinguish a blocked pickup
// from an intentional exchange, and require two reversals on the same actual
// tile before suggesting empty hands in the absence of a care cue.
export function traceFreeHands(turns: readonly TraceTurn[], draft: string, heardCry: boolean) {
  let next: RegExpExecArray | null = null;
  for (let n = 0; n < 3; n++) {
    const t = turns.at(-1 - n);
    if (!t || t.recipe !== undefined || (t.name !== "drop" && t.name !== "pick_up_baby")) return null;
    const text = n ? t.world : draft;
    if (!text) return null;
    const line = text.split("\n", 1)[0].replace(WALK, "You ");
    if (t.name === "pick_up_baby" && line.startsWith("Nothing happened: your hands are full (holding "))
      return n ? "swap" : "blocked";
    const swap = t.name === "drop" && SWAP.exec(line);
    if (!swap || !text.split("\n").at(-1)?.startsWith("Hands: " + swap[4].replace(/^the /, "") + ". Food: ")) return null;
    if (heardCry) return "swap";
    if (swap[1] === swap[4] || (next && (next[1] !== swap[4] || next[4] !== swap[1] ||
        next[2] !== swap[2] || next[3] !== swap[3]))) return null;
    next = swap;
  }
  if ([...draft.matchAll(EXPIRING)].some(([, , x, y]) => !x || (x === next![2] && y === next![3]))) return null;
  return "reversal";
}

// Pair inverse changes by item and container, or by both sides of the transformation.
// A pickup, harvest or craft alone is never evidence of a stall.
function inverse(line: string): string | null {
  let m;
  if ((m = /^You took the (.+) out of the (.+)\.$/.exec(line))) return "+box:" + m[1] + ":" + m[2];
  if ((m = /^You put the (.+) into the (.+)\.$/.exec(line))) return "-box:" + m[1] + ":" + m[2];
  if ((m = /^You picked up the (.+)\.$/.exec(line))) return "+ground:" + m[1];
  if ((m = /^You put the (.+) down at \(-?\d+, -?\d+\)\.$/.exec(line))) return "-ground:" + m[1];
  if ((m = /^You took an? (.+?) from the (.+?)\. It is now an? (.+)\.$/.exec(line)))
    return "+split:" + m[1] + ":" + m[2] + ":" + m[3];
  if ((m = /^You used the (.+?) on the (.+?)\. The \2 became an? (.+?), and the \1 was used up\.$/.exec(line)))
    return "-split:" + m[1] + ":" + m[3] + ":" + m[2];
  return null;
}

// "It became" can refer to the tool itself. Require that the very same tool
// remains in hand and that the product is now visible at a specific tile.
function transformation(t: TraceTurn, line: string, hands: string, receipt: string) {
  const m = /^You used the (.+?) on the (.+?)\. It became an? (.+)\.$/.exec(line);
  if (!m) return null;
  const [, tool, before, after] = m;
  if (before === after || hands !== "Hands: " + tool) return null;
  const prefix = `Use ${tool} on ${after} at `;
  const option = receipt.split("\n").find(row => row.startsWith(prefix));
  const tile = option && /^\((-?\d+), (-?\d+)\): it becomes /.exec(option.slice(prefix.length));
  if (!tile) return null;
  const [, x, y] = tile;
  if ((t.args.x != null && t.args.x !== Number(x)) || (t.args.y != null && t.args.y !== Number(y))) return null;
  return { before, after, tool, x, y };
}

// A walk can bring the same reversible operation to a different tile each lap.
// Require three complete walk → join → undo laps. Within each pair both calls,
// the actual hand, and the visible options before, between and after must agree.
function assemblyPeriod(turns: readonly TraceTurn[], draft: string, key: string): number {
  const [, item, pile, base, extra] = key.split(":");
  if (!item || !pile || !base || extra != null || pile === base || pile === item) return 0;
  let i = turns.length - 1, period = 0;
  for (let n = 0; n < 3; n++) {
    const undo = turns[i], join = turns[i - 1];
    if (undo?.name !== "use" || join?.name !== "use" || undo.recipe !== undefined || join.recipe !== undefined) return 0;
    const { x, y } = undo.args;
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || join.args.x !== x || join.args.y !== y ||
        undo.args.target !== pile || join.args.target !== base) return 0;
    const tile = `(${x}, ${y})`;
    const make = `Use ${item} on ${base} at ${tile}: uses up ${item}, it becomes ${pile}.`;
    const take = `Use bare hands on ${pile} at ${tile}: get ${item}, it becomes ${base}.`;
    const safe = (text: string, hand: string) => text.split("\n").at(-1)?.startsWith(`Hands: ${hand}. Food: `) &&
      !/\b(?:baby|babies|birth|crying|hunger|very hungry|starving|fed|nursing|wound|gave|handed|said)\b|changed the tile|next to you/i.test(text) &&
      !text.split("\n").some(row => row.startsWith("Meanwhile:") && [item, pile, base, tile].some(name => row.includes(name))) &&
      ![...text.matchAll(EXPIRING)].some(([, name, a, b]) => !a || (Number(a) === x && Number(b) === y) || [item, pile, base].includes(name));
    const made = join.world ?? "", undone = undo.world ?? (n === 0 ? draft : "");
    if (inverse(made.split("\n", 1)[0].replace(WALK, "You ")) !== "-" + key.slice(1) ||
        inverse(undone.split("\n", 1)[0]) !== key || !safe(made, "empty") || !safe(undone, item) ||
        !made.split("\n").includes(take) || !undone.split("\n").includes(make)) return 0;
    i -= 2;
    if (!turns[i]?.world?.split("\n").includes(make)) return 0;
    let walks = 0;
    while (turns[i]?.name === "go") {
      const move = turns[i--]!;
      if (++walks > 2 || move.recipe !== undefined || !move.world || !safe(move.world, item) ||
          !/^You walked \d+ tiles? to (?:[^\n]* )?\(-?\d+, -?\d+\)\./.test(move.world)) return 0;
    }
    if (!walks) return 0;
    if (n === 0) period = walks + 2;
  }
  return period;
}

/** A repeated suffix in the actual trace. The current draft is the most recent receipt. */
export function traceStall(turns: readonly TraceTurn[], draft: string): number {
  if (/crying with hunger|You gave birth|You are (?:very hungry|starving)\b|Hands: (?:taken by a wound|[^.\n]*\(your baby\))/.test(draft)) return 0;
  const steps: {
    key: string; failed: boolean; change: string | null; survey: boolean; unknown: boolean;
    speech: boolean; speechSafe: boolean; hands: string; walk: boolean;
    retryKey: string; refused: boolean; edge: ReturnType<typeof transformation>;
  }[] = [];
  const timers = [...draft.matchAll(EXPIRING)];
  for (let i = turns.length - 1; i >= 0 && steps.length < 36; --i) {
    const t = turns[i]!;
    if (t.recipe !== undefined) break;
    if (t.name === "think") continue;
    const speech = t.name === "say";
    if (!speech && !["go", "look", "use", "drop"].includes(t.name)) break;
    const receipt = t.world ?? (i === turns.length - 1 ? draft : "");
    let line = receipt.split("\n", 1)[0];
    if (!line) break;
    if (speech && (typeof t.args.text !== "string" || !t.args.text ||
        line !== `You said "${t.args.text.toUpperCase()}" again.`)) break;
    if (timers.some(([, item, x, y]) => !x || (t.args.x === Number(x) && t.args.y === Number(y))
        || String(t.args.target ?? "").toLowerCase() === item.toLowerCase())) break;
    const interaction = t.name === "use" || t.name === "drop";
    if (interaction) {
      const refusal = line.indexOf("Nothing happened:");
      line = refusal < 0 ? line.replace(WALK, "You ") : line.slice(refusal);
    }
    const failed = line.startsWith("Nothing happened:");
    let change = interaction && !failed ? inverse(line) : null;
    const swap = t.name === "drop" && SWAP.exec(line);
    if (swap) {
      // Only a reverse swap of the same two objects on the same actual tile cancels
      // this change. A named drop can resolve to different tiles on different turns.
      const [, put, x, y, took] = swap;
      if (put === took || /^(?:the )?nothing$/.test(put) || /^(?:the )?nothing$/.test(took)) break;
      if (timers.some(([, , tx, ty]) => tx === x && ty === y)) break;
      change = put < took ? "+swap:" + JSON.stringify([x, y, put, took]) : "-swap:" + JSON.stringify([x, y, took, put]);
    }
    const unknown = interaction && !failed && !change;
    const survey = t.name === "look" && /^You are at \(-?\d+, -?\d+\)/.test(line);
    if (t.name === "look" && !survey) break;
    const call = traceCallKey(t), key = call + "\n" + line;
    // A repeated failed attempt can still leave items on different nearby tiles.
    // Keep every call, every use and every refusal. Only successful movement,
    // survey and placement locations can vary. Hands must match throughout.
    // A simultaneous placement can exchange objects despite a plain drop receipt.
    const status = receipt.slice(receipt.lastIndexOf("\n") + 1);
    const hands = status.startsWith("Hands: ") ? status.split(". Food:", 1)[0] : "";
    const retryKey = hands ? (failed || t.name === "use" ? key : call) + "\n" + hands : "";
    const edge = unknown && t.name === "use" ? transformation(t, line, hands, receipt) : null;
    // Only an unchanged request amid identical walks and refusals may cross a
    // speech boundary. Leave replies, care cues and intervening thoughts alone.
    const walk = t.name === "go" && /^You walked \d+ tiles? to \(-?\d+, -?\d+\)\.$/.test(line);
    const speechSafe = (speech || walk || (interaction && failed)) &&
      i === turns.length - 1 - steps.length &&
      !/\b(?:baby|babies|birth|hungry|hunger|starving|fed|feed|nursing|wound)\b|^You said "F+"/i.test(receipt) &&
      !/\bsaid "/.test(receipt.slice(line.length));
    steps.push({ key, failed, change, survey, unknown, retryKey, refused: interaction && failed, edge, speech, speechSafe, hands, walk });
  }
  for (let p = 1; p <= 8 && 2 * p <= steps.length; p++) {
    const lap = steps.slice(0, p);
    if (lap.some(s => s.speech || (s.unknown && !s.edge))) break;
    if (!lap.every((s, i) => s.key === steps[p + i]!.key)) continue;
    if (lap.some(s => s.edge)) {
      // Steps run newest first. Every product must be the next input, including
      // across the lap boundary. Require the same visible tile on both laps.
      const first = lap[0]!.edge;
      if (!first) break;
      if (timers.some(([, , x, y]) => x === first.x && y === first.y)) break;
      if (steps.slice(0, 2 * p).every(({ edge }, i) => edge && edge.tool === first.tool &&
          edge.x === first.x && edge.y === first.y && edge.before === lap[(i + 1) % p]!.edge?.after)) return p;
      continue;
    }
    const balance = new Map<string, number>();
    for (const { change } of lap) {
      if (!change) continue;
      const item = change.slice(1);
      balance.set(item, (balance.get(item) ?? 0) + (change[0] === "+" ? 1 : -1));
    }
    if ([...balance.values()].some(n => n !== 0)) continue;
    if (lap.some(s => s.failed) || balance.size) return p;
    // The repeated looks must place the player at the same actual locations on both laps.
    if (lap.some(s => s.survey) && lap.some(s => !s.survey)) return p;
  }
  // Without a proven reversal, require three complete laps with the same failed
  // use or drop in the same position. Productive repetition alone never qualifies.
  for (let p = 2; 3 * p <= steps.length; p++) {
    const lap = steps.slice(0, p);
    if (lap.some(s => s.speech) && (!lap.some(s => s.walk) || lap.filter(s => s.speech).length !== 1 ||
        !steps.slice(0, 3 * p).every((s, i) => s.speechSafe && s.hands === lap[0]!.hands && s.key === lap[i % p]!.key))) continue;
    if (lap.some(s => s.refused) && lap.every((s, i) =>
      s.retryKey && s.retryKey === steps[p + i]!.retryKey && s.retryKey === steps[2 * p + i]!.retryKey)) return p;
  }
  const last = steps[0]?.change;
  return last?.startsWith("+split:") ? assemblyPeriod(turns, draft, last) : 0;
}

interface MaterialStep {
  key: string;
  hands: string;
  from?: string;
  to?: string;
  pickup?: string;
  placed?: string;
  target?: string;
  temporary?: boolean;
  walkingTo?: string;
}

// Only infer a tile transformation when the resulting hand agrees with the
// receipt. In particular, "it became" can refer to the held item instead.
function materialStep(t: TraceTurn, text: string): MaterialStep | null {
  const hands = /(?:^|\n)Hands: (.+?)\. Food: \d+ of \d+\. Heat: [^\n]+$/.exec(text)?.[1];
  if (!hands || t.recipe !== undefined || /changed the tile|You gave birth|crying (?:with hunger|for food)|Hands: (?:taken by a wound|[^.\n]*\(your baby\))/.test(text)) return null;
  const call = traceCallKey(t);
  if (t.name === "go") return { key: call, hands, walkingTo: String(t.args.target ?? "") };
  if (t.name === "look") return { key: call, hands };
  if (t.name !== "use" && t.name !== "drop") return null;
  const line = text.split("\n", 1)[0].replace(WALK, "You ").replace(/^You walked \d+ tiles?\. Nothing happened:/, "Nothing happened:");
  // Walking to the next free spot can change a plain drop or swap position.
  // Keep explicit coordinates in the call and both object names in the receipt.
  const key = call + "\n" + (t.name === "drop" ? line.replace(/ down at \(-?\d+, -?\d+\)/, " down") : line);
  const step = { key, hands };
  if (line.startsWith("Nothing happened:")) return step;
  let m;
  if (t.name === "drop") {
    if ((m = /^You put the (.+) down at \(-?\d+, -?\d+\)\.$/.exec(line)) && hands === "empty")
      return { ...step, placed: m[1], target: t.args.x == null && t.args.y == null ? String(t.args.target ?? "") : undefined };
    if ((m = SWAP.exec(line)) && hands === m[4].replace(/^the /, "")) return step;
    return null;
  }
  if ((m = /^You picked up the (.+)\.$/.exec(line)) && hands === m[1]) {
    const temporary = text.split("\n").some(row => row.startsWith(hands + " in your hands gone "));
    return { ...step, pickup: hands, target: typeof t.args.target === "string" ? t.args.target : "", temporary };
  }
  if ((m = /^You used (?:the (.+?)|your hands) on the (.+?)\. It became an? (.+)\.$/.exec(line)) && hands === (m[1] ?? "empty"))
    return { ...step, from: m[2], to: m[3] };
  if ((m = /^You used the (.+?) on the (.+?)\. The \2 became an? (.+?), and (?:the \1 was used up|you now hold an? (.+))\.$/.exec(line)) && hands === (m[4] ?? "empty"))
    return { ...step, from: m[2], to: m[3] };
  if ((m = /^You took an? (.+?) from the (.+?)\. It is now an? (.+)\.$/.exec(line)) && hands === m[1])
    return { ...step, from: m[2], to: m[3] };
  return null;
}

/**
 * A second, slower trigger for successful but circular work. Repeated calls
 * alone aren't enough. Require a closed chain of products, or at least four
 * pickups of a perishable item from another named source and plain drops.
 * This last case can be intentional stockpiling. Describe only the result,
 * without saying the player failed or preventing another collection.
 */
export function traceMaterialLoop(turns: readonly TraceTurn[], draft: string) {
  if (turns.length < 4 || turns.at(-1)?.name === "think" ||
      /crying (?:with hunger|for food)|You gave birth|is hungry,|will be getting hungry|Hands: (?:taken by a wound|[^.\n]*\(your baby\))/.test(draft)) return null;
  const timers = [...draft.matchAll(EXPIRING)];
  // Urgent food advice is already present. After two complete craft
  // reversals, hide copyable explanations but add no competing prompt.
  const hungry = /You are (?:very hungry|starving)\b/.test(draft);
  const minimum = hungry ? 2 : 3;
  const steps: MaterialStep[] = [];
  for (let i = turns.length - 1; i >= 0 && steps.length < 56; --i) {
    const t = turns[i]!;
    if (t.name === "think" && t.recipe === undefined) continue;
    if (timers.some(([, item, x, y]) => !x || (t.args.x === Number(x) && t.args.y === Number(y))
        || String(t.args.target ?? "").toLowerCase() === item.toLowerCase())) break;
    const text = t.world ?? (i === turns.length - 1 ? draft : "");
    const step = materialStep(t, text);
    if (!step || timers.some(([, item, x, y]) =>
      item === step.from || item === step.to || (t.name === "drop" && text.split("\n", 1)[0].includes(" down at (" + x + ", " + y + ")")))) break;
    steps.push(step);
  }
  for (let p = 2; p <= 14 && minimum * p <= steps.length; p++) {
    let n = p;
    while (n < steps.length && steps[n].key === steps[n % p].key && steps[n].hands === steps[n % p].hands) n++;
    const laps = Math.floor(n / p);
    if (laps < minimum) continue;
    const lap = steps.slice(0, p).reverse();
    const edges = lap.filter(step => step.from);
    let result: string;
    if (edges.length >= 2 && edges.every((e, i) => e.from !== e.to && e.to === edges[(i + 1) % edges.length].from)) {
      const chain = [edges[0].from, ...edges.map(e => e.to)].join(" → ");
      result = chain.length <= 135 ? "Your changes cycled through " + chain + "." : "Your changes returned to the original kind of item.";
    } else {
      const picks = lap.filter(s => s.pickup), drops = lap.filter(s => s.placed);
      const take = picks[0];
      if (laps < 4 || edges.length || picks.length !== 1 || drops.length !== 1 || !take.target ||
          drops[0].target === undefined || !["", take.pickup, take.target].includes(drops[0].target) ||
          take.target.toLowerCase() === take.pickup!.toLowerCase() || take.pickup !== drops[0].placed ||
          lap.some(s => s.walkingTo !== undefined && s.walkingTo !== take.target) ||
          !steps.slice(0, n).some(s => s.temporary) ||
          !lap.every(s => s.pickup || s.placed || s.hands === "empty" || s.hands === take.pickup)) continue;
      result = "The item you keep picking up and putting down is " + take.pickup + ".";
    }
    const check = laps >= 5 ? "If you wanted a different result, change your approach now." : "Is this the result you wanted?";
    return { period: p, laps, note: hungry ? "" : `You repeated the same ${p}-step pattern at least ${laps} times. ${result} ${check}` };
  }
  return null;
}

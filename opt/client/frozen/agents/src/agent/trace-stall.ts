import { traceCallKey, type TraceTurn } from "./trace.ts";

const WALK = /^You walked \d+ tiles?(?: to \(-?\d+, -?\d+\))? and /;
const SWAP = /^You put (.+?) down at \((-?\d+), (-?\d+)\) and picked up (.+?) that was lying there\.$/;
const EXPIRING = /^(.+?) (?:at \((-?\d+), (-?\d+)\)|in your hands) (?:may (?:become .+|disappear) soon|becomes .+ within 1 turn, possibly sooner|(?:becomes .+ in|gone (?:in|within)) (?:about |less than )?[123] turns?(?:, possibly sooner| \((?:about |<)\d+\.\d game s\))?)\.$/gm;

// Pair inverse changes by item and container, or by both sides of the transformation.
// A pickup, harvest or craft alone is never evidence of a stall.
function inverse(line: string): string | null {
  let m;
  if ((m = /^You took the (.+) out of the (.+)\.$/.exec(line))) return "+box:" + m[1] + ":" + m[2];
  if ((m = /^You put the (.+) into the (.+)\.$/.exec(line))) return "-box:" + m[1] + ":" + m[2];
  if ((m = /^You picked up the (.+)\.$/.exec(line))) return "+ground:" + m[1];
  if ((m = /^You put the (.+) down at \(-?\d+, -?\d+\)\.$/.exec(line))) return "-ground:" + m[1];
  if ((m = /^You removed the Snare from the (.+?)\. It is now an? (.+)\.$/.exec(line)))
    return "+split:Snare:" + m[1] + ":" + m[2].split(" (rabbit ")[0];
  if ((m = /^You set the Snare on the (.+?)\. It is now an? (.+)\.$/.exec(line)))
    return "-split:Snare:" + m[2] + ":" + m[1].split(" (rabbit ")[0];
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
export function traceStall(turns: readonly TraceTurn[], draft: string, matchHeldMiss = false): number {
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
    // On three complete laps, the same held object can keep getting
    // mistaken for a second copy on the ground. Dropping other items
    // changes the nearby list. Ignore just that list for this comparison.
    // The player still sees the entire receipt. Two-lap and speech
    // checks continue to use the original, stricter key.
    const missing = matchHeldMiss && failed && t.name === "use" && typeof t.args.target === "string"
      ? /^(Nothing happened: you see nothing called "([^";]+)" on the ground here; you are holding the \2); close by: .+$/.exec(line)
      : null;
    const outcome = missing && missing[2] === t.args.target && hands === "Hands: " + missing[2]
      ? call + "\n" + missing[1] : key;
    const retryKey = hands ? (failed || t.name === "use" ? outcome : call) + "\n" + hands : "";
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

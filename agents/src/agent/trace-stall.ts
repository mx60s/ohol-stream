import { traceCallKey, type TraceTurn } from "./trace.ts";

const WALK = /^You walked \d+ tiles?(?: to \(-?\d+, -?\d+\))? and /;
const SWAP = /^You put (.+?) down at \((-?\d+), (-?\d+)\) and picked up (.+?) that was lying there\.$/;
const EXPIRING = /^(.+?) (?:at \((-?\d+), (-?\d+)\)|in your hands) (?:may (?:become .+|disappear) soon|(?:becomes .+ in|gone (?:in|within)) (?:about |less than )?[123] turns?)\.$/gm;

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

/** A repeated suffix in the actual trace. The current draft is the most recent receipt. */
export function traceStall(turns: readonly TraceTurn[], draft: string): number {
  if (/crying with hunger|You gave birth|You are (?:very hungry|starving)\b|Hands: (?:taken by a wound|[^.\n]*\(your baby\))/.test(draft)) return 0;
  const steps: { key: string; failed: boolean; change: string | null; survey: boolean; unknown: boolean; retryKey: string; refused: boolean }[] = [];
  const timers = [...draft.matchAll(EXPIRING)];
  for (let i = turns.length - 1; i >= 0 && steps.length < 36; --i) {
    const t = turns[i]!;
    if (t.recipe !== undefined) break;
    if (t.name === "think") continue;
    if (!["go", "look", "use", "drop"].includes(t.name)) break;
    const receipt = t.world ?? (i === turns.length - 1 ? draft : "");
    let line = receipt.split("\n", 1)[0];
    if (!line) break;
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
    steps.push({ key, failed, change, survey, unknown, retryKey, refused: interaction && failed });
  }
  for (let p = 1; p <= 8 && 2 * p <= steps.length; p++) {
    const lap = steps.slice(0, p);
    if (lap.some(s => s.unknown)) break;
    if (!lap.every((s, i) => s.key === steps[p + i]!.key)) continue;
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
    if (lap.some(s => s.refused) && lap.every((s, i) =>
      s.retryKey && s.retryKey === steps[p + i]!.retryKey && s.retryKey === steps[2 * p + i]!.retryKey)) return p;
  }
  return 0;
}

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
  const steps: { key: string; failed: boolean; change: string | null; survey: boolean }[] = [];
  const timers = [...draft.matchAll(EXPIRING)];
  for (let i = turns.length - 1; i >= 0 && steps.length < 16; --i) {
    const t = turns[i]!;
    if (t.recipe !== undefined) break;
    if (t.name === "think") continue;
    if (!["go", "look", "use", "drop"].includes(t.name)) break;
    let line = (t.world ?? (i === turns.length - 1 ? draft : "")).split("\n", 1)[0];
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
    if (interaction && !failed && !change) break;
    const survey = t.name === "look" && /^You are at \(-?\d+, -?\d+\)/.test(line);
    if (t.name === "look" && !survey) break;
    steps.push({ key: traceCallKey(t) + "\n" + line, failed, change, survey });
  }
  for (let p = 1; 2 * p <= steps.length; p++) {
    const lap = steps.slice(0, p);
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
  return 0;
}

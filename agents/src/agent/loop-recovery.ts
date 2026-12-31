import { ALTERNATING_PICKUPS, CARRIED_RETURN, FAILED_USES, PINE_REVERSAL } from "./repeated-work.ts";
import { meanwhileText, peopleAround, type ViewCtx } from "./traceview.ts";

/** Only completed forced reflections count. The index is the number of choices
 * before the forced think, including any window cuts. */
export type LoopRecord = { key: string; recoveries: number; at: number };
export const REVIEW_REFLECTION = "review-reflection";

// repeatedWorkLoop requires at least twelve decisions. Allow the forced think
// and up to three other choices (e.g. a meal or a look) between complete runs.
const MIN_TURNS = 12;
const MAX_GAP = 4;

export function readLoopRecord(value: unknown, now: number): LoopRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Number.isSafeInteger(now)) return;
  const { key, recoveries, at } = value as Partial<LoopRecord>;
  if (typeof key !== "string" || !key.trim() || /[\r\n]/.test(key) ||
      (recoveries !== 1 && recoveries !== 2) || typeof at !== "number" ||
      !Number.isSafeInteger(at) || at > now || at < MIN_TURNS * recoveries + recoveries - 1) return;
  return { key, recoveries, at };
}

function recurrence(previous: LoopRecord | undefined, key: string, now: number, turns: number): number {
  if (!previous || previous.key !== key || !Number.isSafeInteger(turns) || turns < MIN_TURNS) return 0;
  const gap = now - turns - previous.at;
  return gap >= 1 && gap <= MAX_GAP ? previous.recoveries : 0;
}

/** A third, entirely new repetition is required after two completed recoveries.
 * The caller clears earlier evidence as soon as a productive action succeeds. */
export function planRecovery(previous: LoopRecord | undefined, key: string, now: number, turns: number): "reflect" | "retire" {
  // Carried returns, alternating pickups and reversible assembly warrant reflection only.
  if (key === FAILED_USES || key === REVIEW_REFLECTION || key.startsWith(CARRIED_RETURN)) return "reflect";
  return recurrence(previous, key, now, turns) === 2 ? "retire" : "reflect";
}

export function recordRecovery(previous: LoopRecord | undefined, key: string, now: number, turns: number): LoopRecord {
  if (previous && now <= previous.at) return previous;
  return { key, recoveries: recurrence(previous, key, now, turns) ? 2 : 1, at: now };
}

/** Report what the character actually saw, using the normal per-person names
 * and relative locations. A recent action is not evidence of an ongoing goal. */
export function nearbyActivity(c: ViewCtx, cycleMs: number): string {
  if (!Number.isFinite(cycleMs) || cycleMs <= 0) return "";
  const now = c.w.now();
  const nearby = new Set(peopleAround(c).map(p => p.id));
  // meanwhileText normally includes every event involving one's children.
  // Keep just the latest for each of them here, as for other neighbors.
  const latest = new Map<number, (typeof c.w.seen)[number]>();
  for (const event of c.w.seen) {
    if (event.kind !== "did" && event.kind !== "tried" && event.kind !== "ate") continue;
    const id = event.people[0]?.id;
    if (!nearby.has(id) || event.t > now || now - event.t > 5 * cycleMs) continue;
    if ((latest.get(id)?.t ?? -Infinity) <= event.t) latest.set(id, event);
  }
  const text = meanwhileText(c, { heard: [], alerts: [], othersActions: true, seen: [...latest.values()] });
  return text?.replace(/^Meanwhile:/, "You saw this nearby in the last five turns.") ?? "";
}

export function loopRecap(items: string[], passes: number, turns: number, key?: string): string {
  if (key === REVIEW_REFLECTION)
    return "Take a moment to look around and consider what you would like to do next.";
  if (key === FAILED_USES)
    return `You tried to use things on different tiles over the last ${turns} actions. None of those attempts worked.`;
  if (key?.startsWith(PINE_REVERSAL))
    return `Over the last ${turns} actions, you combined a Long Straight Shaft and Pine Needles ${passes * 2} times and immediately separated them each time. Both materials ended up back where they started.`;
  const objects = items.length === 1 ? items[0] : items.slice(0, -1).join(", ") + " and " + items.at(-1);
  if (key?.startsWith(ALTERNATING_PICKUPS))
    return `Over the last ${turns} actions, you picked up and put down the ${objects} ${passes} times each.`;
  const returned = items.length === 1 ? "put it back in the same place" : "put each back in the same place";
  return `Over the last ${turns} actions, you repeated the same sequence ${passes} times. Each time you picked up the ${objects} and ${returned}.`;
}

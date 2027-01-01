import type { GameData, Transition } from "./gameData.ts";

// OneLifeData7/categories/<id>.txt probSet weights as percentages. The
// server dump retains the category ID but omits its member list.
type Chance = [id: number, percent: number];
const sets = new Map<number, { sources: number[]; results: Chance[] }>([
  [2095, { sources: [2101], results: [[2092, 2.5], [2091, 15], [2094, 60], [2097, 15], [2098, 7.5]] }],
  [2811, { sources: [2810], results: [[2813, 75], [2812, 20], [2824, 5]] }],
  [3221, { sources: [1195], results: [[1196, 80], [3220, 20]] }],
  [3233, { sources: [3232], results: [[1196, 20], [3220, 80]] }],
  [2328, { sources: [2303, 2331], results: [[2304, 80], [2306, 20]] }],
]);

export function isOutcomeSet(id: number) {
  return sets.has(id);
}

function outcomes(gd: GameData, t: Transition) {
  const set = sets.get(t.newTarget);
  if (!set?.sources.includes(t.target) || t.actor !== -1 || t.move || t.autoDecaySeconds <= 0 ||
      gd.transition(-1, t.target) !== t || !set.results.every(([id]) => gd.get(id))) return;
  return set.results;
}

export function outcomeText(gd: GameData, t: Transition): string | undefined {
  const results = outcomes(gd, t);
  if (results) return `random result (${results.map(([id, percent]) => `${percent}% ${gd.name(id)}`).join(", ")})`;
}

// Extend only unreachable branches. Keep the real timer, which can yield
// several different products, as the producer of each possible result.
const cache = new WeakMap<GameData, Map<number, Transition>>();

function build(gd: GameData) {
  const paths = new Map<number, Transition>();
  const queue: number[] = [];
  const known = (id: number) => id <= 0 || Number.isFinite(gd.depth(id)) || paths.has(id);
  function add(id: number, t: Transition) {
    if (known(id) || !gd.get(id) || gd.get(id)?.parent || gd.isPlaceholder(id) || isOutcomeSet(id)) return;
    paths.set(id, t);
    queue.push(id);
  }
  function expand(t: Transition) {
    if (isOutcomeSet(t.newTarget)) {
      for (const [result] of outcomes(gd, t) ?? []) add(result, t);
    } else {
      add(t.newTarget, t);
      add(t.newActor, t);
    }
  }
  for (const { sources } of sets.values()) for (const id of sources) {
    const t = gd.transition(-1, id);
    if (t && known(id) && isOutcomeSet(t.newTarget)) expand(t);
  }
  for (const id of queue) {
    for (const t of [...gd.usesAsActor(id), ...gd.usesAsTarget(id)]) {
      if (!known(t.actor) || !known(t.target) || t.actor < -1 || !t.target ||
          t.lastUseActor || t.lastUseTarget || gd.transition(t.actor, t.target) !== t ||
          gd.get(t.actor)?.parent || gd.get(t.target)?.parent ||
          gd.isPlaceholder(t.actor) || gd.isPlaceholder(t.target)) continue;
      if (t.actor === -1 && (t.move || t.autoDecaySeconds <= 0)) continue;
      if (t.target === -1 && gd.groundUse(t.actor) !== t) continue;
      // Cast poles and nets decay in hand even though marked permanent.
      // The wet rig clears its own blocker. Other fixed objects cannot be tools.
      if (t.actor > 0 && gd.isPermanent(t.actor) && ![2097, 2098, 2100, 2812, 2817].includes(t.actor) &&
          !(t.actor === 4749 && t.target === -1)) continue;
      expand(t);
    }
  }
  return paths;
}

export function outcomeProducer(gd: GameData, id: number): Transition | undefined {
  if (Number.isFinite(gd.depth(id))) return;
  let paths = cache.get(gd);
  if (!paths) cache.set(gd, paths = build(gd));
  return paths.get(id);
}

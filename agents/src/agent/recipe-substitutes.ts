import type { GameData, Transition } from "../game/gameData.ts";
import type { Thing } from "./traceview.ts";

// A reversible stack is storage. Unlike a recipe that spends two copies,
// stacking alone is no reason to suggest creating a second item.
export function stackFor(gd: GameData, item: number): number | undefined {
  const pair = item > 0 && gd.transition(item, item);
  if (pair && pair.newTarget > 0 && gd.transition(0, pair.newTarget)?.newActor === item)
    return gd.base(pair.newTarget);
}

// Verify the exact pile variant in view. Taking one must leave a
// remainder that recombines with that one item to restore the same pile.
// The ground index groups use counts, so the lookup key is the base ID.
export function fromStack(gd: GameData, item: number, pile: Thing, age: number): Transition | undefined {
  if (gd.isFood(item) || gd.get(item)?.numSlots || gd.get(pile.id)?.numSlots ||
      (gd.get(item)?.minPickupAge ?? 0) > age || gd.transition(-1, item) || gd.transition(-1, pile.id)) return;
  const take = gd.transition(0, pile.id);
  if (!take || take.newActor !== item || take.newTarget <= 0 || take.lastUseTarget || take.lastUseActor || take.move) return;
  const put = gd.transition(item, take.newTarget);
  if (!put || put.newActor || put.newTarget !== pile.id || put.lastUseTarget || put.lastUseActor || put.move) return;
  return { ...take, target: gd.base(pile.id) };
}

// An empty fixture can itself yield a finished vessel. A nonempty one
// dispatches to take-out, so callers must first check the actual contents.
export function vesselHarvest(gd: GameData, t: Transition): boolean {
  return t.actor === 0 && gd.isPermanent(t.target) && !!gd.get(t.target)?.numSlots &&
    !!gd.get(t.newActor)?.numSlots && gd.depth(t.target) < gd.depth(t.newActor);
}

/** A local replacement for one missing step, never a new recipe search.
 * Only substitute an existing tool, an equivalent fixed source, or a
 * visible pair that directly assembles a missing vessel. The rest of the
 * recipe continues to request the exact product it originally called for. */
export function substitute(gd: GameData, t: Transition, makes: number, held: number, age: number,
    ground: ReadonlyMap<number, Thing[]>, work: readonly { t: Transition; makes: number }[]) {
  if (t.target <= 0 || !gd.isPermanent(t.target)) return;
  const hand = gd.base(held);
  const has = (id: number) => hand === id || ground.has(id);
  const assemble = vesselHarvest(gd, t);
  const source = t.actor > 0 && t.newActor === makes && has(t.actor);
  const replaceTool = t.actor > 0 && t.newTarget === makes && !has(t.actor);
  if ((!assemble && !source && !replaceTool) || (!replaceTool && ground.has(t.target))) return;
  const here = [...ground.values()].map(items => items[0].id);
  let best: { use: Transition; score: number } | undefined;
  for (const actor of [held, ...here]) {
    const a = gd.base(actor);
    if (actor <= 0 || gd.isPermanent(actor) || gd.isFood(actor) || gd.isPlaceholder(actor) || gd.isPerson(actor) || gd.isOwnable(actor) || gd.condition(actor) ||
        (actor !== held && (gd.transition(0, actor) || age < (gd.get(actor)?.minPickupAge ?? 0)))) continue;
    if (source ? a !== t.actor : gd.get(actor)?.numSlots) continue;
    for (const use of gd.usesAsActor(actor)) {
      if (use.newTarget !== makes && use.newActor !== makes) continue;
      const b = gd.base(use.target);
      if (use.target <= 0 || use.move || use.lastUseActor || use.lastUseTarget || gd.get(use.target)?.numSlots ||
          gd.isPlaceholder(use.target) || gd.isPerson(use.target) || gd.isOwnable(use.target) ||
          age < (gd.get(use.newActor)?.minPickupAge ?? 0) || gd.transition(actor, use.target) !== use ||
          [use.newActor, use.newTarget].some(id => id && (!gd.get(id) || gd.isPlaceholder(id) || gd.isPerson(id)))) continue;
      if (replaceTool) {
        // The original fixed target may still need to be made. Keep that
        // demand. Never regard an alternate tool as the target itself.
        if (b !== t.target || use.newTarget !== makes || (ground.get(b)?.[0]?.id ?? t.target) !== use.target) continue;
        if (gd.base(use.newActor) !== a) {
          // A consumable can replace a consumable on a visible target.
          // Don't sacrifice a more advanced item for a cheaper component.
          if (!use.newActor && (t.newActor || !ground.has(b))) continue;
          if (gd.depth(a) > gd.depth(makes) || (use.newActor && gd.depth(a) === gd.depth(makes))) continue;
        }
      } else if (source) {
        if (!gd.isPermanent(use.target) || use.newActor !== makes || ground.get(b)?.[0]?.id !== use.target) continue;
      } else {
        if (use.newTarget !== makes || gd.isPermanent(use.target) || gd.isFood(use.target)) continue;
        const i = Number(a === b && hand !== a);
        if (!(hand === b && a !== b) && ground.get(b)?.[i]?.id !== use.target) continue;
      }
      // Do not spend a sole tool assigned to later work unless its returned
      // state can still perform that work. Check the actual transition again
      // after each action, including transitions on partial-use tools.
      const assigned = (id: number) => work.some(s => s.t.actor === id || s.t.target === id);
      if (gd.base(use.newTarget) !== b && assigned(b)) continue;
      if (gd.base(use.newActor) !== a && work.some(s => s.t.target === a ||
          (s.t.actor === a && (!use.newActor || gd.transition(use.newActor, s.t.target)?.newTarget !== s.makes)))) continue;
      const score = Number(gd.base(use.newActor) === a) * 2 + Number(actor === held);
      if (!best || best.score < score) best = { use, score };
    }
  }
  if (!best) return;
  const { use } = best;
  // Demand and location indexes use base IDs. Choice rendering rechecks
  // both concrete IDs against the transition table before showing a use.
  return { ...use, actor: gd.base(use.actor), target: gd.base(use.target) };
}

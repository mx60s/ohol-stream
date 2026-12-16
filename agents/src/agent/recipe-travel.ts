import { VIEW_RADIUS } from "../config.ts";
import type { GameData, Transition } from "../game/gameData.ts";
import { placeWhere, type Places, type Thing } from "./traceview.ts";

type Spot = [number, number];
const args = ([x, y]: Spot) => JSON.stringify({ x, y });
const at = (p: Thing): Spot => [p.x, p.y];
const dist = (a: Spot, b: Spot) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));

export function firstAction(gd: GameData, item: Thing, hand: number): string {
  if (hand && gd.get(item.id)?.numSlots) return 'To pick up ' + item.name + ', first call drop with {} to free your hands.';
  return hand ? `To swap, call drop with ${args(at(item))}. An untargeted drop leaves your hands empty.`
    : `To pick up ${item.name}, call use with ${args(at(item))}. Walking alone leaves hands empty.`;
}

// Showing a distant coordinate before pickup encouraged repeated walks
// between two known sites. Keep the local action specific. The route is
// recomputed from the next observation, once the item is actually held.
function beforeTravel(gd: GameData, item: Thing, hand: number): string {
  const take = hand && !gd.get(item.id)?.numSlots
    ? `To swap for ${item.name}, call drop with ${args(at(item))}.`
    : firstAction(gd, item, hand);
  return `Walking now leaves ${item.name} behind. ${take}`;
}

/** Short errands within a familiar area. Work from the player's sightings alone.
 * A sighting may delay replacing an item. It can never start a timer or count
 * as in hand, in sight, or ready to use. Look again after each step. */
export function errands(gd: GameData, places: Places | undefined, pos: Spot, age: number,
    hand: number, ground: Map<number, Thing[]>) {
  const nearby = new Map<number, Spot[]>();
  function seen(id: number) {
    if (!places || id <= 0) return [];
    if (!nearby.has(id)) {
      const p = places[gd.name(id)];
      const stable = p?.id === id && !gd.transition(-1, id) && !gd.isOwnable(id) && !gd.condition(id) && !gd.get(id)?.numSlots;
      nearby.set(id, stable ? p.at.filter(a => dist(a, pos) > VIEW_RADIUS && dist(a, pos) <= (gd.depth(id) >= 4 ? 5 : 3) * VIEW_RADIUS)
        .sort((a, b) => dist(a, pos) - dist(b, pos)) : []);
    }
    return nearby.get(id)!;
  }
  function portable(id: number) {
    // A vessel is usable only when actually seen empty. Sightings alone
    // never tell us whether an offscreen vessel still has free space.
    return id > 0 && !gd.isPermanent(id) && (!gd.get(id)?.numSlots || hand === id || ground.has(id)) && !gd.transition(0, id)
      && !gd.transition(-1, id) && (gd.get(id)?.minPickupAge ?? 0) <= age;
  }
  const line = (id: number, a: Spot) => `${gd.name(id)} last seen ${placeWhere(pos, a)} (may be gone).`;
  const walk = (a: Spot) => `To check, call go with ${args(a)}.`;
  const trips: { score: number; text: string }[] = [];
  // Take a loose item with you to the other half. When the needed tool is
  // elsewhere, the loose target can be carried there and swapped for it.
  function pair(t: Transition, makes: number) {
    if (!places || !portable(t.actor) || t.target <= 0 || gd.transition(-1, t.target)
        || gd.get(t.target)?.numSlots || (gd.get(t.newActor)?.minPickupAge ?? 0) > age) return;
    // When neither part is here, check the nearer one first. Never
    // alternate between sites on the strength of one isolated sighting.
    if (![t.actor, t.target].some(id => hand === id || ground.has(id))) {
      const a = seen(t.actor)[0], b = seen(t.target)[Number(t.actor === t.target)];
      if (a && b && dist(a, b) <= 3 * VIEW_RADIUS) {
        const useB = portable(t.target) && dist(b, pos) < dist(a, pos);
        const to = useB ? b : a;
        trips.push({ score: -dist(to, pos) / 2,
          text: `To make ${gd.name(makes)}, find both parts. ${line(useB ? t.target : t.actor, to)} ${walk(to)}` });
      }
      return;
    }
    for (const [here, there] of [[t.actor, t.target], [t.target, t.actor]]) {
      const holding = hand === here;
      const item = ground.get(here)?.[0];
      if ((!holding && !item) || !portable(here)) continue;
      const to = seen(there)[0];
      if (!to || (ground.get(there)?.length ?? 0) + Number(hand === there) > Number(here === there)) continue;
      const action = holding
        ? `${line(there, to)} Carry ${gd.name(here)} there. ${walk(to)}`
        : `${gd.name(there)} was last seen elsewhere and may be gone. ${beforeTravel(gd, item!, hand)}`;
      const combine = `${gd.name(t.actor)} on ${t.actor === t.target ? "another " : ""}${gd.name(t.target)} makes ${gd.name(makes)}.`;
      const score = gd.depth(makes) * 10 + (holding ? 50 : 0) - dist(to, pos) / 2;
      trips.push({ score, text: `${combine} ${action}` });
    }
  }
  function harvest(t: Transition, makes: number) {
    if (!places || t.actor !== 0 || t.target <= 0 || !gd.isPermanent(t.target) ||
        (gd.get(t.newActor)?.minPickupAge ?? 0) > age || ground.has(t.target)) return;
    // An equivalent tree or plant may have a different name. In particular
    // a plant can cycle between several harvestable growth stages. A single
    // empty or changed tile is forgotten by notePlaces on arrival.
    let best: { id: number; to: Spot } | undefined;
    for (const p of Object.values(places)) {
      if (p.id !== t.target && !(t.newActor === makes && gd.isPermanent(p.id) && gd.depth(p.id) <= 2 &&
          gd.transition(0, p.id)?.newActor === makes)) continue;
      if (gd.isOwnable(p.id) || gd.get(p.id)?.numSlots) continue;
      const change = gd.transition(-1, p.id);
      if (change && !change.newTarget) continue;
      for (const to of p.at) {
        const d = dist(to, pos);
        if (d > VIEW_RADIUS && d <= 3 * VIEW_RADIUS && (!best || d < dist(best.to, pos))) best = { id: p.id, to };
      }
    }
    if (best) trips.push({ score: -20 - dist(best.to, pos),
      text: `For ${gd.name(makes)}, ${line(best.id, best.to)} ${walk(best.to)}` });
  }
  // Consolidate the durable inputs of a timed sequence near the largest
  // known cluster. Prefer the more involved component on ties. A single
  // missing part should not trigger moving a whole work site to it.
  function gather(parts: number[]) {
    const durable = parts.filter(portable).sort((a, b) => gd.depth(b) - gd.depth(a));
    const locations = durable.flatMap(id => {
      const item = ground.get(id)?.[0];
      const site = item ? at(item) : seen(id)[0];
      return site ? [{ id, item, site }] : [];
    });
    const size = (a: Spot) => locations.filter(b => dist(a, b.site) <= VIEW_RADIUS).length;
    const anchor = locations.sort((a, b) => size(b.site) - size(a.site))[0];
    if (!anchor) return;
    const { id, item, site } = anchor;
    const lead = item ? "" : line(id, site) + " ";
    if (hand !== id && (durable.includes(hand) || parts.includes(hand) && !item)) {
      if (dist(pos, site) <= 3) return `For the timed steps, call drop with {} to leave ${gd.name(hand)} near ${gd.name(id)}.`;
      return `${lead}Carry ${gd.name(hand)} to ${item ? gd.name(id) : "that site"}. ${walk(site)}`;
    }
    for (const part of locations) {
      if (dist(part.site, site) <= VIEW_RADIUS) continue;
      if (part.item) return `Bring the timed ingredients together. ${beforeTravel(gd, part.item, hand)}`;
      return `Bring the timed ingredients together. ${line(part.id, part.site)} ${walk(part.site)}`;
    }
    // The durable items are together. Allow an errand for an expiring
    // supply, returning to this location once it is in hand.
    if (!item) return;
    const missing = locations.find(p => !p.item);
    if (missing) return `${line(missing.id, missing.site)} ${walk(site)}`;
  }
  return { seen, portable, trips, pair, harvest, gather };
}

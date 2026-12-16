import { search } from "../game/search.ts";
import { timedDecay } from "./observe.ts";
import { SPEECH_RADIUS_TILES } from "./prompt.ts";
import type { TraceTurn } from "./trace.ts";
import { compass, peopleAround, personWhere, shownName, type Pos, type Thing, type ViewCtx } from "./traceview.ts";

// Vary the syntax example using a recent reported position. It describes
// how to continue outward, without implying the target is in that direction.
// Never read map cells outside the player's view or infer a route.
function exampleDirection(pos: Pos, turns: readonly TraceTurn[]) {
  for (const t of turns.slice(-16).reverse()) {
    if (!t.world || (t.name !== "go" && t.name !== "look")) continue;
    const m = /^You (?:are at|walked \d+ tiles? [^\n]*?(?:at|to)) \((-?\d+), (-?\d+)\)/.exec(t.world);
    if (!m) continue;
    const from: Pos = [Number(m[1]), Number(m[2])];
    if (Math.max(Math.abs(from[0] - pos[0]), Math.abs(from[1] - pos[1])) >= 4) return compass(from, pos);
  }
}

// Report only the state of a visible matching tree, never a different
// species or a stale sighting. Its actual empty-hand transition varies.
export function depleted(c: ViewCtx, q: string, things: readonly Thing[]) {
  const tree = /^(.+ Tree) with (?:a )?branch$/i.exec(shownName(q))?.[1];
  const bare = tree && things.find(t => t.name.toLowerCase() === tree.toLowerCase());
  if (!bare) return "";
  const give = c.gd.transition(0, bare.id)?.newActor;
  const hand = give && give > 0 ? " Bare hands take only a " + c.gd.name(give) + "." : "";
  return "The nearby " + bare.name + " has no branch." + hand + " ";
}

/** Extra feedback only after a go by name has exhausted both sight and memory.
 * No destination or lookup is selected. The caller supplies the current view. */
export function missingGo(c: ViewCtx, q: string, things: readonly Thing[], turns: readonly TraceTurn[]) {
  const { gd, w } = c;
  const me = w.self!;
  if (w.currentAge(me) < 3 || me.held.id < 0 || gd.condition(me.held.id) || w.carrierOf(me) ||
      w.food <= Math.max(3, Math.floor(w.foodCapacity / 4)) ||
      (timedDecay(gd, me.held.id)?.autoDecaySeconds ?? Infinity) <= 30) return;
  if (/\bat \(-?\d+, *-?\d+\)$/i.test(q))
    return { text: "For go, give the name alone as target, or use x and y without a target" };
  if (/ \d+ (?:tiles? )?(?:north|south|east|west)(?:[ -](?:east|west))?$/i.test(q))
    return { text: "For go, use just the name or just the distance and direction as target" };

  const pos = w.posOf(me);
  const others = peopleAround(c).filter(p => {
    const [x, y] = w.posOf(p);
    return !w.carrierOf(p) && w.currentAge(p) >= 3 && Math.hypot(x - pos[0], y - pos[1]) <= SPEECH_RADIUS_TILES;
  });
  // An item in someone else's hand is visible but isn't loose on the ground.
  const title = q.trim().toLowerCase().replace(/^(?:a|an|the|nearest|closest) /, "");
  const holder = others.find(p => p.held.id > 0 && !gd.condition(p.held.id) && gd.name(p.held.id).toLowerCase() === title);
  if (holder) return { held: true, text: "Someone " + personWhere(pos, w.posOf(holder)) + " is holding the " + gd.name(holder.held.id) + ". You can ask them" };

  // Don't send players out to find a tool that has to be made first.
  const item = search(gd, title);
  if (item.kind === "steps" && item.goals.length === 1 && item.steps.length && gd.madeOnly(item.goals[0]) &&
      !gd.isPermanent(item.goals[0]) && gd.name(item.goals[0]).toLowerCase() === title) {
    return { text: "Going by name needs a known place. This item is made or gathered" + (others.length ? ". You can ask someone nearby" : "") };
  }
  const dir = exampleDirection(pos, turns);
  const how = dir ? 'a target like "10 tiles ' + dir + '"' : 'a target like "10 tiles north" in any compass direction';
  return { text: depleted(c, title, things) + "Going by name needs a known place. To explore, go takes " + how +
    (others.length ? ". You can also ask someone nearby" : "") };
}

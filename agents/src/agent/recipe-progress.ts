import type { GameData, Transition } from "../game/gameData.ts";
import { walkBack, type SearchResult } from "../game/search.ts";
import { fromStack, stackFor, substitute, vesselHarvest } from "./recipe-substitutes.ts";
import { depleted } from "./trace-missing-go.ts";
import { errands, firstAction } from "./recipe-travel.ts";
import { timedDecay } from "./observe.ts";
import { placeWhere, thingWhere, type Places, type Thing, type ViewCtx } from "./traceview.ts";

// This is an index of the recipe the player actually opened. Do not search the
// game for a goal or use the server's inventory. The current view can change
// between any two calls, including while the player is walking.
type Step = { makes: number; t: Transition };
type Index = { goal: number; steps: Step[]; byProduct: Map<number, Transition> };
const indexes = new WeakMap<SearchResult, Index>();

function index(gd: GameData, recipe: SearchResult): Index | undefined {
  if (recipe.kind !== "steps" || recipe.goals.length !== 1 || !recipe.steps.length ||
      recipe.steps.length > 64 || recipe.fillLines?.length) return;
  const cached = indexes.get(recipe);
  if (cached) return cached;
  const steps = walkBack(gd, recipe.goals, "agent");
  const byProduct = new Map(steps.map(s => [s.makes, s.t]));
  // The catalog prints each action once. A single harvest may supply TWO
  // different branches (the item in hand and the changed tree). Index both
  // products, still requiring every input to have lower crafting depth.
  const inputs = new Set(steps.flatMap(({ t }) => [t.actor, t.target]));
  for (const { t } of [...steps]) {
    for (const id of [t.newActor, t.newTarget]) {
      if (id <= 0 || !inputs.has(id) || byProduct.has(id)) continue;
      if ([t.actor, t.target].some(p => p > 0 && gd.depth(p) >= gd.depth(id))) continue;
      steps.push({ t, makes: id });
      byProduct.set(id, t);
    }
  }
  steps.sort((a, b) => gd.depth(b.makes) - gd.depth(a.makes));
  const goal = recipe.goals[0];
  if (!byProduct.has(goal)) return;
  const result = { goal, steps, byProduct };
  indexes.set(recipe, result);
  return result;
}

type Progress = { lines: string[]; direct?: Transition; done?: boolean };

/** One open recipe. Show preparation separately from a run of quick timed
 * changes. Once a stage is visible, only its remaining inputs are relevant. */
export function recipeProgress(c: ViewCtx, recipe: SearchResult, things: Thing[], places?: Places, focus?: number): Progress | undefined {
  const { gd, w } = c;
  const me = w.self!;
  const graph = index(gd, recipe);
  if (!graph) return;
  const { steps, byProduct } = graph;
  const goal = focus ?? graph.goal;
  const name = (id: number) => id === -1 ? "empty ground" : gd.name(id);
  const hand = gd.base(me.held.id);
  const age = w.currentAge(me);
  const pos = w.posOf(me);
  const ground = new Map<number, Thing[]>();
  for (const p of things) {
    if (w.objAt(p.x, p.y).contained.length || gd.isOwnable(p.id) || gd.condition(p.id)) continue;
    const id = gd.base(p.id);
    const a = ground.get(id);
    if (a) a.push(p);
    else ground.set(id, [p]);
  }
  const count = (id: number) => (ground.get(id)?.length ?? 0) + Number(hand === id);
  const where = (p: Thing) => `${thingWhere(pos, [p.x, p.y])} (${p.x}, ${p.y})`;
  if (count(goal)) {
    const at = hand === goal ? "in hand" : where(ground.get(goal)![0]);
    return { done: true, lines: [`Open recipe: ${name(goal)} already ${at}.`] };
  }

  const seconds = (id: number) => timedDecay(gd, id)?.autoDecaySeconds ?? Infinity;
  const quick = (id: number) => seconds(id) <= 30;
  const prep = new Map<number, number>();
  let timed = false;
  let running = false;
  let budget = 24;
  // walkBack requires strictly decreasing depth. Keep each independent
  // input to the timed sequence, including a second copy of the same item.
  function stage(id: number) {
    if (--budget < 0) return;
    const t = byProduct.get(id);
    if (t && (goal === id || (quick(id) && !count(id)))) {
      if (id !== goal) timed = true;
      for (const part of [t.actor, t.target]) if (part > 0) stage(part);
    } else {
      if (quick(id) && count(id)) running = timed = true;
      prep.set(id, (prep.get(id) ?? 0) + 1);
    }
  }
  stage(goal);
  if (budget < 0 || prep.size > 8) return;
  const parts = [...prep.keys()].sort((a, b) => seconds(b) - seconds(a));
  const missing = parts.filter(id => count(id) < prep.get(id)!);
  const label = (id: number) => (prep.get(id)! > 1 ? `${Math.min(count(id), prep.get(id)!)}/${prep.get(id)} ` : "") + name(id);
  const lines: string[] = [];
  if (timed) {
    const now = parts.filter(id => count(id) >= prep.get(id)!);
    const phase = running ? "Timed steps" : "Prepare before timed steps";
    lines.push([`${name(goal)} recipe. ${phase}.`,
      missing.length ? `Missing here: ${missing.map(label).join(", ")}.` : "",
      now.length ? `Here: ${now.map(label).join(", ")}.` : ""].filter(Boolean).join(" "));
    const end = byProduct.get(goal)!;
    if ((running || !missing.length) && end.actor > 0 && end.target > 0) lines.push(`Finish with ${name(end.actor)} on ${name(end.target)} to make ${name(goal)}.`);
  }

  // Propagate demand once, from the desired product to the ingredients.
  // A kept tool can serve multiple steps. Spent copies must be replaced.
  // Stop at visible items so a finished branch never generates busywork.
  const route = errands(gd, running ? undefined : places, pos, age, hand, ground);
  const leads = (id: number) => route.portable(id) ? route.seen(id).length : 0;
  const spent = new Map<number, number>();
  const reusable = new Set<number>();
  const runs = new Map<Transition, number>();
  const needed = new Map<number, number>();
  const branch = new Map<number, number>();
  needed.set(goal, 1);
  const work: (Step & { n: number; forId: number })[] = [];
  for (const step of steps) {
    const { makes } = step;
    let { t } = step;
    // Defer replacing a durable intermediate until a recent site has
    // been checked. Keep physical quantities and timer gates local.
    const n = (needed.get(makes) ?? 0) - count(makes) - (makes === goal ? 0 : leads(makes));
    if (n <= 0) continue;
    const stack = stackFor(gd, makes);
    // Equivalent harvests (e.g. other growth stages, trees of another
    // species). Check the current transition, not the tile's display name.
    if (t.actor === 0 && t.newActor === makes && gd.isPermanent(t.target)) {
      const other = things.find(p => {
        const use = gd.transition(0, p.id);
        if (!use || use.move || use.lastUseTarget || use.newActor !== makes || gd.get(p.id)?.numSlots ||
            gd.base(p.id) === stack || !ground.has(gd.base(p.id))) return false;
        // Harvesting a loose source is safe when it stays intact, e.g.
        // taking a seed from a harvested sheaf instead of a standing plant.
        return (gd.isPermanent(p.id) && gd.depth(p.id) <= 2) || use.newTarget === p.id;
      });
      if (other) {
        const harvest = gd.transition(0, other.id)!;
        t = harvest.target === gd.base(other.id) ? harvest : { ...harvest, target: gd.base(other.id) };
      }
    }
    // Draw one missing intermediate at a time. Do not unpack a requested
    // stack, a final product, or more material while a loose copy is here.
    if (stack && !running && makes !== goal && !count(makes) && !byProduct.has(stack) && !needed.has(stack)) {
      const pile = ground.get(stack)?.[0];
      if (pile) t = fromStack(gd, makes, pile, age) ?? t;
    }
    if (!timed && n === 1) t = substitute(gd, t, makes, me.held.id, age, ground, work) ?? t;
    const forId = prep.has(makes) ? makes : branch.get(makes) ?? goal;
    work.push({ t, makes, n, forId });
    // Co-products share inputs. Supplying both takes the larger number of
    // executions, not their sum.
    const extra = n - (runs.get(t) ?? 0);
    if (extra <= 0) continue;
    runs.set(t, n);
    for (const [id, out] of [[t.actor, t.newActor], [t.target, t.newTarget]]) {
      if (id <= 0) continue;
      if (gd.base(out) !== id) spent.set(id, (spent.get(id) ?? 0) + extra);
      else reusable.add(id);
      needed.set(id, Math.max(1, spent.get(id) ?? 0));
      if (!branch.has(id)) branch.set(id, forId);
    }
  }

  // Show one useful pairing from the missing work. Prefer the current
  // hand, then assembled parts. Avoid tempting an early start to the timer
  // or collecting expiring ingredients while durable parts are missing.
  const durableMissing = missing.some(id => !Number.isFinite(seconds(id)));
  const haveSites = timed && !running && durableMissing && missing.every(id =>
    count(id) + leads(id) >= prep.get(id)! || Number.isFinite(seconds(id)));
  if (haveSites) {
    const collect = route.gather(parts);
    if (collect) return { lines: [...lines, collect] };
  }
  const pending = work.filter(({ t, makes, forId }) => t.actor >= 0 && (t.target > 0 || t.target === -1) && !t.move &&
    !(timed && !running && missing.length && (quick(makes) || makes === goal)) &&
    !(durableMissing && !haveSites && !running && Number.isFinite(seconds(forId))));
  const choices = [];
  for (const { t, makes, forId, n } of pending) {
    if ((gd.get(t.newActor)?.minPickupAge ?? 0) > age || (gd.get(t.target)?.numSlots && !vesselHarvest(gd, t))) continue;
    if (gd.get(t.actor)?.numSlots && !gd.isPermanent(t.target)) continue;
    if (!running) {
      route.pair(t, makes);
      route.harvest(t, makes);
    }
    const holding = t.actor === hand;
    const actor = !holding && t.actor > 0 ? ground.get(t.actor)?.[0] : undefined;
    const swap = actor && hand === t.target;
    const target = swap ? actor : ground.get(t.target)?.[actor && t.actor === t.target ? 1 : 0];
    if (!target || (t.actor > 0 && !holding && !actor)) continue;
    if (actor && (gd.isPermanent(actor.id) || age < (gd.get(actor.id)?.minPickupAge ?? 0) || gd.transition(0, actor.id))) continue;
    // Verify actual use-count variants rather than assuming they behave
    // like the catalog item. Do not propose an unavailable interaction.
    const actorId = holding ? me.held.id : actor?.id ?? 0;
    const use = target.id === -1 ? gd.groundUse(actorId) : gd.transition(actorId, swap ? me.held.id : target.id);
    if (!use || use.move || use.lastUseActor || use.lastUseTarget || ![use.newActor, use.newTarget].includes(makes)) continue;
    // Delay consuming the last reusable tool while another step can still
    // use it. Keep that option if there is no other pairing in view.
    const spendsTool = reusable.has(t.actor) && count(t.actor) === 1 && gd.base(use.newActor) !== t.actor;
    // Keep the last durable input for a timed sequence when the new
    // intermediate would just sit there. A ready partner can justify
    // making the first copy, and the cut remains a fallback.
    const spendsPrep = timed && !running && !quick(makes) && makes !== goal &&
      [t.actor, t.target].some(id => prep.has(id) && route.portable(id) && count(id) <= prep.get(id)! &&
        gd.base(use.newActor) !== id && gd.base(use.newTarget) !== id) &&
      (count(makes) > 0 || !pending.some(({ t: next }) =>
        (next.actor === makes && count(next.target)) || (next.target === makes && count(next.actor))));
    // Prefer another pair over cutting. Don't discard the tool in hand
    // just to harvest an unrelated raw material.
    const penalty = spendsTool ? 150 : spendsPrep ? 120 : 0;
    const score = (running && (quick(t.actor) || quick(t.target)) ? 200 : 0) - penalty
      + (t.actor > 0 && (holding || swap) ? 100 : 0) + (t.actor > 0 ? 30 : 0)
      // On a trip away from the assembled tools, prefer the source at
      // our feet over an unrelated higher-depth harvest across the view.
      + (haveSites && !t.actor ? -target.d : gd.depth(makes) - (actor?.d ?? 0) / 20 - target.d / 20);
    choices.push({ score, holding, swap, actor, target, use, makes, forId, n, spendsPrep });
  }
  const choice = choices.sort((a, b) => b.score - a.score)[0];
  // A long recipe may contain its own short-lived sequence, e.g. lighting
  // a kiln while making a bowl. Use the same prep checks before starting
  // its first timer, and keep an active countdown ahead of unrelated work.
  // Refocus only inside the open graph, without opening a new recipe.
  if (!timed && !focus) {
    const active = work.find(({ t }) => [t.actor, t.target].some(id => byProduct.has(id) && quick(id) && count(id)));
    let item = active?.makes ?? (choice && quick(choice.makes) ? choice.makes : undefined);
    while (item != null && quick(item)) {
      const next = work.find(({ t }) => t.actor === item || t.target === item)?.makes;
      item = next && gd.depth(next) > gd.depth(item) ? next : undefined;
    }
    if (item && item !== goal && !count(item)) {
      const inner = recipeProgress(c, recipe, things, places, item);
      if (inner) return { ...inner, lines: [`For ${name(goal)}, the ${name(item)} step has a timer.`, ...inner.lines] };
    }
  }
  const trip = route.trips.sort((a, b) => b.score - a.score)[0];
  // Before leaving a sole prepared part at a remote harvest, put it with
  // another durable part. Do this on arrival too, before walking back out.
  // Don't interrupt a usable pairing or a trip to a known partner.
  if (timed && !running && durableMissing && !haveSites && prep.has(hand) && route.portable(hand) &&
      !ground.has(hand) && !leads(hand) && (!choice || (!choice.actor && !choice.holding)) && (!trip || trip.score < 0)) {
    const collect = route.gather(parts);
    if (collect) return { lines: [...lines, collect] };
  }
  // A visible, usable pair and an active clock take precedence. Otherwise
  // a known complement can beat starting again on a lower branch.
  if (trip && (!choice || (choice.spendsPrep && trip.score > 0) ||
      (!choice.holding && !choice.swap && trip.score > gd.depth(choice.makes) * 10 + 4))) {
    if (timed && trip.score < 0 && prep.has(hand) && !durableMissing)
      return { lines: [...lines, `Before fetching another ingredient, call drop with {} to leave ${name(hand)} here.`] };
    return { lines: [...lines, trip.text] };
  }
  if (!choice) {
    // An automatic stage change is a chance to free the hand for the
    // companion ingredient, even if the final pair isn't usable yet.
    const end = byProduct.get(goal)!;
    const heldLater = ground.get(end.actor)?.[0];
    const wait = byProduct.get(end.target);
    if (running && heldLater && hand !== end.actor && wait?.actor === -1 && count(wait.target) &&
        !count(end.target) && !gd.isPermanent(heldLater.id) && !gd.get(heldLater.id)?.numSlots &&
        age >= (gd.get(heldLater.id)?.minPickupAge ?? 0) && !gd.transition(0, heldLater.id)) {
      lines.push(`While ${name(wait.target)} changes, ` + (hand
        ? `drop on ${heldLater.name} ${where(heldLater)} to swap.`
        : `empty-handed use picks up ${heldLater.name} ${where(heldLater)}.`));
    } else {
      const needsRaw = ({ t }: Step) => [t.actor, t.target].some(id => id > 0 && !byProduct.has(id) && !count(id));
      const blocked = pending.find(s => needsRaw(s) && (count(s.t.target) || (s.t.actor > 0 && count(s.t.actor))))
        ?? pending.find(needsRaw)
        ?? pending[0];
      if (blocked) {
        const { t, makes, n } = blocked;
        const pair = `${t.actor ? name(t.actor) : "bare hands"} on ${t.actor === t.target ? "another " : ""}${name(t.target)}`;
        const absent = [...new Set([t.actor, t.target])].filter(id => id > 0 && !count(id));
        const lack = absent.length ? ` No ${absent.map(name).join(" or ")} in view.` : "";
        lines.push(`${name(goal)} recipe needs ${n > 1 ? n + " more " : ""}${name(makes)} from ${pair}.${lack}`);
        // A bare tree can be used successfully forever without yielding
        // the requested branch. Name the difference even on a successful
        // harvest and keep the location of a prepared item in the message.
        if (absent.includes(t.target) && !running) {
          const bare = !t.actor && depleted(c, name(t.target), things).trim();
          if (bare) lines.push(bare);
          const unknownSource = t.actor > 0 && hand === t.actor && !quick(hand) && gd.isPermanent(t.target) &&
            (gd.get(t.target)?.mapChance ?? 0) > 0 && !places?.[name(t.target)]?.at.length;
          if (((!t.actor && timed && t.newActor === makes) || unknownSource) && ![...w.players.values()].some(p =>
              p.ancestors[0] === me.id && w.currentAge(p) < 3)) {
            const station = parts.filter(id => route.portable(id) && (ground.has(id) || leads(id)))
              .sort((a, b) => gd.depth(b) - gd.depth(a))[0];
            const p = ground.get(station)?.[0];
            const site = p ? [p.x, p.y] : station ? route.seen(station)[0] : undefined;
            const back = !t.actor && site ? ` Bring ${name(makes)} back to where you saw ${name(station)} at (${site.join(", ")}).` : "";
            lines.push(`To explore, use go with a distance and a new compass direction.${back}`);
          }
        }
      }
    }
    return { lines };
  }
  const { holding, swap, actor, target, use, makes, forId, n } = choice;
  const prefix = forId === goal || forId === makes ? `${name(goal)} recipe` : `For ${name(goal)} via ${name(forId)}`;
  const countText = n > 1 ? `${n} more needed` : "";
  if (holding) {
    if (makes !== goal && !quick(makes)) lines.push(`${prefix}: ${name(makes)}${countText ? " (" + countText + ")" : ""}.`);
    if (target.id > 0) lines.push(`To make ${name(makes)}, call use with ${JSON.stringify({ x: target.x, y: target.y })}.`);
    return { lines, direct: use };
  }
  if (swap && actor) {
    lines.push(`${prefix}: drop ${name(hand)} on ${actor.name} ${where(actor)} to swap. Then use ${actor.name} on ${name(hand)} to make ${name(makes)}.`);
    lines.push(firstAction(gd, actor, hand));
    return { lines };
  }
  const source = actor ? `${actor.name} ${where(actor)}` : "bare hands";
  lines.push(`${prefix}: ${source} on ${target.name} ${where(target)} makes ${name(makes)}${countText ? " (" + countText + ")" : ""}.`);
  if (!actor) lines.push(`Bare hands require putting down ${name(hand)} first. Call drop with {}.`);
  else lines.push(firstAction(gd, actor, hand));
  return { lines };
}

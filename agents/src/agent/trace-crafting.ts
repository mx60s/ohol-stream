import type { GameData, Transition } from "../game/gameData.ts";
import { stepLine, walkBack, type SearchResult } from "../game/search.ts";
import type { Since } from "../game/world.ts";
import { decayTimer, timedDecay, useResult } from "./observe.ts";
import { stackFor, vesselHarvest } from "./recipe-substitutes.ts";
import { recipeProgress } from "./recipe-progress.ts";
import { realMs } from "./turns.ts";
import { thingsAround, type Places, type Thing, type ViewCtx } from "./traceview.ts";

// Keep the immediately usable part of the old hint panel. Its off-screen
// ingredients and catalog entries belong in a deliberate recipe lookup.
const MAX_OPTIONS = 3;
const MAX_TIMERS = 2;
const recipeItems = new WeakMap<SearchResult, Set<number>>();

/** Match the actual ingredients and intermediate items of the chosen recipe, even when their decay is a dead end. */
function partsOf(gd: GameData, recipe?: SearchResult | null): Set<number> | undefined {
  if (recipe?.kind !== "steps") return;
  const cached = recipeItems.get(recipe);
  if (cached) return cached;
  const parts = new Set(recipe.goals.map((id) => gd.base(id)));
  for (const { t, makes } of walkBack(gd, recipe.goals, "agent")) {
    for (const id of [t.actor, t.target, makes]) if (id > 0) parts.add(gd.base(id));
  }
  recipeItems.set(recipe, parts);
  return parts;
}

function visibleUse(gd: GameData, held: number, target: number, age: number): Transition | undefined {
  const t = target === -1 ? gd.groundUse(held) : gd.transition(held, target);
  if (!t || t.move || t.lastUseActor || t.lastUseTarget) return;
  if (age < (gd.get(t.newActor)?.minPickupAge ?? 0)) return;
  if ([t.newActor, t.newTarget].some(id => id !== 0 && (!gd.get(id) || gd.isPlaceholder(id) || gd.isPerson(id)))) return;
  return t;
}

// Bare ground has no object to name. Use only a known, clear neighbor.
// Never treat unknown map cells, floors or occupied places as available.
function emptyGround(c: ViewCtx): Thing | undefined {
  const { w } = c;
  const [px, py] = w.posOf(w.self!);
  for (const [x, y] of [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]]) {
    const cell = w.cell(x, y);
    if (!cell || cell.floor || cell.obj.id) continue;
    if ([...w.players.values()].some(p => {
      const at = w.posOf(p);
      return at[0] === x && at[1] === y;
    })) continue;
    return { id: -1, name: "empty ground", x, y, d: 1 };
  }
}

function option(c: ViewCtx, age: number, held: number, thing: Thing, recipe: ReadonlySet<string>) {
  const { gd, w } = c;
  if (thing.id === -1) {
    const t = visibleUse(gd, held, -1, age);
    if (!t || gd.isOwnable(t.newTarget) || gd.get(t.newTarget)?.floor) return;
    const result = useResult(gd, t, held, 0);
    return { transition: t, matched: recipe.has(stepLine(gd, t)),
      line: `Use ${gd.name(held)} on empty ground at (${thing.x}, ${thing.y}): ${result}. Call use with x and y only.` };
  }
  const target = gd.get(thing.id);
  // A container uses its own slot rules. Its contents are not loose items
  // on this tile. Property and people have additional interaction rules.
  if (!target || gd.isOwnable(thing.id) || gd.isPlaceholder(thing.id) || gd.isPerson(thing.id) || gd.condition(thing.id)) return;
  // An empty vessel can be used directly on a fixed source. Never suggest
  // treating it like a loose swap target or taking items out of it.
  if (gd.get(held)?.numSlots && !target.permanent) return;
  const where = `${thing.name} at (${thing.x}, ${thing.y})`;
  const t = visibleUse(gd, held, thing.id, age);
  if (target.numSlots && (!t || !vesselHarvest(gd, t) || w.objAt(thing.x, thing.y).contained.length)) return;
  if (t) {
    const result = useResult(gd, t, held, thing.id);
    if (result === "something happens") return;
    return { transition: t, matched: recipe.has(stepLine(gd, t)), line: `Use ${held ? gd.name(held) : "bare hands"} on ${where}: ${result}.` };
  }
  if (!held || target.permanent || age < target.minPickupAge) return;
  // The trace's existing drop(x,y) swaps two loose things. Swapping changes
  // the hands; the reverse recipe takes a separate, player-chosen use.
  const reverse = visibleUse(gd, thing.id, held, age);
  if (!reverse || w.objAt(thing.x, thing.y).contained.length) return;
  const result = useResult(gd, reverse, thing.id, held);
  if (result === "something happens") return;
  const hand = gd.name(held);
  return { transition: reverse, swap: true, matched: recipe.has(stepLine(gd, reverse)), line: `Drop ${hand} on ${where} to swap. Then use ${thing.name} on ${hand}: ${result}.` };
}

// Filter unsolicited manufacturing hints only. A visible spare can cover
// one durable product, never a second distinct output, a timed opportunity,
// or a new building/row at a specific location.
function duplicateProduct(gd: GameData, t: Transition, stock: ReadonlyMap<number, number>): boolean {
  if (t.actor <= 0 || t.target <= 0) return false; // gathering and unloading
  if ([t.actor, t.target, t.newActor, t.newTarget].some(id => gd.isFood(id) || timedDecay(gd, id))) return false;
  const inputs = [gd.base(t.actor), gd.base(t.target)];
  const products = [t.newActor, t.newTarget].map(id => gd.base(id)).filter(id => id > 0 && !inputs.includes(id));
  if (products.length !== 1) return false;
  const id = products[0]!;
  const take = gd.transition(0, id)?.newActor ?? 0;
  if (gd.isFood(take)) return false;
  // Fixed resource piles can also be produced from raw material. Still
  // allow tidying loose pieces into a pile and filling an existing stack.
  if (gd.isPermanent(id) && (stackFor(gd, take) !== id || inputs.includes(take))) return false;
  const stack = stackFor(gd, id);
  if (stack && stock.has(stack)) return true;
  const copies = !stack && gd.transition(id, id) ? 2 : 1;
  return (stock.get(id) ?? 0) >= copies;
}

/** Only the current hand, visible ground and optional prior sightings. Rendering never acts. */
export function traceCraftingScene(c: ViewCtx, recipe?: SearchResult | null, places?: Places, timersOnly = false): string {
  const { w, gd, clock } = c;
  const me = w.self;
  if (!me) return "";
  const now = w.now();
  const things = thingsAround(c);
  const held = me.held.id;
  const age = w.currentAge(me);
  const lines: string[] = [];
  const parts = partsOf(gd, recipe);
  if (!timersOnly && age >= 3 && held >= 0 && !w.carrierOf(me) && !gd.condition(held) && !gd.isOwnable(held) && !me.held.contained.length) {
    const usesGround = recipe?.kind === "steps" && recipe.steps.some(s => s.includes(" on the ground:"));
    const bare = (usesGround || gd.groundUse(held)) && emptyGround(c);
    const nearby = bare ? [bare, ...things] : things;
    const progress = recipe && recipeProgress(c, recipe, nearby, places);
    const recipeSteps = new Set(recipe?.kind === "steps" ? recipe.steps : []);
    const stock = new Map<number, number>();
    if (!progress || progress.done) {
      for (const p of things) {
        if (w.objAt(p.x, p.y).contained.length || gd.isOwnable(p.id)) continue;
        const id = gd.base(p.id);
        stock.set(id, (stock.get(id) ?? 0) + 1);
      }
    }
    const seen = new Set<number>();
    const options = [];
    for (const thing of nearby) {
      if (seen.has(thing.id)) continue;
      const use = option(c, age, held, thing, recipeSteps);
      if (!use) continue;
      seen.add(thing.id);
      // The player can have an unrelated recipe open (e.g. Basket after
      // loading it with soil). Do not hide how to unload the current item.
      const unload = thing.id === -1 && !parts?.has(gd.base(held));
      if (progress && !progress.done) {
        if (!unload && (use.swap || use.transition !== progress.direct)) continue;
      } else if ((!use.matched || progress?.done) && duplicateProduct(gd, use.transition, stock)) continue;
      options.push(use);
    }
    // Otherwise retain nearest-first order, including when there is no lookup.
    options.sort((a, b) => Number(b.matched) - Number(a.matched));
    if (options.length) lines.push("Possible uses nearby:", ...options.slice(0, MAX_OPTIONS).map(x => x.line));
    if (progress) lines.push(...progress.lines);
  }
  const timers: { base: number; forRecipe: boolean; leftMs: number; text: string }[] = [];
  function addTimer(id: number, where: string, since: Since | null) {
    if (!since) return;
    const timer = decayTimer(gd, id, since, now, clock);
    if (!timer) return;
    const base = gd.base(id);
    const leftMs = realMs(gd.transition(-1, id)!.autoDecaySeconds, clock) - Math.max(0, now - since.t);
    timers.push({ base, forRecipe: parts?.has(base) ?? false, leftMs, text: `${where} ${timer}.` });
  }
  if (held > 0 && !gd.condition(held)) addTimer(held, `${gd.name(held)} in your hands`, w.heldSince);
  const heldTimer = timers[0];
  for (const t of things) {
    addTimer(t.id, `${t.name} at (${t.x}, ${t.y})`, w.sinceAt(t.x, t.y));
  }
  // Recipe materials have priority, then a held timer. Rank the whole view before
  // truncating so a short-lived item farther away still appears. Stable ties keep nearest first.
  const priority = (t: typeof timers[number]) => t.forRecipe ? 2 : t === heldTimer ? 1 : 0;
  timers.sort((a, b) => priority(b) - priority(a) || a.leftMs - b.leftMs);
  const shown = timers.slice(0, MAX_TIMERS);
  // Keep the first recipe timer. A duplicate can yield its slot to a different item changing sooner.
  if (shown[0]?.forRecipe && shown[1]?.base === shown[0].base) {
    for (const t of timers) {
      if (t.base !== shown[0].base && t.leftMs < shown[1].leftMs) shown[1] = t;
    }
  }
  return [...lines, ...shown.map((t) => t.text)].join("\n");
}

/** A planting action can succeed without starting any growth. Report the
 * missing condition once on the actual result, even if a component was
 * looked up. Never infer either planting or watering from a goal or speech. */
export function plantingResult(gd: GameData, result: string): string | undefined {
  const dry = /^use: tile \(-?\d+,\s*-?\d+\) [^;\n]+? -> (Dry Planted [^;\n]+)(?:; holding [^;\n]+ -> nothing)?$/.exec(result)?.[1];
  if (!dry) return;
  const id = gd.idByName(dry);
  if (!id || gd.transition(-1, id)) return;
  const wet = dry.replace(/^Dry /, "Wet ");
  const use = gd.usesAsTarget(id).filter(t => t.actor > 0 && gd.name(t.newTarget) === wet &&
    !t.move && !t.lastUseActor && !t.lastUseTarget && !gd.isPlaceholder(t.actor) &&
    Number.isFinite(gd.depth(t.actor)) && gd.transition(t.actor, id) === t &&
    (gd.transition(-1, t.newTarget)?.autoDecaySeconds ?? 0) > 0)
    .sort((a, b) => gd.depth(a.actor) - gd.depth(b.actor))[0];
  if (!use) return;
  return `${dry} needs water to grow. ${gd.name(use.actor)} on it makes ${wet}. For the steps, call recall with ${JSON.stringify({ topic: wet })}.`;
}

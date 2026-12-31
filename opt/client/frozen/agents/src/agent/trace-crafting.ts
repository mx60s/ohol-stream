import type { GameData, Transition } from "../game/gameData.ts";
import { stepLine, walkBack, type SearchResult } from "../game/search.ts";
import type { Since } from "../game/world.ts";
import { foodLabel } from "./food-labels.ts";
import { decayTimer, timedDecay, useResult } from "./observe.ts";
import { realMs, turnsFor } from "./turns.ts";
import { thingsAround, type Thing, type ViewCtx } from "./traceview.ts";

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
  const t = gd.transition(held, target);
  if (!t || t.move || t.lastUseActor || t.lastUseTarget) return;
  if (age < (gd.get(t.newActor)?.minPickupAge ?? 0)) return;
  if ([t.newActor, t.newTarget].some(id => id !== 0 && (!gd.get(id) || gd.isPlaceholder(id) || gd.isPerson(id)))) return;
  return t;
}

function option(c: ViewCtx, age: number, held: number, thing: Thing, recipe: ReadonlySet<string>) {
  const { gd, w } = c;
  const target = gd.get(thing.id);
  // A container uses its own slot rules. Its contents are not loose items
  // on this tile. Property and people have additional interaction rules.
  if (!target || target.numSlots || gd.isOwnable(thing.id) || gd.isPlaceholder(thing.id) || gd.isPerson(thing.id) || gd.condition(thing.id)) return;
  const where = `${thing.name} at (${thing.x}, ${thing.y})`;
  const t = visibleUse(gd, held, thing.id, age);
  if (t) {
    const result = useResult(gd, t, held, thing.id);
    if (result === "something happens") return;
    const direct = stepLine(gd, t);
    return { matched: recipe.has(direct), direct, line: `Use ${held ? gd.name(held) : "bare hands"} on ${where}: ${result}.` };
  }
  if (!held || target.permanent || age < target.minPickupAge) return;
  // The trace's existing drop(x,y) swaps two loose things. Swapping changes
  // the hands; the reverse recipe takes a separate, player-chosen use.
  const reverse = visibleUse(gd, thing.id, held, age);
  if (!reverse || w.objAt(thing.x, thing.y).contained.length) return;
  const result = useResult(gd, reverse, thing.id, held);
  if (result === "something happens") return;
  const hand = gd.name(held);
  return { matched: recipe.has(stepLine(gd, reverse)), line: `Drop ${hand} on ${where} to swap. Then use ${thing.name} on ${hand}: ${result}.` };
}

/** Only the current hand and visible ground. Rendering never acts or changes the world. */
export function traceCraftingScene(c: ViewCtx, recipe?: SearchResult | null): string {
  return traceCraftingPanel(c, recipe).text;
}

/** Read the actual attempted tile after the walk. Never substitute another visible fire. */
export function failedKindlingTimer(c: Pick<ViewCtx, "w" | "gd" | "clock">, x: number, y: number, target: number): string | null {
  const { w, gd, clock } = c;
  if (w.cell(x, y)?.obj.id !== target) return null;
  const since = w.sinceAt(x, y);
  const full = timedDecay(gd, target);
  if (!since || !full || gd.name(full.newTarget) !== "Fire") return null;
  const now = w.now();
  const leftMs = realMs(full.autoDecaySeconds, clock) - Math.max(0, now - since.t);
  const left = Number((leftMs / clock.cycleMs).toFixed(9));
  if (!(left > 0)) return null;
  const bound = Math.ceil(left);
  const next = since.exact ? decayTimer(gd, target, since, now, clock, true)
    : `becomes Fire within ${bound} ${bound === 1 ? "turn" : "turns"}`;
  if (!next) return null;

  // Only the current stage can already have elapsed. Both subsequent lifetimes
  // still lie ahead, and the cooling ashes no longer count as a usable fire.
  const fire = timedDecay(gd, full.newTarget);
  if (!fire || gd.name(fire.newTarget) !== "Hot Coals") return next;
  const coals = timedDecay(gd, fire.newTarget);
  if (!coals || gd.name(coals.newTarget) !== "Ashes") return next;
  const after = Number(turnsFor(fire.autoDecaySeconds + coals.autoDecaySeconds, clock).toFixed(9));
  const total = Number((left + after).toFixed(9));
  const duration = since.exact ? Math.round(total * 10) / 10 : `${Math.floor(after)}–${Math.ceil(total)}`;
  return `${next}. It won’t extinguish entirely for another ${duration} ${duration === 1 ? "turn" : "turns"}, including Hot Coals`;
}

/** A fresh look and its future cut snapshot share a single reading of the timers. */
export function traceCraftingPanel(c: ViewCtx, recipe?: SearchResult | null, printed?: readonly string[]): { text: string; timers: string } {
  const { w, gd, clock } = c;
  const me = w.self;
  if (!me) return { text: "", timers: "" };
  const now = w.now();
  const things = thingsAround(c);
  const held = me.held.id;
  const age = w.currentAge(me);
  const lines: string[] = [];
  if ((!printed || printed.length) && age >= 3 && held >= 0 && !w.carrierOf(me) && !gd.condition(held) && !gd.isOwnable(held) && !me.held.contained.length && !gd.get(held)?.numSlots) {
    const recipeSteps = new Set(recipe?.kind === "steps" ? recipe.steps : []);
    const seen = new Set<number>();
    const options = [];
    for (const thing of things) {
      if (seen.has(thing.id)) continue;
      seen.add(thing.id);
      const use = option(c, age, held, thing, recipeSteps);
      if (use) options.push(use);
    }
    // Otherwise retain nearest-first order, including when there is no lookup.
    options.sort((a, b) => Number(b.matched) - Number(a.matched));
    // Start with exactly the old menu. Never promote a fourth option.
    // An ordinary turn may repeat a previously printed direct use. Extra
    // uses and multi-action swaps require a deliberate look.
    const kept = options.slice(0, MAX_OPTIONS).filter(o => !printed ||
      (o.matched && o.direct !== undefined && printed.includes(o.direct)));
    if (kept.length) lines.push("Possible uses nearby:", ...kept.map(x => x.line));
  }
  const parts = partsOf(gd, recipe);
  const timers: { base: number; forRecipe: boolean; leftMs: number; text: string }[] = [];
  function addTimer(id: number, where: string, since: Since | null) {
    if (!since) return;
    const timer = decayTimer(gd, id, since, now, clock, c.traceDecayInfo);
    if (!timer) return;
    const base = gd.base(id);
    const leftMs = realMs(gd.transition(-1, id)!.autoDecaySeconds, clock) - Math.max(0, now - since.t);
    timers.push({ base, forRecipe: parts?.has(base) ?? false, leftMs, text: `${where} ${timer}.` });
  }
  if (held > 0 && !gd.condition(held)) addTimer(held, `${foodLabel(gd, held)} in your hands`, w.heldSince);
  const heldTimer = timers[0];
  for (const t of things) {
    addTimer(t.id, `${t.label ?? t.name} at (${t.x}, ${t.y})`, w.sinceAt(t.x, t.y));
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
  const timerLines = shown.map((t) => t.text);
  return { text: [...lines, ...timerLines].join("\n"), timers: timerLines.join("\n") };
}

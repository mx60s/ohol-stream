// The game client's hint search: typing "/fire" in the chat box filters the
// hint panel to "MAKING: FIRE", every step from things found in the wild to
// the goal. Mirrors LivingLifePage.cpp getNumHints ("new logic: show all
// trans leading to this target object") and objectBank.cpp
// findObjectsMatchingWords. Agent hints also explain verified repeated fills
// when the client lookup cannot trace a recipe through partial containers.

import { cleanName, type GameData, type Transition } from "./gameData.ts";
import { isOutcomeSet, outcomeProducer, outcomeText } from "./outcomes.ts";
import { production, productionSequence } from "./production.ts";

/** The client searches only when 1-9 objects match (LivingLifePage: hitIDs.size() < 10). */
export const MAX_HITS = 9;
/** names listed when too many things match */
const TOO_MANY_SHOWN = 12;

export type SearchMode = "agent" | "client";

export type SearchResult =
  | { kind: "steps"; query: string; goals: number[]; steps: string[]; fillLines?: number[] }
  /** every match has infinite depth: no chain of transitions from natural things makes it */
  | { kind: "unmakeable"; query: string; names: string[] }
  /** 2-9 objects with different names match */
  | { kind: "several"; query: string; names: string[] }
  | { kind: "tooMany"; query: string; count: number; names: string[] }
  | { kind: "none"; query: string };

/**
 * Objects matching the words, as findObjectsMatchingWords: the words
 * (case-insensitive) as whole words in the description without its
 * "#comment"; of those, only the shallowest (lowest depth); an exact
 * full-name match (again the shallowest) replaces them. Use and variable
 * dummies are not searchable (the client creates them unsearchable).
 */
export function matchObjects(gd: GameData, words: string, mode: SearchMode = "client"): number[] {
  const w = words.trim().replace(/\s+/g, " ").toUpperCase();
  if (!w) return [];
  const hits: number[] = [];
  const exact: number[] = [];
  for (const o of gd.objects.values()) {
    if (o.parent || (mode === "agent" && (gd.isPlaceholder(o.id) || isOutcomeSet(o.id)))) continue;
    const des = o.name.split("#")[0].toUpperCase();
    if (des.trim() === w) exact.push(o.id);
    // the client checks the first occurrence only (strstr)
    const at = des.indexOf(w);
    if (at < 0) continue;
    const front = at === 0 || des[at - 1] === " ";
    const back = at + w.length === des.length || des[at + w.length] === " ";
    if (front && back) hits.push(o.id);
  }
  const shallowest = (ids: number[]) => {
    const d = Math.min(...ids.map((id) => gd.depth(id)));
    return ids.filter((id) => gd.depth(id) === d);
  };
  if (mode === "agent" && exact.length > 1) {
    const plain = exact.find(id => gd.get(id)?.name.toUpperCase() === w);
    if (plain && exact.every(id => !Number.isFinite(gd.depth(id))) && outcomeProducer(gd, plain))
      return [plain];
    const displayed = exact.filter(id => gd.name(id).toUpperCase() === w);
    if (displayed.length && exact.some(id => id === 161 || id === 546 || gd.get(id)?.name.endsWith("#flat rock")))
      return shallowest(displayed);
  }
  return exact.length ? shallowest(exact) : hits.length ? shallowest(hits) : [];
}

// The normal client walk excludes use-count variants. Only cross that
// boundary for an entire, verified sequence of additions of the same item.
// Look up each edge exactly as the game does, never by adjacent object ID.
function fillPath(gd: GameData, goal: number, producers: Transition[]): Transition[] | undefined {
  const parent = gd.get(goal);
  if (!parent || parent.parent || parent.numUses < 2 || !gd.madeOnly(goal)) return;
  const count = parent.numUses;
  for (const end of producers) {
    const item = end.actor;
    if (item <= 0 || isDummy(gd, item) || end.newTarget !== goal || gd.get(end.target)?.parent !== goal) continue;
    if (end.newActor > 0 && gd.base(end.newActor) === item) continue; // a reused tool is not a fresh ingredient
    for (const start of gd.usesAsActor(item)) {
      const first = gd.get(start.newTarget);
      if (first?.parent !== goal || first.useIndex !== 0) continue;
      if (start.target <= 0 || start.target === goal || isDummy(gd, start.target)) continue;
      // A fixed piece of terrain can have building stages with the same
      // metadata. It is not a vessel or the loose starter of a pile.
      // One fixed site really does take repeated additions. Check the whole
      // Stone -> Natural Spring -> Well Site path below, just like any fill.
      if (gd.isPermanent(start.target) && !(item === 33 && start.target === 3030 && goal === 1096)) continue;
      const path: Transition[] = [];
      let target = start.target;
      for (let i = 0; i < count; i++) {
        const t = gd.transition(item, target);
        if (!t || t.lastUseActor || t.lastUseTarget || t.newActor !== end.newActor) break;
        const result = gd.get(t.newTarget);
        const expected = i === count - 1 ? t.newTarget === goal : result?.parent === goal && result.useIndex === i;
        if (!expected) break;
        if (Math.max(gd.depth(item), gd.depth(target)) >= gd.depth(t.newTarget)) break;
        path.push(t);
        target = t.newTarget;
      }
      if (path.length === count) return path;
    }
  }
}

function fillLine(path: Transition[], name: (id: number) => string): string {
  const first = path[0], last = path[path.length - 1];
  if (first.target === 3030 && last.newTarget === 1096)
    return `- Add ${path.length} Stones to one Natural Spring, one at a time. The Well Site counter shows stones in place. At ${path.length}/${path.length} the site is full.`;
  const item = name(first.actor), target = name(first.target);
  // For a pile the starter is itself an item, not an empty container.
  const start = first.actor === first.target
    ? `Put ${item} on another ${target}`
    : `Add one ${item} to the ${target} (1/${path.length} full)`;
  const byproduct = first.newActor > 0 ? ` Each addition leaves ${name(first.newActor)} in hand.` : "";
  return `- ${start}. Add ${path.length - 1} more, one at a time, to make ${name(last.newTarget)}.${byproduct}`;
}

type RecipeStep = { t: Transition; makes: number; fill?: Transition[]; instruction?: string };

function ordinaryProducer(gd: GameData, t: Transition, depth: number, mode: SearchMode): boolean {
  if (t.actor < -1 || t.target === 0 || t.lastUseActor || t.lastUseTarget) return false;
  if (t.actor > 0 && gd.depth(t.actor) >= depth) return false;
  if ((t.target > 0 ? gd.depth(t.target) : 0) >= depth) return false;
  if (isDummy(gd, t.actor) || isDummy(gd, t.target)) return false;
  // Some hand-only effects share -1 with ground. A real ground use must
  // actually leave a product on the tile.
  return mode === "client" || t.target !== -1 || gd.groundUse(t.actor) === t;
}

function eatingByproduct(gd: GameData, t: Transition): boolean {
  return t.actor > 0 && t.target === -1 && t.newTarget === 0 && t.newActor > 0 &&
    t.newActor !== t.actor && gd.isFood(t.actor) && gd.transition(t.actor, -1) === t;
}

/**
 * Walk back from the goals: for each object on the frontier, the producing
 * transition with the lowest max(actor depth, target depth) whose
 * ingredients are both shallower than it (time or bare hands count as 0),
 * skipping last-use and dummy variants; its actor and target join the next
 * frontier. Returns the chosen transitions with the object each one makes,
 * in walk order (goal first). The client mode keeps the original walk.
 * Agent mode can fill a missing step from a verified repeated fill, an
 * equal-depth pour from a vessel, or a byproduct left in hand by eating.
 */
export function walkBack(gd: GameData, goals: number[], mode: SearchMode = "client"): RecipeStep[] {
  const produces = producesMap(gd);
  const chosen: RecipeStep[] = [];
  const used = new Set<Transition>();
  const seen = new Set<number>();
  let frontier = [...goals];
  while (frontier.length) {
    const next: number[] = [];
    for (const o of frontier) {
      const oD = gd.depth(o);
      const sequence = mode === "agent" ? productionSequence(gd, o) : undefined;
      let best = mode === "agent" ? production(gd, o) ?? outcomeProducer(gd, o) : undefined;
      let bestD = Infinity;
      for (const t of best || sequence ? [] : produces.get(o) ?? []) {
        if (used.has(t) || !ordinaryProducer(gd, t, oD, mode)) continue;
        const d = Math.max(t.actor > 0 ? gd.depth(t.actor) : 0, t.target > 0 ? gd.depth(t.target) : 0);
        // The held tool often dominates the depth. In a tie for the same
        // change in hand, prefer a working wild target over preparing one
        // first (for example, taking an egg before drawing pond water).
        if (d < bestD || (mode === "agent" && d === bestD && best &&
            best.target > 0 && gd.depth(best.target) > 0 && t.target > 0 && gd.depth(t.target) === 0 &&
            t.actor > 0 && t.actor === best.actor && t.newActor === o && best.newActor === o && o !== t.actor &&
            !gd.isPlaceholder(t.target) && !gd.isPlaceholder(t.actor) && !gd.isPlaceholder(o) &&
            gd.transition(t.actor, t.target) === t)) {
          bestD = d;
          best = t;
        }
      }
      const fill = sequence?.path ?? (!best && mode === "agent" ? fillPath(gd, o, produces.get(o) ?? []) : undefined);
      if (!best && !fill && mode === "agent" && oD > 0 && Number.isFinite(oD)) {
        // The client depth table does not always give the contents a
        // larger depth than a filled vessel. Cross exactly one tie only
        // when the vessel has an independent, strictly shallower producer.
        best = (produces.get(o) ?? []).find(t => {
          if (t.target !== -1 || t.actor <= 0 || t.actor === o || t.lastUseActor || t.lastUseTarget ||
              isDummy(gd, t.actor) || used.has(t)) return false;
          if (eatingByproduct(gd, t)) return t.newActor === o && gd.depth(t.actor) < oD;
          return t.newTarget === o && gd.groundUse(t.actor) === t && gd.depth(t.actor) === oD &&
            t.newActor > 0 && gd.depth(t.newActor) < oD &&
            (produces.get(t.actor) ?? []).some(other => ordinaryProducer(gd, other, oD, "agent"));
        });
      }
      const inputs = best ?? fill?.[0];
      if (!inputs) continue;
      for (const id of [inputs.actor, inputs.target]) if (id > 0 && !seen.has(id)) (seen.add(id), next.push(id));
      if (best) {
        used.add(best);
        chosen.push({ t: best, makes: o });
      } else if (fill) {
        // Keep the real edges for dependency sorting. Combine them only for display.
        for (let i = fill.length - 1; i >= 0; i--) {
          const t = fill[i];
          if (!sequence) used.add(t);
          chosen.push({ t, makes: t.newTarget, fill, instruction: sequence?.instruction });
        }
      }
    }
    frontier = next;
  }
  return chosen;
}

/** The client lists a part's production once even when distinct steps consume it. */
export function repeatsIngredient(gd: GameData, chosen: RecipeStep[]): boolean {
  const made = new Set(chosen.map(s => s.makes));
  const spent = new Set<number>();
  for (const { t, fill } of chosen) {
    if (fill || wellEffect(gd, t)) continue; // fills have quantities, automatic effects consume no held ingredients
    // "X on another X" already names both copies within a single step.
    for (const id of new Set([t.actor, t.target])) {
      if (!made.has(id) || gd.base(t.newActor) === id || gd.base(t.newTarget) === id) continue;
      if (spent.has(id)) return true;
      spent.add(id);
    }
  }
  return false;
}

/**
 * The walk's steps from raw materials up to the goal: a step comes after
 * every step that makes one of its ingredients; otherwise shallower
 * products first, then the walk order reversed.
 */
export function firstStepFirst<T extends { t: Transition; makes: number }>(gd: GameData, chosen: T[]): T[] {
  const rest = chosen.map((c, i) => ({ c, i })).sort((a, b) => gd.depth(a.c.makes) - gd.depth(b.c.makes) || b.i - a.i);
  const makes = ({ t, makes }: T, id: number) => id > 0 &&
    (makes === id || (t.newActor === id && t.actor !== id) || (t.newTarget === id && t.target !== id));
  const out: T[] = [];
  while (rest.length) {
    const k = rest.findIndex(({ c }) => !rest.some((o) => o.c !== c && (makes(o.c, c.t.actor) || makes(o.c, c.t.target))));
    out.push(rest.splice(Math.max(k, 0), 1)[0].c);
  }
  return out;
}

/** Resolve normal client matches, then render the chosen hint mode. */
export function search(gd: GameData, words: string, mode: SearchMode = "agent"): SearchResult {
  const query = words.trim().replace(/\s+/g, " ");
  let hits = matchObjects(gd, query, mode);
  // A label copied from the view must resolve to that state. In particular
  // the raw catalog can give a crop and its edible product the same name.
  // Keep the client lookup and ordinary, unambiguous searches unchanged.
  if (mode === "agent" && (query.includes("(") ||
      hits.some(id => cleanName(gd.get(id)!.name).toLowerCase() === query.toLowerCase() &&
        gd.name(id).toLowerCase() !== query.toLowerCase()))) {
    const label = query.toLowerCase();
    const exact: number[] = [];
    for (const o of gd.objects.values()) {
      if (!o.parent && !o.person && !gd.isPlaceholder(o.id) && gd.name(o.id).toLowerCase() === label)
        exact.push(o.id);
      // A partially harvested carcass is still the arrow-free state for
      // preparation. Accept only a real feather count copied from the view.
      if (o.parent && label.endsWith(" feathers left)") && gd.name(o.id).toLowerCase() === label)
        exact.push(o.parent);
    }
    // An unsuffixed plant/product collision has one edible label. Keep
    // generic tree queries pointing to the natural version with a branch.
    if (exact.length && (query.includes("(") || exact.some(id => gd.isFood(id)))) {
      const depth = Math.min(...exact.map(id => gd.depth(id)));
      hits = exact.filter(id => gd.depth(id) === depth);
    }
  }
  // A visible debris variant is a valid agent lookup. Keep the client and generic lookup unchanged.
  if (!hits.length && mode === "agent" && /^Milkweed Debris /i.test(query)) {
    const label = query.toLowerCase().replace(/[()]/g, "");
    for (const o of gd.objects.values())
      if (o.name.startsWith("Milkweed Debris#") && gd.name(o.id).toLowerCase().replace(/[()]/g, "") === label) hits.push(o.id);
  }
  const names = [...new Set(hits.map((id) => displayName(gd, id)))];
  if (!hits.length) return { kind: "none", query };
  if (hits.length > MAX_HITS) return { kind: "tooMany", query, count: hits.length, names: names.slice(0, TOO_MANY_SHOWN) };
  const exact = hits.every((id) => cleanName(gd.get(id)!.name).toUpperCase() === query.toUpperCase());
  if (names.length > 1 && !exact) return { kind: "several", query, names };
  if (hits.every(id => !Number.isFinite(gd.depth(id)) && !(mode === "agent" && outcomeProducer(gd, id))))
    return { kind: "unmakeable", query, names };
  return { kind: "steps", query, goals: hits, ...renderSteps(gd, walkBack(gd, hits, mode), mode) };
}

/** Apply optional presentation labels to individual objects only after the path is fixed. */
export function renderSteps(gd: GameData, chosen: RecipeStep[], mode: SearchMode, label?: (id: number, name: string) => string) {
  const name = (id: number) => label ? label(id, gd.name(id)) : gd.name(id);
  const lines = new Set<string>();
  const fillLines: number[] = [];
  for (const { t, fill, instruction } of firstStepFirst(gd, chosen)) {
    if (fill && t !== fill.at(-1)) continue;
    const line = fill ? instruction ?? fillLine(fill, name) : mode === "agent" && eatingByproduct(gd, t)
      ? `- Eating ${name(t.actor)} leaves ${name(t.newActor)} in your hand`
      : stepLine(gd, t, mode, label);
    // Reserve isolated fill lines for containers. Keep the spring, tenth stone
    // and vein together in the ordinary material sequence of long recipes.
    if (fill && !instruction && t.newTarget !== 1096 && !lines.has(line)) fillLines.push(lines.size);
    lines.add(line);
  }
  if (mode === "agent" && chosen[0]?.makes === 3963) {
    lines.add(`- Iron: ${WELL_IRON_RULE}`);
    lines.add(`- Water: ${WELL_WATER_RULE}`);
  }
  return { steps: [...lines], ...(fillLines.length ? { fillLines } : {}) };
}

/** One line: what the history (YOUR LAST ACTIONS) says. */
export function searchSummary(gd: GameData, r: SearchResult): string {
  const q = r.query;
  switch (r.kind) {
    case "none":
      return `nothing is called "${q}"`;
    case "tooMany":
      return `too many things match "${q}" (${r.count}); for example: ${r.names.join(", ")}`;
    case "several":
      return `"${q}" matches: ${r.names.join(", ")}; search one by its full name`;
    case "unmakeable":
      return `${r.names.join(", ")} can't be made: no chain of steps from things found in the wild makes ${r.names.length > 1 ? "them" : "it"}`;
    case "steps": {
      const goals = [...new Set(r.goals.map((id) => displayName(gd, id)))];
      const what = goals.length === 1 && goals[0].toUpperCase() === q.toUpperCase() ? "" : ` (${goals.join(", ")})`;
      if (r.steps.length) return `${searchTitle(r)}${what}: ${r.steps.length} step${r.steps.length === 1 ? "" : "s"} (see SEARCH)`;
      return r.goals.some((id) => gd.depth(id) === 0) ? `${searchTitle(r)}${what}: ${displayName(gd, r.goals[0])} is found in the wild; no steps` : `${searchTitle(r)}${what}: no steps found`;
    }
  }
}

/** "MAKING FIRE" */
export function searchTitle(r: SearchResult): string {
  return `MAKING ${r.query.toUpperCase()}`;
}

/** Most step lines shown in the observation's SEARCH section. */
export const SEARCH_SHOWN = 40;

/** The observation's SEARCH section body (null: nothing to show). */
export function searchSection(r: SearchResult | null | undefined): { title: string; lines: string[] } | null {
  if (!r || r.kind !== "steps" || !r.steps.length) return null;
  if (r.fillLines?.length && r.steps.length > SEARCH_SHOWN) {
    // Reserve space for each fill and the final combination. Balance the rest
    // between early materials and finishing steps such as firing the bowl.
    const keep = new Set([...r.fillLines, r.steps.length - 1].slice(-SEARCH_SHOWN));
    for (let i = 0; keep.size < SEARCH_SHOWN; i++)
      keep.add(i % 2 === 0 ? i / 2 : r.steps.length - (i + 1) / 2);
    const lines: string[] = [];
    let previous = -1;
    for (const i of [...keep].sort((a, b) => a - b)) {
      const gap = i - previous - 1;
      if (gap) lines.push(`... ${gap} intermediate step${gap === 1 ? "" : "s"} omitted`);
      lines.push(r.steps[i]);
      previous = i;
    }
    return { title: searchTitle(r), lines };
  }
  const lines = r.steps.slice(0, SEARCH_SHOWN);
  if (r.steps.length > SEARCH_SHOWN) lines.push(`... and ${r.steps.length - SEARCH_SHOWN} more steps`);
  return { title: searchTitle(r), lines };
}

// Native map.cpp::runTapoutOperation uses object pairs to encode changes
// elsewhere on the map. The first object is a trigger, never a held tool.
export const WELL_IRON_RULE = "Completing a Ready Well Site can automatically loosen Muddy Iron Veins 40, 80, 120 or 160 tiles directly east or west on the same row. This works only if your family has no primary homeland yet.";
const WELL_WATER_RULE = "Use a Shovel to dig a Shallow Well at the Ready Well Site. Draw water from the Shallow Well with a Clay Bowl or an Empty Water Pouch.";

function wellEffect(gd: GameData, t: Transition): string | undefined {
  if (t.actor <= 0 || t.target <= 0 || t.newTarget <= 0) return;
  const actor = gd.base(t.actor);
  if (t.newTarget === 4085 && gd.isPermanent(t.actor))
    return "- When a homeland expires, its well can revert to a Well Site.";
  if (![3963, 662, 4085].includes(actor) || !gd.get(actor)?.name.includes("+tapoutTrigger")) return;
  if (actor === 3963 && t.target === 942 && t.newTarget === 3962)
    return `- ${WELL_IRON_RULE} A loosened vein is called a Loose Muddy Iron Vein.`;
  if (actor === 4085)
    return `- When an old well reverts to a Well Site, a nearby ${displayName(gd, t.target)} can automatically become a ${displayName(gd, t.newTarget)}.`;
  const trigger = actor === 3963 ? "Completing a Ready Well Site" : "Digging a Shallow Well";
  return `- ${trigger} can automatically change a nearby ${displayName(gd, t.target)} into ${displayName(gd, t.newTarget)}.`;
}

/** "- Sharp Stone on Straight Branch: it becomes Long Straight Shaft" */
export function stepLine(gd: GameData, t: Transition, mode: SearchMode = "agent", label?: (id: number, name: string) => string): string {
  const n = (id: number) => label ? label(id, displayName(gd, id)) : displayName(gd, id);
  if (mode === "agent") {
    const chance = outcomeText(gd, t);
    if (chance) return `- Wait for ${n(t.target)}: ${chance}.`;
    if (t.actor === 4748 && t.target === -1 && t.newActor === 2285)
      return "- Find a Tarry Spot in the wild.";
    if (t.actor === 4749 && t.target === -1 && t.newActor === 2307)
      return "- Wait for the Wet Drilling Oil Rig to settle before dismantling it.";
    if (t.actor === -1 && t.target === 2102 && t.newTarget === 2096)
      return "- Wait for the live Arctic Char to stop moving before picking it up.";
    if (t.actor === -1 && t.target === 2812 && t.newTarget === 2817)
      return "- Wait for the shrimp to stop moving in the Net of Shrimp before using it on a Clay Plate.";
    if (t.actor === -2 && t.target === 141 && t.newTarget === 143)
      return `- bare hands on ${n(141)}: it becomes ${n(143)}`;
    if (t.actor === -1 && t.target === 1308 && t.newTarget === 1307)
      return "- Wait for the fresh Stack of Bean Tacos to settle before taking a taco.";
    if (t.actor === -1 && t.newTarget > 0 && n(t.target) === n(t.newTarget) && /#\s*just/i.test(gd.get(t.target)?.name ?? ""))
      return `- Wait for the ${n(t.target)} to settle before using it.`;
    const automatic = wellEffect(gd, t);
    if (automatic) return automatic;
    if (t.actor === 33 && t.target === 1096 && t.newTarget === 3963)
      return "- Add a tenth Stone to the full Well Site to make a Ready Well Site. The site stays in place. Bare hands remove a Stone.";
    if (t.actor === 0 && t.target === 3962 && t.newActor === 290 && !t.lastUseTarget)
      return "- Gather Iron Ore from a Loose Muddy Iron Vein with bare hands, one piece at a time, up to four pieces.";
  }
  if (t.actor === -1) {
    return t.newTarget > 0 ? `- ${n(t.target)} turns into ${n(t.newTarget)} by itself` : `- ${n(t.target)} disappears by itself`;
  }
  // The server's zero-actor transition for held stationery is a SAY effect.
  // A bare-hand USE does not write the words. Do not change client mode.
  if (mode === "agent" && t.actor === 0 && [1616, 3181].includes(t.target) &&
      gd.get(t.target)?.writable && t.newTarget > 0) {
    return `- Hold ${n(t.target)} and use say once (up to 127 characters). It becomes ${n(t.newTarget)}. Whoever picks it up reads it aloud.`;
  }
  const who = t.actor === 0 ? "bare hands" : n(t.actor);
  const same = t.actor > 0 && t.target > 0 && n(t.actor) === n(t.target);
  let where = t.target > 0 ? (same ? `another ${n(t.target)}` : n(t.target)) : "the ground";
  if (mode === "agent" && where === "Canada Goose Pond with Egg" && t.actor > 0 && t.newActor > 0) {
    const plain = gd.idByName("Canada Goose Pond");
    if (plain != null && gd.transition(t.actor, plain)?.newActor === t.newActor)
      where = "Canada Goose Pond (with or without an egg)";
  }
  const out: string[] = [];
  if (t.newActor > 0 && (t.actor <= 0 || gd.base(t.newActor) !== gd.base(t.actor))) out.push(`you get ${n(t.newActor)}`);
  else if (t.actor > 0 && t.newActor === 0 && !same) {
    if (mode === "agent" && [455,463].includes(t.actor) && [465,468,508,811,882].includes(t.newTarget))
      out.push(`the ${who} stays in the work`);
    else if (mode === "agent" && who === "Snare" && gd.transition(0, t.newTarget)?.newActor === t.actor)
      out.push("the Snare is set");
    else out.push(`the ${n(t.actor)} is used up`);
  }
  if (t.newTarget > 0 && (t.target <= 0 || gd.base(t.newTarget) !== gd.base(t.target))) out.push(t.target > 0 ? `it becomes ${n(t.newTarget)}` : `it leaves ${n(t.newTarget)}`);
  else if (t.target > 0 && t.newTarget === 0 && !out.length) out.push(`the ${n(t.target)} is used up`);
  return `- ${who} on ${where}${out.length ? `: ${out.join(", ")}` : ""}`;
}

/** The base object's name: use-count variants ("(4/5 left)") collapse to it; no "#notes". */
function displayName(gd: GameData, id: number): string {
  return gd.name(gd.base(id));
}

function isDummy(gd: GameData, id: number): boolean {
  return id > 0 && !!gd.get(id)?.parent;
}

/** transitionBank producesMap: each transition under its newActor and its newTarget */
const producesCache = new WeakMap<GameData, Map<number, Transition[]>>();
function producesMap(gd: GameData): Map<number, Transition[]> {
  let m = producesCache.get(gd);
  if (m) return m;
  m = new Map();
  const add = (id: number, t: Transition) => {
    const a = m!.get(id);
    if (a) a.push(t);
    else m!.set(id, [t]);
  };
  for (const t of gd.allTransitions()) {
    if (t.newActor !== 0) add(t.newActor, t);
    if (t.newTarget !== 0 && t.newTarget !== t.newActor) add(t.newTarget, t);
  }
  producesCache.set(gd, m);
  return m;
}

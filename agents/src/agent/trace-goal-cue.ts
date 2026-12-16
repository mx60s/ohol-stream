import type { GameData } from "../game/gameData.ts";
import { search, walkBack } from "../game/search.ts";
import { timedDecay } from "./observe.ts";
import type { TraceSaved } from "./trace.ts";
import { thingsAround, type Notice, type ViewCtx } from "./traceview.ts";

// Index possible exact names once. Validate only the titles a player actually
// mentions against the game's search. This never calls recall or records a lookup.
const catalog = new WeakMap<GameData, Map<string, string>>();
const key = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
function titles(gd: GameData) {
  let names = catalog.get(gd);
  if (!names) {
    names = new Map();
    for (const o of gd.objects.values()) {
      if (o.parent || o.person || gd.isPlaceholder(o.id) || !gd.madeOnly(o.id)) continue;
      const title = gd.name(o.id);
      if (title.length <= 64 && /^[a-zA-Z][a-zA-Z0-9' -]*$/.test(title)) names.set(key(title), title);
    }
    catalog.set(gd, names);
  }
  return names;
}

// A broad topic already supported by recall offers a menu. Keep the player's
// own topic, never choose a particular construction, crop or garment for them.
const menus = new Set(["shelter", "house", "hut", "housing", "farm", "farming", "garden", "gardening", "agriculture", "clothes", "clothing"]);
function topicFor(gd: GameData, words: string): string | undefined {
  if (menus.has(words)) return words;
  const title = titles(gd).get(words);
  if (!title) return;
  const r = search(gd, title);
  if (r.kind === "steps" && r.steps.length && r.goals.length === 1 && gd.name(r.goals[0]) === title) return title;
}

const intent = /\b(?:make|making|build(?:ing)?|construct(?:ing)?|creat(?:e|ing)|craft(?:ing)?|start(?:ing)?|light(?:ing)?|ignit(?:e|ing)|assembl(?:e|ing)|produc(?:e|ing)|generat(?:e|ing)|weav(?:e|ing)|fashion(?:ing)?)\s+(?:(?:an?|the|some|another|my|our|one|two|more)\s+)?/gi;
const nonIntent = /\b(?:not|never|no|without|avoid|stop|stopped|quit|cannot|can['’]t|won['’]t|don['’]t|isn['’]t|decided against|instead of|failed|failure|already|finished|completed|managed|succeeded|abandon|tell|ask|asked|teach|help|watch|show|she|he|they|someone|if|whether)\b/i;
const boundary = /^(?:$|[.,:;!?)\]]|\s+(?:and|or|by|using|with|without|at|for|in|inside|outside|on|from|as|to|towards?|near|next|so|after|before|first|then|now|again|around|if|while|once|when|until|that|this|quickly|instead)\b)/i;

/** Require a production verb followed by an exact title. Try the longest name
 * first. A failed, abandoned or delegated plan is not an invitation to help. */
export function statedTopics(gd: GameData, goal: string): string[] {
  const topics = new Set<string>();
  for (const m of goal.matchAll(intent)) {
    const clause = goal.slice(0, m.index).split(/[.;,!?]/).at(-1)!;
    if (nonIntent.test(clause) || /["“”]/.test(clause)) continue;
    const rest = goal.slice(m.index! + m[0].length);
    if (/\b(?:isn['’]t|doesn['’]t|didn['’]t|won['’]t|cannot|failed|impossible|has failed|hasn['’]t|not working|is done|is complete)\b/i.test(rest.split(/[.;,!?]/)[0])) continue;
    const words = /^[a-zA-Z][a-zA-Z0-9' -]*/.exec(rest.slice(0, 65))?.[0] ?? "";
    for (const word of [...words.matchAll(/[a-zA-Z0-9'-]+/g)].reverse()) {
      const end = word.index! + word[0].length;
      if (!boundary.test(rest.slice(end))) continue;
      const topic = topicFor(gd, key(words.slice(0, end)));
      if (!topic) continue;
      topics.add(topic);
      break;
    }
  }
  return [...topics];
}

// A quick decay visible nearby could be the next stage of work already in
// progress. Wild plants can change on their own, including after map creation.
const natural = new WeakMap<GameData, Set<number>>();
function timedWork(c: ViewCtx, held: number) {
  const { gd } = c;
  const quick = (id: number) => (timedDecay(gd, id)?.autoDecaySeconds ?? Infinity) <= 30;
  if (quick(held)) return true;
  let wild = natural.get(gd);
  if (!wild) {
    wild = new Set();
    for (const o of gd.objects.values()) {
      if (!o.mapChance) continue;
      for (let id = o.id; id > 0 && !wild.has(id); id = gd.transition(-1, id)?.newTarget ?? 0) wild.add(id);
    }
    natural.set(gd, wild);
  }
  return thingsAround(c).some(t => !wild.has(t.id) && quick(t.id));
}

export function goalCue(c: ViewCtx, tr: TraceSaved, goal: string): Notice | undefined {
  const key = tr.recipe ? "largerRecipe" : "goalRecipe";
  const last = tr.turns.at(-1);
  if (tr.recipe?.parent || !last || last.world != null || tr.mem.told.includes(key)) return;
  const changed = last.name === "set_goal" ? tr.results.includes("Your goal is set.")
    : last.name === "think" && tr.results.some(r => /^You thought for \d+ turns?\./.test(r) && r.endsWith(" Your goal is now: " + goal));
  if (!changed || /\brecall\b/i.test(goal)) return;
  const { w, gd } = c;
  const me = w.self;
  if (!me || w.currentAge(me) < 3 || w.carrierOf(me) || me.held.id < 0 || gd.condition(me.held.id) ||
      w.food <= Math.max(3, Math.floor(w.foodCapacity / 4)) || timedWork(c, me.held.id)) return;
  // Broad menus don't set a recipe lookup age. Don't repeat one still in view.
  const known = (name: string) => Object.hasOwn(tr.mem.lookups, name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()) ||
    (menus.has(name) && tr.turns.some(t => t.name === "recall" && String(t.args.topic).trim().toLowerCase() === name));
  const topics = statedTopics(gd, goal).filter(name => !known(name));
  if (!topics.length) return;
  // Don't pick one side of an unresolved alternative. If all are recognised,
  // give equivalent examples in the same order that the player chose.
  const unresolved = goal.split(/[.!?;]/).some(sentence => {
    const choices = sentence.split(/\bor\b/i);
    if (choices.length < 2) return false;
    const named = choices.map(s => statedTopics(gd, s.trim()).some(n => topics.includes(n)));
    return named.some(Boolean) && !named.every(Boolean);
  });
  if (tr.recipe) {
    // A player who looked up a component may later explicitly name the
    // intended result. Offer the lookup once, leaving the component open.
    if (unresolved || topics.length !== 1 || menus.has(topics[0]) || /\bor\b/i.test(goal)) return;
    const component = tr.recipe.title;
    const complete = search(gd, topics[0]);
    if (complete.kind !== "steps" || !walkBack(gd, complete.goals, "agent").some(({ t }) =>
        [t.actor, t.target].some(id => id > 0 && gd.name(id) === component))) return;
    return { key, text: `${component} is part of the ${topics[0]} recipe. To see the whole recipe, call recall with ${JSON.stringify({ topic: topics[0] })}.` };
  }
  if (topics.length > 3 || unresolved) {
    return { key, text: "For recipe help, you can call recall with the name of what you want to make as the topic." };
  }
  const args = topics.map(topic => JSON.stringify({ topic }));
  const options = args.length === 1 ? args[0] : args.slice(0, -1).join(", ") + " or " + args.at(-1);
  return { key, text: "For recipe help, you can call recall with " + options + "." };
}

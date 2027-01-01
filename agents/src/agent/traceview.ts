// What the trace format's world messages say (TRACE_FORMAT=1; docs/trace-format.md): the look, the closing line
// "Hands: ... Food: N of M. Weather: ...", what is new in view, what happened meanwhile, the results of actions as plain
// sentences, name targeting, what she has seen (for recall) and the notices told once. Pure functions over the
// character's own World: nothing here knows more than her client was sent.

import type { World, Player, Heard, SeenEvent } from "../game/world.ts";
import type { ObjStack } from "../protocol/types.ts";
import { cleanName, secondaryState, withArticle, type GameData } from "../game/gameData.ts";
import { stateLabel, foodLabel, foodTitle, foodMarksEnabled, unlabelItem } from "./food-labels.ts";
import { foodAtSighting, handFood, sayLimit } from "../game/body.ts";
import { isOutcomeSet, outcomeText } from "../game/outcomes.ts";
import { kitchenNote } from "../game/kitchen-feedback.ts";
import { plantNote } from "../game/plant-feedback.ts";
import { repeatsIngredient, renderSteps, stepLine, walkBack, search, WELL_IRON_RULE, type SearchResult } from "../game/search.ts";
import { BIOMES, conditionLine, thingName, THINKING_MARK, timedDecay } from "./observe.ts";
import { heatWord, personAge } from "./compact.ts";
import { sexWord, type PeopleView } from "./people.ts";
import { BABY_FEEDING_LEVEL, fedSecondsLeft, nurses } from "./babycare.ts";
import { givenNotice, isHungryBabyCry } from "./salience.ts";
import { gameSecondsFor, turnsFor, turnsTextWall, type TurnClock } from "./turns.ts";
import { fullSpeechAt, FULL_SPEECH_AGE, FULL_SPEECH_BIRTHDAY, FULL_SPEECH_LIMIT, FULL_SPEECH_RULE } from "../game/speech.ts";
import { FULL_SPEECH, MAX_PEOPLE, PEOPLE_RADIUS, VIEW_RADIUS } from "../config.ts";
import { SPEECH_RADIUS_TILES } from "./prompt.ts";
import type { Action } from "./reply.ts";
import { stepFailed } from "./steps.ts";
import type { KeptEntry } from "./kept.ts";

export type Pos = [number, number];

const dist = (a: Pos, b: Pos) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** a sentence: capitalised, ending with a full stop (or the mark it already has) */
const sentence = (s: string) => {
  const t = s.trim();
  return t ? cap(/[.!?]"?$/.test(t) ? t : `${t}.`) : "";
};
const tiles = (n: number) => `${n} tile${n === 1 ? "" : "s"}`;
const turnsN = (n: number) => `${n} turn${n === 1 ? "" : "s"}`;

/** "north-east", "south", ... ("" on the same tile) */
export function compass(from: Pos, to: Pos): string {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const ns = Math.abs(dy) * 2 >= Math.abs(dx) ? (dy > 0 ? "north" : dy < 0 ? "south" : "") : "";
  const ew = Math.abs(dx) * 2 >= Math.abs(dy) ? (dx > 0 ? "east" : dx < 0 ? "west" : "") : "";
  return ns && ew ? `${ns}-${ew}` : ns || ew;
}

/** Read a relative go target in the same words as a sighting ("2 north-east"). Other targets use the name resolver. */
export function compassDestination(from: Pos, target: string): Pos | string | null {
  const walk = /^(?:(-?\d+(?:\.\d+)?)(?: (?:tiles?|steps?))? )?((?:north|south)(?:[ -]?(?:east|west))?|east|west|[ns][ew]?|[ew])$/i.exec(target);
  if (!walk) return null;
  const distance = Number(walk[1] ?? 1);
  if (!Number.isSafeInteger(distance) || distance < 1) return "give a positive whole number of tiles for a compass walk";
  const dir = walk[2].toLowerCase();
  const dx = /(?:east|e)$/.test(dir) ? distance : /(?:west|w)$/.test(dir) ? -distance : 0;
  const dy = dir.startsWith("n") ? distance : dir.startsWith("s") ? -distance : 0;
  const to: Pos = [from[0] + dx, from[1] + dy];
  return to.every(Number.isSafeInteger) ? to : "that compass destination is too far away";
}

/** a thing's place from where she stands: "1 north", "here" */
export function thingWhere(from: Pos, to: Pos): string {
  const d = dist(from, to);
  return d === 0 ? "here" : `${d} ${compass(from, to)}`;
}

/** a person's place: "8 tiles east", "beside you" */
export function personWhere(from: Pos, to: Pos): string {
  const d = dist(from, to);
  return d <= 1 ? "beside you" : `${tiles(d)} ${compass(from, to)}`;
}

/** a place further off, as recall gives it: "at (-297, 442), 7 tiles south-east" */
export function placeWhere(from: Pos, to: Pos): string {
  const d = dist(from, to);
  return `at (${to[0]}, ${to[1]})${d ? `, ${tiles(d)} ${compass(from, to)}` : ", where you stand"}`;
}

/** a thing's name as the messages show it */
export function shownName(name: string): string {
  return name.replace(/ \(with branch\)/i, " with a branch");
}

/** What a view function needs: the character's world and how she knows people. */
export interface ViewCtx {
  w: World;
  gd: GameData;
  pv: PeopleView;
  clock: TurnClock;
  /** Server game seconds, stable across reconnects and clock speed changes. */
  gameS?: number;
  flowerOf?: (id: number) => string | null;
  thinking?: (id: number) => boolean;
  resultHints?: boolean;
  traceWorkingMemory?: boolean;
  traceDecayInfo?: boolean;
  traceRecipeOnly?: boolean;
  /**
   * the food of another character whose mind runs in this same process, as its own client was told it (null: not one
   * of ours, or not known). Used only to say that a baby is hungry: the game shows nobody another's food.
   */
  foodOf?: (id: number) => { food: number; cap: number } | null;
}

export interface Thing {
  x: number;
  y: number;
  id: number;
  name: string;
  /** Optional display text. Targeting and sighting keys always use name. */
  label?: string;
  d: number;
}

function stackLabel(gd: GameData, stack: ObjStack): string {
  return gd.describeStack(stack, id => stateLabel(foodLabel(gd, id)));
}

function tileLabel(gd: GameData, stack: ObjStack, name: string): string {
  if (!stack.contained.length) return foodLabel(gd, stack.id, name);
  // Preserve extra text such as ownership and the identity of someone buried here.
  const plain = shownName(gd.describeStack(stack));
  const marked = shownName(stackLabel(gd, stack));
  return name.startsWith(plain) ? marked + name.slice(plain.length) : name;
}

/** every thing within `radius` of her, nearest first */
export function thingsAround(c: ViewCtx, radius = VIEW_RADIUS): Thing[] {
  const me = c.w.self;
  if (!me) return [];
  const pos = c.w.posOf(me);
  const out: Thing[] = [];
  const marks = foodMarksEnabled();
  for (let dy = -radius; dy <= radius; dy++)
    for (let dx = -radius; dx <= radius; dx++) {
      const x = pos[0] + dx, y = pos[1] + dy;
      const cell = c.w.cell(x, y);
      if (!cell || !cell.obj.id) continue;
      let name = shownName(thingName(c.w, c.gd, c.pv, x, y));
      // Same catalog title, different visible states. Group and target these
      // separately in the local view. Sighting keys still use gd.name(id).
      if (name === "Threshed Wheat") {
        const straw = c.gd.transition(0, cell.obj.id)?.newActor;
        name += straw && c.gd.name(straw) === "Straw" ? " (straw attached)" : " (straw removed)";
      }
      const t: Thing = { x, y, id: cell.obj.id, name, d: Math.max(Math.abs(dx), Math.abs(dy)) };
      const label = stateLabel(marks ? tileLabel(c.gd, cell.obj, name) : name);
      if (label !== name) t.label = label;
      out.push(t);
    }
  return out.sort((a, b) => a.d - b.d || (a.x - pos[0]) ** 2 + (a.y - pos[1]) ** 2 - ((b.x - pos[0]) ** 2 + (b.y - pos[1]) ** 2));
}

/** everyone else within PEOPLE_RADIUS, nearest first (a baby in her own arms included) */
export function peopleAround(c: ViewCtx): Player[] {
  const me = c.w.self;
  if (!me) return [];
  const pos = c.w.posOf(me);
  return [...c.w.players.values()].filter((p) => p.id !== me.id && dist(pos, c.w.posOf(p)) <= PEOPLE_RADIUS).sort((a, b) => dist(pos, c.w.posOf(a)) - dist(pos, c.w.posOf(b)));
}

/** "your daughter", "your baby", "your mother", ... or null for someone who is no close relation */
export function relationWord(w: World, p: Pick<Player, "id" | "ancestors" | "eveId" | "female">, age: number): string | null {
  const me = w.self;
  if (!me) return null;
  if (me.ancestors[0] === p.id) return "your mother";
  if (p.ancestors[0] === me.id) return age < 3 ? "your baby" : p.female == null ? "your child" : p.female ? "your daughter" : "your son";
  if (me.ancestors[1] && me.ancestors[1] === p.id) return "your grandmother";
  if (p.ancestors[1] === me.id) return "your grandchild";
  if (me.ancestors[0] && p.ancestors[0] === me.ancestors[0]) return p.female == null ? "your sibling" : p.female ? "your sister" : "your brother";
  if (me.eveId && p.eveId === me.eveId) return "your family";
  return null;
}

/** a name without her own family's name: someone of her family is called by their own name ("LENA II") */
export function familyShort(c: ViewCtx, name: string): string {
  const me = c.w.self;
  const fam = me ? c.w.familySurname(me) : null;
  return fam && name.length > fam.length + 1 && name.toUpperCase().endsWith(` ${fam.toUpperCase()}`) ? name.slice(0, -fam.length - 1) : name;
}

/** a person in a few words: "LENA II", "your baby", "the woman with the white poppy" */
export function shortRef(c: ViewCtx, id: number, fallback = "someone"): string {
  if (id === c.w.selfId) return "you";
  const p = c.w.players.get(id);
  if (!p) return familyShort(c, c.pv.ref(id, fallback));
  const name = c.pv.knownName(p);
  if (name) return familyShort(c, name);
  const rel = relationWord(c.w, p, c.w.currentAge(p));
  if (rel && rel !== "your family") return rel;
  return c.pv.shortDescribe(p);
}

/** a person as the look lists them, without their place: "LENA II (your daughter, 4, orange iris in hair)", "A woman, 23, with a white poppy" */
export function personName(c: ViewCtx, p: Player): string {
  const age = c.w.currentAge(p);
  const name = c.pv.knownName(p);
  const rel = relationWord(c.w, p, age);
  const flower = c.flowerOf?.(p.id) ?? null;
  const fl = flower ? `${flower} in hair` : null;
  if (name) return `${familyShort(c, name)} (${[rel, personAge(age), fl].filter(Boolean).join(", ")})`;
  if (rel && rel !== "your family") return `${cap(rel)} (${[rel === "your baby" ? (p.female == null ? null : p.female ? "girl" : "boy") : null, personAge(age), fl, "no name yet"].filter(Boolean).join(", ")})`;
  return cap(c.pv.describe(p));
}

/** One person of the look: who, where, and what they are doing. */
export function personText(c: ViewCtx, p: Player): string {
  const w = c.w, me = w.self!;
  const pos = w.posOf(me), at = w.posOf(p);
  const age = w.currentAge(p);
  const carrier = w.carrierOf(p);
  const mine = p.ancestors[0] === me.id;
  let where: string;
  if (carrier?.id === me.id) where = "in your arms";
  else if (carrier) where = `in the arms of ${shortRef(c, carrier.id)}, ${personWhere(pos, at)}`;
  else where = age < 3 && dist(pos, at) <= 1 ? "on the ground beside you" : age < 3 ? `on the ground ${personWhere(pos, at)}` : personWhere(pos, at);
  const bits: string[] = [];
  // (someone on their feet and not walking is standing: not said, to keep the line short)
  if (!carrier && age >= 3 && (c.thinking?.(p.id) || w.isWalking(p))) bits.push(c.thinking?.(p.id) ? THINKING_MARK : "walking");
  if (p.held.id < 0) {
    // the one carried is named in a few words (and is "you" when it is her); a carried person has no line of their own
    bits.push(`carrying ${-p.held.id === me.id ? "you" : w.players.has(-p.held.id) ? shortRef(c, -p.held.id) : "a baby"}`);
  } else if (p.held.id > 0) {
    const k = c.gd.condition(p.held.id);
    if (k?.kind === "wound") bits.push(`wounded (${c.gd.name(p.held.id)})`);
    else if (k?.kind === "sickness") bits.push(`sick (${c.gd.name(p.held.id)})`);
    else bits.push(`holding ${withArticle(k ? c.gd.name(p.held.id) : stackLabel(c.gd, p.held))}`);
  }
  if (p.dying && !c.gd.condition(p.held.id)) bits.push("dying");
  // a baby's food: hungry when its own client says so (or, for her own baby, when her estimate has run out)
  const hungry = age < 3 ? babyHungry(c, p) : null;
  if (mine && age < 3 && c.resultHints && nurses(w, me)) {
    if (carrier?.id === me.id) bits.push("fed while you hold " + (p.female === false ? "him" : "her"));
    else if (!nurses(w, carrier)) {
      const left = fedSecondsLeft(w, p.id);
      if (hungry) bits.push("crying with hunger");
      else if (left != null && left > 0) bits.push(`may get hungry in ${turnsTextWall(left, c.clock)}`);
      else if (left != null && hungry == null) bits.push("getting hungry");
    }
  } else if (hungry && !nurses(w, carrier)) bits.push("crying with hunger");
  const who = personName(c, p);
  return `${who}${who.endsWith(")") ? " " : ", "}${where}${bits.length ? `, ${bits.join(", ")}` : ""}.`;
}

/**
 * Is this baby (under 3) hungry, that is, at the food where a nursing woman's pick-up feeds it (server
 * babyFeedingLevel, 2 or lower)? From the baby's own food when its mind runs in this process (ViewCtx.foodOf); null =
 * not known. (Her own estimate from her last pick-up, agent/babycare.ts, is told as an estimate: "will be getting
 * hungry"; a food cry heard from a baby whose food is not known counts as hunger in babyLines.)
 */
export function babyHungry(c: ViewCtx, p: Player): boolean | null {
  const w = c.w;
  if (nurses(w, w.carrierOf(p))) return false;
  const f = c.foodOf?.(p.id);
  return f ? f.food <= BABY_FEEDING_LEVEL : null;
}

/** A BABY pickup and continued holding have different feeding rules. Report the actual pair when it changes. */
function nursingWhileHeld(c: ViewCtx, previous: string | null): { state: string | null; text?: string } {
  const w = c.w, me = w.self!;
  if (!c.resultHints) return { state: null };
  const carrying = me.held.id < 0;
  const carrier = carrying ? me : w.carrierOf(me);
  const child = carrying ? w.players.get(-me.held.id) : me;
  if (!child || !carrier || carrier.female == null) return { state: null };

  const nursing = nurses(w, carrier), canEat = w.currentAge(child) >= 3;
  const state = [carrier.id, child.id, nursing, canEat].join(":");
  if (state === previous) return { state };
  if (carrying) {
    if (nursing) return { state, text: canEat
      ? "This child's food does not drain in your arms. At 3 a child can also eat independently once set down."
      : "This baby's food does not drain while you hold them." };
    return { state, text: canEat
      ? "You cannot nurse this child. Their food still drains in your arms. Set them down near food so they can eat."
      : "You cannot nurse this baby. Their food still drains in your arms. Set them down beside a woman who can nurse so she can pick them up, or give the hungry baby food after setting them down." };
  }
  if (nursing) return { state, text: canEat
    ? "Your food does not drain while she holds you. You can jump down and eat independently."
    : "Your food does not drain while this woman holds you." };
  return { state, text: canEat
    ? "This person cannot nurse you. Your food still drains in their arms. You can jump down and eat."
    : "This person cannot nurse you. Your food still drains in their arms. Use say with \"F\" when hungry so someone can feed you." };
}

/** a sound a baby makes for food: "F", "FF", "FE", "FEE", "FEED", "FOOD" */
export function isFoodCry(text: string): boolean {
  return /^(F+E*D?|FOOD)[.!?]*$/i.test(text.trim());
}

const KIN = /^(?:(my|your|our|the|her|his) )?(?:(?:own|little|new|newborn|small) )*(baby|newborn|infant|child|kid|daughter|son|little one|girl|boy)(?: (girl|boy|daughter|son|child))?$/;

export type KinChoice = { kind: "one"; id: number } | { kind: "several"; people: Player[] } | { kind: "none" };

/**
 * The person that words like "your baby", "my baby", "baby", "my daughter", "my son" or "my child" mean among `people`
 * (those in view, nearest first): her own child first; "baby" with none of her own in view is the one baby in view.
 * Several fit: none is chosen and they are returned, so the refusal can say which. Words that are not of this kind: none.
 */
export function kinTarget(c: ViewCtx, text: string, people: readonly Player[]): KinChoice {
  const me = c.w.self;
  const m = KIN.exec(text.toLowerCase().replace(/[^a-z]+/g, " ").trim());
  if (!me || !m) return { kind: "none" };
  const [, poss, word, extra] = m;
  const own = poss === "my" || poss === "your" || poss === "our";
  // "the girl" and "boy" are descriptions, not kin words
  if ((word === "girl" || word === "boy") && !own) return { kind: "none" };
  const sexed = [extra, word].find((x) => /^(daughter|girl|son|boy)$/.test(x ?? ""));
  const sex = sexed ? /^(daughter|girl)$/.test(sexed) : null;
  const baby = /^(baby|newborn|infant|little one)$/.test(word);
  const fits = (p: Player) => sex == null || p.female == null || p.female === sex;
  const youngest = (ps: Player[]) => {
    const babies = ps.filter((p) => c.w.currentAge(p) < 3);
    const small = ps.filter((p) => c.w.currentAge(p) < 5);
    return baby ? (babies.length ? babies : small) : ps;
  };
  const pick = (ps: Player[]): KinChoice => (ps.length === 1 ? { kind: "one", id: ps[0].id } : ps.length ? { kind: "several", people: ps } : { kind: "none" });
  const mine = youngest(people.filter((p) => p.ancestors[0] === me.id && fits(p)));
  if (mine.length || own || !baby) return pick(mine);
  return pick(people.filter((p) => c.w.currentAge(p) < 3 && fits(p)));
}

/** her own child in words that say which: "ELIRA", "your baby girl with the pink iris" */
export function childRef(c: ViewCtx, p: Player): string {
  const name = c.pv.knownName(p);
  if (name) return familyShort(c, name);
  const rel = relationWord(c.w, p, c.w.currentAge(p)) ?? "the child";
  const flower = c.flowerOf?.(p.id) ?? null;
  const sex = rel === "your baby" ? (p.female == null ? "" : p.female ? " girl" : " boy") : "";
  return `${rel}${sex}${flower ? ` with the ${flower}` : ""}`;
}

/**
 * What a naming phrase did, and where the child is: "You named your baby ELIRA. She is on the ground 1 tile east, not in
 * your arms." (a mother who names with empty arms must not think she holds the child). null if the one named is gone.
 */
export function namedText(c: ViewCtx, ids: readonly number[]): string | null {
  const w = c.w, me = w.self;
  const p = ids.length ? w.players.get(ids[0]) : undefined;
  if (!me || !p) return null;
  const full = c.pv.knownName(p) ?? p.name ?? w.names.get(p.id) ?? null;
  if (!full) return null;
  const name = familyShort(c, full);
  const age = w.currentAge(p);
  const rel = p.ancestors[0] === me.id ? relationWord(w, p, age) : null;
  const she = p.female === false ? "He" : "She";
  const pos = w.posOf(me), at = w.posOf(p);
  const d = dist(pos, at);
  const spot = d === 0 ? "at your feet" : `${tiles(d)} ${compass(pos, at)}`;
  const carrier = w.carrierOf(p);
  const where = carrier?.id === me.id ? `${she} is in your arms.` : carrier ? `${she} is in the arms of ${shortRef(c, carrier.id)}, ${spot}.` : age < 3 ? `${she} is on the ground ${spot}, not in your arms.` : `${she} is ${spot}.`;
  return `${rel ? `You named ${rel} ${name}.` : `This named ${name}.`} ${where}`;
}

/** what the harness has told her about babies' hunger (kept with the life): per baby, the round it was last told */
export interface BabyTold {
  /** baby id -> the round she was last told it is crying with hunger (absent: not hungry, or not told yet) */
  cry: Record<string, number>;
  /** baby id -> the moment (World.now) it was set down for which "will be getting hungry" was told */
  ground: Record<string, number>;
}

/** rounds between two tellings of the same hungry baby: to its mother, and to another adult */
export const CRY_EVERY_MOTHER = 3;
export const CRY_EVERY_OTHER = 5;

/**
 * The lines about hungry babies due with this message (docs/trace-format.md "A hungry baby"), and the sounds they
 * replace. A woman is told when her own baby under 3 becomes hungry, wherever she is, and again every CRY_EVERY_MOTHER
 * rounds while it stays hungry within hearing; any other adult within hearing gets a shorter line every CRY_EVERY_OTHER
 * rounds. A sound a hungry baby makes (a word, a face) is heard as that crying, at once, and is not quoted. When her
 * estimate of time before her baby gets hungry on the ground runs out she is told once. Nothing is marked here: the caller
 * keeps `cry` and `ground` once the message is answered.
 */
export function babyLines(c: ViewCtx, told: BabyTold, i: { heard: readonly Heard[]; seen: readonly SeenEvent[]; round: number }): { lines: string[]; heard: Set<Heard>; seen: Set<SeenEvent>; cry: Record<string, number>; ground: Record<string, number> } {
  const w = c.w, me = w.self;
  const out = { lines: [] as string[], heard: new Set<Heard>(), seen: new Set<SeenEvent>(), cry: { ...told.cry }, ground: { ...told.ground } };
  if (!me) return out;
  const myAge = w.currentAge(me);
  const pos = w.posOf(me);
  // A child can wean in sight. Don't carry an old hunger alert past that birthday.
  for (const notices of [out.cry, out.ground]) {
    for (const key of Object.keys(notices)) {
      const child = w.players.get(Number(key));
      if (!child || (c.traceWorkingMemory && w.currentAge(child) >= 3)) delete notices[key];
    }
  }
  if (myAge < 3) return out;
  for (const p of w.players.values()) {
    if (p.id === me.id || w.currentAge(p) >= 3) continue;
    const key = String(p.id);
    const mine = p.ancestors[0] === me.id;
    const at = w.posOf(p);
    const d = dist(pos, at);
    const hears = d <= SPEECH_RADIUS_TILES;
    const carrier = w.carrierOf(p);
    const said = i.heard.filter((h) => h.speakerId === p.id && !h.notice && !h.read);
    const faces = i.seen.filter((e) => e.kind === "emote" && e.people[0]?.id === p.id);
    const state = babyHungry(c, p);
    // its food is known (its mind runs here): hunger is said from that food alone. Not known: a food cry is the only
    // sign, and it is worded as a cry ("crying for food"), not as a fact
    const byCry = state == null && !nurses(w, carrier) && said.some((h) => isFoodCry(h.text));
    const hungry = state === true || byCry;
    const crying = byCry ? "crying for food" : "crying with hunger";
    const her = p.female === false ? "him" : "her";
    const she = p.female === false ? "He" : "She";
    if (!hungry) {
      delete out.cry[key];
      // her own baby on the ground: her estimate of how long it stays full has run out (told once per time set down)
      const rec = w.babyCare.get(p.id);
      const left = fedSecondsLeft(w, p.id);
      if (mine && rec?.downAt != null && left != null && left <= 0 && out.ground[key] !== rec.downAt && nurses(w, me)) {
        out.ground[key] = rec.downAt;
        out.lines.push(`${cap(childRef(c, p))} has been on the ground for ${turnsTextWall((w.now() - rec.downAt) / 1000, c.clock)} and will be getting hungry.`);
      }
      continue;
    }
    if (!mine && myAge < 14) continue;
    // what it said and the faces it made are the crying
    for (const h of said) out.heard.add(h);
    for (const e of faces) out.seen.add(e);
    const last = out.cry[key];
    const sound = hears && said.length + faces.length > 0;
    const due = last == null ? mine || hears : hears && (sound ? i.round !== last : i.round - last >= (mine ? CRY_EVERY_MOTHER : CRY_EVERY_OTHER));
    if (!due) continue;
    out.cry[key] = i.round;
    const rec = w.babyCare.get(p.id);
    if (mine && rec?.downAt != null) out.ground[key] = rec.downAt;
    const inArms = carrier?.id === me.id;
    const where = inArms ? "in your arms" : carrier ? `in the arms of ${shortRef(c, carrier.id)}, ${personWhere(pos, at)}` : personWhere(pos, at);
    if (!mine) {
      out.lines.push(`${cap(shortRef(c, p.id))} is ${crying}, ${where}.`);
      continue;
    }
    const name = c.pv.knownName(p);
    const who = name ? `Your baby ${familyShort(c, name)}` : "Your baby";
    const first = `${who} is ${hears ? crying : "hungry"}, ${where}.`;
    const next = !nurses(w, me) ? `You cannot nurse ${her}. Once ${she.toLowerCase()} is on the ground, give ${her} food or let a nursing woman pick ${her} up.` : inArms ? "" : carrier ? `${she} is not fed there. Only a woman of 14 to 40 feeds ${her} by picking ${her} up.` : `Pick ${her} up to feed ${her}.`;
    out.lines.push(next ? `${first} ${next}` : first);
  }
  return out;
}

/** a description that begins a clause, not a sentence ("A woman, 23" -> "a woman, 23"); names keep their capitals */
function lower(s: string): string {
  return /^(A|An|The|Your) /.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
}

function thingGroupText(pos: Pos, { t, n }: { t: Thing; n: number }): string {
  const name = t.label ?? t.name;
  return `${n > 1 ? `${n} ${name}, nearest` : name} ${thingWhere(pos, [t.x, t.y])}.`;
}

/** things grouped by name, nearest of each: "Stone 1 north. 3 Wild Onion, nearest 4 north-east." */
export function thingsText(pos: Pos, things: readonly Thing[], maxKinds = 60): string {
  const groups = new Map<string, { t: Thing; n: number }>();
  for (const t of things) {
    const g = groups.get(t.name);
    if (g) g.n++;
    else groups.set(t.name, { t, n: 1 });
  }
  const all = [...groups.values()];
  const out = all.slice(0, maxKinds).map(g => thingGroupText(pos, g));
  if (all.length > maxKinds) out.push(`And ${all.length - maxKinds} more kind${all.length - maxKinds === 1 ? "" : "s"} of thing: look shows them all.`);
  return out.join(" ");
}

const RESOURCE_RADIUS = 20;
/** the kinds of thing a look gives with their distance and direction (the nearest); the rest are named only */
export const LOOK_NEAR_KINDS = 8;

/**
 * The look: where she is, the people, the things close by, the nearest water and fire (docs/trace-format.md section 3).
 * It is the whole of the `look` tool's result and part of the opening message.
 */
export function lookText(c: ViewCtx, far?: FarSight[]): string {
  const w = c.w, me = w.self;
  if (!me) return "You have no body yet.";
  const pos = w.posOf(me);
  const here = w.cell(pos[0], pos[1]);
  const carrier = w.carrierOf(me);
  const L: string[] = [];
  L.push(`You are at (${pos[0]}, ${pos[1]}) on ${here ? BIOMES[here.biome] ?? "strange ground" : "unknown ground"}${here?.floor ? `, on ${c.gd.name(here.floor)}` : ""}${carrier ? `, in the arms of ${shortRef(c, carrier.id)}` : ""}.`);
  const cond = conditionLine(w, c.gd, me, c.clock);
  if (cond) L.push(cond);
  if (w.homesick) L.push("You feel homesick: you are outside your family's homeland.");
  // someone in another person's arms is told on that person's line ("carrying LENA III"), not twice
  const people = peopleAround(c).filter((p) => {
    const by = w.carrierOf(p);
    return !by || by.id === me.id;
  });
  L.push(people.length ? `People: ${people.slice(0, MAX_PEOPLE).map((p) => personText(c, p)).join(" ")}${people.length > MAX_PEOPLE ? ` And ${people.length - MAX_PEOPLE} more.` : ""}` : "People: nobody in view.");
  // the nearest kinds with their place; the kinds beyond them by name only (any of them can be walked to by name)
  const things = thingsAround(c);
  const kinds = [...new Set(things.map((t) => t.label ?? t.name))];
  const near = new Set(kinds.slice(0, LOOK_NEAR_KINDS));
  L.push(things.length ? `Close by: ${thingsText(pos, things.filter((t) => near.has(t.label ?? t.name)))}` : "Close by: nothing.");
  if (kinds.length > LOOK_NEAR_KINDS) L.push(`Farther off: ${kinds.slice(LOOK_NEAR_KINDS).join(", ")}.`);
  let water: Thing | null = null, fire: Thing | null = null;
  for (const t of thingsAround(c, RESOURCE_RADIUS)) {
    if (!water && c.gd.isWaterSource(t.id)) water = t;
    if (!fire && c.gd.heatOf(t.id) > 0 && !c.gd.isPerson(t.id)) fire = t;
    if (water && fire) break;
  }
  L.push(water ? `Water: ${c.gd.name(water.id)} ${thingWhere(pos, [water.x, water.y])}.` : "Water: none in view.");
  if (fire) L.push(`Warmth: ${c.gd.name(fire.id)} ${thingWhere(pos, [fire.x, fire.y])}.`);
  // Capture only the two results actually printed. Rendering a snapshot
  // or building a prompt that never gets answered does not change memory.
  if (c.traceWorkingMemory && far) for (const t of [water, fire]) {
    if (!t || t.d <= VIEW_RADIUS) continue;
    const cell = w.cell(t.x, t.y);
    if (cell?.obj.id === t.id) far.push({ ...sighting(c, t), seenAt: cell.t });
  }
  return L.join("\n");
}

/** what she holds, for the closing line: "empty", "Stone", "LENA III (your baby)" */
export function handsText(c: ViewCtx): string {
  const me = c.w.self;
  if (!me || me.held.id === 0) return "empty";
  if (me.held.id < 0) {
    const b = c.w.players.get(-me.held.id);
    if (!b) return "a baby";
    const name = c.pv.knownName(b);
    const rel = relationWord(c.w, b, c.w.currentAge(b));
    return name ? `${familyShort(c, name)}${rel && rel !== "your family" ? ` (${rel})` : ""}` : rel && rel !== "your family" ? rel : lower(c.pv.describe(b));
  }
  const k = c.gd.condition(me.held.id);
  if (k) return `taken by ${k.kind === "mark" ? "the" : `a ${k.kind}:`} ${c.gd.name(me.held.id)}`;
  return stackLabel(c.gd, me.held);
}

/** Weather is the player’s local heat reading, including the effects of clothing and warmth. */
export function traceWeather(heat: number): string {
  const band = heatWord(heat);
  if (band === "comfortable") return "comfortable.";
  const label = band === "very cold" ? "cold" : band === "cold" ? "cool" : band === "very hot" ? "hot" : "warm";
  return `${label}.`;
}

export const TRACE_CLOTHING = process.env.TRACE_CLOTHING !== "0";

/** The closing line of every world message: hands, food and heat as they are now. */
export function statusLine(c: ViewCtx): string {
  const w = c.w;
  // Keep the final line machine-readable. Identical shoes occupy different slots.
  const worn = w.self?.clothing.flatMap((item, slot) => item.id > 0 ? [slot + " " + c.gd.name(item.id)] : []) ?? [];
  return (TRACE_CLOTHING && worn.length ? "Wearing (slot and item): " + worn.join(", ") + ".\n" : "") +
    `Hands: ${handsText(c)}. Food: ${w.food} of ${w.foodCapacity}. Weather: ${traceWeather(w.heat)}`;
}

/** Who she is, for the opening: "You are LENA KRETZSCHMER, 23, the first of the Kretzschmer family. You wear a purple lily in your hair." */
export function identityText(c: ViewCtx): string {
  const w = c.w, me = w.self!;
  const age = w.currentAge(me);
  const eve = me.ancestors.length === 0;
  const fam = w.familySurname(me);
  const family = fam ? `the ${fam[0]}${fam.slice(1).toLowerCase()} family` : "your family";
  const name = me.name ?? w.names.get(me.id) ?? null;
  const years = age < 1 ? "a newborn" : String(Math.floor(age + 1e-9));
  const of = eve ? `the first of ${family}` : fam ? `of ${family}` : null;
  const who = name ? `You are ${name}, ${years}${of ? `, ${of}` : ""}.` : `You are ${age < 3 ? `${withArticle(sexWord(me.female, age))}${age < 1 ? ", newborn" : `, ${years}`}` : `${withArticle(sexWord(me.female, age))}, ${years}`}${of ? `, ${of}` : ""}. You have no first name yet.`;
  const flower = c.flowerOf?.(me.id);
  return `${who}${flower ? ` You wear ${withArticle(flower)} in your hair.` : ""}`;
}

/** who she is, her goal if she has one, and one look, with the closing line: the body of an opening message */
export function snapText(c: ViewCtx, goalLine: string | null = null, hungerAdvice?: string): string {
  return `${identityText(c)}\n${goalLine ? `${goalLine}\n` : ""}${lookText(c)}${hungerAdvice ? `\n${hungerAdvice}` : ""}\n\n${statusLine(c)}`;
}

// --- what is new in view

/** what she has in view now, as keys: a thing on its tile, a person */
export function viewKeys(c: ViewCtx): string[] {
  return [...thingsAround(c).map((t) => `${t.x},${t.y}:${t.name}`), ...peopleAround(c).map((p) => `p:${p.id}`)];
}

/** the names of the kinds of thing in view now (what a look tells her) */
export function kindsInView(c: ViewCtx): string[] {
  return [...new Set(thingsAround(c).map((t) => t.name))];
}

/**
 * "Now in view: ...": the people in view now who were not at her last message, and of the things newly in view (she
 * moved, or they arrived or were put down) the kinds she has not been told of in this window, at most `maxKinds`,
 * nearest first, then how many more kinds there are. A thing she put down herself is said when she comes back to it
 * ("where you left it"), not when she has just put it down. `told`: the kinds she has been told of. Returns the line
 * (null: nothing to say) and the kinds it named.
 */
export function newInView(c: ViewCtx, before: readonly string[] | null, told: readonly string[] = [], maxKinds = 5, feedback = ""): { text: string | null; kinds: string[] } {
  const me = c.w.self;
  if (!me || !before) return { text: null, kinds: [] };
  const had = new Set(before), known = new Set(told);
  const pos = c.w.posOf(me);
  const people = peopleAround(c).filter((p) => me.held.id !== -p.id && !had.has(`p:${p.id}`) && !c.w.carrierOf(p));
  const fresh = thingsAround(c).filter((t) => !had.has(`${t.x},${t.y}:${t.name}`));
  // (a tree she took a branch from was last changed by her too, but she did not leave it there)
  const own = fresh.filter((t) => c.w.cell(t.x, t.y)?.by === me.id && !c.gd.get(t.id)?.permanent);
  const others = fresh.filter((t) => !own.includes(t) && !known.has(t.name));
  const groups = new Map<string, { t: Thing; n: number }>();
  for (const t of others) {
    const g = groups.get(t.name);
    if (g) g.n++;
    else groups.set(t.name, { t, n: 1 });
  }
  const all = [...groups.values()];
  const out: string[] = people.slice(0, 6).map((p) => personText(c, p));
  // her own things, when she is back in sight of them (not the thing she has just put down beside her)
  for (const t of own.filter((x) => x.d > 1).slice(0, 3)) out.push(`${t.label ?? t.name} ${thingWhere(pos, [t.x, t.y])}, where you left it.`);
  for (const { t, n } of all.slice(0, maxKinds)) {
    // The result may already explain the state. Still report the location.
    const explained = t.label && t.label === stateLabel(t.name) && feedback.includes(t.label);
    out.push(thingGroupText(pos, { t: explained ? { ...t, label: undefined } : t, n }));
  }
  const more = all.length - maxKinds;
  if (more > 0) out.push(`And ${more} more kind${more === 1 ? "" : "s"} of thing: look shows them all.`);
  return { text: out.length ? `Now in view: ${out.join(" ")}` : null, kinds: all.slice(0, maxKinds).map((g) => g.t.name) };
}

/** One departure per person who was in the previous view and has actually left.
 * Use the name this observer knew while the person was visible. No off-screen
 * lookups for names, positions, routes or intentions. */
export function departures(c: ViewCtx, mem: TraceMemory, seen: readonly SeenEvent[]): string | null {
  if (!mem.view || !c.w.self) return null;
  const prior = new Set(mem.view);
  const present = new Set(peopleAround(c).map(p => p.id));
  const died = new Set(seen.filter(e => e.kind === "died").map(e => e.people[0]?.id));
  const lines = new Map<number, string>();
  for (const e of seen) {
    if (e.kind !== "view" || e.text !== "{0} went out of view") continue;
    const p = e.people[0];
    if (!p || !("female" in p) || p.id === c.w.self.id || !prior.has(`p:${p.id}`) || present.has(p.id) || died.has(p.id)) continue;
    const sight = c.w.lastInView.get(p.id);
    if (!sight?.onFoot) continue;
    const known = mem.people[String(p.id)]?.name;
    const flower = c.flowerOf?.(p.id);
    const who = known ? familyShort(c, known) : `the ${sexWord(p.female, p.age)}${flower ? ` with the ${flower}` : ""}`;
    const direction = sight.step ? `, going ${compass([0, 0], sight.step)}` : "";
    lines.set(p.id, `${cap(who)} left your eyeline${direction}.`);
  }
  return [...lines.values()].slice(0, 6).join(" ") || null;
}

// --- meanwhile

/** a heard line as a clause: `LENA III cried "F", 4 tiles south-west.` */
export function heardText(c: ViewCtx, h: Heard): string | null {
  const w = c.w, me = w.self;
  if (!me) return null;
  if (h.speakerId === me.id) return h.read ? `You read aloud${h.readFrom ? ` from the ${h.readFrom}` : ""}: "${h.spoken ?? h.text}".` : null;
  if (h.notice) return sentence(h.text);
  const pos = w.posOf(me);
  const sp = h.speakerId != null ? w.players.get(h.speakerId) : undefined;
  if (h.speakerId == null) return sentence(`Words came from ${thingWhere(pos, [h.x, h.y])}: ${c.pv.quotedSpeech(h)}`);
  const who = shortRef(c, h.speakerId);
  const where = sp ? (me.held.id === -sp.id ? "in your arms" : w.carrierOf(me)?.id === sp.id ? "holding you" : personWhere(pos, w.posOf(sp))) : null;
  // a baby's food cry: "cried", unless its food is known and it is fed. Then it is speech, and its mother is told she is not hungry
  const cry = !h.read && !!sp && w.currentAge(sp) < 3 && isFoodCry(h.text);
  const fed = cry && babyHungry(c, sp!) === false;
  const verb = h.read ? `read aloud${h.readFrom ? ` from the ${h.readFrom}` : ""}:` : cry && !fed ? "cried" : "said";
  const notHungry = fed && sp!.ancestors[0] === me.id ? ` ${sp!.female === false ? "He" : "She"} is not hungry.` : "";
  return `${cap(who)} ${verb} ${c.pv.quotedSpeech(h).replace(/ \[game: this named (.*)\]$/, " (this named $1)")}${where ? `, ${where}` : ""}.${notHungry}`;
}

/** an event she saw, as one short clause, with places told from where she stands */
export function seenClause(c: ViewCtx, e: SeenEvent): string {
  const me = c.w.self;
  const pos = me ? c.w.posOf(me) : ([0, 0] as Pos);
  // These event formats include the complete item name, before substituting player names.
  let event = e.text;
  if (foodMarksEnabled() && (e.kind === "ate" || e.kind === "did")) {
    event = event.replace(/^(\{0\} (?:ate|put down|picked up) an? )(.+?)(?= (?:at|from) \(-?\d+, -?\d+\)$|$)/,
      (_, prefix, item) => prefix + foodTitle(c.gd, item));
  }
  if (e.kind === "did" || e.kind === "ate")
    event = event.replace(/: it became (.+)$/, (_, item) => ": it became " + stateLabel(foodTitle(c.gd, item)));
  const line = event.replace(/\{(\d+)\}/g, (_m, i: string) => {
    const p = e.people[Number(i)];
    return p ? shortRef(c, p.id) : "someone";
  });
  const placed = line.replace(/ (at|from|to) \((-?\d+), (-?\d+)\)/g, (_m, _prep: string, x: string, y: string) => {
    const at: Pos = [Number(x), Number(y)];
    return dist(pos, at) <= 1 ? " beside you" : ` ${tiles(dist(pos, at))} ${compass(pos, at)}`;
  });
  return sentence(placed.replace(/\bpicked up you\b/, "picked you up").replace(/\bput down you\b/, "put you down").replace(/: it became (.*)$/, ". It became $1").replace(/: nothing happened$/, ", and nothing happened"));
}

/** the salient events' reasons that only repeat a heard line (the words themselves are in the message) */
const SPEECH_REASON = /(spoke nearby|said your name|spoke to you)$|\bsays "|^your baby .*is crying with hunger$/;

export interface MeanwhileInput {
  /** lines heard since her last message */
  heard: readonly Heard[];
  /** what she saw happen since her last message */
  seen: readonly SeenEvent[];
  /** the reasons of the salient events since her last message (agent/salience.ts) */
  alerts: readonly string[];
  /** Witness IDs aligned with alerts. Older saves carry only the reason text. */
  deathIds?: readonly (number | undefined)[];
  /** TRACE_OTHERS_ACTIONS=1: what each other person in view just did, one clause each */
  othersActions: boolean;
  /** events already told another way in this message (the birth and carrying notices) */
  skip?: RegExp | null;
  /** the lines about hungry babies (babyLines), and the sounds they stand for, which are not told again */
  babies?: { lines: readonly string[]; heard: ReadonlySet<Heard>; seen: ReadonlySet<SeenEvent> } | null;
  /** what this message's results already say: an alert worded there is not said twice */
  told?: string;
}

/** a dangerous animal's alert (agent/salience.ts dangerEvents): its kind and the tile it was on */
const DANGER_ALERT = /^an? (.+?) is (?:right here|\d+ tiles? away to the [a-z-]+), at \((-?\d+), (-?\d+)\)$/;
const DEATH_ALERT = /^(.+) died (\d+) tiles away$/;
const GRAVE_PUT = /^\{0\} put down an? [^{}]*\bGrave\b/;

/**
 * A dangerous animal's alert told from where she stands now: the alert was made at some moment of a walk, and its
 * distance is stale by the time she reads it. The nearest animal of that kind in view now is the one told; if none is
 * in view any more, that is said.
 */
export function dangerText(c: ViewCtx, reason: string): string | null {
  const m = DANGER_ALERT.exec(reason);
  const me = c.w.self;
  if (!m || !me) return null;
  const pos = c.w.posOf(me);
  const kind = m[1].toLowerCase();
  let best: Pos | null = null;
  const R = 12;
  for (let dy = -R; dy <= R; dy++)
    for (let dx = -R; dx <= R; dx++) {
      const at: Pos = [pos[0] + dx, pos[1] + dy];
      const id = c.w.objAt(at[0], at[1]).id;
      if (id > 0 && c.gd.name(id).toLowerCase() === kind && (!best || dist(pos, at) < dist(pos, best))) best = at;
    }
  const an = /^[aeiou]/.test(kind) ? "An" : "A";
  if (!best) return `${an} ${kind} came near and is out of sight now.`;
  const d = dist(pos, best);
  return d === 0 ? `${an} ${kind} is right where you stand.` : `${an} ${kind} is ${tiles(d)} away, to the ${compass(pos, best)}.`;
}

/** "X died N tiles away" (agent/salience.ts deathEvent) as a sentence */
function deathAlertText(reason: string): string | null {
  const m = DEATH_ALERT.exec(reason);
  if (!m) return null;
  const d = Number(m[2]);
  return `${cap(m[1])} died${d <= 1 ? " beside you" : `, ${tiles(d)} away`}.`;
}

/** an alert (the reason of a salient event) as the messages word it: places from where she stands, no shorthand */
export function alertText(c: ViewCtx, reason: string): string {
  if (foodMarksEnabled()) reason = reason.replace(/ gave you (an? )(.+?)(?=\. It was set down(?: beside you)? at \(-?\d+, -?\d+\)$)/,
    (_, article, item) => " gave you " + article + foodTitle(c.gd, item));
  // her baby's food cry, as the event that woke her words it (agent/salience.ts speechEvent)
  const cry = /^(.+?) says "[^"]*"(?: in your arms)? \((?:hungry|you can't nurse|in .*? arms, but)/.exec(reason);
  if (cry) return `${cap(cry[1].replace(/^your baby \((.*)\)$/, "your baby"))} is crying for food.`;
  return dangerText(c, reason) ?? deathAlertText(reason) ?? sentence(reason.replace(/\((\d+)\/(\d+)\)/, "($1 of $2)").replace(/\bSTARVING\b/, "starving"));
}

/** A witness knows the cause and the place. A succession notice may also supply
 * the full name of a leader. No other notice can disclose a stranger's identity. */
export function deathText(c: ViewCtx, e: SeenEvent, leader?: string): string | null {
  const me = c.w.self;
  const m = /^\{0\} died at \((-?\d+), (-?\d+)\)(?:: (.*))?$/.exec(e.text);
  const p = e.people[0];
  if (!me || !m || !p) return null;
  const pos = c.w.posOf(me);
  const at: Pos = [Number(m[1]), Number(m[2])];
  const snap = "female" in p ? p : null;
  const kin = snap ?? c.w.lineage.get(p.id);
  const rel = kin ? relationWord(c.w, { id: p.id, female: snap?.female ?? null, ancestors: kin.ancestors, eveId: kin.eveId }, snap?.age ?? 20) : null;
  const known = snap && c.pv.knownName(snap);
  const name = known ? familyShort(c, known) : null;
  const description = () => snap ? c.pv.shortDescribe(snap).replace(/ at \(-?\d+, -?\d+\)$/, "") : shortRef(c, p.id);
  const close = rel && rel !== "your family" ? rel : null;
  const who = leader ? (close ? cap(close) + ", " + leader + "," : leader)
    : close ? cap(close) + (name ? " " + name : "") : name ?? cap(description());
  const cause = m[3] === "starved" ? "died of hunger" : m[3] === "old age" ? "died of old age"
    : m[3]?.startsWith("killed by ") ? "was " + m[3] : "died";
  const d = dist(pos, at);
  const where = d <= 1 ? "beside you" : tiles(d) + " " + compass(pos, at);
  const grave = c.gd.name(c.w.objAt(at[0], at[1]).id);
  if (!/grave/i.test(grave) && d <= VIEW_RADIUS) return who + " " + cause + " " + where + ".";
  const whose = snap?.female == null ? "Their" : snap.female ? "Her" : "His";
  return who + " " + cause + ". " + whose + " grave is " + where + ".";
}

// Only parse the native succession notices. Speech and other server messages
// pass through unchanged, even when a player quotes a succession announcement.
const SUCCESSION = /^YOUR ((?:(?:HIGH|SUPREME) )?(?:LORD|LADY|BARON|BARONESS|COUNT|COUNTESS|DUKE|DUCHESS|KING|QUEEN|EMPEROR|EMPRESS))(?: (.+?))? HAS DIED\.\s*(?:\/|\*\*|:)?\s*(YOU HAVE INHERITED (?:HIS|HER) POSITION|YOU NOW HAVE NO LEADER|(?:YOU NOW FOLLOW YOUR|YOUR PRIME LEADER IS NOW YOUR) (.+?))\.?$/;
const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, l => l.toUpperCase());

function succession(c: ViewCtx, heard: readonly Heard[], deaths: Map<number, SeenEvent>): Map<Heard, string> {
  const notices = new Map<Heard, string>();
  for (const h of heard) {
    if (!h.notice || h.speakerId != null) continue;
    const match = SUCCESSION.exec(h.text);
    if (!match) continue;
    const [, title, name, change, next] = match;
    const leader = name ? titleCase(title) + " " + name : "Your " + title.toLowerCase();
    // The server supplies a title and a name, no ID. Never join by proximity,
    // cause, first name alone, or event order when several people die together.
    const matches = name ? [...deaths].filter(([,e]) => {
      const p = e.people[0];
      return ("name" in p ? p.name : null) === name;
    }) : [];
    let death = leader + " died.";
    if (matches.length === 1) {
      const [id, e] = matches[0];
      const line = deathText(c, e, leader);
      if (line) { death = line; deaths.delete(id); }
    }
    let result = change[0] + change.slice(1).toLowerCase() + ".";
    if (next) {
      result = (change.startsWith("YOU NOW FOLLOW") ? "You now follow " : "Your prime leader is now ") +
        next.replace(/^(?:(?:HIGH|SUPREME) )?[A-Z]+/, titleCase);
      // A second, private pointer can repeat the new leader and supply a location.
      // Retain that location only if the complete title and name agree.
      const pointer = heard.find(line => line.notice && line.speakerId == null &&
        line.text.startsWith("Your leader is ") && line.text.includes("(your " + next.toLowerCase() + ")."));
      const location = pointer && /\. They are at (\(-?\d+, -?\d+\))(?:, (\d+) tiles? from you)?\.$/.exec(pointer.text);
      if (pointer && location) {
        const [, xy, distance] = location;
        result += " at " + xy + (distance == null ? "" : +distance <= 1 ? ", beside you" : ", " + tiles(+distance) + " away");
        notices.set(pointer, "");
      }
      result += ".";
    }
    notices.set(h, death + " " + result);
  }
  return notices;
}

/**
 * "Meanwhile: ...": speech she can hear, her own children, and anything done to her. With othersActions also what each
 * other person in view just did (the latest thing each). null when nothing happened.
 */
export function meanwhileText(c: ViewCtx, m: MeanwhileInput): string | null {
  const w = c.w, me = w.self;
  if (!me) return null;
  const out: string[] = [...(m.babies?.lines ?? [])];
  const deaths = new Map<number, SeenEvent>();
  for (const e of m.seen) if (e.kind === "died" && e.people[0]) deaths.set(e.people[0].id, e);
  const witnessed = new Set(deaths.keys());
  const changes = succession(c, m.heard, deaths);
  for (const h of m.heard) {
    if (m.babies?.heard.has(h)) continue;
    const t = changes.get(h) ?? heardText(c, h);
    if (t) out.push(t);
  }
  const mine = (id: number) => (w.players.get(id) ?? w.lineage.get(id))?.ancestors[0] === me.id;
  const KINDS = new Set(["did", "tried", "ate", "baby", "emote", "wiggle", "named", "born", "rocket", "flight", "war", "wounded"]);
  const latest = new Map<number, SeenEvent>();
  const seen: SeenEvent[] = [];
  for (const e of m.seen) {
    if (e.kind === "died") continue;
    // the grave the game puts where someone died is not something that person did
    if (e.kind === "did" && GRAVE_PUT.test(e.text)) continue;
    if (m.babies?.seen.has(e)) continue;
    if (!KINDS.has(e.kind)) continue;
    const actor = e.people[0]?.id;
    if (actor === me.id) continue;
    const aboutMine = e.people.some((p) => mine(p.id)) || e.people.slice(1).some((p) => p.id === me.id);
    if (aboutMine || e.kind === "war") seen.push(e);
    else if (m.othersActions && actor != null) latest.set(actor, e);
  }
  // A give can also arrive as an ordinary visible drop. Replace just
  // that observation when giver, item and landed tile all agree. The
  // matching alert below is then removed by the usual de-duplication.
  for (const e of [...seen, ...latest.values()].sort((a, b) => a.t - b.t)) {
    const drop = e.kind === "did" && e.people[0] && m.alerts.length
      ? /^\{0\} put down (.+) at \((-?\d+), (-?\d+)\)$/.exec(e.text) : null;
    if (drop) {
      const who = c.pv.ref(e.people[0].id);
      const at: Pos = [Number(drop[2]), Number(drop[3])];
      const gift = [true, false].map(near => givenNotice(who, drop[1], at, near)).find(s => m.alerts.includes(s));
      if (gift) {
        out.push(alertText(c, gift));
        continue;
      }
    }
    out.push(seenClause(c, e));
  }
  for (const [i, a] of m.alerts.entries()) {
    if (SPEECH_REASON.test(a) || m.skip?.test(a)) continue;
    const death = DEATH_ALERT.exec(a);
    if (death) {
      const id = m.deathIds?.[i];
      if (id != null ? witnessed.has(id) : m.seen.some(e => {
        const p = e.people[0];
        if (e.kind !== "died" || !p) return false;
        const name = "name" in p && p.name;
        if (name && [name, familyShort(c, name)].includes(death[1])) return true;
        return "female" in p && c.pv.shortDescribe(p).toLowerCase() === death[1].toLowerCase();
      })) continue;
    }
    const t = alertText(c, a);
    if (!m.told?.includes(t)) out.push(t);
  }
  const uniq = [...new Set(out.filter(Boolean))];
  // Deduplicate by player ID, never by the text of two similar deaths.
  for (const e of deaths.values()) {
    const line = deathText(c, e);
    if (line) uniq.push(line);
  }
  return uniq.length ? `Meanwhile: ${uniq.join(" ")}` : null;
}

// --- name targeting

const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, " ").replace(/^(the|a|an|my|some|nearest|closest|that|this) /, "").replace(/\s+/g, " ").trim();
const normFull = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/^(the|a|an|my|some|nearest|closest|that|this) /, "").replace(/\s+/g, " ").trim();
const single = (s: string) => s.split(" ").map((w) => (w.length > 3 ? w.replace(/(ies)$/, "y").replace(/([^s])s$/, "$1") : w)).join(" ");
/** a thing's own name: without what it holds, who owns it, or whose grave it is ("Basket of Soil" is its own name) */
const bare = (name: string) => name.replace(/ containing .*$/, "").replace(/ \(owned by .*\)$/, "").replace(/^(.*\bGrave\b.*?) of .*$/, "$1");

/** A name from this turn's food suggestion, optionally with its displayed stock, plant label or relative location. */
export function namesCuedFood(target: string, name: string, where?: string): boolean {
  const full = normFull(name);
  const plain = normFull(name.replace(/ \((?:\d+\/\d+ left|plant)\)$/i, ""));
  const query = normFull(unlabelItem(target)).replace(/(\d+) tiles? /g, "$1 ");
  return [full, plain].some(n => query === n || (!!where && query === `${n} ${normFull(where)}`));
}

/** how well `query` names a thing called `name`: 2 = it is its name, 1 = its words are all in the name, 0 = no */
export function nameMatch(query: string, name: string): 0 | 1 | 2 {
  // The same tree is displayed as “with a branch” and stored as “(with branch)”.
  // Preserve an explicit request, but let either state match an unqualified tree name.
  // Keep an explicit visual qualifier when norm strips parentheses from generic names.
  query = shownName(query).replace(/Milkweed Debris \(with (pods|flowers)\)$/i, "Milkweed Debris with $1");
  name = name.replace(/ Tree with a branch$/i, " Tree (with branch)");
  if (/^threshed wheat straw (?:attached|removed)$/.test(normFull(query)))
    return normFull(query) === normFull(name) ? 2 : 0;
  const q = norm(query), qf = normFull(query);
  if (!q) return 0;
  if (/\((?:regrowing|rabbit (?:hiding|peeking|emerging)|goose swimming|feather available|on flat rock|half|embedded chisel)\)/i.test(query)) {
    const state = bare(name).replace(/ \(\d+\/\d+ left\)$/, "");
    return qf === normFull(state) || qf === normFull(name) ? 2 : 0;
  }
  if (qf === norm(name) && secondaryState(name)) return 1;
  const forms = [norm(name), normFull(name), norm(bare(name)), normFull(bare(name)), normFull(name.replace(/ with a /g, " with "))];
  if (forms.includes(q) || forms.includes(qf) || forms.includes(single(q)) || forms.includes(normFull(query.replace(/ with a /gi, " with ")))) return 2;
  const words = new Set(normFull(name).split(" ").flatMap((w) => [w, single(w)]));
  return single(q).split(" ").every((w) => words.has(w)) || q.split(" ").every((w) => words.has(w)) ? 1 : 0;
}

export type ThingChoice =
  | { kind: "one"; thing: Thing }
  /** several different things fit: nothing is chosen */
  | { kind: "several"; things: Thing[] }
  | { kind: "none" };

/**
 * The thing a name means among `things` (nearest first): the nearest one whose name it is; else, if the words fit
 * things of one name only, the nearest of those; if they fit things of different names nothing is chosen (the nearest
 * of each is returned so the refusal can list them). Never a guess.
 */
export function chooseThing(query: string, things: readonly Thing[]): ThingChoice {
  query = unlabelItem(query);
  const exact = things.filter((t) => nameMatch(query, t.name) === 2);
  if (exact.length) return { kind: "one", thing: exact[0] };
  const part = things.filter((t) => nameMatch(query, t.name) === 1);
  const names = new Map<string, Thing>();
  for (const t of part) if (!names.has(bare(t.name))) names.set(bare(t.name), t);
  if (names.size === 1) return { kind: "one", thing: part[0] };
  if (names.size > 1) return { kind: "several", things: [...names.values()] };
  return { kind: "none" };
}

/** "Stone 1 north, Big Hard Rock 5 south-east" for a refusal: the nearest few kinds of thing */
export function nearbyNames(pos: Pos, things: readonly Thing[], n = 6): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of things) {
    if (seen.has(t.name)) continue;
    seen.add(t.name);
    out.push(`${t.label ?? t.name} ${thingWhere(pos, [t.x, t.y])}`);
    if (out.length >= n) break;
  }
  return out.join(", ");
}

// --- what she has seen (for recall and for walking to places out of view)

/** per thing name: its object id and the places she has seen one, latest first */
export type Places = Record<string, { id: number; at: Pos[]; until?: Record<string, number> }>;
/** per person she has seen: the name she knows them by (null: none) and where she last saw them */
export type PeopleSeen = Record<string, { name: string | null; x: number; y: number }>;

const PLACES_PER_NAME = 6;
const PLACES_NAMES = 400;

type Sighting = { name: string; id: number; x: number; y: number; until?: number };
export type FarSight = Sighting & { seenAt: number };

function sighting(c: ViewCtx, t: Thing): Sighting {
  const { x, y, id } = t;
  const item: Sighting = { name: c.gd.name(id), x, y, id };
  // Estimate once at sighting. A plant changing stages can still be harvested
  // there, so warn only about transitions that empty the tile.
  const decay = timedDecay(c.gd, id);
  const since = decay?.newTarget === 0 && c.w.sinceAt(x, y);
  if (since && c.gameS != null) {
    const elapsed = gameSecondsFor(Math.max(0, c.w.now() - since.t), c.clock);
    item.until = c.gameS + decay.autoDecaySeconds - elapsed;
  }
  return item;
}

function rememberPlace(places: Places, { name, id, x, y, until }: Sighting): void {
  const p = (places[name] ??= { id, at: [] });
  p.id = id;
  const i = p.at.findIndex(at => at[0] === x && at[1] === y);
  if (i >= 0) p.at.splice(i, 1);
  p.at.unshift([x, y]);
  if (p.at.length > PLACES_PER_NAME) {
    const removed = p.at.pop()!;
    if (p.until) delete p.until[String(removed)];
  }
  if (until != null) (p.until ??= {})[String(p.at[0])] = until;
  else if (p.until) delete p.until[String(p.at[0])];
}

function trimPlaces(places: Places): void {
  const names = Object.keys(places);
  for (const k of names.slice(0, Math.max(0, names.length - PLACES_NAMES))) delete places[k];
}

/** Accept the reported last sighting only. A later map update must never
 * substitute an unreported item at the same coordinates. */
export function keepFarPlaces(w: World, places: Places, far: readonly FarSight[]): void {
  if (!far.length) return;
  for (const s of far) {
    const cell = w.cell(s.x, s.y);
    if (cell?.t !== s.seenAt || cell.obj.id !== s.id) continue;
    for (const [name, p] of Object.entries(places)) {
      if (name === s.name) continue;
      const i = p.at.findIndex(([x, y]) => x === s.x && y === s.y);
      if (i < 0) continue;
      p.at.splice(i, 1);
      if (p.until) delete p.until[`${s.x},${s.y}`];
      if (!p.at.length) delete places[name];
    }
    rememberPlace(places, s);
  }
  trimPlaces(places);
}

/** Note everything in view: things by name and tile (a remembered thing that is no longer on its tile is forgotten), people by where they are. */
export function notePlaces(c: ViewCtx, places: Places, people: PeopleSeen): void {
  const me = c.w.self;
  if (!me) return;
  const pos = c.w.posOf(me);
  // remembered things on tiles she can see now: gone or changed ones are dropped
  for (const [name, p] of Object.entries(places)) {
    p.at = p.at.filter(([x, y]) => {
      if (dist(pos, [x, y]) > VIEW_RADIUS || c.gd.name(c.w.objAt(x, y).id) === name) return true;
      if (p.until) delete p.until[`${x},${y}`];
      return false;
    });
    if (!p.at.length) delete places[name];
  }
  // New entries go to the front. Insert nearest last to retain them at the cap.
  const visible = thingsAround(c);
  if (c.traceWorkingMemory) visible.reverse();
  for (const t of visible) rememberPlace(places, sighting(c, t));
  trimPlaces(places);
  for (const p of peopleAround(c)) {
    const [x, y] = c.w.posOf(p);
    people[String(p.id)] = { name: c.pv.knownName(p), x, y };
  }
}

type Place = { name: string; at: Pos; stale: boolean };

/** Prefer a sighting still within its estimated lifetime. Direct sight always wins over a timer. */
function comparePlaces(pos: Pos, a: Place, b: Place): number {
  return Number(a.stale) - Number(b.stale) || dist(pos, a.at) - dist(pos, b.at);
}

/** Check each saved tile against the player's map before ranking. A different
 * item at a remembered location invalidates that food sighting, without revealing the replacement. */
function nearestPlace(name: string, p: Places[string], pos: Pos, gameS?: number, c?: ViewCtx): Place | null {
  const food = c?.traceRecipeOnly && handFood(c.gd, p.id);
  let best: Place | null = null;
  for (const at of p.at) {
    const until = p.until?.[String(at)];
    const next = { name, at, stale: until != null && gameS != null && gameS >= until && dist(pos, at) > VIEW_RADIUS };
    if (c && food) {
      const id = foodAtSighting(c.w, c.gd, { x: at[0], y: at[1], id: p.id });
      if (id === 0) continue;
      if (id === undefined) next.stale = true;
      else next.name = c.gd.name(id);
    }
    if (!best || comparePlaces(pos, next, best) < 0) best = next;
  }
  return best;
}

export function rememberedPlace(query: string, places: Places, pos: Pos, gameS?: number, c?: ViewCtx): Place | null {
  for (const level of [2, 1] as const) {
    let best: Place | null = null;
    for (const [name, p] of Object.entries(places)) {
      if (nameMatch(query, name) !== level) continue;
      const next = nearestPlace(name, p, pos, gameS, c);
      if (next && (!best || comparePlaces(pos, next, best) < 0)) best = next;
    }
    if (best) return best;
  }
  return null;
}

// --- results as plain sentences

export interface ResultCtx {
  /** For recipe-book pilots, explain newly created intermediate states. */
  recipeData?: GameData;
  /** the action that ran (absent for lines that are not an action's result) */
  action?: Action;
  /** where she stood before and after */
  from?: Pos | null;
  to?: Pos | null;
  /** "she" / "he" for a baby the result speaks of */
  pronoun?: "she" | "he" | null;
  /** what she held before the action (a name; "nothing" for empty hands) */
  heldBefore?: string | null;
  /** who carries her, in a few words: a move while carried is told as being carried, not as walking */
  carriedBy?: string | null;
  /** what a go by name reached: "the Milkweed", "LENA II" */
  reached?: string | null;
  /** the thing the action was aimed at, by name (for a use that changed only what she holds) */
  targetName?: string | null;
  /** a go to a person who walked on meanwhile: where they are now ("She is now 7 tiles north.") */
  reachedNow?: string | null;
  /** the tile a go was aimed at */
  goal?: Pos | null;
  /** what a naming phrase did and where the child is (namedText) */
  named?: string | null;
  /** A weapon held when the line was spoken. The server tells only the target about a started attack. */
  armed?: boolean;
  /** an alert that stopped a walk, worded from where she stands now (alertText) */
  alert?: ((reason: string) => string) | null;
  /** false: the notice about numbers or coordinates goes out with this message, so the result does not repeat it */
  numbersTold?: boolean;
  /** a say whose words are those of her previous say: the result says "again" */
  saidAgain?: boolean;
}

const fixCoords = (s: string) => s.replace(/\((-?\d+),(-?\d+)\)/g, "($1, $2)");
const sameKind = (x: string, y: string) => x.replace(/ \(.*?\)/g, "") === y.replace(/ \(.*?\)/g, "");

/** a refusal: "Nothing happened: your hands are already empty." */
/** "; what works on it: A (...); B (...); C (...)" cut to its first two entries, without the notes on where things come from */
function shortHints(s: string): string {
  const at = s.indexOf("; what works on it: ");
  if (at < 0) return s;
  const parts: string[] = [];
  let depth = 0, cur = "";
  for (const ch of s.slice(at + 20)) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === ";" && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const clean = parts.slice(0, 2).map((p) => p.replace(/\(not found in the wild: it is made; /, "(").replace(/ \(not found in the wild: it is made\)/, "").replace(/ \(\d+\/\d+ left\)/g, ""));
  return `${s.slice(0, at)}. What works on it: ${clean.join("; ")}`;
}

export function refusal(reason: string): string {
  const r = fixCoords(shortHints(reason.trim())).replace(/[.;:,\s]+$/, "")
    .replace(/drop without x,y/g, "drop with no target").replace(/"use" it with empty hands/g, "use it with empty hands")
    .replace(/\byou're\b/g, "you are").replace(/\bcan't\b/g, "cannot").replace(/\bisn't\b/g, "is not").replace(/\bdoesn't\b/g, "does not").replace(/\bwasn't\b/g, "was not")
    .replace(/ \(food \d+\/\d+\), so you cannot eat; to pick food to carry, empty your hands and forage or use bare hands on the plant/, ", so you cannot eat. To pick food to carry, empty your hands first")
    .replace(/^not holding anything.*$/, "your hands are already empty");
  return r ? `Nothing happened: ${r[0].toLowerCase() === r[0] || /^[A-Z]{2}/.test(r) ? r : r[0].toLowerCase() + r.slice(1)}.` : "Nothing happened.";
}

const MEAL = /^ate ([^;]+); food \d+ -> \d+\/\d+([\s\S]*)$/;

/** the reason inside a result that did nothing, or null when the result did something */
function failureReason(raw: string): string | null {
  // Forage can succeed and then fail to pick someone back up.
  if (MEAL.test(raw)) return null;
  let m: RegExpExecArray | null;
  if ((m = /nothing happened(?:\.\s+|\s*\()([\s\S]*?)\)?$/.exec(raw))) return m[1];
  if (/nothing happened$/.test(raw)) return "";
  if ((m = /: not done: ([\s\S]*)$/.exec(raw))) return m[1];
  if ((m = /^couldn't reach ([\s\S]*?): ([\s\S]*)$/.exec(raw))) return `you could not reach ${m[1].replace(/^person /, "")}: ${m[2]}`;
  if ((m = /^couldn't ([\s\S]*)$/.exec(raw))) return `you could not ${m[1]}`;
  if ((m = /^tried to pick up [\s\S]*?: ([\s\S]*)$/.exec(raw)))
    return m[1].replace(/; drop it first$/, '. Use "drop" first. With no arguments it looks for an empty tile');
  if ((m = /^can't[^:]*: ([\s\S]*)$/.exec(raw))) return m[1];
  if (/^didn't wait: /.test(raw)) return "you did not wait: something had just happened";

  if ((m = /^the ([\s\S]*?) at \((-?\d+),(-?\d+)\) (changed since you looked: it is now [\s\S]*?|is gone since you looked); you did nothing(\. [^\n]+ last changed the tile)?$/.exec(raw))) return `the ${m[1]} at (${m[2]}, ${m[3]}) ${m[4].replace("since you looked", "by the time you acted")}${m[5] ?? ""}`;
  if (/^(not holding anything|no food you can pick|no empty spot|no path found|need |nobody |unknown |error|you're a baby|you're full \(|the .* is not food|nothing at \(|person .* isn't nearby|you aren't being held|said nothing|not said)/.test(raw) || / is not in view/.test(raw)) return raw;
  return null;
}

/** the walk at the start of a result: "You walked 7 tiles to (-297, 441)" ("" if she did not move) */
function walked(c: ResultCtx): string {
  if (!c.from || !c.to) return "";
  const n = dist(c.from, c.to);
  if (!n) return "";
  // in someone's arms she did not walk: she was carried
  if (c.carriedBy) return `${cap(c.carriedBy)} carried you ${tiles(n)} to (${c.to[0]}, ${c.to[1]})`;
  return `You walked ${tiles(n)} to (${c.to[0]}, ${c.to[1]})`;
}

/** "tile (3,4) Stone -> nothing; holding nothing -> Stone" read into its parts */
function changes(s: string): { at: Pos | null; tile: [string, string] | null; held: [string, string] | null } {
  const t = /tile \((-?\d+),(-?\d+)\) ([\s\S]*?) -> ([\s\S]*?)(?=; holding |$)/.exec(s);
  const h = /holding ([\s\S]*?) -> ([\s\S]*?)$/.exec(s);
  return { at: t ? [Number(t[1]), Number(t[2])] : null, tile: t ? [t[3], t[4]] : null, held: h ? [h[1], h[2]] : null };
}

/** Only the action that made the intermediate, or dropped still-loaded tongs.
 * Other sightings and ordinary pickups stay quiet. */
function kitchenResult(gd: GameData, raw: string): string {
  if (!/^(?:use|drop): /.test(raw) || !/(?:Omelette|Fired Bowl|Fired Plate)/.test(raw)) return "";
  const { tile, held } = changes(raw.replace(/ \(the tile at .*\)$/, ""));
  const [before, after] = held ?? ["", ""];
  if (raw.startsWith("use: ") && before === "Cold Goose Egg" && after === "nothing" && tile?.[0] === "Hot Flat Rock" &&
    tile[1] === "Cooked Omelette (still on hot rock)") return kitchenNote(gd, gd.idByName("Cooked Omelette") ?? 0);
  const loaded = raw.startsWith("use: ") && /^Wet (?:Bowl|Plate) in Wooden Tongs$/.test(before) ? after :
    raw.startsWith("drop: ") && after === "nothing" && tile?.[0] === "nothing" && tile[1] === before ? before : "";
  return /^(?:Wooden Tongs with Fired Bowl|Fired Plate in Wooden Tongs)$/.test(loaded) ? kitchenNote(gd, gd.idByName(loaded) ?? 0) : "";
}

/** what a successful action did, without its subject: "picked up the Stone", or null if the result is not one of the known shapes */
function deed(raw: string, c: ResultCtx): string | null {
  // Decorate typed item fields after parsing. Receipt matching and quoted speech stay verbatim.
  const item = (name: string) => c.recipeData ? foodTitle(c.recipeData, name) : name;
  const the = (name: string) => /^(a|an|the|your|baby) /i.test(name) || /^[A-Z0-9 ]+$/.test(name) ? name : `the ${item(name)}`;
  const a = (name: string) => /^(a|an|the|your) /i.test(name) || /^[A-Z0-9 ]+$/.test(name) ? name : withArticle(stateLabel(item(name)));
  let m: RegExpExecArray | null;
  const type = c.action?.type;
  const they = c.pronoun ?? "she";
  const them = they === "he" ? "him" : "her";
  // (the whole of it is the change: a name may itself end in a bracket, "Maple Tree (with branch)")
  if ((m = /^(use|take out|use on self): ([\s\S]*)$/.exec(raw))) {
    const ch = changes(m[2]);
    const [tb, ta] = ch.tile ?? ["", ""];
    const [hb, ha] = ch.held ?? ["", ""];
    const unbaited = /^Snared Rabbit (?:Family )?Hole \(unbaited\)$/;
    if (hb === "Snare" && ha === "nothing" && unbaited.test(ta))
      return `set the Snare on ${the(tb)}. It is now ${a(ta)}`;
    if (hb === "nothing" && ha === "Snare" && unbaited.test(tb))
      return `removed the Snare from ${the(tb)}. It is now ${a(ta)}`;
    if (ch.held && hb === "nothing" && ha !== "nothing") {
      if (m[1] === "take out" || (ch.tile && ta.startsWith(tb.replace(/ containing .*$/, "")) && / containing /.test(tb))) return `took ${the(ha)} out of ${the(tb.replace(/ containing .*$/, ""))}`;
      if (!ch.tile && m[1] === "use" && c.targetName === "Wheat Sheaf" && ha === "Wheat Seed Head")
        return "took a Wheat Seed Head. The Wheat Sheaf stayed on the ground";
      if (!ch.tile || ta === "nothing") return `picked up ${the(ha)}`;
      const stageChanged = tb !== ta && /^(Shot Turkey|Shot Mouflon with Lamb|Skinned Rabbit)\b/.test(tb);
      return `took ${a(ha)} from ${the(tb)}${sameKind(tb, ta) && !stageChanged ? "" : `. It is now ${a(ta)}`}`;
    }
    if (ch.held && ch.tile && ha === "nothing" && ta.startsWith(tb.replace(/ containing .*$/, "")) && / containing /.test(ta)) return `put ${the(hb)} into ${the(tb.replace(/ containing .*$/, ""))}`;
    if (ch.held && !ch.tile) {
      const on = c.targetName ? ` on ${the(c.targetName)}` : "";
      if (hb === "nothing") return c.targetName && !sameKind(c.targetName, ha) ? `took ${a(ha)} from ${the(c.targetName)}` : `picked up ${the(ha)}`;
      return ha === "nothing" ? `used ${the(hb)}${on}. ${cap(the(hb))} was used up` : `used ${the(hb)}${on}. It became ${a(ha)}`;
    }
    if (ch.tile && !ch.held) {
      const tool = tb === "nothing" ? "" : ` on ${the(tb)}`;
      if (tb === "nothing") return `used what you hold on the ground. There is now ${a(ta)}`;
      return `used ${c.action && hbOf(c) ? the(hbOf(c)!) : "your hands"}${tool}. ${ta === "nothing" ? "It is gone" : `It became ${a(ta)}`}`;
    }
    if (ch.tile && ch.held) {
      const tileChanged = !sameKind(tb, ta);
      const first = tb === "nothing" ? `used ${the(hb)} on the ground` : `used ${the(hb)} on ${the(tb)}`;
      if (ta === "nothing" && ha === "nothing") return `tried to use ${the(hb)} on ${the(tb)}. The tile and your hands are now empty`;
      if (ta === "nothing") return `${first}. You now hold ${a(ha)}`;
      if (!tileChanged) return `${first}. ${ha === "nothing" ? `${cap(the(hb))} was used up` : `It became ${a(ha)}`}`;
      return `${first}. ${cap(the(tb === "nothing" ? "ground" : tb))} became ${a(ta)}, and ${ha === "nothing" ? `${the(hb)} was used up` : `you now hold ${a(ha)}`}`;
    }
    return null;
  }
  if ((m = /^drop: ([\s\S]*?)( \(the tile at [\s\S]*\))?$/.exec(raw.split(" (your path passed ", 1)[0]))) {
    const ch = changes(m[1]);
    const release = /^at \((-?\d+),(-?\d+)\); holding /.exec(m[1]);
    const spot = release ? [Number(release[1]), Number(release[2])] : ch.at ?? c.to ?? null;
    if (!ch.held || !spot) return null;
    const at = `(${spot[0]}, ${spot[1]})`;
    const moved = m[2] ? ". The place you named was taken, so it went on the nearest empty tile" : "";
    if (/^(baby |a baby|the baby)/.test(ch.held[0]) || c.pronoun) return `set ${ch.held[0].replace(/^baby /, "")} down at ${at}`;
    // Concurrent drops onto the same empty tile can change both hands while
    // only the final tile is visible. Do not infer a swap or an item's location.
    if (ch.tile?.[0] === "nothing" && (ch.held[1] !== "nothing" || ch.tile[1] !== ch.held[0])) {
      const hands = ch.held[1] === "nothing" ? "Your hands are now empty" : `You now hold ${a(ch.held[1])}`;
      return `tried to put ${the(ch.held[0])} down at ${at}. ${hands}`;
    }
    if (ch.tile && ch.tile[0] !== "nothing") return `put ${the(ch.held[0])} into ${the(ch.tile[0].replace(/ containing .*$/, ""))} at ${at}`;
    return `put ${the(ch.held[0])} down at ${at}${moved}`;
  }
  if ((m = /^swapped at \((-?\d+),(-?\d+)\): you put down the ([\s\S]*?) and picked up the ([\s\S]*?) that was lying there/.exec(raw))) return `put the ${m[3]} down at (${m[1]}, ${m[2]}) and picked up the ${m[4]} that was lying there`;
  if ((m = /^swap: ([\s\S]*?)(?:; ([^;\n]+ last changed the tile before you acted))?(?: \(your path passed [\s\S]*\))?$/.exec(raw))) {
    const ch = changes(m[1]);
    if (ch.held && ch.at) {
      const [before, after] = ch.held;
      const at = `(${ch.at[0]}, ${ch.at[1]})`;
      if (before === "nothing") return `picked up ${the(after)} at ${at}`;
      if (after === "nothing") {
        if (ch.tile?.[1] !== before) return `tried to swap at ${at}. Your hands are now empty`;
        return `put ${the(before)} down at ${at}` + (m[2] ? ". " + m[2] : "");
      }
      return `put ${the(before)} down at ${at} and picked up ${the(after)} that was lying there`;
    }
  }
  if ((m = MEAL.exec(raw))) {
    let out = `ate ${a(m[1])}`;
    const rest = m[2];
    let r: RegExpExecArray | null;
    if ((r = /; dropped the ([^;]*)/.exec(rest))) out += `. You dropped the ${r[1]}`;
    if (rest.includes("; COULDN'T PICK THE BABY BACK UP (")) {
      // A child can get down independently. The meal proves neither who put
      // the child down nor where they are by the time this receipt is read.
      const child = /COULDN'T PICK THE BABY BACK UP \(tried to pick up ([^:;]+): /.exec(rest)?.[1] ?? "the child";
      const age = /nothing happened \([^;]+ is (\d+): only someone under (\d+) can be carried\)\)/.exec(rest);
      const at = /\); [^;]+ is at \((-?\d+),(-?\d+)\)/.exec(rest);
      out += `. You could not pick ${child} back up`;
      if (age) out += `. ${cap(child)} is ${age[1]}. Only someone under ${age[2]} can be carried`;
      if (at) out += `. Last seen at (${at[1]}, ${at[2]})`;
    } else if ((r = /; picked ([^;]*?) back up/.exec(rest))) out += `. You set the ${r[1]} down to eat and picked it back up`;
    else if ((r = /; couldn't pick ([^;]*?) back up; it's at \((-?\d+),(-?\d+)\)/.exec(rest))) out += `. You set the ${r[1]} down to eat and could not pick it back up. It is at (${r[2]}, ${r[3]})`;
    else if ((r = /; ([^;]*?) left at (\(-?\d+,-?\d+\)|the spot)/.exec(rest))) out += `. You set the ${r[1]} down to eat. It is ${r[2] === "the spot" ? "where you ate" : `at ${fixCoords(r[2])}`}`;
    else if ((r = /; picked up ([^;:]*?)(?:: [^;]*)? again/.exec(rest))) out += `. You set ${r[1]} down to eat and picked ${them} back up`;
    return out;
  }
  if ((m = /^you're full, so you didn't eat: you picked (an? [\s\S]*?) and are holding it$/.exec(raw))) return `picked ${m[1]}. You are full, so you did not eat it`;
  if (type === "undress" && (m = /^you took off the (.+) \([^)]+\)$/.exec(raw))) return "took off the " + m[1] + ". You now hold it";
  if ((m = /^you put on the ([\s\S]*?)( \([\s\S]*?\))?(; now holding ([\s\S]*))?$/.exec(raw))) return `put on the ${m[1]}${m[4] ? `. You now hold ${a(m[4])}` : ""}`;
  if ((m = /^picked up ([\s\S]*?)(?:: ([\s\S]*))?$/.exec(raw)) && (type === "pick_up_baby" || m[2])) {
    const more = m[2] ? `. ${cap(m[2].replace(/\bit\b/g, they).replace(/\.$/, ""))}` : "";
    return `picked up ${m[1].replace(/^baby /, "")}${more}`;
  }
  if ((m = /^put ([\s\S]*?) down next to ([\s\S]*?) at \((-?\d+),(-?\d+)\)(; they can pick it up)?$/.exec(raw))) return `put ${item(m[1])} down beside ${m[2]} at (${m[3]}, ${m[4]})${m[5] ? " for them to pick up" : ""}`;
  if ((m = /^gave\/used ([\s\S]*?) on ([\s\S]*?); now holding ([\s\S]*)$/.exec(raw))) return `gave ${the(m[1])} to ${m[2]}${m[3] === "nothing" ? "" : `. You now hold ${a(m[3])}`}`;
  if ((m = /^said "([\s\S]*?)"([\s\S]*)$/.exec(raw))) {
    const again = c.saidAgain ? " again" : "";
    let out = `said "${m[1]}"${again}`;
    const rest = m[2];
    let r: RegExpExecArray | null;
    // cut by the game to the length it allows at her age: exactly what was said, and the limit, every time
    if ((r = /cut off: at your age you can only say (\d+) letters/.exec(rest))) out = `said: "${m[1]}"${again}. You can say about ${r[1]} letters at a time at your age`;
    if ((r = /cut off: at most (\d+) characters/.exec(rest))) out += `. Your words were cut off at ${r[1]} characters`;
    if (/coordinates were left out/.test(rest) && c.numbersTold !== false) out += ". The coordinates were left out";
    if ((r = /; too long to write \(at most (\d+) characters\)/.exec(rest))) out += `. Nothing was written. Writing is limited to ${r[1]} characters`;
    if (/numbers can't be spoken/.test(rest) && c.numbersTold !== false) out += ". The numbers were left out";
    if ((r = /; it was written on the ([^;(]*?)( with this spot \(([^)]*)\) marked)?(?: \(only "([^"]*)" fit\))?(?=;|:|$)/.exec(rest))) out += `. The words were written on the ${r[1].trim()}${r[2] ? `, and this spot (${r[3]}) is marked on it` : ""}${r[4] ? `. Only "${r[4]}" fit` : ""}`;
    // Several native attack phrases also begin with naming prefixes. Preserve a real naming mark,
    // but omit the inferred naming miss. A request alone does not prove the attack started.
    const attack = c.armed && /^(?:YOU WILL DIE|(?:YOU'RE|YOU ARE) (?:DEAD|GONNA DIE))$/.test(m[1]) && !rest.includes('"');
    if (attack) out += ". You tried to start an attack on the nearest person";
    if ((r = /; this (named|exiled|redeemed) ([^;]*)/.exec(rest))) out += r[1] === "named" && c.named ? `. ${c.named.replace(/\.$/, "")}` : `. This ${r[1]} ${r[2]}`;
    if ((r = /; you now follow ([^;]*)/.exec(rest))) out += `. You now follow ${r[1]}`;
    if (!attack && (r = /: ((?:nobody was named|not named|the name)[\s\S]*)$/.exec(rest))) out += `. ${cap(fixCoords(r[1]))}`;
    return out;
  }
  if ((m = /^waited (\d+) turns?$/.exec(raw))) return `waited ${turnsN(Number(m[1]))}`;
  if ((m = /^waited (\d+) of (\d+) turns?; woken/.exec(raw))) return `waited ${m[1]} of ${turnsN(Number(m[2]))} and were woken`;
  if ((m = /^waited (\d+) turns? \(/.exec(raw))) return `waited ${turnsN(Number(m[1]))}`;
  if ((m = /^waited (\d+) of (\d+) turns? before play was interrupted$/.exec(raw))) return `waited ${m[1]} of ${turnsN(Number(m[2]))}`;
  if ((m = /^you made the "(\w+)" emote/.exec(raw))) return `showed "${m[1]}" to the people near you`;
  if (raw === "tried to wriggle out of their arms") return raw;
  if (/^wiggled, but/.test(raw)) return "wriggled, but a baby under 1 cannot get out of someone's arms";
  return null;
}

function hbOf(c: ResultCtx): string | null {
  return c.heldBefore && c.heldBefore !== "nothing" ? c.heldBefore : null;
}

/**
 * An action's result as the world message says it (docs/trace-format.md section 3): "You walked 7 tiles to (-297,
 * 441) and used the Stone on the Big Hard Rock. It became a Sharp Stone.", or a refusal, "Nothing happened: your
 * hands are already empty." `label` is the action as the history has it, `raw` the result the body returned (the
 * life log keeps both unchanged). Lines that are not an action's result ("(could not act)") become plain sentences.
 */
export function resultText(label: string, raw: string, c: ResultCtx = {}): string {
  const type = c.action?.type;
  const walk = walked(c);
  // Report the player's actual tile, even if the requested tile was out of reach.
  const here = c.to ? ` at (${c.to[0]}, ${c.to[1]})` : "";
  const position = here ? ` You are${here}.` : "";
  // a note the body put in front of the result ("(your Ember Leaf had become a Leaf) ")
  let pre = "";
  const lead = /^\((your [^)]*? had become [^)]*?|the [^)]*? had become [^)]*?)\) /.exec(raw);
  if (lead) {
    pre = `${sentence(lead[1])} `;
    raw = raw.slice(lead[0].length);
  }
  // notes the body added at the end ("... (note; note)") stay as a sentence
  if (raw === "said nothing (only coordinates)") return "You said nothing. Only map coordinates were given.";
  if (label === "(could not act)" || label === "(feeling)") return pre + sentence(raw.replace(/: look again at/, ". Look again at").replace(/;\s+/g, ". "));
  if (label.startsWith("(not done: ")) return pre + sentence(`Your last action may not have happened: ${raw.replace(/^skipped: /, "").replace(/: look again at/, ". Look again at")}`);
  if (label.startsWith("forage (reflex")) {
    const inner = resultText("eat", raw, { ...c, action: { type: "eat" } });
    return `${pre}You were starving, so your body went for food at once. ${inner}`;
  }
  if (label === "(unreadable reply)" && /^wasted turn: it had no thought before the call/.test(raw)) return "Nothing happened: your reply had no thought. Write one short thought, then call one tool.";
  if (label === "(unreadable reply)") return `Nothing happened: your reply could not be used (${raw.replace(/^wasted turn: /, "")}). Call one tool.`;
  if (label === "(no valid action)") return refusal(raw);
  if (label.startsWith('remember')) {
    const known = /; you'll know (.*) as (.*)$/.exec(raw);
    const base = raw.replace(/; you'll know .*$/, "");
    const saved = "Saved to your private memory.";
    const said = base === "kept" ? saved
      : base === "already remembered" ? "That note is already in your private memory."
      : /^you already had a note like this/.test(base) ? saved + " It replaced a similar note."
      : /^kept; (?:your oldest note was dropped|you forgot the oldest)/.test(base) ? saved + " Your oldest note was dropped to make room."
      : refusal(base.replace(/^not kept: /, ""));
    return known ? `${said} You will know ${known[1]} as ${known[2]}.` : said;
  }
  if (label.startsWith('goal "')) return raw === "goal set" ? "Your goal is set." : "That is already your goal.";
  if (label === "think") {
    if (/^(you thought for|interrupted after|your thoughts did not come together)/.test(raw)) return pre + sentence(fixCoords(raw).replace(/; you had got this far: /, ". You had got this far: ").replace(/ \((expected|the reply|no |not )[^)]*\)/, "").replace(/; nothing was kept/, ". Nothing was kept"));
    return refusal(raw);
  }
  if (type === "go" || label.startsWith("go")) {
    let m: RegExpExecArray | null;
    // the body's notes on animals the way passed: one short sentence, the closest
    let passed = "";
    const noteAt = raw.indexOf(" (your path passed ");
    if (noteAt >= 0 && raw.endsWith(")")) {
      let best: { how: string; what: string; d: number } | null = null;
      for (const n of raw.slice(noteAt + 2, -1).matchAll(/your path passed (through|within (\d+) tiles? of) (an? [^;]*?) at \(-?\d+,-?\d+\)/g)) {
        const d = n[1] === "through" ? 0 : Number(n[2]);
        if (!best || d < best.d) best = { how: n[1], what: n[3], d };
      }
      if (best) passed = ` Your way passed ${best.how} ${best.what}.`;
      raw = raw.slice(0, noteAt);
    }
    const n = c.from && c.to ? dist(c.from, c.to) : 0;
    const aim = c.reached ?? (c.goal ? `(${c.goal[0]}, ${c.goal[1]})` : "the place");
    const left = c.goal && c.to ? dist(c.to, c.goal) : 0;
    const toGo = left > 0 ? ` ${cap(tiles(left))} to go.` : "";
    // a walk that did not finish: how far she got toward what, then why, then how far is left
    const carried = walk ? `${walk}.` : `You were carried.${position}`;
    const partWay = c.carriedBy ? carried : n ? `You walked ${tiles(n)} toward ${aim} and stopped${here}.` : `You stopped before you had walked a tile.${position}`;
    const why = (reason: string) => (c.alert ? c.alert(reason) : sentence(fixCoords(reason)));
    if (raw === "arrived") {
      // a go by name says what was reached
      const now = c.reachedNow ? ` ${c.reachedNow}` : "";
      if (c.reached && c.to && !c.carriedBy) return pre + (walk ? `${walk.replace(/ to \(-?\d+, -?\d+\)$/, "")} to ${c.reached}${c.reachedNow ? "," : ""} at (${c.to[0]}, ${c.to[1]}).` : `You are already at ${c.reached}.${position}`) + now + passed;
      return pre + (walk ? `${walk}.` : `You are already there.${position}`) + passed;
    }
    // Reaching a named object means standing next to it. A compass walk instead asked to reach the tile itself.
    if ((m = /^the ([\s\S]*?) at \((-?\d+),(-?\d+)\) blocks walking; you're next to it/.exec(raw))) {
      const thing = shownName(m[1]);
      if (c.carriedBy) return `${pre}${walk || `You stayed${here || " where you are"}`}. You are next to the ${thing}.${passed}`;
      if (c.from && c.to && c.action?.target) {
        const dest = compassDestination(c.from, c.action.target);
        if (Array.isArray(dest)) {
          const at = `(${c.to[0]}, ${c.to[1]})`;
          const movement = n ? `You walked ${tiles(n)} from (${c.from[0]}, ${c.from[1]}) to ${at}.` : `You stayed at ${at}.`;
          return `${pre}${movement} The ${thing} at (${m[2]}, ${m[3]}) blocked your walk ${compass(c.from, dest)}.${passed}`;
        }
      }
      return pre + (n && c.to ? `You walked ${tiles(n)} to the ${thing}. You are next to it, at (${c.to[0]}, ${c.to[1]}).` : `You are already next to the ${thing}.${position}`) + passed;
    }
    // (she could not get next to such a thing: the reason that follows is told like any unfinished walk)
    if ((m = /^the ([\s\S]*?) at \((-?\d+),(-?\d+)\) blocks walking, and you couldn't get next to it: ([\s\S]*)$/.exec(raw))) raw = m[4];
    if ((m = /^stopped walking at \((-?\d+),(-?\d+)\): ([\s\S]*)$/.exec(raw))) return `${pre}${partWay} ${why(m[3])}${toGo}${passed}`;
    if ((m = /^stopped: ([\s\S]*?) wounded you at \((-?\d+),(-?\d+)\) \(([\s\S]*?)\)$/.exec(raw))) return `${pre}${partWay} ${cap(m[1])} wounded you (${m[4]}).${toGo}`;
    if ((m = /^still on the way/.exec(raw))) return `${pre}${c.carriedBy ? carried : `You walked ${tiles(n)} toward ${aim}.${position}`}${toGo}${passed}`;
    if (raw === "no path found" || /^target is surrounded/.test(raw)) return `${pre}${walk ? `${walk}. ` : ""}Nothing happened: there is no way to walk there from here.${walk ? "" : position}`;
  }
  const why = failureReason(raw);
  if (why != null) {
    // a walk to the thing that an alert cut short: the alert is worded from where she stands now
    const cutShort = /stopped walking at \((-?\d+),(-?\d+)\): ([\s\S]*?)\)?$/.exec(why);
    const moved = walk ? `${walk}. ` : cutShort && here ? `You stayed${here}. ` : "";
    if (cutShort && c.alert && !/^the walk /.test(cutShort[3])) return `${pre}${moved}You stopped on the way, so the rest was not done. ${c.alert(cutShort[3])}`;
    const stopped = /^stopped walking at/.test(why) ? why.replace(/^stopped walking at \((-?\d+),(-?\d+)\): /, "you stopped on the way: ") : why;
    return pre + moved + refusal(stopped.replace(/^you could not reach \((-?\d+),(-?\d+)\): stopped walking at \((-?\d+),(-?\d+)\): /, "you stopped on the way: "));
  }
  // Keep the giver's placement receipt out of the picked-up item's name.
  const priorGift = raw.startsWith("use: tile ") ? /; (you just left .+ on this tile for .+)$/.exec(raw) : null;
  if (priorGift) raw = raw.slice(0, priorGift.index);
  const did = deed(raw, c);
  if (did) {
    const note = c.recipeData && kitchenResult(c.recipeData, raw);
    const result = `${pre}${walk ? (c.carriedBy ? `${walk}. You ${did}` : `${walk} and ${did}`) : `You ${did}`}.`.replace(/\.\.$/, ".");
    const receipt = note ? `${result} ${note}` : result;
    return priorGift ? `${receipt} ${sentence(priorGift[1])}` : receipt;
  }
  // anything else: the result as it is, made a sentence (a refusal if it did not do what it was meant to)
  return pre + (walk ? `${walk}. ` : "") + (stepFailed(raw) || / fits more than one person: |^"person" is empty/.test(raw) ? refusal(raw) : sentence(fixCoords(raw)));
}

// --- notices: told once when it happens, and kept (docs/trace-format.md section 4)

const OLD_AGE_NOTICE = "You will die of old age at 60.";

export const NOTICE = {
  born: (mother: string | null, family: string | null) =>
    `You were born to ${mother ?? "a woman"}${family ? ` of the ${family} family, and you take its name` : ""}. You are a baby. Until you are 3 you need someone to feed you. Use say with "F" when you are hungry.`,
  founder: (family: string) => `You are the first of the ${family} family. To choose your first name, use say with "I AM" and one word. The remember action only saves a private note.`,
  /** a founder whose family has no name yet (founder surnames not assigned) */
  founderNoSurname: `You are the first of your family. Name yourself and your family by saying "I AM" and two words: your first name, then a family name.`,
  birthday: (age: number, female: boolean) =>
    age === FULL_SPEECH_AGE && FULL_SPEECH ? FULL_SPEECH_BIRTHDAY
    : age === 1 ? "You are now 1. You can wriggle out of someone's arms."
      : age === 3 ? "You are now 3. You can feed yourself. You will walk slowly until you are 10."
        : age === 10 ? "You are now 10. You walk at full speed, and you can carry a baby."
          : age === 14 && female ? "You are now 14. You can nurse a baby you carry. You can have children from age 25 until your 37th birthday."
            // server.cpp isFertileAge: a woman while her age is 14 to 40 for nursing, 25 to 37 for births
            : age === 40 && female ? "You are now 40. After this birthday you can no longer nurse a baby."
              : age === 55 || age === 59 ? `You are now ${age}. ${OLD_AGE_NOTICE}`
              : `You are now ${age}.`,
  firstBirth: (girl: boolean | null) => {
    const [she, her] = girl === false ? ["he", "him"] : ["she", "her"];
    const his = girl === false ? "His" : "Her";
    return `You gave birth to a baby ${girl === false ? "boy" : "girl"}. Name ${her} by saying "YOU ARE" and one word while you hold ${her}. ${his} food stops draining in your arms while you can nurse. Once fed ${she} can lie beside you while you work; on the ground ${his.toLowerCase()} food drains again, and ${she} cries F when hungry.`;
  },
  /** a later birth: how to name the baby is said every time */
  birth: (girl: boolean | null) => `You gave birth to a baby ${girl === false ? "boy" : "girl"}. Name ${girl === false ? "him" : "her"} by saying "YOU ARE" and one word while you hold ${girl === false ? "him" : "her"}.`,
  /** a baby that was born and died before she could be told of the birth */
  bornDead: (girl: boolean | null) => `You gave birth to a baby${girl == null ? "" : girl ? " girl" : " boy"}. ${girl == null ? "The baby" : girl ? "She" : "He"} died straight away.`,
  carrying: (girl: boolean | null) => `Your arms are full while you carry ${girl === false ? "him" : "her"}. Put ${girl === false ? "him" : "her"} down to pick up or use anything else.`,
  capacity: (now: number, was: number) => `You can now hold ${now} food, ${now > was ? "up" : "down"} from ${was}.`,
  cold: "Cold makes your food meter drop faster. It does no direct harm.",
  hot: "Heat makes your food meter drop faster. It does no direct harm.",
  noLongerCold: "You are no longer cold.",
  noLongerHot: "You are no longer hot.",
  /** food falling to half and to a quarter of what she can hold, each time it crosses downward; and at the last pips */
  hungry: (food: number, cap: number, baby: boolean) => (baby ? `You are hungry: your food is down to ${food} of ${cap}. Use say with "F" so someone feeds you.` : `You are getting hungry: your food is down to ${food} of ${cap}. eat picks and eats the nearest food.`),
  babyFed: (food: number, cap: number) => `You were fed: your food is ${food} of ${cap}. You are not hungry now, and crying F will not get you more.`,
  veryHungry: (food: number, cap: number, baby: boolean) => `You are very hungry: ${food} of ${cap}. ${baby ? "Use say with \"F\" so someone feeds you." : "Eat now."}`,
  starving: (food: number, cap: number, baby: boolean) => `You are starving: ${food} of ${cap}. ${baby ? "Use say with \"F\" so someone feeds you." : "Eat now."}`,
  /** speech is cut to a length that grows with age (the game's limit). The result of a cut line says it each time; this is the line kept for recall */
  speech: (age: number, letters: number) => fullSpeechAt(age) ? FULL_SPEECH_RULE : `${age < 1 ? "As a newborn" : `At ${Math.floor(age)}`} you can say about ${letters} letters at a time. The length grows as you grow up.`,
  numbers: (said: string) => `Numbers cannot be spoken${FULL_SPEECH ? " before age " + FULL_SPEECH_AGE : ""}. Your words came out as "${said}". Use landmarks.`,
  foreign: (female: boolean | null) => `You could not understand ${female === false ? "his" : female ? "her" : "their"} words. Spending time near ${female === false ? "him" : female ? "her" : "them"} will teach you both.`,
  /**
   * True of this server (server.cpp tryToStartKill / addKillState; settings/youKillPhrases.ini): the phrase starts an
   * attack on the nearest other person within 20 tiles; the blow lands only after killDelayTime (12 game s, 5 turns)
   * while the attacker is within the weapon's reach and enough of the people near the target have joined; it ends when
   * the attacker stops holding the weapon. Joining is not told (docs/trace-format.md "Left out").
   */
  // YOU WILL DIE is a native attack phrase that cannot also name an unnamed child.
  weapon: `For people, saying exactly "YOU WILL DIE" attempts an attack on the nearest person. The blow can land after about 5 turns if they are still within reach, the way is clear and enough people nearby are on your side. They can run. Putting the weapon down ends the attack.`,
  /**
   * True of this server (server.cpp SAY with a held &writable object; forcePlayerToRead): the words said while holding
   * it are stored on it once (it becomes a written thing and takes no more writing); whoever picks it up later, other
   * than someone already holding a written or writable thing, is made to say the words. No separate writing tool is
   * needed at that point: the thing is writable because charcoal was already put on it.
   */
  writable: "This can be written on. The next thing you say while holding it is written on it, once. Whoever picks it up later reads it aloud.",
};

// --- recall

export interface RecallCtx extends ViewCtx {
  kept: readonly KeptEntry[];
  /** what she was told when it happened (the notices), oldest first */
  learned: readonly string[];
  goal: string | null;
  /** every block of her earlier years ("Your earlier years:" text, "" for none) */
  years: string;
  places: Places;
  people: PeopleSeen;
  /** things she has held in this life (names) */
  held: readonly string[];
  /** topic -> the age at which she first looked it up */
  lookups: Record<string, number>;
}

const noteLines = (kept: readonly KeptEntry[], only?: (text: string) => boolean) =>
  kept.map((e, i) => ({ i: i + 1, text: e.text })).filter((e) => !only || only(e.text)).map((e) => `${e.i}. ${e.text}`);

/** Everything she remembers: her notes, what she has learned, her goal and her earlier years. */
export function recallAll(c: RecallCtx): string {
  const L: string[] = [];
  L.push(c.kept.length ? `What you saved:\n${noteLines(c.kept).join("\n")}` : "You have saved nothing yet.");
  if (c.learned.length) L.push(`What you have learned:\n${c.learned.map((t) => `- ${t}`).join("\n")}`);
  L.push(c.goal ? `Your goal: ${c.goal}` : "You have no goal yet.");
  if (c.years) L.push(c.years);
  return L.join("\n\n");
}

/** most steps of a recipe recall shows */
export const RECALL_STEPS = 12;

// Only the short, stationary timers already shown by the client. Keep this
// reference separate from the recipe steps that match uses and survive cuts.
function recipeLifetimes(c: ViewCtx, goals: number[], recipe: ReturnType<typeof walkBack>, steps: string[]): string {
  const shown = new Set(steps);
  // The title is visible even when its recipe combines multiple fill stages.
  // Otherwise include only named inputs of printed rows. walkBack lists
  // immediate ingredients first so they take precedence in long recipes.
  const ids = [...goals];
  for (const { t, fill } of recipe) if (!fill && shown.has(stepLine(c.gd, t))) ids.push(t.actor, t.target);
  const times = new Map<string, number>();
  for (const id of ids) {
    if (id <= 0) continue;
    const name = c.gd.name(id);
    const seconds = timedDecay(c.gd, id)?.autoDecaySeconds ?? 0;
    // A printed name can stand for more than one state.
    times.set(name, times.has(name) && times.get(name) !== seconds ? 0 : seconds);
  }
  // For a requested page only, fit the early ingredients too. A silent
  // cut used to hide short-lived inputs even on medium-length recipes.
  // Keep the old footer byte-for-byte for other study profiles.
  const entries: string[] = [];
  let partial = false;
  for (const [name, seconds] of times) {
    if (!seconds) continue;
    const turns = turnsFor(seconds, c.clock);
    const item = `${foodTitle(c.gd, name)} ${turns < 0.1 ? "<0.1" : Math.round(turns * 10) / 10}`;
    if (c.traceRecipeOnly) {
      if ([...entries, item].join(", ").length > 240) {
        partial = true;
        break;
      }
    } else if (entries.length >= 8 || entries.join(", ").length + item.length > 188) break;
    entries.push(item);
  }
  if (!entries.length) return "";
  const items = entries.reverse().join(", ");
  if (!c.traceRecipeOnly) return `Usual lifetimes from creation (approx. turns): ${items}.`;
  return `These items change after these many turns, approximately: ${items}${partial ? " …" : "."}`;
}

const PLACE_KINDS: Record<string, { label: string; test: (gd: GameData, id: number) => boolean }> = {
  water: { label: "Water", test: (gd, id) => gd.isWaterSource(id) },
  food: { label: "Food you can pick by hand", test: (gd, id) => handFood(gd, id) > 0 },
  warmth: { label: "Warmth", test: (gd, id) => gd.heatOf(id) > 0 && !gd.isPerson(id) },
};
const KIND_WORDS: Record<string, string> = { water: "water", pond: "water", well: "water", food: "food", eat: "food", warmth: "warmth", heat: "warmth", warm: "warmth" };

// Only the wording changes. Recipe titles and category examples come from this world's game data.
function recipeWords(gd: GameData, topic: string): string {
  const raw = normFull(topic);
  const phrase = raw.replace(/^how (?:to|(?:can|do) i) (?=(?:make|build|craft|start|light) )/, "")
    .replace(/^(?:recipe for|make|making|build|building|craft|crafting|start|starting) (?:an? |the )?/, "")
    .replace(/ (?:recipe|making|start|starting)$/, "");
  const words = /^light(?:ing)? /.test(phrase) && gd.idByName(phrase) == null
    ? phrase.replace(/^light(?:ing)? (?:an? |the )?/, "") : phrase;
  return /^(?:fire|fires|campfire|campfires|camp fire|firestarter|fire starter|fire kit)$/.test(words) ? "Fire" : words;
}

const clothingSlots: Record<string, string> = {
  clothing: "hbts", clothes: "hbts", garments: "hbts", garment: "hbts", outfit: "hbts", outfits: "hbts",
  footwear: "s", headwear: "h", pants: "b", trousers: "b",
};
/** One accessible catalog example per requested clothing slot, by the game's crafting depth. */
function clothingExamples(gd: GameData, slots: string): string[] {
  const simplest = new Map<string, { name: string; depth: number }>();
  for (const o of gd.objects.values()) {
    if (o.parent || o.person || !o.clothing || !slots.includes(o.clothing) || o.rValue <= 0 || gd.isPlaceholder(o.id)) continue;
    const depth = gd.depth(o.id);
    if (Number.isFinite(depth) && depth < (simplest.get(o.clothing)?.depth ?? Infinity)) simplest.set(o.clothing, { name: cleanName(o.name), depth });
  }
  return [...simplest.values()].sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name)).map((x) => x.name);
}

/** Accept a suggested title only if asking for it returns that exact recipe. */
function verifiedTitles(gd: GameData, names: string[], limit: number): string[] {
  const titles: string[] = [];
  for (const name of names.slice(0, 24)) {
    const r = search(gd, name);
    if (r.kind !== "steps" || !r.steps.length || !r.goals.every(id => gd.name(id) === name)) continue;
    titles.push(name);
    if (titles.length === limit) break;
  }
  return titles;
}

// Index concepts separately from titles. These are cross-references, never instructions
// or automatic page changes. Match complete phrases, before substring and typo guesses.
const subjectIndex = new Map<string, readonly string[]>();
function indexTopic(phrases: string, ...titles: string[]) {
  for (const phrase of phrases.split("|")) subjectIndex.set(subjectKey(phrase), titles);
}
function subjectKey(phrase: string) {
  return single(normFull(phrase).replace(/\b(axes|knives|branches|bushes|torches|boxes|leaves|dishes|potatoes)\b/g, w =>
    w === "knives" ? "knife" : w === "leaves" ? "leaf" : w === "axes" ? "axe" : w.slice(0, -2)))
    .replace(/\b(?:the|a|an|of|and|with)\b/g, "").replace(/\s+/g, " ").trim();
}

// Materials and tools
indexTopic("tool|stone tool|survival tool", "Sharp Stone", "Stone Hatchet", "Stone Hoe", "Flint Chip");
indexTopic("sharp rock|sharpened stone|sharpen stone|stone blade", "Sharp Stone");
indexTopic("rock|small rock|hard rock|large rock", "Stone", "Big Hard Rock", "Flat Rock");
indexTopic("flint tool|flint knife|flint shard|piece of flint", "Flint Chip", "Flint Arrowhead");
indexTopic("cutting tool|blade|stone knife", "Sharp Stone", "Flint Chip", "Knife");
indexTopic("stone ax|stone axe|hand axe|hand ax|rock axe|small axe|small curved hatchet", "Stone Hatchet");
indexTopic("ax|axe|woodcutting axe|chopping tool", "Stone Hatchet", "Steel Axe");
indexTopic("branch|wood|wooden stick|stick|twig|timber|lumber|dry wood", "Straight Branch", "Small Curved Branch", "Firewood", "Kindling");
indexTopic("log|wood log|tree trunk|cut wood", "Butt Log", "Firewood");
indexTopic("board|plank|wood board|wood plank|wooden board|wooden plank|cut boards|saw wood|split log", "Boards", "Steel Froe");
indexTopic("log splitter|wood splitter|splitter|wood splitting tool", "Steel Froe", "Mallet");
indexTopic("cut stone|cut rock|chisel rock|stone brick|mine stone|split rock", "Stone Block", "Steel Chisel");
indexTopic("long straight branch|straight stick", "Straight Branch");
indexTopic("curved branch|bent branch|curved stick", "Small Curved Branch");
indexTopic("pole|wooden pole|shaft|wooden shaft", "Long Straight Shaft", "Short Shaft", "Small Curved Shaft");
indexTopic("long shaft|straight shaft|long stick|long wooden shaft", "Long Straight Shaft");
indexTopic("short stick|small shaft|short pole", "Short Shaft");
indexTopic("string|cord|cordage|twine|fiber|fibre|plant fiber|binding", "Thread", "Rope", "Milkweed Stalk");
indexTopic("milk weed|milkweed plant|milkweed fiber", "Milkweed", "Milkweed Stalk");
indexTopic("milkweed thread|thread from milkweed", "Thread");
indexTopic("milkweed rope|rope from milkweed", "Rope");
indexTopic("reed|tule", "Tule Reeds", "Harvested Tule", "Reed Bundle");
indexTopic("cart|handcart|wood cart|pushcart|wagon|wheel barrow", "Hand Cart", "Wheelbarrow");
indexTopic("cart wheel|wheel for cart|wood wheel|wooden wheel|wheel", "Wooden Wheel");
indexTopic("motor|diesel motor|car engine|machine engine", "Diesel Engine");
indexTopic("knife|steel knife|butcher knife|hunting knife", "Knife");
indexTopic("wood mallet|wooden mallet", "Mallet");
indexTopic("hammer|wooden hammer|smith hammer|blacksmith hammer", "Mallet", "Smithing Hammer");
indexTopic("pickaxe|pick axe|mining pick|pickax|pick|steel pickaxe|iron pick|iron pickaxe", "Steel Mining Pick");
indexTopic("iron chisel|stone chisel|metal chisel|chisel", "Steel Chisel");
indexTopic("metal file|file", "Steel File");
indexTopic("steel ax|iron axe|iron ax", "Steel Axe");
indexTopic("wood axe|wood ax", "Stone Hatchet", "Steel Axe");
indexTopic("digging tool|digging stick|spade|digging", "Shovel", "Skewer");
indexTopic("saw|wood saw|handsaw", "Bow Saw");
indexTopic("smithing|blacksmith|blacksmithing|metalworking", "Forge", "Firing Forge", "Smithing Hammer");
indexTopic("iron|iron vein|iron mine|iron rock", "Iron Ore", "Muddy Iron Vein");
indexTopic("loosen vein|loosen iron vein|unlock vein", "Loose Muddy Iron Vein", "Ready Well Site", "Iron Ore");
indexTopic("iron well|loosen iron|loosen muddy iron vein|mine iron|mine iron ore|iron mining|unlock iron|dig iron|get iron|iron deposit", "Iron Ore", "Ready Well Site", "Muddy Iron Vein");
indexTopic("smelt|smelting|smelt iron|smelt iron ore|smelting iron|refine iron|process iron|heat iron|forge iron|iron bloom", "Hot Iron Bloom in Wooden Tongs", "Wrought Iron", "Firing Forge");
indexTopic("charcoal furnace|iron forge", "Forge", "Firing Forge");
indexTopic("smelt copper|refine copper|get copper", "Copper Ingot", "Malachite");
indexTopic("steel|steel bar|smelt steel|forge steel", "Steel Ingot", "Forged Steel Crucible");

// Containers, pottery and water
indexTopic("storage|container|storage container|carrying container", "Basket", "Wooden Box", "Clay Bowl", "Clay Crock");
indexTopic("bag|pack", "Basket", "Backpack");
indexTopic("reed basket|woven basket|straw basket|empty basket|basket weaving", "Basket");
indexTopic("pottery|ceramic|clay pottery|fired clay", "Clay Bowl", "Clay Plate", "Clay Crock", "Adobe Kiln");
indexTopic("vessel|pot|cooking pot|pot for cooking", "Clay Crock", "Clay Bowl", "Copper Pot");
indexTopic("clay pot|clay vessel|clay container|clay jar|ceramic pot", "Clay Crock", "Clay Bowl", "Wet Clay Crock");
indexTopic("crock|fired crock|ceramic crock", "Clay Crock");
indexTopic("bowl|cup|clay cup|fired bowl|fire bowl|bake bowl|fired clay bowl|ceramic bowl|empty bowl", "Clay Bowl");
indexTopic("plate|dish|ceramic plate|fired clay plate", "Clay Plate");
indexTopic("wet plate|unfired plate|unfired clay plate", "Wet Clay Plate");
indexTopic("wet bowl|unfired bowl|unfired clay bowl|raw clay bowl", "Wet Clay Bowl");
indexTopic("wet crock|wet clay pot|unfired crock|unfired clay pot", "Wet Clay Crock");
indexTopic("clay source|dig clay|potter clay", "Clay Deposit", "Clay Pit", "Clay");
indexTopic("clay kiln|brick kiln|mud kiln|pottery kiln|ceramic kiln", "Adobe Kiln");
indexTopic("hot kiln|lit kiln|firing kiln|burning kiln|fire kiln|kiln fire|stoke kiln", "Firing Adobe Kiln");
indexTopic("oven|clay oven|brick oven|mud oven|baking oven|bread oven|stove", "Adobe Oven");
indexTopic("hot oven|lit oven|burning oven|heat oven", "Hot Adobe Oven", "Burning Adobe Oven");
indexTopic("wood tongs|forge tongs|kiln tongs|pottery tongs|wooden tong", "Wooden Tongs");
indexTopic("furnace|kiln furnace|smelter", "Adobe Kiln", "Forge", "Adobe Oven");
indexTopic("water container|water vessel|carry water|water carrier|water storage|water bottle|water jug", "Bowl of Water", "Empty Water Pouch", "Full Water Pouch", "Empty Bucket");
indexTopic("get water|draw water|collect water|fetch water|water from pond|water from well|collect pond water|draw well water|well water", "Bowl of Water", "Full Water Pouch", "Full Bucket of Water");
indexTopic("fill bowl|fill clay bowl|fill clay bowl with water|collect water in a bowl|water bowl|bowl filled with water|bowl with water|water in a bowl|clay bowl of water|fill bowl with water", "Bowl of Water");
indexTopic("water pouch|water bag|water skin|waterskin|canteen|water flask|water sack|leather pouch", "Empty Water Pouch", "Full Water Pouch");
if (TRACE_CLOTHING) {
  indexTopic("fur pouch|rabbit fur pouch|rabbit skin pouch|pouch from rabbit fur|rabbit fur water pouch", "Empty Water Pouch");
  indexTopic("forge bellows|bellows for forge|smithing bellows|blacksmith bellows", "Bellows");
  indexTopic("iron ingot|bar of iron|iron bar", "Wrought Iron");
  indexTopic("copper needle|sewing needle substitute", "Bone Needle", "Needle and Thread");
}
indexTopic("bucket|wooden bucket|wood bucket|well bucket|pail|water bucket|bucket of water", "Empty Bucket", "Full Bucket of Water");
indexTopic("water source|freshwater|fresh water|water supply|watering hole|pond water", "Canada Goose Pond", "Natural Spring", "Shallow Well");
indexTopic("goose pond|pond with goose|pond with egg|water pond", "Canada Goose Pond", "Canada Goose Pond with Egg");
indexTopic("spring|water spring", "Natural Spring", "Hot Spring");
indexTopic("dig a well|water well|well building|build a well|well construction|use spring|spring well", "Well Site", "Ready Well Site", "Shallow Well", "Deep Well");

indexTopic("deepen well|upgrade well|dig deeper|dry well|empty well|refill well", "Dry Shallow Well", "Deep Well", "Dry Deep Well");
indexTopic("well pump|steam pump|water pump|pump water", "Dry Newcomen Pump", "Firing Newcomen Pump", "Wet Newcomen Pump");

// Fire, clothes, shelter and care
indexTopic("fire pit|fire making|firemaking|cooking fire|bonfire|flame|ignite|get fire|light kindling", "Fire");
indexTopic("fire lighting|ignition|fire starting kit|fire making kit|fire starting tool|bow drill|friction drill", "Fire Bow Drill", "Bow Drill Bow", "Fire");
indexTopic("fire bow drill use|use fire bow drill", "Ember Shaft", "Fire");
indexTopic("firebow drill|fire bowdrill|bow drill for fire|fire making drill", "Fire Bow Drill");
indexTopic("drill bow|bow for drill|bow for fire drill", "Bow Drill Bow");
indexTopic("dry tinder|tinder bundle|tinder pile|tinder nest|juniper bark|shredded juniper bark|tinder from juniper", "Juniper Tinder");
indexTopic("smouldering tinder|smoking tinder|smoldering kindling", "Smoldering Tinder");
indexTopic("lit tinder|flaming tinder|ignited tinder", "Burning Tinder");
indexTopic("ember|glowing ember|hot ember", "Ember Shaft", "Ember Leaf");
indexTopic("ember leaf|burning leaf|hot leaf|leaf with ember|glowing leaf", "Ember Leaf");
indexTopic("burning shaft|hot shaft|glowing shaft|shaft with ember", "Ember Shaft");
indexTopic("keep warm|stay warm", "Fire", "Rabbit Fur Coat");
indexTopic("torch|burning stick|lit stick|carry fire|fire brand", "Firebrand", "Ember Leaf");
indexTopic("burn charcoal|kiln charcoal|charcoal kiln", "Adobe Kiln with Charcoal", "Charcoal");
indexTopic("coal|embers from fire|glowing coal", "Hot Coals", "Charcoal");
indexTopic("fuel oil|oil fuel|refine oil", "Tank of Crude Oil", "Tank of Kerosene");
indexTopic("fuel|fire fuel|wood fuel|fuel for fire|fuel for campfire", "Kindling", "Firewood", "Charcoal");
indexTopic("small kindling|kindling wood|chopped kindling|dry kindling|split kindling", "Kindling");
indexTopic("fire wood|logs for fire|wood for fire|chopped firewood", "Firewood");
indexTopic("keep campfire lit|keep fire going|rekindle|rekindle fire|relight fire|feed fire|fuel fire|add wood to fire", "Fire", "Large Fast Fire", "Large Slow Fire", "Hot Coals");
indexTopic("jacket|coat|warm coat|fur coat|fur jacket|winter gear|warm layers|cold weather gear|blanket|fur blanket", "Rabbit Fur Coat", "Rabbit Fur Shawl", "Sealskin Coat");
indexTopic("tunic|shirt|cloth shirt|warm tunic|warm shirt", "Rag Shirt", "Rabbit Fur Shawl");
indexTopic("rabbit coat|rabbit skin coat|rabbit hide coat|rabbit fur jacket|coat of rabbit fur", "Rabbit Fur Coat");
indexTopic("winter clothing|wearables", "Rabbit Fur Coat", "Rabbit Fur Hat", "Rabbit Fur Shoe");
indexTopic("rabbit fur cap|rabbit hat|bunny fur hat", "Rabbit Fur Hat");
indexTopic("grass skirt|reed clothing", "Reed Skirt");
indexTopic("loin cloth|legwear|leggings", "Rag Loincloth", "Rabbit Fur Loincloth");
indexTopic("hat|head covering|hood|cap|fur hat|warm hat", "Rabbit Fur Hat", "Straw Hat", "Rag Hat");
indexTopic("shoe|boot|warm boots|fur boots|moccasins|fur shoe|warm shoe", "Rabbit Fur Shoe", "Rag Shoe", "Wooden Shoe");
indexTopic("pelt|fur|animal skin|hide|animal hide", "Rabbit Fur", "Wolf Skin", "Seal Skin");
indexTopic("rabbit pelt|rabbit hide|rabbit skin|bunny fur", "Rabbit Fur");
indexTopic("sew|sewing|sewing kit|sewing tool|sew clothes|sewing needle|needle", "Bone Needle", "Needle and Thread");
indexTopic("threaded needle|thread bone needle|thread needle|needle with thread|sewing needle and thread|stitches|stitch wound|suture", "Needle and Thread");
indexTopic("back pack|rucksack|knapsack|back bag|carry bag|satchel|rabbit fur backpack", "Backpack");
indexTopic("winter coat|warm coat", "Rabbit Fur Coat");
indexTopic("shear sheep|clip sheep|shearing|sheep shears|get wool|sheep wool", "Shears", "Fleece");
indexTopic("spin wool|spin yarn|wool yarn|wool thread", "Small Ball of Yarn", "Ball of Thread");
indexTopic("home|base|camp|camp site|campsite|home base|base camp|settlement|village", "Home Marker", "Pine Wall", "Adobe Wall");
indexTopic("home beacon|home sign|camp marker|base marker|mark home", "Home Marker");
indexTopic("wall|house wall|shelter wall|wall construction", "Adobe Wall", "Pine Wall", "Plaster Wall");
indexTopic("wood wall|wooden wall|wooden house wall", "Pine Wall");
indexTopic("mud wall|clay wall|mud brick wall", "Adobe Wall");
indexTopic("brick|mud brick|adobe brick|clay brick", "Adobe", "Adobe Wall");
indexTopic("door|doorway|wooden door|wood door|house door", "Pine Door");
indexTopic("floor|flooring|wooden floor|wood floor|wooden flooring", "Pine Floor");
indexTopic("stake|wooden stake|wood stake|wall stake|building stake|construction stake", "Stakes", "Auto-Orienting Wall Stakes", "Floor Stakes");
indexTopic("wooden panel|wood panel|wood wall panel", "Pine Panel");
indexTopic("wooden fence|fencing|gate|animal pen", "Fence", "Property Fence", "Property Gate");
indexTopic("box|crate|wooden crate|storage box|chest", "Wooden Box");
indexTopic("medicine|healing|first aid|first aid kit|medical supply|healthcare|wound|bleeding|wound treatment|wound care|heal a wound|treat wound", "Sterile Wool Pad", "Bowl of Sterile Pads", "Needle and Thread");
indexTopic("bandage|dressing|sterile dressing|gauze|band aid|clean cloth|sterile pad|sterile wool|clean wool pad|sterilized wool pad", "Sterile Wool Pad");
indexTopic("wolf bite|treat bite|bite treatment|bite wound treatment|heal bite wound|clean wound", "Clean Bite Wound", "Sterile Wool Pad");
indexTopic("antidote|antivenom|treat snake bite|heal snake bite", "Clean Snake Bite", "Antivenom Knife");
indexTopic("boar bite|boar wound|hog wound|heal hog cut|hog cut treatment|treat hog cut", "Clean Hog Cut", "Sterile Wool Pad");

// Hunting and fishing
indexTopic("weapon|spear|wooden spear|hunting spear|stone spear|javelin|crossbow|weaponry|hunting weapon|weapons for hunting|defense weapon", "Bow and Arrow", "Knife", "War Sword");
indexTopic("hunt|hunting|hunting tool|hunting equipment|hunting animal", "Bow and Arrow", "Snare");
indexTopic("hunting bow|archery|archery bow|longbow|long bow|bow for hunting|bow weapon|archer's bow", "Bow and Arrow", "Yew Bow", "Arrow");
indexTopic("wooden bow", "Bow Drill Bow", "Yew Bow", "Bow and Arrow");
indexTopic("bow with arrow|loaded bow", "Bow and Arrow");
indexTopic("bow made of yew|yew wood bow", "Yew Bow");
indexTopic("wooden arrow|finished arrow|hunting arrow", "Arrow");
indexTopic("arrowhead|arrow head|arrow tip|flint arrow head", "Flint Arrowhead");
indexTopic("feather|arrow feather|arrow fletching", "Goose Feather", "Turkey Feather", "Fletching");
indexTopic("quiver|arrow case|arrow bag", "Arrow Quiver", "Empty Arrow Quiver");
indexTopic("trap|animal trap|hunting trap|trapping|trapping animal|traps for rabbits|rabbit trap|bunny trap|rabbit snare|rope trap|snare trap", "Snare", "Baited Snared Rabbit Hole", "Baited Snared Rabbit Family Hole");
indexTopic("rabbit den|rabbit burrow|rabbit hole|bunny hole|rabbit warren", "Rabbit Hole", "Rabbit Family Hole");
indexTopic("set snare|set rabbit trap|snared hole|trap on rabbit hole|rabbit hole with snare|set trap", "Snared Rabbit Hole (unbaited)", "Snared Rabbit Family Hole (unbaited)", "Baited Snared Rabbit Hole", "Baited Snared Rabbit Family Hole");
indexTopic("bait|animal bait", "Flat Rock with Rabbit Bait", "Worm");
indexTopic("rabbit bait|bunny bait|snare bait|bait for rabbit trap|trap bait|mashed burdock", "Flat Rock with Rabbit Bait", "Rabbit Bait Bag");
indexTopic("baited trap|baited rabbit trap|baited snare|baited rabbit hole|bait snare", "Baited Snared Rabbit Hole", "Baited Snared Rabbit Family Hole");
indexTopic("rabbit|bunny|bunnies|catch rabbit|catching rabbit|trap rabbit|trapped rabbit|hunt rabbit|rabbit hunting|hunting rabbit|rabbit trapping|trapping rabbit|snare rabbit|snaring rabbit", "Baited Snared Rabbit Hole", "Baited Snared Rabbit Family Hole", "Dead Rabbit", "Cooked Rabbit");
indexTopic("skin rabbit|butcher rabbit|rabbit meat|raw rabbit", "Skinned Rabbit", "Rabbit Fur");
indexTopic("fish|fishing|catch fish|go fishing|fishing gear|fishing tool|fish catching", "Fishing Pole", "Baited Fishing Pole", "Cast Fishing Pole");
indexTopic("fishing rod|fish pole|fish rod|fishpole|rod for fishing|hooked fishing pole|fishing pole with hook|fishing line with hook|hook|fishhook|fishing hook|fish hook|hook for fishing pole|bone hook", "Fishing Pole");
indexTopic("unhooked fishing pole|hookless fishing pole|fishing rod without hook|pole without hook|unbaited hookless rod", "Fishing Pole without Hook");
indexTopic("line|fishing line|fish line|line for fishing", "Fishing Pole", "Thread");
indexTopic("earthworm|dig worms", "Worm", "Worm Pit");
indexTopic("fish bait|fishing bait|bait for fish|worm bait|fish food", "Worm", "Baited Fishing Pole");
indexTopic("baited fishing rod|baited pole|pole with worm|bait fishing pole|fishing pole with bait", "Baited Fishing Pole");
indexTopic("cast line|cast fishing rod|cast fishing line|ice fishing|fish in ice hole|fishing hole", "Cast Fishing Pole", "Ice Hole");
indexTopic("fishing net|fish net|netting|shrimp net|cast net", "Net", "Cast Net");

// Food, planting, and cooking
indexTopic("wild food|edible plant|forage|foraging|things to eat|edible food|food source", "Gooseberry", "Wild Carrot", "Wild Onion", "Burdock Root");
indexTopic("berry|wild berry|edible berry|berry picking", "Gooseberry", "Wild Gooseberry Bush");
indexTopic("goose berry|gooseberries|wild gooseberries", "Gooseberry");
indexTopic("berry bush|gooseberry bush|wild berry bush", "Wild Gooseberry Bush", "Domestic Gooseberry Bush");
indexTopic("garlic|garlic bulb|wild garlic clove", "Wild Garlic", "Garlic Clove");
indexTopic("burdock plant|dig burdock|edible root", "Burdock Root", "Dug Burdock");
indexTopic("cactus|prickly pear|barrel cactus fruit", "Cactus Fruit", "Fruiting Barrel Cactus");
indexTopic("banana tree|banana fruit", "Banana", "Banana Plant");
indexTopic("egg|raw egg|raw goose egg|chicken egg|fresh egg|wild goose egg", "Cold Goose Egg", "Omelette", "Bowl of Goose Eggs");
indexTopic("meat|wild meat|animal meat|game meat", "Skinned Rabbit", "Cooked Rabbit", "Cooked Goose", "Cooked Turkey");
indexTopic("fruit|wild fruit", "Gooseberry", "Cactus Fruit", "Banana");
indexTopic("vegetable|veggies", "Wild Carrot", "Wild Onion", "Burdock Root");
indexTopic("ration|meal|prepared food|food supply", "Bowl of Gooseberries", "Cooked Rabbit", "Cooked Goose", "Slice of Bread");
indexTopic("garden|gardening|farming methods|growing food", "Deep Tilled Row", "Dry Planted Wheat", "Dry Planted Carrots");
indexTopic("farm tool|farming tool|farm equipment|gardening tool|tilling tool", "Stone Hoe", "Steel Hoe", "Skewer", "Basket of Soil");
indexTopic("soil|dirt|fertile earth|planting soil|garden soil", "Fertile Soil Deposit", "Fertile Soil Pile", "Basket of Soil", "Bowl of Soil");
indexTopic("soil deposit|fertile soil source|dirt deposit|fertile dirt deposit", "Fertile Soil Deposit");
indexTopic("soil pit|dirt pit|empty soil pit", "Fertile Soil Pit");
indexTopic("soil pile|pile of soil|pile of fertile soil|dirt pile|soil heap", "Fertile Soil Pile");
indexTopic("basket with soil|soil basket|basket of dirt|basket of fertile soil|collect soil in basket|fill basket with soil", "Basket of Soil");
indexTopic("bowl of dirt|soil bowl|clay bowl with soil|bowl of fertile soil", "Bowl of Soil");
indexTopic("fertilizer|fertiliser|compost|compost heap|compost pile", "Dry Compost Pile", "Wet Compost Pile", "Composted Soil");
indexTopic("manure|sheep manure|sheep poop|dung|animal dung|get dung|collect dung|shovel dung", "Shovel of Dung");
indexTopic("revive bush|fertilize bush|water bush|water berry bush|water gooseberry bush|revive gooseberry bush", "Dry Domestic Gooseberry Bush", "Watered Wild Gooseberry Bush");
indexTopic("till|tilling|prepare soil|furrow|garden bed|tilled soil|tilled row|till row|till soil|plow|plough|plowed field|farm plot|planting bed|field|tilled earth", "Deep Tilled Row", "Shallow Tilled Row");
indexTopic("deeply tilled row|deep tilled soil|deep row|deep tilling", "Deep Tilled Row");
indexTopic("farming hoe|farm hoe|garden hoe|hand hoe", "Stone Hoe", "Steel Hoe");
indexTopic("seed|crop seed|seedling", "Wheat Seed Head", "Carrot Seed Head", "Gooseberry Seed", "Milkweed Seed");
indexTopic("irrigation|watering|water crops|watering plants|watering can", "Bowl of Water", "Wet Planted Wheat", "Wet Planted Carrots");
indexTopic("wheat seed|wheat seedhead|seed wheat", "Wheat Seed Head");
indexTopic("carrot seed|carrot seedhead|replant carrots", "Carrot Seed Head", "Bowl of Carrot Seeds", "Seeding Carrots");
indexTopic("bean|bean seed", "Wild Bean Plant", "Dry Bean Pod", "Dry Planted Beans", "Wet Planted Beans", "Bowl of Green Beans");
indexTopic("berry seed|goose berry seed", "Gooseberry Seed");
indexTopic("corn seed|maize seed", "Corn Kernel", "Bowl of Corn Seeds");
indexTopic("wheat harvest|harvest wheat|harvesting wheat|cut wheat|wheat bundle|wheat sheaves|grain|wheat grain", "Harvested Wheat", "Wheat Sheaf", "Threshed Wheat");
indexTopic("hay|wheat straw", "Straw");
indexTopic("cook|cooking|cooked", "Omelette", "Cooked Rabbit", "Cooked Goose", "Cooked Turkey");
indexTopic("wild carrot plant|carrot plant|seeding carrots in wild", "Wild Carrot (plant)", "Seeding Wild Carrot");
indexTopic("wild mushroom|mushroom", "Psilocybe Mushroom");
indexTopic("cook meat|cooked meat|roast meat|cooked food|cooking food", "Cooked Rabbit", "Cooked Goose", "Cooked Turkey");
indexTopic("cook potato|cooked potato|eat potato|bake potato|baked potato|roast potato|roasted potato", "Baked Potato", "Raw Potato");
indexTopic("cook wild potato|cooked wild potato|bake wild potato|baked wild potato", "Wild Potato Tubers", "Dry Planted Potatoes", "Baked Potato");
indexTopic("omelet|omelette|egg omelet|hot egg|goose omelette|fried egg|cook egg|cooked egg|cook goose egg|cooked goose egg", "Cooked Omelette", "Omelette");
indexTopic("flat stone|large flat stone", "Flat Rock");
indexTopic("hot rock|hot stone|heated flat rock|hot flat stone|cooking stone|heated rock|frying pan|skillet|griddle|pan", "Hot Flat Rock");
indexTopic("wooden skewer|roasting stick|cooking skewer", "Skewer");
indexTopic("loaf|loaf of bread|baking bread", "Baked Bread");
indexTopic("wheat bread|bread from wheat|bread with wheat|wheat to bread|make bread out of wheat|bread out of wheat|bread from flour", "Bowl of Flour", "Baked Bread", "Slice of Bread");
indexTopic("wild wheat|harvesting wild wheat", "Ripe Wheat", "Harvested Wheat", "Wheat Seed Head");
indexTopic("flour|ground wheat|wheat flour|grind flour|grind wheat|grinding wheat|mill wheat|milling wheat|wheat to flour|flour from wheat|flour bowl", "Bowl of Flour");
indexTopic("dough|wheat dough", "Bowl of Dough", "Raw Pie Crust", "Bowl of Leavened Dough", "Flat Rock with Wheat Dough");
indexTopic("fresh dough|raw dough|plain dough|pie dough", "Bowl of Dough", "Raw Pie Crust");
indexTopic("bread dough|leavened dough|leaven dough|sourdough|yeast", "Bowl of Leavened Dough", "Flat Rock with Wheat Dough");
indexTopic("pie|pies|baking|bake pie|meat pie", "Cooked Berry Pie", "Cooked Rabbit Pie", "Cooked Carrot Pie");
indexTopic("berry pie|gooseberry pie|fruit pie|bake berry pie", "Cooked Berry Pie", "Raw Berry Pie");
indexTopic("soup|broth", "Turkey Broth", "Bowl of Turkey Broth");

indexTopic("hunt wolf|shoot wolf|kill wolf|wolf hunting", "Shot Wolf", "Dead Wolf with Arrow");
indexTopic("hunt boar|shoot boar|wild boar hunting|hunt wild boar|shoot wild boar", "Shot Boar", "Dead Boar");
indexTopic("hunt turkey|shoot turkey|turkey hunting|hunting turkey|dead turkey", "Shot Turkey (arrow embedded)", "Shot Turkey (arrow removed)", "Plucked Turkey", "Cooked Turkey");
indexTopic("hunt goose|shoot goose|kill goose|goose hunting", "Pond with Dead Goose", "Dead Canada Goose");
indexTopic("hunt bison|shoot bison|buffalo hunting|hunt buffalo|dead buffalo", "Shot Bison", "Dead Bison");
indexTopic("roast rabbit|roasted rabbit|grilled rabbit|cooked rabbit meat|eat rabbit", "Cooked Rabbit");
indexTopic("roast goose|roasted goose|grilled goose", "Cooked Goose");
indexTopic("roast turkey|roasted turkey|grilled turkey|turkey dinner", "Cooked Turkey", "Carved Turkey on Plate", "Turkey Slice on Plate");

// Searches about an animal after a hunt should stay with that animal. A typo match
// used to send "skin boar" to Bear Skin. The pages below name real catalog outputs.
// No target list or next step is added to a sighting, shot, or exact title.
const gameProducts = new Map<string, { products: string[]; removal?: string }>([
  ["wolf", { products: ["Wolf Skin", "Skinned Wolf", "Wolf Hat"], removal: "Dead Wolf" }],
  ["bear", { products: ["Bear Skin", "Skinned Bear", "Bear Skin Rug"], removal: "Dead Grizzly Bear (#0)" }],
  ["seal", { products: ["Seal Skin", "Skinned Seal", "Sealskin Coat"] }],
  ["rabbit", { products: ["Rabbit Fur", "Skinned Rabbit", "Cooked Rabbit"] }],
  ["boar", { products: ["Butchered Pig", "Raw Pork", "Bowl of Carnitas"], removal: "Dead Boar" }],
  ["mouflon", { products: ["Mouflon Hide", "Butchered Mouflon", "Cooked Mutton"], removal: "Dead Mouflon" }],
  ["snake", { products: ["Snake Skin", "Snake Skin Boot"] }],
  ["goose", { products: ["Plucked Goose", "Cooked Goose"], removal: "Dead Canada Goose" }],
  ["turkey", { products: ["Plucked Turkey", "Cooked Turkey", "Turkey Slice on Plate"], removal: "Shot Turkey (arrow removed)" }],
]);

// Cross-references appear in the explicit lookup answer. They are separate
// from the retained page and never get added to sightings or receipts.
const clothingReferences: [string, string[]][] = TRACE_CLOTHING ? [
  ["Rabbit Fur", ["Rabbit Fur Loincloth", "Rabbit Fur Hat", "Rabbit Fur Coat"]],
  ["Two Pieces of Cut Rabbit Fur", ["Rabbit Fur Shoe", "Four Pieces of Cut Rabbit Fur"]],
  ["Four Pieces of Cut Rabbit Fur", ["Empty Water Pouch"]],
] : [];
const bookReferences = new Map<string, string[]>([
  ["Hog Cut", ["Clean Hog Cut", "Sterile Wool Pad"]],
  ["Snake Bite", ["Clean Snake Bite", "Sterile Wool Pad", "Antivenom Knife"]],
  ["Bite Wound", ["Clean Bite Wound", "Sterile Wool Pad"]],
  ["Arrow Wound", ["Embedded Arrowhead Wound", "Extracted Arrowhead Wound"]],
  ["Embedded Arrowhead Wound", ["Extracted Arrowhead Wound", "Sterilized Knife"]],
  ["Sheep Dung", ["Shovel of Dung"]],
  ["Natural Spring", ["Well Site", "Ready Well Site"]],
  ["Well Site", ["Ready Well Site", "Iron Ore", "Shallow Well"]],
  ["Muddy Iron Vein", ["Iron Ore", "Ready Well Site"]],
  ["Loose Muddy Iron Vein", ["Iron Ore"]],
  ...clothingReferences,
  ["Cold Goose Egg", ["Omelette"]],
  ["Hot Flat Rock", ["Omelette"]],
  ["Cooked Omelette (still on hot rock)", ["Omelette"]],
  ["Burned Omelette (still on hot rock)", ["Omelette"]],
  ["Wooden Tongs with Fired Bowl", ["Clay Bowl"]],
  ["Fired Plate in Wooden Tongs", ["Clay Plate"]],
  ["Flint", ["Flint Chip"]],
  ["Wild Potato", ["Wild Potato Tubers", "Dry Planted Potatoes"]],
  ["Wild Potato Tubers", ["Dry Planted Potatoes", "Baked Potato"]],
  ["Raw Potato", ["Baked Potato"]],
  ["Ripe Wheat", ["Harvested Wheat", "Bowl of Flour", "Baked Bread"]],
  ["Wheat Seed Head", ["Dry Planted Wheat"]],
  ["Carrot Seed Head", ["Dry Planted Carrots"]],
  ["Dry Bean Pod", ["Dry Planted Beans", "Bowl of Dry Beans", "Bowl of Green Beans"]],
  ["Teosinte", ["Teosinte Seed Head", "Dry Planted Corn Seed"]],
  ["Teosinte Seed Head", ["Dry Planted Corn Seed"]],
  ["Wheat Sheaf", ["Threshed Wheat", "Bowl of Flour"]],
  ["Threshed Wheat", ["Bowl of Wheat", "Bowl of Flour"]],
  ["Bowl of Flour", ["Bowl of Dough", "Baked Bread"]],
  ["Bowl of Dough", ["Raw Pie Crust", "Bowl of Leavened Dough", "Flat Rock with Wheat Dough"]],
  ["Baked Bread", ["Slice of Bread"]],
  ["Turkey", ["Shot Turkey (arrow embedded)", "Plucked Turkey", "Cooked Turkey"]],
  ["Shot Turkey (arrow embedded)", ["Shot Turkey (arrow removed)", "Plucked Turkey"]],
  ["Shot Turkey (arrow removed)", ["Plucked Turkey", "Cooked Turkey"]],
  ["Shot Turkey (no feathers)", ["Plucked Turkey", "Cooked Turkey"]],
  ["Cooked Turkey", ["Carved Turkey on Plate", "Turkey Slice on Plate"]],
  ["Snare", ["Baited Snared Rabbit Hole", "Baited Snared Rabbit Family Hole"]],
  ["Snared Rabbit Hole (unbaited)", ["Baited Snared Rabbit Hole"]],
  ["Snared Rabbit Family Hole (unbaited)", ["Baited Snared Rabbit Family Hole"]],
  ["Snared Rabbit (alive)", ["Dead Rabbit", "Cooked Rabbit"]],
  ["Snared Family Rabbit (alive)", ["Snared Rabbit (dead at family hole)", "Cooked Rabbit"]],
]);
function animalTitles(key: string, words: string): string[] | undefined {
  const q = key.replace(/^what can i do /, "process ").replace(/\b(?:dead|shot|wild|grizzly|canada) /g, "")
    .replace(/\b(?:rattlesnake|rattle snake)\b/, "snake").replace(/\bwolve\b/, "wolf");
  const arrows = /^(?:remove|pull|extract|recover|retrieve|get|take) (?:out )?arrow(?: back)?(?:(?: out)?(?: from)? (\w+))?$/.exec(q);
  if (q === "arrow recovery" || (arrows && !arrows[1])) {
    // Show a sample of full titles with retrieval steps, not the page for making an Arrow.
    return ["Dead Wolf", "Dead Boar", "Dead Mouflon", "Dead Canada Goose"];
  }
  const recovery = arrows?.[1] ?? /^(\w+) arrow$/.exec(q)?.[1];
  if (recovery) {
    const title = gameProducts.get(recovery)?.removal;
    return title ? [title] : undefined;
  }
  const processing = /^(?:skin|skinning|butcher|butchering|gut|dress|field dress|process|processing|harvest|pluck|plucking) (\w+)$/.exec(q);
  const product = /^(\w+) (?:hide|fur|pelt|skin|coat|carcass|clothing|processing|skinning|butchering)$/.exec(q);
  const animal = processing?.[1] ?? product?.[1];
  if (!animal) return;
  const group = gameProducts.get(animal);
  if (!group) return;
  if (/^skin (?:a )?(?:wolf|bear|seal|snake)$/.test(words)) return; // Keep direct lookups that already open the right page.
  return group.products;
}
indexTopic("wolfskin", "Wolf Skin", "Wolf Hat");
indexTopic("mouflon meat|wild sheep meat|cook mouflon|cook mutton", "Raw Mutton", "Cooked Mutton");
indexTopic("boar meat|wild boar meat|pork|cook pork|cook boar|roast boar", "Raw Pork", "Bowl of Carnitas");
indexTopic("goose|geese|wild goose|wild geese|canada goose|canada geese", "Canada Goose Pond", "Dead Canada Goose", "Plucked Goose", "Cooked Goose");
indexTopic("goose meat|cook goose", "Plucked Goose", "Cooked Goose");
indexTopic("shot goose|dead wild goose", "Pond with Dead Goose", "Dead Canada Goose");
indexTopic("serve turkey|turkey meat|cook turkey|eat turkey", "Plucked Turkey", "Cooked Turkey", "Turkey Slice on Plate");
indexTopic("club seal|hunt seal|dead seal", "Clubbed Seal", "Seal Skin");
indexTopic("hunt bear|shoot bear|hunt grizzly bear", "Shot Grizzly Bear (#1)", "Bear Skin");
indexTopic("hunt mouflon|shoot mouflon", "Shot Mouflon", "Dead Mouflon");
indexTopic("skinning", "Skinned Rabbit", "Wolf Skin", "Mouflon Hide", "Bear Skin");
indexTopic("butchering|butcher", "Butchered Pig", "Butchered Mouflon", "Plucked Turkey", "Skinned Rabbit");

// "Water wheat" and "watered carrots" are searches for wet planted titles.
// Require a complete match on the crop, so "water bottle" never gets a farm page.
function wateringTitles(gd: GameData, key: string): string[] {
  const query = /^(?:water|watered|watering) (?:dry )?(?:planted )?(.+)$/.exec(key);
  if (!query) return [];
  const titles = processTitles(gd, "plant " + query[1]).filter(name => /^Wet Planted /.test(name) &&
    subjectKey(name.slice(12)).replace(/ seed$/, "") === query[1].replace(/ seed$/, ""));
  return verifiedTitles(gd, titles, 4);
}

// Match a material and a garment category in either order. "Rabbit clothing"
// belongs here before the animal index can match it to a skinned or cooked rabbit.
// A bare ingredient, an unknown material, or a location search is not a wardrobe query.
function garmentTitles(gd: GameData, words: string): string[] {
  const query = single(words)
    .replace(/^(?:how (?:do i|can i|to) )?(?:sew|sewing|make|craft|wear) /, "")
    .replace(/^what (?:can|could) i (?:make|sew|wear) (?:from|out of|with|using) /, "clothing ")
    .replace(/\b(?:made|out of|of|from|using|with|pair|a|the|warm|simple|basic|winter)\b/g, " ")
    .replace(/\s+/g, " ").trim();
  const category = /\b(clothing|clothe|garment|outfit|wearable|footwear|shoe|boot|moccasin|hat|headwear|cap|hood|coat|jacket|shirt|tunic|shawl|loincloth|skirt|trouser)\b/.exec(query);
  if (!category) return [];
  const material = query.replace(category[0], "").trim()
    .replace(/^bunny\b/, "rabbit").replace(/^(rabbit|wolf|snake|seal|sheep|mouflon) (?:hide|skin|pelt|fur)$/, "$1")
    .replace(/^sealskin$/, "seal").replace(/^wool(?:en|len)$/, "wool");
  if (!material || !/^[a-z]+$/.test(material)) return [];
  const kind = category[0];
  const slots = /^(?:footwear|shoe|boot|moccasin)$/.test(kind) ? "s"
    : /^(?:hat|headwear|cap|hood)$/.test(kind) ? "h"
    : /^(?:coat|jacket|shirt|tunic|shawl)$/.test(kind) ? "t"
    : /^(?:loincloth|skirt|trouser)$/.test(kind) ? "b" : "hbts";
  const matches: { title: string; depth: number }[] = [];
  for (const o of gd.objects.values()) {
    if (o.parent || o.person || !o.clothing || !slots.includes(o.clothing) || o.rValue <= 0 || gd.isPlaceholder(o.id)) continue;
    const title = gd.name(o.id);
    const terms = single(normFull(title)).replace(/^sealskin /, "seal skin ").split(" ");
    // Prefer plain garments so dyed variants don't crowd other items out.
    if (!(terms[0] === material || (material === "fur" && terms[1] === "fur")) || terms.includes("with")) continue;
    const depth = gd.depth(o.id);
    if (Number.isFinite(depth)) matches.push({ title, depth });
  }
  // Prefer a named garment over other pieces for that slot (e.g. coat over shawl).
  const ordered = matches.sort((a, b) => a.depth - b.depth || a.title.localeCompare(b.title));
  const specific = ordered.filter(o => normFull(o.title).endsWith(" " + kind));
  return verifiedTitles(gd, (specific.length ? specific : ordered).map(o => o.title), 5);
}

function subjectTitles(gd: GameData, topic: string, words: string): string[] {
  const key = subjectKey(words.replace(/^how (?:can i|do i|to) /, ""));
  const garments = TRACE_CLOTHING ? garmentTitles(gd, words) : [];
  if (garments.length) return garments;
  // A shared note is a physical item. Only an explicit topic opens this part
  // of the catalog. Personal notes, people and exact object names retain priority.
  const inscription = words.replace(/^how (?:can i|do i|to) /, "")
    .replace(/^(?:leave|leaving|post|posting|send|sending|make) (?:an? |the )?/, "");
  if (/^(?:writ(?:e|ing)(?: (?:on )?(?:an? |the )?(?:paper|note|message|letter|sign))?|(?:public |shared |written |paper |charcoal )?(?:notes?|messages?)|(?:public |shared )?writing|writing utensils?|pen and paper)$/.test(inscription)) {
    return verifiedTitles(gd, ["Blank Paper with Charcoal", "Charcoal Pencil", "Paper with Charcoal Writing", "Small Sign"], 4);
  }
  // These seed names differ from the planted crop. Reuse the crop's catalog search.
  const sow = /^(?:plant|grow|sow)(?:ing)? (bean seed|teosinte(?: seed(?: head)?)?|gooseberry bush)$/.exec(key);
  if (sow) {
    const crop = sow[1] === "gooseberry bush" ? "gooseberry" : sow[1] === "bean seed" ? "beans" : "corn";
    return verifiedTitles(gd, processTitles(gd, "plant " + crop), 4);
  }
  if (words === "bows") return verifiedTitles(gd, ["Bow Drill Bow", "Yew Bow", "Bow and Arrow"], 3);
  if (/^(?:how (?:do i|can i|to) )?light(?:ing)? (?:the )?kindling$/.test(normFull(topic))) return verifiedTitles(gd, ["Burning Tinder", "Fire"], 2);
  const lit = /^(?:how (?:can i |do i |to ))?light(?:ing)? (?:an? |the )?(?:adobe )?(kiln|oven)$/.exec(normFull(topic));
  if (lit) return verifiedTitles(gd, lit[1] === "kiln" ? ["Firing Adobe Kiln"] : ["Burning Adobe Oven", "Hot Adobe Oven"], 2);
  const names = subjectIndex.get(key) ?? animalTitles(key, words)
    ?? subjectIndex.get(key.replace(/^(?:basic|simple|small|primitive|early) /, ""));
  if (!names) {
    const singular = single(words);
    const item = singular !== words ? gd.idByName(singular) : null;
    if (item != null && normFull(gd.name(item)) === singular) {
      const name = gd.name(item);
      if (gd.depth(item) === 0 || verifiedTitles(gd, [name], 1).length) return [name];
    }
    return wateringTitles(gd, key);
  }
  return names.flatMap(name => {
    const r = search(gd, name);
    if (r.kind !== "steps" || !r.goals.length) return [];
    // The index can use the raw title of a unique item whose visible name includes
    // its state (e.g. Cooked Omelette). Never promote a partial match to a title.
    const title = gd.name(r.goals[0]);
    if (title !== name && (r.goals.length !== 1 || cleanName(gd.get(r.goals[0])!.name) !== name)) return [];
    return r.goals.every(id => gd.name(id) === title && (r.steps.length > 0 || gd.depth(id) === 0)) ? [title] : [];
  }).slice(0, key === "bean" || key === "bean seed" ? 5 : 4);
}

function shelterTopic(words: string): boolean {
  const subject = words.replace(/^(?:simple|basic) /, "").replace(/ (?:construction|structure|framework)$/, "");
  return /^(?:shelters?|huts?|houses?|housing|lean ?tos?|tents?|buildings?|structures?|cabins?|shacks?|home)$/.test(subject);
}

/** Plain material + part names exclude stakes, unfinished walls and open doors. */
function shelterExamples(gd: GameData): string[] {
  const parts = new Map<string, number>();
  for (const o of gd.objects.values()) {
    if (o.parent || o.person || gd.isPlaceholder(o.id)) continue;
    const name = gd.name(o.id);
    if (!/^[a-z]+ (?:wall|door|floor)$/i.test(name)) continue;
    const depth = gd.depth(o.id);
    if (depth > 0 && depth < (parts.get(name) ?? Infinity)) parts.set(name, depth);
  }
  const ordered = [...parts].sort(([a, x], [b, y]) => x - y || a.localeCompare(b));
  return verifiedTitles(gd, ordered.map(([name]) => name), 4);
}

const catalogTerms = (name: string) => single(normFull(name)).split(" ").filter((w) => w && !["of", "with", "and", "the", "a", "an"].includes(w));

/** A process can be a verb in the query and a participle in the catalog.
 * Match only real titles or a named input to the corresponding transformation.
 * Offer titles for confirmation. Never infer a new open page or a next move. */
function processTitles(gd: GameData, words: string): string[] {
  const parts = /^(?:how (?:can i |do i |to ))?([a-z]{3,}) (.+)$/.exec(words);
  if (!parts) return [];
  const stem = parts[1].replace(/ing$/, "").replace(/e$/, "");
  if (stem.length < 3) return [];
  const verb = stem + "ed";
  const items = catalogTerms(parts[2]);
  if (!items.length) return [];
  const match = (name: string) => {
    const terms = catalogTerms(name);
    return items.every(term => terms.includes(term));
  };
  const titles = new Set<string>();
  const sources = new Set<number>();
  for (const o of gd.objects.values()) {
    if (o.parent || o.person || gd.isPlaceholder(o.id) || isOutcomeSet(o.id) || !Number.isFinite(gd.depth(o.id))) continue;
    const name = gd.name(o.id);
    if (!match(name)) continue;
    if (catalogTerms(name).includes(verb)) titles.add(name);
    sources.add(o.id);
  }
  // A named input can include extra words absent from the finished item's
  // title (e.g. a seed head). Do not combine matches across unrelated inputs.
  if (!titles.size) for (const id of sources) {
    for (const t of [...gd.usesAsActor(id), ...gd.usesAsTarget(id)]) {
      if (t.actor < 0 || t.target <= 0 || t.lastUseActor || t.lastUseTarget || gd.transition(t.actor, t.target) !== t) continue;
      for (const product of [t.newTarget, t.newActor]) {
        if (product <= 0 || product === t.actor || product === t.target || gd.get(product)?.parent ||
            gd.isPerson(product) || gd.isPlaceholder(product) || !Number.isFinite(gd.depth(product))) continue;
        const name = gd.name(product);
        if (catalogTerms(name).includes(verb)) titles.add(name);
      }
    }
  }
  return [...titles].sort();
}

/** Try the actual client search first. If it misses, require matching whole catalog words, in any order. */
function recipeSearch(gd: GameData, topic: string, words: string): SearchResult {
  if (/\([^)]*\bleft\)$/i.test(topic)) {
    const label = topic.toLowerCase();
    for (const o of gd.objects.values()) {
      if (!o.parent || o.useIndex < 0 || gd.isPlaceholder(o.parent)) continue;
      if (gd.name(o.id).toLowerCase() === label) return search(gd, gd.name(o.parent));
    }
    // The full well site also displays its counter, although it is the parent.
    if (label === "well site (9/9 left)" && gd.get(1096)?.numUses === 9) return search(gd, "Well Site");
    return {kind: "none", query: topic};
  }
  const direct = search(gd, topic);
  if (direct.kind !== "none") return direct;
  if (words && words !== normFull(topic)) {
    const alias = search(gd, words);
    if (alias.kind !== "none") return alias;
  }
  const requested = catalogTerms(words);
  if (!requested.length) return direct;
  const matches = new Map<string, number>();
  for (const o of gd.objects.values()) {
    if (o.parent || o.person || gd.isPlaceholder(o.id) || isOutcomeSet(o.id)) continue;
    const name = gd.name(o.id);
    const parts = catalogTerms(name);
    if (requested.every((w) => parts.includes(w))) matches.set(name, parts.length);
  }
  if (!matches.size) {
    const names = processTitles(gd, words);
    if (!names.length) return direct;
    return names.length <= 6 ? { kind: "several", query: topic, names }
      : { kind: "tooMany", query: topic, names: names.slice(0, 6), count: names.length };
  }
  const best = Math.min(...matches.values());
  const names = [...matches].filter(([, size]) => size === best).map(([name]) => name).sort();
  // A single generic word may fit only part of an unrelated item ("sparks" -> Spark Terminal).
  // Offer the full name for confirmation instead of presenting that item's recipe as the answer.
  if (names.length === 1 && best === requested.length) return search(gd, names[0]);
  return names.length <= 6 ? { kind: "several", query: topic, names } : { kind: "tooMany", query: topic, names: names.slice(0, 6), count: names.length };
}

/** One insertion, deletion, substitution or adjacent transposition in a catalog word. */
function nearSpelling(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
  if (a.length > b.length) return nearSpelling(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  return i < a.length && (a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)));
}

// Alternate words describe a class of items. Only the catalog supplies names to display.
const relatedTerms = new Map<string, string[]>([
  ["pot", ["crock", "bowl"]], ["vessel", ["crock", "bowl", "bucket"]],
  ["farm", ["planted", "tilled", "sprout"]],
  ["meat", ["rabbit", "goose", "turkey", "mutton", "pork", "beef"]],
]);

/** Alternatives for a missing or overly broad title. A suggestion never selects a recipe. */
function nearbyRecipes(gd: GameData, words: string, ambiguous: boolean): string[] {
  const terms = catalogTerms(words).map(t => /^(?:farming|agriculture|farmland)$/.test(t) ? "farm" : t);
  if (!terms.length || terms.length > 3 || terms.some(w => !/^[a-z]{3,}$/.test(w))) return [];
  // A finished item need not be named after its ingredient. Reuse the verified
  // process search for past participles, e.g. "cooked" as well as "cook".
  const activity = words.replace(/^(?:fry|frying|fried|boil(?:ed|ing)?|grill(?:ed|ing)?) /, "cook ").replace(/^([a-z]{3,})ed /, "$1 ");
  const products = new Set(activity !== words ? processTitles(gd, activity) : []);
  // Standalone activities can refer to a family of products (cook, cooking → cooked).
  const noun = terms.length === 1 ? terms[0] : "";
  const stem = noun.replace(/(?:ing|e)$/, "");
  const participle = stem.length >= 3 ? stem + "ed" : "";
  const modifier = /^(?:small|large|simple|basic|little|big|plain)$/;
  const spellingLimit = terms.length === 1 && terms[0].length >= 5 ? 2 : terms.length;
  const candidates = new Map<string, { rank: number; depth: number }>();
  for (const o of gd.objects.values()) {
    if (o.parent || o.person || gd.isPlaceholder(o.id) || isOutcomeSet(o.id)) continue;
    const depth = gd.depth(o.id);
    if (!Number.isFinite(depth) || depth === 0) continue;
    const name = gd.name(o.id);
    const parts = catalogTerms(name);
    const missing = terms.filter(term => !parts.includes(term));
    let rank: number;
    if (products.has(name)) rank = 0;
    else if (participle && parts.includes(participle)) rank = Math.max(0, parts.length - 2);
    else if (noun && parts.includes(noun)) rank = parts.at(-1) === noun ? 0 : 1 + Math.max(0, parts.length - 2);
    else if (missing.length !== 1) continue;
    else if (relatedTerms.get(missing[0])?.some(t => parts.includes(t)) &&
        (missing[0] !== "meat" || gd.isFood(o.id) || parts.includes("cooked"))) rank = 1 + Math.max(0, parts.length - 3);
    else if (!ambiguous && parts.length <= spellingLimit &&
        parts.some(part => !terms.includes(part) && nearSpelling(missing[0], part))) rank = 2;
    else if (terms.length > 1 && modifier.test(missing[0]) && parts.length <= terms.length + 1) rank = 3 + parts.length;
    else continue;
    if (depth < (candidates.get(name)?.depth ?? Infinity)) candidates.set(name, { rank, depth });
  }
  const ordered = [...candidates].sort(([a, x], [b, y]) => x.rank - y.rank ||
    x.depth - y.depth || a.length - b.length || a.localeCompare(b));
  // One extra to know whether the list was shortened.
  return verifiedTitles(gd, ordered.map(([name]) => name), 5);
}

/** A wild object's shortest recipe has no steps. Check the actual tile changes
 * from a tilled row before naming a second source for the very same object. */
function grownTitles(gd: GameData, goal: number): string[] {
  const row = gd.idByName("Deep Tilled Row");
  if (row == null) return [];
  const paths = new Map<number, string[]>([[row, []]]);
  for (const [tile, titles] of paths) {
    for (const t of gd.usesAsTarget(tile)) {
      const next = t.newTarget;
      if (paths.has(next) || !gd.isPermanent(next) || gd.get(next)?.parent || gd.isPlaceholder(next)) continue;
      if (t.actor < -1 || gd.transition(t.actor, tile) !== t) continue;
      if (t.actor > 0 && (gd.get(t.actor)?.parent || gd.isPlaceholder(t.actor) || !Number.isFinite(gd.depth(t.actor)))) continue;
      if (next === goal) return verifiedTitles(gd, titles, 2);
      const name = gd.name(next);
      paths.set(next, /^Dry /.test(name) ? [name] : /^Wet /.test(name) ? [...titles, name] : titles);
    }
  }
  return [];
}

// A wild plant may have a different edible title. Cross-reference it when
// a reusable tool uncovers food that is then picked by hand. Only the
// explicitly requested plant entry carries this reference.
function harvestTitle(gd: GameData, plant: number): string | undefined {
  if (!gd.isPermanent(plant) || handFood(gd, plant)) return;
  for (const t of gd.usesAsTarget(plant)) {
    if (t.actor <= 0 || t.newActor !== t.actor || t.newTarget <= 0 ||
        gd.get(t.actor)?.parent || gd.isPlaceholder(t.actor) || !Number.isFinite(gd.depth(t.actor)) ||
        gd.transition(t.actor, plant) !== t) continue;
    const food = handFood(gd, t.newTarget);
    if (!food) continue;
    const title = gd.name(food);
    if (title !== gd.name(plant) && verifiedTitles(gd, [title], 1).length) return title;
  }
}

function lifetimeText(seconds: number, clock: TurnClock) {
  const turns = turnsFor(seconds, clock);
  if (turns < 1) return "less than one turn";
  return "about " + turnsN(Math.round(turns * 10) / 10);
}

// Extra harvests and state changes belong to the requested title, outside the saved recipe.
function lookupNote(c: ViewCtx, id: number): string {
  const { gd } = c;
  const after = (state: number) => {
    const seconds = gd.transition(-1, state)?.autoDecaySeconds;
    return c.traceDecayInfo && seconds && seconds > 0 ? ` after ${lifetimeText(seconds, c.clock)}` : "";
  };
  const becomes = (actor: number, target: number, result: number) => gd.transition(actor, target)?.newTarget === result;
  const name = gd.name(id);
  if (name === "Hog Cut" || name === "Bite Wound" || name === "Snake Bite") {
    const pad = gd.idByName("Sterile Wool Pad"), clean = gd.idByName("Clean " + name);
    if (pad && clean && becomes(pad, id, clean)) return `Ask another player to use a Sterile Wool Pad on the injured person (use_on_person). This leaves a ${gd.name(clean)}.`;
  }
  if (name === "Clean Snake Bite" && becomes(1374, id, 0))
    return "Another player can treat this cleaned bite with an Antivenom Knife (use_on_person).";
  if (name === "Clean Hog Cut" || name === "Clean Bite Wound") {
    const thread = gd.idByName("Needle and Thread");
    if (thread && becomes(thread, id, 0)) return "Another player can close this wound with Needle and Thread (use_on_person).";
  }
  if (name === "Arrow Wound" && becomes(0, id, 1365))
    return "Another player can remove the arrow with bare hands (use_on_person). The Embedded Arrowhead Wound still needs treatment.";
  if (name === "Snare" || /^Rabbit (?:Family )?Hole(?: \(.*\))?$/.test(name) || name.endsWith("Hole (unbaited)")) {
    const snare = gd.idByName("Snare"), bait = gd.idByName("Flat Rock with Rabbit Bait");
    if (snare && bait && [164, 165, 166, 173, 193, 194].every(hole => {
      const trap = gd.transition(snare, hole)?.newTarget;
      return trap && !gd.transition(-1, trap) && gd.transition(bait, trap);
    })) return "Set a Snare while the rabbit is peeking, emerging or out. Wait if the hole is regrowing or the rabbit is hiding. An unbaited snare catches nothing. Use Flat Rock with Rabbit Bait on it.";
  }
  if ((name === "Goose Feather" || name.startsWith("Canada Goose Pond")) &&
      becomes(-2, 141, 143) && gd.transition(0, 143)?.newActor === 144 && becomes(-1, 142, 141)) {
    const egg = id === 1261 ? "First take the egg with bare hands. " : "";
    return `${egg}Use bare hands on a plain Canada Goose Pond to bring out the goose. Use bare hands again while the feather is available. Once taken, wait for the swimming goose to leave${after(142)}. You can still draw water.`;
  }
  if (/^(?:Empty|Watered) Wild Gooseberry Bush$/.test(name) && becomes(382, 279, 3946) && becomes(-1, 3946, 30)) {
    const natural = becomes(-1, 279, 30) ? ` It can also regrow on its own${after(279)}.` : "";
    return `Use a Bowl of Water on an Empty Wild Gooseberry Bush. The watered bush regrows${after(3946)}.${natural}`;
  }
  if ((name.endsWith("Domestic Gooseberry Bush") || name === "Dying Gooseberry Bush") &&
      becomes(-1, 1135, 392) && becomes(1137, 392, 393) && becomes(1137, 389, 393) &&
      becomes(382, 393, 1134) && becomes(-1, 1134, 391)) {
    return `Wait for an Empty Domestic Gooseberry Bush to become languishing${after(1135)}. Use a Bowl of Soil on the languishing or dying bush, then a Bowl of Water on the dry bush. The vigorous bush regrows${after(1134)}.`;
  }
  if (["Carrot", "Carrot Seed Head", "Carrot Row", "Seeding Carrots"].includes(name) &&
      becomes(-1, 400, 401) && gd.transition(0, 401)?.newActor === 395)
    return `For seeds, leave carrots in the Carrot Row. It becomes Seeding Carrots${after(400)}. Pick Carrot Seed Heads with bare hands, up to ${gd.get(401)!.numUses} from an untouched row. Picking the last carrot leaves no seeds.`;
  if (["Dry Bean Pod", "Green Bean Plants", "Dry Bean Plants", "Bowl of Green Beans"].includes(name) &&
      becomes(-1, 1173, 1172) && gd.transition(0, 1172)?.newActor === 1160 && becomes(235, 1173, 848))
    return `Use a Clay Bowl on Green Bean Plants for food, or leave them to become Dry Bean Plants${after(1173)}. Pick up to ${gd.get(1172)!.numUses} Dry Bean Pods with bare hands for planting.`;
  return "";
}

function plantingExamples(gd: GameData, both: boolean): string {
  const choices = nearbyRecipes(gd, "planting", false).slice(0, both ? 2 : 3);
  const parts = choices.length ? [`Planting examples include ${new Intl.ListFormat("en").format(choices)}.`] : [];
  if (both) {
    const plants = search(gd, "plant");
    const wild = plants.kind === "several" ? plants.names.filter(n => {
      const id = gd.idByName(n);
      return id != null && gd.depth(id) === 0 && !gd.isFood(id) && gd.name(id) === n;
    }).slice(0, 2) : [];
    if (wild.length) parts.push(`Wild plants include ${wild.join(" and ")}.`);
  }
  return parts.join(" ");
}

/**
 * What she knows about one topic: a person (who they are and where she last saw them), a kind of place ("water",
 * "food", "warmth"), or a thing (how it is made, by the game's hint search; her notes about it; where she has seen the
 * parts). `age`: her age now, kept with a first look-up. Never a guess: a topic that fits nothing says so.
 */
export function recallTopic(topic: string, c: RecallCtx, age: number, keepRecipe?: (title: string, steps: string[], markedFood?: boolean) => boolean): string {
  const w = c.w, me = w.self!;
  const pos = w.posOf(me);
  const t = unlabelItem(topic.trim()).replace(/^(Threshed Wheat) \(straw (?:attached|removed)\)$/i, "$1");
  const labels = (names: string[]) => names.map(name => foodTitle(c.gd, name)).join(", ");
  const words = normFull(t).split(" ").filter((x) => x.length > 2);
  const about = (text: string) => {
    const n = ` ${normFull(text)} `;
    return words.length > 0 && words.every((x) => n.includes(` ${x} `) || n.includes(` ${single(x)} `) || n.includes(` ${x}s `));
  };
  const notes = noteLines(c.kept, about);
  const notesPart = notes.length ? `Your notes: ${notes.join(" ")}` : null;
  const L: string[] = [];
  // a person
  const key = normFull(t).replace(/^(my|your) /, "");
  const myName = me.name ?? w.names.get(me.id) ?? null;
  if (myName && (normFull(myName) === key || normFull(myName).split(" ")[0] === key) || key === "me" || key === "myself") {
    return [identityText(c), c.goal ? `Your goal: ${c.goal}` : "You have no goal yet.", ...(c.learned.length ? [`What you have learned:\n${c.learned.map((x) => `- ${x}`).join("\n")}`] : [])].join("\n");
  }
  const mother = /^(mother|mom|mum|mama)$/.test(key) ? me.ancestors[0] ?? null : null;
  const inView = peopleAround(c);
  /** how well a name answers the topic: 2 = the name (with or without the family name), 1 = its first word */
  const fits = (name: string | null | undefined): number => {
    if (!name) return 0;
    const n = normFull(name), parts = n.split(" ");
    if (n === key || (parts.length > 1 && parts.slice(0, -1).join(" ") === key)) return 2;
    return parts[0] === key ? 1 : 0;
  };
  const flowerKey = key.replace(/^(the )?(woman|man|girl|boy|baby|one) with (the|a|an) /, "");
  const known = new Map<number, number>();
  for (const p of w.players.values()) {
    if (p.id === me.id) continue;
    const f = c.flowerOf?.(p.id);
    const level = p.id === mother || (f && normFull(f) === flowerKey) ? 2 : fits(c.pv.knownName(p));
    if (level) known.set(p.id, level);
  }
  for (const [id, seen] of Object.entries(c.people)) {
    const level = Number(id) === mother ? 2 : fits(seen.name);
    if (level && !known.has(Number(id))) known.set(Number(id), level);
  }
  if (mother != null && !known.size) known.set(mother, 2);
  const best = Math.max(0, ...known.values());
  const ids = [...known].filter(([, level]) => level === best).map(([id]) => id);
  if (ids.length) {
    for (const id of ids.slice(0, 4)) {
      const live = w.players.get(id);
      if (live && inView.includes(live)) {
        L.push(personText(c, live));
        continue;
      }
      const seen = c.people[String(id)] ?? w.lastInView.get(id);
      const lin = live ?? w.lineage.get(id);
      const rel = lin ? relationWord(w, { id, ancestors: lin.ancestors, eveId: lin.eveId, female: live?.female ?? null }, live ? w.currentAge(live) : 20) : id === mother ? "your mother" : null;
      const name = (live ? c.pv.knownName(live) : c.people[String(id)]?.name) ?? null;
      const who = name ? `${familyShort(c, name)}${rel ? ` (${rel})` : ""}` : cap(rel ?? "that person");
      L.push(seen ? `${who} is not in view. You last saw ${live?.female === false ? "him" : live?.female ? "her" : "them"} ${placeWhere(pos, [seen.x, seen.y])}.` : `${who} is not in view, and you have not seen where they went.`);
    }
    if (ids.length > 4) L.push(`And ${ids.length - 4} more people by that name.`);
    if (notesPart) L.push(notesPart);
    return L.join("\n");
  }
  // A person may mean where to find a fire or how to make one. Preserve remembered places and show its catalog recipe.
  const where = /^(?:where (?:is|are|to find|can i find|do i find)|find|location of|nearest|closest) (?:an? |the )?(.+?)\??$/.exec(t.toLowerCase().trim());
  const dress = /^(?:how (?:do i|can i|to) )?(wear|put on|take off|remove|undress)(?: (?:my |a |the )?(.+))?$/.exec(key);
  const garment = dress?.[2] ? c.gd.idByName(single(dress[2])) : null;
  if (TRACE_CLOTHING && c.traceRecipeOnly && dress && (dress[2]
    ? /^(?:clothes|clothing|garments?|shoes?|hat|coat|skirt|backpack)$/.test(dress[2]) ||
      (garment != null && /^[hbtsp]$/.test(c.gd.get(garment)?.clothing ?? ""))
    : /^(?:wear|undress)$/.test(dress[1]))) {
    const help = "Hold one garment and call wear to put it on. To take it off, empty your hands and call undress with its slot number.";
    return [age < 3 ? "From age 3 you can dress yourself. " + help : help, ...(notesPart ? [notesPart] : [])].join("\n");
  }
  const placeKey = where ? normFull(where[1]) : key;
  const wordsForRecipe = recipeWords(c.gd, t);
  const fireLocation = /^(?:fire|fires|campfire|campfires|camp fire)$/.test(placeKey);
  const placeWord = [placeKey, single(placeKey)].find((word) => Object.hasOwn(KIND_WORDS, word));
  const kind = fireLocation ? "warmth" : placeWord ? KIND_WORDS[placeWord] : undefined;
  if (kind) {
    const k = PLACE_KINDS[kind];
    const found: Place[] = [];
    for (const [name, p] of Object.entries(c.places)) if (k.test(c.gd, p.id)) {
      const place = nearestPlace(name, p, pos, c.gameS, c);
      if (place && !found.some(other => other.at[0] === place.at[0] && other.at[1] === place.at[1])) found.push(place);
    }
    found.sort((x, y) => comparePlaces(pos, x, y));
    const near = found.slice(0, 6);
    if (c.traceRecipeOnly && kind === "food") {
      L.push(near.length ? `Past sightings of food you can pick by hand: ${near.map((f) => `${shownName(foodTitle(c.gd, f.name))} ${placeWhere(pos, f.at)}${f.stale ? " (may be gone)" : ""}`).join(". ")}.` : "You know of no remaining food you can pick by hand.");
      if (!where) {
        const names = verifiedTitles(c.gd, ["Gooseberry", "Wild Onion", "Wild Carrot", "Burdock Root"], 4);
        if (names.length) L.push(`Food recipes in the book: ${labels(names)}.`);
      }
    } else L.push(near.length ? `${k.label} you have seen: ${near.map((f) => `${shownName(foodTitle(c.gd, f.name))} ${placeWhere(pos, f.at)}${f.stale ? " (may be gone)" : ""}`).join(". ")}.` : `You have not seen any ${kind === "warmth" ? "fire or other warmth" : kind} yet. The world goes on past what you have seen.`);
    if (c.traceRecipeOnly && !where && placeWord === "water") {
      const titles = verifiedTitles(c.gd, ["Bowl of Water", "Full Water Pouch", "Full Bucket of Water"], 3);
      if (titles.length) L.push(`Water recipes in the book: ${labels(titles)}.`);
    }
    if (c.traceRecipeOnly && !where && placeWord === "well") {
      const titles = verifiedTitles(c.gd, ["Well Site", "Ready Well Site", "Shallow Well", "Deep Well"], 4);
      if (titles.length) L.push(`Well recipes in the book: ${labels(titles)}.`);
    }
    if (!fireLocation || where) return [...L, ...(notesPart ? [notesPart] : [])].join("\n");
  }
  if (where) {
    const p = rememberedPlace(where[1], c.places, pos, c.gameS, c);
    const answer = p ? `${shownName(foodTitle(c.gd, p.name))}: you have seen one ${placeWhere(pos, p.at)}${p.stale ? " (may be gone)" : ""}.`
      : `You have no remembered location for "${where[1]}".`;
    return [answer, ...(notesPart ? [notesPart] : [])].join("\n");
  }
  if (t.startsWith("@")) return notesPart ?? "There is no such item in the book.";
  const named = c.gd.idByName(t);
  if (named && isOutcomeSet(named)) {
    const changes = c.gd.usesAsActor(-1).filter(edge => edge.newTarget === named).flatMap(edge => {
      const outcome = outcomeText(c.gd, edge);
      return outcome ? [`${c.gd.name(edge.target)} has a ${outcome}.`] : [];
    });
    return [...changes, ...(notesPart ? [notesPart] : [])].join("\n") || "There is no such item in the book.";
  }
  if (c.traceRecipeOnly && c.traceDecayInfo) {
    const timing = /^how long does (?:an? |the )?(.+) last$/.exec(key)?.[1] ?? /^(.+) (?:timer|duration|lifetime)$/.exec(key)?.[1];
    const id = timing ? c.gd.idByName(timing) : null;
    const decay = id && timedDecay(c.gd, id);
    if (id && decay) {
      const outcome = outcomeText(c.gd, decay);
      const change = outcome ? "has a " + outcome : decay.newTarget > 0 ? `becomes ${foodLabel(c.gd, decay.newTarget)}` : "disappears";
      return [`${foodLabel(c.gd, id)} ${change} ${lifetimeText(decay.autoDecaySeconds, c.clock)} after it appears.`, ...(notesPart ? [notesPart] : [])].join("\n");
    }
  }
  // a thing
  const clothingTopic = wordsForRecipe.replace(/^(?:warm|simple|basic) /, "");
  const slots = Object.hasOwn(clothingSlots, clothingTopic) ? clothingSlots[clothingTopic] : "";
  const garments = slots ? clothingExamples(c.gd, slots) : [];
  if (garments.length) L.push(`Things you can wear include ${garments.join(", ")}. Recall a name for its recipe.`);
  const canSuggest = c.traceRecipeOnly && !garments.length && !/^(?:my|your|our) /i.test(t);
  // A broad category takes precedence over partial titles ("Wick Housing") and spelling guesses ("Horse").
  const shelter = canSuggest && shelterTopic(wordsForRecipe) && named == null && c.gd.idByName(wordsForRecipe) == null;
  // A leading activity verb is distinct from a full title such as "Growing Squash Plant".
  // Parenthesized stage qualifiers, e.g. Wild Carrot (plant), exist only on displayed titles.
  const exact = t.includes("(") || named != null ||
    (c.gd.idByName(wordsForRecipe) != null && (wordsForRecipe.startsWith("light ") || !/^(?:how .+ )?light(?:ing)? /.test(normFull(t))));
  const husbandry = !exact && /\b(?:sheep|lambs?|mouflon)\b/.test(wordsForRecipe)
    && /\b(?:breed|breeding|raise|raising|tame|taming|domesticate|feed|feeding|food|care|farming)\b/.test(wordsForRecipe);
  const subjects = canSuggest && !exact && !shelter && !husbandry ? subjectTitles(c.gd, t, wordsForRecipe) : [];
  // Family and care terms refer to people or actions. Do not send e.g. "mother" to a grave.
  const nonItem = husbandry || c.traceRecipeOnly && !exact && /^(?:baby|babies|child|children|mother|infant|newborn|starving|hungry|hunger|nurse|nursing|breastfeed|breastfeeding|childcare|feed (?:a )?(?:baby|child)|baby care|baby food|baby feeding|drink|drinking water|drink water|thirst|hydration)$/.test(wordsForRecipe);
  const activityWords = wordsForRecipe.replace(/^(.+) (?:farm|farming|field|bed)$/, "plant $1")
    .replace(/^(?:sow|sowing)(?= |$)/, "plant").replace(/\b(?:berries|berry bush|berry)\b/, "gooseberry").replace(/\bmaize\b/, "corn");
  const planting = canSuggest && !subjects.length && /^(?:how (?:can i |do i |to ))?(?:(?:plant|planting|grow|growing)(?: (.+))?|crops?)$/.exec(activityWords);
  const activity = planting && !exact;
  const r: SearchResult = shelter || activity || subjects.length || nonItem ? { kind: "none", query: t }
    : garments.length ? search(c.gd, garments[0]) : recipeSearch(c.gd, t, wordsForRecipe);
  // Client search can reduce a category to one shallowest match. Before pinning a
  // long page, ask for a title if there are multiple genuine options. Keep exact
  // names, aliases, short answers and unambiguous results on their usual path.
  const broad = canSuggest && !exact && r.kind === "steps" && r.steps.length > RECALL_STEPS &&
    /^[a-z]{3,}$/i.test(wordsForRecipe) &&
    !r.goals.some(id => single(normFull(c.gd.name(id))) === single(normFull(wordsForRecipe)));
  const place = r.kind === "none" ? rememberedPlace(t, c.places, pos, c.gameS, c) : null;
  if (activity) {
    if (!place || nameMatch(t, place.name) !== 2) {
      const crop = planting[1];
      if (!crop || /^(?:a |the )?crops?$/.test(crop)) {
        const examples = plantingExamples(c.gd, wordsForRecipe === "plant");
        if (examples) L.push(examples);
      } else {
        // A bowl or water is used in planting but is not itself a crop.
        const subject = crop.replace(/\btomatoes\b/g, "tomato").replace(/\bpotato\b/g, "potatoes");
        const terms = catalogTerms(subject).filter(w => !["dry", "wet", "planted"].includes(w));
        const matches = processTitles(c.gd, "plant " + subject).filter(name => terms.some(w => catalogTerms(name).includes(w)));
        const names = verifiedTitles(c.gd, matches, 7);
        if (names.length) L.push(names.length > 6 ? `Too many things match "${t}". For example: ${labels(names.slice(0, 6))}.`
          : `"${t}" could be: ${labels(names)}. Recall one by its full name.`);
      }
    }
  } else if (shelter && !place) {
    const parts = shelterExamples(c.gd);
    if (parts.length) return [`Shelter parts: ${parts.join(", ")}.`, ...(notesPart ? [notesPart] : [])].join("\n");
  } else if (canSuggest && !nonItem && !exact &&
      // Seeing a Canada Goose Pond should not erase the book results for "goose".
      // Include a partial sighting below the list. Exact memories retain priority.
      (!place || (subjects.length && nameMatch(t, place.name) === 1)) && (r.kind === "none" || broad)) {
    const suggestions = subjects.length ? subjects : nearbyRecipes(c.gd, wordsForRecipe, !!broad);
    const label = subjects.some(name => {
      const id = c.gd.idByName(name.replace(/ \([^()]*\)$/, ""));
      return id != null && c.gd.depth(id) === 0;
    }) ? "titles" : "recipes";
    if (suggestions.length >= (broad ? 2 : 1)) {
      // Indexed subjects have a bounded list of verified titles. Fuzzy matches include one extra to signal truncation.
      const visible = subjects.length ? suggestions : suggestions.slice(0, 4);
      L.push(`No exact match for "${t}". Related ${label}: ${labels(visible)}${suggestions.length > visible.length ? ", and more" : ""}. Recall one by its full name.`);
      if (!place) return [...L, ...(notesPart ? [notesPart] : [])].join("\n");
    }
  }
  if (r.kind === "none") {
    if (place) L.push(`${shownName(foodTitle(c.gd, place.name))}: you have seen one ${placeWhere(pos, place.at)}${place.stale ? " (may be gone)" : ""}.`);
    else if (!activity || !L.length) L.push(`You know nothing called "${t}": no person you have met, no kind of place, and no thing.`);
    if (notesPart) L.push(notesPart);
    return L.join("\n");
  }
  if (r.kind === "tooMany") return [`Too many things are called something like "${t}" (${r.count}). For example: ${labels(r.names)}. Recall one by its full name.`, ...(notesPart ? [notesPart] : [])].join("\n");
  if (r.kind === "several") {
    // The normal search matches titles ending in Bow and misses the loaded bow.
    const options = canSuggest && wordsForRecipe === "bow"
      ? [...new Set([...r.names, ...verifiedTitles(c.gd, ["Bow and Arrow"], 1)])] : r.names;
    return [`"${t}" could be: ${labels(options)}. Recall one by its full name.`, ...(notesPart ? [notesPart] : [])].join("\n");
  }
  const names = r.kind === "unmakeable" ? r.names : [...new Set(r.goals.map((id) => c.gd.name(id)))];
  const title = names.join(", ");
  const heading = labels(names);
  const recipe = r.kind === "steps" ? walkBack(c.gd, r.goals, "agent") : [];
  const held = names.some(n => c.held.includes(n));
  const first = c.lookups[normFull(r.query)] ??= Math.floor(age);
  const selected = r.kind === "steps" && keepRecipe && r.steps.length > 0 && names.length === 1 && !garments.length;
  if (held || !(c.traceRecipeOnly && selected)) L.push(held ? `${heading}. You have held one.` : `${heading}.`);
  if (r.kind === "unmakeable") L.push(c.traceRecipeOnly ? "The book has no complete recipe for this." : "It cannot be made from things found in the wild.");
  else {
    // Only looking up a specific, craftable thing changes the recipe she keeps open.
    let steps = c.traceRecipeOnly && foodMarksEnabled()
      ? renderSteps(c.gd, recipe, "agent", (id, name) => foodLabel(c.gd, id, name)).steps
      : r.steps;
    if (selected && repeatsIngredient(c.gd, recipe))
      steps = ["- Each step is shown once. You may need to repeat steps to replace used-up parts.", ...steps];
    if (selected && c.traceRecipeOnly && recipe.some(({ t }) => t.target === -1 && c.gd.groundUse(t.actor) === t))
      steps = ['- "On the ground" means use on an empty tile. Drop sets down the whole item.', ...steps];
    if (selected && !["Well Site", "Ready Well Site", "Loose Muddy Iron Vein", "Iron Ore"].includes(title)) steps = ['- In "A on B", A is what you hold or bare hands. B is the target. "You get" describes your hand. "It becomes" describes the target.', ...steps];
    // The default Basket path uses thread. Keep the equally valid reed-only
    // alternative on this page, never in unsolicited observations or other recipes.
    if (canSuggest && title === "Basket") {
      const bundle = c.gd.idByName("Reed Bundle");
      if (bundle && c.gd.transition(bundle, bundle)?.newTarget === r.goals[0])
        steps = [...steps, "- Alternative without thread: Reed Bundle on another Reed Bundle makes a Basket."];
    }
    const note = canSuggest && names.length === 1 ? lookupNote(c, r.goals[0]) : "";
    const alreadyKept = selected && keepRecipe(title, steps, !!c.traceRecipeOnly && title !== heading);
    if (!selected && steps.length > RECALL_STEPS + 2)
      steps = [`- First, ${steps.length - RECALL_STEPS} earlier steps make the parts. Recall a part by its name for how it is made.`, ...steps.slice(-RECALL_STEPS)];
    if (selected && c.traceRecipeOnly) L.push(`Your open recipe: ${heading}.\n${steps.join("\n")}`);
    else if (alreadyKept) L.push(`You are keeping the ${title} recipe open.\n${steps.join("\n")}`);
    else if (steps.length) {
      L.push(`How it is made${first < Math.floor(age) ? ` (you looked this up at ${first})` : ""}:\n${steps.map((l) => (l.startsWith("-") ? l : `- ${l}`)).join("\n")}`);
      if (selected) L.push('You will keep this recipe open. Look up another recipe to switch, or recall "clear recipe" to close it.');
    }
    else if (r.goals.some(id => c.gd.depth(id) === 0)) {
      const plant = canSuggest && r.goals.length === 1 ? r.goals[0] : undefined;
      const other = plant == null ? [] : grownTitles(c.gd, plant);
      const food = plant == null ? undefined : harvestTitle(c.gd, plant);
      L.push("It is found in the wild." + (other.length ? ` Also grown (${labels(other)}).` : "") +
        (food ? ` See also ${foodTitle(c.gd, food)}.` : ""));
    } else if (title === "Shot Turkey (no feathers)") {
      L.push("The arrow and all the feathers have been removed from this dead turkey.");
    } else if (!note) L.push("You do not know how it is made.");
    if (note) L.push(note);
    if (canSuggest && names.length === 1) {
      if (title === "Muddy Iron Vein") L.push(WELL_IRON_RULE);
      if (title === "Natural Spring") L.push("A Well Site starts here with Stones. The site stays at the spring.");
      const detail = plantNote(c.gd, r.goals[0]) || kitchenNote(c.gd, r.goals[0]);
      if (detail) L.push(detail);
    }
    if (canSuggest && bookReferences.has(title)) {
      const links = verifiedTitles(c.gd, bookReferences.get(title)!, 3);
      if (links.length) L.push(`See also ${labels(links)}.`);
    }
    if (c.traceDecayInfo && selected) {
      const times = recipeLifetimes(c, r.goals, recipe, r.steps);
      if (times) L.push(times);
    }
  }
  if (notesPart) L.push(notesPart);
  // where she has seen the thing itself and the wild parts of its recipe
  const parts = new Set<string>();
  for (const n of names) parts.add(n);
  for (const s of recipe) for (const id of [s.t.actor, s.t.target]) if (id > 0) parts.add(c.gd.name(id));
  if (canSuggest) {
    for (const [name, p] of Object.entries(c.places)) {
      const base = c.gd.base(p.id);
      if (base !== p.id && parts.has(c.gd.name(base))) parts.add(name);
    }
  }
  const locations: string[] = [];
  for (const n of parts) {
    const p = c.places[n];
    const nearest = p && nearestPlace(n, p, pos, c.gameS, c);
    if (!nearest) continue;
    const { at, stale } = nearest;
    locations.push(`${shownName(foodTitle(c.gd, nearest.name))} at (${at[0]}, ${at[1]})${stale ? " (may be gone)" : ""}`);
    if (locations.length >= 10) break;
  }
  if (locations.length) L.push(`Where you have seen ${r.kind === "steps" ? "the parts" : "one"}: ${locations.join(". ")}.`);
  return L.join("\n");
}

// --- what is kept with the life beside the conversation

/** What the harness keeps for one life in trace mode: saved with the conversation, restored after a restart. */
export interface TraceMemory {
  /** Old saves lack this flag. Mark the change on the first answered observation. */
  correctedWellBook?: true;
  /** notices already delivered (their keys): each is told once */
  told: string[];
  /** what she was told when it happened, kept apart from the notes she chose to save; recall returns both */
  learned: { key: string; text: string }[];
  places: Places;
  people: PeopleSeen;
  /** names of things she has held */
  held: string[];
  /** recall topics about things: the age at which she first looked each up */
  lookups: Record<string, number>;
  /** what was in view at her last message (viewKeys); null = nothing to compare with yet */
  view: string[] | null;
  /** the kinds of thing she has been told of in this window (a look, or "Now in view"): not told as new again */
  kinds: string[];
  /** her whole years, food capacity and heat band (-1 cold, 0, 1 hot) at her last message; null = not seen yet */
  age: number | null;
  cap: number | null;
  heat: number | null;
  /** live births she has been told of so far */
  births: number;
  /** the ids of her children she knows of: a child in this list is never told as a birth again (after a restart or a
   *  reconnect the game shows her every living child anew). null = not looked yet: her first message notes the children
   *  she has then without telling them as births */
  kids: number[] | null;
  /** the length of speech (letters) she was last told she will remember; null = not told yet */
  speech: number | null;
  /** her food at her last message (a baby is told it is hungry each time its food drops); null = not seen yet */
  food: number | null;
  /** Last observed carrier, child and their feeding capabilities; null when on the ground. */
  nursing: string | null;
  /** what she has been told about hungry babies (babyLines) */
  cry: Record<string, number>;
  ground: Record<string, number>;
}

export const emptyMemory = (): TraceMemory => ({ told: [], learned: [], places: {}, people: {}, held: [], lookups: {}, view: null, kinds: [], age: null, cap: null, heat: null, births: 0, kids: null, speech: null, food: null, nursing: null, cry: {}, ground: {} });

/** a saved memory read back (anything missing or of the wrong shape starts empty) */
export function readMemory(v: unknown): TraceMemory {
  const m = emptyMemory();
  if (!v || typeof v !== "object") return m;
  const o = v as Record<string, unknown>;
  if (o.correctedWellBook === true) m.correctedWellBook = true;
  if (Array.isArray(o.told)) m.told = o.told.filter((x): x is string => typeof x === "string");
  if (Array.isArray(o.learned)) m.learned = o.learned.filter((x): x is { key: string; text: string } => !!x && typeof (x as any).key === "string" && typeof (x as any).text === "string");
  if (o.places && typeof o.places === "object") m.places = o.places as Places;
  if (o.people && typeof o.people === "object") m.people = o.people as PeopleSeen;
  if (Array.isArray(o.held)) m.held = o.held.filter((x): x is string => typeof x === "string");
  if (o.lookups && typeof o.lookups === "object") m.lookups = o.lookups as Record<string, number>;
  if (Array.isArray(o.view)) m.view = o.view.filter((x): x is string => typeof x === "string");
  if (Array.isArray(o.kinds)) m.kinds = o.kinds.filter((x): x is string => typeof x === "string");
  for (const k of ["age", "cap", "heat", "food"] as const) if (typeof o[k] === "number") m[k] = o[k] as number;
  for (const k of ["cry", "ground"] as const) if (o[k] && typeof o[k] === "object") m[k] = Object.fromEntries(Object.entries(o[k] as object).filter(([, v]) => typeof v === "number")) as Record<string, number>;
  if (typeof o.births === "number") m.births = o.births;
  if (typeof o.nursing === "string") m.nursing = o.nursing;
  if (typeof o.speech === "number") m.speech = o.speech;
  if (m.age != null && fullSpeechAt(m.age)) retireEarlySpeech(m);
  if (Array.isArray(o.kids)) m.kids = o.kids.filter((x): x is number => typeof x === "number");
  return m;
}

/** Drop obsolete automatic rules at the fifth birthday, never a player's own notes or past receipts. */
function retireEarlySpeech(mem: TraceMemory): void {
  const obsolete = (key: string) => key === "numbers" || key === "coordinates";
  mem.learned = mem.learned.filter(({ key, text }) => !obsolete(key) && (key !== "speech" || text === FULL_SPEECH_RULE))
    .map(item => item.key === `age:${FULL_SPEECH_AGE}` ? { ...item, text: FULL_SPEECH_BIRTHDAY } : item);
  mem.told = mem.told.filter(key => !obsolete(key));
  if (mem.speech !== FULL_SPEECH_LIMIT) mem.speech = null;
}

export interface Notice {
  /** told once per key; "" = may be told again (birthdays, capacity) */
  key: string;
  text: string;
  /** kept for recall under this key (a later notice with the same key replaces it); absent = not kept */
  learn?: string;
}

/** Describe portable weapons once per type, never based on nearby people or animals.
 * Keep the shared speech rule separate so switching tools doesn't repeat it. */
function weaponNotice(gd: GameData, held: number): Notice | null {
  const id = gd.base(held), item = gd.get(id);
  if (!item || item.deadlyDistance <= 0 || /\+noWait/i.test(item.name)) return null;
  const name = gd.name(id);
  const targets = (names: string[]) => new Intl.ListFormat("en", { type: "disjunction" }).format(
    names.filter(title => {
      const other = gd.idByName(title);
      return other != null && gd.transition(id, other) != null;
    }));
  const parts = [`You hold a weapon (${name}).`];
  if (name === "Bow and Arrow") {
    const animals = targets(["Wolf", "Wild Boar", "Grizzly Bear", "Bison", "Mouflon", "Turkey", "Canada Goose Pond", "Pit Bull"]);
    if (animals) parts.push(`For hunting, the use action works on ${animals} from up to ${item.useDistance} tiles away with a clear shot. Some animals survive a hit.`);
  } else if (name === "Knife") {
    const animals = targets(["Rattle Snake", "Domestic Sheep", "Domestic Pig", "Domestic Mouflon"]);
    if (animals) parts.push(`At close range, the use action works on ${animals}. A knife also works on some carcasses.`);
  } else if (name === "War Sword") {
    parts.push("This sword only works against people from a family at war with yours.");
  } else if (name === "Bow and Arrow with Note") {
    parts.push("With the note attached, this bow cannot hunt animals.");
  }
  const reach = item.deadlyDistance;
  parts.push(`Reach against a person: ${reach} tile${reach === 1 ? "" : "s"}.`);
  const key = `weapon:${id}`;
  return { key, learn: key, text: parts.join(" ") };
}

export interface NoticeInput {
  /** the first message of a new life (not of a resumed one) */
  newLife: boolean;
  /** the reasons of the salient events since her last message */
  alerts: readonly string[];
  /** This observation gives current hunger advice, or the player is already full. */
  skipAdultHunger?: boolean;
  heard: readonly Heard[];
  /** was this heard line in a language she does not understand */
  foreign: (h: Heard) => boolean;
  /** founder surnames are assigned by the server (mtsAssignFounderSurnames) */
  assignedSurnames: boolean;
}

const heatBand = (heat: number) => (heat < 0.35 ? -1 : heat > 0.65 ? 1 : 0);
const BIRTH_ALERT = /^you gave birth to /;
/** the food alerts of agent/salience.ts bodyEvents (fired each time food crosses a band downward) */
const FOOD_ALERT = /^(your food fell to half|your food fell to a quarter|you are STARVING) \((-?\d+)\/(\d+)\)$/;

/**
 * The notices due with this message (docs/trace-format.md section 4), from what changed since her last one. Nothing is
 * marked as told here: the caller does that (tellNotices) once the model has answered the message.
 */
export function noticesDue(c: ViewCtx, mem: TraceMemory, i: NoticeInput): { notices: Notice[]; skip: RegExp | null; age: number; cap: number; heat: number; births: number; kids: number[]; food: number; nursing: string | null } {
  const w = c.w, me = w.self!;
  const out: Notice[] = [];
  const told = (k: string) => mem.told.includes(k);
  // A previously consulted page could already be closed. Only readers of
  // the affected recipes get the erratum. Never infer a goal from the map.
  if (c.traceRecipeOnly && !i.newLife && !mem.correctedWellBook && mem.age != null) {
    const saw = (topic: string) => Object.hasOwn(mem.lookups, topic);
    if (saw("iron ore") || saw("loose muddy iron vein") || (saw("ready well site") && saw("muddy iron vein"))) {
      out.push({ key: "", text: "Recipe correction for Iron Ore: The Ready Well Site cannot be carried. It takes 10 Stones added one at a time to a Natural Spring. " + WELL_IRON_RULE });
    }
  }
  const years = w.currentAge(me);
  // Do not round a four-year-old into the native five-year speech boundary.
  const age = !fullSpeechAt(years) && fullSpeechAt(years + 1e-9) ? Math.floor(years) : Math.floor(years + 1e-9);
  const fam = w.familySurname(me);
  const family = fam ? `${fam[0]}${fam.slice(1).toLowerCase()}` : null;
  if (i.newLife && !told("start")) {
    if (me.ancestors.length === 0) {
      const named = !!(me.name ?? w.names.get(me.id));
      if (!named) out.push({ key: "start", text: family && i.assignedSurnames ? NOTICE.founder(family) : NOTICE.founderNoSurname, learn: "start" });
    } else {
      const mother = w.players.get(me.ancestors[0]);
      const mName = mother ? c.pv.knownName(mother) ?? w.names.get(mother.id) ?? null : w.names.get(me.ancestors[0]) ?? null;
      out.push({ key: "start", text: NOTICE.born(mName ? mName.split(" ")[0] : null, family), learn: "start" });
    }
  }
  // A private note can conflict with the name the server eventually assigns.
  // Supersede the old naming instruction without editing the player's notes.
  if (me.ancestors.length === 0 && !told("founderName") && mem.learned.some(n => n.key === "start")) {
    const name = me.name ?? w.names.get(me.id);
    if (name) out.push({ key: "founderName", text: `Your name is ${name}.`, learn: "start" });
  }
  // Resume at the current age, without replaying a missed 55th birthday at 59.
  // An older build could have delivered its first warning at 59 under the age:55 key.
  const ageKey = age === 59 ? "age:59" : "age:55";
  const oldAgeNoticeDue = age >= 55 && age < 60 && !told(ageKey) &&
    !(age === 59 && mem.learned.some(n => n.key === "age:55" && n.text === NOTICE.birthday(59, !!me.female)));
  // birthdays since her last message
  if (mem.age != null) {
    for (let y = mem.age + 1; y <= age; y++) {
      if (y === 55 || y === 59 || (y === age && oldAgeNoticeDue)) continue;
      const special = y === 1 || y === 3 || (FULL_SPEECH && y === FULL_SPEECH_AGE) || y === 10 || ((y === 14 || y === 40) && !!me.female);
      out.push({ key: "", text: NOTICE.birthday(y, !!me.female), learn: special ? `age:${y}` : "age" });
    }
  }
  if (oldAgeNoticeDue) out.push({ key: ageKey, text: `You are now ${age}. ${OLD_AGE_NOTICE}`, learn: ageKey });
  const capNow = w.foodCapacity;
  if (mem.cap != null && mem.cap > 0 && capNow > 0 && capNow !== mem.cap) out.push({ key: "", text: NOTICE.capacity(capNow, mem.cap), learn: "cap" });
  const heat = heatBand(w.heat);
  const was = mem.heat ?? 0;
  if (heat !== was) {
    if (heat === -1 && !told("cold")) out.push({ key: "cold", text: NOTICE.cold, learn: "cold" });
    if (heat === 1 && !told("hot")) out.push({ key: "hot", text: NOTICE.hot, learn: "hot" });
    if (heat !== -1 && was === -1 && !told("noLongerCold")) out.push({ key: "noLongerCold", text: NOTICE.noLongerCold });
    if (heat !== 1 && was === 1 && !told("noLongerHot")) out.push({ key: "noLongerHot", text: NOTICE.noLongerHot });
  }
  // births, told from the world as it is now and never from the birth alert alone: after a restart or a reconnect the
  // alert comes again for every living child of hers (agent.ts checkWorld), and in one run a mother of a six-year-old
  // was told "You gave birth to a baby girl." A birth is told for a live baby of hers she does not know of yet; a baby
  // that was born and has died already is told as both
  let births = mem.births;
  const mine = [...w.players.values()].filter((p) => p.ancestors[0] === me.id).sort((a, b) => a.id - b.id);
  const lost = w.deaths.filter((d) => d.ancestors[0] === me.id);
  const kids = mem.kids ? [...mem.kids] : [...mine, ...lost].map((p) => p.id);
  if (mem.kids) {
    for (const p of mine) {
      if (kids.includes(p.id)) continue;
      kids.push(p.id);
      // an older child seen for the first time in this conversation is no birth
      if (w.currentAge(p) >= 3) continue;
      const first = births === 0 && !told("firstBirth");
      out.push(first ? { key: "firstBirth", text: NOTICE.firstBirth(p.female ?? null), learn: "firstBirth" } : { key: "", text: NOTICE.birth(p.female ?? null) });
      births++;
    }
    for (const d of lost) {
      if (kids.includes(d.id)) continue;
      kids.push(d.id);
      if (d.age < 3) out.push({ key: "", text: NOTICE.bornDead(d.female ?? null) });
    }
  }
  // The server assigns a name at age two. Give nearby people a chance after the first birthday.
  // Keep the original age threshold for this hint when speech develops at five.
  if (!told("nearbyNaming") && age >= 9 && sayLimit(age) >= "YOU ARE ANA".length) {
    const [x, y] = w.posOf(me);
    const eligible = [...w.players.values()].some(p => {
      if (p.id === me.id || !p.ancestors.length || p.name || w.names.get(p.id) || w.currentAge(p) < 1) return false;
      if (me.held.id !== 0) return me.held.id === -p.id;
      const [px, py] = w.posOf(p);
      return Math.hypot(px - x, py - y) <= 3.5;
    });
    if (eligible) out.push({ key: "nearbyNaming", text: 'Someone near you still has no name. Anyone can name an unnamed child by saying "YOU ARE" and a first name while holding them or standing close with empty arms.' });
  }
  // hunger: told when it happens, in words that say what to do (the closing line has only the number). The words are
  // of her food as it is now: she may have eaten since the alert (her own eat, or the reflex's meal), and then a lower
  // band, or none, is true
  const hungry = i.alerts.some((a) => FOOD_ALERT.test(a));
  const food = w.food, fcap = w.foodCapacity;
  if (w.currentAge(me) < 3) {
    // a baby cannot feed itself: told each time its food drops while a pick-up would feed it (2 or lower), and at the
    // start of its life; a baby with more food than that is not told to cry
    const dropped = mem.food == null ? i.newLife : food < mem.food;
    if (dropped && fcap > 0 && food <= BABY_FEEDING_LEVEL && !nurses(w, w.carrierOf(me))) out.push({ key: "", text: food <= 1 ? NOTICE.starving(food, fcap, true) : NOTICE.hungry(food, fcap, true) });
    // fed: said once, so a baby that was told to cry F knows it can stop
    if (mem.food != null && mem.food <= BABY_FEEDING_LEVEL && food > BABY_FEEDING_LEVEL) out.push({ key: "", text: NOTICE.babyFed(food, fcap) });
  } else if (hungry && fcap > 0 && !i.skipAdultHunger) {
    if (food <= 3) out.push({ key: "", text: NOTICE.starving(food, fcap, false) });
    else if (food <= Math.floor(fcap * 0.25)) out.push({ key: "", text: NOTICE.veryHungry(food, fcap, false) });
    else if (food <= Math.floor(fcap * 0.5)) out.push({ key: "", text: NOTICE.hungry(food, fcap, false) });
  }
  if (me.held.id < 0 && !told("carrying")) out.push({ key: "carrying", text: NOTICE.carrying(w.players.get(-me.held.id)?.female ?? null), learn: "carrying" });
  const care = nursingWhileHeld(c, mem.nursing);
  if (care.text) out.push({ key: "", text: care.text });
  if (me.held.id > 0) {
    const o = c.gd.get(me.held.id);
    const itemKey = "weapon:" + c.gd.base(me.held.id);
    const weapon = !told(itemKey) && weaponNotice(c.gd, me.held.id);
    if (weapon) {
      out.push(weapon);
      if (!told("weapon")) out.push({ key: "weapon", text: NOTICE.weapon, learn: "weapon" });
    }
    if (o?.writable && !told("writable")) out.push({ key: "writable", text: NOTICE.writable, learn: "writable" });
  }
  if (!told("foreign")) {
    const h = i.heard.find((x) => x.speakerId != null && x.speakerId !== me.id && !x.notice && i.foreign(x));
    if (h) out.push({ key: "foreign", text: NOTICE.foreign(w.players.get(h.speakerId!)?.female ?? null), learn: "foreign" });
  }
  // the birth alert is never told in its own words: the notice above is the telling, and where there is none there was no birth
  const skip = hungry ? new RegExp(`${BIRTH_ALERT.source}|${FOOD_ALERT.source}`) : BIRTH_ALERT;
  return { notices: out, skip, age, cap: capNow, heat, births, kids, food, nursing: care.state };
}

/** said after a notice that is kept for recall, so she knows it was saved for her; after the last of several */
export const REMEMBER_ONE = "You will remember this.";
export const REMEMBER_SEVERAL = "You will remember these.";
/** a result that carries a line kept for recall: the length of speech at her age (agent.ts record) */
const KEPT_RESULT = /(?:You can say about|Your words were cut off at) (\d+) (?:letters at a time at your age|characters)\.$/;

/** the length of speech the results of a message state (a say that was cut), or null */
export function speechLetters(results: readonly string[]): number | null {
  const n = results.map((t) => KEPT_RESULT.exec(t)).filter(Boolean).pop();
  return n ? Number(n[1]) : null;
}

/**
 * The results and the notices of one message as its lines, with the kept ones marked: one kept line ends with "You will
 * remember this."; of several only the last is marked, with "You will remember these." Lines that are not kept get nothing.
 * A cut say states the length of her speech every time; it counts as kept only when that length differs from the one
 * she was last told (`speechTold`): the first cut, and again each time the limit has grown.
 */
export function keptMarked(results: readonly string[], notices: readonly Notice[], speechTold: number | null = null): string[] {
  const lines = [...results.map((text) => ({ text, kept: KEPT_RESULT.test(text) && Number(KEPT_RESULT.exec(text)![1]) !== speechTold })), ...notices.map((n) => ({ text: n.text, kept: !!n.learn }))];
  const n = lines.filter((l) => l.kept).length;
  const last = lines.map((l) => l.kept).lastIndexOf(true);
  return lines.map((l, i) => (i === last ? `${l.text} ${n === 1 ? REMEMBER_ONE : REMEMBER_SEVERAL}` : l.text));
}

/** These notices were delivered: mark them told and keep the ones recall returns. */
export function tellNotices(mem: TraceMemory, notices: readonly Notice[]): void {
  mem.correctedWellBook = true;
  for (const n of notices) {
    if (n.key && !mem.told.includes(n.key)) mem.told.push(n.key);
    if (!n.learn) continue;
    // On milestone birthdays the capability has its own key. Retire the previous plain age as well.
    if (n.learn.startsWith("age:")) mem.learned = mem.learned.filter(l => l.key !== "age");
    if (FULL_SPEECH && n.learn === `age:${FULL_SPEECH_AGE}`) retireEarlySpeech(mem);
    const i = mem.learned.findIndex((l) => l.key === n.learn);
    if (i >= 0) mem.learned.splice(i, 1);
    mem.learned.push({ key: n.learn, text: n.text });
  }
}

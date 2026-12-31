import { VIEW_RADIUS } from "../config.ts";
import type { TraceMemory, ViewCtx } from "./traceview.ts";
import type { TraceRecipe } from "./trace.ts";

// The same separators used by stepLine. “Fire” in “Fire Bow Drill” doesn't
// put Fire in the index. Never reconstruct the unprinted part of a long book.
function namesRead(book?: TraceRecipe): Set<string> {
  const names = new Set<string>();
  for (const page of [book, book?.parent]) if (page) {
    names.add(page.title);
    for (const row of page.steps) {
      const parts = row.replace(/^- /, "").split(/ on (?:another )?| turns into | (?:disappears )?by itself|[:,] (?:it becomes |it leaves |you get |the )| is used up/);
      for (const part of parts) if (part) names.add(part);
    }
  }
  return names;
}

export function withSightings(text: string, places: string): string {
  return places ? text.replace(/(^|\n\n)(Hands: [^\n]*)$/, (_, gap, hands) => (gap ? "\n" : "") + places + "\n\n" + hands) : text;
}

/**
 * Retrieval over this person's ordinary place memory. No search, transitions
 * to follow, goals to pursue, missing ingredients or target selection.
 * Exclude sightings of temporary objects once they leave view. The caller
 * has already refreshed memory for visible tiles with notePlaces().
 */
export function recentPlaces(c: ViewCtx, mem: TraceMemory, book?: TraceRecipe, thinking = false): string {
  const { gd, w } = c;
  const me = w.self;
  if (!me || w.currentAge(me) < 3 || w.carrierOf(me) || me.held.id < 0 || gd.condition(me.held.id)) return "";
  const [x, y] = w.posOf(me);
  if (!thinking && !book) return "";
  const held = new Set(mem.held);
  const words = namesRead(book);
  const objects: { name: string; where: string; distance: number }[] = [];
  for (const [name, place] of Object.entries(mem.places)) {
    // Names are from the catalog, never player text. Include only items the
    // person has either handled or read about and actually seen in the world.
    const { id } = place;
    if (!gd.get(id) || gd.name(id) !== name || gd.isPerson(id) || gd.isPlaceholder(id) || gd.isOwnable(id) ||
        gd.condition(id) || !gd.madeOnly(id) || (!held.has(name) && !words.has(name))) continue;
    let closest = Infinity;
    let site = "";
    for (const [a, b] of place.at) {
      const distance = Math.max(Math.abs(x - a), Math.abs(y - b));
      if (distance >= closest || distance > (thinking ? 80 : 40)) continue;
      if (distance > VIEW_RADIUS && (gd.transition(-1, id) || place.until?.[String([a, b])] != null)) continue;
      closest = distance;
      site = `(${a}, ${b})`;
    }
    if (site) objects.push({ name, where: site, distance: closest });
  }
  const sorted = objects.sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name));
  const line = (visible: boolean, limit: number) => {
    const rows = sorted.filter(o => (o.distance <= VIEW_RADIUS) === visible).slice(0, limit);
    if (!rows.length) return "";
    return (visible ? "In sight: " : "Last seen (may have changed): ") + rows.map(o => o.name + " " + o.where).join(", ") + ".";
  };
  return [line(true, thinking ? 10 : 5), line(false, thinking ? 10 : 4)].filter(Boolean).join("\n");
}

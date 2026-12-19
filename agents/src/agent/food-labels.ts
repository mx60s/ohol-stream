import type { GameData } from "../game/gameData.ts";

export function foodMarksEnabled(): boolean {
  return process.env.OHOL_FOOD_MARKS === "1";
}

export const FOOD_SUFFIX = " (edible)";

/** A copied label is presentation only. Keep state qualifiers and any direction after the name. */
export function unlabelFood(name: string): string {
  if (!foodMarksEnabled()) return name;
  return name.replace(/ *\(edible\)(?=$|[\s.,])/gi, "").replace(/\*$/, "").trimEnd();
}

/** The object itself must be edible. A bush bearing edible fruit is still a bush. */
export function foodLabel(gd: GameData, id: number, name = gd.name(id)): string {
  return foodMarksEnabled() && gd.isFood(id) && !name.endsWith(FOOD_SUFFIX) ? name + FOOD_SUFFIX : name;
}

const titles = new WeakMap<GameData, Set<string>>();

/** For lists containing complete catalog names, never free text or partial matches. */
export function foodTitle(gd: GameData, name: string): string {
  if (!foodMarksEnabled()) return name;
  let edible = titles.get(gd);
  if (!edible) {
    edible = new Set<string>();
    for (const id of gd.objects.keys()) if (gd.isFood(id)) edible.add(gd.name(id));
    // A future catalog may give different states the same visible name.
    for (const id of gd.objects.keys()) if (!gd.isFood(id)) edible.delete(gd.name(id));
    titles.set(gd, edible);
  }
  return edible.has(name) ? name + FOOD_SUFFIX : name;
}

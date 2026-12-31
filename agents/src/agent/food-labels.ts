import type { GameData } from "../game/gameData.ts";
import { dryPlanting } from "../game/plant-feedback.ts";

export function foodMarksEnabled(): boolean {
  return process.env.OHOL_FOOD_MARKS === "1";
}

export const FOOD_SUFFIX = " (edible)";

/** Current state only. Do not rename catalog titles or saved location keys. */
const states = new Map([
  ["Tule Stumps", "reeds already cut"],
  ["Hardened Row", "depleted soil"],
  ["Adobe Kiln", "empty"],
  ["Adobe Oven", "empty"],
  ["Wood-filled Adobe Kiln", "unlit"],
  ["Wood-filled Adobe Oven", "unlit"],
  ["Burning Adobe Oven", "heating"],
  ["Hot Adobe Oven", "ready to bake"],
]);
const wetClay = /^Wet (?:Clay (?:Bowl|Plate|Crock|Nozzle)|Blank Die|(?:Bowl|Plate|Crock|Nozzle|Die) in Wooden Tongs)$/;
export function stateLabel(name: string): string {
  if (name.includes("(")) return name;
  const state = dryPlanting(name) ? "dormant until watered" : wetClay.test(name) ? "unfired" : states.get(name);
  return state ? name + " (" + state + ")" : name;
}

/** A copied label is presentation only. Keep state qualifiers and any direction after the name. */
export function unlabelItem(name: string): string {
  name = name.replace(/^(Dry Planted [a-z -]+?) \(dormant until watered\)(?=$|[\s.,])/i, "$1")
    .replace(/^(Wet (?:(?:Clay|Blank) )?(?:Bowl|Plate|Crock|Nozzle|Die)(?: in Wooden Tongs)?) \(unfired\)(?=$|[\s.,])/i, "$1");
  if (name.includes("(")) {
    for (const [item, state] of states) {
      const label = item + " (" + state + ")";
      if (name.toLowerCase().startsWith(label.toLowerCase()) && /^[\s.,]|^$/.test(name.slice(label.length))) {
        name = name.slice(0, item.length) + name.slice(label.length);
        break;
      }
    }
  }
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

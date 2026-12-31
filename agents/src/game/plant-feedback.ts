import type { GameData } from "./gameData.ts";

// This is the planted state only. Other dry objects include harvestable bean
// plants, ponds that refill on a timer, and seedlings that can actually die.
export function dryPlanting(name: string): boolean {
  return name.startsWith("Dry Planted ");
}

/** Plant-specific explanations for a failed attempt or explicit lookup. Do
 * not label visible objects, add to notes, or volunteer a sequence of steps. */
export function plantNote(gd: GameData, id: number): string {
  if (id <= 0 || gd.isFood(id) || gd.isFood(gd.transition(0, id)?.newActor ?? 0)) return "";
  const name = gd.name(gd.base(id));
  if (dryPlanting(name)) return "Dormant until watered.";
  switch (name) {
    case "Burdock":
    case "Wild Carrot (plant)":
    case "Seeding Wild Carrot":
      return "The edible root is underground and needs digging.";
    case "Wild Potato":
    case "Wild Potato Tubers":
      return "Wild potato tubers are for planting. Only cultivated potatoes yield Raw Potatoes for baking.";
    case "Raw Potato":
      return "A potato needs cooking before it can be eaten.";
    case "Ripe Wheat":
      return "Picking by hand gives seeds. Harvesting the stalks for grain requires cutting.";
    case "Harvested Wheat":
    case "Wheat Sheaf":
    case "Threshed Wheat":
      return "The grain needs processing into food.";
    case "Wheat Seed Head":
    case "Carrot Seed Head":
      return "Seed heads are for planting and cannot be eaten.";
    case "Wild Bean Plant":
    case "Dry Bean Pod":
      return "Dry bean pods are for planting or processing and cannot be eaten directly.";
    case "Wild Grape Plant":
      return "Wild grape plants supply cuttings and have no edible fruit.";
    case "Wild Cabbage":
    case "Dug Wild Cabbage":
    case "Wild Squash Plant":
    case "Wild Squash":
    case "Wild Cucumber Plant":
    case "Wild Cucumber":
    case "Wild Rose with Fruit":
    case "Wild Rose Hip":
    case "Wild Pepper Plant":
    case "Wild Pepper":
    case "Wild Tomato Plant":
    case "Wild Tomato Cluster":
      return "This wild variety supplies seeds and cannot be eaten.";
    default:
      return "";
  }
}

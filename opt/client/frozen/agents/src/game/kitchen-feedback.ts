import type { GameData } from "./gameData.ts";

/** Explain a reported kitchen state without implying it is still there on the next turn. */
export function kitchenNote(gd: GameData, id: number): string {
  if (id <= 0) return "";
  const name = gd.name(id);
  switch (name) {
    case "Cold Goose Egg":
      return "This egg is raw. The Omelette recipe uses a Hot Flat Rock to cook it and a Clay Plate to lift it off.";
    case "Hot Flat Rock":
      return "This is a cooking surface. A Cold Goose Egg cooks on it immediately. A Clay Plate lifts the Omelette off before it burns.";
    case "Cooked Omelette (still on hot rock)":
      return "It burns if left on the rock. A Clay Plate lifts it off so you can eat it.";
    case "Burned Omelette (still on hot rock)":
      return "The burned egg cannot be eaten. A Skewer or Weak Skewer scrapes it off the rock.";
    case "Wooden Tongs with Fired Bowl":
    case "Fired Plate in Wooden Tongs": {
      const t = gd.groundUse(id);
      if (!t) return "";
      return `The ${gd.name(t.newTarget)} is still in the tongs. Use the tongs on empty ground to release it. Dropping them leaves the two together.`;
    }
    default: return "";
  }
}

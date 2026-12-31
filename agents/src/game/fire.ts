import type { GameData } from "./gameData.ts";

// Fire stages after ignition, including the coals that still accept fuel.
// Keep ignition materials, firebrands, kilns and cooking surfaces separate.
const stages = new Set(["Fire", "Large Fast Fire", "Large Slow Fire", "Flash Fire", "Hot Coals"]);

export function isEstablishedFire(gd: GameData, id: number): boolean {
  return id > 0 && stages.has(gd.name(gd.base(id)));
}

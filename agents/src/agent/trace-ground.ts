import { VIEW_RADIUS } from "../config.ts";
import type { World } from "../game/world.ts";
import type { GameData } from "../game/gameData.ts";

type Tile = [number, number];

/** The same bare ground named by recipe search. Never match a partial object
 * name like "Ground Pepper", choose a recipe, or redirect an explicit tile. */
export function namesGround(target?: string): boolean {
  return !!target && /^(?:the )?(?:(?:bare |empty |open )?ground|empty tile)$/i.test(target.trim());
}

/** Only evaluate an observed cell. The world treats unknown cells as walkable
 * by default, which would make a bad test of whether a tile is actually clear. */
export function groundConflict(w: World, gd: GameData, [x, y]: Tile): string | null {
  const [px, py] = w.posOf(w.self!);
  const cell = w.cell(x, y);
  const where = `the tile at (${x}, ${y})`;
  if (!cell || Math.max(Math.abs(x - px), Math.abs(y - py)) > VIEW_RADIUS)
    return `nothing happened (${where} is not in view)`;
  if (cell.obj.id || cell.floor)
    return `nothing happened (${where} holds ${gd.name(cell.obj.id || cell.floor)} and is not bare ground)`;
  for (const player of w.players.values()) {
    if (player.id === w.selfId) continue;
    const [a, b] = w.posOf(player);
    if (x === a && y === b) return `nothing happened (someone is on ${where})`;
  }
  return null;
}

/** Named use follows the same nearest-first convention as other names. */
export function nearestGround(w: World, gd: GameData): Tile | null {
  const [x, y] = w.posOf(w.self!);
  for (let d = 0; d <= 2 * VIEW_RADIUS; d++) {
    for (let dx = Math.min(VIEW_RADIUS, d); dx >= -Math.min(VIEW_RADIUS, d); dx--) {
      const dy = d - Math.abs(dx);
      if (dy > VIEW_RADIUS) continue;
      for (const offset of dy ? [dy, -dy] : [0]) {
        const tile: Tile = [x + dx, y + offset];
        if (!groundConflict(w, gd, tile)) return tile;
      }
    }
  }
  return null;
}

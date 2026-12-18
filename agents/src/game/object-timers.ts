import type { GameData } from "./gameData.ts";

// Pinned stationary work windows. Each tuple is the object ID, its decay
// result and base game seconds. Include the partial-use forms of stacks.
// The native patch applies this same table once, before any map is loaded.
const windows: readonly (readonly [number, number, number])[] = [
  // Ignition materials, working fires, coals and ash
  [61, 0, 120], [62, 0, 120], [75, 67, 10], [77, 62, 10],
  [80, 79, 10], [82, 85, 60], [83, 82, 60], [85, 86, 120],
  [86, 0, 120], [248, 67, 60], [346, 82, 240], [3029, 82, 30],
  // Oven, unsealed kiln, forge, hot cooking rock and omelette
  [250, 237, 60], [282, 238, 30], [304, 303, 30], [1280, 1284, 120],
  [1281, 1283, 10],
  // Loose crafting materials and seed stock
  [35, 0, 300], [55, 56, 600], [144, 0, 240], [146, 0, 240],
  [189, 0, 240], [220, 0, 300], [223, 0, 120], [297, 0, 1800],
  [899, 0, 1800], [900, 502, 1800], [936, 0, 600], [1119, 0, 300],
  [1206, 0, 300], [1794, 0, 600], [1795, 0, 600], [1796, 0, 600],
  [1797, 0, 600], [1871, 0, 600], [1878, 0, 120], [2720, 0, 600],
  [2808, 0, 300], [2830, 0, 300], [2849, 0, 300], [3074, 0, 600],
  [3316, 0, 600], [3702, 0, 600], [4242, 0, 300], [4270, 0, 240],
  [4307, 0, 600], [4891, 0, 600], [4892, 0, 600], [5463, 5159, 1800],
  [5464, 5160, 1800], [5465, 5161, 1800], [5466, 5162, 1800],
  // Harvest and food freshness windows
  [52, 50, 20], [400, 401, 300], [763, 761, 300], [1114, 1115, 240],
  [1210, 1215, 300], [1478, 1480, 40], [3901, 3902, 240], [4247, 4248, 300],
  [5089, 5093, 300], [5090, 5094, 300], [5091, 5096, 300], [5092, 5097, 300],
  [7808, 7812, 240], [7809, 7813, 240], [7810, 7814, 240], [7811, 7815, 240],
  // Simmering bowls, dyes, molten wax and other hot work
  [730, 732, 120], [731, 732, 120], [733, 732, 120], [734, 732, 120],
  [1232, 1233, 120], [1622, 1612, 120], [2442, 732, 120], [2550, 732, 30],
  [2778, 2779, 120], [2785, 2784, 120], [2867, 732, 120], [2896, 732, 120],
  [2897, 732, 120], [2898, 732, 120], [4808, 4809, 120],
  // Cooling metal and glass (including tongs, stacks and blowpipes)
  [307, 310, 10], [308, 311, 10], [309, 312, 10], [321, 322, 10],
  [323, 324, 10], [328, 326, 10], [329, 327, 10], [330, 335, 10],
  [331, 332, 10], [440, 442, 10], [444, 453, 10], [445, 451, 10],
  [446, 449, 10], [447, 450, 10], [448, 452, 10], [499, 500, 10],
  [682, 683, 10], [854, 856, 10], [1524, 1527, 10], [1525, 1526, 10],
  [2202, 313, 10], [2204, 2209, 10], [2205, 2210, 10], [2206, 2208, 10],
  [2216, 314, 10], [2217, 2218, 10], [2252, 2254, 10], [2253, 2255, 10],
  [2258, 2257, 10], [2259, 2256, 10], [2286, 2290, 10], [2287, 2291, 10],
  [2293, 2294, 10], [2295, 2296, 10], [2300, 2301, 10], [2491, 2492, 10],
  [2493, 2494, 10], [2507, 2508, 10], [2511, 2509, 10], [2521, 2519, 10],
  [2524, 2523, 10], [2527, 2526, 10], [2574, 2578, 10], [2576, 2579, 10],
  [2580, 2581, 10], [3006, 3005, 10], [3007, 3008, 10], [3054, 3055, 10],
  [3336, 3340, 10], [3339, 3337, 10], [3342, 3343, 10], [4032, 4034, 10],
  [4128, 4078, 10], [4190, 459, 10], [8224, 8228, 10], [8225, 8229, 10],
  [8226, 8230, 10], [8227, 8231, 10], [8429, 8315, 10], [8430, 8316, 10],
  [8431, 8317, 10], [8432, 8318, 10],
];

export const OBJECT_TIMER_IDS: readonly number[] = windows.map(([id]) => id);

/** Match a raw catalog or one dumped after the server overrides. */
export function applyObjectTimerMultiplier(
  gd: Pick<GameData, "transition">, multiplier: number, emberSeconds = 10,
): void {
  if (multiplier !== 1 && multiplier !== 2) throw new Error("Expected mtsObjectTimerMultiplier of 1 or 2");
  if (emberSeconds !== 10 && emberSeconds !== 16) throw new Error("Invalid Ember Shaft timer");
  if (multiplier === 1 && emberSeconds === 10) return;
  for (const [id, target, stock] of windows) {
    if (multiplier === 1 && id !== 75) continue;
    const t = gd.transition(-1, id);
    const seconds = id === 75 ? emberSeconds : stock;
    if (!t || t.move !== 0 || t.newTarget !== target ||
        ![stock, seconds, stock * multiplier, seconds * multiplier].includes(t.autoDecaySeconds)) {
      throw new Error("Unexpected work timer for object " + id);
    }
    t.autoDecaySeconds = seconds * multiplier;
  }
}

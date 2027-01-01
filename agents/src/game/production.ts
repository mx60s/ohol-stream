import type { GameData, Transition } from "./gameData.ts";

type Sequence = { path: Transition[]; instruction: string };

// A mallet or hammer leaves a tool embedded in the work. The retained tool's
// wear is encoded on that intermediate, so remove it from the actual result.
const bench = [
  // striker, work, embedded state, recovered tool, finished product
  [467, 468, 469, 463, 470], // boards
  [441, 465, 466, 455, 458], // file
  [467, 508, 546, 455, 506], // split rock
  [467, 811, 813, 455, 812], // stone block
  [467, 882, 883, 455, 881], // cut stones
];

// These products have misleading hint depths. The inputs have independent
// recipes, and the game must actually return the desired item.
const direct = new Map<number, [number, number]>([
  [143, [-2, 141]], // native default use on a plain pond
  [475, [474, 473]], // drill a single disk
  [1309, [0, 1307]], // take a taco after the stack settles
  [4828, [3593, 3341]], // pour whole or skim milk
  [4829, [3596, 3341]],
]);

export function production(gd: GameData, goal: number): Transition | undefined {
  if (goal === 4053) {
    const block = production(gd, 813);
    const mark = block && gd.transition(1617, block.newTarget);
    if (mark && gd.base(mark.newTarget) === goal) return mark;
  }
  const pair = direct.get(goal);
  if (pair) {
    const t = gd.transition(...pair);
    if (t && (t.newActor === goal || t.newTarget === goal)) return t;
  }
  for (const [tool, work, stage, recovered, product] of bench) {
    if (goal !== product && gd.base(goal) !== stage) continue;
    const hit = gd.transition(tool, work);
    if (!hit || gd.base(hit.newActor) !== tool || gd.base(hit.newTarget) !== stage) continue;
    if (goal === stage || goal === hit.newTarget) return hit;
    const lift = gd.transition(0, hit.newTarget);
    if (goal === product && lift?.newTarget === product && gd.base(lift.newActor) === recovered) return lift;
  }
}

function pour(gd: GameData, item: number, empty: number, goal: number) {
  let target = 659; // Empty Bucket
  const path: Transition[] = [];
  for (let i = 0; i < 10; i++) {
    const t = gd.transition(item, target);
    if (!t || t.newActor !== empty) return;
    const filled = gd.get(t.newTarget);
    if (i < 8 ? filled?.parent !== 1099 || filled.useIndex !== i : t.newTarget !== (i === 8 ? 1099 : 660)) return;
    path.push(t);
    target = t.newTarget;
    if (target === goal) return path;
  }
}

function bucket(gd: GameData, goal: number): Sequence | undefined {
  const bowl = pour(gd, 382, 235, goal);
  const pouch = pour(gd, 210, 209, goal);
  const path = bowl ?? pouch;
  if (!path) return;
  const source = [bowl && "Bowl of Water", pouch && "Full Water Pouch"].filter(Boolean).join(" or ");
  const direct = goal === 660 && gd.transition(659, 663)?.newActor === goal
    ? " Alternatively, use an Empty Bucket on a Deep Well." : "";
  return { path, instruction: `- Pour a ${source} into the same Empty Bucket ${path.length} times, refilling between pours, to make ${gd.name(goal)}.${direct}` };
}

const depleted = new Map<number, [number, number, number]>([
  [410, [292, 411, 336]],
  // goal, tool, source, item taken
  [664, [235, 662, 382]],
  [665, [659, 663, 660]],
  [3953, [0, 3962, 290]],
  [3944, [0, 3961, 290]],
]);

function exhaust(gd: GameData, goal: number, [tool, source, item]: number[]): Sequence | undefined {
  const path: Transition[] = [];
  let target = source;
  for (let n = gd.get(source)?.numUses ?? 0; n > 0; n--) {
    const t = gd.transition(tool, target);
    if (!t || t.newActor !== item) return;
    const left = gd.get(t.newTarget);
    if (n === 1 ? t.newTarget !== goal : left?.parent !== source || left.useIndex !== n - 2) return;
    path.push(t);
    target = t.newTarget;
  }
  if (target !== goal) return;
  if (goal === 410)
    return { path, instruction: "- Take soil from a Fertile Soil Pit with a Basket, emptying it each time, until it becomes a Wormy Empty Fertile Soil Pit." };
  const action = tool === 0
    ? `Gather Iron Ore from the ${gd.name(source)} with bare hands, one piece at a time,`
    : `Draw water from the ${gd.name(source)} with ${tool === 659 ? "an" : "a"} ${gd.name(tool)}, emptying it between draws,`;
  return { path, instruction: `- ${action} until it becomes ${gd.name(goal)}.` };
}

function mine(gd: GameData, goal: number, source: number, loaded: number): Sequence | undefined {
  const path: Transition[] = [];
  let target = source;
  for (let n = gd.get(source)?.numUses ?? 0; n > 0; n--) {
    const dig = gd.transition(684, target);
    if (!dig || gd.base(dig.newActor) !== 684) return;
    path.push(dig);
    if (n === 1) {
      if (dig.newTarget !== goal) return;
      break;
    }
    if (gd.base(dig.newTarget) !== loaded) return;
    if (goal === loaded) {
      return { path, instruction: `- Use a Steel Mining Pick on ${gd.name(source)} to expose ore (${gd.name(loaded)}).` };
    }
    const take = gd.transition(0, dig.newTarget);
    if (!take || take.newActor !== 290 || gd.base(take.newTarget) !== source || gd.get(take.newTarget)?.useIndex !== n - 2) return;
    path.push(take);
    target = take.newTarget;
  }
  if (path.at(-1)?.newTarget !== goal) return;
  return { path, instruction: `- Use a Steel Mining Pick on ${gd.name(source)}. Gather the exposed Iron Ore with bare hands before using the pick again. Repeat until you reach ${gd.name(goal)}.` };
}

export function productionSequence(gd: GameData, goal: number): Sequence | undefined {
  if (goal === 660 || goal === 1099) return bucket(gd, goal);
  const source = depleted.get(goal);
  if (source) return exhaust(gd, goal, source);
  if (goal === 3958) return mine(gd, goal, 3957, 3956);
  if (goal === 3959 || goal === 3960) return mine(gd, goal, 944, 3959);
}

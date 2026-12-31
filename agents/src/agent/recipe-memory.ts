import type { GameData } from "../game/gameData.ts";
import { search, walkBack } from "../game/search.ts";
import type { TraceRecipe, TraceSaved } from "./trace.ts";

// Resolve an exact prior title against the same dependency walk as recall.
// The graph only establishes the link. Never generate new text from it.
function partsOf(gd: GameData, title: string): Set<string> {
  const parts = new Set<string>();
  const result = search(gd, title);
  if (result.kind === "steps" && result.goals.some(id => gd.name(id) === title)) {
    for (const { t } of walkBack(gd, result.goals, "agent")) {
      for (const id of [t.actor, t.target]) if (id > 0) parts.add(gd.name(id));
    }
  }
  return parts;
}

/** Keep at most one earlier lookup through refreshes, deeper lookups and sibling parts.
 * Closing a recipe leaves no current lookup. Returning to the original drops the link. */
export function rememberLookup(gd: GameData, current: TraceRecipe | undefined, next: TraceRecipe): TraceRecipe {
  const book = { title: next.title, steps: next.steps };
  if (!current || !current.steps.length) return book;
  const root = current.parent;
  if (root?.title === next.title) return book;
  if (root?.steps?.length && root.title !== current.title && !("parent" in root)) {
    const parts = partsOf(gd, root.title);
    if (parts.has(current.title) && parts.has(next.title)) return { ...book, parent: root };
  }
  if (current.title === next.title || !partsOf(gd, current.title).has(next.title)) return book;
  return { ...book, parent: { title: current.title, steps: current.steps } };
}

const MAX_PARENT_CHARS = 2600;

/** Only for a rebuilt opening. Keep whole original lines in order. The open
 * book already supplies shared lines, so leave room for the later steps. */
export function parentText(recipe: TraceRecipe): string {
  const root = recipe.parent;
  if (!root?.steps?.length || root.title === recipe.title || "parent" in root) return "";
  const shared = new Set(recipe.steps);
  const rows = root.steps.filter(line => !shared.has(line));
  const header = `Earlier lookup: ${root.title}${rows.length < root.steps.length ? " (shared lines omitted)" : ""}\n`;
  const gap = "…\n";
  let text = "\n";
  for (let i = rows.length - 1; i >= 0; i--) {
    if (header.length + (i ? gap.length : 0) + rows[i].length + 1 + text.length > MAX_PARENT_CHARS) {
      text = gap + text;
      break;
    }
    text = rows[i] + "\n" + text;
  }
  return header.length + text.length <= MAX_PARENT_CHARS ? header + text : "";
}

/** Move a page that is already present to the latest message. Never select
 * a page, add facts, change its rows or keep a second copy in the saved
 * conversation. An old lookup inside dialogue is not a source. */
export function besideObservation(t: TraceSaved, draft: string): { history: TraceSaved; text: string } {
  const unchanged = { history: t, text: draft };
  const book = t.recipe;
  const last = t.turns.at(-1);
  if (!book?.steps.length || !t.opening || !last || last.world != null || last.recipe !== undefined) return unchanged;
  const rows = book.steps.join("\n");
  if (draft.includes(rows) || rows.length > 3600) return unchanged;
  const heading = `Your open recipe: ${book.title}.\n`;
  const text = heading + rows + "\n\n" + draft;
  const same = (r?: TraceRecipe | null) => r?.title === book.title && r.steps.join("\n") === rows;
  // Only touch the latest lookup, and require the whole page in the
  // original receipt. A missing page is not permission to reconstruct it.
  for (let i = t.turns.length - 2; i >= 0; i--) {
    const turn = t.turns[i];
    if (turn.recipe === undefined) continue;
    if (turn.name !== "recall" || !same(turn.recipe) || !turn.world) return unchanged;
    const pos = turn.world.indexOf("\n" + rows);
    if (pos < 0 || turn.world.lastIndexOf(rows) !== pos + 1) return unchanged;
    const before = turn.world.slice(0, pos);
    const after = turn.world.slice(pos + rows.length + 1);
    if (!before.endsWith(`You are keeping the ${book.title} recipe open.`) &&
        !/(?:^|\n)How it is made(?: \(you looked this up at \d+\))?:$/.test(before)) return unchanged;
    if (after && !after.startsWith("\n")) return unchanged;
    const turns = t.turns.slice();
    turns[i] = { ...turn, world: before + "\n[Open page below.]" + after };
    return { history: { ...t, turns }, text };
  }
  if (!same(t.openingRecipe)) return unchanged;
  const block = heading + rows + "\n\n";
  const first = t.opening.indexOf(block);
  if (first < 0 || first !== t.opening.lastIndexOf(block)) return unchanged;
  const opening = t.opening.replace(block, `Your open recipe: ${book.title}. [Open page below.]\n\n`);
  return { history: { ...t, opening }, text };
}

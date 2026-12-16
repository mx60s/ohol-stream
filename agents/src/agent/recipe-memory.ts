import type { GameData } from "../game/gameData.ts";
import { search, walkBack } from "../game/search.ts";
import type { TraceRecipe } from "./trace.ts";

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

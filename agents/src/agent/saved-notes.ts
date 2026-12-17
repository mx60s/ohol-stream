import type { KeptEntry } from "./kept.ts";

/** A short, request-local view. Updates replace a note in place, so order by
 * write time. Keep whole notes and the numbering used by recall. */
export function savedNotesText(notes: readonly KeptEntry[], age: number, now: number, secondsPerYear: number): string {
  const recent = notes.map((note, index) => ({ ...note, index }))
    .sort((a, b) => b.t - a.t || b.index - a.index);
  const lines: string[] = [];
  let remaining = 640;
  for (const { t, text, index } of recent) {
    const then = age - (now - t) / 1000 / secondsPerYear;
    const dated = secondsPerYear > 0 && Number.isFinite(then) && then >= 0 && t <= now;
    const stamp = dated ? " (age " + Math.floor(then) + ")" : "";
    const line = "- " + (index + 1) + stamp + " " + text.replace(/\s+/g, " ").trim();
    if (line.length > remaining) continue;
    lines.unshift(line);
    remaining -= line.length + 1;
    if (lines.length === 3) break;
  }
  if (!lines.length) return "";
  const more = notes.length > lines.length ? " Recall without a topic shows all " + notes.length + "." : "";
  return ["Notes you wrote earlier (things may have changed)." + more, ...lines].join("\n");
}

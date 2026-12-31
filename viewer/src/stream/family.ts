import { displayName, surnameOf } from "../shared/format.ts";

// Use the founding life ID, which survives renaming and agent slot reuse.
export interface FamilyStyle {
  readonly name: string;
  readonly color: string;
}

const founders = new Map<string, FamilyStyle>([
  ["pilot-v38-89-west:2", { name: "Lagro", color: "#ffc44d" }],
  ["pilot-v38-89-west:3", { name: "Noling", color: "#68cdfb" }],
  ["pilot-v38-89-west:4", { name: "Yoshitake", color: "#ff8986" }],
]);

const palette = ["#ffc44d", "#68cdfb", "#ff8986", "#9ee0b1", "#c3a0fe", "#ec95ca"];

export function familyFor(id?: string | null, playerName?: string | null): FamilyStyle | null {
  if (!id) return null;
  const match = /^colony-[a-z0-9._-]+:(\d+)$/i.exec(id);
  if (match) {
    const pid = Number(match[1]);
    const previous = founders.get(id);
    if (previous && !previous.name.startsWith("Family ")) return previous;
    const name = surnameOf(displayName(playerName, ""));
    if (!previous || name) {
      founders.set(id, { name: name ?? "Family " + pid, color: palette[(pid + palette.length - 2) % palette.length] });
    }
  }
  return founders.get(id) ?? null;
}

export const west89Families = Array.from(founders.values());

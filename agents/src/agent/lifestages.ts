// LIFE_STAGES is off by default. Page mode shows each milestone under JUST HAPPENED.
// Trace mode uses birthday notices. At three both formats clear the player's goal
// and earlier thoughts. Trace mode also starts a new conversation and year record.
// LIFE_STAGES_CLEAR_NOTES filters infant notes in trace mode and clears all previous
// notes in page mode. No later milestone clears memory.
//
// The facts, from the server source (docs/loops-work-notes.md has the line numbers):
// - a player aged 10 or more can pick up and carry a player younger than 5 (minPickupBabyAge 10, babyAge 5);
// - a woman of 14-40 who picks a baby up nurses it (its food is filled when it is starving, or always from 3) and its
//   food doesn't drain while she holds it; anyone can feed food only to a player younger than 5;
// - bare-hand actions and picking things up start at 3 (defaultActionAge 3; most objects' minPickupAge is 3);
// - only women of 14-40 have babies; men never do.
// So "nobody can carry or feed you any more" is true from 5, not 3; at 3 a child starts to use things itself.

import { fullSpeechAt, FULL_SPEECH_AGE, FULL_SPEECH_RULE } from "../game/speech.ts";

export interface StageStep {
  age: number;
  /** "child" marks the one transition that affects memory, at age three. */
  kind: "child" | "other";
  /** the line for a woman / a man; null = no line for that sex */
  female: string | null;
  male: string | null;
}

export const STAGE_STEPS: StageStep[] = [
  {
    age: 3, kind: "child",
    female: "Today you turned 3: you are no longer a little baby. You can now pick things up, use them and eat by yourself. Until you are 5 someone aged 10 or more can still carry you; a woman aged 14 to 40 who carries you feeds you.",
    male: "Today you turned 3: you are no longer a little baby. You can now pick things up, use them and eat by yourself. Until you are 5 someone aged 10 or more can still carry you; a woman aged 14 to 40 who carries you feeds you.",
  },
  {
    age: 5, kind: "other",
    female: "Today, you are no longer a baby. Nobody can pick you up, carry you or feed you any more: you find and eat your own food now.",
    male: "Today, you are no longer a baby. Nobody can pick you up, carry you or feed you any more: you find and eat your own food now.",
  },
  {
    age: 10, kind: "other",
    female: "Today you turned 10: you are old enough to pick up and carry a baby.",
    male: "Today you turned 10: you are old enough to pick up and carry a baby.",
  },
  {
    age: 14, kind: "other",
    female: "Today, you grew from a child into an adult. From now on you can have children, and a baby you carry is fed while you hold it.",
    male: "Today, you grew from a child into an adult.",
  },
  {
    // server.cpp isFertileAge: female and 14 <= age <= 40, for both giving birth and nursing a held baby
    age: 40, kind: "other",
    female: "Today you turned 40. You can no longer have babies or nurse them; a younger woman must hold a hungry baby.",
    male: null,
  },
  {
    // server.cpp computeFoodCapacity: age (rounded) + 4 up to 16 years (20), from 44 it is 64 - age, at least 4
    age: 45, kind: "other",
    female: "Today you turned 45: your stomach has begun to shrink, and from now on it holds one less food each year.",
    male: "Today you turned 45: your stomach has begun to shrink, and from now on it holds one less food each year.",
  },
];

/** the steps passed when the age goes from `from` (exclusive) to `to` (inclusive), oldest first */
export function stepsCrossed(from: number, to: number): StageStep[] {
  return STAGE_STEPS.filter((s) => s.age > from && s.age <= to);
}

/** the line one step shows to this character (null: none for this sex) */
export function stageLine(s: StageStep, female: boolean): string | null {
  const line = female ? s.female : s.male;
  return line && s.age === FULL_SPEECH_AGE && fullSpeechAt(s.age) ? `${line} ${FULL_SPEECH_RULE}` : line;
}

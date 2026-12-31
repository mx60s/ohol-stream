// Full speech is an opt-in native rule. Keep the normal SAY framing and the
// existing tool input ceiling. A coordinate line is ordinary speech, never a command.
import { FULL_SPEECH } from "../config.ts";

export const FULL_SPEECH_LIMIT = 200;
export const FULL_SPEECH_AGE = 5;
export const fullSpeechAt = (age: number) => FULL_SPEECH && age >= FULL_SPEECH_AGE;
const speechAllowance = `can say up to ${FULL_SPEECH_LIMIT} characters, including numbers and map coordinates.`;
export const FULL_SPEECH_RULE = `From age ${FULL_SPEECH_AGE} you ${speechAllowance}`;
export const FULL_SPEECH_BIRTHDAY = `You are now ${FULL_SPEECH_AGE}. You ${speechAllowance}`;

export const SPEECH_BY_AGE = `Before age ${FULL_SPEECH_AGE} you can say one character at birth and one more per birthday, without numbers. ${FULL_SPEECH_RULE}`;

// Coordinate forms mirrored in the native SAY handler. "2, 3 more" can be
// counts. Unbracketed pairs need a sign, a tight comma or two large numbers.
const separator = /(?: *, *| +)/.source;
const coordinate = new RegExp([
  String.raw`\( *-?\d+${separator}-?\d+ *\)`,
  String.raw`(?<![A-Z])[XY] *-?\d+`,
  String.raw`-\d+${separator}-?\d+|\d+${separator}-\d+`,
  String.raw`\d+ *,\d+|\d{3,} *, *\d{3,}`,
].join("|"));

// '+' is a server cue, so convert explicitly positive pairs to the unambiguous
// "2,3" form. Keep the ordinary count in "2, 3 more" unchanged.
const positivePair = new RegExp(String.raw`\+\d+${separator}\+?\d+|\d+${separator}\+\d+`, "g");

export function fullSpeech(text: string) {
  const wire = text.toUpperCase().replace(/\u2212/g, "-").replace(/[\u2018\u2019]/g, "'")
    .replace(/[\[{]/g, "(").replace(/[\]}]/g, ")")
    .replace(positivePair, pair => pair.replace(/\+/g, "").replace(/ *, *| +/, ","))
    .replace(/[^A-Z0-9.,'?!() -]/g, " ").replace(/ +/g, " ").trim();
  // Match the native command guard on the entire line before the length cap.
  return { wire, coordinates: coordinate.test(wire), cut: wire.length > FULL_SPEECH_LIMIT, said: wire.slice(0, FULL_SPEECH_LIMIT).trimEnd() };
}

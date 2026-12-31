// Full speech is an opt-in native rule. Keep the normal SAY framing and the
// existing tool input ceiling. A redacted line is ordinary speech, never a command.
import { FULL_SPEECH } from "../config.ts";

export const FULL_SPEECH_LIMIT = 200;
export const FULL_SPEECH_AGE = 5;
export const fullSpeechAt = (age: number) => FULL_SPEECH && age >= FULL_SPEECH_AGE;
export const FULL_SPEECH_RULE = `From age ${FULL_SPEECH_AGE} you can say up to ${FULL_SPEECH_LIMIT} characters. Numbers are allowed, but map coordinates are removed.`;

export const SPEECH_BY_AGE = `Before age ${FULL_SPEECH_AGE} you can say one character at birth and one more per birthday, without numbers. ${FULL_SPEECH_RULE}`;

// Coordinate forms mirrored in the native SAY handler. "2, 3 more" can be
// counts. Unbracketed pairs need a sign, a tight comma or two large numbers.
const integer = /[+-]?\d+/.source;
const separator = /(?: *, *| +)/.source;
const axis = (name: string) => name + / *(?:[:=] *)?/.source + integer;
const xy = axis("X") + / *,? */.source + axis("Y");
const yx = axis("Y") + / *,? */.source + axis("X");
const pair = `(?:${xy}|${yx}|${integer}${separator}${integer})`;
const coordinate = new RegExp([
  String.raw`\( *${pair} *\)|\[ *${pair} *\]|\{ *${pair} *\}`,
  String.raw`(?<![A-Z])(?:${xy}|${yx}|[XY] *[:=] *${integer})`,
  String.raw`[+-]\d+${separator}${integer}|\d+${separator}[+-]\d+`,
  String.raw`\d+ *,\d+|\d{3,} *, *\d{3,}`,
].join("|"), "g");

// Never send the original coordinates, even over the private game socket.
// This placeholder also lets the server distinguish a masked line from a
// command. Unsupported glyphs become spaces, including # and + protocol cues.
const placeholder = "(0,0)";
export function fullSpeech(text: string) {
  const upper = text.toUpperCase().replace(/\u2212/g, "-").replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\x20-\x7e]|#/g, " ").replace(/ +/g, " ").trim();
  const plain = upper.replace(coordinate, placeholder)
    .replace(/\(0,0\)|[^A-Z0-9.,'?! -]/g, part => part === placeholder ? part : " ").replace(/ +/g, " ").trim();
  // Filtering other punctuation can itself put two numbers side by side.
  const wire = plain.replace(coordinate, placeholder);
  const coordinates = wire.includes(placeholder);
  const spoken = wire.replaceAll(placeholder, "...");
  return { wire, coordinates, cut: spoken.length > FULL_SPEECH_LIMIT, said: spoken.slice(0, FULL_SPEECH_LIMIT).trimEnd() };
}

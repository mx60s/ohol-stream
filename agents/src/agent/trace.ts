// The trace format (TRACE_FORMAT=1; docs/trace-format.md): an agent's life as one running conversation.
// A short system prompt, a tool list, then alternating messages: the agent's tool call, then what it did and
// what else happened around it. This file holds the fixed text (system prompt, tool definitions), the request
// shape that guarantees one well-formed call, the reply parser, and the conversation itself (append-only, with
// a window). What the world messages say is in traceview.ts; agent.ts runs the calls with the existing Body.

import { FOOD_SUFFIX, foodMarksEnabled, unlabelItem } from "./food-labels.ts";
import { repeatedWorkView } from "./repeated-work.ts";
import { readLoopRecord, type LoopRecord } from "./loop-recovery.ts";
import { parentText } from "./recipe-memory.ts";
import { cleanText } from "../safety.ts";
import { cleanGoal, EMOTES, REMEMBER_CHARS, WORN_SLOTS, type Action } from "./reply.ts";
import { fullSpeechAt, FULL_SPEECH_AGE, FULL_SPEECH_RULE, FULL_SPEECH_LIMIT } from "../game/speech.ts";
import { SPEECH_RADIUS_TILES, thinkTimingLine } from "./prompt.ts";
import type { ChatMessage, LlmResult } from "./llm.ts";
import { TRACE_CLOTHING, emptyMemory, readMemory, type TraceMemory } from "./traceview.ts";

const LOOKUP = "To look up a recipe, call recall with the name of what you want to make as the topic.";
const RECIPE_BOOK = `Recipe book
Call recall with an item's name as the topic to open its recipe. The page stays in view until you make the item, open another recipe or close the book. To close it, call recall with {"topic":"clear recipe"}. Your saved memories are separate.`;

/** The whole system prompt (docs/trace-format.md section 1). Sent unchanged every turn. */
export const TRACE_SYSTEM = `You are a person in a world. Everyone else is an independent mind like you. How you spend your life is up to you.

You hold one thing at a time. The world goes on far past what you can see; walking there reveals it. Everything else about this world is yours to discover.

Each turn you take one action by calling one tool. You may write one short thought before the call. After each action you are told what it did and anything else that happened around you, including anything new that has come into view, then what is in your hands, your food and the local weather.

Call look to see everything around you again. look and recall each take your turn.

Over many years, you'll begin to forget things. If something can be useful for years to come, save it with remember. ${LOOKUP} With no topic, recall brings back your memories.`;

/** TRACE_THOUGHT=arg: the system prompt's sentence about the thought, when the thought is an argument of every tool */
export const TRACE_SYSTEM_THOUGHT_ARG = TRACE_SYSTEM.replace("You may write one short thought before the call.", 'You may give one short thought in the call\'s "thought".');

/** Required thoughts share the ordinary decision grammar. Tell the player how to finish the line before the call. */
export const TRACE_SYSTEM_THOUGHT_REQUIRED = TRACE_SYSTEM.replace(
  "You may write one short thought before the call.",
  "Before the call, write your thought in one short, complete sentence.",
);

const PREPARE_SUPPLIES = "Before starting a timed task, gather the supplies you’ll need for the whole sequence and bring them close together at the work site.";
const TIMED_CRAFTS = "Some crafts have steps that must be done quickly once you start. It can help to plan ahead and gather what you’ll need in one place.";
const COMMUNITY = "Over generations, a community may need to store food, organize supply routes, develop tools and new ways of working, raise children, pass on skills, hunt, or defend itself. People can share these tasks. Consider sharing what you discover with others, including younger generations.";
const HOME_BASE = "When you find a good place to live, consider making it a home base. Bring useful supplies back there to share. Communities may run out of nearby food if other methods besides foraging aren't established, and you'll need to migrate.";

/** Decisions and thinking share the same system prompt throughout a life. */
export function traceSystem(thought: string | undefined, prepareSupplies = false, homeBase = false, timedCrafts = false, recipeOnly = false, traceCommunity = false): string {
  const system = thought === "arg" ? TRACE_SYSTEM_THOUGHT_ARG : thought === "required" ? TRACE_SYSTEM_THOUGHT_REQUIRED : TRACE_SYSTEM;
  const intro = recipeOnly ? system.replace(LOOKUP + " ", "") + "\n\n" + RECIPE_BOOK : system;
  const foodKey = "An item labeled (edible) can be eaten as is. Other items may need to be harvested or prepared first.";
  return [intro, foodMarksEnabled() && foodKey, prepareSupplies && PREPARE_SUPPLIES, traceCommunity && COMMUNITY, homeBase && HOME_BASE, timedCrafts && TIMED_CRAFTS].filter(Boolean).join("\n\n");
}

export interface ToolDef {
  type: "function";
  function: { name: string; description: string; parameters: { type: "object"; properties: Record<string, Record<string, unknown>>; required?: string[] } };
}

/** Visible thought limit in the Qwen decoding grammar, in Unicode code points. */
export const TRACE_THOUGHT_CHARS = 300;
/** Existing cleanText limit for stored visible notes, in UTF-16 units. */
const STORED_NOTE_CHARS = TRACE_THOUGHT_CHARS + 100;

/** Maximum path steps in one trace go, shared by the tool description and the walk itself. */
export const GO_MAX_TILES = 20;

export interface ToolOptions {
  /** the character's age in years */
  age: number;
  /** A child can still be carried after learning to eat. Only jump gets them out. */
  carried?: boolean;
  /** THINK_TURNS, the minimum in background mode. Null hides the tool. */
  thinkTurns: number | null;
  thinkBackground?: boolean;
  /** TRACE_THOUGHT=arg: every tool takes a leading "thought" */
  thoughtArg?: boolean;
}

/**
 * An adult has up to 17 tools (docs/trace-format.md section 2). Babies and carried players also see jump.
 * Players on the ground can dress themselves from age 3.
 * use_on_person starts at 3, as does think when enabled. pick_up_baby starts at 10.
 * The order is fixed: the list sits in the system block, and a change invalidates the server's prefix cache.
 */
export function traceTools(o: ToolOptions): ToolDef[] {
  const str = { type: "string" }, int = { type: "integer" };
  const tool = (name: string, description: string, properties: Record<string, Record<string, unknown>> = {}, required?: string[]): ToolDef => ({
    type: "function",
    function: {
      name, description,
      parameters: {
        type: "object",
        properties: o.thoughtArg ? { thought: { type: "string", maxLength: TRACE_THOUGHT_CHARS }, ...properties } : properties,
        ...(required?.length ? { required } : {}),
      },
    },
  });
  const out: ToolDef[] = [
    tool("look", "See the people and things around you, and where you are."),
    tool("recall", 'Look up how a thing is made, and bring back what you know: give the name of a thing as the topic for how it is made and where you have seen one, or a person, or a kind of place such as "water". With no topic, bring to mind all of your memories: what you saved, what you have learned about yourself and the world, your goal and your earlier years.', { topic: str }),
    tool("remember", `Save a private memory for the rest of your life. Other players cannot read it, and it dies with you. To pass knowledge on, tell someone. Use up to ${REMEMBER_CHARS} characters. Some symbols count as two. Saving something close to a note you already have replaces that note. Plans belong in your goal.`, { text: str }, ["text"]),
    tool("set_goal", "Set a goal in your own words. It can hold one goal or several, why they matter to you, and what success would look like. Set one when you have none, reach it, or decide it no longer fits.", { text: str }, ["text"]),
  ];
  if (o.thinkTurns != null && o.age >= 3) {
    out.push(tool("think", `Spend this turn thinking, when you need a new goal or face a complicated situation. ${thinkTimingLine(o.thinkTurns, o.thinkBackground, true)} Urgent things pull you out at once. End by setting a goal; you can keep your current one if it still fits.`));
  }
  out.push(
    tool("go", `Walk toward a named thing or person, or absolute coordinates x,y. Moving east increases x, west decreases x, north increases y and south decreases y. A direction alone like "west" aims one tile away. To explore new ground, try "12 tiles north-west". Each call walks up to ${GO_MAX_TILES} steps along the path and may stop early at an obstacle.`, { target: str, x: int, y: int }),
    tool("use", "Use what you hold, or your bare hands, on a thing: name it and the nearest one is used, or give x,y. You walk closer if needed. Empty hands pick up a small thing, or take the top item out of a container.", { target: str, x: int, y: int }),
    tool("drop", "Put down what you hold, next to you. Call it with no arguments for that. To put it somewhere else, give a target or x,y: the target is the container or place it goes to, not the thing you hold. On a tile that already holds a small thing, you swap with it.", { target: str, x: int, y: int }),
    tool("eat", "Eat the food you hold. With no food in hand, pick and eat the nearest food, or the food you name. When you are full you only pick the food, and you need empty hands for that.", { target: str }),
    tool("give", "Give what you hold to another person by name or flower. Food is offered directly to a child under 5. Otherwise you set the item down beside the person. Refused food is also set down.", { person: str }, ["person"]),
  );
  if (TRACE_CLOTHING && o.age >= 3 && !o.carried) out.push(
    tool("wear", "Put on the clothing you hold. If it replaces something, you take the old item in hand."),
    tool("undress", `With empty hands, take off one item by slot: ${WORN_SLOTS.map((name, i) => `${i} ${name}`).join(", ")}.`,
      { slot: { ...int, minimum: 0, maximum: WORN_SLOTS.length - 1 } }, ["slot"]),
  );
  if (o.age >= 3) out.push(tool("use_on_person",
    `Use what you hold or your bare hands directly on another person, by name or flower. You walk to them first. You can feed someone with food, dress ${TRACE_CLOTHING ? "a child under 5 on the ground" : "a small child"} or treat a wound. Food does not heal wounds.`,
    { person: str }, ["person"]));
  if (o.age >= 10) out.push(tool("pick_up_baby", 'Pick up a child under 5 with empty hands. Use a name, a flower or "my baby" for your own baby in view. A woman aged 14 to 40 automatically nurses any hungry baby she picks up. Each pickup costs her 1 food, even if the baby refuses. The child’s food stops draining in her arms.', { person: str }, ["person"]));
  out.push(
    tool("say", `Say these words aloud. People within ${SPEECH_RADIUS_TILES} tiles hear you.${fullSpeechAt(o.age) ? " " + FULL_SPEECH_RULE : ""}`, { text: str }, ["text"]),
    tool("emote", `Show a face or gesture to people near you: ${Object.keys(EMOTES).join(", ")}.`, { name: str }, ["name"]),
    tool("wait", "Do nothing for 1 to 4 turns. You are woken early if something important happens. After you speak to someone, waiting gives them a turn to answer.", { turns: int }, ["turns"]),
  );
  if (o.age < 3 || o.carried) out.push(tool("jump", "Wriggle out of the arms of the person carrying you."));
  return out;
}

/** age-based menu changes, independent of whether the player is currently carried */
export function toolStage(age: number): number {
  if (age < 3) return 0;
  if (age < 10) return fullSpeechAt(age) ? FULL_SPEECH_AGE : 3;
  return 10;
}

// --- the request: how one well-formed call is guaranteed (docs/trace-format.md "Talking to the model")

const requiredThoughtPattern = `[^<\\n \\t][^<\\n]{0,${TRACE_THOUGHT_CHARS - 1}}\\n`;
const requiredThoughtLine = new RegExp(`^${requiredThoughtPattern}`, "u");
// End the visible field while the model is choosing its next token. The raw reply contains the whole sampled sentence.
// A newborn can otherwise start the sentence with a second, untagged tool object and copy it from history.
const singleSentencePattern = String.raw`[^<{\n \t.!?。！？][^<\n.!?。！？]{0,${TRACE_THOUGHT_CHARS - 2}}[.!?。！？]\n`;
const singleSentenceLine = new RegExp(`^${singleSentencePattern}`, "u");
// Only the upper bound differs from the decoder. Never recover extra lines, tags or sentence fragments.
const longThoughtLine = new RegExp(`^[^<\\n \\t][^<\\n]{${TRACE_THOUGHT_CHARS},}\\n`, "u");
const longSentenceLine = new RegExp(String.raw`^[^<{\n \t.!?。！？][^<\n.!?。！？]{${TRACE_THOUGHT_CHARS - 1},}[.!?。！？]\n`, "u");
const tagEnd = "}\n</tool_call>";
const tagBegin = (name: string) => `<tool_call>\n{"name": "${name}", "arguments": `;

/** Flat parameters shared by strict reply parsing and the decoder. */
function traceParameters(tool: ToolDef, speechCap?: number): ToolDef["function"]["parameters"] {
  const schema = tool.function.parameters;
  if (tool.function.name !== "say" || speechCap === undefined) return schema;
  // The native client's composition field stops accepting letters at this age's limit.
  // Keep the model-visible tool description and the recorded conversation identical.
  return { ...schema, properties: { ...schema.properties, text: { ...schema.properties.text, maxLength: speechCap } } };
}

/** Only narrow generation. Keep the tool prompt and the reader of earlier replies unchanged. */
function generationParameters(tool: ToolDef, speechCap?: number) {
  const schema = tool.function.parameters;
  if (tool.function.name === "say" && speechCap !== undefined) {
    // XGrammar's maxLength accepts raw JSON controls and is ignored alongside pattern.
    // Bound the same literal, unescaped speech here that the strict reader accepts.
    const pattern = String.raw`^[^"\\\x00-\x1f]{0,${speechCap}}$`;
    return { ...schema, properties: { ...schema.properties, text: { ...schema.properties.text, pattern } } };
  }
  if (tool.function.name !== "go" && tool.function.name !== "use") return schema;
  // XGrammar needs complete object alternatives. A named target alone is enough.
  // The coordinate form also accepts a name, in the original target, x, y order.
  return {
    anyOf: [
      { type: "object", properties: { target: schema.properties.target }, required: ["target"], additionalProperties: false },
      { ...schema, required: ["x", "y"], additionalProperties: false },
    ],
  };
}

/**
 * The structural tag that constrains a reply to: an optional thought of one line, then exactly one
 * <tool_call> block naming one of the tools with arguments that fit its schema, then the end of the turn.
 * thoughtRequired (TRACE_THOUGHT=required): the line of thought must be there, and must begin with something other
 * than a space or a tab, so it cannot be blank.
 * vLLM 0.34.0 compiles it with xgrammar (response_format type "structural_tag"). The call's text is exactly what
 * Qwen3's chat template writes for an assistant tool call, so history re-renders to the same tokens.
 */
export function traceResponseFormat(tools: ToolDef[], thoughtRequired = false, speechCap?: number, singleSentence = false): Record<string, unknown> {
  const thoughtPattern = singleSentence ? singleSentencePattern : requiredThoughtPattern;
  return {
    type: "structural_tag",
    format: {
      type: "sequence",
      elements: [
        { type: "regex", pattern: thoughtRequired ? thoughtPattern : `([^<\\n]{1,${TRACE_THOUGHT_CHARS}}\\n)?` },
        {
          type: "tags_with_separator", separator: "", at_least_one: true, stop_after_first: true,
          tags: tools.map((t) => ({
            type: "tag",
            begin: tagBegin(t.function.name),
            content: { type: "json_schema", json_schema: generationParameters(t, speechCap) },
            end: tagEnd,
          })),
        },
      ],
    },
  };
}

/**
 * The request fields of a trace decision, beside messages, model and max_tokens.
 * - text (default): tools are sent so the chat template renders them; tool_choice "none" (the server neither
 *   constrains nor parses: it needs no tool flags) or "auto" (the hermes parser splits the reply into content and
 *   tool_calls); the structural tag guarantees the single call and allows the thought before it.
 * - required (TRACE_THOUGHT=required): as text, but the grammar requires the line of thought before every call.
 * - arg (TRACE_THOUGHT=arg): the server's own guarantee, tool_choice "required" with one call; no free text can come
 *   before the call, so the thought is the first argument of every tool. Needs the server's tool flags.
 */
export function traceRequest(tools: ToolDef[], o: { toolChoice: "none" | "auto"; thought: "text" | "arg" | "required"; speechCap?: number; singleSentence?: boolean }): Record<string, unknown> {
  if (o.thought === "arg") {
    return {
      tools: tools.map((t) => ({ ...t, function: { ...t.function, strict: true, parameters: { ...t.function.parameters, additionalProperties: false } } })),
      tool_choice: "required", parallel_tool_calls: false,
    };
  }
  return { tools, tool_choice: o.toolChoice, parallel_tool_calls: false, response_format: traceResponseFormat(tools, o.thought === "required", o.speechCap, o.singleSentence) };
}

/** TRACE_THOUGHT=required: why a reply whose call came without a thought is not used (the turn is lost, as for any unreadable reply) */
export const TRACE_NO_THOUGHT = "it had no thought before the call";

// --- the reply

export interface TraceCall {
  thought: string;
  name: string;
  args: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Validate the original completion against the required-thought Qwen wire before any cleanup or permissive
 * parsing. XGrammar 0.2.8 accepts JSON whitespace inside the argument object, literal property names
 * in declaration order and integer literals for integer fields. In-game failures still get ordinary feedback.
 */
export function parseStrictTraceReply(
  r: Pick<LlmResult, "text" | "finishReason" | "toolCalls" | "reasoningText" | "reasoningTokens" | "traceEnvelopeError">,
  tools: ToolDef[], speechCap: number, singleSentence = false, recoverLongNote = false,
): ReturnType<typeof parseTraceReply> {
  const fail = (reason: string) => ({ ok: false as const, reason });
  if (r.traceEnvelopeError) return fail(r.traceEnvelopeError);
  if (r.finishReason !== "stop") return fail(`finish reason was ${r.finishReason}, expected stop`);
  if (r.toolCalls?.length) return fail("the provider returned native tool calls");
  if (r.reasoningText?.trim() || (r.reasoningTokens ?? 0) > 0) return fail("the provider returned hidden reasoning");
  if (typeof r.text !== "string") return fail("the assistant content was not a string");
  // Probes still demand a byte-for-byte grammar match. During play, validate a complete
  // oversized line and the full, untouched action before shortening the visible note.
  const normal = (singleSentence ? singleSentenceLine : requiredThoughtLine).exec(r.text)?.[0];
  const line = normal ?? (recoverLongNote ? (singleSentence ? longSentenceLine : longThoughtLine).exec(r.text)?.[0] : undefined);
  if (!line) return fail(`expected one visible thought of 1–${TRACE_THOUGHT_CHARS} characters before the call`);
  const thought = cleanText(line, Infinity);
  if (!thought) return fail("the thought had no visible text");
  const tool = tools.find((t) => r.text.startsWith(tagBegin(t.function.name), line.length));
  if (!tool || !r.text.endsWith(tagEnd)) return fail("expected exactly one complete tagged call to a tool offered this turn");
  const name = tool.function.name;
  const source = r.text.slice(line.length + tagBegin(name).length, -tagEnd.length);
  if (!source.startsWith("{") || !source.endsWith("}")) return fail(`expected the tagged argument object for ${name}`);
  let args: unknown;
  try {
    args = JSON.parse(source);
  } catch {
    return fail(`expected a single JSON argument object for ${name}`);
  }
  if (!isObj(args)) return fail(`expected an argument object for ${name}`);
  const schema = traceParameters(tool, speechCap);
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(args, key)) return fail(`missing ${name} argument ${key}`);
  }
  // The offered schemas are flat and their values are strings or integers. JSON.parse alone discards
  // duplicate/escaped keys and numeral spellings. Keep their original tokens alongside the parsed values.
  const entries = Object.entries(args);
  const tokens = source.match(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [];
  if (tokens.length !== entries.length * 2) return fail(`expected distinct primitive arguments for ${name}`);
  const fields = Object.keys(schema.properties);
  let previous = -1;
  for (const [index, [key, value]] of entries.entries()) {
    const position = fields.indexOf(key);
    if (position < 0) return fail(`undeclared ${name} argument ${key}`);
    if (position <= previous || tokens[2 * index] !== JSON.stringify(key)) return fail(`unexpected order or spelling of ${name}.${key}`);
    previous = position;
    const { type, maxLength, minimum, maximum } = schema.properties[key];
    if (type === "string" && typeof value === "string") {
      if (typeof maxLength === "number") {
        // In XGrammar 0.2.8, bounded strings contain literal characters only, including Unicode.
        if (tokens[2 * index + 1].includes("\\")) return fail(`${name}.${key} contains a JSON escape`);
        if ([...value].length > maxLength) return fail(`${name}.${key} exceeds ${maxLength} characters`);
      }
    } else if (type !== "integer" || typeof value !== "number" || !/^(?:0|-?[1-9]\d*)$/.test(tokens[2 * index + 1])) {
      return fail(`${name}.${key} must be a ${type}`);
    } else if ((typeof minimum === "number" && value < minimum) || (typeof maximum === "number" && value > maximum)) {
      return fail(`${name}.${key} is out of range`);
    }
  }
  return parsedCall(name, args, thought, 0, !normal, singleSentence);
}

/** The limit notice belongs to the result, never to the tool arguments or the saved call. */
function parsedCall(name: string, args: Record<string, unknown>, note: string, extra: number, overGrammar = false, sentence = false): ReturnType<typeof parseTraceReply> {
  const noteLimit = overGrammar ? TRACE_THOUGHT_CHARS : note.length > STORED_NOTE_CHARS ? STORED_NOTE_CHARS : 0;
  let thought = note;
  if (noteLimit) {
    // Keep the original terminator for single-sentence history. The decoder counts Unicode
    // code points. The existing storage cap is separate and cleanText avoids split surrogates.
    const end = sentence ? note.slice(-1) : "";
    if (overGrammar && Array.from(note).length > TRACE_THOUGHT_CHARS) {
      thought = Array.from(note).slice(0, TRACE_THOUGHT_CHARS - 1 - end.length).join("").trimEnd() + "…" + end;
    }
    if (thought.length > STORED_NOTE_CHARS) thought = cleanText(thought, STORED_NOTE_CHARS - end.length) + end;
  }
  return { ok: true, call: { thought, name, args }, extra, ...(noteLimit ? { noteLimit } : {}) };
}

/** A literal model choice. JSON object order and the optional private thought do not identify an action. */
export function traceCallKey(call: Pick<TraceCall, "name" | "args">): string {
  const { thought: _thought, ...args } = call.args;
  return JSON.stringify([call.name, args], (_, v) =>
    isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);
}

export const TRACE_REPEAT_NOTICE = "You already tried that exact action three times without a change. This repeat was skipped. Choose a different action.";

/** the first balanced {...} in `s` from index `from` (strings and escapes respected), or null */
function firstObject(s: string, from = 0): string | null {
  const start = s.indexOf("{", from);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

/**
 * Read a reply: a thought (optional) and one tool call. Accepted shapes: the server's parsed tool_calls (with the
 * thought in the content), or text holding a <tool_call> block with {"name", "arguments"} inside (the thought is the
 * text before it). Nothing is guessed: no call, a call that is not JSON, or one without a name is refused with the
 * reason. Of several calls the first is taken (`extra` counts the rest; the result says they were not done).
 */
export function parseTraceReply(text: string, toolCalls?: unknown): { ok: true; call: TraceCall; extra: number; noteLimit?: number } | { ok: false; reason: string } {
  const raw = (text ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "");
  const thoughtOf = (s: string) => cleanText(s.replace(/<\/?tool_call>/g, " "), Infinity);
  const finish = (name: unknown, args: unknown, thought: string, extra: number): ReturnType<typeof parseTraceReply> => {
    if (typeof name !== "string" || !name.trim()) return { ok: false, reason: "the call named no tool" };
    let a = args;
    if (typeof a === "string") {
      try {
        a = a.trim() ? JSON.parse(a) : {};
      } catch {
        return { ok: false, reason: `the arguments of ${name.trim()} were not readable` };
      }
    }
    if (a == null) a = {};
    if (!isObj(a)) return { ok: false, reason: `the arguments of ${name.trim()} were not readable` };
    let th = thought;
    // TRACE_THOUGHT=arg: the thought came as an argument
    if (typeof a.thought === "string") {
      if (!th) th = cleanText(a.thought, Infinity);
      const { thought: _t, ...rest } = a;
      a = rest;
    }
    return parsedCall(name.trim(), a as Record<string, unknown>, th, extra);
  };
  if (Array.isArray(toolCalls) && toolCalls.length) {
    const c = toolCalls[0] as { function?: { name?: unknown; arguments?: unknown } };
    return finish(c?.function?.name, c?.function?.arguments, thoughtOf(raw), toolCalls.length - 1);
  }
  const at = raw.indexOf("<tool_call>");
  if (at < 0) {
    // a bare {"name": ..., "arguments": ...} with nothing else is a call written without its tags
    const t = raw.trim();
    if (t.startsWith("{")) {
      try {
        const j = JSON.parse(t);
        if (isObj(j) && typeof j.name === "string" && (j.arguments === undefined || isObj(j.arguments))) return finish(j.name, j.arguments ?? {}, "", 0);
      } catch {
        // not a call
      }
    }
    return { ok: false, reason: t ? "it held no tool call" : "it was empty" };
  }
  const body = firstObject(raw, at);
  if (!body) return { ok: false, reason: "the tool call was cut off or not readable" };
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return { ok: false, reason: "the tool call was not readable" };
  }
  if (!isObj(j)) return { ok: false, reason: "the tool call was not readable" };
  const extra = raw.slice(at + 1).split("<tool_call>").length - 1;
  return finish(j.name, j.arguments ?? j.parameters ?? {}, thoughtOf(raw.slice(0, at)), extra);
}

/** a spoken line for comparing it with an earlier one: case, spacing and punctuation at its end are ignored */
export function sayKey(text: unknown): string {
  return typeof text === "string" ? text.toUpperCase().replace(/\s+/g, " ").trim().replace(/[\s.,!?;:'"\-]+$/, "") : "";
}

/**
 * Is the say just called (the last turn of the conversation) the same line as her previous say? `adjacent`: that say
 * was her call of the turn before, so the two came in a row.
 */
export function saidAgain(t: TraceSaved, text: unknown): { again: boolean; adjacent: boolean } {
  const key = sayKey(text);
  const isSay = (x: TraceTurn | undefined) => !!x && x.name.toLowerCase() === "say";
  for (let i = t.turns.length - 2; key && i >= 0; i--) {
    if (!isSay(t.turns[i])) continue;
    return sayKey(t.turns[i].args.text) === key ? { again: true, adjacent: i === t.turns.length - 2 } : { again: false, adjacent: false };
  }
  return { again: false, adjacent: false };
}

/**
 * Has she just thought? True when the unbroken run of think calls that ends the conversation holds a thinking turn that
 * ran (its result is not a refusal). `current`: the last turn is the call being run now and is left out (when a
 * decision is being prepared the last turn is her previous call, whose result is still in `results`).
 */
export function thoughtJustNow(t: TraceSaved, current: boolean): boolean {
  const last = t.turns.length - 1;
  for (let i = current ? last - 1 : last; i >= 0; i--) {
    const x = t.turns[i];
    if (x.name.toLowerCase() !== "think") return false;
    const told = x.world ?? (i === last ? t.results[0] ?? null : null);
    if (told != null && !/^Nothing happened/.test(told)) return true;
  }
  return false;
}

/** told to a founder with no first name when a line of hers began with I AM and she still has none afterwards */
export const TRACE_NOT_NAMED = 'That did not name you. Say "I AM" and one word.';

/** the result of a think called straight after a thinking turn (it is refused; no turns are spent) */
export const THINK_AFTER_THINK = "you have just thought; act on what you concluded before you think again";

/** JSON with a space after each comma and colon, as Qwen3's template (Python's json) writes a call's arguments */
export function spacedJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(spacedJson).join(", ")}]`;
  if (isObj(v)) return `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${JSON.stringify(k)}: ${spacedJson(x)}`).join(", ")}}`;
  return JSON.stringify(v) ?? "null";
}

/**
 * The reply as it is kept in the conversation: the thought, then the call in the form Qwen3's template writes one.
 * Always rebuilt from the parsed call, never the raw reply, so a turn reads the same in every later request.
 */
export function callText(c: TraceCall, thoughtArg = false): string {
  const args = thoughtArg && c.thought ? { thought: c.thought, ...c.args } : c.args;
  const call = `<tool_call>\n{"name": "${c.name}", "arguments": ${spacedJson(args)}}\n</tool_call>`;
  return c.thought && !thoughtArg ? `${c.thought}\n${call}` : call;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n) : undefined;
};
const NAME_LIMIT = 60, SAY_INPUT_LIMIT = FULL_SPEECH_LIMIT;
const name60 = (v: unknown) => (typeof v === "string" ? cleanText(v, NAME_LIMIT).replace(/[^A-Za-z0-9 ,.'()\-/]/g, " ").replace(/\s+/g, " ").trim() : "");

/**
 * A parsed call as an action the agent can run, or why not (a plain sentence that ends "Nothing happened: ...").
 * `tools`: the names offered this turn. A target written as coordinates ("(3, 4)") is read as x,y. A name and
 * coordinates together are both kept, for the agent to settle when the action runs.
 */
export function traceAction(call: TraceCall, tools: readonly string[]): { action: Action } | { error: string } {
  const a = call.args;
  const n = call.name.toLowerCase().replace(/[\s-]+/g, "_");
  if (!tools.includes(n)) {
    if (n === "wait") return { error: WAIT_NOTICE };
    return { error: `there is no tool called "${cleanText(call.name, 40)}". Your tools: ${tools.join(", ")}` };
  }
  // A shortened name can select a different tile, person or recipe. Speech can also write on a held item.
  // Check only fields this tool consumes. The game's separate age-based speech limit still runs as usual.
  const field = n === "say" ? "text" : n === "recall" ? "topic" :
    n === "give" || n === "use_on_person" || n === "pick_up_baby" ? "person" :
    ["go", "use", "drop", "eat"].includes(n) ? "target" : null;
  // Strip copied item labels before checking the name length. Preserve speech, notes and person names.
  const raw = field ? cleanText(a[field], Infinity) : "";
  const text = field === "target" || field === "topic" ? unlabelItem(raw) : raw;
  if (field) {
    const limit = n === "say" ? SAY_INPUT_LIMIT : NAME_LIMIT;
    if (text.length > limit) {
      const units = text.length === Array.from(text).length ? "characters" : "UTF-16 units";
      return { error: `the ${n} ${field} was too long (${text.length} ${units}). Try ${n} again with at most ${limit} ${units} in "${field}"` };
    }
  }
  const out: Action = { type: n };
  const x = num(a.x), y = num(a.y);
  let target = name60(field === "target" ? text : a.target);
  const xyIn = /^\(?\s*(-?\d{1,6})\s*,\s*(-?\d{1,6})\s*\)?$/.exec(target);
  if (x !== undefined && y !== undefined) [out.x, out.y] = [x, y];
  else if (xyIn) {
    [out.x, out.y] = [Number(xyIn[1]), Number(xyIn[2])];
    target = "";
  }
  if ((x === undefined) !== (y === undefined) && !xyIn) return { error: `${n} needs both x and y, or a target` };
  // a name given with coordinates is kept: the name wins unless a thing of that name is at the coordinates (agent.ts)
  if (target) out.target = target;
  switch (n) {
    case "look":
    case "think":
    case "wear":
    case "jump":
      return { action: { type: n } };
    case "undress": {
      const slot = typeof a.slot === "string" && /^\d$/.test(a.slot.trim()) ? Number(a.slot) : a.slot;
      if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0 || slot >= WORN_SLOTS.length)
        return { error: `undress needs a clothing slot from 0 to ${WORN_SLOTS.length - 1}` };
      return { action: { type: n, slot } };
    }
    case "recall": {
      const topic = name60(text);
      return { action: { type: "recall", ...(topic ? { what: topic } : {}) } };
    }
    case "remember": {
      // Use the existing post-cleanup UTF-16 limit. Reject before a shortened note could replace or evict one.
      const text = cleanText(a.text, Infinity);
      if (text.length > REMEMBER_CHARS) {
        return { error: `your note was too long (${text.length} characters). Nothing was saved. Try again with ${REMEMBER_CHARS} characters or fewer` };
      }
      return text ? { action: { type: "remember", text } } : { error: "remember needs the text to save" };
    }
    case "set_goal": {
      const text = cleanGoal(a.text);
      return text ? { action: { type: "goal", text } } : { error: "set_goal needs the text of the goal" };
    }
    case "go":
      return out.target || out.x !== undefined ? { action: out } : { error: "go needs a target, or x and y" };
    case "use":
      // (an "item" is not read: the first real-model run used it for the thing in hand, which is used anyway)
      return out.target || out.x !== undefined ? { action: out } : { error: "use needs a target, or x and y" };
    case "drop":
    case "eat":
      if (n === "eat") {
        delete out.x;
        delete out.y;
      }
      return { action: out };
    case "give":
    case "use_on_person":
    case "pick_up_baby": {
      const who = name60(a.person);
      return who ? { action: { type: n, who } } : { error: `${n} needs a person, by name or flower` };
    }
    case "say": {
      const text = cleanText(a.text, SAY_INPUT_LIMIT);
      return text ? { action: { type: "say", text } } : { error: "say needs the words to say" };
    }
    case "emote": {
      const w = typeof a.name === "string" ? a.name.trim().replace(/^\//, "").replace(/[^A-Za-z]/g, "").toLowerCase() : "";
      return w in EMOTES ? { action: { type: "emote", name: w } } : { error: `emote needs one of: ${Object.keys(EMOTES).join(", ")}` };
    }
    case "wait":
      return { action: { type: "wait", turns: Math.min(Math.max(num(a.turns) ?? 1, 1), 4) } };
    default:
      return { error: `there is no tool called "${cleanText(call.name, 40)}"` };
  }
}

// --- the conversation

/** One turn: the agent's call, then the world's message about it (null until that message is built and answered). */
export interface TraceTurn {
  thought: string;
  name: string;
  args: Record<string, unknown>;
  world: string | null;
  /** who she is and one look as of that world message, with its closing line: the opening if the window is cut here */
  snap: string | null;
  /** A recipe selected or refreshed at this call. Null marks a manual close or a finished craft. */
  recipe?: TraceRecipe | null;
}

export interface TraceRecipe {
  title: string;
  /** Preserve the displayed page across history cuts while matching the unmarked title. */
  markedFood?: true;
  steps: string[];
  /** An earlier, actually read lookup, retained across component lookups. */
  parent?: { title: string; steps: string[] };
}

export const WAIT_NOTICE = "You have waited too much lately. Go do something productive.";
const WAIT_WINDOW = 12;
const WAIT_MAX = 5;

/** Count the previous eleven accepted choices when deciding whether to offer a twelfth. */
export function waitLimited(trace: TraceSaved | null): boolean {
  return (trace?.recentWaits?.filter(Boolean).length ?? 0) >= WAIT_MAX;
}

export function trackChoice(trace: TraceSaved, wait: boolean): void {
  trace.recentWaits = [...(trace.recentWaits ?? []), wait].slice(1 - WAIT_WINDOW);
}

/** Saved with the life so a restart continues the same conversation. */
export interface TraceSaved {
  /** Successful forced thinking turns in this episode only, never inherited by a new life. */
  loopRecord?: LoopRecord;
  /** One flag per recent accepted choice from age three onward. A multi-turn wait counts once. */
  recentWaits?: boolean[];
  v: 1;
  opening: string | null;
  /** Her actively consulted recipe, and the one known at the start of this particular window. */
  recipe?: TraceRecipe;
  openingRecipe?: TraceRecipe;
  turns: TraceTurn[];
  /** turns dropped from the window so far, and how many times it was cut */
  dropped: number;
  cuts: number;
  /** what her actions did since her last message, as sentences: the start of the next one */
  results: string[];
  /** what she has seen and been told (traceview.ts) */
  mem: TraceMemory;
  /** the token gauge as of her last answered message (TokenGauge), so a restart goes on from it */
  gauge?: { ratio: number; margin: number };
  /** One temporary view per continuous hunger advisory. Absent on older saves. */
  briefMemory?: { cue: string } | "used";
  /** Consecutive unproductive choices for this life, independent of the size of the model's history window. */
  repeatGuard?: { key: string; count: number; stage?: number; conditions?: string; lookAt?: string; listeners?: number[]; spoken?: string; heardBy?: string[] };
}

export const emptyTrace = (): TraceSaved => ({ v: 1, opening: null, turns: [], dropped: 0, cuts: 0, results: [], mem: emptyMemory() });

/** Record a deliberate lookup (or close) on its own turn. Returns true when the selection was already in effect. */
export function selectTraceRecipe(t: TraceSaved, recipe: TraceRecipe | null): boolean {
  const turn = t.turns.at(-1);
  const repeated = t.recipe?.title === recipe?.title;
  if (!recipe && repeated) return true;
  if (!turn || turn.name !== "recall") throw new Error("Only a recall turn can change the open recipe");
  turn.recipe = recipe;
  if (recipe) t.recipe = recipe;
  else delete t.recipe;
  return repeated;
}

/** Record completion on the use turn so the closed page stays closed after a history cut. */
export function finishTraceRecipe(t: TraceSaved, products: readonly string[]): void {
  const turn = t.turns.at(-1);
  const title = t.recipe?.title;
  if (!title || turn?.name !== "use" || !products.includes(title)) return;
  const item = t.recipe?.markedFood ? title + FOOD_SUFFIX : title;
  turn.recipe = null;
  delete t.recipe;
  t.results.push(`You made ${item}. The ${title} recipe is closed. Recall ${title} to reopen it.`);
}

function isTraceRecipe(r: unknown): r is TraceRecipe {
  const page = (x: unknown): x is TraceRecipe =>
    isObj(x) && (x.markedFood === undefined || x.markedFood === true) && typeof x.title === "string" && !!x.title && Array.isArray(x.steps) && x.steps.length > 0 && x.steps.every(s => typeof s === "string");
  return page(r) && (r.parent === undefined || (page(r.parent) && !("parent" in r.parent) && r.parent.title !== r.title));
}

/** a saved conversation read back: null unless it has the shape this build writes */
export function readTrace(v: unknown): TraceSaved | null {
  if (!isObj(v) || v.v !== 1 || !Array.isArray(v.turns) || !(v.opening === null || typeof v.opening === "string")) return null;
  const turns: TraceTurn[] = [];
  for (const t of v.turns) {
    if (!isObj(t) || typeof t.name !== "string" || !isObj(t.args)) return null;
    turns.push({ thought: typeof t.thought === "string" ? t.thought : "", name: t.name, args: t.args, world: typeof t.world === "string" ? t.world : null, snap: typeof t.snap === "string" ? t.snap : null, ...(t.recipe === null || isTraceRecipe(t.recipe) ? { recipe: t.recipe } : {}) });
  }
  // only the last turn may still wait for its world message
  if (turns.slice(0, -1).some((t) => t.world == null)) return null;
  const results = Array.isArray(v.results) ? v.results.filter((x): x is string => typeof x === "string") : [];
  const g = isObj(v.gauge) && Number(v.gauge.ratio) > 0 && Number(v.gauge.margin) > 0 ? { gauge: { ratio: Math.min(0.6, Math.max(0.15, Number(v.gauge.ratio))), margin: Math.min(1.5, Math.max(1.03, Number(v.gauge.margin))) } } : {};
  const brief = v.briefMemory;
  const briefMemory = brief === "used" ? "used" as const :
    isObj(brief) && typeof brief.cue === "string" && brief.cue && !brief.cue.includes("\n") ? { cue: brief.cue } : undefined;
  const r = v.repeatGuard;
  const repeatGuard = isObj(r) && typeof r.key === "string" && typeof r.count === "number" && Number.isSafeInteger(r.count) && r.count >= 0
    ? { key: r.key, count: r.count, ...(typeof r.spoken === "string" ? { spoken: r.spoken } : {}),
        ...(typeof r.stage === "number" ? { stage: r.stage } : {}),
        ...(typeof r.conditions === "string" ? { conditions: r.conditions } : {}),
        ...(typeof r.lookAt === "string" ? { lookAt: r.lookAt } : {}),
        ...(Array.isArray(r.listeners) ? { listeners: r.listeners.filter((id): id is number => typeof id === "number") } : {}),
        ...(Array.isArray(r.heardBy) ? { heardBy: r.heardBy.filter((id): id is string => typeof id === "string") } : {}) }
    : undefined;
  const loopRecord = readLoopRecord(v.loopRecord, (Number(v.dropped) || 0) + turns.length);
  return { v: 1, opening: v.opening as string | null, turns, dropped: Number(v.dropped) || 0, cuts: Number(v.cuts) || 0, results, mem: readMemory(v.mem), ...g,
    ...(loopRecord ? { loopRecord } : {}),
    ...(Array.isArray(v.recentWaits) && v.recentWaits.every((x) => typeof x === "boolean")
      ? { recentWaits: v.recentWaits.slice(1 - WAIT_WINDOW) } : {}),
    ...(briefMemory ? { briefMemory } : {}),
    ...(repeatGuard ? { repeatGuard } : {}), ...(isTraceRecipe(v.recipe) ? { recipe: v.recipe } : {}), ...(isTraceRecipe(v.openingRecipe) ? { openingRecipe: v.openingRecipe } : {}) };
}

/** "Your earlier years:" as the opening and recall show it ("" when there are none) */
export function yearsText(years: readonly { from: number; to: number; text: string }[]): string {
  if (!years.length) return "";
  return `Your earlier years:\n${years.map((y) => `- ${y.to > y.from ? `Ages ${y.from} to ${y.to}` : `Age ${y.from}`}: ${y.text}`).join("\n")}`;
}

/**
 * Compare the actual calls and the first line of their receipts. Count only
 * sequences with a failed interaction or a repeated pick-up and put-down.
 * A whole lap of walking, crafting, feeding or talking is never sufficient.
 */
function compactPairs(opening: string, turns: TraceTurn[], draft: string) {
  const steps = turns.map((t) => {
    if (!["use", "drop", "go", "recall"].includes(t.name) || t.recipe !== undefined) return null;
    const line = (t.world ?? draft).split("\n", 1)[0]!;
    const failed = (t.name === "use" || t.name === "drop") && line.startsWith("Nothing happened:");
    const pickup = t.name === "use" && /^(?:You|You walked .+ and) picked up the .+\.$/.test(line);
    const drop = t.name === "drop" && /^You put the .+ down at \(-?\d+, -?\d+\)\.$/.test(line);
    if (!failed && !pickup && !drop && t.name !== "go" && t.name !== "recall") return null;
    return { key: traceCallKey(t) + "\n" + line, failed, pickup, drop };
  });
  const out: TraceTurn[] = [];
  // Pair left to right so a third repetition does not rewrite the first pair.
  for (let i = 0; i < turns.length;) {
    let size = 0;
    for (let p = 1; p <= 8 && i + 2 * p <= turns.length; p++) {
      if (!steps[i + p - 1]) break;
      if (steps[i]!.key !== steps[i + p]?.key) continue;
      if (turns[i + p - 1]!.world == null) continue;
      const lap = steps.slice(i, i + p);
      if (!lap.every((step, j) => step!.key === steps[i + p + j]?.key)) continue;
      if (lap.some(s => s!.failed) || (lap.some(s => s!.pickup) && lap.some(s => s!.drop))) {
        size = p;
        break;
      }
    }
    if (!size) {
      out.push(turns[i++]!);
      continue;
    }
    // Keep the second lap in full, including its current draft. Preserve every
    // update following the first copy of a receipt, even speech and timers.
    const recap = ["Same " + size + "-step sequence ×2."];
    for (let j = 0; j < size; j++) {
      const rest = (turns[i + j]!.world ?? draft).split("\n").slice(1).join("\n");
      if (rest) recap.push("First pass, after step " + (j + 1) + ":\n" + rest);
    }
    recap.push("Second pass follows.");
    const note = "\n\n" + recap.join("\n");
    const previous = out.at(-1);
    if (previous) out[out.length - 1] = { ...previous, world: previous.world + note };
    else opening += note;
    out.push(...turns.slice(i + size, i + 2 * size));
    i += 2 * size;
  }
  return { opening, turns: out };
}

// Keep a complete transcript around conversation, reflection and care alerts.
const careOrReflection = /\b(?:you are thinking|you thought for|baby|babies|birth|crying|nurs(?:e|ing)|hungry|starving|wound(?:ed)?|bleeding|died)\b/i;
const keepThoughts = (text: string) => careOrReflection.test(text) || /\b(?:said|cried|says) "|\bread aloud\b/i.test(text);

/**
 * Only repeated *text* in the current window. Require three complete, consecutive
 * laps of identical calls and thoughts ending at the latest call. Keep the first
 * full lap, even if the window starts partway through the original sequence.
 * A changed outcome is still shown verbatim and no judgement is made about it.
 */
function duplicateThoughtStart(t: TraceSaved, draft: string): number {
  const n = t.turns.length;
  if (n < 3 || keepThoughts(draft) || keepThoughts(t.turns[n - 1]!.world ?? "")) return n;
  const reverse: string[] = [];
  let firstUse = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    const turn = t.turns[i]!;
    if (!["use", "drop", "go", "look"].includes(turn.name) || !turn.thought || turn.recipe !== undefined || "thought" in turn.args) break;
    const before = i ? t.turns[i - 1]!.world : t.opening;
    if (!before || keepThoughts(before) || keepThoughts(turn.thought)) break;
    if (turn.name === "use" && firstUse === Infinity) firstUse = n - i;
    reverse.push(traceCallKey(turn) + "\n" + turn.thought);
  }
  for (let p = firstUse; p <= 16 && 3 * p <= reverse.length; p++) {
    let size = p;
    while (size < reverse.length && reverse[size] === reverse[size - p]) size++;
    if (size >= 3 * p) return n - size + p;
  }
  return n;
}

/**
 * Find the shortest exact tool-call period ending at the last turn. Speech
 * and lookups can recur inside it but retain their complete text. Each slot
 * keeps every distinct rationale once, even if two slots use the same tool
 * and arguments. The result is local to this rendering of the visible window.
 */
function duplicateLapThoughts(t: TraceSaved, draft: string): Set<number> | undefined {
  const n = t.turns.length;
  if (n < 9 || careOrReflection.test(draft) || careOrReflection.test(t.turns[n - 1]!.world ?? "")) return;
  const reverse: string[] = [];
  let firstUse = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    const turn = t.turns[i]!;
    if (!["use", "go", "look", "drop", "say", "recall"].includes(turn.name) || "thought" in turn.args) break;
    const before = i ? t.turns[i - 1]!.world : t.opening;
    if (!before || careOrReflection.test(before)) break;
    if (turn.name === "use" && firstUse === Infinity) firstUse = n - i;
    reverse.push(traceCallKey(turn));
  }
  for (let p = firstUse; p <= 16 && 3 * p <= reverse.length; p++) {
    let size = p;
    while (size < reverse.length && reverse[size] === reverse[size - p]) size++;
    if (size < Math.max(9, 3 * p)) continue;
    const seen = Array.from({ length: p }, () => new Set<string>());
    const omit = new Set<number>();
    for (let i = n - size; i < n; i++) {
      const turn = t.turns[i]!;
      if (turn.name === "say" || turn.name === "recall" || !turn.thought || keepThoughts(turn.thought)) continue;
      if (typeof turn.args.target === "string" && careOrReflection.test(turn.args.target)) continue;
      const slot = seen[i % p]!;
      if (slot.has(turn.thought)) omit.add(i);
      else slot.add(turn.thought);
    }
    return omit;
  }
}

// A use can succeed at walking and still fail at the destination. Only the
// game's coordinate-bearing prefix identifies where the player actually stopped.
function useWalk(turn: TraceTurn, receipt: string): string {
  return turn.name === "use" ? /^You walked (?:1 tile|(?:[2-9]|[1-9]\d+) tiles) to \(-?\d+, -?\d+\)\. /.exec(receipt)?.[0] ?? "" : "";
}

/**
 * Earlier copies of the same refused physical action in this request, by original
 * turn index. Check the receipt itself, never a caption, quotation or later line.
 * A changed outcome for that call starts a fresh run. Keep the last copy even
 * while a think call is pending. No inferred failures from waiting or walking.
 */
export function hiddenFailedTurns(t: TraceSaved, draft: string): Set<number> {
  const hidden = new Set<number>();
  if (!t.opening || t.turns.length < 2) return hidden;
  const last = new Map<string, { index: number; outcome: string }>();
  const hand = (s: string) => /^Hands: (.+?)\. Food: /.exec(s.slice(s.lastIndexOf("\n") + 1))?.[1];
  for (const [i, turn] of t.turns.entries()) {
    if (!["use", "drop", "go", "eat"].includes(turn.name)) continue;
    const key = traceCallKey(turn);
    const receipt = turn.world ?? (i === t.turns.length - 1 ? draft : "");
    const line = receipt.split("\n", 1)[0];
    const walk = useWalk(turn, line);
    if (turn.recipe !== undefined || !/^Nothing happened: \S/.test(line.slice(walk.length)) ||
        /play was interrupted|your reply |by the time you acted|last changed the tile/.test(line) ||
        "error" in traceAction(turn, [turn.name])) {
      last.delete(key);
      continue;
    }
    // The same named target and refusal in another place or with a different
    // tool need not describe the same problem. Snapshots stay off the wire.
    const before = i ? t.turns[i - 1].snap : t.opening;
    const place = before?.match(/^You are at \(-?\d+, -?\d+\) on .+$/m)?.[0];
    const hands = hand(receipt);
    if (!before || !place || !hands || hand(before) !== hands) {
      last.delete(key);
      continue;
    }
    // Compare the complete first line, including any walk.
    const outcome = JSON.stringify([line, place, hands]);
    const previous = last.get(key);
    if (previous?.outcome === outcome) hidden.add(previous.index);
    last.set(key, { index: i, outcome });
  }
  return hidden;
}

type TraceFilters = { hideFailedRepeats?: boolean; repeatedWork?: boolean };
type TraceTextOptions = TraceFilters & {
  toolResponse: boolean; thoughtArg?: boolean; loopCompression?: boolean; callsOnly?: boolean;
  compactThoughts?: boolean; compactLaps?: boolean;
  savedNotes?: string;
};

/** Use original indices for both the pickup routes and the independent
 * exact-failure filter so surviving calls retain their lifetime IDs. */
function visiblePairs(t: TraceSaved, draft: string, o: TraceFilters) {
  const work = o.repeatedWork ? repeatedWorkView(t, draft) : undefined;
  const hidden = o.hideFailedRepeats ? hiddenFailedTurns(t, draft) : new Set<number>();
  for (const i of work?.hidden ?? []) hidden.add(i);
  for (const i of work?.resultsOnly ?? []) hidden.add(i);
  const workCount = work ? work.hidden.size + work.resultsOnly.size : 0;
  const omitted = {
    ...(workCount ? { hiddenRepeatedWork: workCount } : {}),
    ...(hidden.size > workCount ? { hiddenFailedRepeats: hidden.size - workCount } : {}),
  };
  let opening = t.opening!;
  if (!hidden.size) return { opening, turns: t.turns, hidden, omitted };
  const turns = t.turns.slice();
  let prior = -1;
  for (const [i, turn] of turns.entries()) {
    if (!hidden.has(i)) {
      prior = i;
      continue;
    }
    let update: string;
    if (work?.resultsOnly.has(i)) {
      // Keep the entire latest result, including the pending observation.
      // It follows the recap in the previous result or the opening.
      update = "\n\n" + (turn.world ?? draft);
    } else if (work?.hidden.has(i)) {
      const recap = work.recaps.get(i);
      if (!recap) continue;
      update = "\n\n" + recap;
    } else {
      const receipt = turn.world!;
      const start = receipt.indexOf("\n");
      update = "\n\n" + useWalk(turn, receipt) + "[Repeated failed action omitted.]" + (start < 0 ? "" : receipt.slice(start));
    }
    if (prior < 0) opening += update;
    else turns[prior] = { ...turns[prior], world: turns[prior].world + update };
  }
  return { opening, turns, hidden, omitted };
}

type TracePairs = ReturnType<typeof visiblePairs>;

/** Build the canonical transcript and its native counterpart from one
 * request-local selection. Each retry after a cut gets a fresh selection. */
export function renderTrace(system: string, t: TraceSaved, draft: string, o: TraceTextOptions) {
  let pairs: TracePairs = o.loopCompression && t.opening != null
    ? { ...compactPairs(t.opening, t.turns, draft), hidden: new Set<number>(), omitted: {} }
    : visiblePairs(t, draft, o);
  // Compose after history selection. This note list belongs to this request,
  // never to the saved opening or an earlier tool result.
  if (o.savedNotes) {
    const prefix = o.savedNotes + "\n\n";
    if (t.opening == null) draft = prefix + draft;
    else pairs = { ...pairs, opening: prefix + pairs.opening };
  }
  return {
    messages: textMessages(system, t, draft, o, pairs),
    native: (cache: boolean) => nativeMessages(system, t, draft, cache, pairs),
    omitted: pairs.omitted,
  };
}

export function traceMessages(system: string, t: TraceSaved, draft: string, o: TraceTextOptions): ChatMessage[] {
  return renderTrace(system, t, draft, o).messages;
}

// A lone ":" can become the template for every subsequent action note.
// Filter only the replay, preserving the original reply and the tool result.
function hasReplayNote(text: string): boolean {
  return /[^\s\p{P}\p{Cf}]/u.test(text);
}

/**
 * The messages of one request: the system prompt, the opening, then each call and its result, then `draft`, the world
 * message being answered now. toolResponse: results go inside <tool_response> tags in a user turn, exactly what
 * Qwen3's template writes for a tool message (the opening is a plain user message either way).
 */
function textMessages(system: string, t: TraceSaved, draft: string, o: TraceTextOptions, pairs: TracePairs): ChatMessage[] {
  const result = (s: string) => (o.toolResponse ? `<tool_response>\n${s}\n</tool_response>` : s);
  const out: ChatMessage[] = [{ role: "system", content: system }];
  if (t.opening == null) return [...out, { role: "user", content: draft }];
  const { opening, turns, hidden } = pairs;
  out.push({ role: "user", content: opening });
  const textOnly = !o.thoughtArg && !o.loopCompression && !o.callsOnly;
  const omitFrom = textOnly && o.compactThoughts && !o.compactLaps ? duplicateThoughtStart(t, draft) : turns.length;
  const duplicateLaps = textOnly && o.compactLaps ? duplicateLapThoughts(t, draft) : undefined;
  for (const [i, turn] of turns.entries()) {
    if (hidden.has(i)) continue;
    const omit = o.callsOnly || i >= omitFrom || duplicateLaps?.has(i) || !hasReplayNote(turn.thought);
    out.push({ role: "assistant", content: callText(omit ? { ...turn, thought: "" } : turn, o.thoughtArg) });
    out.push({ role: "user", content: result(turn.world ?? draft) });
  }
  return out;
}

/**
 * TRACE_WIRE=native: the same conversation as native tool messages, for a model served with tool calling of its own
 * (Claude through OpenRouter): each call is an assistant message with one tool_calls entry (the thought as its
 * content), each result a tool message. The call ids are the turns' numbers in the life, so a turn has the same id
 * in every request and after a cut. cache: the system prompt and the last message carry a cache breakpoint
 * (cache_control ephemeral, OpenRouter's format for Anthropic), so each request reads the conversation up to the
 * previous turn from the provider's cache and writes only the new turn.
 */
export function traceNativeMessages(system: string, t: TraceSaved, draft: string, o: TraceFilters & { cache: boolean }): unknown[] {
  return nativeMessages(system, t, draft, o.cache, visiblePairs(t, draft, o));
}

function nativeMessages(system: string, t: TraceSaved, draft: string, cache: boolean, pairs: TracePairs): unknown[] {
  const mark = (text: string) => (cache ? [{ type: "text", text, cache_control: { type: "ephemeral" } }] : text);
  const out: Record<string, unknown>[] = [{ role: "system", content: mark(system) }];
  if (t.opening == null) return [...out, { role: "user", content: mark(draft) }];
  const { opening, turns, hidden } = pairs;
  // The last world message may now be the opening or an earlier tool result.
  let last = turns.length - 1;
  while (last >= 0 && hidden.has(last)) last--;
  out.push({ role: "user", content: last < 0 ? mark(opening) : opening });
  turns.forEach((turn, i) => {
    if (hidden.has(i)) return;
    const id = `call_${t.dropped + i + 1}`;
    out.push({ role: "assistant", content: hasReplayNote(turn.thought) ? turn.thought : null, tool_calls: [{ id, type: "function", function: { name: turn.name, arguments: JSON.stringify(turn.args) } }] });
    out.push({ role: "tool", tool_call_id: id, content: i === last ? mark(turn.world ?? draft) : turn.world ?? draft });
  });
  return out;
}

/**
 * TRACE_WIRE=native: the request fields beside the messages. The tools are the same list as native definitions. The
 * model may write a short thought as text and must then call one tool; a forced tool choice ("required") would allow
 * no text before the call (Anthropic prefills the call), so the choice is "auto" with parallel calls off, and a reply
 * without a call costs the turn like any unreadable reply. TRACE_NATIVE_TOOL_CHOICE=required asks for a forced call
 * all the same (OpenAI-style tool_choice "required"), for a model and provider that take it.
 */
export function traceNativeRequest(tools: ToolDef[], toolChoice: "auto" | "required" = "auto"): Record<string, unknown> {
  return { tools, tool_choice: toolChoice, parallel_tool_calls: false };
}

/** TRACE_WIRE=native: said once, within the same decision, to a model that answered with words and no tool call */
export const TRACE_CALL_REMINDER = "You act only by calling a tool. Call one tool now.";

/**
 * The model answered `draft` with `call`: both join the conversation. Past `max` finished turns the oldest are dropped
 * in one step so `keep` remain, and the opening becomes `years` plus who she was and what she saw at the last dropped
 * turn (its snap). Returns how many turns were dropped (0 = none).
 */
export function commitTurn(t: TraceSaved, draft: string, snap: string, call: TraceCall, o: { max: number; keep: number; years: string }): number {
  if (t.opening == null) t.opening = draft;
  else {
    const last = t.turns.at(-1);
    if (last && last.world == null) {
      last.world = draft;
      // The current answer gets the full lookup. Save just its receipt when
      // the same recipe is already in the cached prefix. Keep all other facts.
      if (last.recipe) {
        const earlier = t.turns.slice(0, -1).reverse().find(turn => turn.recipe !== undefined);
        const anchor = earlier ? earlier.recipe : t.openingRecipe;
        const rows = last.recipe.steps.join("\n");
        if (anchor?.title === last.recipe.title && anchor.steps.join("\n") === rows) {
          const heading = `You are keeping the ${last.recipe.title} recipe open.`;
          last.world = draft.replace(heading + "\n" + rows, heading);
          if (last.world !== draft) delete last.recipe;
        }
      }
      last.snap = snap;
    }
  }
  t.turns.push({ thought: call.thought, name: call.name, args: call.args, world: null, snap: null });
  return cutWindow(t, o);
}

// --- the token budget: the window is cut before a request would not fit the model's context

/** the characters a request sends: its messages and its tool list */
export function requestChars(messages: readonly { content: string }[], tools: readonly ToolDef[]): number {
  return messages.reduce((n, m) => n + m.content.length + 12, 0) + JSON.stringify(tools).length;
}

/**
 * Prompt tokens from characters, learned from what the server reports for each request (usage.prompt_tokens over the
 * characters sent). Starts on the high side (0.32 tokens a character; Qwen3 measured 0.25 to 0.29 on these
 * conversations) and adds a margin, so a request judged to fit does fit.
 */
export class TokenGauge {
  ratio = 0.32;
  /** the margin on top of the ratio: widened each time the server refuses a request the gauge judged to fit */
  margin = 1.03;
  observe(chars: number, promptTokens: number) {
    if (chars > 0 && promptTokens > 0) this.ratio = Math.min(0.6, Math.max(0.15, promptTokens / chars));
  }
  /** the server refused a request as too long: the estimate was too low. Kept when later replies set the ratio again */
  refused() {
    this.margin = Math.min(1.5, this.margin * 1.1);
  }
  estimate(chars: number): number {
    return Math.ceil(chars * this.ratio * this.margin) + 64;
  }
}

function openRecipeText(recipe: TraceRecipe): string {
  return parentText(recipe) + `Your open recipe: ${recipe.title}${recipe.markedFood ? FOOD_SUFFIX : ""}.\n${recipe.steps.join("\n")}\n\n`;
}

/** Show just the last deliberately opened page. Only remove a generated block
 * with a matching recall record. Keep original logs, notes, dialogue, the rest of
 * each result and the historical boundary used for the next cut unchanged. */
export function singleRecipeView(t: TraceSaved): TraceSaved {
  let last = t.turns.length - 1;
  while (last >= 0 && t.turns[last].recipe === undefined) last--;
  if (last < 0) return t;
  const opening = t.opening && t.openingRecipe
    ? t.opening.replace(openRecipeText(t.openingRecipe), "") : t.opening;
  const turns = t.turns.map((turn, i) => {
    if (i >= last || turn.name !== "recall" || !turn.recipe || !turn.world) return turn;
    const page = openRecipeText(turn.recipe).trimEnd();
    const world = turn.world.replace(page, `You looked up the ${turn.recipe.title} recipe.`);
    return world === turn.world ? turn : { ...turn, world };
  });
  return { ...t, opening, turns };
}

/** Only while fitting a request with the complete recipe in its latest result.
 * Omit matching older steps without rewriting saved turns, snapshots or calls. */
export function withoutEarlierRecipeSteps(t: TraceSaved, draft: string): TraceSaved {
  const current = t.turns.at(-1);
  if (!current?.recipe || current.world != null) return t;
  const { title, steps } = current.recipe;
  const rows = "\n" + steps.join("\n");
  if (!draft.includes(rows)) return t;
  const omit = (text: string) => text.replace(rows, "\n[Earlier recipe steps omitted.]");
  const opening = t.opening && t.openingRecipe?.title === title ? omit(t.opening) : t.opening;
  const turns = t.turns.map(turn => turn.recipe?.title === title && turn.world?.includes(rows)
    ? { ...turn, world: omit(turn.world) } : turn);
  return opening === t.opening && turns.every((turn, i) => turn === t.turns[i]) ? t : { ...t, opening, turns };
}

/** A full lookup can exceed context alongside the old opening, even on
 * refresh. The pending selection supplies the next anchor after a cut. */
export function releaseSupersededRecipe(t: TraceSaved): boolean {
  const old = t.openingRecipe;
  if (!old || !t.opening || t.turns.at(-1)?.recipe === undefined) return false;
  t.opening = t.opening.replace(openRecipeText(old), "");
  delete t.openingRecipe;
  return true;
}

/**
 * Cut the window until the request fits: `estimate()` is the prompt tokens of the request as it would go out now,
 * `budget` the room its reply needs (400 for an ordinary turn, the full thinking budget for a thinking turn), `limit` the
 * model's context (LLM_MAX_MODEL_LEN; 0 = unknown: nothing is cut here). Each cut drops the oldest third of the turns in
 * one step, so cuts stay rare and the server's prefix cache is rebuilt once. Returns the turns dropped.
 */
export function fitWindow(t: TraceSaved, o: { limit: number; budget: number; estimate: () => number; years: string; beforeCut?: () => boolean }): number {
  if (!(o.limit > 0)) return 0;
  let dropped = 0;
  for (let i = 0; i < 12 && o.estimate() + o.budget > o.limit; i++) {
    if (o.beforeCut?.()) continue;
    const done = t.turns.filter((x) => x.world != null).length;
    if (done < 1) {
      releaseSupersededRecipe(t);
      break;
    }
    const keep = Math.floor((done * 2) / 3);
    const n = cutWindow(t, { max: keep, keep, years: o.years });
    if (!n) break;
    dropped += n;
  }
  return dropped;
}

/** Drop the oldest finished turns in one step when there are more than `max`; `keep` remain. Returns how many went. */
export function cutWindow(t: TraceSaved, o: { max: number; keep: number; years: string }): number {
  const done = t.turns.filter((x) => x.world != null).length;
  if (done <= o.max) return 0;
  const n = done - Math.max(0, Math.min(o.keep, o.max));
  const gone = t.turns.splice(0, n);
  const snap = gone.at(-1)!.snap ?? gone.at(-1)!.world ?? "";
  // Replay selection changes up to this historical boundary. A lookup on a surviving
  // (or future) turn must never put its recipe in an earlier opening.
  for (const turn of gone) if (turn.recipe !== undefined) {
    if (turn.recipe) t.openingRecipe = turn.recipe;
    else delete t.openingRecipe;
  }
  const recipe = t.openingRecipe;
  const opening = recipe ? openRecipeText(recipe) + snap : snap;
  t.opening = o.years ? `${o.years}\n\n${opening}` : opening;
  t.dropped += n;
  t.cuts++;
  return n;
}

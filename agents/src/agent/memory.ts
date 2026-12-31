import { evidence as eventExcerpts, excerptSystem } from "./evidence.ts";
// Yearly notes by a separate note-taker (replaces the per-turn notebook).
// Every N of the agent's turns (a game year under the turn clock: N * the turn
// length of the game-paced clock; otherwise N decisions) a background call to
// the agents' own model, under a third-person "note-taker" system prompt,
// rewrites the notes of this life from the previous notes plus a transcript
// of the year: the agent's actions and their results, what it saw nearby
// (people, others' doings, animals, births, deaths, naming), game notices,
// and what others said, labelled as claims. The agent's own thoughts are left
// out: summarized, plans and guesses came back as facts. Fire and forget: it
// never delays a decide or act phase, and at most one is in flight per agent.
// A failure, timeout, reply cut by the token limit or reply that is reasoning
// keeps the old notes and the year's transcript for the next try.
//
// Year lines (MEMORY_SUMMARY=years) reuse the same transcript and schedule:
// each completed year becomes ONE line of facts from that year's transcript
// alone (no earlier lines in the input, so nothing compounds), shown as YOUR
// PAST YEARS, the last MEMORY_YEAR_LINES of them. A failed year is retried on
// the next decisions (up to YEAR_LINE_TRIES) and then dropped, never merged
// into the next year. Saved per agent for the current life, like kept.ts.
//
// Year blocks (MEMORY_YEAR_BLOCKS=1, on top of year lines): the page shows blocks
// of MEMORY_BLOCK_YEARS years instead of single years, the last MEMORY_YEAR_LINES
// of them, so what is shown stops growing. The year lines are still written as
// above and kept; each time one lands, the block it belongs to is written again
// from that block's year lines alone (one more background call; a block of one
// year is that year's line). Blocks start when the person becomes a child: the
// first runs from birth to age 3 + MEMORY_BLOCK_YEARS (the baby years are folded
// into it and never shown on their own), an Eve's from the age she starts at.
// In trace mode with LIFE_STAGES, the agent resets this record at age three.
// Its first retained block then starts at three. Blocks are saved with year lines.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ChatMessage, LlmResult } from "./llm.ts";
import { cleanText } from "../safety.ts";
import { loopMemoryMatch } from "./kept.ts";

/** the notes' headings, in order; a heading with no lines under it is dropped */
export const NOTE_HEADINGS = ["What worked", "What didn't work", "What you learned", "Major life events", "Novel situations"];

export const SUMMARY_SYSTEM =
  `You keep the memory notes for a player in a survival game. From their previous notes and the transcript of their last year, write their notes for this life in second person ("you"), at most 10 short lines under these headings, only what the transcript supports: ${NOTE_HEADINGS.join(" / ")}. Facts only, no advice or plans. Say what people said as said, not as fact. Keep what still matters from the previous notes. If the player asked you to remember things, include them unless the transcript shows they are wrong; for them you may use up to 3 more lines. Reply with the headings and the lines only: each heading on its own line ending with ":", then its lines starting with "- ".`;

/** fact lines in the notes (headings not counted) */
export const MEMORY_MAX_LINES = 10;
/** extra fact lines allowed when the player asked to remember things (one per item, up to this) */
export const REMEMBER_EXTRA_LINES = 3;
/** "remember" items kept between notes updates (oldest dropped first) */
export const REMEMBER_MAX = 8;
export const MEMORY_LINE_CHARS = 160;
/** a year line's length (models write ~170-200; 160 cut the outcome off the end) */
export const YEAR_LINE_CHARS = 240;
/** input budget for the transcript plus the previous notes (~3,000 tokens at ~4 chars per token) */
export const SUMMARY_INPUT_CHARS = 12_000;
export const SUMMARY_TIMEOUT_MS = 95_000;
/** visible reply room for the notes: 10 lines of 160 chars (13 with remember items) and 5 headings at ~3 chars per token */
export const SUMMARY_REPLY_TOKENS = 800;

const EVIDENCE_RULES =
  'Keep who did what and whether it worked, failed or remained unfinished. Only report success when the record shows it. Attribute speech and preserve uncertainty. Keep offers, promises and attempts distinct from completed actions. Omit details you cannot fit. No guesses, advice or instructions. Reply with the line only.';

export const YEAR_LINE_SYSTEM =
  `You write one line of a player's life record in a survival game. Use only this year's transcript. Write in second person ("you") in one or two complete sentences, about 150 characters total (limit ${YEAR_LINE_CHARS}). Prioritize lasting outcomes, births, deaths and injuries. Keep relevant names and places. Treat claims and goals as such. ${EVIDENCE_RULES}`;
/** Visible reply room for a 240-character year line. This is the total output limit when year-line thinking is off. */
export const YEAR_LINE_REPLY_TOKENS = 200;
/** a block's length (several years in one line) */
export const YEAR_BLOCK_CHARS = 400;
export const PERIOD_SYSTEM = excerptSystem;
export const periodSystem = (tries = 0) => PERIOD_SYSTEM + retryGuidance(tries);
const OLDER_BLOCK_CHARS = 240;
const OLDER_BLOCK_PREFIX = "Older years, from the original annual records. Write one or two complete sentences, about 150 characters total. Focus on lasting events and outcomes.\n\n";
/** the age a person becomes a child: blocks are counted from here, and no block is shown before */
export const BLOCK_START_AGE = 3;
export const yearBlockSystem = (chars = YEAR_BLOCK_CHARS) =>
  `You shorten a player's life record in a survival game. Use only the annual records below, oldest first. Write one line in second person ("you") using short complete sentences, about ${chars === YEAR_BLOCK_CHARS ? 250 : 150} characters total (limit ${chars}). Focus on lasting events, outcomes, names and places. Preserve reported claims and goals as such. ${EVIDENCE_RULES}`;
/** attempts at one year's line before that year is dropped */
export const YEAR_LINE_TRIES = 3;
/** year lines kept per life (only the last MEMORY_YEAR_LINES are shown) */
export const YEAR_LINES_KEPT = 60;
/** finished years waiting for their line (oldest dropped first) */
const YEAR_QUEUE_MAX = 3;

/** max_tokens for a summary call: the reasoning budget plus room for the reply (the notes by default), never below a decision's */
export function summaryMaxTokens(decisionMaxTokens: number, reasoningMaxTokens: number, replyTokens = SUMMARY_REPLY_TOKENS): number {
  return Math.max(decisionMaxTokens, reasoningMaxTokens + replyTokens);
}

/** the reply was cut by the token limit */
function cutOff(r: LlmResult): boolean {
  return r.finishReason === "length" || r.finishReason === "max_tokens";
}

/**
 * The reply reads as the model's reasoning, not lines of facts: an unclosed
 * <think>, or a first line like "Need interpret: ...", "We need to ...",
 * "Okay, so ...", "Let me ...". (r7: such replies were stored as memory.)
 */
export function looksLikeReasoning(text: string): boolean {
  if (/<think>/i.test(text.replace(/<think>[\s\S]*?<\/think>/gi, ""))) return true;
  const first = text.replace(/<think>[\s\S]*?<\/think>/gi, "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  return /^\s*(?:need\b|we need\b|i need\b|we have to\b|we should\b|we must\b|let me\b|let's\b|lets\b|okay\b|ok,|alright\b|hmm\b|so,|wait\b|the user\b|i should\b|i will\b|i'll\b|first,|thinking\b)/i.test(first);
}
/** transcript lines kept between summaries (oldest dropped first) */
const LOG_MAX = 600;
const ENTRY_CHARS = 300;

/** "What worked", "## What worked:", "**What worked**" -> its NOTE_HEADINGS entry; null if not a heading */
function headingOf(line: string): string | null {
  const h = splitHeading(line);
  return h && !h[1] ? h[0] : null;
}

/** "What worked: built a fire" -> ["What worked", "built a fire"]; "What worked:" -> ["What worked", ""]; else null */
function splitHeading(line: string): [string, string] | null {
  const t = line.replace(/^\s*(?:[-*•#]+\s*)?/, "").replace(/\*\*/g, "").replace(/[’]/g, "'").trim();
  for (const h of NOTE_HEADINGS) {
    if (t.slice(0, h.length).toLowerCase() !== h.toLowerCase()) continue;
    const rest = t.slice(h.length);
    if (!rest.trim()) return [h, ""];
    const m = /^\s*:\s*(.*)$/.exec(rest);
    if (m) return [h, m[1].trim()];
  }
  return null;
}

/**
 * The note-taker's reply as notes: headings as "What worked:", facts with bullets and numbering
 * stripped, at most maxLines facts (10, up to 13 with remember items) of 160 chars; a heading with no facts under it is dropped.
 */
export function trimSummary(text: string, maxLines = MEMORY_MAX_LINES): string[] {
  const out: string[] = [];
  let pending: string | null = null;
  let facts = 0;
  for (const raw of text.replace(/<think>[\s\S]*?<\/think>/g, "").split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) continue;
    const sh = splitHeading(raw);
    if (sh) pending = `${sh[0]}:`;
    if (sh && !sh[1]) continue;
    const line = cleanText((sh ? sh[1] : raw).replace(/^\s*(?:[-*•·–—]+|\d+[.)]|#+)\s*/, "").replace(/^\*\*(.*)\*\*$/, "$1"), MEMORY_LINE_CHARS);
    // a fragment with no words (")") is not a fact
    if (!line || !/\p{L}/u.test(line)) continue;
    if (pending) {
      out.push(pending);
      pending = null;
    }
    out.push(line);
    if (++facts >= maxLines) break;
  }
  return out;
}

/**
 * The note-taker's user content: the previous notes, then the year's transcript oldest first
 * (actions and results, what was seen, notices, claims), trimmed oldest first to the budget.
 * Things the player asked to remember come between the two, with how many turns ago each was marked.
 */
export function summaryInput(prev: string[], entries: string[], maxChars = SUMMARY_INPUT_CHARS, remember: { text: string; turnsAgo: number }[] = []): string {
  const notes = prev.length ? `Previous notes:\n${prev.map((l) => (headingOf(l) ? l : `- ${l}`)).join("\n")}\n\n` : "No previous notes for this life.\n\n";
  const asked = remember.length
    ? `Things the player asked to remember (include them in the notes unless the transcript shows they are wrong; you may shorten them):\n${remember.map((r) => `- (${agoText(r.turnsAgo)}) ${r.text}`).join("\n")}\n\n`
    : "";
  return transcriptText(notes + asked, "the last year", entries, maxChars);
}

/** head, then the transcript oldest first, trimmed oldest first so the whole fits maxChars */
function transcriptText(head: string, what: string, entries: string[], maxChars: number): string {
  const title = `Transcript of ${what}, oldest first ("you:" is the player's action and its result; "saw:" happened nearby; "game:" is a game notice; "claim:" is what someone said, not checked; "goal:" is what the player set out to do):\n`;
  let budget = maxChars - head.length - title.length;
  const kept: string[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const l = `- ${entries[i]}`;
    if (l.length + 1 > budget) break;
    budget -= l.length + 1;
    kept.push(l);
  }
  kept.reverse();
  return head + title + (kept.length ? kept.join("\n") : "- (nothing new)");
}

/** one completed year of this life: ages (whole years) at its start and end, and its line */
export interface YearLine {
  from: number;
  to: number;
  text: string;
}

/** "Age 30-31", or "Age 30" when the year started and ended at the same whole age */
export function yearLabel(y: { from: number; to: number }): string {
  return y.to > y.from ? `Age ${y.from}-${y.to}` : `Age ${y.from}`;
}

/** The year-line writer's user content: the ages, then that year's transcript only (no earlier lines). */
export function yearLineInput(from: number, to: number, entries: string[], maxChars = SUMMARY_INPUT_CHARS): string {
  const ages = to > from ? `${from} to ${to}` : `${from}`;
  return transcriptText(`The player's age during this year: ${ages}.\n\n`, "this year", entries, maxChars);
}

/** Direct memory writer. A five-year period gets three annual transcript budgets. */
export function periodInput(from: number, to: number, entries: string[]): string {
  return transcriptText(`The player's ages during this period: ${from} to ${to}.\n\n`, "this period", entries, SUMMARY_INPUT_CHARS * 3);
}

/** several years of this life in one line: ages (whole years) at its start and end, its line, and how many year lines are in it */
export interface YearBlock {
  from: number;
  to: number;
  text: string;
  years: number;
}

/** the age a block ends at: `blockYears` after its start (a block that begins in the baby years is counted from BLOCK_START_AGE) */
export function blockEnd(b: { from: number }, blockYears: number): number {
  return Math.max(BLOCK_START_AGE, b.from) + blockYears;
}

/** the blocks the page shows: the last `shown` that reach past the baby years */
export function blocksShown(blocks: readonly YearBlock[], shown: number): YearBlock[] {
  return shown > 0 ? blocks.filter((b) => b.to > BLOCK_START_AGE).slice(-shown) : [];
}

/** The block writer's user content: the ages, then the block's year lines (nothing else). */
export function yearBlockInput(years: readonly YearLine[]): string {
  const from = years[0]?.from ?? 0, to = years.at(-1)?.to ?? from;
  return `The player's ages in these years: ${to > from ? `${from} to ${to}` : `${from}`}.\n\n${years.map((y) => `- ${yearLabel(y)}: ${y.text}`).join("\n")}`;
}

/** a free-text reply that is JSON instead: its visible text (after any <think> block) begins with "{" */
export function isJsonReply(text: string): boolean {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trimStart().startsWith("{");
}

/** Normalize before measuring. cleanText's ellipsis would become a permanent part of the life record. */
function yearReply(text: string): string {
  for (const raw of text.replace(/<think>[\s\S]*?<\/think>/gi, "").split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) continue;
    let l = raw.replace(/^\s*(?:[-*•·–—]+|\d+[.)]|#+)\s*/, "").replace(/^\*\*(.*)\*\*$/, "$1").trim();
    l = l.replace(/^(?:\*\*)?(?:age|ages|year)\s*\d+(?:\s*(?:-|–|to)\s*\d+)?(?:\*\*)?\s*[:.\-–—]\s*/i, "");
    l = l.replace(/^"(.*)"$/, "$1").replace(/^“(.*)”$/, "$1");
    const line = cleanText(l, l.length);
    if (line && /\p{L}/u.test(line)) return line;
  }
  return "";
}

const CUT_END = /(?:…|\.{3,})["'”’)]*$/;

/** An invalid line needs a new draft from its source, never a mid-word slice. */
export function trimYearLine(text: string, maxChars = YEAR_LINE_CHARS): string {
  const line = yearReply(text);
  return line.length > maxChars || CUT_END.test(line) ? "" : line;
}

/** Rescue only statements that finished before a historical cut or a failed final rewrite. */
function completePrefix(line: string, limit: number): string {
  const before = line.slice(0, limit + 1);
  const ends = [...before.matchAll(/(?:[^.\s]\.|[!?])["”’)]*(?=\s)/gu)];
  const last = ends.at(-1);
  if (last) return before.slice(0, last.index + last[0].length);
  // Some old single-sentence records join two independent statements with a semicolon.
  const clause = before.lastIndexOf("; ");
  return clause > 0 ? before.slice(0, clause).trimEnd() + "." : "";
}

function storedLine(text: string, limit: number): string {
  if (text.length <= limit && !CUT_END.test(text)) return text;
  return completePrefix(text, limit);
}

/** All retries use the original evidence. The rejected prose never enters another request. */
function checkedLine(text: string, limit: number, finalAttempt: boolean): string {
  const clean = trimYearLine(text, limit);
  if (clean) return clean;
  const line = yearReply(text);
  if (!line) throw new Error("empty memory");
  // A failed older overview already has a lossless fallback: the original blocks.
  const prefix = finalAttempt && completePrefix(line, limit);
  if (prefix && /\p{L}/u.test(prefix) && !CUT_END.test(prefix)) return prefix;
  throw new Error(line.length > limit ? `memory exceeded ${limit} characters (${line.length})` : "incomplete memory");
}

const retryGuidance = (tries: number) => tries ? " Write just one short complete sentence about the best-supported outcome. Use at most 20 words." : "";

/** what is saved per agent for year lines (one file, the current life) */
export interface YearLinesFile {
  playerId: number;
  years: YearLine[];
  /** MEMORY_YEAR_BLOCKS=1: the blocks made from them so far, oldest first */
  blocks?: YearBlock[];
  /** Optional opening-only summaries keyed by the digest of the original annual input. */
  older?: Record<string, OlderSummary>;
  /** Private, same-life retry queue. Never part of the displayed memory. */
  pendingPeriods?: YearBatch[];
}

interface OlderSummary {
  text?: string;
  tries: number;
}

/** where an agent's year lines are saved: LOG_DIR/research/year-lines/<run>/<agent>.json */
export function yearLinesPath(logDir: string, runId: string, agentId: string): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_");
  return path.join(logDir, "research", "year-lines", safe(runId), `${safe(agentId)}.json`);
}

function agoText(turns: number): string {
  return turns <= 0 ? "this turn" : turns === 1 ? "1 turn ago" : `${turns} turns ago`;
}

/** near-identical "remember" items match: case, punctuation and spacing ignored */
function rememberKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export interface YearMemoryOptions {
  /** Store one direct record per block. Do not recursively summarize these records. */
  directPeriods?: boolean;
  /** "notes" (MEMORY_SUMMARY=1): rewrite the headed notes; "years" (MEMORY_SUMMARY=years): one line per completed year */
  mode?: "notes" | "years";
  /** years mode: where this life's lines are saved (yearLinesPath); null/absent = not saved */
  yearsFile?: string | null;
  /** years mode, MEMORY_YEAR_BLOCKS=1: years per block (MEMORY_BLOCK_YEARS, 2-10); 0/absent = no blocks */
  blockYears?: number;
  /** Keep this many recent blocks unabridged and pair earlier ones in the opening. Zero or absent disables this. */
  olderBlocks?: number;
  /** summarize every this many turns (MEMORY_SUMMARY_TURNS) */
  everyTurns: number;
  /** turn clock: count turns as time on the game-paced clock (cycleMs per turn) instead of decisions */
  lockstep: boolean;
  cycleMs: number;
  /** the agent's own model writes a plain-text year line or rolling notes */
  call: (messages: ChatMessage[], signal?: AbortSignal) => Promise<LlmResult>;
  /** Accept only complete, visible answers. Applies to both year lines and multi-year blocks. */
  visibleReply?: boolean;
  /** each finished attempt, for the log */
  onDone?: (r: ({ ok: true; input: string; result: LlmResult; memory: string[] } | { ok: false; input: string; error: string; result?:LlmResult }) & { block?: boolean }) => void;
  timeoutMs?: number;
}

export function visibleSideReplyProblem(r: LlmResult): string | null {
  if (r.traceEnvelopeError) return r.traceEnvelopeError;
  if (r.finishReason !== 'stop') return `incomplete visible reply (finish reason ${r.finishReason})`;
  if (r.reasoningText?.trim() || (r.reasoningTokens ?? 0)>0 || /<\/?think\b/i.test(r.text)) return 'nonthinking call returned reasoning';
  if (r.toolCalls?.length) return 'auxiliary call returned a tool action';
  return r.text.trim() ? null : 'empty visible reply';
}

/** a completed year waiting for its line */
interface YearBatch {
  from: number;
  to: number;
  entries: string[];
  tries: number;
  retryAt?: number;
}

// A life ends at 60. A slow writer can retain all of its five-year periods
// without exposing a transcript to another player or recursively summarizing it.
const MAX_PERIODS = 24;
const MAX_BACKOFF = 15 * 60_000;
function pendingPeriod(batch: YearBatch, after: number): YearBatch | null {
  if (!batch || !Number.isInteger(batch.from) || !Number.isInteger(batch.to) ||
      batch.from < Math.max(BLOCK_START_AGE, after) || batch.to < batch.from || batch.to > 60 ||
      !Number.isInteger(batch.tries) || batch.tries < 0 || batch.tries >= YEAR_LINE_TRIES ||
      !Array.isArray(batch.entries) || !batch.entries.length || batch.entries.length > 5 * LOG_MAX ||
      batch.entries.some(l => typeof l !== "string" || !/^(?:you|game|saw|claim|goal): [^\r\n]+$/.test(l) ||
        l.length > ENTRY_CHARS || cleanText(l, ENTRY_CHARS) !== l)) return null;
  const { from, to, entries, tries } = batch;
  const retryAt = Number.isFinite(batch.retryAt) ? Math.min(batch.retryAt!, Date.now() + MAX_BACKOFF) : 0;
  return { from, to, entries, tries, retryAt };
}

export class YearMemory {
  /** this life's notes: heading lines ("What worked:") and facts */
  memory: string[] = [];
  /** year-line replies rejected because they began with "{" (JSON where text was asked; isJsonReply), over the agent's run */
  jsonRejects = 0;
  /** the year's transcript, oldest first, each line labelled (you:, saw:, game:, claim:) */
  private entries: string[] = [];
  private inFlight: Promise<void> | null = null;
  private writer: AbortController | null = null;
  /** bumped by reset(): a summary from an earlier life is dropped */
  private gen = 0;
  private decisions = 0;
  private lastAt: number | null = null;
  /** decisions this life (the turn a "remember" item was marked, for "N turns ago") */
  private turns = 0;
  /** what the player asked to remember since the last notes update, oldest first */
  private asked: { text: string; turn: number }[] = [];
  /** years mode: this life's year lines, oldest first */
  years: YearLine[] = [];
  /** years mode: the life (player id) the year lines belong to (saved under it) */
  playerId: number | null = null;
  /** years mode: the whole age when the current year started (null until the first tick with an age) */
  private yearFrom: number | null = null;
  /** years mode: completed years waiting for their line, oldest first */
  private queue: YearBatch[] = [];
  /** year blocks, oldest first (blockYears on) */
  blocks: YearBlock[] = [];
  /** blocks whose line is to be written again (a year line landed in them), with the tries so far */
  private blockQueue: { block: YearBlock; tries: number }[] = [];
  private older = new Map<string, OlderSummary>();

  constructor(private o: YearMemoryOptions) {}

  get mode(): "notes" | "years" {
    return this.o.mode ?? "notes";
  }

  get busy() {
    return this.inFlight != null;
  }

  private push(line: string) {
    const l = cleanText(line, ENTRY_CHARS);
    if (!l) return;
    this.entries.push(l);
    if (this.entries.length > LOG_MAX * (this.o.directPeriods ? this.o.blockYears || 5 : 1)) this.entries.shift();
  }

  /** an action of the agent and its result */
  add(line: string) {
    if (line.trim()) this.push(`you: ${line}`);
  }

  /** the agent set a new goal (the reply's "goal") */
  goal(line: string) {
    if (line.trim()) this.push(`goal: ${line}`);
  }

  /** something the agent saw happen nearby (a WHAT YOU SAW NEARBY line) */
  saw(line: string) {
    if (line.trim()) this.push(`saw: ${line}`);
  }

  /** a game notice */
  notice(line: string) {
    if (line.trim()) this.push(`game: ${line}`);
  }

  /** something another person said (a claim, not a checked fact) */
  heard(line: string) {
    if (line.trim()) this.push(`claim: ${line}`);
  }

  /**
   * The player asked to remember this (the reply's "remember"): kept for the next notes update.
   * A near-identical item is not added twice; past REMEMBER_MAX the oldest is dropped.
   */
  remember(text: string): boolean {
    const t = cleanText(text, MEMORY_LINE_CHARS);
    const key = rememberKey(t);
    if (!key) return false;
    if (this.asked.some((r) => rememberKey(r.text) === key)) return true;
    this.asked.push({ text: t, turn: this.turns });
    if (this.asked.length > REMEMBER_MAX) this.asked.shift();
    return true;
  }

  /** the remember items waiting for the next notes update, oldest first */
  get pendingRemember(): string[] {
    return this.asked.map((r) => r.text);
  }

  /** End this connection's work. An uncommitted year remains queued for a same-life reconnect. */
  cancelPending() {
    this.gen++;
    this.inFlight = null;
    this.writer?.abort();
    this.writer = null;
  }

  /** Start fresh scratch notes for the same life. Never let an in-flight
   * summary or its queued retries put the repeated task back into memory. */
  setAsideLoop(items: string[]): void {
    this.cancelPending();
    // A merged line can connect the loop objects even when no individual year does.
    // Drop the cache, and don't ask for the same offending summary again after a restart.
    const matches = loopMemoryMatch(items);
    for (const [source, row] of this.older) {
      if (row.text && matches(row.text)) this.older.set(source, { tries: YEAR_LINE_TRIES });
      else if (row.text) this.older.delete(source);
    }
    this.entries = [];
    this.queue = [];
    this.decisions = 0;
    this.lastAt = null;
    this.yearFrom = null;
    this.asked = this.asked.filter(r => !matches(r.text));
    this.memory = this.memory.filter(line => !matches(line))
      .filter((line, i, all) => !headingOf(line) || (i + 1 < all.length && !headingOf(all[i + 1])));
    const removed = new Set(this.years.filter(y => matches(y.text)));
    // A block can paraphrase the lost year without naming both objects.
    // Until the normal block writer catches up, use the last remaining
    // line verbatim, exactly as on restore with year lines but no blocks.
    this.blocks = this.blocks.flatMap(block => {
      const members = this.blockMembers(block);
      if (!matches(block.text) && !members.some(y => removed.has(y))) return [block];
      const last = members.filter(y => !removed.has(y)).at(-1);
      return last ? [{ from: block.from, to: last.to, text: last.text, years: 1 }] : [];
    });
    this.years = this.years.filter(y => !removed.has(y));
    this.resumeBlocks();
    this.saveYears();
  }

  /**
   * A new life: no memory, no entries, no remember items, no year lines; an in-flight summary is
   * discarded when it lands. With a player id (years mode) the empty list is saved for that life.
   */
  reset(playerId?: number | null) {
    this.cancelPending();
    this.memory = [];
    this.entries = [];
    this.asked = [];
    this.turns = 0;
    this.decisions = 0;
    this.lastAt = null;
    this.years = [];
    this.yearFrom = null;
    this.queue = [];
    this.blocks = [];
    this.blockQueue = [];
    this.older.clear();
    if (playerId !== undefined) {
      this.playerId = playerId;
      this.saveYears();
    }
  }

  /** years mode, the same life after a restart: the year lines saved for it (false if none were saved for this player) */
  restoreYears(playerId: number): boolean {
    if (this.o.olderBlocks || this.o.directPeriods) this.cancelPending();
    if (this.o.directPeriods) this.queue = [];
    this.playerId = playerId;
    this.years = [];
    this.blocks = [];
    this.blockQueue = [];
    this.older.clear();
    if (!this.o.yearsFile) return false;
    try {
      const d = JSON.parse(readFileSync(this.o.yearsFile, "utf8")) as YearLinesFile;
      if (d?.playerId !== playerId || !Array.isArray(d.years)) return false;
      for (const y of d.years) {
        if (typeof y?.text !== "string" || !Number.isFinite(y.from) || !Number.isFinite(y.to)) continue;
        const text = storedLine(y.text, this.o.directPeriods ? YEAR_BLOCK_CHARS : YEAR_LINE_CHARS);
        if (text) this.years.push({ from: y.from, to: y.to, text });
      }
      this.years = this.years.slice(-YEAR_LINES_KEPT);
      if (this.o.directPeriods && Array.isArray(d.pendingPeriods)) {
        let after = this.years.at(-1)?.to ?? BLOCK_START_AGE;
        for (const saved of d.pendingPeriods.slice(0, MAX_PERIODS)) {
          const batch = pendingPeriod(saved, after);
          if (!batch) continue;
          this.queue.push(batch);
          after = batch.to;
        }
      }
      if (this.blockLen) {
        for (const b of Array.isArray(d.blocks) ? d.blocks : []) {
          if (typeof b?.text !== "string" || !b.text || !Number.isFinite(b.from) || !Number.isFinite(b.to)) continue;
          const block = { from: b.from, to: b.to, text: storedLine(b.text, YEAR_BLOCK_CHARS), years: Number.isFinite(b.years) ? b.years : 1 };
          if (!block.text) {
            // If no statement survived, show the latest retained year until resumeBlocks rebuilds it.
            const last = this.blockMembers(block).at(-1);
            if (!last) continue;
            Object.assign(block, { text: last.text, to: last.to, years: 1 });
          }
          this.blocks.push(block);
        }
        this.resumeBlocks();
        for (const { source } of this.olderPairs()) {
          const row = d.older?.[source];
          if (!row || !Number.isInteger(row.tries) || row.tries < 0 || row.tries > YEAR_LINE_TRIES) continue;
          if (row.text !== undefined && (typeof row.text !== "string" || !row.text || row.text.length > OLDER_BLOCK_CHARS || CUT_END.test(row.text))) continue;
          this.older.set(source, row);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  private resumeBlocks() {
    this.blockQueue = [];
    if (!this.blockLen) return;
    if (this.o.directPeriods) {
      this.blocks = this.years.map(y => ({ ...y, years: 1 }));
      return;
    }
    // Year lines saved without blocks (the setting came on in this life): group them now.
    if (!this.blocks.length) for (const y of this.years) this.foldYear(y, false);
    // A block behind its year lines is written again.
    for (const b of this.blocks) if (b.to > BLOCK_START_AGE && this.blockMembers(b).length > b.years) this.blockQueue.push({ block: b, tries: 0 });
  }

  private saveYears() {
    const file = this.o.yearsFile;
    if (this.mode !== "years" || !file || this.playerId == null) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      const data: YearLinesFile = { playerId: this.playerId, years: this.years };
      if (this.blockLen) data.blocks = this.blocks;
      if (this.older.size) data.older = Object.fromEntries(this.older);
      if (this.o.directPeriods && this.queue.length) {
        data.pendingPeriods = this.queue.filter(b => b.from >= BLOCK_START_AGE);
      }
      writeFileSync(tmp, JSON.stringify(data) + "\n");
      renameSync(tmp, file);
    } catch (e) {
      console.error("year lines save failed", e);
    }
  }

  /**
   * Called once per decision (before it). Starts a background summary when a
   * year is due and none is in flight; never awaits it. Returns the started
   * summary's promise (tests), else null. `age` (the character's age in
   * years) labels the year lines in years mode.
   */
  tick(now: number, age?: number): Promise<void> | null {
    this.decisions++;
    this.turns++;
    if (this.lastAt == null) this.lastAt = now;
    const interval = this.o.everyTurns * (this.o.directPeriods ? this.o.blockYears || 5 : 1);
    const due = this.o.lockstep ? now - this.lastAt >= interval * this.o.cycleMs : this.decisions >= interval;
    if (this.mode === "years") return this.tickYears(now, due, age);
    if (!due || this.inFlight || (!this.entries.length && !this.asked.length)) return null;
    this.decisions = 0;
    this.lastAt = now;
    return this.start();
  }

  /** years mode: a due year is cut off with its transcript and queued; the oldest queued year gets its line when none is in flight */
  private tickYears(now: number, due: boolean, age?: number): Promise<void> | null {
    const whole = age != null && Number.isFinite(age) ? Math.max(0, Math.floor(age)) : null;
    if (this.yearFrom == null) this.yearFrom = whole;
    if (due) {
      const from = this.yearFrom ?? whole ?? 0;
      const to = Math.max(from, whole ?? from);
      const entries = this.entries.splice(0);
      // a year with nothing in its transcript gets no line
      if (entries.length) {
        // Keep only the evidence that would have been submitted. Store it
        // before dispatch so a reconnect during an outage cannot lose it.
        const evidence = this.o.directPeriods
          ? periodInput(from, to, eventExcerpts(entries)).split("\n").slice(3).map(l => l.slice(2))
          : entries;
        this.queue.push({ from, to, entries: evidence, tries: 0 });
        if (this.queue.length > (this.o.directPeriods ? MAX_PERIODS : YEAR_QUEUE_MAX)) this.queue.shift();
        if (this.o.directPeriods) this.saveYears();
      }
      this.decisions = 0;
      this.lastAt = now;
      this.yearFrom = whole ?? to;
    }
    if (this.inFlight) return null;
    if (this.queue.length) {
      if ((this.queue[0].retryAt ?? 0) > Date.now()) return null;
      return this.startYear(this.queue[0]);
    }
    if (this.blockQueue.length) return this.startBlock(this.blockQueue[0]);
    return this.o.olderBlocks ? this.startOlderBlock() : null;
  }

  /** years per block (0 = no blocks) */
  private get blockLen(): number {
    const n = Math.floor(this.o.blockYears ?? 0);
    return this.mode === "years" && n >= (this.o.directPeriods ? 1 : 2) ? n : 0;
  }

  /** the year lines a block is made of */
  private blockMembers(b: YearBlock): YearLine[] {
    if (this.o.directPeriods) return this.years.filter(y => y.from === b.from && y.to === b.to);
    const end = blockEnd(b, this.blockLen);
    return this.years.filter((y) => y.from >= b.from && y.from < end);
  }

  /** Pair from the beginning of the life so advancing the window never shifts an existing pair. */
  private *olderPairs(blocks = blocksShown(this.blocks, this.blocks.length)) {
    if (this.o.directPeriods) return;
    const recent = Math.floor(this.o.olderBlocks ?? 0);
    if (!(recent > 0) || !this.blockLen) return;
    for (let i = 0; i + 1 < blocks.length - recent; i += 2) {
      const a = blocks[i], b = blocks[i + 1];
      if (a.from < BLOCK_START_AGE || a.to !== b.from) continue;
      // Never bridge a missing or forgotten year or feed another summary back to the writer.
      const members = [...this.blockMembers(a), ...this.blockMembers(b)];
      if (members.length !== a.years + b.years || members[0]?.from !== a.from || members.at(-1)?.to !== b.to ||
          members.some((y, index) => index > 0 && members[index - 1].to !== y.from)) continue;
      const input = OLDER_BLOCK_PREFIX + yearBlockInput(members);
      const source = createHash("sha256").update(input).digest("hex");
      yield { i, input, source, from: a.from, to: b.to, years: members.length };
    }
  }

  /** Opening only. Full recall and reflection continue to read the original blocks. */
  openingBlocks(): YearBlock[] {
    const blocks = blocksShown(this.blocks, this.blocks.length);
    const result = blocks.slice();
    let replaced = 0;
    for (const { i, source, from, to, years } of this.olderPairs(blocks)) {
      const text = this.older.get(source)?.text;
      if (text) {
        result.splice(i - replaced, 2, { from, to, text, years });
        replaced++;
      }
    }
    return result;
  }

  private startOlderBlock(): Promise<void> | null {
    for (const { input, source, from, to } of this.olderPairs()) {
      const previous = this.older.get(source);
      if (previous?.text || (previous?.tries ?? 0) >= YEAR_LINE_TRIES) continue;
      return this.writeBlock(input, OLDER_BLOCK_CHARS, line => {
        this.older.set(source, { text: line, tries: 0 });
        return { from, to };
      }, () => {
        this.older.set(source, { tries: (previous?.tries ?? 0) + 1 });
        this.saveYears();
      });
    }
    return null;
  }

  /**
   * A year line landed: it opens a new block (the block is that line) or joins the latest one, which is then written
   * again from its year lines (queued; a year that ends in the baby years waits for the first child year).
   */
  private foldYear(y: YearLine, queue = true) {
    const len = this.blockLen;
    if (!len) return;
    if (this.o.directPeriods) {
      this.blocks.push({ ...y, years: 1 });
      return;
    }
    const cur = this.blocks.at(-1);
    if (!cur || y.from >= blockEnd(cur, len)) {
      this.blocks.push({ from: y.from, to: y.to, text: y.text, years: 1 });
      return;
    }
    if (y.to <= BLOCK_START_AGE) return;
    if (!queue) {
      // no line for the whole block yet: it reads as its latest year until it is written (restoreYears queues it)
      Object.assign(cur, { to: y.to, text: y.text, years: 1 });
      return;
    }
    if (!this.blockQueue.some((q) => q.block === cur)) this.blockQueue.push({ block: cur, tries: 0 });
    else this.blockQueue.find((q) => q.block === cur)!.tries = 0;
  }

  private startBlock(job: { block: YearBlock; tries: number }): Promise<void> {
    const members = this.blockMembers(job.block);
    const done = () => void (this.blockQueue = this.blockQueue.filter((q) => q !== job));
    if (members.length < 2) {
      done();
      if (members.length) Object.assign(job.block, { from: members[0].from, to: members[0].to, text: members[0].text, years: 1 });
      return Promise.resolve();
    }
    return this.writeBlock(yearBlockInput(members), YEAR_BLOCK_CHARS, line => {
      Object.assign(job.block, { from: members[0].from, to: Math.max(...members.map((m) => m.to)), text: line, years: members.length });
      done();
      return job.block;
    }, () => {
      // After three failed attempts the block keeps its old line until its next year lands.
      if (++job.tries >= YEAR_LINE_TRIES) done();
    }, job.tries);
  }

  private writeBlock(input: string, chars: number, store: (line: string) => { from: number; to: number }, failed: () => void, tries = 0): Promise<void> {
    return this.run([
      { role: "system", content: yearBlockSystem(chars) + retryGuidance(tries) },
      { role: "user", content: input },
    ], input, (text) => {
      if (isJsonReply(text)) throw new Error('year block rejected: the reply begins with "{"');
      const line = checkedLine(text, chars, tries + 1 >= YEAR_LINE_TRIES);
      const range = store(line);
      this.saveYears();
      return [`${yearLabel(range)}: ${line}`];
    }, failed, true);
  }

  private startYear(batch: YearBatch): Promise<void> {
    const direct = this.o.directPeriods;
    const input = (direct ? periodInput : yearLineInput)(batch.from, batch.to, batch.entries);
    return this.run([
      { role: "system", content: direct ? periodSystem(batch.tries) : YEAR_LINE_SYSTEM + retryGuidance(batch.tries) },
      { role: "user", content: input },
    ], input, (text) => {
      // JSON where one line of text was asked (e.g. an adapter that writes "{" right after its thought): rejected like a
      // cut-off reply, so it is retried and never stored
      if (isJsonReply(text)) {
        this.jsonRejects++;
        throw new Error('year line rejected: the reply begins with "{"');
      }
      const line = checkedLine(text, direct ? YEAR_BLOCK_CHARS : YEAR_LINE_CHARS, batch.tries + 1 >= YEAR_LINE_TRIES);
      this.years.push({ from: batch.from, to: batch.to, text: line });
      if (this.years.length > YEAR_LINES_KEPT) this.years.shift();
      this.queue = this.queue.filter((b) => b !== batch);
      this.foldYear(this.years.at(-1)!);
      this.saveYears();
      return [`${yearLabel(batch)}: ${line}`];
    }, (error, result) => {
      // A busy writer did not supply a candidate. Don't consume one of the
      // three attempts reserved for checking prose, or block ordinary actions.
      const { status, retryAfterMs } = (error ?? {}) as { status?: number; retryAfterMs?: number };
      if (direct && !result && status !== 422) {
        const wait = Number.isFinite(retryAfterMs) ? retryAfterMs! : 30_000;
        batch.retryAt = Date.now() + Math.max(5_000, Math.min(MAX_BACKOFF, wait));
      } else if (++batch.tries >= YEAR_LINE_TRIES) {
        this.queue = this.queue.filter(b => b !== batch);
      }
      if (direct) this.saveYears();
    });
  }

  private start(): Promise<void> {
    const taken = this.entries.splice(0);
    // remember items stay pending until a notes update with them succeeds
    const asked = this.asked.slice();
    const input = summaryInput(this.memory, taken, SUMMARY_INPUT_CHARS, asked.map((r) => ({ text: r.text, turnsAgo: this.turns - r.turn })));
    const maxLines = MEMORY_MAX_LINES + Math.min(REMEMBER_EXTRA_LINES, asked.length);
    return this.run([
      { role: "system", content: SUMMARY_SYSTEM },
      { role: "user", content: input },
    ], input, (text) => {
      const lines = trimSummary(text, maxLines);
      if (!lines.length) throw new Error("empty summary");
      this.memory = lines;
      this.asked = this.asked.filter((r) => !asked.includes(r));
      return lines;
    }, () => {
      // keep the old notes; the year's transcript goes back for the next attempt
      this.entries = [...taken, ...this.entries].slice(-LOG_MAX);
    });
  }

  /**
   * One background call: `accept` turns the reply into what is stored (throws if unusable),
   * `failed` restores state after an error. A reply from an earlier life is dropped.
   */
  private run(messages: ChatMessage[], input: string, accept: (text: string) => string[], failed: (error: unknown, result?: LlmResult) => void, block = false): Promise<void> {
    const tag = block ? { block: true } : {};
    const gen = this.gen;
    const writer = this.writer = new AbortController();
    const timeoutMs = this.o.timeoutMs ?? SUMMARY_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`summary timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    const p = (async () => {
      let result: LlmResult | undefined;
      try {
        // the call is started on a later tick so a synchronous throw can't reach the caller
        await Promise.resolve();
        if (gen !== this.gen) return;
        result = await Promise.race([this.o.call(messages, writer.signal), timeout]);
        if (gen !== this.gen) return;
        const problem = this.o.visibleReply && visibleSideReplyProblem(result);
        if (problem) throw new Error(problem);
        // a reply cut by the token limit or reasoning in place of facts is not stored
        if (cutOff(result)) throw new Error(`summary cut off (finish_reason ${result.finishReason})`);
        if (looksLikeReasoning(result.text)) throw new Error("summary is reasoning, not notes");
        const memory = accept(result.text);
        try {
          this.o.onDone?.({ ok: true, input, result, memory, ...tag });
        } catch {
          // logging must not undo a good summary
        }
      } catch (e) {
        if (gen !== this.gen) return;
        failed(e, result);
        try {
          const message = this.o.directPeriods && !result ? "period writer unavailable" : String((e as Error)?.message ?? e);
          this.o.onDone?.({ ok: false, input, error: message, ...(this.o.visibleReply && result ? {result}:{}), ...tag });
        } catch {
          // ignore
        }
      } finally {
        clearTimeout(timer);
        if (!result) writer.abort();
        if (gen === this.gen) {
          this.writer = null;
          this.inFlight = null;
        }
      }
    })();
    this.inFlight = p;
    return p;
  }
}

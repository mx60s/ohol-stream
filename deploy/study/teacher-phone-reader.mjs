// The project turn reader, bundled from logreader commit 1ee43365f58749ab6007d5ff9a90980b70aeac7c.

// agents/src/turnlog.ts
import { closeSync, openSync, promises as fsp, readdirSync as readdirSync2, readFileSync, readSync, statSync as statSync2 } from "node:fs";
import path2 from "node:path";

// agents/src/events.ts
import { mkdirSync, appendFileSync, existsSync, readdirSync, renameSync, statSync, statfsSync, unlinkSync } from "node:fs";
import path from "node:path";
var LOG_MAX_FILE_BYTES = 32 * 1024 * 1024;
var LOG_MAX_TOTAL_BYTES = 8192 * 1024 * 1024;
var PRUNE_MIN_AGE_MS = 24 * 36e5;
function rotatedFiles(dir, file) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const ext = path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  const legacy = [];
  const stamped = [];
  const stampRe = new RegExp(`^${escapeRe(stem)}\\.(\\d{8}T\\d{6}Z)(?:-(\\d+))?${escapeRe(ext)}$`);
  for (const f of names) {
    if (f.startsWith(file + ".") && /^\d+$/.test(f.slice(file.length + 1))) legacy.push({ f, n: Number(f.slice(file.length + 1)) });
    const m = stampRe.exec(f);
    if (m) stamped.push({ f, stamp: m[1], k: m[2] ? Number(m[2]) : 1 });
  }
  legacy.sort((a, b) => b.n - a.n);
  stamped.sort((a, b) => a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : a.k - b.k);
  return [...legacy.map((x) => x.f), ...stamped.map((x) => x.f)];
}
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// agents/src/flowers.ts
var FLOWER_SHAPES = [
  { id: "rose", name: "rose" },
  { id: "wildrose", name: "wild rose" },
  { id: "milkweed", name: "milkweed" },
  { id: "cactus", name: "cactus flower" },
  { id: "squash", name: "squash blossom" },
  { id: "daisy", name: "daisy" },
  { id: "tulip", name: "tulip" },
  { id: "poppy", name: "poppy" },
  { id: "iris", name: "iris" },
  { id: "lily", name: "lily" },
  { id: "forgetmenot", name: "forget-me-not" }
];
var FLOWER_COLORS = [
  { id: "red", name: "red", hex: "#db000f" },
  { id: "orange", name: "orange", hex: "#ffb334" },
  { id: "yellow", name: "yellow", hex: "#ffec35" },
  { id: "white", name: "white", hex: "#fdfcf5" },
  { id: "pink", name: "pink", hex: "#ee008e" },
  { id: "purple", name: "purple", hex: "#771acc" },
  { id: "blue", name: "blue", hex: "#1844e2" }
];
var FLOWER_VARIANTS = FLOWER_SHAPES.length * FLOWER_COLORS.length;

// agents/src/agent/steps.ts
function stepFailed(result) {
  return FAIL.some((re) => re.test(result));
}
var FAIL = [
  /nothing happened/i,
  /couldn'?t/i,
  /\bcan'?t\b/i,
  /no path found/i,
  /movement interrupted/i,
  /stopped walking/i,
  /still on the way/i,
  /not holding anything/i,
  /hands are full/i,
  /^need /i,
  /^nobody at /i,
  /^unknown action/i,
  /^error/i,
  /isn't nearby|person #\d+ left/i,
  /you're full|you're a baby/i,
  /^no food|nothing at \(/i,
  /no empty spot/i,
  /\bnot found\b/i,
  /changed since you looked|is gone since you looked/i,
  /didn't wait|before play was interrupted/i,
  /did nothing/i,
  /: not done:/i,
  /wounded you/i,
  /tried to (get|pick)/i
];

// agents/src/turnlog.ts
var TURN_KINDS = /* @__PURE__ */ new Set(["decision", "think", "error", "held"]);
var RUN_DIR_RE = /^(.*)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)$/;
var SUMMARY_MAX = 300;
var CHUNK = 2 * 1024 * 1024;
var TURNS_DEFAULT_LIMIT = 200;
var TURNS_MAX_LIMIT = 2e3;
var TURNS_FULL_MAX_LIMIT = 50;
function clip(s, max = SUMMARY_MAX) {
  return s.length > max ? s.slice(0, max - 1) + "\u2026" : s;
}
function num(x) {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}
function str(x) {
  return typeof x === "string" && x.trim() ? x : null;
}
function lifeKey(agentId, lifeIndex) {
  return `${agentId}.${lifeIndex ?? 0}`;
}
function familyOfName(name) {
  return name?.trim().split(/\s+/).slice(1).find((part) => !/^[IVX]+$/.test(part)) ?? null;
}
function toTurnLife(r) {
  if (!r || typeof r.lifeId !== "string" || typeof r.agentId !== "string") return null;
  const color = typeof r.flower?.color === "string" ? FLOWER_COLORS.find((c) => c.id === r.flower.color) : void 0;
  return {
    // Only the five expressed scores for this life. Mock genomes have no effect on play.
    ...(r.traitSource === "adapter" && !r.genome?.fallback && ["O", "C", "E", "A", "N"].every(
      key => Number.isFinite(r.traits?.[key]) && Math.abs(r.traits[key]) <= 1
    ) ? { personality: { O: r.traits.O, C: r.traits.C, E: r.traits.E, A: r.traits.A, N: r.traits.N } } : {}),
    lifeId: r.lifeId,
    runId: String(r.runId ?? ""),
    agentId: r.agentId,
    lifeIndex: num(r.lifeIndex),
    playerId: Number(r.playerId),
    name: str(r.name),
    female: typeof r.female === "boolean" ? r.female : null,
    generation: num(r.generation),
    flower: str(r.flower?.label),
    flowerHex: color?.hex ?? null,
    motherLifeId: str(r.motherLifeId),
    lineageId: str(r.lineageId),
    bornAt: num(r.bornAt),
    diedAt: num(r.diedAt),
    lostAt: num(r.lostAt),
    ageAtDeath: num(r.ageAtDeath),
    deathReason: str(r.deathReason)
  };
}
function fileLives(logDir) {
  let stamp = "";
  let all = [];
  return (runId) => {
    const snap = path2.join(logDir, "research", "lives.snapshot.json");
    const journal = path2.join(logDir, "research", "lives.journal.jsonl");
    const st = [snap, journal].map((f) => {
      try {
        const s = statSync2(f);
        return `${s.size}:${s.mtimeMs}`;
      } catch {
        return "-";
      }
    }).join("|");
    if (st !== stamp) {
      const byId = /* @__PURE__ */ new Map();
      const add = (r) => {
        const l = toTurnLife(r);
        if (l) byId.set(l.lifeId, l);
      };
      try {
        const recs = JSON.parse(readFileSync(snap, "utf8"));
        if (Array.isArray(recs)) recs.forEach(add);
      } catch {
      }
      try {
        for (const line of readFileSync(journal, "utf8").split("\n")) {
          if (!line) continue;
          try {
            add(JSON.parse(line));
          } catch {
          }
        }
      } catch {
      }
      all = [...byId.values()];
      stamp = st;
    }
    return all.filter((l) => l.runId === runId);
  };
}
function parseReplyObject(reply) {
  if (typeof reply !== "string") return null;
  try {
    const j = JSON.parse(reply.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""));
    return j && typeof j === "object" && !Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
}
function thinkingNotebook(d) {
  const outcome = str(d.outcome);
  const kept = outcome === "kept" || outcome === "interrupted-kept";
  const set = kept && isObj(d.set) ? d.set : null;
  const rawReply = typeof d.content === "string" ? d.content : typeof d.reply === "string" ? d.reply : null;
  const reply = parseReplyObject(rawReply);
  const thought = str(set?.thought);
  const written = kept ? str(reply?.thought) : null;
  const original = thought && written && thought.replace(/\s+/g, " ").trim() === written.replace(/\s+/g, " ").trim() ? written : thought;
  const notes = kept ? (set ?? reply)?.remember : null;
  const reasoning = str(d.reasoning) ?? str(d.reasoningText);
  const partial = str(d.partialThought);
  const requestedGoal = str(reply?.goal);
  return {
    // An interrupted-kept excerpt is exactly the historical text recorded for the player. partialThought is not.
    outcome,
    thought: original ?? (!set ? written : null) ?? (outcome === "interrupted-kept" ? str(d.excerpt) : null),
    goal: str(set?.goal),
    requestedGoal,
    goalUnchanged: !!requestedGoal && !!set && set.goal === null,
    reasoning: reasoning ?? partial,
    partialReasoning: !reasoning && !!partial,
    reasoningDisabled: d.request?.chat_template_kwargs?.enable_thinking === false || d.request?.reasoning?.enabled === false,
    rawReply,
    partialReply: str(d.partialReply),
    memories: (Array.isArray(notes) ? notes : [notes]).filter((n) => typeof n === "string" && !!n.trim()),
    interruptedBy: str(d.interruptedBy),
    error: str(d.error)
  };
}
function describeTurnAction(a) {
  const parts = [String(a.type ?? "?")];
  for (const [k, v] of Object.entries(a)) {
    if (k === "type" || k === "x" || k === "y" || v == null) continue;
    if (typeof v === "string") parts.push(k === "person" ? v : `"${clip(v, 80)}"`);
    else if (typeof v === "number" || typeof v === "boolean") parts.push(k === "person" ? `#${v}` : `${k} ${v}`);
  }
  if (typeof a.x === "number" && typeof a.y === "number") parts.push(`(${a.x}, ${a.y})`);
  return parts.join(" ");
}
function actionsOf(reply) {
  const list = Array.isArray(reply.actions) ? reply.actions : reply.action != null ? [reply.action] : typeof reply.type === "string" ? [Object.fromEntries(Object.entries(reply).filter(([k]) => k !== "thought"))] : [];
  return list.filter((a) => a && typeof a === "object" && typeof a.type === "string");
}
function pageAge(obs) {
  const m = /^Age (\d+(?:\.\d+)?)/m.exec(obs) ?? /== YOU ==\n[^\n]*\((?:woman|man|girl|boy|baby)[^,)]*,\s*(\d+(?:\.\d+)?)/.exec(obs);
  if (m) return Number(m[1]);
  return /== YOU ==\n[^\n]*newborn/.test(obs) ? 0 : null;
}
function pageName(obs) {
  const m = /== YOU ==\n(?:You: |#\d+\s+)([^(\n]*?)\s*\(/.exec(obs);
  const name = m?.[1].trim();
  return name && !/^(?:a|an|the)\s/i.test(name) ? name : null;
}
var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function firstObject(s, from) {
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
function parseTraceCall(text, toolCalls) {
  const raw = (typeof text === "string" ? text : "").replace(/<think>[\s\S]*?<\/think>/gi, "");
  const tidy = (t) => t.replace(/<\/?tool_call>/g, " ").replace(/\s+/g, " ").trim();
  const finish = (name, args, thought) => {
    if (typeof name !== "string" || !name.trim()) return { error: "the call named no tool" };
    let a = args;
    if (typeof a === "string") {
      try {
        a = a.trim() ? JSON.parse(a) : {};
      } catch {
        return { error: `the arguments of ${name.trim()} were not readable` };
      }
    }
    if (a == null) a = {};
    if (!isObj(a)) return { error: `the arguments of ${name.trim()} were not readable` };
    let th = thought;
    if (typeof a.thought === "string") {
      if (!th) th = tidy(a.thought);
      const { thought: _t, ...rest } = a;
      a = rest;
    }
    return { call: { thought: th, name: name.trim(), args: a } };
  };
  if (Array.isArray(toolCalls) && toolCalls.length) {
    const c = toolCalls[0];
    return finish(c?.function?.name, c?.function?.arguments, tidy(raw));
  }
  const at = raw.indexOf("<tool_call>");
  if (at < 0) {
    const t = raw.trim();
    if (t.startsWith("{")) {
      try {
        const j2 = JSON.parse(t);
        if (isObj(j2) && typeof j2.name === "string" && (j2.arguments === void 0 || isObj(j2.arguments))) return finish(j2.name, j2.arguments ?? {}, "");
      } catch {
      }
    }
    return { error: t ? "it held no tool call" : "it was empty" };
  }
  const body = firstObject(raw, at);
  if (!body) return { error: "the tool call was cut off or not readable" };
  let j;
  try {
    j = JSON.parse(body);
  } catch {
    return { error: "the tool call was not readable" };
  }
  if (!isObj(j)) return { error: "the tool call was not readable" };
  return finish(j.name, j.arguments ?? j.parameters ?? {}, tidy(raw.slice(0, at)));
}
function describeTraceCall(c) {
  const parts = [c.name];
  for (const [k, v] of Object.entries(c.args)) {
    if (k === "x" || k === "y" || v == null) continue;
    if (typeof v === "string") parts.push(k === "target" || k === "person" || k === "topic" || k === "name" ? clip(v, 80) : `"${clip(v, 120)}"`);
    else if (typeof v === "number" || typeof v === "boolean") parts.push(k === "turns" ? `${v} turn${v === 1 ? "" : "s"}` : `${k} ${v}`);
  }
  if (typeof c.args.x === "number" && typeof c.args.y === "number") parts.push(`(${c.args.x}, ${c.args.y})`);
  return parts.join(" ");
}
function worldMessageParts(text, tool) {
  let t = text.replace(/^\s*<tool_response>\n?/, "").replace(/\n?<\/tool_response>\s*$/, "");
  let closing = null;
  const m = /(?:^|\n)\n?(Hands: [^\n]*)\s*$/.exec(t);
  if (m) {
    closing = m[1];
    t = t.slice(0, m.index);
  }
  const lines = t.split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const head = [];
  let view = null, meanwhile = null, nudge = null;
  for (const l of lines) {
    if (meanwhile != null) nudge = nudge ? `${nudge}
${l}` : l;
    else if (l.startsWith("Meanwhile: ")) meanwhile = l;
    else if (view != null) nudge = nudge ? `${nudge}
${l}` : l;
    else if (l.startsWith("Now in view: ")) view = l;
    else head.push(l);
  }
  const long = tool === "look" || tool === "recall" || tool == null;
  return { result: (long ? head : head.slice(0, 1)).join("\n"), notices: long ? [] : head.slice(1).filter((l) => l.trim()), view, meanwhile, nudge, closing };
}
function openingAge(text) {
  const m = /^You are [^\n]*?, (\d+|newborn)[,.]/m.exec(text);
  return m ? m[1] === "newborn" ? 0 : Number(m[1]) : null;
}
var TurnLog = class {
  /**
   * logDir: the folder that holds the run dirs (LOG_DIR). livesOf: the life records of a run.
   * minRefreshMs: how often at most the files are looked at again (a request waits for the look).
   */
  constructor(logDir, livesOf, opts = {}) {
    this.logDir = logDir;
    this.livesOf = livesOf;
    this.opts = opts;
  }
  logDir;
  livesOf;
  opts;
  runsIdx = /* @__PURE__ */ new Map();
  refreshing = /* @__PURE__ */ new Map();
  refreshedAt = /* @__PURE__ */ new Map();
  names = /* @__PURE__ */ new Map();
  /** the runs with a dir under logDir, oldest first (by their latest start) */
  runs() {
    const latest = /* @__PURE__ */ new Map();
    for (const d of this.dirNames()) {
      const m = RUN_DIR_RE.exec(d);
      if (!latest.has(m[1]) || latest.get(m[1]) < m[2]) latest.set(m[1], m[2]);
    }
    return [...latest.entries()].sort((a, b) => a[1] < b[1] ? -1 : 1).map((e) => e[0]);
  }
  dirNames() {
    try {
      return readdirSync2(this.logDir, { withFileTypes: true }).filter((d) => d.isDirectory() && RUN_DIR_RE.test(d.name)).map((d) => d.name).sort();
    } catch {
      return [];
    }
  }
  /** the run asked for, or the newest; null when there is none (or no such run) */
  pickRun(run) {
    const runs = this.runs();
    if (run) return runs.includes(run) ? run : null;
    return runs[runs.length - 1] ?? null;
  }
  /** Read what the run's files have gained. One look at a time per run; a second caller waits for the same one. */
  async refresh(run, force = false) {
    const runId = this.pickRun(run);
    if (!runId) return null;
    const running = this.refreshing.get(runId);
    if (running) {
      await running;
      return runId;
    }
    if (!force && Date.now() - (this.refreshedAt.get(runId) ?? 0) < (this.opts.minRefreshMs ?? 2e3)) return runId;
    const p = this.refreshRun(runId).finally(() => {
      this.refreshing.delete(runId);
      this.refreshedAt.set(runId, Date.now());
    });
    this.refreshing.set(runId, p);
    await p;
    return runId;
  }
  async refreshRun(runId) {
    let idx = this.runsIdx.get(runId);
    if (!idx) {
      idx = { runId, turns: [], byLife: /* @__PURE__ */ new Map(), bySlot: /* @__PURE__ */ new Map(), counts: /* @__PURE__ */ new Map(), lastTurn: /* @__PURE__ */ new Map(), streams: /* @__PURE__ */ new Map(), lastT: null, trace: false, lastDecision: /* @__PURE__ */ new Map(), pendingThink: /* @__PURE__ */ new Map(), cuts: /* @__PURE__ */ new Map(), ages: /* @__PURE__ */ new Map(), families: /* @__PURE__ */ new Map(), lastTold: /* @__PURE__ */ new Map() };
      this.runsIdx.set(runId, idx);
    }
    const ix = idx;
    for (const d of this.dirNames()) {
      if (RUN_DIR_RE.exec(d)[1] !== runId) continue;
      const dir = path2.join(this.logDir, d);
      const evLimits = this.sizes(dir, "events.jsonl");
      await this.readStream(ix, dir, "llm.jsonl", null, (obj, file, off, len) => this.addLine(ix, obj, file, off, len));
      await this.readStream(ix, dir, "events.jsonl", evLimits, (obj, file, off, len) => this.addEvent(ix, obj, file, off, len));
    }
  }
  sizes(dir, name) {
    const out = /* @__PURE__ */ new Map();
    for (const f of [...rotatedFiles(dir, name), name]) {
      try {
        out.set(f, statSync2(path2.join(dir, f)).size);
      } catch {
      }
    }
    return out;
  }
  /**
   * Read the new whole lines of one log (its rotated generations, then the live file). A rotated file that is new
   * while the live file had been read is that live file under its new name: reading goes on where it stopped.
   */
  async readStream(ix, dir, name, limits, on) {
    const key = path2.join(dir, name);
    let s = ix.streams.get(key);
    if (!s) ix.streams.set(key, s = { files: /* @__PURE__ */ new Map() });
    const sizes = limits ?? this.sizes(dir, name);
    const rotated = rotatedFiles(dir, name).filter((f) => sizes.has(f));
    const live = s.files.get(name);
    let adopt = live && live.off > 0 && (!sizes.has(name) || sizes.get(name) < live.off);
    for (const f of rotated) {
      if (!s.files.has(f)) {
        if (adopt && sizes.get(f) >= live.off) {
          live.ref.path = path2.join(dir, f);
          s.files.set(f, live);
          s.files.delete(name);
        } else s.files.set(f, { ref: { path: path2.join(dir, f) }, off: 0 });
        adopt = false;
      }
      const st2 = s.files.get(f);
      st2.off = await this.readLines(st2.ref, st2.off, sizes.get(f), on);
    }
    if (!sizes.has(name)) return;
    let st = s.files.get(name);
    if (!st || sizes.get(name) < st.off) s.files.set(name, st = { ref: { path: path2.join(dir, name) }, off: 0 });
    st.off = await this.readLines(st.ref, st.off, sizes.get(name), on);
  }
  /** whole lines of ref from `from` up to `limit`; returns where the next read starts (after the last whole line) */
  async readLines(ref, from, limit, on) {
    if (limit <= from) return from;
    let fh;
    try {
      fh = await fsp.open(ref.path, "r");
    } catch {
      return from;
    }
    try {
      let pos = from;
      let size = this.opts.chunkBytes ?? CHUNK;
      while (pos < limit) {
        const want = Math.min(size, limit - pos);
        const buf = Buffer.allocUnsafe(want);
        const { bytesRead } = await fh.read(buf, 0, want, pos);
        if (!bytesRead) break;
        const b = buf.subarray(0, bytesRead);
        let start = 0;
        for (let nl = b.indexOf(10, start); nl >= 0; nl = b.indexOf(10, start)) {
          if (nl > start) {
            let obj = null;
            try {
              obj = JSON.parse(b.toString("utf8", start, nl));
            } catch {
            }
            if (obj && typeof obj === "object") on(obj, ref, pos + start, nl - start);
          }
          start = nl + 1;
        }
        if (start === 0) {
          if (bytesRead < want || pos + want >= limit) break;
          size *= 2;
          continue;
        }
        pos += start;
        size = this.opts.chunkBytes ?? CHUNK;
        await new Promise((r) => setImmediate(r));
      }
      return pos;
    } finally {
      await fh.close();
    }
  }
  addLine(ix, d, file, off, len) {
    if (typeof d.agentId !== "string" || typeof d.t !== "number") return;
    const lifeIndex = num(d.lifeIndex);
    const agent = lifeKey(d.agentId, lifeIndex);
    const kind = d.kind === "think" ? "think" : d.kind === "yearline" || d.kind === "yearblock" || d.kind === "summary" ? "note" : d.kind === "nudge" ? "nudge-skipped" : d.kind != null ? "other" : typeof d.held === "string" ? "held" : typeof d.reply !== "string" ? "error" : "decision";
    const marks = /* @__PURE__ */ new Set();
    let action = null;
    let thought = null;
    let say = null;
    let result = null;
    let sig = null;
    const obs = typeof d.observation === "string" ? d.observation : "";
    const traceLine = kind === "decision" && isObj(d.trace);
    if (traceLine) ix.trace = true;
    let tool = null;
    if (traceLine) {
      const r = typeof d.canonicalReply === "string" ? parseTraceCall(d.canonicalReply) : parseTraceCall(d.reply, d.toolCalls);
      if ("error" in r) {
        marks.add("invalid");
        action = `(no tool call: ${r.error})`;
        thought = str(d.reply);
      } else {
        tool = r.call.name;
        action = describeTraceCall(r.call);
        thought = str(r.call.thought);
        sig = JSON.stringify([r.call.name, r.call.args]);
        if (tool === "think" || tool === "look" || tool === "recall") marks.add(tool);
        if (tool === "say") say = str(r.call.args.text);
      }
      if (d.finishReason === "length" || d.finishReason === "max_tokens") marks.add("cut");
      const cuts = num(d.trace.cuts);
      const before = ix.cuts.get(agent);
      if (cuts != null) {
        if (before != null && cuts > before) marks.add("window-cut");
        ix.cuts.set(agent, cuts);
      }
      if (!ix.ages.has(agent)) {
        const first = (Array.isArray(d.canonical) ? d.canonical : Array.isArray(d.messages) ? d.messages : []).find((m) => m && m.role !== "system");
        const a = first ? openingAge(messageText(first.content)) : null;
        if (a != null) ix.ages.set(agent, a);
      }
      for (const m of obs.matchAll(/^You are now (\d+)\b/gm)) ix.ages.set(agent, Number(m[1]));
      if (!ix.families.has(agent)) {
        const family = /^You are a (?:woman|man|girl|boy|baby girl|baby boy|person), (?:newborn|\d+), (?:the first )?of the ([A-Za-z]+) family\. You have no first name yet\./.exec(obs);
        if (family) ix.families.set(agent, family[1].toUpperCase());
      }
    } else if (kind === "decision") {
      const reply = parseReplyObject(d.reply);
      if (!reply) {
        marks.add("invalid");
        action = "(unreadable reply)";
      } else {
        thought = str(reply.thought);
        say = str(reply.say);
        const acts = actionsOf(reply);
        if (acts.length) {
          action = acts.map(describeTurnAction).join("; ");
          sig = JSON.stringify(acts);
          if (acts.some((a) => a.type === "think")) marks.add("think");
          if (!say) say = str(acts.find((a) => a.type === "say")?.text);
        } else if (say) sig = JSON.stringify({ say });
      }
      if (d.finishReason === "length" || d.finishReason === "max_tokens") marks.add("cut");
    } else if (kind === "think") {
      marks.add("think");
      action = `thinking turn (${d.outcome ?? "?"})`;
      thought = str(d.set?.thought) ?? str(d.excerpt);
      if (typeof d.set?.goal === "string") result = `goal set: "${d.set.goal}"`;
      if (typeof d.error === "string") marks.add("error");
    } else if (kind === "error") {
      marks.add("error");
      action = "(the call failed)";
      result = str(d.error);
    } else if (kind === "held") {
      marks.add("held");
      action = "(turn held)";
      result = d.held;
    } else if (kind === "note") {
      action = d.kind === "summary" ? "memory summary" : d.kind === "yearblock" ? "year block" : "year note";
      result = Array.isArray(d.memory) ? d.memory.join(" ") : str(d.reply);
    } else if (kind === "nudge-skipped") {
      action = "nudge given up on";
    } else action = String(d.kind);
    if (d.nudge === true) marks.add("nudge");
    if (d.repeatNudge === true) marks.add("repeat-nudge");
    if (d.contextTrimmed) marks.add("trimmed");
    const isTurn = TURN_KINDS.has(kind);
    let n = null;
    if (isTurn) {
      n = (ix.counts.get(agent) ?? 0) + 1;
      ix.counts.set(agent, n);
      const prev = ix.lastTurn.get(agent);
      if (kind === "decision" && sig && prev != null && ix.turns[prev].kind === "decision" && ix.turns[prev].sig === sig) marks.add("repeat");
      if (kind !== "think") ix.lastTurn.set(agent, ix.turns.length);
    }
    const name = obs ? pageName(obs) : null;
    if (name) this.names.set(`${ix.runId}|${agent}`, name);
    const e = {
      seq: ix.turns.length,
      t: d.t,
      agent,
      agentId: d.agentId,
      playerId: num(d.playerId),
      lifeIndex,
      kind,
      round: num(d.round),
      n,
      age: ix.trace ? ix.ages.get(agent) ?? null : obs ? pageAge(obs) : null,
      action: action ? clip(action) : null,
      thought: thought ? clip(thought) : null,
      say: say ? clip(say) : null,
      result: result ? clip(result) : null,
      marks: [...marks],
      promptTokens: num(d.promptTokens),
      completionTokens: num(d.completionTokens),
      reasoningTokens: num(d.reasoningTokens),
      latencyMs: num(d.latencyMs),
      file,
      off,
      len,
      sig,
      evs: [],
      ...ix.trace && (traceLine || kind === "think") ? { format: "trace" } : {},
      ...traceLine ? { tool } : {}
    };
    if (traceLine) {
      const prev = ix.lastDecision.get(agent);
      if (prev != null) {
        const p = ix.turns[prev];
        if (p.tool == null && ix.lastTold.get(agent) === obs) p.result = "No answer: the turn was lost, and the same message was sent again.";
        else this.applyAnswer(p, obs, e.seq);
      }
      ix.lastDecision.set(agent, e.seq);
      ix.lastTold.set(agent, obs);
      if (tool === "think" && e.round != null) ix.pendingThink.set(`${agent}|${e.playerId}|${e.round}`, e.seq);
    }
    if (kind === "think") {
      const start = num(d.startRound) ?? e.round;
      const key = `${agent}|${e.playerId}|${start}`;
      const prev = ix.pendingThink.get(key);
      if (prev != null) {
        ix.turns[prev].thinkingSeq = e.seq;
        e.thinkingForSeq = prev;
        ix.pendingThink.delete(key);
      }
    }
    ix.turns.push(e);
    push(ix.byLife, agent, e.seq);
    push(ix.bySlot, d.agentId, e.seq);
    if (ix.lastT == null || d.t > ix.lastT) ix.lastT = d.t;
  }
  /** Trace format: the world message that answered a call gives the turn its result line and its marks. */
  applyAnswer(e, answer, answerSeq) {
    e.answerSeq = answerSeq;
    const parts = worldMessageParts(answer, e.tool);
    const lines = parts.result.split("\n").filter((l) => l.trim());
    const first = (e.tool == null ? lines.find((l) => /^Nothing happened: your reply could not be used/.test(l)) : null) ?? lines[0] ?? parts.closing ?? "";
    const died = e.marks.includes("died") ? e.result : null;
    e.result = clip(first) || null;
    const marks = new Set(e.marks);
    marks.delete("failed");
    marks.delete("refused");
    if (/^(?:You walked[^.]*\. )?Nothing happened\b/.test(first)) marks.add(e.tool === "think" ? "refused" : "failed");
    if (parts.notices.length) marks.add("notice");
    e.marks = [...marks];
    if (died && e.result !== died) e.result = clip(`${e.result ?? ""} | ${died}`);
  }
  addEvent(ix, ev, file, off, len) {
    if (typeof ev.agentId !== "string" || typeof ev.t !== "number" || ev.kind === "thought" || ev.kind === "focus") return;
    const seqs = ix.bySlot.get(ev.agentId);
    if (!seqs) return;
    let lo = 0, hi = seqs.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (ix.turns[seqs[mid]].t <= ev.t) lo = mid + 1;
      else hi = mid;
    }
    if (!lo) return;
    let e = ix.turns[seqs[lo - 1]];
    for (let i = lo - 1; i >= 0 && !TURN_KINDS.has(e.kind); i--) e = ix.turns[seqs[i]];
    if (!TURN_KINDS.has(e.kind)) return;
    if (ev.playerId != null && e.playerId != null && ev.playerId !== e.playerId) return;
    e.evs.push({ file, off, len });
    const text = typeof ev.text === "string" ? ev.text : "";
    const marks = new Set(e.marks);
    const answered = e.answerSeq != null;
    const addResult = (r, always = false) => {
      if (answered && !always) return;
      e.result = clip(e.result ? `${e.result} | ${r}` : r);
    };
    if (ev.kind === "action") {
      const i = text.indexOf(" -> ");
      const r = i >= 0 ? text.slice(i + 4) : text;
      const type = ev.data?.action?.type;
      addResult(ev.data?.reflex ? text : r);
      if (answered) {
      } else if (type === "think" && !ev.data?.think) marks.add("refused");
      else if (!ev.data?.think && type !== "search" && stepFailed(r)) marks.add("failed");
    } else if (ev.kind === "system" && (ev.data?.invalidAction || ev.data?.parseError)) {
      marks.add("invalid");
      addResult(text);
    } else if (ev.kind === "say") {
      marks.add("said");
      if (!e.say) e.say = clip(text);
    } else if (ev.kind === "death") {
      marks.add("died");
      addResult(text, true);
    }
    e.marks = [...marks];
  }
  summary(e) {
    const { file: _f, off: _o, len: _l, sig: _s, evs: _e, lifeIndex: _i, tool: _t, answerSeq: _a, ...rest } = e;
    return rest;
  }
  /** The lives of a run with their turn counts: every life with a record, and every life with a line in the log. */
  agents(run) {
    const runId = this.pickRun(run);
    const ix = runId ? this.runsIdx.get(runId) : void 0;
    const now = Date.now();
    if (!runId) return { run: null, runs: this.runs(), now, lastT: null, lastSeq: null, agents: [] };
    const lives = this.livesOf(runId);
    const byId = new Map(lives.map((l) => [l.lifeId, l]));
    const rows = /* @__PURE__ */ new Map();
    const row = (agentId, lifeIndex) => {
      const agent = lifeKey(agentId, lifeIndex);
      let r = rows.get(agent);
      if (!r) rows.set(agent, r = { agent, agentId, lifeIndex, playerId: null, name: null, family: null, motherName: null, alive: false, age: null, turns: 0, firstT: null, lastT: null, lastSeq: null });
      return r;
    };
    for (const l of lives) {
      const r = row(l.agentId, l.lifeIndex);
      Object.assign(r, l, { alive: l.diedAt == null && l.lostAt == null, age: l.ageAtDeath, motherName: l.motherLifeId ? byId.get(l.motherLifeId)?.name ?? null : null });
    }
    for (const [agent, seqs] of ix?.byLife ?? []) {
      const first = ix.turns[seqs[0]], last = ix.turns[seqs[seqs.length - 1]];
      const r = row(first.agentId, first.lifeIndex);
      r.playerId ??= first.playerId;
      r.turns = ix.counts.get(agent) ?? 0;
      r.firstT = first.t;
      r.lastT = last.t;
      r.lastSeq = last.seq;
      r.name ??= this.names.get(`${runId}|${agent}`) ?? null;
      if (r.lifeId == null) r.alive = !last.marks.includes("died");
      if (r.age == null) for (let i = seqs.length - 1; i >= 0 && r.age == null; i--) r.age = ix.turns[seqs[i]].age;
    }
    const familiesByLife = /* @__PURE__ */ new Map();
    for (const r of rows.values()) {
      r.family = familyOfName(r.name) ?? ix?.families.get(r.agent) ?? null;
      if (r.family && r.lifeId) familiesByLife.set(r.lifeId, r.family);
    }
    for (const r of rows.values()) {
      r.family ??= familiesByLife.get(r.motherLifeId ?? "") ?? familiesByLife.get(r.lineageId ?? "") ?? null;
    }
    return { run: runId, runs: this.runs(), now, lastT: ix?.lastT ?? null, lastSeq: ix && ix.turns.length ? ix.turns.length - 1 : null, agents: [...rows.values()].sort((a, b) => a.agent < b.agent ? -1 : 1) };
  }
  /**
   * Turns in log order: of one life (agent) or of all, after a cursor (after: seq) and/or from a wall time on (since:
   * ms). limit of them from the start of the match, or with recent the last limit. Background lines (year notes,
   * skipped nudges) only with background.
   */
  list(q) {
    const runId = this.pickRun(q.run);
    const ix = runId ? this.runsIdx.get(runId) : void 0;
    if (!ix) return { run: runId, entries: [], more: false, lastSeq: null };
    const limit = Math.max(1, Math.min(q.limit ?? TURNS_DEFAULT_LIMIT, TURNS_MAX_LIMIT));
    const seqs = q.agent ? ix.byLife.get(q.agent) ?? [] : null;
    const count = seqs ? seqs.length : ix.turns.length;
    const at = (i) => seqs ? ix.turns[seqs[i]] : ix.turns[i];
    let lo = 0, hi = count;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      const e = at(mid);
      if (q.after != null && e.seq <= q.after || q.since != null && e.t < q.since) lo = mid + 1;
      else hi = mid;
    }
    const keep = (e) => q.background || TURN_KINDS.has(e.kind);
    const out = [];
    let more = false;
    if (q.recent) {
      for (let i = count - 1; i >= lo; i--) {
        const e = at(i);
        if (!keep(e)) continue;
        if (out.length >= limit) {
          more = true;
          break;
        }
        out.push(e);
      }
      out.reverse();
    } else {
      for (let i = lo; i < count; i++) {
        const e = at(i);
        if (!keep(e)) continue;
        if (out.length >= limit) {
          more = true;
          break;
        }
        out.push(e);
      }
    }
    return { run: runId, entries: out.map((e) => this.summary(e)), more, lastSeq: ix.turns.length ? ix.turns.length - 1 : null };
  }
  readAt(file, off, len) {
    let fd = null;
    try {
      fd = openSync(file.path, "r");
      const buf = Buffer.allocUnsafe(len);
      const n = readSync(fd, buf, 0, len, off);
      return JSON.parse(buf.toString("utf8", 0, n));
    } catch {
      return null;
    } finally {
      if (fd != null) closeSync(fd);
    }
  }
  /** One turn with everything that was sent and came back. null: no such turn (or its file is gone). */
  one(seq, run, opts = {}) {
    const runId = this.pickRun(run);
    const ix = runId ? this.runsIdx.get(runId) : void 0;
    const e = ix?.turns[seq];
    if (!ix || !e) return null;
    const d = this.readAt(e.file, e.off, e.len);
    if (!d) return null;
    const dir = path2.dirname(e.file.path);
    const sha = typeof d.systemSha === "string" && /^[0-9a-f]{64}$/.test(d.systemSha) ? d.systemSha : null;
    let system = null;
    if (sha) {
      let text = null;
      try {
        text = readFileSync(path2.join(dir, "prompts", `${sha}.txt`), "utf8");
      } catch {
      }
      system = { sha, text };
    }
    const messages = [];
    const isTrace = e.format === "trace";
    const canonical = isTrace && Array.isArray(d.canonical);
    const sent = canonical ? d.canonical : Array.isArray(d.messages) ? d.messages : null;
    if (isTrace && !opts.conversation) {
    } else if (sent) {
      for (const m of sent) {
        if (!m || m.role === "system") continue;
        let content = messageText(m.content);
        if (Array.isArray(m.tool_calls)) for (const c of m.tool_calls) content += `${content ? "\n" : ""}<tool_call>
{"name": ${JSON.stringify(c?.function?.name ?? null)}, "arguments": ${typeof c?.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c?.function?.arguments ?? {})}}
</tool_call>`;
        messages.push({ role: String(m.role), content });
      }
    } else {
      const body = typeof d.observation === "string" ? d.observation : typeof d.input === "string" ? d.input : null;
      if (body != null) messages.push({ role: "user", content: body });
    }
    const big = /* @__PURE__ */ new Set(["observation", "reply", "content", "messages", "canonical", "reasoning", "reasoningText", "input", "partialThought", "partialReply", "systemSha", "error", "t", "agentId", "playerId", "lifeIndex", "round"]);
    const meta = {};
    for (const [k, v] of Object.entries(d)) if (!big.has(k)) meta[k] = v;
    let trace;
    if (isTrace) {
      if (isObj(d.request)) {
        meta.request = Object.fromEntries(Object.entries(d.request).map(([k, v]) => {
          const n = JSON.stringify(v)?.length ?? 0;
          return [k, n > 1500 ? `(${n.toLocaleString("en-US")} characters, in the log)` : v];
        }));
      }
      const r = e.kind !== "decision" ? null : typeof d.canonicalReply === "string" ? parseTraceCall(d.canonicalReply) : parseTraceCall(d.reply, d.toolCalls);
      const a = e.answerSeq != null ? ix.turns[e.answerSeq] : null;
      const answer = a ? this.readAt(a.file, a.off, a.len)?.observation : null;
      const tools = opts.conversation && Array.isArray(d.request?.tools) ? d.request.tools.map((t) => ({ name: String(t?.function?.name ?? t?.name ?? "?"), description: String(t?.function?.description ?? t?.description ?? ""), parameters: t?.function?.parameters ?? t?.input_schema ?? null })) : null;
      trace = {
        call: r && "call" in r ? r.call : null,
        callError: r && "error" in r ? r.error : null,
        told: typeof d.observation === "string" ? d.observation : null,
        answer: typeof answer === "string" ? answer : null,
        window: isObj(d.trace) ? { turns: num(d.trace.turns), dropped: num(d.trace.dropped), cuts: num(d.trace.cuts) } : null,
        cachedTokens: num(d.cachedTokens),
        messageCount: sent ? sent.filter((m) => m && m.role !== "system").length : 0,
        firstReply: str(d.firstReply),
        canonical,
        tools
      };
    }
    const events = [];
    for (const r of e.evs) {
      const ev = this.readAt(r.file, r.off, r.len);
      if (ev) events.push({ seq: num(ev.seq), t: Number(ev.t), kind: String(ev.kind), text: String(ev.text ?? ""), ...ev.data && typeof ev.data === "object" ? { data: ev.data } : {} });
    }
    const side = e.thinkingSeq == null ? null : ix.turns[e.thinkingSeq];
    const notebook = e.kind === "think" ? d : side ? this.readAt(side.file, side.off, side.len) : null;
    return {
      ...this.summary(e),
      run: ix.runId,
      system,
      messages,
      reply: typeof d.content === "string" ? d.content : typeof d.reply === "string" ? d.reply : null,
      reasoning: str(d.reasoning) ?? str(d.partialThought),
      error: typeof d.error === "string" ? d.error : typeof d.held === "string" ? d.held : null,
      meta,
      events,
      ...notebook ? { notebook: thinkingNotebook(notebook) } : {},
      ...trace ? { trace } : {}
    };
  }
};
function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => typeof p?.text === "string" ? p.text : "").join("");
  return "";
}
function push(m, k, v) {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}
var BadRequest = class extends Error {
};
function intParam(url, name) {
  const raw = url.searchParams.get(name);
  if (raw == null || raw === "") return null;
  if (!/^\d{1,16}$/.test(raw)) throw new BadRequest(`${name} must be a non-negative integer`);
  return Number(raw);
}
function flag(url, name) {
  const v = url.searchParams.get(name);
  return v != null && v !== "0" && v !== "false";
}
function handleTurnsApi(url, res, log, extra) {
  const p = url.pathname;
  if (!(p === "/api/turns" || p.startsWith("/api/turns/"))) return false;
  const send = (status, body) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(body));
  };
  const run = url.searchParams.get("run");
  (async () => {
    if (run != null && !/^[A-Za-z0-9_.-]{1,120}$/.test(run)) return send(404, { error: "unknown run" });
    const tl = log();
    if (!tl) return send(200, p === "/api/turns/agents" ? { run: null, runs: [], now: Date.now(), lastT: null, lastSeq: null, agents: [], ...extra?.() } : { run: null, now: Date.now(), turns: [], more: false, lastSeq: null });
    if (run != null && !tl.runs().includes(run)) return send(404, { error: "unknown run" });
    await tl.refresh(run);
    if (p === "/api/turns/agents") return send(200, { ...tl.agents(run), ...extra?.() });
    if (p === "/api/turns") {
      const agent = url.searchParams.get("agent");
      if (agent != null && !/^[A-Za-z0-9_-]{1,40}\.\d{1,6}$/.test(agent)) throw new BadRequest("agent must look like a03.1");
      const full = flag(url, "full");
      const limit = Math.min(intParam(url, "limit") ?? (full ? 20 : TURNS_DEFAULT_LIMIT), full ? TURNS_FULL_MAX_LIMIT : TURNS_MAX_LIMIT);
      if (limit < 1) throw new BadRequest("limit must be at least 1");
      const r = tl.list({ run, agent, after: intParam(url, "after"), since: intParam(url, "since"), limit, recent: flag(url, "recent"), background: flag(url, "background") });
      const turns = full ? r.entries.map((e) => tl.one(e.seq, run) ?? e) : r.entries;
      return send(200, { run: r.run, now: Date.now(), turns, more: r.more, lastSeq: r.lastSeq });
    }
    const rest = p.slice("/api/turns/".length);
    if (!/^\d{1,12}$/.test(rest)) return send(404, { error: "not found" });
    const one = tl.one(Number(rest), run, { conversation: flag(url, "conversation") });
    return one ? send(200, one) : send(404, { error: "unknown turn" });
  })().catch((e) => {
    if (e instanceof BadRequest) send(400, { error: e.message });
    else {
      console.error("turns api error", e);
      send(500, { error: "internal error" });
    }
  });
  return true;
}
export {
  TURNS_DEFAULT_LIMIT,
  TURNS_FULL_MAX_LIMIT,
  TURNS_MAX_LIMIT,
  TurnLog,
  describeTraceCall,
  describeTurnAction,
  fileLives,
  handleTurnsApi,
  lifeKey,
  openingAge,
  pageAge,
  pageName,
  parseTraceCall,
  toTurnLife,
  worldMessageParts
};

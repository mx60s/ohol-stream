// The project turn reader, bundled from logreader commit 07fe2bbec8a925564513a36c82af5dea2771e0b9.

// agents/src/turnlog.ts
import { closeSync, openSync, promises as fsp, readdirSync as readdirSync2, readFileSync as readFileSync2, readSync, statSync as statSync2 } from "node:fs";
import path4 from "node:path";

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

// agents/src/game/gameData.ts
import { fileURLToPath as fileURLToPath2 } from "node:url";
import path3 from "node:path";

// agents/src/config.ts
import { readFileSync, existsSync as existsSync2 } from "node:fs";
import path2 from "node:path";
import { fileURLToPath } from "node:url";

// agents/src/genome/nprandom.ts
var M64 = (1n << 64n) - 1n;
var M128 = (1n << 128n) - 1n;
var PCG_MULT = 2549297995355413924n << 64n | 4865540595714422341n;

// agents/src/traits.ts
var STUDY_TRAIT_DIMS = ["O", "C", "E", "A", "N"];
var LEGACY_TRAIT_DIMS = ["openness", "conscientiousness", "extraversion", "agreeableness", "neuroticism"];
var PRESETS = {
  study: {
    traits: STUDY_TRAIT_DIMS,
    founders: "simplex",
    founderSd: 0.3,
    wMother: 0.9,
    wCiv: 0.05,
    mutationSd: 0.13,
    noiseSd: 0.25,
    clip: 1,
    clipGenotype: false,
    adultAge: 14
  },
  legacy: {
    traits: LEGACY_TRAIT_DIMS,
    founders: "normal",
    founderSd: 1,
    wMother: 1,
    wCiv: 0,
    mutationSd: 0.15,
    noiseSd: 0,
    clip: 2.5,
    clipGenotype: true,
    adultAge: 14
  }
};
var DEFAULT_TRAIT_SEED = 20261204;
function parseTraitDims(raw, fallback = STUDY_TRAIT_DIMS) {
  if (!raw || !raw.trim()) return [...fallback];
  const out = [];
  for (const part of raw.split(",")) {
    const d = part.trim();
    if (!d) continue;
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(d)) throw new Error(`TRAIT_DIMS: invalid dimension name "${d}"`);
    if (!out.includes(d)) out.push(d);
  }
  return out.length ? out : [...fallback];
}
function genomeParamsFromEnv(env2) {
  const model = env2.TRAIT_MODEL?.trim() || "study";
  const base = PRESETS[model];
  if (!base) throw new Error(`TRAIT_MODEL=${model}: expected "study" or "legacy"`);
  const num3 = (k, d) => {
    const raw = env2[k];
    if (raw == null || raw.trim() === "") return d;
    const v = Number(raw);
    if (!Number.isFinite(v)) throw new Error(`${k}=${raw} is not a number`);
    return v;
  };
  const founders = env2.TRAIT_FOUNDERS?.trim() || base.founders;
  if (founders !== "simplex" && founders !== "normal") throw new Error(`TRAIT_FOUNDERS=${founders}: expected "simplex" or "normal"`);
  const seed = num3("TRAIT_SEED", DEFAULT_TRAIT_SEED);
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`TRAIT_SEED=${env2.TRAIT_SEED}: expected a non-negative integer`);
  const p = {
    model,
    traits: parseTraitDims(env2.TRAIT_DIMS, base.traits),
    founders,
    founderSd: num3("TRAIT_FOUNDER_SD", base.founderSd),
    wMother: num3("TRAIT_W_MOTHER", base.wMother),
    wCiv: num3("TRAIT_W_CIV", base.wCiv),
    mutationSd: num3("TRAIT_MUTATION_SD", base.mutationSd),
    noiseSd: num3("TRAIT_NOISE_SD", base.noiseSd),
    clip: num3("TRAIT_CLIP", base.clip),
    clipGenotype: env2.TRAIT_CLIP_GENOTYPE ? env2.TRAIT_CLIP_GENOTYPE === "1" : base.clipGenotype,
    adultAge: num3("TRAIT_ADULT_AGE", base.adultAge),
    seed
  };
  if (p.clip <= 0 || p.founderSd < 0 || p.mutationSd < 0 || p.noiseSd < 0) throw new Error("TRAIT_CLIP must be > 0 and the SDs >= 0");
  if (p.wMother < 0 || p.wCiv < 0 || p.wMother + p.wCiv > 1 + 1e-12) throw new Error("TRAIT_W_MOTHER and TRAIT_W_CIV must be >= 0 and sum to at most 1");
  return p;
}

// agents/src/agent/pods.ts
var trimSlash = (u) => u.replace(/\/+$/, "");
function parsePods(raw, llmBaseUrl2, mixerUrl) {
  if (!raw || !raw.trim()) {
    return { pods: [{ name: "default", llm: trimSlash(llmBaseUrl2), mixer: mixerUrl?.trim() ? trimSlash(mixerUrl.trim()) : null }], explicit: false };
  }
  let arr;
  try {
    arr = JSON.parse(raw);
  } catch {
    throw new Error("LLM_PODS must be a JSON array of {name, llm, mixer}");
  }
  if (!Array.isArray(arr) || !arr.length) throw new Error("LLM_PODS must be a non-empty JSON array");
  const pods = [];
  for (const p of arr) {
    const name = typeof p?.name === "string" ? p.name.trim() : "";
    const llm = typeof p?.llm === "string" ? trimSlash(p.llm.trim()) : "";
    const mixer = typeof p?.mixer === "string" && p.mixer.trim() ? trimSlash(p.mixer.trim()) : null;
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(name)) throw new Error(`LLM_PODS: bad pod name ${JSON.stringify(p?.name)}`);
    if (!/^https?:\/\//.test(llm)) throw new Error(`LLM_PODS: pod ${name} needs an http(s) "llm" URL`);
    if (mixer && !/^https?:\/\//.test(mixer)) throw new Error(`LLM_PODS: pod ${name} has a bad "mixer" URL`);
    if (pods.some((x) => x.name === name)) throw new Error(`LLM_PODS: pod name ${name} used twice`);
    pods.push({ name, llm, mixer });
  }
  return { pods, explicit: true };
}
function parseStudyArm(raw) {
  const v = raw?.trim() ?? "";
  if (!v) return null;
  if (v === "mixed" || v === "control") return v;
  throw new Error(`STUDY_ARM=${v}: expected "mixed" or "control"`);
}
function parseControlAdapter(env2) {
  const name = env2.CONTROL_ADAPTER?.trim() ?? "";
  if (!name) {
    const left = ["CONTROL_ADAPTER_SOURCE", "CONTROL_ADAPTER_EXPECT_B_SHA256", "CONTROL_ADAPTER_EXPECT_SCALE", "CONTROL_ADAPTER_ALLOW_CANDIDATE"].filter((k) => env2[k]?.trim());
    if (left.length) throw new Error(`CONTROL_ADAPTER is empty (plain base) but ${left.join(", ")} ${left.length > 1 ? "are" : "is"} set: clear ${left.length > 1 ? "them" : "it"}, or set CONTROL_ADAPTER`);
    return null;
  }
  const source = env2.CONTROL_ADAPTER_SOURCE?.trim() ?? "";
  const bSha256 = env2.CONTROL_ADAPTER_EXPECT_B_SHA256?.trim().toLowerCase() ?? "";
  const scaleRaw = env2.CONTROL_ADAPTER_EXPECT_SCALE?.trim() ?? "";
  const scale = Number(scaleRaw || NaN);
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) throw new Error(`CONTROL_ADAPTER=${name}: expected a served model name ([A-Za-z0-9_.-])`);
  if (name === "base") throw new Error("CONTROL_ADAPTER=base is the base model's name, not an adapter");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source)) throw new Error(`CONTROL_ADAPTER needs CONTROL_ADAPTER_SOURCE, the adapter's manifest key (<kind>/<entry>); got "${source}"`);
  if (!/^[0-9a-f]{64}$/.test(bSha256)) throw new Error("CONTROL_ADAPTER needs CONTROL_ADAPTER_EXPECT_B_SHA256: the sha256 of the published B.safetensors (64 hex)");
  if (!(Number.isFinite(scale) && scale > 0)) throw new Error(`CONTROL_ADAPTER needs CONTROL_ADAPTER_EXPECT_SCALE > 0 (the multiplier baked into the served B); got "${scaleRaw}"`);
  return { name, source, bSha256, scale };
}

// agents/src/agent/mixed-identity.ts
var HEX64 = /^[0-9a-f]{64}$/;
function parseMixedIdentity(env2) {
  const raw = env2.MIXED_POLES_B_SHA256?.trim() ?? "";
  if (!raw) return null;
  const poles = {};
  for (const item of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^([A-Za-z0-9]+_(?:high|low)):([0-9a-fA-F]{64})$/.exec(item);
    if (!m) throw new Error(`MIXED_POLES_B_SHA256: "${item.slice(0, 40)}" is not <trait>_high|low:<64 hex>`);
    if (poles[m[1]]) throw new Error(`MIXED_POLES_B_SHA256: pole ${m[1]} given twice`);
    poles[m[1]] = m[2].toLowerCase();
  }
  const traits = new Set(Object.keys(poles).map((p) => p.replace(/_(high|low)$/, "")));
  for (const t of traits) if (!poles[`${t}_high`] || !poles[`${t}_low`]) throw new Error(`MIXED_POLES_B_SHA256: trait ${t} needs both poles`);
  const a0Sha256 = env2.MIXED_A0_SHA256?.trim().toLowerCase() ?? "";
  const scalingVersion = env2.MIXED_SCALING_VERSION?.trim() ?? "";
  const scalingSha256 = env2.MIXED_SCALING_SHA256?.trim().toLowerCase() ?? "";
  if (!HEX64.test(a0Sha256)) throw new Error("MIXED_POLES_B_SHA256 needs MIXED_A0_SHA256: the sha256 of A0.safetensors (64 hex)");
  if (!scalingVersion) throw new Error("MIXED_POLES_B_SHA256 needs MIXED_SCALING_VERSION: the scaling spec's version");
  if (!HEX64.test(scalingSha256)) throw new Error("MIXED_POLES_B_SHA256 needs MIXED_SCALING_SHA256: the sha256 of the scaling spec file (64 hex)");
  const set = env2.MIXER_SET?.trim() || "cleaned";
  return { set, poles: Object.fromEntries(Object.entries(poles).sort(([a], [b]) => a < b ? -1 : 1)), a0Sha256, scalingVersion, scalingSha256, isolationAudit: env2.MIXED_ISOLATION_AUDIT?.trim() === "1" };
}

// agents/src/agent/tester.ts
function parseTesterGoals(raw, warn = console.error) {
  if (!raw || !raw.trim()) return [];
  let v;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    warn(`TESTER_GOALS is not valid JSON (${e.message}); tester mode is OFF`);
    return [];
  }
  if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) {
    warn(`TESTER_GOALS must be a JSON array of strings; tester mode is OFF`);
    return [];
  }
  return v.map((s) => s.trim()).filter(Boolean);
}

// agents/src/agent/llm.ts
var SEC = 1e3;
var MIN = 60 * SEC;

// agents/src/agent/thinkcut.ts
var THINK_CUT_MODES = ["hard", "sentence", "paragraph"];
function thinkCutProblems(c) {
  const out = [];
  const raw = c.llmThinkCutRaw;
  if (raw != null && raw !== "" && !THINK_CUT_MODES.includes(raw)) return [`LLM_THINK_CUT=${raw} is not one of ${THINK_CUT_MODES.join(", ")}`];
  if (!c.llmThinkCut || c.llmThinkCut === "hard") return out;
  const m = `LLM_THINK_CUT=${c.llmThinkCut}`;
  if (c.llmReasoningStyle !== "vllm") out.push(`${m} needs LLM_REASONING_STYLE=vllm`);
  if (c.llmReasoningCap === false) out.push(`${m} needs LLM_REASONING_CAP=1`);
  if (!(c.llmReasoningMaxTokens >= 100)) out.push(`${m} needs LLM_REASONING_MAX_TOKENS (the limit) >= 100; got ${c.llmReasoningMaxTokens}`);
  if (c.llmCaptureReasoning === false) out.push(`${m} needs LLM_CAPTURE_REASONING=1 (the logs must hold the thought the cut ended)`);
  const a = c.llmThinkCutAllowanceTokens ?? 150, ans = c.llmThinkCutAnswerTokens ?? 400;
  if (!(a >= 50 && a <= 1e3)) out.push(`LLM_THINK_CUT_ALLOWANCE_TOKENS must be 50-1000 (the measured next sentence end past the limit: p99 38, max 119); got ${a}`);
  if (!(ans >= 150 && ans <= 1e3)) out.push(`LLM_THINK_CUT_ANSWER_TOKENS must be 150-1000 (measured replies: max 189); got ${ans}`);
  const total = c.llmReasoningMaxTokens + a + ans;
  if (c.llmDecisionMaxTokens != null && total > c.llmDecisionMaxTokens) out.push(`limit + allowance + answer (${total}) exceeds LLM_DECISION_MAX_TOKENS (${c.llmDecisionMaxTokens})`);
  return out;
}

// agents/src/agent/thinkturn.ts
var THINK_DEADLINE_MAX_MS = 3e5;
function thinkTurnProblems(c) {
  if (!c.thinkTurn) return c.thinkHint ? ["THINK_HINT=1 with THINK_TURN=0: the hint would offer an action that doesn't exist"] : [];
  const out = [];
  if (!c.turnClock) out.push("THINK_TURN=1 needs TURN_CLOCK=1 (a thinking turn is counted in the coordinator's rounds)");
  const gameS = (c.thinkTurns ?? 3) * (c.turnGameS ?? 2.4);
  const pip = 4 + (c.foodBonusS ?? 18);
  if (gameS >= pip) out.push(`THINK_TURNS x TURN_GAME_S (${gameS} game s) is not less than the fastest food drain per pip (${pip} game s): the prompt's food statement would be false`);
  if (c.turnClock && (c.thinkDeadlineMs ?? 0) > THINK_DEADLINE_MAX_MS)
    out.push(`THINK_DEADLINE_S (${(c.thinkDeadlineMs ?? 0) / 1e3}) exceeds ${THINK_DEADLINE_MAX_MS / 1e3}: the world would wait that long at a thinker's return round`);
  if (!c.thinkModel) out.push(`THINK_MODEL is empty (use "route" for the life's own model)`);
  return out;
}
function ordinaryThinkingProblems(c) {
  const v = c.llmOrdinaryThinking ?? "on";
  if (v !== "on" && v !== "off") return [`LLM_ORDINARY_THINKING must be "on" or "off"; got "${v}"`];
  if (v === "on") return [];
  const out = [];
  if (c.llmReasoningStyle !== "vllm") out.push("LLM_ORDINARY_THINKING=off needs LLM_REASONING_STYLE=vllm (thinking is switched off through vLLM's chat template)");
  const cut = c.llmThinkCutRaw ?? c.llmThinkCut;
  if (cut && cut !== "hard") out.push(`LLM_ORDINARY_THINKING=off with LLM_THINK_CUT=${cut}: there is no thought to cut; set LLM_THINK_CUT=hard`);
  if (c.promptThinkingLimit) out.push("LLM_ORDINARY_THINKING=off with PROMPT_THINKING_LIMIT=1: the prompt would state a thinking budget that no ordinary turn has");
  if (!(Number.isFinite(c.llmReplyMaxTokens) && (c.llmReplyMaxTokens ?? 0) >= 64)) out.push(`LLM_REPLY_MAX_TOKENS must be at least 64 (a reply alone); got ${c.llmReplyMaxTokens}`);
  return out;
}

// agents/src/agent/thinknudge.ts
var THINK_NUDGE_TEXT = `It may be time to reflect on your goals and what you have learned. Call "think" this round.`;
function thinkNudgeProblems(c) {
  if (!c.thinkNudge) return [];
  const out = [];
  if (!c.thinkTurn) out.push("THINK_NUDGE=1 with THINK_TURN=0: the nudge would ask for an action that doesn't exist");
  const every = c.thinkNudgeEveryTurns;
  if (!(Number.isFinite(every) && (every ?? 0) >= 2)) out.push(`THINK_NUDGE_EVERY_TURNS must be a number of rounds, at least 2; got ${every}`);
  const share = c.thinkNudgeShare;
  if (!(Number.isFinite(share) && share >= 0 && share <= 1)) out.push(`THINK_NUDGE_SHARE must be a number between 0 and 1; got ${share}`);
  if (!(c.thinkNudgeText ?? "").trim()) out.push("THINK_NUDGE_TEXT is empty");
  return out;
}

// agents/src/backup/settings.ts
function backupSettings(env2) {
  const num3 = (k, d) => env2[k] && Number.isFinite(Number(env2[k])) ? Number(env2[k]) : d;
  const owner = (env2.BACKUP_HF_OWNER ?? "").trim();
  const name = (env2.BACKUP_HF_REPO ?? "").trim();
  return {
    mode: (env2.BACKUP ?? "").trim() || "off",
    repo: name.includes("/") ? name : owner && name ? `${owner}/${name}` : "",
    endpoint: ((env2.BACKUP_HF_ENDPOINT ?? "").trim() || "https://huggingface.co").replace(/\/+$/, ""),
    everyMin: Math.max(1, num3("BACKUP_EVERY_MIN", 30)),
    worldEveryMin: Math.max(1, num3("BACKUP_WORLD_EVERY_MIN", 60)),
    alertUnbackedMb: Math.max(1e-3, num3("BACKUP_ALERT_UNBACKED_MB", 1024)),
    alertFailedCycles: Math.max(1, Math.floor(num3("BACKUP_ALERT_FAILED_CYCLES", 3))),
    chunkMaxMb: Math.max(1, num3("BACKUP_CHUNK_MAX_MB", 64)),
    allowNoBackup: env2.ALLOW_NO_BACKUP === "1"
  };
}

// agents/src/agent/layout.ts
function loopSwitchProblems(c) {
  const out = [];
  if (c.actionListRaw !== void 0 && c.actionListRaw !== "" && c.actionListRaw !== "0" && c.actionListRaw !== "1") out.push(`ACTION_LIST must be 0 or 1; got "${c.actionListRaw}"`);
  if (c.rememberWording !== void 0 && !["today", "examples"].includes(c.rememberWording)) out.push(`REMEMBER_WORDING must be today or examples; got "${c.rememberWording}"`);
  if (c.goalWording !== void 0 && !["today", "owner"].includes(c.goalWording)) out.push(`GOAL_WORDING must be today or owner; got "${c.goalWording}"`);
  if (c.waitWake !== void 0 && c.waitWake !== "all" && c.waitWake !== "urgent") out.push(`WAIT_WAKE must be "all" or "urgent"; got "${c.waitWake}"`);
  if (c.obsLayout !== void 0 && c.obsLayout !== "current" && c.obsLayout !== "v2") out.push(`OBS_LAYOUT must be "current" or "v2"; got "${c.obsLayout}"`);
  if (c.obsActions !== void 0 && !(Number.isInteger(c.obsActions) && c.obsActions >= 10 && c.obsActions <= 30)) out.push(`OBS_ACTIONS must be a whole number from 10 to 30; got ${c.obsActions}`);
  return out;
}

// agents/src/config.ts
var root = path2.resolve(path2.dirname(fileURLToPath(import.meta.url)), "../..");
for (const f of process.env.OHOL_NO_DOTENV === "1" ? [] : [path2.join(root, ".env"), path2.join(root, "agents/.env")]) {
  if (!existsSync2(f)) continue;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === void 0) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
var env = process.env;
var num = (k, d) => env[k] ? Number(env[k]) : d;
var gameAdmissions = {
  joinStaggerMs: num("JOIN_STAGGER_GAME_S", 90) * 1e3,
  respawnDelayMinMs: num("RESPAWN_DELAY_MIN_GAME_S", 30) * 1e3,
  respawnDelayMaxMs: num("RESPAWN_DELAY_MAX_GAME_S", 90) * 1e3,
  familyRoomMaxHoldMs: num("FAMILY_ROOM_MAX_HOLD_GAME_S", 600) * 1e3,
  eveMinGapMs: num("EVE_MIN_GAP_GAME_S", 300) * 1e3
};
if (env.TURN_CLOCK === "1" && (Object.values(gameAdmissions).some((n) => !Number.isFinite(n) || n < 0) || gameAdmissions.respawnDelayMaxMs < gameAdmissions.respawnDelayMinMs)) {
  throw new Error("Lockstep admission durations must be finite, nonnegative game seconds and the minimum respawn delay must not exceed its maximum.");
}
var continuous = env.CONTINUOUS === "1";
var decisionCycleMs = num("DECISION_CYCLE_MS", num("DECISION_INTERVAL_MS", 8e3));
var llmBaseUrl = env.LLM_BASE_URL ?? "https://openrouter.ai/api/v1";
var llmModel = env.LLM_MODEL ?? "google/gemini-3.8-flash";
var OPENROUTER = "https://openrouter.ai/api/v1";
var isOpenRouter = (u) => /openrouter\.ai/.test(u);
var secret = (k) => {
  if (env[k]) return env[k];
  const f = env[`${k}_FILE`]?.replace(/^~(?=\/)/, env.HOME ?? "~");
  return f && existsSync2(f) ? readFileSync(f, "utf8").trim() : void 0;
};
if (!env.OPENROUTER_API_KEY) {
  const k = secret("OPENROUTER_API_KEY");
  if (k) env.OPENROUTER_API_KEY = k;
}
var llmApiKey = secret("LLM_API_KEY") ?? env.OPENROUTER_API_KEY ?? "";
var overheadBaseUrl = env.OVERHEAD_BASE_URL || (!isOpenRouter(llmBaseUrl) && env.OPENROUTER_API_KEY ? OPENROUTER : llmBaseUrl);
var overheadApiKey = env.OVERHEAD_API_KEY || (isOpenRouter(overheadBaseUrl) ? env.OPENROUTER_API_KEY || llmApiKey : llmApiKey);
var overheadModel = env.OVERHEAD_MODEL || (isOpenRouter(overheadBaseUrl) ? "google/gemini-3.1-flash-lite" : llmModel);
if (env.TRAIT_SOURCE) console.warn(`TRAIT_SOURCE=${env.TRAIT_SOURCE} is no longer read; STUDY_ARM decides whether traits reach the model`);
var genome = genomeParamsFromEnv(env);
var studyArm = parseStudyArm(env.STUDY_ARM);
if (studyArm === "mixed" && genome.clip > 1) throw new Error(`STUDY_ARM=mixed needs TRAIT_CLIP <= 1 (adapter coefficients are in [0, 1]); got ${genome.clip}`);
function llmCallLimitsFrom(e) {
  const n = (k) => e[k] != null && e[k] !== "" && Number.isFinite(Number(e[k])) ? Number(e[k]) : null;
  const turnClock2 = e.TURN_CLOCK === "1";
  const decideS = Math.max(1, n("TURN_DECIDE_TIMEOUT_S") ?? 20);
  const deadlineS = n("LLM_CALL_DEADLINE_S") ?? (turnClock2 ? decideS : 120);
  const attemptS = n("LLM_ATTEMPT_TIMEOUT_S") ?? Math.min(45, deadlineS);
  const retries = Math.max(0, Math.floor(n("LLM_TIMEOUT_RETRIES") ?? Math.min(2, Math.floor(deadlineS / attemptS) - 1)));
  const problems = [];
  if (turnClock2 && deadlineS > decideS) problems.push(`LLM_CALL_DEADLINE_S (${deadlineS}) exceeds TURN_DECIDE_TIMEOUT_S (${decideS})`);
  if (attemptS * (1 + retries) > deadlineS) problems.push(`LLM_ATTEMPT_TIMEOUT_S (${attemptS}) x (1 + LLM_TIMEOUT_RETRIES ${retries}) exceeds LLM_CALL_DEADLINE_S (${deadlineS})`);
  return { llmCallDeadlineMs: deadlineS * 1e3, llmAttemptTimeoutMs: attemptS * 1e3, llmTimeoutRetries: retries, llmCallLimitProblems: problems };
}
var llmCallLimits = llmCallLimitsFrom(env);
if (llmCallLimits.llmCallLimitProblems.length) {
  const msg = `model call limits don't fit together: ${llmCallLimits.llmCallLimitProblems.join("; ")}`;
  if (env.STUDY_ARM) throw new Error(msg);
  console.warn(msg);
}
function controlToken() {
  const t = secret("CONTROL_TOKEN") ?? "";
  if (!t && env.CONTROL_TOKEN_FILE) console.warn(`CONTROL_TOKEN_FILE=${env.CONTROL_TOKEN_FILE} is missing or empty: /api/start, /api/halt, /api/pause and /api/resume refuse everyone`);
  return t;
}
var thinkCutMode = env.LLM_THINK_CUT === "sentence" || env.LLM_THINK_CUT === "paragraph" ? env.LLM_THINK_CUT : "hard";
var int = (k, d) => {
  const v = env[k] ? Math.floor(Number(env[k])) : d;
  return Number.isFinite(v) && v >= 0 ? v : d;
};
var OBS_LEGACY = env.OBS_LEGACY === "1";
var VIEW_RADIUS = OBS_LEGACY ? 12 : int("VIEW_RADIUS", 8);
var PEOPLE_RADIUS = OBS_LEGACY ? 16 : int("PEOPLE_RADIUS", 12);
var MAX_KINDS = OBS_LEGACY ? 20 : int("OBS_MAX_KINDS", 60);
var MAX_PEOPLE = OBS_LEGACY ? 10 : int("OBS_MAX_PEOPLE", 30);
var DANGER_RADIUS = OBS_LEGACY ? 12 : int("DANGER_RADIUS", VIEW_RADIUS);
var DEATH_STAGGER_S = (() => {
  const fromEnv = Number(env.OHOL_SETTING_deathStaggerTime);
  if (fromEnv > 0) return fromEnv;
  try {
    const f = path2.resolve(path2.dirname(fileURLToPath(import.meta.url)), "../../server/settings/deathStaggerTime.ini");
    const v = existsSync2(f) ? Number(readFileSync(f, "utf8").trim()) : NaN;
    if (v > 0) return v;
  } catch {
  }
  return 60;
})();
function serverSettingText(setting) {
  const e = env[`OHOL_SETTING_${setting}`];
  if (e != null && e !== "") return e.trim();
  try {
    const f = path2.resolve(path2.dirname(fileURLToPath(import.meta.url)), `../../server/settings/${setting}.ini`);
    return existsSync2(f) ? readFileSync(f, "utf8").trim() : "0";
  } catch {
    return "0";
  }
}
function serverSwitch(setting) {
  return serverSettingText(setting) === "1";
}
var PLAYER_SAVES_ON = serverSwitch("mtsPlayerSaves");
var HINT_RADIUS = OBS_LEGACY ? 12 : int("HINT_RADIUS", VIEW_RADIUS);
var GRAVE_NAMES = env.GRAVE_NAMES === "as-heard" ? "as-heard" : "shown";
var config = {
  oholHost: env.OHOL_HOST ?? "127.0.0.1",
  oholPort: num("OHOL_PORT", 8005),
  agentCount: num("AGENT_COUNT", 4),
  /** stable prefix for login emails; same prefix = same bodies after a restart */
  runId: env.RUN_ID ?? "pilot1",
  memoryMode: env.MEMORY_MODE === "persistent" ? "persistent" : "per-life",
  /**
   * 1 = the note-taker: a yearly summary of this life ("YOUR NOTES") rewritten in the background
   * every MEMORY_SUMMARY_TURNS turns by the agents' model (agent/memory.ts). Off by default (0):
   * agents keep their own memory instead (the reply's "remember", agent/kept.ts)
   */
  memorySummary: env.MEMORY_SUMMARY === "1",
  /**
   * MEMORY_SUMMARY=years: year lines instead of the notes. Each completed year (MEMORY_SUMMARY_TURNS
   * turns) becomes one line of facts from that year's transcript alone, written in the background by
   * the agents' model; YOUR PAST YEARS shows the last MEMORY_YEAR_LINES (default 2) of this life
   */
  // MEMORY_SUMMARY=years, or (no env change needed for a hot update) the file LOG_DIR/research/memory-years exists at start
  memoryYears: env.MEMORY_SUMMARY === "years" || existsSync2(path2.join(env.LOG_DIR ?? path2.join(root, "agents/logs"), "research", "memory-years")),
  /** 0 = write annual memory lines without reasoning. Unset or 1 uses the original reasoning settings. */
  memoryYearThinking: env.MEMORY_YEAR_THINKING !== "0",
  memoryYearLines: Math.max(1, Math.floor(num("MEMORY_YEAR_LINES", 2))),
  /** entries an agent can keep in THINGS YOU CHOSE TO REMEMBER (the reply's "remember"; agent/kept.ts) */
  memoryMaxEntries: Math.max(1, Math.floor(num("MEMORY_MAX_ENTRIES", 25))),
  /** turns between memory summaries (turn clock: 25 turns of TURN_GAME_S=2.4 = one game year; else decisions) */
  memorySummaryTurns: Math.max(1, Math.floor(num("MEMORY_SUMMARY_TURNS", 25))),
  recipeHints: env.RECIPE_HINTS !== "0",
  llmBaseUrl,
  llmApiKey,
  overheadBaseUrl,
  overheadApiKey,
  /**
   * How the agents' reasoning cap is sent: "openrouter" (reasoning.max_tokens)
   * or "vllm" (chat_template_kwargs.enable_thinking + thinking_token_budget).
   * Default: openrouter on OpenRouter, else vllm.
   */
  llmReasoningStyle: env.LLM_REASONING_STYLE === "vllm" || env.LLM_REASONING_STYLE === "openrouter" ? env.LLM_REASONING_STYLE : isOpenRouter(llmBaseUrl) ? "openrouter" : "vllm",
  llmModel,
  /** the agents' model as shown on the site and in records, when LLM_MODEL is a short served id (vLLM "m") */
  llmModelName: env.LLM_MODEL_NAME || llmModel,
  llmMaxTokens: num("LLM_MAX_TOKENS", 2e3),
  /** the serving pods' context (vLLM --max-model-len), pinned in the study (shared.env): the launch's mode-probe refuses a pod that differs; 0 = not pinned */
  llmMaxModelLen: Math.max(0, Math.floor(num("LLM_MAX_MODEL_LEN", 0))),
  /**
   * Game clock slowdown k (TIME_SCALE, default 1 = stock). The server runs its
   * whole game clock k x slower (server/patches/time-scale.patch; server/run.sh
   * reads the same TIME_SCALE). The server reports durations and speeds in wall
   * seconds already; this is for constants the client knows itself (60 s/year,
   * 3.75 tiles/s, ...) and for expressing waits in turns. Must match the server.
   */
  timeScale: num("TIME_SCALE", 1) > 0 ? num("TIME_SCALE", 1) : 1,
  /**
   * Game seconds the server adds to every food pip (FOOD_BONUS_S, default 18).
   * Must match the server: newPlayerFoodDecrementSecondsBonus with
   * mtsNewPlayerFoodBonus=1 (server/settings), or 0 when that's off. Used for
   * the food facts in the system prompt and the newborn window; the per-turn
   * food line uses the server's own drain time.
   */
  foodBonusS: Math.max(0, num("FOOD_BONUS_S", 18)),
  /**
   * Fixed decision cadence (comparability across models): at least this many ms
   * from the start of one decision to the start of the next, whatever the
   * provider latency. See cadence.ts. Default 8000.
   */
  decisionCycleMs,
  /** legacy name for the adult cycle; equals decisionCycleMs (DECISION_INTERVAL_MS is read only as a fallback for DECISION_CYCLE_MS) */
  decisionIntervalMs: decisionCycleMs,
  /** decisions while age < 2 (babies can do very little) */
  babyDecisionIntervalMs: num("BABY_DECISION_INTERVAL_MS", 15e3),
  /**
   * hard spend cap for the run; the run halts past this. 0 = no cap.
   * Default 10, or 0 (no cap) with CONTINUOUS=1 unless set explicitly.
   */
  maxCostUsd: num("MAX_COST_USD", continuous ? 0 : 10),
  // --- run limits: the run halts (all agents disconnect, no more LLM calls)
  // when any of these is hit. Restart the process to start a new run.
  /** halt once a character of a later generation than this is born */
  maxGeneration: num("MAX_GENERATION", 3),
  /** halt after this many lives in total across all slots */
  maxLives: num("MAX_LIVES", 40),
  /** halt after this many minutes */
  maxRuntimeMin: num("MAX_RUNTIME_MIN", 90),
  /** omniscient broadcast narrator; 0 disables */
  narratorIntervalMs: num("NARRATOR_INTERVAL_MS", 9e4),
  /** model for the narrator; default OVERHEAD_MODEL (see above) */
  narratorModel: env.NARRATOR_MODEL || (isOpenRouter(overheadBaseUrl) ? "anthropic/claude-sonnet-5.5" : overheadModel),
  /** no narration in these local hours, "start-end" (wraps midnight; default "23-10"); "" = always on */
  narratorQuietHours: env.NARRATOR_QUIET_HOURS ?? "23-10",
  /** time zone for NARRATOR_QUIET_HOURS */
  narratorQuietTz: env.NARRATOR_QUIET_TZ || "America/Los_Angeles",
  // --- stream director (picks the one character the stream camera follows); see director.ts
  /** ms between director decisions; 0 disables the director (focus stays null) */
  directorIntervalMs: num("DIRECTOR_INTERVAL_MS", 1e4),
  /**
   * how the director decides: "jev" (TypeSafe's Jev decision model on OpenRouter's
   * Decisions API), "llm" (DIRECTOR_MODEL chat model) or "heuristic" (no calls).
   * Default "jev" when the overhead endpoint is OpenRouter, else "llm".
   */
  directorEngine: ["jev", "llm", "heuristic"].includes(env.DIRECTOR_ENGINE ?? "") ? env.DIRECTOR_ENGINE : isOpenRouter(overheadBaseUrl) ? "jev" : "llm",
  /** model for the "llm" engine; default OVERHEAD_MODEL */
  directorModel: env.DIRECTOR_MODEL || overheadModel,
  /** decision model for the "jev" engine */
  directorJevModel: env.DIRECTOR_JEV_MODEL || "typesafe/jev-1.13",
  /** jev: leave a valid focus only if P(switch) >= this ... */
  directorSwitchP: num("DIRECTOR_SWITCH_P", 0.7),
  /** ... and combined(new pick) - combined(current focus) >= this (a major development elsewhere skips this margin) */
  directorSwitchMargin: num("DIRECTOR_SWITCH_MARGIN", 0.15),
  /** jev: combined = w * P_jev + (1 - w) * normalised heuristic salience */
  directorJevWeight: num("DIRECTOR_JEV_WEIGHT", 0.5),
  /** min ms on one character before switching (not applied on death/disconnect) */
  directorMinDwellMs: num("DIRECTOR_MIN_DWELL_MS", 3e4),
  /** jev: after this long on one person the camera rotates to another family (DIRECTOR_MAX_DWELL_MS; 0 = off) */
  directorMaxDwellMs: num("DIRECTOR_MAX_DWELL_MS", 24e4),
  /** ms to stay on a character after they die, so viewers see it */
  directorDeathHoldMs: num("DIRECTOR_DEATH_HOLD_MS", 8e3),
  /** length of a cutaway (a short look at something critical elsewhere, then back to the subject); 0 disables cutaways */
  directorCutawayMs: num("DIRECTOR_CUTAWAY_MS", 1e4),
  /** safety floor: min ms from the end of one cutaway to the start of the next (frequency is otherwise the model's judgement) */
  directorCutawayMinGapMs: num("DIRECTOR_CUTAWAY_MIN_GAP_MS", 3e4),
  /** min heuristic score of a cutaway candidate before jev/llm are asked about it */
  directorCutawayMinScore: num("DIRECTOR_CUTAWAY_MIN_SCORE", 7),
  /** heuristic engine (no model judgement): min score to take a cutaway on its own */
  directorCutawayHeuristicScore: num("DIRECTOR_CUTAWAY_HEURISTIC_SCORE", 9),
  /** jev: min P(cutaway) to take one (stricter than DIRECTOR_SWITCH_P) */
  directorCutawayP: num("DIRECTOR_CUTAWAY_P", 0.85),
  // --- "story so far" (rolling world summary, persisted in LOG_DIR/story.jsonl); see story.ts
  /** ms between story refreshes; 0 disables */
  storyIntervalMs: num("STORY_INTERVAL_MS", 9e5),
  /** model for the story; default NARRATOR_MODEL, then OVERHEAD_MODEL */
  storyModel: env.STORY_MODEL || env.NARRATOR_MODEL || overheadModel,
  // --- field notes (a researcher's write-up every 20 min, per run; LOG_DIR/<run dir>/fieldnotes.jsonl); see fieldnotes.ts
  /** ms between field notes; 0 disables */
  fieldNotesIntervalMs: num("FIELD_NOTES_INTERVAL_MS", 12e5),
  /** no field notes in these local hours (NARRATOR_QUIET_TZ), "start-end"; default "23-10"; "" = always */
  fieldNotesQuietHours: env.FIELD_NOTES_QUIET_HOURS ?? "23-10",
  /** model for the field notes; default the story's model */
  fieldNotesModel: env.FIELD_NOTES_MODEL || (isOpenRouter(overheadBaseUrl) ? "anthropic/claude-sonnet-5.5" : env.STORY_MODEL || env.NARRATOR_MODEL || overheadModel),
  /** 0 = process starts idle; begin the run with POST /api/start?token=... */
  autostart: env.AUTOSTART !== "0",
  /** 1 = anyone can start/stop runs from the dashboard (no password) */
  openControl: env.OPEN_CONTROL === "1",
  /** spend cap across all runs since this process started; Start is refused past it. 0 = no cap */
  maxTotalCostUsd: num("MAX_TOTAL_COST_USD", 0),
  /**
   * The control token for POST /api/start, /api/halt, /api/pause, /api/resume: CONTROL_TOKEN, or the file named
   * by CONTROL_TOKEN_FILE (the study launch starts from an empty environment, so it uses the file). Empty = those
   * endpoints refuse everyone (unless OPEN_CONTROL=1).
   */
  controlToken: controlToken(),
  port: num("PORT", 8787),
  /** max concurrent SSE (/api/stream) clients; more get 503 */
  sseMaxClients: num("SSE_MAX_CLIENTS", 200),
  logDir: env.LOG_DIR ?? path2.join(root, "agents/logs"),
  /** raw per-run log files (llm.jsonl, events.jsonl, ...) rotate past this many MB to a stable stamped name, llm.<YYYYMMDDTHHMMSSZ>.jsonl; 0 = never */
  logMaxFileMb: num("LOG_MAX_FILE_MB", 32),
  /**
   * last-resort cap on all run dirs under LOG_DIR together (MB). Everything is
   * kept and backed up off-site (deploy/backup-logs.sh); only past this cap are
   * the oldest rotated files deleted, never one younger than 24 h and never a
   * live file. A warning is logged when the volume passes 80%. /data
   * auto-extends to 10 GB (fly.toml). 0 = no cap
   */
  logMaxTotalMb: num("LOG_MAX_TOTAL_MB", 8192),
  // --- starting setup and rejoins (see logins.ts and README "Run setup")
  /** Eves to start the run with: logins go in one at a time until this many have appeared as Eves */
  initialEves: num("INITIAL_EVES", 2),
  gameAdmissions,
  /** after the Eves, the other first logins join one every JOIN_STAGGER_S (+- JOIN_JITTER of it), born as babies */
  joinStaggerMs: env.JOIN_STAGGER_S ? Number(env.JOIN_STAGGER_S) * 1e3 : num("LOGIN_STAGGER_MS", 9e4),
  /** relative jitter on the join stagger, 0..1 (0.3 = +-30%) */
  joinJitter: num("JOIN_JITTER", 0.3),
  /** a slot whose character died logs in again after a uniform random delay in [min, max] s */
  respawnDelayMinMs: num("RESPAWN_DELAY_MIN_S", 30) * 1e3,
  respawnDelayMaxMs: num("RESPAWN_DELAY_MAX_S", 90) * 1e3,
  /**
   * a join or respawn waits for family room (a login would be born to a mother)
   * at most this long, then logs in anyway (and may become an Eve). 0 = no limit:
   * a new Eve appears only when no woman alive can have a baby. FAMILY_ROOM_MAX_HOLD_S, default 600.
   */
  familyRoomMaxHoldMs: num("FAMILY_ROOM_MAX_HOLD_S", 600) * 1e3,
  /**
   * Early birth cap, mirrored from the server (mtsEarlyMaxBabies / mtsEarlyMaxGenerations): a woman of
   * generation <= EARLY_MAX_GENERATIONS with EARLY_MAX_BABIES children doesn't count as family room,
   * so free slots wait for a mother who can still have a baby. 0 = off.
   */
  earlyMaxBabies: num("EARLY_MAX_BABIES", 0),
  earlyMaxGenerations: num("EARLY_MAX_GENERATIONS", 5),
  /**
   * Founders' grace (FOUNDER_GRACE_YEARS, game years, default 3; 0 = off): after the starting Eves have appeared,
   * no login (no join, no respawn) until each living founder has lived this many game years since (logins.ts).
   * Pair it with the server's mtsEveBirthCooldownSeconds (= 60 x years) so the burst itself makes no baby.
   */
  founderGraceYears: Math.max(0, num("FOUNDER_GRACE_YEARS", 3)),
  /** after a login comes out as an Eve (outside the starting burst), hold joins this long: no Eve floods. 0 = off */
  eveMinGapMs: num("EVE_MIN_GAP_S", 300) * 1e3,
  /**
   * No Eves after the starting ones: a free slot waits (indefinitely) for a woman who can have a baby instead of
   * logging in as an Eve. NO_NEW_EVES=1, or live: the file LOG_DIR/research/no-new-eves exists (checked each poll).
   */
  noNewEves: env.NO_NEW_EVES === "1",
  /**
   * Nobody alive for this long (wall time) while someone could still join: one alert, repeated every 30 min while it
   * lasts (Population.checkEmptyWorld). Nobody alive with no Eve allowed is alerted at once, whatever this says.
   * EMPTY_WORLD_ALERT_S, default 600; 0 = off.
   */
  emptyWorldAlertMs: Math.max(0, num("EMPTY_WORLD_ALERT_S", 600)) * 1e3,
  // --- LLM provider outage handling and request options
  /** provider failing (401/402/403, 5xx, timeouts) for longer than this many s -> run paused, lives flagged; 0 = never pause */
  llmOutagePauseMs: num("LLM_OUTAGE_PAUSE_S", 60) * 1e3,
  /** 1 = mark the static system prompt cacheable (cache_control) for models that need explicit breakpoints (Anthropic, Gemini) */
  llmPromptCache: env.LLM_PROMPT_CACHE !== "0",
  /** 1 = record the model's reasoning text when the provider returns it (never changes the request) */
  llmCaptureReasoning: env.LLM_CAPTURE_REASONING !== "0",
  // --- OpenRouter routing and reasoning (sent only when set; see agent/llm.ts requestOptions)
  /** provider.sort: "throughput" | "latency" | "price"; "" = OpenRouter's default routing */
  llmProviderSort: env.LLM_PROVIDER_SORT ?? "",
  /** provider.order: comma-separated provider slugs to try first, e.g. "groq,cerebras" */
  llmProviderOrder: (env.LLM_PROVIDER_ORDER ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  /** provider.allow_fallbacks (with an order): 0 = only the listed providers */
  llmProviderAllowFallbacks: env.LLM_PROVIDER_ALLOW_FALLBACKS !== "0",
  /** reasoning.effort: "off" (sent as "none") | "minimal" | "low" | "medium" | "high"; "" = the model's default */
  llmReasoningEffort: env.LLM_REASONING_EFFORT ?? "",
  /** 1 = stream replies (measures time-to-first-token); the parsed result is the same */
  llmStream: env.LLM_STREAM === "1",
  // --- always-on mode and research data (see README "Research data")
  continuous,
  /**
   * CONTINUOUS only: 1 = start a fresh run (new run id, new login emails) instead
   * of resuming the one in LOG_DIR/research/current-run.json. See runstate.ts.
   */
  newRun: env.NEW_RUN === "1",
  /** set by deploy/start.sh when it launches the game server; a different value = the server restarted */
  gameServerEpoch: env.GAME_SERVER_EPOCH ?? "",
  /**
   * 1 = resume the run after a game-server restart (machine restart, redeploy); 0 = a fresh run. Unset: on when the
   * server keeps living players across restarts (mtsPlayerSaves=1, player-saves.patch), so they are reconnected
   * instead of being orphaned under the old run's emails until they die
   */
  resumeAcrossServerRestart: env.RESUME_ACROSS_SERVER_RESTART ? env.RESUME_ACROSS_SERVER_RESTART === "1" : PLAYER_SAVES_ON,
  /** rolling-24h LLM spend cap across runs and restarts; past it LLM calls pause until the window has room. 0 = off */
  dailyCostUsd: num("DAILY_COST_USD", 0),
  // --- trait genomes and the study arm (README "Personality adapters"; docs/data-format.md "Genomes")
  /** genome settings: TRAIT_MODEL (study | legacy), TRAIT_DIMS, TRAIT_SEED, TRAIT_FOUNDERS, TRAIT_FOUNDER_SD, TRAIT_W_MOTHER, TRAIT_W_CIV, TRAIT_MUTATION_SD, TRAIT_NOISE_SD, TRAIT_CLIP, TRAIT_CLIP_GENOTYPE, TRAIT_ADULT_AGE */
  genome,
  /** trait names (genome.traits) */
  traitDims: genome.traits,
  /** "adapter" in the mixed arm (traits reach the model through adapters), else "mock" (recorded only) */
  traitSource: studyArm === "mixed" ? "adapter" : "mock",
  /** STUDY_ARM: "mixed" | "control" | null */
  studyArm,
  /**
   * The control arm's fixed adapter (agent/pods.ts parseControlAdapter; CONTROL_ADAPTER* in shared.env, checked in both
   * arms): control lives request this model name instead of LLM_MODEL. null outside the control arm, so the mixed world
   * records none (the mixed arm has no concision adapter; its launch probe refuses base adapters on the mixer)
   */
  controlAdapter: /* @__PURE__ */ ((c) => studyArm === "control" ? c : null)(parseControlAdapter(env)),
  /**
   * The mixed arm's pinned adapter identity (agent/mixed-identity.ts; MIXER_SET, MIXED_POLES_B_SHA256, MIXED_A0_SHA256,
   * MIXED_SCALING_VERSION, MIXED_SCALING_SHA256 in shared.env, parsed in both arms so a malformed pin stops either
   * start): the launch probe, every registration and every resume check the pods against it. null outside the mixed arm
   */
  mixedIdentity: /* @__PURE__ */ ((m) => studyArm === "mixed" ? m : null)(parseMixedIdentity(env)),
  /** mixed arm with a pin: how often the run checks each pod's mixer /health during play (MIXED_HEALTH_POLL_S, 60) */
  /** 1 = a study start whose alerts reach only the outbox (MONITOR_EMAIL=file) is accepted (study-diff refuses it otherwise) */
  allowFileOnlyAlerts: env.ALLOW_FILE_ONLY_ALERTS === "1",
  /**
   * The off-site backup of the run's files (backup/settings.ts, docs/backup.md): BACKUP=off|hf, the Hub repo
   * (BACKUP_HF_OWNER + BACKUP_HF_REPO), cycle and world-snapshot intervals, alert thresholds, ALLOW_NO_BACKUP. The
   * uploader is its own process (tools/backup.ts, started by run-world.sh); here only for the record, study-diff and
   * the log retention (only backed-up files are ever deleted with BACKUP=hf)
   */
  backup: backupSettings(env),
  mixedHealthPollMs: Math.max(5, num("MIXED_HEALTH_POLL_S", 60)) * 1e3,
  /** ... and how long pods may be not ok (vLLM down, canary failing, worker not attached) before the world pauses (MIXED_HEALTH_GRACE_S, 120); a mismatch pauses at once */
  mixedHealthGraceMs: Math.max(0, num("MIXED_HEALTH_GRACE_S", 120)) * 1e3,
  /** ... doubled after each serving pause in the last 2 hours, up to MIXED_HEALTH_GRACE_MAX_S (1800) */
  mixedHealthGraceMaxMs: Math.max(0, num("MIXED_HEALTH_GRACE_MAX_S", 1800)) * 1e3,
  /** consecutive failed health checks needed before a pause on soft problems, at least one a real not-ok (MIXED_HEALTH_FAILS, 3) */
  mixedHealthFails: Math.max(1, num("MIXED_HEALTH_FAILS", 3)),
  /** a resume re-checks pods that are only not ready every MIXED_RECHECK_S (30) up to MIXED_RESUME_WAIT_S (600), then refuses with an alert */
  mixedRecheckMs: Math.max(1, num("MIXED_RECHECK_S", 30)) * 1e3,
  mixedResumeWaitMs: Math.max(0, num("MIXED_RESUME_WAIT_S", 600)) * 1e3,
  /**
   * LLM_PODS: serving pods as JSON, [{"name": "p1", "llm": "<vLLM base url>/v1", "mixer": "<mixer url>"}, ...]; each life
   * is pinned to one for its whole life. Unset: one pod, LLM_BASE_URL with MIXER_URL (calls go out exactly as without pods)
   */
  pods: parsePods(env.LLM_PODS, llmBaseUrl, env.MIXER_URL),
  /** bearer key for the mixer service (MIXER_API_KEY, or the file MIXER_API_KEY_FILE; "" = none). LLM_API_KEY_FILE works the same for the pods' vLLM */
  mixerApiKey: secret("MIXER_API_KEY") ?? "",
  /** the mixer's pole set: "cleaned" (default) | "raw" */
  mixerSet: env.MIXER_SET || "cleaned",
  /** one mixer request's timeout (MIXER_TIMEOUT_S, default 120: building an adapter takes seconds, loading it into vLLM more) */
  mixerTimeoutMs: Math.max(1, num("MIXER_TIMEOUT_S", 120)) * 1e3,
  /** registration retries back off from 1 s, doubling, up to MIXER_RETRY_MAX_S (default 60); they never stop while the life lasts */
  mixerRetryMaxMs: Math.max(1, num("MIXER_RETRY_MAX_S", 60)) * 1e3,
  /** a model call waits at most ADAPTER_WAIT_S (default 15) for its life's adapter, then the turn is held (no call, nothing shown to the agent) */
  adapterWaitMs: Math.max(0, num("ADAPTER_WAIT_S", 15)) * 1e3,
  /** a baby whose mother's record has not arrived waits this long (TRAIT_MOTHER_WAIT_S, default 30) before its genome is drawn without her */
  motherWaitMs: Math.max(0, num("TRAIT_MOTHER_WAIT_S", 30)) * 1e3,
  // --- agent-side survival aids (see README "Interventions")
  /** 1 = the `craft <item>` macro (plans over the recipe graph and runs the steps). TEMPORARY intervention. */
  craftMacro: env.CRAFT_MACRO ? env.CRAFT_MACRO !== "0" : env.PROMPT_BASELINE === "playbook",
  /**
   * PROMPT_BASELINE: "new" (default) = a first-time player's knowledge (controls,
   * our naming/flower rules, no recipes or strategy); "playbook" = the earlier
   * game-facts + ranked playbook prompt. See agent/prompt.ts. The craft macro
   * defaults on only with "playbook".
   */
  promptBaseline: env.PROMPT_BASELINE === "playbook" ? "playbook" : "new",
  assignedFounderSurnames: serverSwitch("mtsAssignFounderSurnames"),
  followLanguageFraction: Number(serverSettingText("mtsFollowLanguageFraction")),
  /** the founding families understand each other's languages from the start (server founder-languages.patch); the prompt says so */
  founderLanguagesShared: serverSwitch("mtsFounderLanguagesShared"),
  /**
   * 1 = mild reasoning cap on agent decisions: keep some reasoning, but at most
   * LLM_REASONING_MAX_TOKENS of it (0 = ask for effort "low" instead), within
   * LLM_DECISION_MAX_TOKENS in total so the visible JSON isn't truncated
   */
  llmReasoningCap: env.LLM_REASONING_CAP !== "0",
  /**
   * PROMPT_THINKING_LIMIT=1: the system prompt ends with one line telling the agent its thinking budget
   * (agent/prompt.ts thinkingLimitLine, built from LLM_REASONING_MAX_TOKENS). Default 0: no line.
   */
  promptThinkingLimit: env.PROMPT_THINKING_LIMIT === "1",
  /** reasoning-token budget per decision (OpenRouter reasoning.max_tokens); 0 = use effort "low" */
  llmReasoningMaxTokens: num("LLM_REASONING_MAX_TOKENS", 300),
  /** total max_tokens for an agent decision when LLM_REASONING_CAP=1 (reasoning + visible reply) */
  llmDecisionMaxTokens: num("LLM_DECISION_MAX_TOKENS", 800),
  /**
   * LLM_THINK_CUT: what happens when a decision's thinking reaches LLM_REASONING_MAX_TOKENS (vLLM style, with
   * LLM_REASONING_CAP=1; agent/thinkcut.ts). "hard" (default): vLLM's thinking_token_budget stops it there
   * (requests as before). "sentence" / "paragraph": the model finishes the sentence / paragraph it is in, then
   * answers; thinking never goes past the limit + LLM_THINK_CUT_ALLOWANCE_TOKENS, and the reply after it gets
   * LLM_THINK_CUT_ANSWER_TOKENS (no retry with more), so a reply is at most their sum. Any other value stops the
   * start, and so do settings that don't fit together (thinkCutProblems). Summaries that reason use the hard cut.
   */
  llmThinkCut: thinkCutMode,
  /**
   * LLM_ORDINARY_THINKING: "on" (default, unset = as before: the decision call thinks as the cut and budget settings say)
   * or "off": every ordinary decision call sends chat_template_kwargs {enable_thinking: false} (vLLM, Qwen3's template)
   * and max_tokens LLM_REPLY_MAX_TOKENS, with no thinking budget, no cut and no cut-alarm sampling. Thinking turns
   * (THINK_TURN=1) use their own budget. MEMORY_YEAR_THINKING controls annual memory lines independently. "off" needs
   * LLM_REASONING_STYLE=vllm, LLM_THINK_CUT=hard (or unset) and PROMPT_THINKING_LIMIT=0 (ordinaryThinkingProblems).
   */
  llmOrdinaryThinking: (env.LLM_ORDINARY_THINKING ?? "").trim() || "on",
  /**
   * The ordinary replies' alarm (agent/llm.ts replyHealth): when at least LLM_REPLY_ALARM_MIN_CALLS ordinary decisions in
   * LLM_REPLY_ALARM_WINDOW_S include a share > LLM_REPLY_ALARM_FAIL_SHARE that were unreadable or cut off, the run pauses
   * like the cut's alarm (outages.jsonl kind "replies", an alert in the monitor outbox) until a probe decision works
   */
  llmReplyAlarmWindowMs: num("LLM_REPLY_ALARM_WINDOW_S", 300) * 1e3,
  llmReplyAlarmMinCalls: num("LLM_REPLY_ALARM_MIN_CALLS", 30),
  llmReplyAlarmFailShare: num("LLM_REPLY_ALARM_FAIL_SHARE", 0.2),
  /** max_tokens of an ordinary decision with LLM_ORDINARY_THINKING=off: a reply alone (measured replies: ~74 tokens median) */
  llmReplyMaxTokens: Math.floor(num("LLM_REPLY_MAX_TOKENS", 400)),
  /** thinking tokens past the limit at which a sentence/paragraph cut stops the thought anyway (no boundary came) */
  llmThinkCutAllowanceTokens: num("LLM_THINK_CUT_ALLOWANCE_TOKENS", 150),
  /** max_tokens of the visible reply after a cut thought (sentence/paragraph modes) */
  llmThinkCutAnswerTokens: num("LLM_THINK_CUT_ANSWER_TOKENS", 400),
  /**
   * the cut's failure alarm (thinkcut.ts CutHealth): when at least LLM_THINK_CUT_ALARM_MIN_CALLS second steps and
   * broken streams in LLM_THINK_CUT_ALARM_WINDOW_S include a share >= LLM_THINK_CUT_ALARM_FAIL_SHARE of failures,
   * the run pauses like an LLM outage and an alert is written (population.ts checkOutage)
   */
  llmThinkCutAlarmWindowMs: num("LLM_THINK_CUT_ALARM_WINDOW_S", 120) * 1e3,
  llmThinkCutAlarmMinCalls: num("LLM_THINK_CUT_ALARM_MIN_CALLS", 10),
  llmThinkCutAlarmFailShare: num("LLM_THINK_CUT_ALARM_FAIL_SHARE", 0.3),
  /** recovery probes during a cut pause before probing stops and the run stays paused (POST /api/resume re-arms) */
  llmThinkCutProbeMax: num("LLM_THINK_CUT_PROBE_MAX", 8),
  llmThinkCutIdleMs: num("LLM_THINK_CUT_IDLE_S", 60) * 1e3,
  /** a baby with nothing new happening is re-asked at most this often (ms); salient events wake it sooner */
  babyIdleMaxMs: num("BABY_IDLE_MAX_MS", 6e4),
  /**
   * max steps in one reply's "actions" list, run back to back like quick
   * clicks; the list stops at the first failed step or salient event. 1 = one
   * action per turn. Human-UI equivalent (see README "Interventions").
   */
  actionListMax: env.ACTION_LIST === "0" ? 1 : Math.max(1, Math.floor(num("ACTION_LIST_MAX", 4))),
  /**
   * ACTION_LIST=0: one action per turn. The reply format offers a single "action" only (ACTION_LIST_MAX is taken as 1),
   * and no text the agent sees speaks of lists or steps: a reply that sends several actions anyway has only the first
   * done, and the result line says so plainly (reply.ts ONE_ACTION_TEXT). 1 (default) = as before.
   */
  actionList: env.ACTION_LIST !== "0",
  /** Ordinary turns make one choice. A completed think can also set a goal and save a memory. */
  exclusiveActions: env.EXCLUSIVE_ACTIONS === "1",
  /**
   * A dangerous animal (agent/salience.ts dangerEvents: wolf, bear, boar, snake, mosquito swarm, ...) within
   * DANGER_ALERT_TILES (default 5; 0 = off) is an urgent event: it cuts a walk short and ends the rest of an action
   * list. Per kind it is repeated after DANGER_ALERT_COOLDOWN_ROUNDS rounds of the run (default 5; act windows of the turn clock, or
   * decision cycles), at once when that kind comes 2 tiles closer than when the agent was last warned, and every round
   * for an animal that chases people within its jump
   */
  dangerAlertTiles: Math.max(0, Math.floor(num("DANGER_ALERT_TILES", 5))),
  dangerAlertCooldownRounds: Math.max(0, Math.floor(num("DANGER_ALERT_COOLDOWN_ROUNDS", 5))),
  /**
   * Thinking turns (agent/thinkturn.ts, docs/turn-clock.md "Thinking turns"). THINK_TURN=1 adds the "think" action
   * (turn clock only): the agent stands still for THINK_TURNS rounds while one long call (thinking budget
   * THINK_TOKENS, max_tokens THINK_TOKENS + THINK_ANSWER_TOKENS, streamed, no cut) runs in the background; it comes back
   * at the decide phase THINK_TURNS rounds later, waiting there for an unfinished call until THINK_DEADLINE_S after the
   * call began. Its reply sets only goal / remember (at most THINK_REMEMBER_MAX entries) / a thought. THINK_MAX_CONCURRENT:
   * at most this many thinkers per world, more are refused (no cooldown charged); 0 = no cap (the default: each agent
   * either decides or thinks, so there are never more streams than agents). Once per THINK_COOLDOWN_TURNS rounds
   * per agent. THINK_MODEL: "route" = the life's own model and pod (as its ordinary turns), else that model name on the
   * life's pod. 0 = off: prompts and behaviour exactly as without the feature.
   */
  thinkTurn: env.THINK_TURN === "1",
  thinkTurns: Math.max(1, Math.floor(num("THINK_TURNS", 3))),
  thinkTokens: Math.max(1, Math.floor(num("THINK_TOKENS", 1800))),
  thinkAnswerTokens: Math.max(1, Math.floor(num("THINK_ANSWER_TOKENS", 500))),
  thinkCooldownTurns: Math.max(0, Math.floor(num("THINK_COOLDOWN_TURNS", 25))),
  thinkMaxConcurrent: Math.max(0, Math.floor(num("THINK_MAX_CONCURRENT", 0))),
  thinkDeadlineMs: Math.max(1, num("THINK_DEADLINE_S", 120)) * 1e3,
  thinkModel: (env.THINK_MODEL ?? "").trim() || "route",
  thinkRememberMax: Math.max(0, Math.floor(num("THINK_REMEMBER_MAX", 2))),
  /** THINK_HINT=1: when thinking is possible this turn, one line before "What do you do next?" says so (off by default) */
  thinkHint: env.THINK_HINT === "1",
  /**
   * REMEMBER_DEDUP=1 (off by default; a proposal for the owner, docs/round-time-notes.md): a new note that closely
   * matches a kept one replaces it in place ("you already had a note like this; it was updated"), and a full list says
   * only "kept; your oldest note was dropped". 0 = as before, byte for byte
   */
  rememberDedup: env.REMEMBER_DEDUP === "1",
  /** REMEMBER_WORDING: today (default) | examples: the "remember" field's words (prompt.ts REMEMBER_FIELD) */
  rememberWording: (env.REMEMBER_WORDING ?? "").trim() || "today",
  /** GOAL_WORDING: today (default) | owner: the "goal" field's words (prompt.ts GOAL_FIELD) */
  goalWording: (env.GOAL_WORDING ?? "").trim() || "today",
  /** GOAL_KEEP_STAMP=1: a goal nearly identical to the current one (kept.ts nearDuplicate) keeps its "set N turns ago" */
  goalKeepStamp: env.GOAL_KEEP_STAMP === "1",
  /**
   * Loop-breaking switches (docs/loops-work-notes.md), each off by default (behaviour unchanged until measured):
   * LIFE_STAGES=1: a one-time line at each age where the game changes what a character can do (agent/lifestages.ts);
   * at 3 the goal is cleared and earlier thoughts are no longer shown; LIFE_STAGES_CLEAR_NOTES=1 also clears the notes
   * written before it (age 5 gets its line and clears nothing). WAIT_WAKE=urgent: a wait ends early only for urgent
   * events and speech addressed to the agent (its name, its mother, child or carrier); other events are shown when it ends (default all).
   * OBS_YOU_COULD=0: no YOU COULD section. OBS_TRIMS=1: concise pilot observations with nearest food sources and fewer repeated facts
   * (agent/observe.ts, agent/trims.ts). SUMMARY_AT_ACT=1: year lines start at the next act window instead of inside the decide phase.
   * OBS_LAYOUT=v2: stable sections first, "turn N" stamps for history older than 3 turns, one NOW line, the action
   * window trimmed in tens (agent/layout.ts). OBS_ACTIONS: actions shown in YOUR LAST ACTIONS (30, 20 or 15).
   */
  lifeStages: env.LIFE_STAGES === "1",
  /**
   * RESULT_HINTS=1: result lines and texts that say what the game allows around carried babies (body.ts; observe.ts: a
   * carrier who can't nurse; salience.ts: a carried baby's cry), that picking up a loose thing is "use" (take_out on it),
   * and a next step when no hand-pickable food is in range (forage refusals and the food line: food seen farther off
   * earlier, or new ground; body.ts noFoodNextStep); a bare or malformed "ORDER" said, and /ORDER with nothing to repeat,
   * say how an order is given and who gets it (body.ts orderHowTo)
   */
  resultHints: env.RESULT_HINTS === "1",
  /**
   * PROMPT_FACTS=1: game facts in the instructions (prompt.ts PROMPT_FACT_LINES): after the arms-full line how things and
   * babies pass between people; after the fixed-things line that the world goes on past what you see, and "go" also
   * walks to places not seen yet; that only followers get orders, and that exile casts out and does not instruct
   */
  promptFacts: env.PROMPT_FACTS === "1",
  /** BABY_CRY_WHEN_NURSED=0: a baby's bare hunger cry is not uttered while a woman who can nurse it carries it (default 1: as before) */
  babyCryWhenNursed: env.BABY_CRY_WHEN_NURSED !== "0",
  /** with LIFE_STAGES: a child's notes from before 3 are cleared with its goal at 3 (the owner's decision; LIFE_STAGES_CLEAR_NOTES=0 keeps them) */
  lifeStagesClearNotes: env.LIFE_STAGES_CLEAR_NOTES !== "0",
  waitWake: (env.WAIT_WAKE ?? "").trim() || "all",
  obsYouCould: env.OBS_YOU_COULD !== "0",
  obsTrims: env.OBS_TRIMS === "1",
  /**
   * PERSON_NAMES=1: agents see and write no "#N" player numbers. A person is shown by the name this character knows,
   * or (unnamed, or a stranger) by sex, age and flower; person-targeted actions take "person":"<name or flower>" (or x,y).
   * Ids stay in logs and the API (agent/people.ts resolvePerson). Default 0: "#N" as before.
   */
  personNames: env.PERSON_NAMES === "1",
  /**
   * OBS_COMPACT=1: a shorter, plainer observation (agent/compact.ts): repeated history lines collapsed with a count, the
   * hands and food lines at the end, words for heat, food and ages, no plant timers, cravings or yum lines, no "said
   * your name" alert for words HEARD already shows. Default 0: as before.
   */
  obsCompact: env.OBS_COMPACT === "1",
  summaryAtAct: env.SUMMARY_AT_ACT === "1",
  obsLayout: (env.OBS_LAYOUT ?? "").trim() || "current",
  obsActions: env.OBS_ACTIONS ? Math.floor(Number(env.OBS_ACTIONS)) : 30,
  /** THINK_HINT_TEXT: the hint's words (empty = the default in prompt.ts THINK_TEXT.hint) */
  thinkHintText: (env.THINK_HINT_TEXT ?? "").trim(),
  /**
   * The thinking nudge (agent/thinknudge.ts, docs/turn-clock.md "The thinking nudge"). THINK_NUDGE=1: about once every
   * THINK_NUDGE_EVERY_TURNS rounds (default 50, two game years), at a phase of its own, a life's hint line is replaced by
   * THINK_NUDGE_TEXT on a decision where thinking is available; one that finds no such decision within half the period is
   * skipped. THINK_NUDGE_SHARE (0..1, default 1): the share of lives nudged at all, by a hash of the run id and the life's
   * id. 0 = off: prompts and records exactly as without the feature.
   */
  thinkNudge: env.THINK_NUDGE === "1",
  goalAgeReminder: env.GOAL_AGE_REMINDER === "1",
  thinkNudgeEveryTurns: env.THINK_NUDGE_EVERY_TURNS ? Math.floor(Number(env.THINK_NUDGE_EVERY_TURNS)) : 50,
  thinkNudgeText: (env.THINK_NUDGE_TEXT ?? "").trim() || THINK_NUDGE_TEXT,
  thinkNudgeShare: env.THINK_NUDGE_SHARE ? Number(env.THINK_NUDGE_SHARE) : 1,
  /**
   * THINK_NUDGE_ON_REPEAT=N (0 = off): after N identical first steps in a row that changed nothing (failed, did nothing,
   * or a wait; counted per decision from age 3, reset by a think and a new life), the hint line says so and suggests
   * thinking (thinknudge.ts REPEAT_TEXT; wording THINK_NUDGE_REPEAT_WORDING a|b), at most once every
   * THINK_NUDGE_REPEAT_GAP rounds (15); it may be taken inside the ordinary cooldown (no cooldown line is shown with it)
   */
  thinkNudgeOnRepeat: env.THINK_NUDGE_ON_REPEAT ? Math.max(0, Math.floor(Number(env.THINK_NUDGE_ON_REPEAT))) : 0,
  thinkNudgeRepeatGap: env.THINK_NUDGE_REPEAT_GAP ? Math.max(1, Math.floor(Number(env.THINK_NUDGE_REPEAT_GAP))) : 15,
  thinkNudgeRepeatWording: (env.THINK_NUDGE_REPEAT_WORDING ?? "").trim() || "a",
  // --- turn-based clock (lockstep; docs/turn-clock.md). Needs the game server's mtsTurnClock=1.
  /** 1 = the game clock runs only in act windows the agents service opens (TurnCoordinator, turnclock.ts) */
  turnClock: env.TURN_CLOCK === "1",
  /** game seconds the clock runs per turn (60 game s = 1 year, so 2.4 = 25 turns a year) */
  turnGameS: num("TURN_GAME_S", 2.4) > 0 ? num("TURN_GAME_S", 2.4) : 2.4,
  /**
   * STUDY_GAME_START_S: the game second a fresh turn-clock world starts at (server/run.sh writes it to the new world's
   * mtsClockGame.txt; an existing world keeps its saved clock). Read here only to be recorded and compared (settings.json,
   * study-diff, the resume check). null = unset.
   */
  studyGameStartS: env.STUDY_GAME_START_S ? Number(env.STUDY_GAME_START_S) : null,
  /** decide phase timeout: replies later than this are dropped (TURN_DECIDE_TIMEOUT_S, default 20; healthy capped replies take 3-5 s) */
  turnDecideTimeoutMs: Math.max(1, num("TURN_DECIDE_TIMEOUT_S", 20)) * 1e3,
  /**
   * The bound on a held world (docs/turn-clock.md "Failures"); the cause decides, not the number of agents missing. A
   * transport failure (network, timeout, 5xx, 429, the backoff) holds the world with no bound. A life's own failure (a 4xx
   * refusal of its request, its adapter not ready or failed for good) holds it at most TURN_STUCK_HOLD_S wall seconds the
   * first time in that life (120) and TURN_STUCK_REHOLD_S every later time (10); then the world goes on without it (each
   * act window a missed turn for its life, alerted) and it is asked again every TURN_STUCK_RETRY_S (30). One whose character
   * is out of reach while the game server answers: TURN_AWAY_HOLD_S per absence (300).
   */
  turnStuckHoldMs: Math.max(1, num("TURN_STUCK_HOLD_S", 120)) * 1e3,
  turnStuckReholdMs: Math.max(0, num("TURN_STUCK_REHOLD_S", 10)) * 1e3,
  turnAwayHoldMs: Math.max(1, num("TURN_AWAY_HOLD_S", 300)) * 1e3,
  turnStuckRetryMs: Math.max(1, num("TURN_STUCK_RETRY_S", 30)) * 1e3,
  /**
   * One life whose calls time out this many times in one held stretch while the provider answers the others: its own
   * cause from then on in that life (the bounds above apply); timeouts shared by several agents stay an outage
   */
  turnSlowAfter: Math.max(1, Math.floor(num("TURN_SLOW_AFTER", 3))),
  /**
   * The held-share alert: the world held (no act window) for more than TURN_HELD_ALERT_SHARE of the wall time over the last
   * TURN_HELD_ALERT_WINDOW_S names the agents that held it most and why (at most one alert per window)
   */
  turnHeldAlertShare: Math.min(1, Math.max(0, num("TURN_HELD_ALERT_SHARE", 0.5))),
  turnHeldAlertWindowMs: Math.max(60, num("TURN_HELD_ALERT_WINDOW_S", 600)) * 1e3,
  // --- model call deadlines (llmCallLimits below; README "Model call deadlines")
  ...llmCallLimits,
  /** the game server's run dir, where mtsClockTarget.txt / mtsClockNow.txt live (deploy/start.sh exports it) */
  clockDir: env.MTS_CLOCK_DIR || env.WORLD_DIR || path2.join(root, ".ohol-run"),
  /** turn clock: a baby with nothing salient happening decides at most every this many turns */
  babyIdleTurns: Math.max(1, Math.floor(num("BABY_IDLE_TURNS", 10))),
  // --- tester mode (agent/tester.ts)
  /**
   * TESTER_GOALS: JSON array of strings, one ordered task list per family; the run's
   * Eves take lists 0, 1, 2, ... in founding order (round-robin), descendants share
   * their family's. Shown in the observation; the reply format gains "issue" (logged
   * to issues.jsonl). Empty/unset = off.
   */
  testerGoals: parseTesterGoals(env.TESTER_GOALS),
  /**
   * Prompted personalities: "|"-separated descriptors ("sociable and sentimental|adventurous and creative").
   * Each Eve of the run gets one in founding order (round robin, LifeBook.founderIndex) and every descendant
   * inherits it: "You are <descriptor>." becomes the system prompt's second sentence. Empty = off.
   */
  personalities: (env.PERSONALITIES ?? "").split("|").map((x) => x.trim()).filter(Boolean),
  /** live override of the task lists (tester.ts LiveTesterGoals); default LOG_DIR/research/tester-goals.json */
  testerGoalsFile: env.TESTER_GOALS_FILE ?? "",
  /** RUN_LABEL: a short label for this run, shown on the stream and site (run.label); "" = none */
  runLabel: (env.RUN_LABEL ?? "").trim()
};
{
  const problems = [...thinkTurnProblems(config), ...thinkNudgeProblems(config), ...ordinaryThinkingProblems({ ...config, llmThinkCutRaw: env.LLM_THINK_CUT })];
  if (problems.length) throw new Error(`thinking turn settings: ${problems.join("; ")}`);
}
{
  const problems = loopSwitchProblems({ ...config, actionListRaw: env.ACTION_LIST });
  if (env.EXCLUSIVE_ACTIONS && !["0", "1"].includes(env.EXCLUSIVE_ACTIONS)) problems.push("EXCLUSIVE_ACTIONS must be 0 or 1");
  if (config.exclusiveActions && config.actionList) problems.push("EXCLUSIVE_ACTIONS=1 requires ACTION_LIST=0");
  if (problems.length) throw new Error(`observation settings: ${problems.join("; ")}`);
}
{
  const problems = thinkCutProblems({ ...config, llmThinkCutRaw: env.LLM_THINK_CUT });
  if (problems.length) throw new Error(`thinking cut settings: ${problems.join("; ")}`);
}

// agents/src/game/gameData.ts
var DEFAULT_PATH = path3.resolve(path3.dirname(fileURLToPath2(import.meta.url)), "../../../data/game-data.json.gz");

// agents/src/game/world.ts
var GRAVE_KEEP_MS = 6 * 36e5;

// agents/src/agent/memory.ts
var NOTE_HEADINGS = ["What worked", "What didn't work", "What you learned", "Major life events", "Novel situations"];
var SUMMARY_SYSTEM = `You keep the memory notes for a player in a survival game. From their previous notes and the transcript of their last year, write their notes for this life in second person ("you"), at most 10 short lines under these headings, only what the transcript supports: ${NOTE_HEADINGS.join(" / ")}. Facts only, no advice or plans. Say what people said as said, not as fact. Keep what still matters from the previous notes. If the player asked you to remember things, include them unless the transcript shows they are wrong; for them you may use up to 3 more lines. Reply with the headings and the lines only: each heading on its own line ending with ":", then its lines starting with "- ".`;
var YEAR_LINE_CHARS = 240;
var YEAR_LINE_SYSTEM = `You write one line of a player's life record in a survival game. From the transcript of one year of their life, write ONE line in second person ("you"), at most ${YEAR_LINE_CHARS} characters: what they did and made, where, who they were with, and notable events (births, deaths, injuries). You may say at a high level what they were trying to do ("goal:" lines: "you tried to...", "you wanted to...") and whether it worked, failed or was left unfinished. Otherwise only what the transcript shows happened: no advice, guesses, how-to or plans for later. Say what people said as said, not as fact. Reply with the line only.`;

// agents/src/agent/kept.ts
var NOTE_STOP = new Set("i me my you your we a an the to of for and or in on at with is are be been am will need needs must should have has can could so more another again some any it its this that there then now first also just".split(" "));

// agents/src/agent/people.ts
var NOT_NAMES = new Set(
  "I ME MY MINE YOU YOUR YOURS HE HIM HIS SHE HER HERS IT ITS WE US OUR THEY THEM THEIR THE A AN AND OR BUT NOT NO YES OK OKAY HERE THERE NEAR FAR AWAY GONE BACK HOME LOST ALONE SAFE DANGER DANGEROUS HOSTILE FRIENDLY KIND NICE MEAN BAD GOOD GREAT HUNGRY STARVING FED FULL DEAD DYING SICK WOUNDED HURT COLD HOT WARM TIRED ASLEEP OLD YOUNG PREGNANT NAKED BUSY HELPFUL ANGRY MOTHER MOM MOMMY MAMA FATHER DAD SISTER BROTHER DAUGHTER SON BABY CHILD KID FAMILY FRIEND ENEMY LEADER EVE STRANGER WOMAN MAN GIRL BOY LADY LORD KING QUEEN PERSON SOMEONE NOBODY UNKNOWN UNNAMED NAMELESS NAMED CALLED CARRYING HOLDING WORKING COMING LEAVING WAITING FOLLOWING FOLLOWER TRUSTED NEW OTHER SAME ONE TWO THREE RED BLUE YELLOW WHITE PINK PURPLE ORANGE GREEN BLACK VIOLET ROSE DAISY LILY TULIP FLOWER IN ON AT OF FROM WITH WITHOUT TO FOR BY SO TOO ALSO STILL NOW THEN".split(" ")
);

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
function num2(x) {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}
function str(x) {
  return typeof x === "string" && x.trim() ? x : null;
}
function lifeKey(agentId, lifeIndex) {
  return `${agentId}.${lifeIndex ?? 0}`;
}
function toTurnLife(r) {
  if (!r || typeof r.lifeId !== "string" || typeof r.agentId !== "string") return null;
  const color = typeof r.flower?.color === "string" ? FLOWER_COLORS.find((c) => c.id === r.flower.color) : void 0;
  return {
    lifeId: r.lifeId,
    runId: String(r.runId ?? ""),
    agentId: r.agentId,
    lifeIndex: num2(r.lifeIndex),
    playerId: Number(r.playerId),
    name: str(r.name),
    female: typeof r.female === "boolean" ? r.female : null,
    generation: num2(r.generation),
    flower: str(r.flower?.label),
    flowerHex: color?.hex ?? null,
    motherLifeId: str(r.motherLifeId),
    lineageId: str(r.lineageId),
    bornAt: num2(r.bornAt),
    diedAt: num2(r.diedAt),
    lostAt: num2(r.lostAt),
    ageAtDeath: num2(r.ageAtDeath),
    deathReason: str(r.deathReason)
  };
}
function fileLives(logDir) {
  let stamp = "";
  let all = [];
  return (runId) => {
    const snap = path4.join(logDir, "research", "lives.snapshot.json");
    const journal = path4.join(logDir, "research", "lives.journal.jsonl");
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
        const recs = JSON.parse(readFileSync2(snap, "utf8"));
        if (Array.isArray(recs)) recs.forEach(add);
      } catch {
      }
      try {
        for (const line of readFileSync2(journal, "utf8").split("\n")) {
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
      idx = { runId, turns: [], byLife: /* @__PURE__ */ new Map(), bySlot: /* @__PURE__ */ new Map(), counts: /* @__PURE__ */ new Map(), lastTurn: /* @__PURE__ */ new Map(), streams: /* @__PURE__ */ new Map(), lastT: null, trace: false, lastDecision: /* @__PURE__ */ new Map(), cuts: /* @__PURE__ */ new Map(), ages: /* @__PURE__ */ new Map(), lastTold: /* @__PURE__ */ new Map() };
      this.runsIdx.set(runId, idx);
    }
    const ix = idx;
    for (const d of this.dirNames()) {
      if (RUN_DIR_RE.exec(d)[1] !== runId) continue;
      const dir = path4.join(this.logDir, d);
      const evLimits = this.sizes(dir, "events.jsonl");
      await this.readStream(ix, dir, "llm.jsonl", null, (obj, file, off, len) => this.addLine(ix, obj, file, off, len));
      await this.readStream(ix, dir, "events.jsonl", evLimits, (obj, file, off, len) => this.addEvent(ix, obj, file, off, len));
    }
  }
  sizes(dir, name) {
    const out = /* @__PURE__ */ new Map();
    for (const f of [...rotatedFiles(dir, name), name]) {
      try {
        out.set(f, statSync2(path4.join(dir, f)).size);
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
    const key = path4.join(dir, name);
    let s = ix.streams.get(key);
    if (!s) ix.streams.set(key, s = { files: /* @__PURE__ */ new Map() });
    const sizes = limits ?? this.sizes(dir, name);
    const rotated = rotatedFiles(dir, name).filter((f) => sizes.has(f));
    const live = s.files.get(name);
    let adopt = live && live.off > 0 && (!sizes.has(name) || sizes.get(name) < live.off);
    for (const f of rotated) {
      if (!s.files.has(f)) {
        if (adopt && sizes.get(f) >= live.off) {
          live.ref.path = path4.join(dir, f);
          s.files.set(f, live);
          s.files.delete(name);
        } else s.files.set(f, { ref: { path: path4.join(dir, f) }, off: 0 });
        adopt = false;
      }
      const st2 = s.files.get(f);
      st2.off = await this.readLines(st2.ref, st2.off, sizes.get(f), on);
    }
    if (!sizes.has(name)) return;
    let st = s.files.get(name);
    if (!st || sizes.get(name) < st.off) s.files.set(name, st = { ref: { path: path4.join(dir, name) }, off: 0 });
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
    const lifeIndex = num2(d.lifeIndex);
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
      const cuts = num2(d.trace.cuts);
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
      playerId: num2(d.playerId),
      lifeIndex,
      kind,
      round: num2(d.round),
      n,
      age: ix.trace ? ix.ages.get(agent) ?? null : obs ? pageAge(obs) : null,
      action: action ? clip(action) : null,
      thought: thought ? clip(thought) : null,
      say: say ? clip(say) : null,
      result: result ? clip(result) : null,
      marks: [...marks],
      promptTokens: num2(d.promptTokens),
      completionTokens: num2(d.completionTokens),
      reasoningTokens: num2(d.reasoningTokens),
      latencyMs: num2(d.latencyMs),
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
    for (const r of rows.values()) {
      const parts = (r.name ?? "").split(/\s+/).filter(Boolean);
      r.family = parts.slice(1).find((p) => !/^[IVX]+$/.test(p)) ?? null;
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
    const dir = path4.dirname(e.file.path);
    const sha = typeof d.systemSha === "string" && /^[0-9a-f]{64}$/.test(d.systemSha) ? d.systemSha : null;
    let system = null;
    if (sha) {
      let text = null;
      try {
        text = readFileSync2(path4.join(dir, "prompts", `${sha}.txt`), "utf8");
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
    const big = /* @__PURE__ */ new Set(["observation", "reply", "content", "messages", "canonical", "reasoning", "input", "partialThought", "systemSha", "error", "t", "agentId", "playerId", "lifeIndex", "round"]);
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
        window: isObj(d.trace) ? { turns: num2(d.trace.turns), dropped: num2(d.trace.dropped), cuts: num2(d.trace.cuts) } : null,
        cachedTokens: num2(d.cachedTokens),
        messageCount: sent ? sent.filter((m) => m && m.role !== "system").length : 0,
        firstReply: str(d.firstReply),
        canonical,
        tools
      };
    }
    const events = [];
    for (const r of e.evs) {
      const ev = this.readAt(r.file, r.off, r.len);
      if (ev) events.push({ seq: num2(ev.seq), t: Number(ev.t), kind: String(ev.kind), text: String(ev.text ?? ""), ...ev.data && typeof ev.data === "object" ? { data: ev.data } : {} });
    }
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

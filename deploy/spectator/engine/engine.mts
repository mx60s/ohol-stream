import { Narrator } from "../../../agents/src/narrator.ts";
import type { RunEvent } from "../../../agents/src/api-types.ts";
import type { Llm } from "../../../agents/src/agent/llm.ts";
import { Director, type DirectorDeps, type DirectorOptions, type DangerAnimal } from "../../../agents/src/director.ts";
import { type DecisionsClient, JEV_DEFAULT_MODEL } from "../../../agents/src/jev.ts";
import { GameData } from "../../../agents/src/game/gameData.ts";

export interface Settings extends DirectorOptions {
  director: "jev" | "heuristic";
  runId: string;
  narratorIntervalMs: number;
  narratorModel: string;
}

const game = new GameData();
export const names = game.allNames();
const food = new Set<string>();
for (const [id, name] of Object.entries(names)) {
  if (game.isFood(Number(id))) food.add(name.toLowerCase());
}
const slot = (s: unknown) => typeof s === "string" && /^a(?:[0-9]{2}|100)$/.test(s);
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const str = (s: unknown) => (typeof s === "string" ? s : null);
const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);
type Row = Record<string, any>;
type Frame = {
  runId: string;
  now: number;
  round: number;
  phase: string;
  players: Row[];
  events: Row[];
  lives?: Row[];
  inventions?: Row[];
  cells?: number[][];
};
type State = ReturnType<DirectorDeps["state"]>;
function roster(rows: Row[], runId: string): State {
  const seen = new Set<string>();
  const agents = rows.map((p) => {
    if (
      !slot(p.agentId) ||
      seen.has(p.agentId) ||
      !positive(p.id) ||
      p.lifeId !== runId + ":" + p.id ||
      (p.status && p.status !== "alive") ||
      (p.playerId != null && p.playerId !== p.id)
    )
      throw Error("invalid player");
    seen.add(p.agentId);
    // Unlike names the negative held ID stays unambiguous for unnamed siblings.
    const held = positive(-p.heldId) ? "baby #" + -p.heldId : str(p.held);
    return {
      agentId: p.agentId,
      lifeId: p.lifeId,
      lifeIndex: p.lifeIndex,
      status: "alive",
      playerId: p.id,
      name: str(p.name),
      x: num(p.x),
      y: num(p.y),
      age: num(p.age),
      held,
      female: typeof p.female === "boolean" ? p.female : null,
      food: num(p.food),
      foodCapacity: num(p.foodCapacity),
      heat: num(p.heat),
      motherId: num(p.motherId),
      eveId: num(p.eveId),
      generation: num(p.generation),
      lastAction: str(p.lastAction),
      lastSaid: str(p.lastSaid),
      goal: null,
      lastThought: null,
    };
  });
  const players = agents.map((a, i) => ({
    id: a.playerId,
    name: a.name,
    held: a.held,
    x: a.x,
    y: a.y,
    dying: rows[i].dying === true,
  }));
  return { agents, players } as State;
}

export class Camera {
  private world: State = { agents: [], players: [] };
  private clock = 0;
  private lastRound = 0;
  private lastTime = 0;
  private eventIds = new Set<string>();
  private inventions = new Set<number>();
  private animals: DangerAnimal[] = [];
  private director: Director;
  private narrator?: Narrator;
  private news: RunEvent[] = [];
  private line: { text: string; at: number } | null = null;
  private nextLine = 0;
  private meta = {
    model: JEV_DEFAULT_MODEL,
    mock: false,
    calls: 0,
    successes: 0,
    failures: 0,
    valid: 0,
    rejected: 0,
    narratorModel: null as string | null,
    narratorCalls: 0,
    narratorFailures: 0,
    narratorCostUsd: 0,
    switches: 0,
    cutaways: 0,
    costUsd: 0,
    latencyMs: 0,
    inputTokens: 0,
    via: "none",
    lastError: null as string | null,
    deathHoldUntil: 0,
  };

  constructor(
    private settings: Settings,
    client: DecisionsClient | null,
    mock = false,
    chat?: Pick<Llm, "chat" | "overBudget">,
  ) {
    const meta = this.meta;
    meta.mock = mock;
    meta.model = settings.director === "jev" ? settings.jevModel || JEV_DEFAULT_MODEL : "heuristic";
    if (settings.narratorIntervalMs > 0 && chat) {
      meta.narratorModel = settings.narratorModel;
      this.narrator = new Narrator(
        { halted: false, state: () => this.world },
        {
          since: (seq, max) => this.news.filter((e) => e.seq > seq).slice(-max),
          emitEvent: (_, { text }) => {
            this.line = { text, at: this.clock };
          },
          write: () => {},
        },
        {
          get overBudget() {
            return chat.overBudget;
          },
          async chat(messages, options) {
            meta.narratorCalls++;
            try {
              const result = await chat.chat(messages, options);
              meta.narratorCostUsd += result.costUsd;
              return result;
            } catch {
              meta.narratorFailures++;
              throw Error("narrator request failed");
            }
          },
        },
        settings.narratorIntervalMs,
        settings.narratorModel,
      );
    }
    const jev: DecisionsClient | null = client && {
      get overBudget() {
        return client.overBudget;
      },
      async decide(req) {
        meta.calls++;
        try {
          const result = await client.decide(req);
          meta.successes++;
          meta.lastError = null;
          meta.costUsd += result.usage.costUsd;
          meta.latencyMs = result.latencyMs;
          meta.inputTokens += result.usage.inputTokens;
          return result;
        } catch (err) {
          meta.failures++;
          // Errors can include provider response bodies. Retain only HTTP status.
          const status = /^Jev HTTP (\d{3}):/.exec(err instanceof Error ? err.message : "");
          meta.lastError = status ? "http_" + status[1] : "request_failed";
          throw Error("director request failed");
        }
      },
    };
    this.director = new Director(
      {
        now: () => this.clock,
        state: () => this.world,
        llm: null,
        jev,
        animals: () => this.animals,
        isFood: (held) => food.has(held.trim().toLowerCase()),
        emitFocus: (e) => {
          if (e.data.cause === "switch") meta.switches++;
          if (e.data.cause === "cutaway") meta.cutaways++;
        },
        record: (r) => {
          if (r.kind === "death-hold") meta.deathHoldUntil = this.clock + settings.deathHoldMs;
          if (r.kind !== "decision" && r.kind !== "cutaway-decision") return;
          if (r.via === "jev" || r.via === "single" || r.via === "heuristic") meta.via = r.via;
          if (r.via === "jev" && !r.error) {
            if (r.valid === true || typeof r.pCutaway === "number") meta.valid++;
            else {
              meta.rejected++;
              meta.lastError = "invalid_answer";
            }
          } else if (r.via === "jev" && r.valid === false) {
            meta.rejected++;
            meta.lastError = "invalid_answer";
          }
        },
      },
      { ...settings, engine: settings.director },
    );
  }

  private observe(frame: Frame, next: State) {
    const before = this.world;
    // Old lives can share a slot with a new baby. During a death event the
    // director must see the old roster, exactly as it did inside RunController.
    const events: Row[] = [];
    const ids = new Set<string>();
    for (const e of frame.events) {
      if (
        !positive(e.seq) ||
        !positive(e.t) ||
        e.t > frame.now ||
        !slot(e.agentId) ||
        !positive(e.playerId) ||
        !["say", "birth", "death", "action"].includes(e.kind)
      )
        continue;
      const key = e.t + ":" + e.seq;
      if (ids.has(key)) continue;
      ids.add(key);
      if (this.eventIds.has(key) || e.t <= this.lastTime) continue;
      const agents = e.kind === "death" ? before.agents : next.agents;
      if (!agents.some((a) => a.agentId === e.agentId && a.playerId === e.playerId)) continue;
      const d = e.data ?? {};
      events.push({
        seq: e.seq,
        name: str(e.name),
        t: e.t,
        kind: e.kind,
        agentId: e.agentId,
        playerId: e.playerId,
        text: str(e.text) ?? "",
        data: {
          playerId: e.playerId,
          age: num(d.age),
          motherId: num(d.motherId),
          eve: d.eve === true,
          heardBy: Array.isArray(d.heardBy) ? d.heardBy.filter(slot).slice(0, 100) : [],
        },
      });
    }
    this.eventIds = ids;
    // If the event window rolled after a missed frame, only a confirmed death
    // of a previously visible life is eligible. A disconnect is not a death.
    for (const l of frame.lives ?? []) {
      if (l.status !== "dead" || !positive(l.diedAt) || l.diedAt <= this.lastTime || l.diedAt > frame.now) continue;
      if (
        before.agents.some((a) => a.lifeId === l.lifeId && a.agentId === l.agentId && a.playerId === l.playerId) &&
        !events.some((e) => e.kind === "death" && e.playerId === l.playerId)
      )
        events.push({
          kind: "death",
          t: l.diedAt,
          agentId: l.agentId,
          playerId: l.playerId,
          text: "",
          data: { age: num(l.ageAtDeath) },
        });
    }
    // Seed native first-craft memory at actual event times, including earlier
    // lives. Expired entries prime seenItems without becoming current events.
    const lives = new Map((frame.lives ?? []).map((l) => [l.lifeId, l.agentId]));
    for (const r of frame.inventions ?? []) {
      if (!positive(r.objectId) || !positive(r.t) || r.t > frame.now || this.inventions.has(r.objectId) || !str(r.item))
        continue;
      const owner = next.agents.find((a) => a.lifeId === r.lifeId);
      const agentId = owner?.agentId ?? lives.get(r.lifeId);
      if (!slot(agentId) || (!owner && r.t >= frame.now - 30000)) continue;
      this.inventions.add(r.objectId);
      events.push({ kind: "craft", t: r.t, agentId, text: "", data: { newActor: r.item } });
    }
    events.sort((a, b) => a.t - b.t || Number(b.kind === "craft") - Number(a.kind === "craft"));
    for (const e of events) {
      this.world = e.kind === "death" ? before : next;
      this.clock = e.t;
      this.director.observe(e as Parameters<Director["observe"]>[0]);
    }
    this.world = next;
    this.clock = frame.now;
    if (this.narrator) {
      this.news = [...this.news, ...(events.filter((e) => e.seq) as RunEvent[])].slice(-500);
      if (frame.now >= this.nextLine) {
        this.nextLine = frame.now + this.settings.narratorIntervalMs;
        void this.narrator.tick();
      }
    }
  }

  async step(frame: Frame) {
    if (
      frame.runId !== this.settings.runId ||
      !positive(frame.now) ||
      !positive(frame.round) ||
      !Array.isArray(frame.players) ||
      !Array.isArray(frame.events) ||
      frame.round < this.lastRound ||
      frame.now < this.lastTime
    )
      throw Error("invalid frame");
    if (frame.phase === "playing" && frame.round > this.lastRound) {
      const next = roster(frame.players, frame.runId);
      this.animals = [];
      for (const [x, y, , , objectId] of frame.cells ?? []) {
        if (positive(objectId) && game.dangerRadius(objectId) > 0 && Number.isInteger(x) && Number.isInteger(y))
          this.animals.push({ x, y, objectId, name: names[objectId] });
      }
      this.observe(frame, next);
      await this.director.tick();
      this.lastRound = frame.round;
      this.lastTime = frame.now;
      if (frame.now >= this.meta.deathHoldUntil) this.meta.deathHoldUntil = 0;
    }
    return {
      ok: true,
      round: frame.round,
      now: frame.now,
      focus: this.director.focus,
      narration: this.line,
      meta: { ...this.meta },
    };
  }
}

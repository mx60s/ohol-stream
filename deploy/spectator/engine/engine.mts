// Translate a public West 89 frame for the unmodified TypeScript director.
// Keep all decision logic, salience, switch rules and cutaway timing upstream.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Director, type DirectorDeps, type DangerAnimal } from "./original/director.ts";
import { type DecisionsClient, JEV_DEFAULT_MODEL } from "./original/jev.ts";

const load = (file:string) => readFileSync(new URL(file, import.meta.url));
const pins = JSON.parse(load("pins.json").toString());
for (const [file, expected] of Object.entries(pins.hashes)) {
  if (createHash("sha256").update(load(file)).digest("hex") !== expected) throw Error("camera bundle mismatch");
}
const objects = JSON.parse(load("objects.json").toString());
const food = new Set<string>(objects.food);
const RUN = "pilot-v38-89-west";
const slot = (s:unknown) => typeof s === "string" && /^a[0-9]{2}$/.test(s);
const positive = (n:unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const str = (s:unknown) => typeof s === "string" ? s : null;
const num = (n:unknown) => typeof n === "number" && Number.isFinite(n) ? n : null;
type Row = Record<string,any>;
type Frame = {runId:string; now:number; round:number; phase:string; players:Row[]; events:Row[]; lives?:Row[]; inventions?:Row[]; cells?:number[][]};
type State = ReturnType<DirectorDeps["state"]>;
const life = (p:number) => RUN+":"+p;
function roster(rows:Row[]): State {
  const seen = new Set<string>();
  const agents = rows.map(p => {
    if (!slot(p.agentId) || seen.has(p.agentId) || !positive(p.id) || p.lifeId !== life(p.id)
      || (p.status && p.status !== "alive") || (p.playerId != null && p.playerId!==p.id)) throw Error("invalid player");
    seen.add(p.agentId);
    // Unlike names the negative held ID stays unambiguous for unnamed siblings.
    const held = positive(-p.heldId) ? "baby #"+(-p.heldId) : str(p.held);
    return { agentId:p.agentId, lifeId:p.lifeId, lifeIndex:p.lifeIndex, status:"alive",
      playerId:p.id, name:str(p.name), x:num(p.x), y:num(p.y), age:num(p.age), held,
      female:typeof p.female==="boolean" ? p.female : null, food:num(p.food), foodCapacity:num(p.foodCapacity),
      heat:num(p.heat), motherId:num(p.motherId), eveId:num(p.eveId), generation:num(p.generation),
      lastAction:str(p.lastAction), lastSaid:str(p.lastSaid), goal:null, lastThought:null };
  });
  const players = agents.map((a,i) => ({id:a.playerId, name:a.name, held:a.held, x:a.x, y:a.y, dying:rows[i].dying===true}));
  return {agents,players} as State;
}

// Same defaults as config.ts. No narrator or chat model. The application calls
// tick() once for each new position frame rather than spinning a second clock.
export class Camera {
  private world:State = {agents:[],players:[]};
  private clock = 0;
  private lastRound = 0;
  private lastTime = 0;
  private eventIds = new Set<string>();
  private inventions = new Set<number>();
  private animals:DangerAnimal[] = [];
  private director:Director;
  private meta = {model:JEV_DEFAULT_MODEL, mock:false, calls:0, successes:0, failures:0, valid:0, rejected:0,
    switches:0, cutaways:0, costUsd:0, latencyMs:0, inputTokens:0, via:"none", lastError:null as string|null, deathHoldUntil:0};

  constructor(client:DecisionsClient, mock=false) {
    const meta = this.meta;
    meta.mock = mock;
    const jev:DecisionsClient = {
      get overBudget() {return client.overBudget;},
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
          meta.lastError = status ? "http_"+status[1] : "request_failed";
          throw Error("director request failed");
        }
      }
    };
    this.director = new Director({
      now:()=>this.clock, state:()=>this.world, llm:null, jev,
      animals:()=>this.animals, isFood:held=>food.has(held.trim().toLowerCase()),
      emitFocus: e => {
        if (e.data.cause==="switch") meta.switches++;
        if (e.data.cause==="cutaway") meta.cutaways++;
      },
      record:r => {
        if (r.kind==="death-hold") meta.deathHoldUntil = this.clock + 8000;
        if (r.kind!=="decision" && r.kind!=="cutaway-decision") return;
        if (r.via==="jev" || r.via==="single" || r.via==="heuristic") meta.via = r.via;
        if (r.via==="jev" && !r.error) {
          if (r.valid===true || typeof r.pCutaway==="number") meta.valid++;
          else {meta.rejected++;meta.lastError="invalid_answer";}
        } else if (r.via==="jev" && r.valid===false) {meta.rejected++;meta.lastError="invalid_answer";}
      }
    }, {engine:"jev",intervalMs:10_000,minDwellMs:30_000,deathHoldMs:8_000,maxDwellMs:240_000,
      cutawayMs:10_000,cutawayMinGapMs:30_000,cutawayMinScore:7,cutawayHeuristicScore:9,cutawayP:.7});
  }

  private observe(frame:Frame,next:State) {
    const before = this.world;
    // Old lives can share a slot with a new baby. During a death event the
    // director must see the old roster, exactly as it did inside RunController.
    const events:Row[] = [];
    const ids = new Set<string>();
    for (const e of frame.events) {
      if (!positive(e.seq) || !positive(e.t) || e.t>frame.now || !slot(e.agentId) || !positive(e.playerId)
        || !["say","birth","death","action"].includes(e.kind)) continue;
      const key = e.t+":"+e.seq;
      if (ids.has(key)) continue;
      ids.add(key);
      if (this.eventIds.has(key) || e.t<=this.lastTime) continue;
      const agents = e.kind==="death" ? before.agents : next.agents;
      if (!agents.some(a=>a.agentId===e.agentId && a.playerId===e.playerId)) continue;
      const d = e.data ?? {};
      events.push({t:e.t, kind:e.kind, agentId:e.agentId, playerId:e.playerId, text:str(e.text) ?? "",
        data:{playerId:e.playerId, age:num(d.age), motherId:num(d.motherId), eve:d.eve===true,
          heardBy:Array.isArray(d.heardBy) ? d.heardBy.filter(slot).slice(0,24) : []}});
    }
    this.eventIds = ids;
    // If the event window rolled after a missed frame, only a confirmed death
    // of a previously visible life is eligible. A disconnect is not a death.
    for (const l of frame.lives ?? []) {
      if (l.status!=="dead" || !positive(l.diedAt) || l.diedAt<=this.lastTime || l.diedAt>frame.now) continue;
      if (before.agents.some(a=>a.lifeId===l.lifeId && a.agentId===l.agentId && a.playerId===l.playerId)
          && !events.some(e=>e.kind==="death" && e.playerId===l.playerId))
        events.push({kind:"death",t:l.diedAt,agentId:l.agentId,playerId:l.playerId,text:"",data:{age:num(l.ageAtDeath)}});
    }
    // Seed native first-craft memory at actual event times, including earlier
    // lives. Expired entries prime seenItems without becoming current events.
    const lives = new Map((frame.lives ?? []).map(l=>[l.lifeId,l.agentId]));
    for (const r of frame.inventions ?? []) {
      if (!positive(r.objectId) || !positive(r.t) || r.t>frame.now || this.inventions.has(r.objectId) || !str(r.item)) continue;
      const owner = next.agents.find(a=>a.lifeId===r.lifeId);
      const agentId = owner?.agentId ?? lives.get(r.lifeId);
      if (!slot(agentId) || (!owner && r.t>=frame.now-30000)) continue;
      this.inventions.add(r.objectId);
      events.push({kind:"craft",t:r.t,agentId,text:"",data:{newActor:r.item}});
    }
    events.sort((a,b)=>a.t-b.t || Number(b.kind==="craft")-Number(a.kind==="craft"));
    for (const e of events) {
      this.world = e.kind==="death" ? before : next;
      this.clock = e.t;
      this.director.observe(e as Parameters<Director["observe"]>[0]);
    }
    this.world = next;
    this.clock = frame.now;
  }

  async step(frame:Frame) {
    if (frame.runId!==RUN || !positive(frame.now) || !positive(frame.round) ||
        !Array.isArray(frame.players) || !Array.isArray(frame.events) ||
        frame.round < this.lastRound || frame.now < this.lastTime) throw Error("invalid frame");
    if (frame.phase==="playing" && frame.round>this.lastRound) {
      const next = roster(frame.players);
      this.animals = [];
      for (const [x,y,,,objectId] of frame.cells ?? []) {
        if (positive(objectId) && objects.danger[objectId] && Number.isInteger(x) && Number.isInteger(y))
          this.animals.push({x,y,objectId,name:objects.danger[objectId]});
      }
      this.observe(frame,next);
      await this.director.tick();
      this.lastRound = frame.round;
      this.lastTime = frame.now;
      if (frame.now>=this.meta.deathHoldUntil) this.meta.deathHoldUntil=0;
    }
    return {ok:true, round:frame.round, now:frame.now, focus:this.director.focus, meta:{...this.meta}};
  }
}

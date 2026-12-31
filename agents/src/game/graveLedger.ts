// A stopped checkpoint's confirmed graves, shared only among clients reading
// the same native world. The server drops its lookup table at boot. The
// ordinary World.graveQueries -> GO -> thingName path still controls visibility.
import type { OldGrave } from "../protocol/types.ts";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

type Entry = Omit<OldGrave, "yearsDead"> & { diedGame: number };
type Data = { v: 1; runId: string; graves: Entry[]; removed: [number, number, number][] };

export class GraveLedger {
  private file: string | null;
  private data: Data | null = null;
  private active = new Map<string, Entry>();

  constructor(freshBook: string | null) {
    const file = this.file = freshBook && freshBook + ".legacy";
    if (!file || !existsSync(file)) return;
    const data: Data = JSON.parse(readFileSync(file, "utf8"));
    if (data.v !== 1 || path.basename(file) !== "graves-" + data.runId + ".json.legacy"
        || !Array.isArray(data.graves) || !Array.isArray(data.removed)) throw new Error("Invalid grave ledger");
    const removed = new Set(data.removed.map(([x,y,id]) => [x,y,id].join(",")));
    for (const g of data.graves) {
      const key = [g.x,g.y].join(",");
      if (this.active.has(key) || removed.has(key + "," + g.id)
          || ![g.x,g.y,g.id,g.displayId,g.eveId].every(Number.isSafeInteger)
          || g.id <= 0 || g.eveId == null || g.eveId <= 0
          || !Array.isArray(g.ancestors) || !g.ancestors.every(n => Number.isSafeInteger(n) && n > 0)
          || !(g.name === null || typeof g.name === "string" && g.name.length <= 60 && !/[\r\n]/.test(g.name))
          || !Number.isFinite(g.diedGame) || g.diedGame <= 0) throw new Error("Invalid restored grave");
      this.active.set(key,g);
    }
    this.data = data;
  }

  has(key: string): boolean { return this.active.has(key); }

  // Drop a cleared or replaced grave even if an older segment's grave.db
  // still has the association. Keep tombstones across the next restore.
  clear(key: string, exceptId?: number) {
    const e = this.active.get(key);
    if (!e || e.id === exceptId || !this.file || !this.data) return;
    this.active.delete(key);
    this.data.removed.push([e.x,e.y,e.id]);
    this.data.graves = [...this.active.values()];
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.data));
    renameSync(tmp,this.file);
  }

  // The public label has exactly the fields that a live GO reply would give.
  resolve(key: string, gameSeconds: number, secondsPerYear: number): OldGrave | null {
    const e = this.active.get(key);
    if (!e || !Number.isFinite(gameSeconds) || gameSeconds + 1 < e.diedGame) return null;
    const { x, y, id, displayId, name, ancestors, eveId } = e;
    const yearsDead = Math.max(0, gameSeconds - e.diedGame) / secondsPerYear;
    return { x, y, id, displayId, name, ancestors, eveId, yearsDead };
  }
}

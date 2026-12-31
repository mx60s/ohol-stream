// Offline only. Never alter a running world, call a provider or spend credits.
import { readdirSync, renameSync } from "node:fs";
import path from "node:path";
import { extractRound, loadRound } from "../rewind/archive.ts";
import { parsePlayerSaves } from "../playersaves.ts";

const [command, location, dest, ...rest] = process.argv.slice(2);
function usage(): never {
  throw new Error("Use list RUN_DIR, check ROUND_DIR, or restore ROUND_DIR NEW_DIRECTORY");
}
function run() {
  if (!location || rest.length) usage();
  if (command === "list" && !dest) {
    const names = readdirSync(location, { withFileTypes: true })
      .filter(d => d.isDirectory() && /^round-\d{8,}$/.test(d.name))
      .map(d => d.name).sort((a,b) => Number(a.slice(6)) - Number(b.slice(6)));
    console.log(names.join("\n"));
    return;
  }
  if (!(command === "check" && !dest || command === "restore" && dest)) usage();
  const { runId, round, gameTime, files } = loadRound(location);
  function file(key: string) {
    const b = files.get(key);
    if (!b) throw new Error("Missing " + key);
    return b.toString();
  }
  const turn = JSON.parse(file("logs/research/turn-state.json"));
  const stamp = file("checkpoint/receipt.txt").trim().split(/\s+/);
  const players = parsePlayerSaves(file("world/playerSaves.txt"));
  if (turn.admissions?.runId !== runId || turn.n !== round || turn.phase !== "idle" ||
      stamp[0] !== "MTSROLLBACK" || stamp[1] !== "1" || !Number.isFinite(Number(stamp[2])) ||
      Math.abs(+stamp[2] - gameTime) >= 0.001 || +stamp[4] !== players.length || !players.length) {
    throw new Error("Turn and roster do not match the native checkpoint");
  }
  console.log(JSON.stringify({ runId, round, gameTime, players: players.map(p => p.playerId), files: files.size }));
  if (command === "restore" && dest) {
    extractRound(location, dest);
    // The server boots paused from mtsClockGame. Let it publish a new clock
    // report before any client reconnects. Keep the old one with the proof.
    renameSync(path.join(dest, "world/mtsClockNow.txt"), path.join(dest, "checkpoint/mtsClockNow.txt"));
    console.log("Created an inactive copy at " + path.resolve(dest));
  }
}
try { run(); } catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}

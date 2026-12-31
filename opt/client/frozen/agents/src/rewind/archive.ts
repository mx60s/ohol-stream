// A checkpoint is a verified manifest and shared content-addressed blobs under one local archive root.
// The caller supplies a consistent set of files from the same turn. This module never reads a live world.
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  renameSync, rmSync, statfsSync, unlinkSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

type Content = { size: number; sha256: string };
type BlobRef = Content & { compressedSha256: string };
type Entry = Content & { name: string };
type Stored = Entry & ({ compressedSha256: string } | { chunks: BlobRef[] });
type Round = { runId: string; round: number; gameTime: number; files: Map<string, Buffer> };

const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const isHash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const current = "logs/research/current-run.json";
const folder = (n: number) => "round-" + String(n).padStart(8, "0");
const mode = 0o700;
// Version 2 splits only large JSONL files. Arbitrary byte boundaries are safe because
// restoration always reconstructs the original bytes before any records are parsed.
const chunkSize = 64 * 1024;
const segmented = (e: Entry) => e.name.endsWith(".jsonl") && e.size > chunkSize;
const maxManifest = 8 * 1024 ** 2;
const maxBytes = 1536 * 1024 ** 2; // Bound in-memory expansion before opening blobs.

function check(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Error("Checkpoint: " + why);
}

function component(s: string) {
  check(typeof s === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,254}$/.test(s), "invalid path component");
}

// Reject a/b and a (file/directory), duplicate paths and case aliases on the default Mac filesystem.
function validate(runId: string, round: number, gameTime: number, entries: Entry[]): number {
  component(runId);
  check(Number.isSafeInteger(round) && round >= 0 && Number.isFinite(gameTime) && gameTime >= 0, "invalid time");
  check(Array.isArray(entries) && entries.length > 0, "empty archive");
  const files = new Set<string>(), dirs = new Map<string, string>();
  let bytes = 0;
  for (const e of entries) {
    check(e && typeof e.name === "string" && e.name.length <= 1024 && isHash(e.sha256), "invalid entry");
    check(Number.isSafeInteger(e.size) && e.size >= 0, "invalid size");
    bytes += e.size;
    check(bytes <= maxBytes, "round too large");
    const parts = e.name.split("/");
    let prefix = "";
    for (const [i, part] of parts.entries()) {
      component(part);
      prefix = prefix ? prefix + "/" + part : part;
      const key = prefix.toLowerCase();
      check(!files.has(key) && (!dirs.has(key) || dirs.get(key) === prefix), "conflicting paths");
      if (i === parts.length - 1) {
        check(!dirs.has(key), "file shadows directory");
        files.add(key);
      } else dirs.set(key, prefix);
    }
    check(e.name.toLowerCase() !== current || e.name === current, "invalid current-run path");
  }
  return bytes;
}

// Check each existing ancestor before creating descendants. macOS uses /private for both temporary roots.
function directory(input: string, create = false) {
  let p = path.resolve(input);
  if (process.platform === "darwin") p = p.replace(/^\/(var|tmp)(?=\/|$)/, "/private/$1");
  const base = path.parse(p).root;
  let dir = base;
  for (const part of p.slice(base.length).split(path.sep)) {
    dir = path.join(dir, part);
    if (create && !lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode });
    check(lstatSync(dir).isDirectory(), "expected a directory without symlinks");
  }
  return dir;
}

function read(p: string, limit: number) {
  const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    check(st.isFile() && st.size <= limit, "invalid file");
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function room(dir: string, bytes: number) {
  const { bavail, bsize } = statfsSync(dir);
  check(bavail * bsize >= 2 * 1024 ** 3 + bytes, "less than 2 GiB free after write");
}

function checkedBlob(objects: string, entry: Content, expected?: string) {
  const raw = read(path.join(objects, entry.sha256 + ".gz"), entry.size * 1.01 + 4096);
  const compressedSha256 = digest(raw);
  check(expected === undefined || compressedSha256 === expected, "compressed SHA-256 mismatch");
  const b = gunzipSync(raw, { maxOutputLength: Math.max(1, entry.size) });
  check(b.length === entry.size && digest(b) === entry.sha256, "content SHA-256 mismatch");
  return { b, compressedSha256 };
}

const immutable = { flag: "wx", mode: 0o400, flush: true } as const;

function storeBlob(objects: string, temp: string, b: Buffer, sha256 = digest(b)): BlobRef {
  const target = path.join(objects, sha256 + ".gz");
  if (!lstatSync(target, { throwIfNoEntry: false })) {
    const pending = path.join(temp, "pending");
    writeFileSync(pending, gzipSync(b, { level: 1 }), immutable);
    // Publish without replacing a blob another writer may have just installed.
    try { linkSync(pending, target); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
    unlinkSync(pending);
  }
  const size = b.length;
  const { compressedSha256 } = checkedBlob(objects, { size, sha256 });
  return { size, sha256, compressedSha256 };
}

/** No pruning or overwriting. Only publish a complete round after verifying the stored bytes. */
export function storeRound(root: string, runId: string, round: number, gameTime: number, files: Map<string, Buffer>): string {
  const entries = Array.from(files, ([name, b]) => {
    check(Buffer.isBuffer(b), "expected Buffer");
    return { name, size: b.length, sha256: digest(b) };
  });
  const bytes = validate(runId, round, gameTime, entries);
  const base = directory(root, true);
  const blocks = entries.reduce((n, e) => n + (segmented(e) ? Math.ceil(e.size / chunkSize) : 1), 0);
  room(base, Math.ceil(1.01 * bytes) + blocks * 4096);
  const objects = directory(path.join(base, ".objects"), true);
  const run = directory(path.join(base, runId), true);
  const dest = path.join(run, folder(round));
  check(!lstatSync(dest, { throwIfNoEntry: false }), "round already exists");
  const temp = mkdtempSync(path.join(run, ".writing-"));
  try {
    const stored: Stored[] = [];
    for (const e of entries) {
      const b = files.get(e.name)!;
      if (segmented(e)) {
        const chunks: BlobRef[] = [];
        for (let i = 0; i < b.length; i += chunkSize) {
          chunks.push(storeBlob(objects, temp, b.subarray(i, i + chunkSize)));
        }
        stored.push({ ...e, chunks });
      } else {
        stored.push({ name: e.name, ...storeBlob(objects, temp, b, e.sha256) });
      }
    }
    const manifest = Buffer.from(JSON.stringify({ version: 2, runId, round, gameTime, entries: stored }) + "\n");
    check(manifest.length <= maxManifest, "manifest too large");
    writeFileSync(path.join(temp, "manifest.json"), manifest, immutable);
    writeFileSync(path.join(temp, "manifest.sha256"), digest(manifest), immutable);
    renameSync(temp, dest);
    return dest;
  } catch (err) {
    rmSync(temp, { recursive: true, force: true });
    throw err;
  }
}

function restoreFile(objects: string, version: number, e: Stored) {
  if (version === 1 || !segmented(e)) {
    check(!("chunks" in e) && isHash(e.compressedSha256), "invalid blob digest");
    return checkedBlob(objects, e, e.compressedSha256).b;
  }
  check(!("compressedSha256" in e) && Array.isArray(e.chunks) &&
    e.chunks.length === Math.ceil(e.size / chunkSize), "invalid chunk count");
  const file = Buffer.alloc(e.size);
  for (const [i, ref] of e.chunks.entries()) {
    const offset = i * chunkSize;
    check(ref && ref.size === Math.min(chunkSize, e.size - offset) &&
      isHash(ref.sha256) && isHash(ref.compressedSha256), "invalid chunk reference");
    checkedBlob(objects, ref, ref.compressedSha256).b.copy(file, offset);
  }
  check(digest(file) === e.sha256, "file SHA-256 mismatch");
  return file;
}

export function loadRound(dir: string): Round {
  const p = directory(dir);
  const manifest = read(path.join(p, "manifest.json"), maxManifest);
  check(digest(manifest) === read(path.join(p, "manifest.sha256"), 64).toString(), "manifest SHA-256 mismatch");
  const { version, runId, round, gameTime, entries } = JSON.parse(manifest.toString());
  check(version === 1 || version === 2, "unknown archive format");
  validate(runId, round, gameTime, entries);
  check(path.basename(p) === folder(round) && path.basename(path.dirname(p)) === runId, "wrong round directory");
  const objects = directory(path.join(p, "..", "..", ".objects"));
  const files = new Map<string, Buffer>();
  for (const e of entries) files.set(e.name, restoreFile(objects, version, e));
  return { runId, round, gameTime, files };
}

/** Restore into a new private directory. Only the active event pointer changes. */
export function extractRound(dir: string, dest: string): void {
  const { runId, files } = loadRound(dir);
  const target = path.resolve(dest);
  const parent = directory(path.dirname(target));
  const out = path.join(parent, path.basename(target));
  const cur = files.get(current);
  if (cur) {
    const state = JSON.parse(cur.toString());
    check(state.runId === runId && typeof state.eventsDir === "string", "invalid current run");
    check(!state.eventsDir.split("/").includes("..") && !/[\\\0]/.test(state.eventsDir), "invalid event path");
    const segment = path.basename(state.eventsDir);
    component(segment);
    state.eventsDir = path.join(out, "logs", segment);
    files.set(current, Buffer.from(JSON.stringify(state) + "\n"));
  }
  room(parent, [...files.values()].reduce((n, b) => n + b.length + 4096, 0));
  mkdirSync(out, { mode }); // Exclusive even when dest already exists as an empty directory or symlink.
  try {
    for (const [name, b] of files) {
      const f = path.join(out, name);
      mkdirSync(path.dirname(f), { recursive: true, mode });
      writeFileSync(f, b, { flag: "wx", mode: 0o600 });
    }
  } catch (err) {
    rmSync(out, { recursive: true, force: true });
    throw err;
  }
}

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractRound, loadRound, storeRound } from "./archive.ts";

const runId = "colony-r1-abc";
const segment = runId + "-2026-12-17T22-04-56-415Z";
const pointer = "logs/research/current-run.json";
const db = "world/map.db";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function example(t: TestContext) {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), "rounds-")));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "archive"), dest = path.join(parent, "restore");
  const state = { runId, halted: false, eventsDir: "/previous/logs/" + segment, updatedAt: 42 };
  const files = new Map([
    [db, Buffer.alloc(65536, 4)],
    ["world/playerSaves.txt", Buffer.from("MTSPLAYERSAVE 1\nEND\n")],
    [pointer, Buffer.from(JSON.stringify(state) + "\n")],
    ["logs/research/lives.journal.jsonl", Buffer.alloc(0)],
    ["logs/" + segment + "/lives/1.jsonl", Buffer.from('{"seq":1}\n')],
  ]);
  const save = (round = 297) => storeRound(root, runId, round, 123.75, files);
  const blob = path.join(root, ".objects", sha(files.get(db)!) + ".gz");
  return { root, dest, state, files, blob, save };
}

test("round-trip keeps binary files, empty files and dates, sharing unchanged compressed objects", (t) => {
  const { root, files, blob, save } = example(t);
  const first = save();
  assert(path.isAbsolute(first));
  assert.deepEqual(loadRound(first), { runId, round: 297, gameTime: 123.75, files });
  assert(statSync(blob).size < 1024);
  files.get(db)![0] = 9;
  const next = save(298);
  assert.equal(readdirSync(path.join(root, ".objects")).length, files.size + 1);
  assert.deepEqual(loadRound(next).files, files);
  assert.throws(() => save(), /exists/);
  assert.equal(loadRound(first).files.get(db)![0], 4);
  assert.equal(statSync(first).mode & 0o077, 0);
  assert.equal(statSync(blob).mode & 0o277, 0);
});

test("restore is private, writable and independent, rebasing only the extracted event pointer", (t) => {
  const { dest, files, state, save } = example(t);
  const dir = save();
  extractRound(dir, dest);
  const cur = JSON.parse(readFileSync(path.join(dest, pointer), "utf8"));
  assert.deepEqual(cur, { ...state, eventsDir: path.join(dest, "logs", segment) });
  for (const [name, bytes] of files) {
    if (name !== pointer) assert.deepEqual(readFileSync(path.join(dest, name)), bytes);
  }
  assert.equal(statSync(dest).mode & 0o077, 0);
  writeFileSync(path.join(dest, db), "modified");
  assert.throws(() => extractRound(dir, dest));
  assert.equal(readFileSync(path.join(dest, db), "utf8"), "modified");
  assert.deepEqual(loadRound(dir).files, files);
});

test("without a current-run file, extraction doesn't invent one", (t) => {
  const { files, dest, save } = example(t);
  files.delete(pointer);
  extractRound(save(), dest);
  assert(!existsSync(path.join(dest, pointer)));
});

test("invalid paths, duplicate aliases and invalid turn metadata fail before staging", (t) => {
  const { root, files } = example(t);
  for (const name of ["", "/tmp/file", "a/../b", "world/.", "logs//part", "C:\\oops", "x\0y", "world", "World/other", "world/MAP.db", db + "/bad"]) {
    const bad = new Map(files).set(name, Buffer.from("x"));
    assert.throws(() => storeRound(root, runId, 1, 1, bad), name);
  }
  assert.throws(() => storeRound(root, "../bad", 2, 2, files));
  assert.throws(() => storeRound(root, runId, 1.1, 2, files));
  assert.throws(() => storeRound(root, runId, 1, NaN, files));
  assert.throws(() => storeRound(root, runId, 1, 2, new Map()));
  assert(!existsSync(root));
});

test("a corrupt shared object fails verification on read, restore and reuse", (t) => {
  const { dest, blob, save } = example(t);
  const dir = save();
  chmodSync(blob, 0o600);
  writeFileSync(blob, "bad");
  assert.throws(() => loadRound(dir), /SHA-256/);
  assert.throws(() => extractRound(dir, dest));
  assert(!existsSync(dest));
  assert.throws(() => save(298));
  assert.deepEqual(readdirSync(path.dirname(dir)), [path.basename(dir)]);
});

test("check the manifest checksum and reject traversal even with a recomputed checksum", (t) => {
  const { dest, save } = example(t);
  const dir = save();
  const file = path.join(dir, "manifest.json"), hash = path.join(dir, "manifest.sha256");
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.entries[0].name = "../other";
  chmodSync(file, 0o600);
  writeFileSync(file, JSON.stringify(data));
  assert.throws(() => loadRound(dir), /SHA-256/);
  chmodSync(hash, 0o600);
  writeFileSync(hash, sha(readFileSync(file)));
  assert.throws(() => extractRound(dir, dest), /path/);
  assert(!existsSync(dest));
});

test("reject symlinks in archive or restore paths, including a linked blob and a nested destination", (t) => {
  const { dest, root, blob, save } = example(t);
  const dir = save();
  const other = dest + "-empty";
  mkdirSync(other);
  symlinkSync(other, dest);
  assert.throws(() => extractRound(dir, dest));
  assert.throws(() => extractRound(dir, path.join(dest, "inside")));
  assert.throws(() => storeRound(dest, "run", 1, 0, new Map([[db, Buffer.from("a")]])));
  assert.deepEqual(readdirSync(other), []);
  symlinkSync(root, root + "-link");
  assert.throws(() => loadRound(dir.replace(root, root + "-link")));
  renameSync(blob, blob + ".old");
  symlinkSync(blob + ".old", blob);
  assert.throws(() => loadRound(dir));
  assert.throws(() => save(298));
  unlinkSync(blob);
  assert.throws(() => loadRound(dir));
});

test("reject a mismatched run or invalid pointer before creating a destination", (t) => {
  const { files, state, dest, save } = example(t);
  files.set(pointer, Buffer.from(JSON.stringify({ ...state, runId: "other" })));
  assert.throws(() => extractRound(save(), dest));
  files.set(pointer, Buffer.from(JSON.stringify({ ...state, eventsDir: "/logs/.." })));
  assert.throws(() => extractRound(save(298), dest));
  assert(!existsSync(dest));
});

test("different runs share a blob, and changing file bytes cannot mutate an earlier save", (t) => {
  const { files, root } = example(t);
  const b = files.get(db)!;
  const one = storeRound(root, runId, 1, 1, new Map([[db, b]]));
  const two = storeRound(root, "another", 1, 1, new Map([["world/mapTime.db", Buffer.from(b)]]));
  assert.equal(readdirSync(path.join(root, ".objects")).length, 1);
  loadRound(one).files.get(db)!.fill(0);
  assert.deepEqual(loadRound(two).files.get("world/mapTime.db"), b);
});

test("reject valid gzip with different contents when a later save tries to reuse it", (t) => {
  const { blob, files, save, root } = example(t);
  save();
  const another = files.get("world/playerSaves.txt")!;
  const bytes = readFileSync(path.join(root, ".objects", sha(another) + ".gz"));
  chmodSync(blob, 0o600);
  writeFileSync(blob, bytes);
  assert.throws(() => save(299), /content SHA-256/);
});

const chunk = 64 * 1024;
const journal = "logs/" + segment + "/events.jsonl";

function replaceManifest(dir: string, data: unknown) {
  const body = path.join(dir, "manifest.json"), checksum = path.join(dir, "manifest.sha256");
  chmodSync(body, 0o600);
  writeFileSync(body, JSON.stringify(data));
  chmodSync(checksum, 0o600);
  writeFileSync(checksum, sha(readFileSync(body)));
}

test("append only changes the last partial chunk, even at a split UTF-8 character", (t) => {
  const { root, dest } = example(t);
  const start = Buffer.from("x".repeat(chunk - 1) + "🍳" + "y".repeat(chunk) + "\n");
  const longer = Buffer.concat([start, Buffer.from("one more line\n")]);
  const a = storeRound(root, runId, 20, 48, new Map([[journal, start]]));
  const b = storeRound(root, runId, 21, 50.4, new Map([[journal, longer]]));
  const objects = readdirSync(path.join(root, ".objects"));
  assert.equal(objects.length, 4);
  assert.deepEqual(loadRound(a).files.get(journal), start);
  extractRound(b, dest);
  assert.deepEqual(readFileSync(path.join(dest, journal)), longer);
  assert.deepEqual(loadRound(a).files.get(journal), start);
});

test("exact chunk boundaries work and non-journals continue to use one blob", (t) => {
  const { root } = example(t);
  const first = Buffer.alloc(chunk, 6), second = Buffer.alloc(chunk, 9);
  const joined = Buffer.concat([first, second]);
  storeRound(root, runId, 1, 1, new Map([[journal, first]]));
  const b = storeRound(root, runId, 2, 2, new Map([[journal, joined], [db, joined]]));
  const data = JSON.parse(readFileSync(path.join(b, "manifest.json"), "utf8"));
  assert.equal(data.version, 2);
  assert.equal(data.entries[0].chunks.length, 2);
  assert(!data.entries[1].chunks);
  assert.equal(readdirSync(path.join(root, ".objects")).length, 3);
  assert.deepEqual(loadRound(b).files.get(journal), joined);
});

test("v1 whole-file journal is readable and can coexist with later split journals", (t) => {
  const { root } = example(t);
  const bytes = Buffer.alloc(chunk + 3, 15);
  const dir = storeRound(root, runId, 2, 2, new Map([[db, bytes]]));
  const old = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
  old.version = 1;
  old.entries[0].name = journal;
  replaceManifest(dir, old);
  const next = storeRound(root, runId, 3, 3, new Map([[journal, bytes]]));
  assert.deepEqual(loadRound(dir).files, loadRound(next).files);
});

test("chunk count, size, paths, order and both digests are enforced before extraction", (t) => {
  const { root, dest } = example(t);
  const raw = Buffer.concat([Buffer.alloc(chunk, 4), Buffer.alloc(chunk, 7)]);
  const dir = storeRound(root, runId, 3, 3, new Map([[journal, raw]]));
  const original = readFileSync(path.join(dir, "manifest.json"), "utf8");
  for (const change of [
    (refs: any[]) => refs.pop(),
    (refs: any[]) => refs[1].size = chunk + 1,
    (refs: any[]) => refs[0].sha256 = "../escape",
    (refs: any[]) => refs[0].compressedSha256 = "0".repeat(64),
    (refs: any[]) => refs.reverse(),
  ]) {
    const data = JSON.parse(original);
    change(data.entries[0].chunks);
    replaceManifest(dir, data);
    assert.throws(() => extractRound(dir, dest));
    assert(!existsSync(dest));
  }
  replaceManifest(dir, JSON.parse(original));
  const object = path.join(root, ".objects", sha(raw.subarray(0, chunk)) + ".gz");
  chmodSync(object, 0o600);
  writeFileSync(object, "corrupt");
  assert.throws(() => loadRound(dir), /SHA-256/);
});

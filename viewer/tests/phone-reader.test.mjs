import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { TurnLog } from "../../deploy/study/teacher-phone-reader.mjs";

test("the phone reader exposes the notebook on the exact think call and distinguishes unanswered, refused and dropped calls", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "phone-notebook-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "pilot-notes-2026-12-12T19-04-56-222Z");
  mkdirSync(dir);
  const thought = "A bush was here.\nI can come back.";
  const rows = [];
  const decision = (round) => rows.push({ round, trace: { turns: round - 1 }, observation: "Hands: empty.", reply: '<tool_call>\n{"name":"think","arguments":{}}\n</tool_call>' });
  const side = (round, fields) => rows.push({ kind: "think", round, startRound: round, endRound: round + 1, observation: "You are thinking.", ...fields });
  decision(1);
  side(1, { outcome: "interrupted-kept", interruptedBy: "food fell", reasoningTokens: 0,
    reply: JSON.stringify({ thought, goal: "Find food" }), set: { thought: thought.replace("\n", " "), goal: null, remember: ["Near the pond"] } });
  decision(3); // The game refused this choice. It did not start a call.
  decision(4);
  side(4, { outcome: "interrupted", interruptedBy: "food fell" });
  decision(5);
  side(5, { outcome: "dropped", reply: '{"thought":"A reply the player did not keep."}' });
  decision(6);
  side(6, { outcome: "unreadable", reply: "{bad reply", reasoning: "internal placeholder" });
  writeFileSync(path.join(dir, "llm.jsonl"), rows.map((row, i) => JSON.stringify({ t: 1000 + i, agentId: "a01", lifeIndex: 1, playerId: 4, ...row })).join("\n") + "\n");
  const log = new TurnLog(root, () => []);
  await log.refresh("pilot-notes", true);
  const full = seq => log.one(seq, "pilot-notes");
  assert.equal(full(0).thinkingSeq, 1);
  assert.deepEqual(full(0).notebook, { outcome: "interrupted-kept", interruptedBy: "food fell", thought, goal: null, memories: ["Near the pond"], error: null });
  assert.deepEqual(full(0).notebook, full(1).notebook);
  assert.equal(full(2).notebook, undefined);
  assert.equal(full(3).notebook.thought, null);
  assert.equal(full(3).notebook.outcome, "interrupted");
  assert.equal(full(5).notebook.thought, null);
  assert.equal(full(6).reply, '{"thought":"A reply the player did not keep."}');
  assert.equal(full(7).notebook.thought, null);
  assert.equal(full(7).notebook.outcome, "unreadable");
  assert.equal(full(8).reply, "{bad reply");
});

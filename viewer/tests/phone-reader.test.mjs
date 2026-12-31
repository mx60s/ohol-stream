import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { TurnLog } from "../../deploy/study/teacher-phone-reader.mjs";

test("the phone menu can group an unnamed founder and her child under their assigned family", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "phone-names-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = "pilot-names", dir = path.join(root, run + "-2026-12-12T23-53-48-640Z");
  mkdirSync(dir);
  const eve = { lifeId: run + ":5", lineageId: run + ":5", agentId: "a04", lifeIndex: 1, name: null };
  const child = { lifeId: run + ":8", lineageId: eve.lifeId, motherLifeId: eve.lifeId, agentId: "a07", lifeIndex: 1, name: null };
  const log = new TurnLog(root, () => [child, eve]);
  const row = { t: 1000, agentId: "a04", lifeIndex: 1, playerId: 5, round: 1, trace: { turns: 0 },
    observation: "You are a woman, 14, the first of the Goesch family. You have no first name yet. You wear a pink iris in your hair.",
    reply: '<tool_call>\n{"name":"wait","arguments":{}}\n</tool_call>' };
  writeFileSync(path.join(dir, "llm.jsonl"), JSON.stringify(row) + "\n");
  await log.refresh(run, true);
  const menu = () => log.agents(run).agents.map(({ name, family }) => [name, family]);
  assert.deepEqual(menu(), [[null, "GOESCH"], [null, "GOESCH"]]);
  eve.name = "ELARA GOESCH";
  assert.deepEqual(menu(), [["ELARA GOESCH", "GOESCH"], [null, "GOESCH"]]);
  child.name = "LENA GOESCH";
  assert.deepEqual(menu()[1], ["LENA GOESCH", "GOESCH"]);
});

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
    request: {chat_template_kwargs: {enable_thinking: false}},
    reply: JSON.stringify({ thought, goal: "Find food" }), set: { thought: thought.replace("\n", " "), goal: null, remember: ["Near the pond"] } });
  decision(3); // The game refused this choice. It did not start a call.
  decision(4);
  side(4, { outcome: "interrupted", interruptedBy: "food fell", partialThought: "Before the interruption.\nSecond line.",
    partialReply: '{"thought":"I can' });
  decision(5);
  side(5, { outcome: "dropped", reply: '{"thought":"A reply the player did not keep."}' });
  decision(6);
  side(6, { outcome: "unreadable", reply: "{bad reply", reasoning: "internal placeholder" });
  writeFileSync(path.join(dir, "llm.jsonl"), rows.map((row, i) => JSON.stringify({ t: 1000 + i, agentId: "a01", lifeIndex: 1, playerId: 4, ...row })).join("\n") + "\n");
  const log = new TurnLog(root, () => []);
  await log.refresh("pilot-notes", true);
  const full = seq => log.one(seq, "pilot-notes");
  assert.equal(full(0).thinkingSeq, 1);
  assert.deepEqual(full(0).notebook, { outcome: "interrupted-kept", interruptedBy: "food fell", thought, goal: null,
    requestedGoal: "Find food", goalUnchanged: true, reasoning: null, partialReasoning: false, reasoningDisabled: true,
    rawReply: JSON.stringify({ thought, goal: "Find food" }), partialReply: null, memories: ["Near the pond"], error: null });
  assert.deepEqual(full(0).notebook, full(1).notebook);
  assert.equal(full(2).notebook, undefined);
  assert.equal(full(3).notebook.thought, null);
  assert.equal(full(3).notebook.outcome, "interrupted");
  assert.equal(full(3).notebook.reasoning, "Before the interruption.\nSecond line.");
  assert.equal(full(3).notebook.partialReasoning, true);
  assert.equal(full(3).notebook.partialReply, '{"thought":"I can');
  assert.equal(full(3).notebook.rawReply, null);
  assert.equal(full(5).notebook.thought, null);
  assert.equal(full(6).reply, '{"thought":"A reply the player did not keep."}');
  assert.equal(full(7).notebook.thought, null);
  assert.equal(full(7).notebook.outcome, "unreadable");
  assert.equal(full(7).notebook.reasoning, "internal placeholder");
  assert.equal(full(8).thinkingForSeq, 7);
  assert.equal(full(8).reply, "{bad reply");
});

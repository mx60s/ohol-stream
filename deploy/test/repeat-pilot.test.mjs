import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutoff, expectedRun, haltOwnRun, stopAt } from '../study/repeat-pilot.mjs';

const runId = 'pilot-trace4-p025-repeat-20261211-r1-first';
test('100 minutes or 23:35 UTC, whichever comes first', () => {
  const early = Date.parse('2026-12-11T21:20:00Z');
  assert.equal(stopAt(early), early + 6_000_000);
  assert.equal(stopAt(cutoff - 10_000), Date.parse('2026-12-11T23:35:00Z'));
  assert.equal(expectedRun(runId.replace('-r1-', '-r2-')), false);
});
test('a timed halt checks the current API run and the durable halted record', async () => {
  const calls = [];
  const request = async (url, options) => {
    calls.push([new URL(url).pathname, options.method ?? 'GET']);
    return Response.json(url.endsWith('/state') ? { run: { id: runId, status: 'running' } } : { ok: true });
  };
  const record = () => ({ runId, halted: true });
  assert.equal(await haltOwnRun(runId, request, () => 'fixture', record), true);
  assert.deepEqual(calls, [['/api/state', 'GET'], ['/api/halt', 'POST']]);
  for (const state of [{ runId }, { run: { id: 'different' } }]) {
    let count = 0;
    assert.equal(await haltOwnRun(runId, async () => { count++; return Response.json(state); }, () => { throw Error('unexpected token read'); }, record), false);
    assert.equal(count, 1);
  }
  assert.equal(await haltOwnRun(runId, request, () => 'fixture', () => ({ runId: 'different', halted: true })), false);
});

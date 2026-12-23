// Slot bookkeeping edge cases of the spawn guard (review I3, I4, I10, S7, S14), kept apart
// from spawn-guard.test.mjs for size. Fake ports, injected clock.
// Run with: node test/spawn-guard-slots.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpawnGuard } from '../src/spawn-guard.js';
import { RESOURCE_GUARD_DEFAULTS } from '../src/resource-guard-config.js';
import { createSubagentPorts } from '../src/subagent-ports.js';
import { createValidator } from '../src/api-validation.js';

const claude = { id: 'a', cli: 'claude' };
function rig() {
  const r = { now: 1_000_000, sidecars: {}, logs: [] };
  r.guard = createSpawnGuard({
    settings: () => ({ ...RESOURCE_GUARD_DEFAULTS }),
    clock: () => r.now,
    isOverTotal: () => false,
    readSidecar: async (_s, key) => r.sidecars[key] ?? null,
    readLastWrote: async () => null,
    log: (line) => r.logs.push(line),
  });
  r.read = () => r.guard.read(claude);
  return r;
}

test('a start for a key a reconcile dropped records the slot again, binds no pending slot and keeps the total', async () => {
  const r = rig();
  r.sidecars.A = { toolUseId: 'p0', parentAgentId: null };
  r.guard.acquire(claude, { key: 'p0' });
  await r.guard.start(claude, { key: 'A' });
  r.now += 20_000;
  await r.guard.reconcile(claude, { aliveKeys: [] });
  assert.equal(r.read().live.length, 0);
  r.guard.acquire(claude, { key: 'p1' });
  await r.guard.start(claude, { key: 'A' });
  const got = r.read();
  assert.deepEqual([got.total, got.pending, got.live.map((l) => l.key)], [1, ['p1'], ['A']]);
  assert.equal(got.alive, 2);
});

test('a stop processed before its first start is remembered as ended: a second start records nothing', async () => {
  const r = rig();
  r.guard.stop(claude, { key: 'B' });
  await r.guard.start(claude, { key: 'B' });
  await r.guard.start(claude, { key: 'B' });
  const got = r.read();
  assert.deepEqual([got.alive, got.total], [0, 1]);
});

test('the remembered keys are capped at 1024 per session, oldest out', async () => {
  const r = rig();
  for (let i = 0; i < 1100; i++) r.guard.stop(claude, { key: `k${i}` });
  await r.guard.start(claude, { key: 'k1099' }); // still remembered as ended
  assert.equal(r.read().alive, 0);
  await r.guard.start(claude, { key: 'k0' }); // forgotten: a new subagent
  assert.equal(r.read().alive, 1);
});

test('the validator takes at most 64 aliveKeys and refuses the parentKey "unknown"', () => {
  const validate = createValidator({ cliExists: () => true, sessionExists: () => true, groupExists: () => true });
  const check = (body) => validate({ query: { from: 'x' }, body, params: { id: 'x' }, method: 'POST', headers: { 'content-type': 'application/json' } }, '/api/agents/:id/spawn-guard');
  const keys = (n) => Array.from({ length: n }, (_, i) => `a${i}`);
  assert.doesNotThrow(() => check({ event: 'reconcile', runId: 'r', aliveKeys: keys(64) }));
  assert.throws(() => check({ event: 'reconcile', runId: 'r', aliveKeys: keys(65) }), (e) => e.statusCode === 400);
  assert.throws(() => check({ event: 'acquire', runId: 'r', key: 't', parentKey: 'unknown' }), (e) => e.statusCode === 400);
});

test('through handle with the matching run id, three acquires are allowed and the fourth is denied', async () => {
  const r = rig();
  const send = (body) => r.guard.handle(claude, 'run-1', { runId: 'run-1', ...body });
  for (const k of ['t1', 't2', 't3']) assert.equal((await send({ event: 'acquire', key: k, parentKey: null })).decision, 'allow');
  const fourth = await send({ event: 'acquire', key: 't4', parentKey: null });
  assert.deepEqual([fourth.decision, fourth.counted, fourth.alive], ['deny', false, 3]);
  assert.equal((await send({ event: 'stop', key: 'x' })).decision, 'allow');
});

test('a key with a live slot is never evicted from the key map: a late start after 1024 newer keys still binds nothing new (review S8, probe 1)', async () => {
  const r = rig();
  await r.guard.start(claude, { key: 'A' });
  for (let i = 0; i < 1100; i++) r.guard.stop(claude, { key: `n${i}` });
  r.guard.stop(claude, { key: 'A' });
  r.guard.acquire(claude, { key: 't9' });
  await r.guard.start(claude, { key: 'A' });
  const got = r.read();
  assert.deepEqual([got.total, got.pending, got.live.map((l) => l.key)], [1, ['t9'], ['A']]);
});

test('an ended key survives 1024 newer early stops: a repeated start records nothing (review S8, probe 2)', async () => {
  const r = rig();
  r.guard.stop(claude, { key: 'B' });
  await r.guard.start(claude, { key: 'B' });
  for (let i = 0; i < 1100; i++) r.guard.stop(claude, { key: `n${i}` });
  await r.guard.start(claude, { key: 'B' });
  const got = r.read();
  assert.deepEqual([got.alive, got.total], [0, 1]);
});

test('the live slots of a session stop at 256: no new slot, one log line, and an acquire reads the session as at its limit (review S9)', async () => {
  const r = rig();
  for (let i = 0; i < 300; i++) r.guard.seen(claude, { key: `s${i}` });
  for (let i = 0; i < 20; i++) await r.guard.start(claude, { key: `b${i}` });
  await r.guard.reconcile(claude, { aliveKeys: Array.from({ length: 64 }, (_, i) => `r${i}`) });
  assert.equal(r.read().live.length, 256);
  assert.equal(r.logs.filter((l) => /256/.test(l)).length, 1, r.logs.join('\n'));
  const denied = r.guard.acquire(claude, { key: 'late' });
  assert.equal(denied.decision, 'deny');
  assert.equal(denied.alive, 256);
});

test('the transcript location is resolved once per reconcile, not once per key (review S12)', async () => {
  let located = 0;
  const ports = createSubagentPorts({ locate: async () => { located += 1; return { path: '/nonexistent/x.jsonl' }; } });
  const guard = createSpawnGuard({
    settings: () => ({ ...RESOURCE_GUARD_DEFAULTS }), clock: () => 1_000_000, isOverTotal: () => false,
    readSidecar: ports.readSidecar, readLastWrote: ports.readLastWrote, subagentDir: ports.subagentDir, log: () => {},
  });
  await guard.reconcile(claude, { aliveKeys: Array.from({ length: 40 }, (_, i) => `k${i}`) });
  assert.equal(located, 1);
  assert.equal(guard.read(claude).live.length, 40);
});

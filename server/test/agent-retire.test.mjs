// May this agent archive that one (F10, REQ-10): the pure decision. Run with: node test/agent-retire.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mayArchive } from '../src/agent-retire.js';

const child = { id: 'kid', cli: 'claude', spawnedBy: 'boss' };
function ports(over = {}) {
  const asked = [];
  const p = { asked, getSession: (id) => (id === 'kid' ? child : null), groupOf: () => null, shared: () => false,
    state: async () => 'waiting', inputInFlight: () => false, jobs: () => [], creating: () => [], outboxRows: () => [], ...over };
  for (const name of ['groupOf', 'state', 'inputInFlight', 'jobs', 'creating', 'outboxRows']) {
    const real = p[name]; p[name] = (...a) => { asked.push(name); return real(...a); };
  }
  return p;
}
const ask = (p, over = {}) => mayArchive({ callerId: 'boss', targetId: 'kid', ...over }, p);
const refused = async (p, status, code) => { const r = await ask(p); assert.deepEqual([r.ok, r.status, r.code], [false, status, code]); assert.ok(r.message); };
const job = (over) => ({ parentId: 'p', targetId: 't', state: 'watching', ...over });
const row = (over) => ({ parentId: 'p', targetId: 't', state: 'pending', ...over });

test('the spawner may archive its resting child, with a stop', async () => {
  for (const state of ['waiting', 'idle', 'stopped', 'unloaded']) assert.deepEqual(await ask(ports({ state: async () => state })), { ok: true, stop: true }, state);
});

test('a shared Codex child is archived without a stop', async () => {
  assert.deepEqual(await ask(ports({ shared: () => true })), { ok: true, stop: false });
});

test('an unknown id is 404', async () => {
  const r = await ask(ports(), { targetId: 'nobody' });
  assert.deepEqual([r.status, r.code], [404, 'not-found']);
});

test('a foreign agent answers only not-spawned-by-caller, whatever its state, and nothing about it is read', async () => {
  for (const spawnedBy of ['other', undefined, null, '']) {
    const p = ports({ getSession: () => ({ id: 'kid', cli: 'claude', spawnedBy, pinnedAt: 'x' }), state: async () => 'working', jobs: () => null });
    await refused(p, 409, 'not-spawned-by-caller');
    assert.deepEqual(p.asked, []);
  }
  const r = await mayArchive({ callerId: undefined, targetId: 'kid' }, ports({ getSession: () => ({ id: 'kid' }) }));
  assert.equal(r.code, 'not-spawned-by-caller', 'no caller never matches a session without spawnedBy');
});

test('a pinned child or a child in a pinned group is agent-pinned, before anything else about it', async () => {
  await refused(ports({ getSession: () => ({ ...child, pinnedAt: 'x' }), state: async () => 'working' }), 409, 'agent-pinned');
  await refused(ports({ groupOf: () => ({ pinnedAt: 'x' }), jobs: () => null }), 409, 'agent-pinned');
  assert.equal((await ask(ports({ groupOf: () => ({ id: 'g' }) }))).ok, true);
});

test('a working, asking, unknown or being-typed-into child is agent-busy', async () => {
  for (const state of ['working', 'input-required', 'needs-input', 'unknown', undefined]) await refused(ports({ state: async () => state }), 409, 'agent-busy');
  await refused(ports({ inputInFlight: () => true }), 409, 'agent-busy');
  await refused(ports({ inputInFlight: () => undefined }), 409, 'agent-busy');
});

test('an unavailable store is 503, delegations first', async () => {
  await refused(ports({ jobs: () => null, outboxRows: () => null }), 503, 'delegation-unavailable');
  await refused(ports({ creating: () => null }), 503, 'delegation-unavailable');
  await refused(ports({ outboxRows: () => null, jobs: () => [job({ targetId: 'kid' })] }), 503, 'outbox-unavailable');
});

test('a child in an open job, as parent or target, with or without an outcome, or in a create, is delegation-active', async () => {
  for (const over of [{ jobs: () => [job({ targetId: 'kid' })] }, { jobs: () => [job({ parentId: 'kid', state: 'ready', evidence: { outcome: 'completed' } })] },
    { creating: () => [{ parentId: 'p', targetId: 'kid' }] }, { creating: () => [{ parentId: 'kid', targetId: 't' }] }]) await refused(ports(over), 409, 'delegation-active');
  for (const state of ['delivered', 'cancelled', 'expired', 'stale', 'notification-uncertain', 'notification-review', 'failed']) {
    assert.equal((await ask(ports({ jobs: () => [job({ targetId: 'kid', state })] }))).ok, true, state);
  }
});

test('a child with an unfinished queued prompt, as sender or target, is delegation-active', async () => {
  for (const over of [row({ targetId: 'kid' }), row({ parentId: 'kid', state: 'sending' })]) await refused(ports({ outboxRows: () => [over] }), 409, 'delegation-active');
  for (const state of ['delivered', 'submitted', 'expired', 'cancelled', 'stale', 'failed']) assert.equal((await ask(ports({ outboxRows: () => [row({ targetId: 'kid', state })] }))).ok, true, state);
});

test('work that appears while the state is read is seen, and a port that throws never answers ok', async () => {
  const jobs = [];
  await refused(ports({ jobs: () => jobs, state: async () => { jobs.push(job({ targetId: 'kid' })); return 'waiting'; } }), 409, 'delegation-active');
  await assert.rejects(ask(ports({ state: async () => { throw new Error('x'); } })));
  await assert.rejects(ask(ports({ jobs: () => { throw new Error('x'); } })));
});

test('a pin, a group pin or a removal that lands during the state read refuses', async () => {
  for (const [later, code] of [[{ getSession: () => ({ ...child, pinnedAt: 'x' }) }, 'agent-pinned'], [{ groupOf: () => ({ pinnedAt: 'x' }) }, 'agent-pinned'], [{ getSession: () => null }, 'not-found']]) {
    let now = { getSession: () => child, groupOf: () => null };
    const p = ports({ getSession: () => now.getSession(), groupOf: () => now.groupOf(), state: async () => { now = { ...now, ...later }; return 'waiting'; } });
    assert.equal((await ask(p)).code, code);
  }
});

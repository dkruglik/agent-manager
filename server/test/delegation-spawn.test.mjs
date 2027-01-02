// Spawn with a callback below the HTTP route (F7, REQ-2): the reservations, precheck and
// makeSpawnDelegation with fake session ports, through the real Delegations and prepare.
// Run with: node test/delegation-spawn.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { randomUUID } from 'node:crypto';
import { Delegations, hash, traceCheckpoint } from '../src/delegations.js';
import { ApiError } from '../src/api-errors.js';
import { loadReservations, reserve, moveReservation, pruneReservations, spawnKey } from '../src/delegation-spawn.js';
import { makePrepare, makeCheckParent, makeSpawnDelegation } from '../src/delegation-ports.js';
import { spawnNotifyCli } from '../src/delegation-capabilities.js';

const DAY = 86400000;
const tmp = (t) => { const r = fs.mkdtempSync(path.join(os.tmpdir(), 'am-spawn-')); t.after(() => fs.rmSync(r, { recursive: true, force: true })); return r; };
const row = (over = {}) => ({ id: randomUUID(), parentId: 'parent', key: 'k', textKey: 'tk', sessionId: 'kid-1', ...over });
const code = (c) => (e) => { assert.equal(e.code, c, e.message); return true; };

test('a reservation is on disk in spawn/ when reserve returns, holds no text, and is read back', (t) => {
  const dir = path.join(tmp(t), 'spawn'), store = loadReservations(dir), r = reserve(store, row(), 5);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, r.id + '.json'), 'utf8')),
    { version: 1, id: r.id, parentId: 'parent', key: 'k', textKey: 'tk', sessionId: 'kid-1', state: 'creating', error: null, createdAt: 5, updatedAt: 5 });
  assert.equal(moveReservation(store, r, 'failed', 9, 'ENOENT').updatedAt, 9);
  assert.deepEqual([loadReservations(dir).rows.get(r.id).state, loadReservations(dir).rows.get(r.id).error], ['failed', 'ENOENT']);
  assert.throws(() => reserve(store, row({ id: '../../escape' }), 1), code('invalid-input'));
});

test('a damaged reservation is left in place, its id stays claimed, and an old .tmp is removed', (t) => {
  const root = tmp(t), dir = path.join(root, 'spawn'), bad = randomUUID(), odd = randomUUID();
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, bad + '.json'), '{"text":"secret'); fs.writeFileSync(path.join(dir, odd + '.json'), JSON.stringify({ version: 1, id: odd }));
  const old = path.join(dir, 'x.tmp'); fs.writeFileSync(old, ''); fs.utimesSync(old, new Date(0), new Date(0));
  const lines = [], warn = console.warn; console.warn = (l) => lines.push(l); t.after(() => { console.warn = warn; });
  const d = new Delegations({ dir: root, identity: (id) => id, state: async () => 'waiting', prepare: async () => {}, dispatch: async () => {}, notify: async () => {}, assertWritable: () => {} });
  assert.deepEqual([d.claims(bad), d.claims(odd), d.claims(randomUUID())], [true, true, false]);
  assert.equal(d.jobs.size, 0); assert.equal(d.quarantined.size, 0, 'a reservation is not read as a job');
  assert.equal(fs.existsSync(old), false); assert.equal(fs.existsSync(path.join(dir, bad + '.json')), true);
  assert.ok(!lines.join().includes('secret'));
  assert.throws(() => d.precheck('parent', { requestId: bad, text: 'x' }), code('delegation-conflict'));
});

test('a reservation, with or without a job, is pruned 30 days after its last change', (t) => {
  const dir = path.join(tmp(t), 'spawn'), store = loadReservations(dir), old = reserve(store, row(), 0), young = reserve(store, row(), 2 * DAY);
  pruneReservations(store, DAY);
  assert.deepEqual([...store.rows.keys()], [young.id]);
  assert.equal(fs.existsSync(path.join(dir, old.id + '.json')), false);
});

test('the spawn key covers the text and every creation option, whatever their order', () => {
  const a = spawnKey('do', { cli: 'claude', path: 'p', name: undefined });
  assert.equal(a, spawnKey('do', { path: 'p', cli: 'claude' }));
  for (const other of [spawnKey('do it', { cli: 'claude', path: 'p' }), spawnKey('do', { cli: 'claude', path: 'q' }), spawnKey('do', { cli: 'claude', path: 'p', model: 'm' })]) assert.notEqual(a, other);
});

test('only Claude is offered', () => assert.deepEqual(['claude', 'cursor', 'vibe', 'codex', 'shell'].map(spawnNotifyCli), [true, false, false, false, false]));

// ---- makeSpawnDelegation -----------------------------------------------------------------
function fixture(t, over = {}) {
  const root = tmp(t), dir = path.join(root, 'journal');
  const sessions = new Map([['parent', { id: 'parent', cli: 'claude', name: 'pa', sessionUuid: 'pu' }], ['sh', { id: 'sh', cli: 'shell', name: 'sh' }], ['far', { id: 'far', cli: 'remote', name: 'far' }]]);
  const f = { root, dir, sessions, running: new Set(), ready: new Set(), created: [], started: [], typed: [], now: 1000, autoReady: true, launchError: null, checks: [] };
  const store = { get: (id) => sessions.get(id) };
  const identity = (id) => {
    const s = sessions.get(id);
    if (!s || s.archivedAt) throw Object.assign(Error('gone'), { statusCode: 409, code: s ? 'codex-sender-archived' : 'codex-sender-stale' });
    return JSON.stringify({ id, sessionUuid: s.sessionUuid, name: s.name, cli: s.cli, threadId: null, binding: null });
  };
  const state = async (id) => (id === 'parent' ? 'working' : f.running.has(id) ? 'waiting' : 'stopped');
  const shared = () => false, codexInput = { agentSource: (id) => JSON.parse(identity(id)), context: () => {} };
  const ensureRunning = (id) => { if (f.launchError) throw f.launchError; if (f.running.has(id)) return false; f.running.add(id); f.started.push(id); if (f.autoReady) f.ready.add(id); return true; };
  const promptReady = (id) => f.ready.has(id);
  f.options = { dir, identity, state, now: () => f.now, assertWritable: () => {}, checkParent: makeCheckParent({ store, shared, codexInput }), ensureRunning, promptReady,
    prepare: makePrepare({ store, shared, codexInput, state, refreshCursorPin: () => {}, refreshVibePin: () => {}, traceLocation: async () => null, traceCheckpoint }),
    dispatch: async (j, payload) => { assert.ok(f.ready.has(j.targetId), 'typed before the empty prompt'); f.typed.push(j.targetId); j.expectedHash = hash(payload); },
    notify: async () => ({ ok: true }), locate: async () => null, cursorChat: async (id) => sessions.get(id)?.sessionUuid ?? null };
  let n = 0;
  f.ports = { checkCreation: (o) => { f.checks.push(o); if (o.model === 'bad') throw Object.assign(Error('model'), { statusCode: 400, code: 'invalid-model' }); },
    newSessionId: () => 'kid-' + (++n),
    createSession: (o) => {
      f.created.push(o);
      assert.ok(fs.existsSync(path.join(dir, 'spawn', f.requestId + '.json')), 'reserved before the session exists');
      const s = { id: o.id, cli: o.cli, name: 'kid', sessionUuid: 'u-' + o.id, spawnedBy: o.spawnedBy }; sessions.set(o.id, s); return s;
    },
    ensureRunning, promptReady, getSession: store.get, readyTimeoutMs: 60, pollMs: 2, ...over };
  f.boot = () => { f.d = new Delegations(f.options); f.spawn = makeSpawnDelegation({ delegations: f.d, ...f.ports }); return f; };
  f.requestId = randomUUID();
  f.call = (extra = {}) => f.spawn({ parentId: 'parent', requestId: f.requestId, text: 'do X', options: { cli: 'claude', path: 'p' }, ...extra });
  f.reservation = () => JSON.parse(fs.readFileSync(path.join(dir, 'spawn', f.requestId + '.json'), 'utf8'));
  f.seed = (state, over = {}) => { const text = 'do X', options = { cli: 'claude', path: 'p' };
    const s = loadReservations(path.join(dir, 'spawn')); const r = reserve(s, { id: f.requestId, parentId: 'parent', key: spawnKey(text, options), textKey: hash(JSON.stringify(['parent', 'kid-9', text])), sessionId: 'kid-9' }, 1000);
    if (state !== 'creating') moveReservation(s, r, state, 1000, over.error); };
  f.record = (over = {}) => sessions.set('kid-9', { id: 'kid-9', cli: 'claude', name: 'kid', sessionUuid: 'u9', ...over });
  return f.boot();
}

test('a spawn reserves, creates without a prompt, waits for the empty prompt and delegates', async (t) => {
  const f = fixture(t);
  const out = await f.call();
  assert.deepEqual(f.created, [{ cli: 'claude', path: 'p', id: 'kid-1', spawnedBy: 'parent' }]);
  assert.deepEqual([out.sessionId, out.session.id, out.delegation.id, out.delegation.state], ['kid-1', 'kid-1', f.requestId, 'watching']);
  assert.deepEqual(f.typed, ['kid-1']);
  assert.equal(f.reservation().state, 'delegated');
  assert.ok(!JSON.stringify(f.reservation()).includes('do X'));
  const j = f.d.jobs.get(f.requestId);
  assert.equal(j.spawned, true); assert.deepEqual(j.cursor, { file: null, chat: 'u-kid-1', offset: 0 });
  assert.deepEqual((await f.call()).delegation.id, f.requestId);
  assert.equal(f.created.length, 1);
});

test('identical requests at the same time share one call and one session; a different one is refused', async (t) => {
  const f = fixture(t); f.autoReady = false;
  const a = f.call(), b = f.call(), other = f.call({ options: { cli: 'claude', path: 'q' } });
  await assert.rejects(other, code('delegation-conflict'));
  setTimeout(() => f.ready.add('kid-1'), 10);
  const [x, y] = await Promise.all([a, b]);
  assert.equal(f.created.length, 1); assert.equal(x.sessionId, y.sessionId); assert.equal(f.typed.length, 1);
});

test('a pane that never shows an empty prompt gets nothing typed; a repeat resumes the same session', async (t) => {
  const f = fixture(t); f.autoReady = false;
  await assert.rejects(f.call(), (e) => e.code === 'input-not-ready' && e.statusCode === 409 && e.data.id === 'kid-1');
  assert.deepEqual([f.typed.length, f.d.jobs.size, f.reservation().state], [0, 0, 'created']);
  f.ready.add('kid-1');
  assert.equal((await f.call()).sessionId, 'kid-1');
  assert.deepEqual([f.created.length, f.typed.length], [1, 1]);
});

test('a failed launch fails the reservation; a repeat answers spawn-failed with the same id', async (t) => {
  const f = fixture(t); f.launchError = new ApiError(409, 'ENOENT', 'no binary at /secret');
  await assert.rejects(f.call(), (e) => e.code === 'launch-failed' && e.statusCode === 503 && e.data.id === 'kid-1' && e.data.launchCode === 'ENOENT' && !e.message.includes('/secret'));
  assert.deepEqual([f.reservation().state, f.reservation().error], ['failed', 'ENOENT']);
  f.launchError = null;
  await assert.rejects(f.call(), (e) => e.code === 'spawn-failed' && e.statusCode === 409 && e.data.id === 'kid-1' && e.data.launchCode === 'ENOENT');
  assert.equal(f.created.length, 1);
});

for (const [name, error] of [['a plain error', Error('boom')], ['a system error', Object.assign(Error('spawn'), { code: 'EACCES' })]]) {
  test(`a launch stopped by ${name} answers no launchCode, neither at first nor on a repeat`, async (t) => {
    const f = fixture(t); f.launchError = error;
    await assert.rejects(f.call(), (e) => e.code === 'launch-failed' && e.data.id === 'kid-1' && !('launchCode' in e.data));
    f.launchError = null;
    await assert.rejects(f.call(), (e) => e.code === 'spawn-failed' && e.data.id === 'kid-1' && !('launchCode' in e.data));
  });
}

test('an old failed reservation with error UNKNOWN answers without launchCode; one with a code keeps it', async (t) => {
  for (const [error, expected] of [['UNKNOWN', undefined], ['cli-unavailable', 'cli-unavailable']]) {
    const f = fixture(t); f.seed('failed', { error }); f.boot();
    await assert.rejects(f.call(), (e) => e.code === 'spawn-failed' && e.data.id === 'kid-9' && e.data.launchCode === expected && ('launchCode' in e.data) === !!expected);
  }
});

test('creating without a record creates with the reserved id; with a record it goes on', async (t) => {
  const lost = fixture(t); lost.seed('creating'); lost.boot();
  assert.equal((await lost.call()).sessionId, 'kid-9');
  assert.deepEqual(lost.created.map((o) => o.id), ['kid-9']);
  const kept = fixture(t); kept.seed('creating'); kept.record(); kept.boot();
  assert.equal((await kept.call()).sessionId, 'kid-9');
  assert.deepEqual([kept.created.length, kept.started, kept.typed, kept.reservation().state], [0, ['kid-9'], ['kid-9'], 'delegated']);
});

test('created: a running or stopped session is delegated to, a deleted or archived one is gone', async (t) => {
  for (const running of [false, true]) {
    const f = fixture(t); f.seed('created'); f.record(); f.boot();
    if (running) { f.running.add('kid-9'); f.ready.add('kid-9'); }
    assert.equal((await f.call()).sessionId, 'kid-9');
    assert.deepEqual([f.created.length, f.started.length, f.typed.length], [0, running ? 0 : 1, 1]);
  }
  for (const record of [null, { archivedAt: 'now' }]) {
    const f = fixture(t); f.seed('created'); if (record) f.record(record); f.boot();
    await assert.rejects(f.call(), (e) => e.code === 'spawn-session-gone' && e.statusCode === 409 && e.data.id === 'kid-9');
    assert.deepEqual([f.reservation().state, f.created.length, f.typed.length], ['failed', 0, 0]);
  }
});

test('a session deleted during the readiness wait ends the wait as gone', async (t) => {
  const f = fixture(t); f.autoReady = false;
  setTimeout(() => f.sessions.delete('kid-1'), 10);
  await assert.rejects(f.call(), code('spawn-session-gone'));
});

test('the job answers first: also when the delegated write was lost, and after the session is gone', async (t) => {
  const f = fixture(t); await f.call();
  const s = loadReservations(path.join(f.dir, 'spawn')); moveReservation(s, s.rows.get(f.requestId), 'created', 1000);
  f.sessions.delete('kid-1'); f.boot();
  const out = await f.call();
  assert.deepEqual([out.sessionId, out.session, out.delegation.id], ['kid-1', null, f.requestId]);
  assert.equal(f.reservation().state, 'delegated');
});

test('delegated with its job pruned answers an unknown delegation, with or without the session', async (t) => {
  for (const record of [true, false]) {
    const f = fixture(t); f.seed('delegated'); if (record) f.record(); f.boot();
    const out = await f.call();
    assert.deepEqual([out.sessionId, out.session?.id ?? null, out.delegation], ['kid-9', record ? 'kid-9' : null, { id: f.requestId, state: 'unknown' }]);
    assert.equal(f.created.length, 0);
  }
});

test('the same requestId for other work or another parent is delegation-conflict and returns no session', async (t) => {
  const f = fixture(t); await f.call();
  for (const extra of [{ text: 'other' }, { options: { cli: 'claude', path: 'q' } }, { options: { cli: 'claude', path: 'p', model: 'm' } }, { parentId: 'far' }]) {
    await assert.rejects(f.call(extra), code('delegation-conflict'));
  }
  assert.equal(f.created.length, 1);
});

test('refusals reserve and create nothing, and a corrected request may reuse the requestId', async (t) => {
  const f = fixture(t);
  const none = async (p, c) => { await assert.rejects(p, code(c)); assert.deepEqual([f.created.length, fs.existsSync(path.join(f.dir, 'spawn', f.requestId + '.json'))], [0, false], c); };
  await none(f.call({ options: { cli: 'cursor' } }), 'completion-unsupported-cli');
  await none(f.call({ options: { cli: 'claude', model: 'bad' } }), 'invalid-model');
  await none(f.call({ text: 'x'.repeat(40001) }), 'invalid-input');
  await none(f.spawn({ parentId: 'sh', requestId: f.requestId, text: 'do X', options: { cli: 'claude' } }), 'delegation-unsupported');
  await none(f.spawn({ parentId: 'far', requestId: f.requestId, text: 'do X', options: { cli: 'claude' } }), 'delegation-unsupported');
  f.d.claimedElsewhere = () => true; await none(f.call(), 'delegation-conflict'); f.d.claimedElsewhere = () => false;
  assert.equal((await f.call()).sessionId, 'kid-1');
});

test('the 100-job limit and a caller that is itself delegated refuse the spawn; a cleared one may spawn', async (t) => {
  const job = (over) => ({ id: randomUUID(), parentId: 'p0', targetId: 't0', state: 'watching', evidence: {}, ...over });
  const full = fixture(t); for (let i = 0; i < 100; i++) full.d.jobs.set(String(i), job({ targetId: 't' + i }));
  await assert.rejects(full.call(), code('delegation-limit'));
  const busy = fixture(t); const open = job({ targetId: 'parent' }); busy.d.jobs.set(open.id, open);
  await assert.rejects(busy.call(), code('delegation-busy'));
  assert.deepEqual([full.created.length, busy.created.length], [0, 0]);
  open.targetGone = true;
  assert.equal((await busy.call()).sessionId, 'kid-1');
});

test('create: a reserved id is refused for another target or text, and the reservation claims it', async (t) => {
  const f = fixture(t); f.autoReady = false;
  await assert.rejects(f.call(), code('input-not-ready'));
  assert.equal(f.d.claims(f.requestId), true, 'a queued prompt cannot take it');
  f.sessions.set('else', { id: 'else', cli: 'claude', name: 'e', sessionUuid: 'eu' }); f.running.add('else'); f.ready.add('else');
  await assert.rejects(f.d.create('parent', 'else', { requestId: f.requestId, text: 'do X' }), code('delegation-conflict'));
  await assert.rejects(f.d.create('parent', 'kid-1', { requestId: f.requestId, text: 'changed' }), code('delegation-conflict'));
});

test('create for the spawned session before its empty prompt queues the text and types nothing', async (t) => {
  const f = fixture(t); f.autoReady = false;
  await assert.rejects(f.call(), code('input-not-ready'));
  const view = await f.d.create('parent', 'kid-1', { requestId: f.requestId, text: 'do X' });
  assert.deepEqual([view.state, f.typed.length, f.d.jobs.get(f.requestId).spawned], ['dispatch-pending', 0, true]);
});

test('a refusal from create after the wait answers with the session id and stays resumable', async (t) => {
  const f = fixture(t); f.autoReady = false;
  const run = f.call();
  setTimeout(() => { f.d.jobs.set('x', { id: randomUUID(), parentId: 'p0', targetId: 'parent', state: 'watching', evidence: {} }); f.ready.add('kid-1'); }, 10);
  await assert.rejects(run, (e) => e.code === 'delegation-busy' && e.data.id === 'kid-1');
  assert.equal(f.reservation().state, 'created');
  f.d.jobs.delete('x');
  assert.equal((await f.call()).sessionId, 'kid-1');
});

test('makeSpawnDelegation refuses a store without the ports a spawned job needs', (t) => {
  const f = fixture(t);
  for (const port of ['checkParent', 'promptReady', 'ensureRunning']) {
    const d = new Delegations({ ...f.options, [port]: undefined });
    assert.throws(() => makeSpawnDelegation({ delegations: d, ...f.ports }), new RegExp(port));
  }
});

test('the tick prunes a reservation 30 days after its last change, and a launch prompt never reaches createSession', async (t) => {
  const f = fixture(t);
  await f.call({ options: { cli: 'claude', prompt: 'do X' } });
  assert.equal('prompt' in f.created[0], false);
  f.now += 31 * DAY; await f.d.tick();
  assert.equal(f.d.spawns.rows.size, 0);
  assert.equal(fs.existsSync(path.join(f.dir, 'spawn', f.requestId + '.json')), false);
});

// ---- a reservation that cannot be written never hides the answer -------------------------
/** Every reservation write from now on fails, as a full disk would. */
const fullDisk = (t, f) => {
  const rename = fs.renameSync, warned = [];
  t.mock.method(fs, 'renameSync', (from, to) => { if (f.full && String(to).includes(`${path.sep}spawn${path.sep}`)) throw Object.assign(Error('disk full'), { code: 'ENOSPC' }); return rename(from, to); });
  t.mock.method(console, 'warn', (...a) => warned.push(a.join(' ')));
  return warned;
};

test('a failed launch is answered and logged with its cause although the reservation cannot be written', async (t) => {
  const f = fixture(t); const warned = fullDisk(t, f);
  Object.defineProperty(f, 'launchError', { get: () => { f.full = true; return Error('libghostty unavailable'); } });
  await assert.rejects(f.call(), (e) => e.code === 'launch-failed' && e.statusCode === 503 && e.data.id === 'kid-1');
  assert.ok(warned.some((line) => line.includes('kid-1') && line.includes('libghostty unavailable')), warned.join('\n'));
  assert.ok(warned.some((line) => line.includes('delegation-spawn-save') && line.includes('ENOSPC')), warned.join('\n'));
});

test('a gone session is answered although the reservation cannot be written', async (t) => {
  const f = fixture(t); fullDisk(t, f); f.seed('created'); f.boot(); f.full = true;
  await assert.rejects(f.call(), code('spawn-session-gone'));
});

test('a repeat answers the job although the delegated write fails again', async (t) => {
  const f = fixture(t); await f.call(); fullDisk(t, f);
  const s = loadReservations(path.join(f.dir, 'spawn')); moveReservation(s, s.rows.get(f.requestId), 'created', 1000);
  f.boot(); f.full = true;
  assert.equal((await f.call()).delegation.id, f.requestId);
});

test('a repeat after a gone session never reports spawn-session-gone as a launch code', async (t) => {
  const f = fixture(t); f.seed('created'); f.boot();
  await assert.rejects(f.call(), code('spawn-session-gone'));
  await assert.rejects(f.call(), (e) => e.code === 'spawn-failed' && e.data.id === 'kid-9' && !('launchCode' in e.data));
});

test('a failed reservation without an error text is not accepted on load', (t) => {
  t.mock.method(console, 'warn', () => {});
  const f = fixture(t), dir = path.join(f.dir, 'spawn');
  const failed = (error) => { const s = loadReservations(dir), r = reserve(s, row(), 1); moveReservation(s, r, 'failed', 2, error); return r.id; };
  const bad = [null, '', 7].map(failed), good = ['UNKNOWN', 'ENOENT', 'spawn-session-gone'].map(failed);
  const loaded = loadReservations(dir);
  assert.deepEqual([[...loaded.quarantined].sort(), [...loaded.rows.keys()].sort()], [bad.sort(), good.sort()]);
});

test('a reservation whose creation options are damaged is quarantined', (t) => {
  t.mock.method(console, 'warn', () => {});
  const f = fixture(t), dir = path.join(f.dir, 'spawn');
  const row = (creation) => { const id = randomUUID(); reserve(loadReservations(dir), { id, parentId: 'parent', key: 'k', textKey: 't', sessionId: 's', creation }, 1000); return id; };
  const bad = [null, 'text', ['claude'], {}, { cli: 7 }].map(row), good = row({ cli: 'claude', path: 'p' });
  const loaded = loadReservations(dir);
  assert.deepEqual([[...loaded.quarantined].sort(), [...loaded.rows.keys()]], [bad.sort(), [good]]);
});

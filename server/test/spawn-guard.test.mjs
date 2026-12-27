// Per-session subagent slots: acquire, start, stop, settled, seen, reconcile, sweep, clear.
// Every port is fake and time is the injected clock. Run with: node test/spawn-guard.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpawnGuard } from '../src/spawn-guard.js';
import { RESOURCE_GUARD_DEFAULTS } from '../src/resource-guard-config.js';

const SEC = 1000;
const claude = { id: 'a', cli: 'claude' };
const other = { id: 'b', cli: 'claude' };
const vibe = { id: 'v', cli: 'vibe' };

function rig({ settings = {}, perSession = {} } = {}) {
  const r = { now: 1_000_000, over: false, sidecars: {}, wrote: {}, wroteReads: 0, logs: [] };
  r.tick = (secs) => { r.now += secs * SEC; };
  r.guard = createSpawnGuard({
    settings: (s) => ({ ...RESOURCE_GUARD_DEFAULTS, ...settings, ...(s ? perSession[s.id] : {}) }),
    clock: () => r.now,
    isOverTotal: () => r.over,
    readSidecar: async (_s, key) => { await Promise.resolve(); return r.sidecars[key] ?? null; },
    readLastWrote: async (_s, key) => { r.wroteReads++; return r.wrote[key] ?? null; },
    log: (line) => r.logs.push(line),
  });
  r.alive = (s = claude) => r.guard.read(s).alive;
  r.total = (s = claude) => r.guard.read(s).total;
  r.acq = (key, parentKey = null, s = claude) => r.guard.acquire(s, { key, parentKey });
  r.live = (s = claude) => r.guard.read(s).live.map((l) => l.key).sort();
  r.pending = (s = claude) => r.guard.read(s).pending;
  return r;
}
const sidecar = (toolUseId, parentAgentId = null) => ({ toolUseId, parentAgentId });

test('the 4th spawn is denied with the reason text and the live count', () => {
  const r = rig();
  for (const k of ['p1', 'p2', 'p3']) assert.equal(r.acq(k).decision, 'allow');
  const denied = r.acq('p4');
  assert.equal(denied.decision, 'deny');
  assert.equal(denied.reason, '3 subagents are alive; wait for one to finish, then retry.');
  assert.deepEqual([denied.alive, denied.limit, denied.counted], [3, 3, false]);
  assert.equal(r.alive(), 3);
});

test('a nested spawn counts in the same session', async () => {
  const r = rig({ settings: { maxLiveSubagents: 2 } });
  r.acq('p1');
  r.sidecars.A = sidecar('p1');
  await r.guard.start(claude, { key: 'A' });
  assert.equal(r.acq('p2', 'A').decision, 'allow');
  assert.equal(r.alive(), 2);
  assert.equal(r.acq('p3', 'A').decision, 'deny');
});

test('the same pending key acquired twice counts once', () => {
  const r = rig();
  r.acq('p1'); const again = r.acq('p1');
  assert.equal(again.decision, 'allow');
  assert.equal(r.alive(), 1);
});

test('two hook requests that arrive together at 2 alive allow exactly one', async () => {
  const r = rig();
  r.acq('p1'); r.acq('p2');
  const send = (key) => r.guard.handle(claude, 'run-1', { event: 'acquire', runId: 'run-1', key, parentKey: null });
  const answers = await Promise.all([send('p3'), send('p4')]);
  assert.deepEqual(answers.map((a) => a.decision).sort(), ['allow', 'deny']);
  assert.equal(r.alive(), 3);
});

test('a session override of 1 denies its 2nd spawn while another session\'s 2nd is allowed', () => {
  const r = rig({ perSession: { a: { maxLiveSubagents: 1 } } });
  r.acq('p1'); r.acq('q1', null, other);
  assert.equal(r.acq('p2').decision, 'deny');
  assert.equal(r.acq('q2', null, other).decision, 'allow');
});

test('with the guard disabled the 4th spawn is allowed and still counted', async () => {
  const r = rig({ settings: { enabled: false } });
  for (const k of ['p1', 'p2', 'p3', 'p4']) assert.equal(r.acq(k).decision, 'allow');
  assert.equal(r.alive(), 4);
  await r.guard.start(claude, { key: 'A' });
  assert.equal(r.total(), 1);
});

test('a start binds the pending slot named by the sidecar\'s toolUseId', async () => {
  const r = rig();
  r.acq('p1'); r.acq('p2');
  r.sidecars.A = sidecar('p2');
  await r.guard.start(claude, { key: 'A' });
  assert.deepEqual(r.pending(), ['p1']);
  assert.deepEqual(r.live(), ['A']);
  assert.equal(r.total(), 1);
});

test('with no sidecar a start binds the oldest pending slot and raises the total', async () => {
  const r = rig();
  r.acq('p1'); r.tick(1); r.acq('p2');
  await r.guard.start(claude, { key: 'A' });
  assert.deepEqual(r.pending(), ['p2']);
  assert.equal(r.total(), 1);
});

test('a never-started pending slot ahead of a real one: after the real start and its settled event the count is 1, not 2', async () => {
  const r = rig();
  r.acq('ghost'); r.tick(1); r.acq('real');
  await r.guard.start(claude, { key: 'A' });
  assert.equal(r.alive(), 2);
  r.guard.settled(claude, { key: 'real' });
  assert.equal(r.alive(), 1);
});

test('a start with no pending slot still counts as alive, and alive may pass the limit', async () => {
  const r = rig({ settings: { maxLiveSubagents: 1 } });
  await r.guard.start(claude, { key: 'A' });
  await r.guard.start(claude, { key: 'B' });
  assert.equal(r.alive(), 2);
  assert.equal(r.total(), 2);
  assert.equal(r.acq('p1').decision, 'deny');
});

test('a start for a key that is already live changes neither alive nor total', async () => {
  const r = rig();
  await r.guard.start(claude, { key: 'A' });
  r.tick(5);
  await r.guard.start(claude, { key: 'A' });
  assert.deepEqual([r.alive(), r.total()], [1, 1]);
  assert.equal(r.guard.read(claude).live[0].lastSeenAt, r.now);
});

test('a stop releases the slot and the next spawn is allowed', async () => {
  const r = rig({ settings: { maxLiveSubagents: 1 } });
  r.acq('p1'); await r.guard.start(claude, { key: 'A' });
  assert.equal(r.acq('p2').decision, 'deny');
  r.guard.stop(claude, { key: 'A' });
  assert.equal(r.acq('p2').decision, 'allow');
});

test('a pending slot with no start is dropped after 60 s and was never counted in the total', () => {
  const r = rig();
  r.acq('p1'); r.tick(59);
  assert.equal(r.alive(), 1);
  r.tick(2);
  assert.deepEqual([r.alive(), r.total()], [0, 0]);
});

test('a reconcile drops live slots that are not in the alive list and adds a listed id it does not hold, with the total raised only for an id never live before', async () => {
  const r = rig();
  for (const k of ['A', 'B', 'C']) { r.sidecars[k] = sidecar(null); await r.guard.start(claude, { key: k }); }
  r.tick(20);
  await r.guard.reconcile(claude, { aliveKeys: ['A', 'D'] });
  assert.deepEqual(r.live(), ['A', 'D']);
  assert.equal(r.total(), 4);
  await r.guard.reconcile(claude, { aliveKeys: ['A', 'B', 'D'] });
  assert.deepEqual(r.live(), ['A', 'B', 'D']);
  assert.equal(r.total(), 4);
});

test('a reconcile that lists an id already stopped adds nothing and leaves the total', async () => {
  const r = rig();
  await r.guard.start(claude, { key: 'A' });
  r.guard.stop(claude, { key: 'A' });
  await r.guard.reconcile(claude, { aliveKeys: ['A'] });
  assert.deepEqual([r.alive(), r.total()], [0, 1]);
});

test('a slot the sweep dropped is counted again by the next reconcile that lists it, and by a seen event, without raising the total', async () => {
  const r = rig();
  await r.guard.start(vibe, { key: 'A' });
  r.tick(1801); await r.guard.sweep(vibe);
  assert.equal(r.alive(vibe), 0);
  await r.guard.reconcile(vibe, { aliveKeys: ['A'] });
  assert.deepEqual([r.alive(vibe), r.total(vibe)], [1, 1]);
  r.tick(1801); await r.guard.sweep(vibe);
  assert.equal(r.alive(vibe), 0);
  r.guard.seen(vibe, { key: 'A' });
  assert.deepEqual([r.alive(vibe), r.total(vibe)], [1, 1]);
});

test('a start for a stopped key that was live before records the slot again, binds no pending slot and does not raise the total', async () => {
  const r = rig();
  await r.guard.start(claude, { key: 'A' });
  r.guard.stop(claude, { key: 'A' });
  r.acq('p2');
  await r.guard.start(claude, { key: 'A' });
  assert.deepEqual(r.live(), ['A']);
  assert.deepEqual(r.pending(), ['p2']);
  assert.equal(r.total(), 1);
  r.guard.stop(claude, { key: 'A' });
  r.guard.seen(claude, { key: 'A' });
  assert.deepEqual(r.live(), []);
});

test('a stop that arrives before its start leaves no live slot, clears its pending slot and counts the subagent once in the total', async () => {
  const r = rig();
  r.acq('p1');
  r.guard.stop(claude, { key: 'A' });
  await r.guard.start(claude, { key: 'A' });
  assert.deepEqual([r.alive(), r.total()], [0, 1]);
  await r.guard.start(claude, { key: 'A' });
  assert.equal(r.total(), 1);
});

test('a seen event for a stopped key records nothing', async () => {
  const r = rig();
  await r.guard.start(vibe, { key: 'A' });
  r.guard.stop(vibe, { key: 'A' });
  r.guard.seen(vibe, { key: 'A' });
  assert.equal(r.alive(vibe), 0);
});

test('two starts handled at the same time bind two different pending slots', async () => {
  const r = rig();
  r.acq('p1'); r.tick(1); r.acq('p2');
  await Promise.all([r.guard.start(claude, { key: 'A' }), r.guard.start(claude, { key: 'B' })]);
  assert.deepEqual([r.pending(), r.live(), r.alive(), r.total()], [[], ['A', 'B'], 2, 2]);
});

test('a slot re-created by a seen event does not raise the total a second time', async () => {
  const r = rig();
  r.guard.seen(vibe, { key: 'A' });
  assert.equal(r.total(vibe), 1);
  r.tick(1801); await r.guard.sweep(vibe);
  r.guard.seen(vibe, { key: 'A' });
  assert.deepEqual([r.alive(vibe), r.total(vibe)], [1, 1]);
});

test('a reconcile keeps the child of a listed subagent, a slot younger than 10 s and a slot with an unknown parent', async () => {
  const r = rig();
  r.sidecars.A = sidecar(null); r.sidecars.C = sidecar(null, 'A'); r.sidecars.Z = sidecar(null);
  for (const k of ['A', 'C', 'Z', 'U']) await r.guard.start(claude, { key: k });
  r.tick(20);
  r.sidecars.Y = sidecar(null);
  await r.guard.start(claude, { key: 'Y' });
  await r.guard.reconcile(claude, { aliveKeys: ['A'] });
  assert.deepEqual(r.live(), ['A', 'C', 'U', 'Y']);
});

test('a seen event renews a live slot and re-creates one that was dropped, not stopped', async () => {
  const r = rig();
  await r.guard.start(vibe, { key: 'A' });
  r.tick(600); r.guard.seen(vibe, { key: 'A' });
  assert.equal(r.guard.read(vibe).live[0].lastSeenAt, r.now);
  r.tick(1801); await r.guard.sweep(vibe);
  assert.equal(r.alive(vibe), 0);
  r.guard.seen(vibe, { key: 'A' });
  assert.equal(r.alive(vibe), 1);
});

test('the sweep drops a Vibe slot not seen for staleSlotSecs and keeps one seen 601 s ago', async () => {
  const r = rig({ settings: { staleSlotSecs: 900 } });
  await r.guard.start(vibe, { key: 'B' });
  r.tick(300); await r.guard.start(vibe, { key: 'A' });
  r.tick(601); await r.guard.sweep(vibe);
  assert.deepEqual(r.live(vibe), ['A']);
});

test('the sweep keeps a Claude slot whose transcript was written since, and one whose transcript cannot be read, but not past twice staleSlotSecs', async () => {
  const r = rig({ settings: { staleSlotSecs: 900 } });
  const t0 = r.now;
  for (const k of ['W', 'N', 'O']) { r.sidecars[k] = sidecar(null); await r.guard.start(claude, { key: k }); }
  r.tick(901);
  r.wrote.W = t0 + 800 * SEC; r.wrote.O = t0 - 5 * SEC;
  await r.guard.sweep(claude);
  assert.deepEqual(r.live(), ['N', 'W']);
  r.tick(900); // 1801 s since N was seen
  r.wrote.W = t0 + 1700 * SEC;
  await r.guard.sweep(claude);
  assert.deepEqual(r.live(), ['W']);
});

test('a slot bound first-in-first-out has the parent \'unknown\' unless the sidecar names it, and a reconcile keeps it', async () => {
  const r = rig();
  r.acq('p1'); r.acq('p2');
  await r.guard.start(claude, { key: 'A' });
  r.sidecars.B = sidecar('nothing-pending', 'A');
  await r.guard.start(claude, { key: 'B' });
  const parents = Object.fromEntries(r.guard.read(claude).live.map((l) => [l.key, l.parentKey]));
  assert.deepEqual(parents, { A: 'unknown', B: 'A' });
  r.tick(20);
  await r.guard.reconcile(claude, { aliveKeys: [] });
  assert.deepEqual(r.live(), ['A']);
});

test('a quiet session reports no pending slot older than 60 s', () => {
  const r = rig();
  r.acq('p1'); r.tick(61);
  assert.deepEqual(r.pending(), []);
  assert.equal(r.guard.read(claude).alive, 0);
});

test('the sweep reads transcripts at most once a minute per session', async () => {
  const r = rig({ settings: { staleSlotSecs: 900 } });
  r.sidecars.A = sidecar(null);
  await r.guard.start(claude, { key: 'A' });
  r.tick(1000); await r.guard.sweep(claude);
  r.tick(30); await r.guard.sweep(claude);
  assert.equal(r.wroteReads, 1);
  r.tick(31); await r.guard.sweep(claude);
  assert.equal(r.wroteReads, 2);
});

test('pane exit clears every slot, the total and unguardedAllows', async () => {
  const r = rig();
  r.acq('p1'); await r.guard.start(claude, { key: 'A' }); r.guard.unguarded(claude, { key: 'zz' });
  r.guard.clear(claude.id);
  const got = r.guard.read(claude);
  assert.deepEqual([got.alive, got.total, got.unguardedAllows, got.pending, got.live], [0, 0, 0, [], []]);
});

test('a stale run id is allowed, logged, not counted, and does not raise unguardedAllows', async () => {
  const r = rig();
  const acquire = await r.guard.handle(claude, 'run-1', { event: 'acquire', key: 'p1', runId: 'old' });
  assert.deepEqual([acquire.decision, acquire.counted, acquire.alive], ['allow', false, 0]);
  const unguarded = await r.guard.handle(claude, 'run-1', { event: 'unguarded', key: 'p2', runId: undefined });
  assert.equal(unguarded.counted, false);
  const gone = await r.guard.handle(null, null, { event: 'acquire', key: 'p3', runId: 'x' });
  assert.deepEqual([gone.decision, gone.counted], ['allow', false]);
  assert.deepEqual([r.alive(), r.guard.read(claude).unguardedAllows], [0, 0]);
  assert.ok(r.logs.some((l) => /run id/.test(l)));
});

test('an unguarded event raises unguardedAllows once; one whose key is already pending does not', () => {
  const r = rig();
  r.guard.unguarded(claude, { key: 'p1' });
  assert.equal(r.guard.read(claude).unguardedAllows, 1);
  r.acq('p2'); r.guard.unguarded(claude, { key: 'p2' });
  assert.equal(r.guard.read(claude).unguardedAllows, 1);
});

test('over the total limit an acquire is denied with the total-limit text', () => {
  const r = rig(); r.over = true;
  const a = r.acq('p1');
  assert.deepEqual([a.decision, a.reason, a.counted], ['deny', 'Host memory is over its limit; wait, then retry.', false]);
  assert.equal(r.alive(), 0);
});

test('with the guard disabled and the total over its limit an acquire is allowed', () => {
  const r = rig({ settings: { enabled: false } }); r.over = true;
  assert.equal(r.acq('p1').decision, 'allow');
  assert.equal(r.alive(), 1);
});

test('with the guard off, no pending key is added once pending plus live reaches 256, and the answer is still allow', () => {
  const r = rig({ settings: { enabled: false } });
  for (let i = 0; i < 300; i++) assert.equal(r.acq(`t${i}`).decision, 'allow');
  assert.equal(r.pending().length, 256);
});

test('the live-slot cap line is logged again after the session drops below the cap and fills again', async () => {
  const r = rig();
  const full = async () => { for (let i = 0; i < 257; i++) await r.guard.seen(claude, { key: `k${i}` }); };
  await full();
  const lines = () => r.logs.filter((l) => /live subagent slots/.test(l)).length;
  assert.equal(lines(), 1);
  r.guard.stop(claude, { key: 'k0' });
  await r.guard.seen(claude, { key: 'z1' });
  await r.guard.seen(claude, { key: 'z2' });
  assert.equal(lines(), 2, 'logged again after dropping below the cap');
});

// Review R11-I2: a hook that never calls must be told apart from a guard with no spawns.
test('a session reads as not reported until a hook call of the current launch arrives; hello counts, a stale run id does not', async () => {
  const r = rig();
  assert.equal(r.guard.read(claude).reported, false);
  await r.guard.handle(claude, 'run-2', { event: 'hello', runId: 'run-1' });
  assert.equal(r.guard.read(claude).reported, false);
  const answer = await r.guard.handle(claude, 'run-2', { event: 'hello', runId: 'run-2' });
  assert.equal(answer.decision, 'allow');
  assert.equal(r.guard.read(claude).reported, true);
  assert.equal(r.alive(), 0);
  r.guard.clear(claude.id);
  assert.equal(r.guard.read(claude).reported, false, 'a new launch starts unreported');
});

test('a sweep that is abandoned while it reads applies nothing and says so', async () => {
  const r = rig({ settings: { staleSlotSecs: 900 } });
  r.wrote['agent-1'] = r.now - 5 * SEC; // its transcript was last written before the slot was seen: stale once 900 s have passed
  await r.guard.handle(claude, 'run', { event: 'start', runId: 'run', key: 'agent-1' });
  r.tick(901);
  let abandoned = false;
  const reads = r.wroteReads;
  const sweep = r.guard.sweep(claude, () => { if (r.wroteReads > reads) abandoned = true; return abandoned; });
  await sweep; // the flag turns true once the transcript time was read: only a check after the reads sees it
  assert.equal(abandoned, true, 'the sweep read before it was abandoned');
  assert.deepEqual(r.live(), ['agent-1'], 'the slot is kept');
  assert.match(r.logs.join('\n'), /abandoned sweep of .* applied nothing/);
  r.tick(61);
  await r.guard.sweep(claude, () => false);
  assert.deepEqual(r.live(), []);
});

// Review R12-S1: a hook that worked once and then stopped must not keep the pane reading as counted.
test('a session whose hook called once reads as silent when a later turn brought no call, says so once, and recovers with the next call', async () => {
  const r = rig();
  const vibe = { id: 'v2', cli: 'vibe' };
  const silent = (promptedAt) => r.guard.read(vibe, { promptedAt }).silent;
  assert.equal(silent(null), true, 'never called');
  await r.guard.handle(vibe, 'run', { event: 'hello', runId: 'run', key: 'root' });
  assert.equal(silent(r.now), false, 'the turn that called');
  r.tick(600);
  const prompted = r.now; // a turn starts, and its hook call does not come
  assert.equal(silent(prompted), false, 'the call may still come');
  r.tick(61);
  assert.equal(silent(prompted), true);
  assert.equal(silent(prompted), true);
  assert.equal(r.logs.filter((l) => /v2 had a turn .* no hook call/.test(l)).length, 1, 'logged once');
  assert.equal(r.guard.read(vibe).silent, false, 'a reader that knows no turn time goes by the first call alone');
  await r.guard.handle(vibe, 'run', { event: 'hello', runId: 'run', key: 'root' });
  assert.equal(silent(prompted), false);
  r.tick(600);
  const again = r.now; // a later turn goes silent again: a new stretch, logged again
  r.tick(61);
  assert.equal(silent(again), true);
  assert.equal(r.logs.filter((l) => /v2 had a turn .* no hook call/.test(l)).length, 2, 'each silent stretch is logged once');
});

test('hello with a key counts nothing: no slot, no total, counted false', async () => {
  const r = rig();
  const vibe = { id: 'v3', cli: 'vibe' };
  const answer = await r.guard.handle(vibe, 'run', { event: 'hello', runId: 'run', key: 'root' });
  assert.equal(answer.counted, false);
  const read = r.guard.read(vibe);
  assert.deepEqual([read.alive, read.total, read.live.length, read.pending.length], [0, 0, 0, 0]);
});

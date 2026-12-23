// Sampling loop: pane exit during a round, launch during a round, one log per failed snapshot, sweep apart from the next sample.
// Run with: node test/pane-memory-loop.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaneMemorySampler, createSamplingLoop } from '../src/pane-memory.js';
import { RESOURCE_GUARD_DEFAULTS } from '../src/resource-guard-config.js';

const MIB = 1024 * 1024;
const GIB = 1024 ** 3;
const sess = (id) => ({ id, cli: 'claude', name: id });

function rig({ panes = ['a', 'b'], total = 4 * GIB, rss = 3 * GIB, extra = {} } = {}) {
  let now = 1_000_000;
  const out = { logs: [], timers: [], after: [], sweeps: [], snapshotFails: false, onAfter: null, sweepGate: null };
  const sampler = createPaneMemorySampler({
    ports: { readProcessTree: async () => [], notifyOperator: async () => {}, clock: () => now, log: (m) => out.logs.push(m) },
    settings: () => ({ ...RESOURCE_GUARD_DEFAULTS, memoryTotalBytes: total }),
  });
  out.hosts = new Map(panes.map((id, i) => [id, { id, pty: { pid: 10 + i } }]));
  out.sampler = sampler;
  out.setNow = (n) => { now = n; };
  out.loop = createSamplingLoop({
    ports: {
      readSnapshot: async () => { if (out.snapshotFails) throw new Error('EMFILE'); return 'snap'; },
      sliceTree: async (snap, pid) => [{ pid, ppid: 1, startTime: pid, rssBytes: rss, comm: 'x' }],
      targets: () => [...out.hosts.values()].map((h) => ({ session: sess(h.id), host: h })),
      isCurrent: ({ host }) => out.hosts.get(host.id) === host,
      setTimer: (fn, ms) => { const t = { fn, ms, at: now + ms, live: true, rearm: fn.name === 'round' }; out.timers.push(t); return t; },
      clearTimer: (t) => { t.live = false; },
      intervalMs: () => 30_000,
      clock: () => now,
      log: (m) => out.logs.push(m),
      ...extra,
    },
    sampler,
    afterSample: async (session) => { out.after.push(session.id); if (out.onAfter) await out.onAfter(session.id); },
    sweep: async (session) => { out.sweeps.push(session.id); const gate = out.gates?.[session.id] ?? out.sweepGate; if (gate) await gate; },
  });
  out.live = () => out.timers.filter((t) => t.live);
  out.fire = async () => { const t = out.live().pop(); t.live = false; await t.fn(); };
  return out;
}

test('a pane that exits while another pane\'s step is awaited leaves no entry and no bytes in the total', async () => {
  const r = rig();
  r.onAfter = async (id) => { if (id === 'a') { r.hosts.delete('b'); r.sampler.clear('b'); } };
  r.loop.start();
  await r.fire();
  assert.equal(r.sampler.read('b'), null);
  assert.deepEqual(r.sampler.entries().map((e) => e.id), ['a']);
  assert.equal(r.sampler.total().rssBytes, 3 * GIB);
  assert.equal(r.sampler.total().state, 'ok');
});

test('a pane launched during a round is sampled when that round ends, not one interval later', async () => {
  const r = rig({ panes: ['a'] });
  r.onAfter = async () => { r.loop.start(); };
  r.loop.start();
  await r.fire();
  assert.equal(r.live().at(-1).ms, 0);
});

test('a launch while a round is due within a second does not re-arm the timer', async () => {
  const r = rig();
  r.loop.start();
  const first = r.live()[0];
  r.loop.start();
  r.loop.start();
  assert.ok(first.live, 'the timer due at once stays');
  assert.equal(r.timers.length, 1);
});

test('a failed snapshot logs one line for the round, not one per pane', async () => {
  const r = rig({ panes: ['a', 'b', 'c'] });
  r.snapshotFails = true;
  r.loop.start();
  await r.fire();
  const failures = r.logs.filter((l) => /EMFILE/.test(l));
  assert.equal(failures.length, 1, r.logs.join('\n'));
  assert.equal(r.sampler.read('a').failed, true);
});

test('the sweep of one pane does not hold up the next pane\'s sample; the pane\'s next step waits for its sweep', async () => {
  const r = rig();
  let release;
  r.sweepGate = new Promise((res) => { release = res; });
  r.loop.start();
  await r.fire();
  assert.deepEqual(r.after, ['a', 'b'], 'both panes sampled and decided while the sweeps wait');
  assert.deepEqual(r.sweeps, ['a', 'b']);
  r.after.length = 0;
  const next = r.fire();
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(r.after, [], 'the next step of a pane waits for its running sweep');
  release();
  await next;
  assert.deepEqual(r.after, ['a', 'b']);
  assert.deepEqual(r.sweeps, ['a', 'b', 'a', 'b']);
});

test('a sweep that throws is logged and the loop goes on', async () => {
  const r = rig({ panes: ['a'] });
  r.sweepGate = Promise.reject(new Error('sweep-boom'));
  r.sweepGate.catch(() => {});
  r.loop.start();
  await r.fire();
  await new Promise((res) => setImmediate(res));
  assert.ok(r.logs.some((l) => /sweep-boom/.test(l)));
  assert.equal(r.live().length, 1);
});

test('a launch during a round arms no second timer while it runs; the follow-up round is armed at once when it ends', async () => {
  const r = rig({ panes: ['a'] });
  let release;
  r.onAfter = () => new Promise((res) => { release = res; });
  r.loop.start();
  const first = r.fire();
  await new Promise((res) => setImmediate(res));
  const stray = r.timers[0];
  r.loop.start(); // launch during the round: only flags a follow-up
  assert.equal(r.live().length, 0);
  release();
  await first;
  assert.equal(r.live().length, 1);
  assert.equal(stray.ms, 0);
  assert.equal(r.live()[0].ms, 0, 'the launch is sampled right after the round');
});

test('sweeps that outlast an interval skip their panes\' ticks; the round waits one interval in total; the line is logged once per pane and again after a recovery', async () => {
  const r = rig({ panes: ['a', 'b'] });
  const release = {};
  r.gates = {};
  for (const id of ['a', 'b']) r.gates[id] = new Promise((res) => { release[id] = res; });
  const waitTimers = (from) => r.timers.slice(from).filter((t) => t.ms === 30_000 && !t.rearm);
  const runRound = async () => { // fires a round and expires every wait timer it arms
    const before = r.timers.length;
    let settled = false;
    const round = r.fire().then(() => { settled = true; });
    for (let i = 0; i < 20 && !settled; i++) {
      await new Promise((res) => setImmediate(res));
      waitTimers(before).filter((t) => t.live).forEach((t) => { t.live = false; t.fn(); });
    }
    await round;
    return waitTimers(before).length;
  };
  r.loop.start();
  await r.fire(); // first round: both sweeps start and wait on their gates
  r.after.length = 0;
  const waits = await runRound();
  assert.deepEqual(r.after, [], 'both panes wait on their sweep and are skipped');
  assert.equal(waits, 1, 'one deadline for the round, not one per pane');
  assert.equal(r.logs.filter((l) => /sweep of a runs longer/.test(l)).length, 1);
  release.a(); release.b();
  await r.fire(); // both sweeps ended: both panes decide again
  assert.deepEqual(r.after, ['a', 'b']);
  r.gates.a = new Promise(() => {}); // the new sweep of a never ends
  await r.fire();
  await runRound();
  assert.equal(r.logs.filter((l) => /sweep of a runs longer/.test(l)).length, 2, 'logged again after the recovery');
});

test('the process list failing: logged on the first round, on the third, and once on recovery', async () => {
  const r = rig({ panes: ['a'] });
  r.snapshotFails = true;
  r.loop.start();
  for (let i = 0; i < 5; i++) await r.fire();
  const failing = r.logs.filter((l) => /process list/.test(l));
  assert.equal(failing.length, 2);
  assert.match(failing[1], /limits are not enforced/);
  r.snapshotFails = false;
  await r.fire();
  await r.fire();
  assert.equal(r.logs.filter((l) => /can be read again/.test(l)).length, 1);
});

test('a pane that exits during its own sample is not enforced and leaves no sweep', async () => {
  const r = rig({ panes: ['a'] });
  const hosts = r.hosts;
  r.sampler.sample = ((orig) => async (...a) => { await orig(...a); hosts.delete('a'); })(r.sampler.sample);
  r.loop.start();
  await r.fire();
  assert.deepEqual(r.after, []);
  assert.deepEqual(r.sweeps, []);
});

test('a pane already marked slow whose sweep still runs is skipped at once: no new wait', async () => {
  const r = rig({ panes: ['a'] });
  r.gates = { a: new Promise(() => {}) };
  r.loop.start();
  await r.fire(); // the sweep starts and never ends
  const before = r.timers.length;
  const round = r.fire();
  for (let i = 0; i < 5; i++) { await new Promise((res) => setImmediate(res)); r.timers.slice(before).filter((t) => t.live && !t.rearm).forEach((t) => { t.live = false; t.fn(); }); }
  await round; // marks the pane slow
  const mark = r.timers.length;
  await Promise.race([r.fire(), new Promise((_, rej) => setTimeout(() => rej(new Error('the round waited for the stuck sweep')), 500).unref())]);
  assert.equal(r.timers.slice(mark).filter((t) => !t.rearm).length, 0, 'no wait timer');
});

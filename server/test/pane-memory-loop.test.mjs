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
      setTimer: (fn, ms) => { const t = { fn, ms, at: now + ms, live: true }; out.timers.push(t); return t; },
      clearTimer: (t) => { t.live = false; },
      intervalMs: () => 30_000,
      clock: () => now,
      log: (m) => out.logs.push(m),
      ...extra,
    },
    sampler,
    afterSample: async (session) => { out.after.push(session.id); if (out.onAfter) await out.onAfter(session.id); },
    sweep: async (session) => { out.sweeps.push(session.id); if (out.sweepGate) await out.sweepGate; },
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

test('rounds never overlap: a timer firing while a round runs does not start a second one', async () => {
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

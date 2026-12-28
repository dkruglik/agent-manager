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
    sweep: async (session, _host, abandoned) => { out.sweeps.push(session.id); out.onSweep?.(abandoned); const gate = out.gates?.[session.id] ?? out.sweepGate; if (gate) await gate; },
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
  await untilRoundEnds(r, before, round);
  await round; // marks the pane slow
  const mark = r.timers.length;
  await Promise.race([r.fire(), new Promise((_, rej) => setTimeout(() => rej(new Error('the round waited for the stuck sweep')), 500).unref())]);
  assert.equal(r.timers.slice(mark).filter((t) => !t.rearm).length, 0, 'no wait timer');
});

// Review R6-S1: a sweep that never ends must not switch a pane's limits off silently and for good.
// Fires the round's deadline timers as they appear, until the round has ended (Review R15: a fixed
// number of event-loop hops broke when the loop gained one more await, with no word on why).
async function untilRoundEnds(r, before, round) {
  let ended = false;
  round.then(() => { ended = true; }, () => { ended = true; });
  for (let i = 0; i < 1000 && !ended; i++) {
    await new Promise((res) => setImmediate(res));
    r.timers.slice(before).filter((t) => t.live && !t.rearm).forEach((t) => { t.live = false; t.fn(); });
  }
  assert.ok(ended, 'the round did not end after its deadline timers fired');
}

async function markSlow(r) {
  r.loop.start();
  await r.fire(); // the sweep starts
  const before = r.timers.length;
  const round = r.fire();
  await untilRoundEnds(r, before, round);
  await round; // the round's deadline passed: the pane is marked slow
}
const START = 1_000_000;

test('a sweep that outlasts an interval: one notice, a line per minute with the elapsed time, a line when it ends', async () => {
  const notes = [];
  let end;
  const r = rig({ panes: ['a'], extra: { notifyOperator: async (n) => { notes.push(n); } } });
  r.gates = { a: new Promise((res) => { end = res; }) };
  await markSlow(r);
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /^Memory guard is not enforcing a$/);
  assert.match(notes[0].body, /limits are not enforced until it ends or 5 minutes have passed/);
  r.setNow(START + 61_000);
  await r.fire();
  await r.fire(); // the same minute: no second line
  assert.equal(r.logs.filter((l) => /the sweep of a has run for 61 s; its limits are still not enforced/.test(l)).length, 1, r.logs.join('\n'));
  const ticks = r.after.length;
  end();
  await new Promise((res) => setImmediate(res));
  await r.fire();
  assert.ok(r.logs.some((l) => /the sweep of a has ended after 61 s; its limits are enforced again/.test(l)), r.logs.join('\n'));
  assert.equal(r.after.length, ticks + 1, 'the pane is enforced again');
  assert.equal(notes.length, 1);
});

test('a sweep still running after 5 minutes is abandoned: the pane is enforced again and can sweep again', async () => {
  const r = rig({ panes: ['a'] });
  r.gates = { a: new Promise(() => {}) };
  await markSlow(r);
  const ticks = r.after.length;
  r.setNow(START + 301_000);
  await r.fire();
  assert.ok(r.logs.some((l) => /the sweep of a is abandoned after 301 s; its limits are enforced again/.test(l)), r.logs.join('\n'));
  assert.equal(r.after.length, ticks + 1);
  assert.equal(r.sweeps.length, 2, 'a new sweep started');
});

test('a relaunched pane does not inherit the slow sweep of the launch before it', async () => {
  const r = rig({ panes: ['a'] });
  r.gates = { a: new Promise(() => {}) };
  await markSlow(r);
  const ticks = r.after.length;
  r.hosts.set('a', { id: 'a', pty: { pid: 77 } });
  await r.fire();
  assert.equal(r.after.length, ticks + 1, 'the new launch is enforced');
  assert.ok(r.logs.some((l) => /the sweep of a belongs to an earlier launch and is abandoned/.test(l)), r.logs.join('\n'));
});

// Review R11-S2.
test('an abandoned sweep is told so, and a second slow sweep of the same launch brings no second notice', async () => {
  const notes = [];
  const flags = [];
  const r = rig({ panes: ['a'], extra: { notifyOperator: async (n) => { notes.push(n); } } });
  r.gates = { a: new Promise(() => {}) };
  r.onSweep = (abandoned) => flags.push(abandoned);
  await markSlow(r);
  assert.equal(flags[0](), false);
  r.setNow(START + 301_000);
  await r.fire(); // abandoned; a second sweep starts and hangs too
  assert.equal(flags[0](), true);
  const before = r.timers.length;
  const round = r.fire();
  await untilRoundEnds(r, before, round);
  await round; // slow again
  assert.equal(notes.length, 1, 'one notice per launch');
  assert.equal(r.logs.filter((l) => /runs longer than one interval/.test(l)).length, 2, 'each slow sweep is logged');
});

// One round whose sweep hangs: the round returns when its deadline timer fires.
async function slowRound(r) {
  const before = r.timers.length;
  const round = r.fire();
  await untilRoundEnds(r, before, round);
  await round;
}

// Review R11-S7, R12-S5.
test('an abandoned sweep that ends later changes nothing: the sweep that replaced it is still the pane\'s one', async () => {
  let endFirst;
  const r = rig({ panes: ['a'] });
  const gates = [new Promise((res) => { endFirst = res; }), new Promise(() => {})];
  r.gates = { get a() { return gates[Math.min(r.sweeps.length - 1, 1)]; } };
  await markSlow(r);
  r.setNow(START + 301_000);
  await r.fire(); // the first is abandoned; the second starts and hangs
  assert.equal(r.sweeps.length, 2);
  endFirst();
  await new Promise((res) => setImmediate(res));
  await slowRound(r);
  assert.equal(r.sweeps.length, 2, 'no third sweep while the second runs');
  assert.equal(r.logs.filter((l) => /has ended after/.test(l)).length, 0, r.logs.join('\n'));
});

test('a relaunched pane gets its own slow-sweep notice', async () => {
  const notes = [];
  const r = rig({ panes: ['a'], extra: { notifyOperator: async (n) => { notes.push(n); } } });
  r.gates = { a: new Promise(() => {}) };
  await markSlow(r);
  assert.equal(notes.length, 1);
  r.hosts.set('a', { id: 'a', pty: { pid: 99 } }); // the pane was relaunched: a new host
  r.setNow(START + 301_000);
  await r.fire(); // the old launch's sweep is dropped; the new launch's sweep starts and hangs
  await slowRound(r);
  assert.equal(notes.length, 2, r.logs.join('\n'));
});

// Memory enforcer: stop failures, pane exit during a stage, the sample-before-kill
// guard, start-time reuse checks, texts, and one run against real processes.
// Run with: node test/memory-enforcer-lifecycle.test.mjs  (from server/)
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createMemoryEnforcer, KILL_GRACE_MS } from '../src/memory-enforcer.js';
import { createPaneMemorySampler } from '../src/pane-memory.js';
import { readProcessTree, readStartTime } from '../src/proc-tree.js';
import { RESOURCE_GUARD_DEFAULTS } from '../src/resource-guard-config.js';

const MIB = 1024 * 1024;
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/pane-process-trees.json', import.meta.url), 'utf8'));
const resumed = (mb = {}) => fixtures['claude-resumed'].tree.map((p) => ({ ...p, rssBytes: p.pid in mb ? mb[p.pid] * MIB : p.rssBytes }));
const ROOT = fixtures['claude-resumed'].root;
const BIG = { 316450: 3000 };

function rig({ settings = {}, readStartTime: rst, signalProcess } = {}) {
  let now = 1_000_000;
  const timers = [];
  const out = { signals: [], stops: [], notes: [], logs: [], tree: resumed(BIG), stopThrows: null, settings: { ...RESOURCE_GUARD_DEFAULTS, ...settings } };
  const sampler = createPaneMemorySampler({
    ports: { readProcessTree: async (pid) => (out.treeFor ? out.treeFor(pid) : out.tree), notifyOperator: async (m) => { out.notes.push(m); }, clock: () => now, log: (m) => out.logs.push(m) },
    settings: () => out.settings,
  });
  const enforcerPorts = {
      signalProcess: signalProcess || ((pid, sig) => { out.signals.push([pid, sig]); }),
      stopPane: async (id) => { out.stops.push(id); if (out.stopThrows) throw out.stopThrows; return 'sent'; },
      notifyOperator: async (m) => { out.notes.push(m); },
      readStartTime: rst || (async (pid) => out.tree.find((x) => x.pid === pid)?.startTime ?? null),
      clock: () => now,
      setTimer: (fn, ms) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t; },
      clearTimer: (t) => { if (t) t.live = false; },
      stopEscalateMs: () => 15_000,
      log: (m) => out.logs.push(m),
  };
  const enforcer = createMemoryEnforcer({ ports: enforcerPorts, settings: () => out.settings, sampler });
  out.session = { id: 'a', cli: 'claude', name: 'a' };
  out.host = { pty: { pid: ROOT } };
  out.run = async (host = out.host, startedAt = now) => { await sampler.sample(out.session, host); await out.enforcer.tick(out.session, host, { startedAt }); };
  out.advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.live = false; now = Math.max(now, due.at);
      await due.fn();
      await new Promise((r) => setImmediate(r));
    }
    now = end;
  };
  out.now = () => now;
  out.enforcer = enforcer;
  out.ports = enforcerPorts;
  out.sampler = sampler;
  out.guard = () => out.notes.filter((n) => /Memory guard/.test(n.title));
  return out;
}

test('a stop that throws: no "stopped" notice, one "could not stop" notice, stage 1 does not run again', async () => {
  const r = rig();
  r.stopThrows = new Error('codex-shared-stop-unsupported');
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  const signals = r.signals.length;
  for (let i = 0; i < 4; i++) { await r.advance(1000); await r.run(); }
  assert.equal(r.signals.length, signals, 'no second SIGTERM');
  assert.deepEqual(r.stops, ['a']);
  assert.equal(r.guard().filter((n) => /stopped/.test(n.title)).length, 0);
  assert.equal(r.guard().filter((n) => /could not stop/i.test(n.title)).length, 1);
  assert.ok(r.logs.some((l) => /codex-shared-stop-unsupported/.test(l)));
});

test('a stop that returns while the pane is still there is retried once after the escalation time plus the grace, and no more', async () => {
  const r = rig();
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  assert.deepEqual(r.stops, ['a']);
  await r.advance(5000);
  await r.run();
  assert.deepEqual(r.stops, ['a'], 'too early');
  await r.advance(15_000 + KILL_GRACE_MS);
  await r.run();
  assert.deepEqual(r.stops, ['a', 'a']);
  await r.advance(60_000);
  await r.run();
  assert.deepEqual(r.stops, ['a', 'a'], 'at most once more per launch');
});

test('the stage 2 notice follows the stop and says the pane is still over its limit', async () => {
  const r = rig();
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  assert.match(r.guard()[1].body, /is still over its limit; the pane is stopped/);
});

test('stage 1 with every start-time read failing sends no "cut back" notice and logs each skipped signal with its reason', async () => {
  const r = rig({ readStartTime: async () => { throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }); } });
  await r.run();
  assert.deepEqual(r.signals, []);
  assert.equal(r.guard().length, 0);
  assert.ok(r.logs.some((l) => /316450/.test(l) && /EMFILE/.test(l)));
});

test('a pid whose start time changed is logged as skipped, and the SIGKILL after the grace skips it too', async () => {
  const starts = new Map();
  const r = rig({ readStartTime: async (pid) => starts.get(pid) ?? resumed().find((x) => x.pid === pid)?.startTime ?? null });
  await r.run();
  assert.deepEqual(r.signals.map(([, s]) => s), ['SIGTERM', 'SIGTERM']);
  starts.set(316444, 999_999); // the tool shell's pid is now another process
  await r.advance(KILL_GRACE_MS);
  assert.deepEqual(r.signals.slice(2), [[316450, 'SIGKILL']], 'no SIGKILL to the reused pid');
  assert.ok(r.logs.some((l) => /SIGKILL to 316444 skipped/.test(l)));
});

test('the cut back notice counts only the signals sent and names no children when there are none', async () => {
  const r = rig();
  r.tree = resumed({ 316450: 1 }).filter((p) => p.pid !== 316450);
  r.tree.find((p) => p.pid === 316444).rssBytes = 3000 * MIB;
  await r.run();
  assert.equal(r.guard().length, 1);
  assert.doesNotMatch(r.guard()[0].body, /its 0 children/);
});

test('a pane that exits inside the grace: clear() cancels the SIGKILL', async () => {
  const r = rig();
  await r.run();
  r.enforcer.clear('a');
  await r.advance(KILL_GRACE_MS * 2);
  assert.ok(!r.signals.some(([, s]) => s === 'SIGKILL'));
});

test('a pane relaunched under the same id starts at stage 1 again and is not stopped by the old stage', async () => {
  const r = rig();
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  const before = r.signals.length;
  await r.run({ pty: { pid: ROOT } });
  assert.deepEqual(r.stops, []);
  assert.ok(r.signals.length > before, 'stage 1 again for the new host');
});

test('a sample read before the SIGKILL landed does not stop the pane', async () => {
  const r = rig();
  await r.run();
  const startedAt = r.now();
  await r.advance(KILL_GRACE_MS);
  await r.run(r.host, startedAt);
  assert.deepEqual(r.stops, []);
  await r.advance(1000);
  await r.run();
  assert.deepEqual(r.stops, ['a']);
});

test('a stop that throws twice: the pane is given up, leaves that phase once it is below the limit, and a regrowth is guarded again', async () => {
  const r = rig();
  r.stopThrows = new Error('codex-shared-stop-unsupported');
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  await r.advance(15_000 + KILL_GRACE_MS + 1000);
  await r.run();
  await r.advance(15_000 + KILL_GRACE_MS + 1000);
  await r.run(); // the first sample after the second stop's wait: the give-up
  assert.deepEqual(r.stops, ['a', 'a']);
  assert.equal(r.logs.filter((l) => /giving up|gave up/i.test(l)).length, 1, 'the give-up is logged once');
  r.tree = resumed({ 316450: 100 });
  await r.run();
  await r.run();
  r.tree = resumed(BIG);
  const before = r.signals.length;
  await r.run();
  assert.ok(r.signals.length > before, 'stage 1 runs again after the regrowth');
  assert.equal(r.logs.filter((l) => /giving up|gave up/i.test(l)).length, 1);
});

test('a pane whose stop tries are used up is not the total target: another pane over its soft limit is', async () => {
  const OFF = 1_000_000;
  const shift = (tree) => tree.map((p) => ({ ...p, pid: p.pid + OFF, ppid: p.ppid + OFF }));
  const treeB = shift(resumed({ 316450: 600 }));
  const r = rig({
    settings: { memorySoftBytes: 500 * MIB, memoryTotalBytes: 3500 * MIB },
    readStartTime: async (pid) => (pid >= OFF ? treeB : resumed(BIG)).find((x) => x.pid === pid)?.startTime ?? null,
  });
  r.treeFor = (pid) => (pid >= OFF ? treeB : r.tree);
  r.stopThrows = new Error('nope');
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  await r.advance(15_000 + KILL_GRACE_MS + 1000);
  await r.run();
  await r.advance(15_000 + KILL_GRACE_MS + 1000);
  await r.run(); // gives up
  assert.equal(r.stops.length, 2);
  const b = { id: 'b', cli: 'claude', name: 'b' };
  const hostB = { pty: { pid: ROOT + OFF } };
  await r.sampler.sample(b, hostB);
  await r.run();
  const before = r.signals.length;
  await r.enforcer.tick(b, hostB, { startedAt: r.now() });
  assert.ok(r.signals.slice(before).some(([pid]) => pid > OFF), 'the other pane becomes the total target');
});

test('one "stopped" notice and one SIGKILL sweep timer per stage, also across the retry', async () => {
  const r = rig();
  const sweeps = [];
  r.enforcer = createMemoryEnforcer({
    ports: { ...r.ports, stopPane: async (id) => { r.stops.push(id); return r.kill; }, setTimer: (fn, ms) => { sweeps.push(ms); return r.ports.setTimer(fn, ms); } },
    settings: () => r.settings, sampler: r.sampler,
  });
  r.kill = 'sent';
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  sweeps.length = 0;
  await r.run();
  await r.advance(15_000 + KILL_GRACE_MS + 1000);
  await r.run();
  assert.equal(r.stops.length, 2);
  assert.equal(r.guard().filter((n) => /stopped/.test(n.title)).length, 1);
  assert.equal(sweeps.length, 1);
});

test('a stop that sent no kill sends no "stopped" notice and arms no sweep', async () => {
  const r = rig();
  const sweeps = [];
  r.enforcer = createMemoryEnforcer({
    ports: { ...r.ports, stopPane: async (id) => { r.stops.push(id); return false; }, setTimer: (fn, ms) => { sweeps.push(ms); return r.ports.setTimer(fn, ms); } },
    settings: () => r.settings, sampler: r.sampler,
  });
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  sweeps.length = 0;
  await r.run();
  assert.deepEqual(r.stops, ['a']);
  assert.equal(r.guard().filter((n) => /stopped/.test(n.title)).length, 0);
  assert.equal(sweeps.length, 0);
});

test('the cut back notice counts the children whose signal was sent: 1 of 2 sent names no children', async () => {
  const starts = new Map();
  const r = rig({ readStartTime: async (pid) => starts.get(pid) ?? resumed().find((x) => x.pid === pid)?.startTime ?? null });
  starts.set(316444, 999_999); // one of the two victims is another process now
  await r.run();
  assert.deepEqual(r.signals, [[316450, 'SIGTERM']]);
  assert.equal(r.guard().length, 1);
  assert.doesNotMatch(r.guard()[0].body, /children/);
});

test('stage 1 that sends no signal is followed by the pane stop with "is still over its limit"', async () => {
  const r = rig({ readStartTime: async () => null });
  await r.run();
  assert.deepEqual(r.signals, []);
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  assert.deepEqual(r.stops, ['a']);
  assert.match(r.guard()[0].body, /is still over its limit; the pane is stopped/);
});

// --- real processes the test starts itself ---
const children = [];
after(() => { for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch {} } });
const startTree = () => {
  const c = spawn('sh', ['-c', 'sh -c "sleep 60 & wait" & wait'], { stdio: 'ignore', detached: true });
  children.push(c);
  return c;
};
const waitFor = async (cond) => { for (let i = 0; i < 100; i++) { if (await cond()) return true; await new Promise((res) => setTimeout(res, 50)); } return false; };

test('with the real kill and the real start-time reader the heaviest unprotected child is terminated', async () => {
  const child = startTree();
  assert.ok(await waitFor(async () => (await readProcessTree(child.pid)).length >= 3), 'tree is up');
  const tree = await readProcessTree(child.pid);
  const sleepPid = tree.find((p) => p.comm === 'sleep').pid;
  const settings = { ...RESOURCE_GUARD_DEFAULTS, memorySoftBytes: 1, memoryHardBytes: 2 };
  const sampler = createPaneMemorySampler({ ports: { readProcessTree, notifyOperator: async () => {}, clock: Date.now, log: () => {} }, settings: () => settings });
  const stops = [];
  const sent = [];
  const enforcer = createMemoryEnforcer({
    ports: {
      signalProcess: (pid, signal) => { sent.push(pid); process.kill(pid, signal); },
      stopPane: async (id) => { stops.push(id); return 'sent'; },
      notifyOperator: async () => {}, readStartTime, clock: Date.now,
      setTimer: () => ({}), clearTimer: () => {}, stopEscalateMs: () => 15_000, log: () => {},
    },
    settings: () => settings,
    sampler,
  });
  const session = { id: 'real', cli: 'claude', name: 'real' };
  const host = { pty: { pid: child.pid } };
  await sampler.sample(session, host);
  await enforcer.tick(session, host);
  assert.ok(await waitFor(async () => (await readStartTime(sleepPid)) === null), 'the sleep was terminated');
  assert.deepEqual(sent, [sleepPid], 'only the heaviest unprotected child was signalled');
  assert.deepEqual(stops, []);
});

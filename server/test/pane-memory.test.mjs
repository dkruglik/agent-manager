// Per-pane memory sampler: tree sum, peak, soft-limit state, total across panes.
// Run with: node test/pane-memory.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createPaneMemorySampler, createSamplingLoop, PANE_STATE, TOTAL_STATE } from '../src/pane-memory.js';
import { readProcessTree } from '../src/proc-tree.js';
import { isAgentCli, cliById, CLIS } from '../src/config.js';
import { RESOURCE_GUARD_DEFAULTS, effectiveResourceGuard } from '../src/resource-guard-config.js';

const MIB = 1024 * 1024;
const GIB = 1024 ** 3;
const rec = (pid, ppid, mib, comm = 'x') => ({ pid, ppid, startTime: pid, rssBytes: mib * MIB, comm });

function rig({ trees = {}, settings = {} } = {}) {
  let now = 1_000_000;
  const notes = [];
  const logs = [];
  const sampler = createPaneMemorySampler({
    ports: {
      readProcessTree: async (pid) => { const t = trees[pid]; if (t instanceof Error) throw t; return t; },
      notifyOperator: async (m) => { notes.push(m); },
      clock: () => now,
      log: (m) => logs.push(m),
    },
    settings: () => ({ ...RESOURCE_GUARD_DEFAULTS, ...settings }),
  });
  return { sampler, notes, logs, trees, advance: (ms) => { now += ms; } };
}
const sess = (id, cli = 'claude') => ({ id, cli, name: id });
const host = (pid) => ({ pty: { pid } });

test('the sample is the sum of the whole tree, grandchildren included', async () => {
  const r = rig({ trees: { 10: [rec(10, 1, 100), rec(11, 10, 200), rec(12, 11, 300)] } });
  await r.sampler.sample(sess('a'), host(10));
  const m = r.sampler.read('a');
  assert.equal(m.rssBytes, 600 * MIB);
  assert.equal(m.state, 'ok');
  assert.equal(m.sampledAt, 1_000_000);
});

test('the peak keeps the highest sample of the launch and resets on a new launch', async () => {
  const r = rig({ trees: { 10: [rec(10, 1, 500)] } });
  const h = host(10);
  await r.sampler.sample(sess('a'), h);
  r.trees[10] = [rec(10, 1, 900)];
  await r.sampler.sample(sess('a'), h);
  r.trees[10] = [rec(10, 1, 300)];
  await r.sampler.sample(sess('a'), h);
  assert.equal(r.sampler.read('a').rssBytes, 300 * MIB);
  assert.equal(r.sampler.read('a').peakBytes, 900 * MIB);
  await r.sampler.sample(sess('a'), host(10)); // a new host object is a new launch
  assert.equal(r.sampler.read('a').peakBytes, 300 * MIB);
});

test('a tree at the soft limit marks the pane over budget and notifies once', async () => {
  const soft = RESOURCE_GUARD_DEFAULTS.memorySoftBytes;
  const r = rig({ trees: { 10: [{ ...rec(10, 1, 0), rssBytes: soft }] } });
  const h = host(10);
  await r.sampler.sample(sess('a'), h);
  assert.equal(r.sampler.read('a').state, 'over-soft');
  assert.equal(r.notes.length, 1);
  await r.sampler.sample(sess('a'), h);
  assert.equal(r.notes.length, 1);
  assert.ok(r.logs.some((l) => /a/.test(l)));
});

test('a second crossing in the same launch does not notify again; a new launch notifies again', async () => {
  const soft = RESOURCE_GUARD_DEFAULTS.memorySoftBytes;
  const big = [{ ...rec(10, 1, 0), rssBytes: soft + 1 }];
  const r = rig({ trees: { 10: big } });
  const h = host(10);
  await r.sampler.sample(sess('a'), h);
  r.trees[10] = [rec(10, 1, 10)];
  await r.sampler.sample(sess('a'), h);
  assert.equal(r.sampler.read('a').state, 'ok');
  r.trees[10] = big;
  await r.sampler.sample(sess('a'), h);
  assert.equal(r.sampler.read('a').state, 'over-soft');
  assert.equal(r.notes.length, 1);
  await r.sampler.sample(sess('a'), host(10));
  assert.equal(r.notes.length, 2);
});

test('a process that disappears during the walk is skipped', async () => {
  // The real reader omits a pid whose files vanished; the sampler adds what it is given.
  const r = rig({ trees: { 10: [rec(10, 1, 100), rec(12, 11, 50)] } });
  await r.sampler.sample(sess('a'), host(10));
  assert.equal(r.sampler.read('a').rssBytes, 150 * MIB);
  assert.equal(r.logs.length, 0);
});

test('a walk that fails keeps the last value and reports no new state', async () => {
  const soft = RESOURCE_GUARD_DEFAULTS.memorySoftBytes;
  const r = rig({ trees: { 10: [rec(10, 1, 100)] } });
  const h = host(10);
  await r.sampler.sample(sess('a'), h);
  r.trees[10] = new Error('EIO');
  await r.sampler.sample(sess('a'), h);
  await r.sampler.sample(sess('a'), h);
  const m = r.sampler.read('a');
  assert.equal(m.rssBytes, 100 * MIB);
  assert.equal(m.state, 'ok');
  assert.equal(m.failed, true);
  assert.equal(r.logs.filter((l) => /EIO/.test(l)).length, 1, 'logged once per pane');
  assert.equal(r.notes.length, 0);
  r.trees[10] = [{ ...rec(10, 1, 0), rssBytes: soft }];
  await r.sampler.sample(sess('a'), h);
  assert.equal(r.sampler.read('a').failed, false);
});

test('a session with no local PTY host is not sampled', async () => {
  const r = rig({ trees: { 10: [rec(10, 1, 100)] } });
  await r.sampler.sample(sess('a'), null);
  await r.sampler.sample(sess('b'), { pty: null });
  assert.equal(r.sampler.read('a'), null);
  assert.equal(r.sampler.read('b'), null);
  assert.equal(r.sampler.total().rssBytes, 0);
});

test('the total is the sum over all panes, shell panes included, and turns over-total at the total limit', async () => {
  const total = RESOURCE_GUARD_DEFAULTS.memoryTotalBytes;
  const r = rig({ trees: { 10: [{ ...rec(10, 1, 0), rssBytes: total - 100 * MIB }], 20: [rec(20, 1, 50)] } });
  await r.sampler.sample(sess('a'), host(10));
  await r.sampler.sample(sess('sh', 'shell'), host(20));
  assert.deepEqual(r.sampler.total(), { rssBytes: total - 50 * MIB, state: 'ok' });
  r.trees[20] = [rec(20, 1, 100)];
  await r.sampler.sample(sess('sh', 'shell'), host(20));
  assert.deepEqual(r.sampler.total(), { rssBytes: total, state: 'over-total' });
  r.sampler.clear('sh');
  assert.equal(r.sampler.total().state, 'ok');
});

test('crossing the total notifies once, a second crossing within 10 minutes does not notify, and one after 10 minutes does', async () => {
  const total = RESOURCE_GUARD_DEFAULTS.memoryTotalBytes;
  const over = [{ ...rec(10, 1, 0), rssBytes: total }];
  const under = [rec(10, 1, 10)];
  const r = rig({ trees: { 10: over }, settings: { memorySoftBytes: 2 * total } });
  const h = host(10);
  const cross = async (tree) => { r.trees[10] = tree; await r.sampler.sample(sess('a'), h); };
  await cross(over);
  assert.equal(r.notes.length, 1);
  await cross(over);
  assert.equal(r.notes.length, 1, 'staying over does not repeat');
  await cross(under);
  r.advance(5 * 60_000);
  await cross(over);
  assert.equal(r.notes.length, 1, 'within 10 minutes');
  await cross(under);
  r.advance(6 * 60_000);
  await cross(over);
  assert.equal(r.notes.length, 2, 'after 10 minutes');
});

test('the real /proc reader sums a child the test starts itself', async () => {
  const child = spawn('sh', ['-c', 'sleep 30 & wait'], { stdio: 'ignore' });
  try {
    await new Promise((res) => setTimeout(res, 300));
    const tree = await readProcessTree(child.pid);
    assert.ok(tree.length >= 2, 'the shell and its sleep');
    const root = tree.find((p) => p.pid === child.pid);
    assert.ok(root && root.rssBytes > 0 && root.startTime > 0 && root.comm);
    assert.ok(tree.some((p) => p.ppid === child.pid));
    assert.deepEqual(await readProcessTree(2 ** 22 + 12345), []);
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    child.kill('SIGKILL');
  }
});

test('isAgentCli is false for shell, files and trace and true for the agent CLIs, as before the move', () => {
  for (const c of ['shell', 'files', 'trace']) assert.equal(isAgentCli(c), false, c);
  for (const c of ['claude', 'codex', 'vibe', 'cursor', 'fx', 'opencode', 'remote']) assert.equal(isAgentCli(c), true, c);
});

test('claude and vibe carry processNames; fx carries none', () => {
  assert.deepEqual(cliById('claude').processNames, ['claude']);
  assert.deepEqual(cliById('vibe').processNames, ['vibe-rs', 'vibe-app-server', 'vibe-background']);
  assert.deepEqual(cliById('codex').processNames, ['codex*']);
  assert.deepEqual(cliById('cursor').processNames, ['cursor-agent']);
  assert.equal(cliById('fx').processNames, undefined);
  assert.ok(CLIS.length > 0);
});

test('a per-agent override reaches the sampler through the settings function', async () => {
  const soft = 300 * MIB;
  const { sampler, notes } = (() => {
    const notes = [];
    const sampler = createPaneMemorySampler({
      ports: { readProcessTree: async () => [rec(10, 1, 400)], notifyOperator: async (m) => notes.push(m), clock: () => 1, log() {} },
      settings: (s) => effectiveResourceGuard(RESOURCE_GUARD_DEFAULTS, s?.resourceGuard),
    });
    return { sampler, notes };
  })();
  await sampler.sample({ ...sess('a'), resourceGuard: { memorySoftBytes: soft } }, host(10));
  assert.equal(sampler.read('a').state, 'over-soft');
  assert.equal(notes.length, 1);
});

test('a second outage of the same pane is logged again once a good sample came between', async () => {
  const r = rig({ trees: { 10: [rec(10, 1, 100)] } });
  const h = host(10);
  await r.sampler.sample(sess('a'), h);
  r.trees[10] = new Error('EIO one');
  await r.sampler.sample(sess('a'), h);
  r.trees[10] = [rec(10, 1, 100)];
  await r.sampler.sample(sess('a'), h);
  r.trees[10] = new Error('EIO two');
  await r.sampler.sample(sess('a'), h);
  assert.equal(r.logs.filter((l) => /EIO/.test(l)).length, 2);
});

test('a pane whose sample failed 3 times in a row is left out of the total, logged once, and counts again when it samples', async () => {
  const r = rig({ trees: { 10: [rec(10, 1, 100)], 20: [rec(20, 1, 50)] } });
  const ha = host(10);
  const hb = host(20);
  await r.sampler.sample(sess('a'), ha);
  await r.sampler.sample(sess('b'), hb);
  r.trees[10] = new Error('EIO');
  for (let i = 0; i < 2; i++) await r.sampler.sample(sess('a'), ha);
  assert.equal(r.sampler.total().rssBytes, 150 * MIB, 'two failures: the old figure still counts');
  await r.sampler.sample(sess('a'), ha);
  await r.sampler.sample(sess('a'), ha);
  assert.equal(r.sampler.total().rssBytes, 50 * MIB);
  assert.equal(r.logs.filter((l) => /left out of the total/.test(l)).length, 1);
  assert.equal(r.sampler.read('a').failed, true, 'read() keeps reporting failed');
  r.trees[10] = [rec(10, 1, 100)];
  await r.sampler.sample(sess('a'), ha);
  assert.equal(r.sampler.total().rssBytes, 150 * MIB);
});

test('the total notification says new subagents are refused only while the guard is enabled', async () => {
  const total = RESOURCE_GUARD_DEFAULTS.memoryTotalBytes;
  const over = { 10: [{ ...rec(10, 1, 0), rssBytes: total }] };
  const on = rig({ trees: over });
  await on.sampler.sample(sess('a'), host(10));
  const hostNote = (x) => x.notes.filter((n) => /Host memory/.test(n.title));
  assert.match(hostNote(on)[0].body, /New subagents are refused\./);
  const off = rig({ trees: over, settings: { enabled: false } });
  await off.sampler.sample(sess('a'), host(10));
  assert.equal(hostNote(off).length, 1);
  assert.doesNotMatch(hostNote(off)[0].body, /refused/);
});

test('the state constants are frozen and hold the strings the readers use', () => {
  assert.ok(Object.isFrozen(PANE_STATE) && Object.isFrozen(TOTAL_STATE));
  assert.deepEqual([PANE_STATE.OK, PANE_STATE.OVER_SOFT, PANE_STATE.OVER_HARD, TOTAL_STATE.OVER], ['ok', 'over-soft', 'over-hard', 'over-total']);
});

// --- one shared timer, one snapshot per round ---
function loopRig({ panes = ['a', 'b', 'c'], interval = () => 5000 } = {}) {
  const out = { unrefs: 0, reads: 0, slices: [], after: [], logs: [], timers: [], trees: {}, interval };
  const sampler = createPaneMemorySampler({
    ports: { readProcessTree: async () => [], notifyOperator: async () => {}, clock: () => 1, log: (m) => out.logs.push(m) },
    settings: () => RESOURCE_GUARD_DEFAULTS,
  });
  const targets = panes.map((id, i) => ({ session: sess(id), host: host(10 + i) }));
  panes.forEach((id, i) => { out.trees[10 + i] = [rec(10 + i, 1, 10 * (i + 1))]; });
  out.loop = createSamplingLoop({
    ports: {
      readSnapshot: async () => { out.reads++; if (out.snapshotFails) throw new Error('EMFILE'); return 'snap'; },
      sliceTree: async (snap, pid) => { out.slices.push(pid); const t = out.trees[pid]; if (t instanceof Error) throw t; return t; },
      targets: () => (out.noTargets ? [] : targets),
      setTimer: (fn, ms) => { const t = { fn, ms, live: true, unref() { out.unrefs++; } }; out.timers.push(t); return t; },
      clearTimer: (t) => { t.live = false; },
      intervalMs: () => out.interval(),
      log: (m) => out.logs.push(m),
    },
    sampler,
    afterSample: async (session) => { out.after.push(session.id); if (out.afterThrows === session.id) throw new Error('boom'); },
  });
  out.sampler = sampler;
  out.fire = async () => { const t = out.timers.filter((x) => x.live).pop(); t.live = false; await t.fn(); };
  return out;
}

test('one round reads one snapshot, slices it per pane, and re-arms one timer with the interval read now', async () => {
  let secs = 5;
  const r = loopRig({ interval: () => secs * 1000 });
  r.loop.start();
  r.loop.start();
  assert.equal(r.timers.filter((t) => t.live).length, 1, 'one shared timer however many panes start it');
  await r.fire();
  assert.equal(r.reads, 1);
  assert.deepEqual(r.slices, [10, 11, 12]);
  assert.deepEqual(r.after, ['a', 'b', 'c']);
  assert.equal(r.sampler.read('c').rssBytes, 30 * MIB);
  assert.equal(r.timers.filter((t) => t.live).at(-1).ms, 5000);
  secs = 2;
  await r.fire();
  assert.equal(r.timers.filter((t) => t.live).at(-1).ms, 2000, 'the interval is read every round');
  assert.equal(r.reads, 2);
});

test('a fault in one pane\'s sample or hook does not stop the others, and the timer is re-armed', async () => {
  const r = loopRig();
  r.trees[10] = new Error('EIO');
  r.afterThrows = 'b';
  r.loop.start();
  await r.fire();
  assert.deepEqual(r.after, ['a', 'b', 'c']);
  assert.equal(r.sampler.read('c').rssBytes, 30 * MIB);
  assert.ok(r.logs.some((l) => /sample of b failed: boom/.test(l)));
  assert.equal(r.timers.filter((t) => t.live).length, 1);
});

test('a snapshot that cannot be read marks every pane failed, runs the hooks, and re-arms the timer', async () => {
  const r = loopRig();
  r.loop.start();
  await r.fire();
  r.snapshotFails = true;
  await r.fire();
  assert.equal(r.sampler.read('a').failed, true);
  assert.equal(r.sampler.read('b').failed, true);
  assert.equal(r.timers.filter((t) => t.live).length, 1);
});

test('with no pane running no snapshot is read, and the timer is still re-armed', async () => {
  const r = loopRig();
  r.noTargets = true;
  r.loop.start();
  await r.fire();
  assert.equal(r.reads, 0);
  assert.equal(r.timers.filter((t) => t.live).length, 1);
});

test('every timer the loop arms is unref\'d, and stop() clears it', async () => {
  const r = loopRig();
  r.loop.start();
  await r.fire();
  assert.equal(r.unrefs, 2);
  r.loop.stop();
  assert.ok(r.timers.every((t) => !t.live));
});

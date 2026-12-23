// Hard limit and total limit: protected set, stage 1 and stage 2, target choice.
// Every port is fake; no real process is signalled. Run with: node test/memory-enforcer.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMemoryEnforcer } from '../src/memory-enforcer.js';
import { protectedPids, heaviestSubtree } from '../src/protected-set.js';
import { createPaneMemorySampler } from '../src/pane-memory.js';
import { RESOURCE_GUARD_DEFAULTS } from '../src/resource-guard-config.js';
import { cliById } from '../src/config.js';

const MIB = 1024 * 1024;
const GIB = 1024 ** 3;
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/pane-process-trees.json', import.meta.url), 'utf8'));
const names = (cli) => cliById(cli).processNames;

// A recorded or written tree, pids shifted by `offset`, rss and command name replaced per original pid.
function shape(name, { offset = 0, mb = {}, comm = {} } = {}) {
  const f = fixtures[name];
  const pids = new Set(f.tree.map((p) => p.pid));
  const tree = f.tree.map((p) => ({
    ...p,
    pid: p.pid + offset,
    ppid: pids.has(p.ppid) ? p.ppid + offset : p.ppid,
    rssBytes: p.pid in mb ? mb[p.pid] * MIB : p.rssBytes,
    comm: comm[p.pid] || p.comm,
  }));
  return { root: f.root + offset, tree };
}
const pidsOf = (list) => list.map(([pid]) => pid);

function rig({ settings = {}, perSession = {} } = {}) {
  let now = 1_000_000;
  const cfg = { ...RESOURCE_GUARD_DEFAULTS, ...settings };
  const timers = [];
  const out = { signals: [], stops: [], notes: [], logs: [], trees: {}, dead: new Set(), starts: new Map(), stopThrows: null, settings: cfg };
  const settingsFor = (s) => ({ ...cfg, ...(s ? perSession[s.id] : {}) });
  const sampler = createPaneMemorySampler({
    ports: {
      readProcessTree: async (pid) => { const t = out.trees[pid]; if (t instanceof Error) throw t; return t.filter((p) => !out.dead.has(p.pid)); },
      notifyOperator: async (m) => { out.notes.push(m); },
      clock: () => now,
      log: (m) => out.logs.push(m),
    },
    settings: settingsFor,
  });
  const enforcer = createMemoryEnforcer({
    ports: {
      signalProcess: (pid, sig) => { out.signals.push([pid, sig]); },
      stopPane: async (id) => { out.stops.push(id); if (out.stopThrows) throw out.stopThrows; },
      notifyOperator: async (m) => { out.notes.push(m); },
      readStartTime: async (pid) => {
        if (out.dead.has(pid)) return null;
        if (out.starts.has(pid)) return out.starts.get(pid);
        for (const t of Object.values(out.trees)) { const p = Array.isArray(t) && t.find((x) => x.pid === pid); if (p) return p.startTime; }
        return null;
      },
      clock: () => now,
      setTimer: (fn, ms) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t; },
      clearTimer: (t) => { if (t) t.live = false; },
      stopEscalateMs: () => 15_000,
      log: (m) => out.logs.push(m),
    },
    settings: settingsFor,
    sampler,
  });
  const settle = () => new Promise((r) => setImmediate(r));
  out.pane = (id, cli, sh) => {
    out.trees[sh.root] = sh.tree;
    return { session: { id, cli, name: id }, host: { pty: { pid: sh.root } } };
  };
  out.run = async (...panes) => {
    const startedAt = now;
    for (const p of panes) await sampler.sample(p.session, p.host);
    for (const p of panes) await enforcer.tick(p.session, p.host, { startedAt });
  };
  out.advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.live = false;
      now = Math.max(now, due.at);
      await due.fn();
      await settle();
    }
    now = end;
  };
  out.set = (root, tree) => { out.trees[root] = tree; };
  out.sampler = sampler;
  out.enforcer = enforcer;
  out.guardNotes = () => out.notes.filter((n) => /Memory guard/.test(n.title));
  return out;
}

test('over the hard limit the heaviest unprotected descendant and its descendants get SIGTERM, children first', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316444: 100, 316450: 3000 } }));
  await r.run(p);
  assert.deepEqual(r.signals, [[316450, 'SIGTERM'], [316444, 'SIGTERM']]);
  assert.equal(r.guardNotes().length, 1);
  await r.run(p);
  assert.equal(r.guardNotes().length, 1, 'stage 1 notifies once per launch');
});

test('a Claude pane is protected by its command name before any breadcrumb, and by exactAgentPid after', () => {
  const resumed = shape('claude-resumed');
  const before = protectedPids(resumed.tree, resumed.root, names('claude'), null);
  assert.deepEqual([...before].sort(), [22917, 22920]);
  const renamed = shape('claude-resumed', { comm: { 22920: 'MainThread' } });
  const noName = protectedPids(renamed.tree, renamed.root, names('claude'), null);
  assert.ok(!noName.has(316444) && noName.has(22920), 'rule 5 protects the root children when nothing matches');
  const exact = protectedPids(renamed.tree, renamed.root, names('claude'), 22920);
  assert.deepEqual([...exact].sort(), [22917, 22920]);
  assert.ok(!exact.has(316444));
});

test('the Vibe app server under vibe-rs and its vibe-background helper are never chosen', () => {
  for (const name of ['vibe-first-launch', 'vibe-resumed']) {
    const s = shape(name, { mb: { 102: 900, 202: 900, 203: 900, 100: 900, 201: 900 } });
    const prot = protectedPids(s.tree, s.root, names('vibe'), null);
    const named = s.tree.filter((p) => names('vibe').includes(p.comm)).map((p) => p.pid);
    assert.equal(named.length, 3, name);
    for (const pid of named) assert.ok(prot.has(pid), `${name}: ${pid} protected`);
    const choice = heaviestSubtree(s.tree, prot, s.root);
    assert.ok(choice && !named.includes(choice.pid));
    assert.ok(choice.members.every((m) => !prot.has(m.pid)));
  }
});

test("in every recorded shape the CLI's own processes and the processes between them and the root are never chosen", () => {
  const cases = { 'claude-first-launch': 'claude', 'claude-resumed': 'claude', 'vibe-first-launch': 'vibe', 'vibe-resumed': 'vibe', 'codex-node-launcher': 'codex', 'codex-bash-node': 'codex' };
  for (const [name, cli] of Object.entries(cases)) {
    const s = shape(name);
    const prot = protectedPids(s.tree, s.root, names(cli), null);
    const byPid = new Map(s.tree.map((p) => [p.pid, p]));
    const cliProcs = s.tree.filter((p) => names(cli).some((n) => (n.endsWith('*') ? p.comm.startsWith(n.slice(0, -1)) : p.comm === n)));
    assert.ok(cliProcs.length > 0, name);
    for (const p of cliProcs) for (let q = p; q; q = byPid.get(q.ppid)) assert.ok(prot.has(q.pid), `${name}: ${q.pid} (${q.comm}) protected`);
    const choice = heaviestSubtree(s.tree, prot, s.root);
    if (choice) assert.ok(!prot.has(choice.pid), name);
  }
});

test('a Codex native binary under a node launcher, with or without bash above it, is never chosen', () => {
  for (const name of ['codex-node-launcher', 'codex-bash-node']) {
    const s = shape(name, { mb: { 301: 3000, 402: 3000 } });
    const prot = protectedPids(s.tree, s.root, names('codex'), null);
    const native = s.tree.find((p) => p.comm === 'codex-linux-x64');
    assert.ok(prot.has(native.pid) && prot.has(native.ppid));
    const choice = heaviestSubtree(s.tree, prot, s.root);
    assert.ok(choice && choice.pid !== native.pid);
    assert.equal(choice.members.some((m) => m.pid === native.pid), false);
  }
});

test('a nested CLI under a tool shell is not protected and can be chosen', () => {
  const s = shape('claude-resumed', { comm: { 316450: 'claude' }, mb: { 316450: 3000 } });
  const prot = protectedPids(s.tree, s.root, names('claude'), null);
  assert.ok(!prot.has(316450) && !prot.has(316444));
  const choice = heaviestSubtree(s.tree, prot, s.root);
  assert.equal(choice.pid, 316444);
  assert.ok(choice.members.some((m) => m.pid === 316450));
});

test("with no process matching the CLI's names and no exactAgentPid, every direct child of the root is protected", () => {
  const tree = [
    { pid: 10, ppid: 1, startTime: 1, rssBytes: MIB, comm: 'bash' },
    { pid: 11, ppid: 10, startTime: 2, rssBytes: MIB, comm: 'node' },
    { pid: 12, ppid: 10, startTime: 3, rssBytes: MIB, comm: 'MainThread' },
    { pid: 13, ppid: 11, startTime: 4, rssBytes: 500 * MIB, comm: 'tsc' },
  ];
  const prot = protectedPids(tree, 10, names('claude'), null);
  assert.deepEqual([...prot].sort(), [10, 11, 12]);
  assert.equal(heaviestSubtree(tree, prot, 10).pid, 13);
});

test('a first-launch Claude pane (the root is claude) with a heavy direct child: that child is chosen, as in the resumed shape', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-first-launch', { mb: { 317579: 100, 317581: 3000 } }));
  await r.run(p);
  assert.deepEqual(r.signals, [[317581, 'SIGTERM'], [317579, 'SIGTERM']]);
  assert.ok(!pidsOf(r.signals).includes(1780));
});

test('a chosen subtree that contains a nested process named like the CLI is signalled whole', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-resumed', { comm: { 316450: 'claude' }, mb: { 316450: 3000 } }));
  await r.run(p);
  assert.deepEqual(r.signals, [[316450, 'SIGTERM'], [316444, 'SIGTERM']]);
});

test('a CLI without processNames is never a target', async () => {
  const r = rig();
  assert.equal(cliById('fx').processNames, undefined);
  const p = r.pane('a', 'fx', shape('claude-resumed', { mb: { 316444: 100, 316450: 3000 } }));
  await r.run(p);
  await r.advance(60_000);
  await r.run(p);
  assert.deepEqual(r.signals, []);
  assert.deepEqual(r.stops, []);
});

test('a process still alive after the grace gets SIGKILL', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  r.dead.add(316450); // the worker exits on SIGTERM, the tool shell stays
  await r.advance(5000);
  assert.deepEqual(r.signals, [[316450, 'SIGTERM'], [316444, 'SIGTERM'], [316444, 'SIGKILL']]);
});

test('with a 2 s interval the samples inside the grace neither clear the stage nor stop the pane', async () => {
  const r = rig({ settings: { sampleIntervalSecs: 2 } });
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  await r.advance(2000);
  await r.run(p);
  await r.advance(2000);
  await r.run(p);
  assert.deepEqual(r.stops, []);
  assert.equal(r.signals.length, 2, 'no second stage 1');
  await r.advance(1000); // the grace timer fires
  await r.advance(1000);
  await r.run(p);
  assert.deepEqual(r.stops, ['a']);
});

test('the guard disabled inside the grace: no SIGKILL is sent', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  r.settings.enabled = false;
  await r.advance(5000);
  assert.deepEqual(r.signals.map(([, s]) => s), ['SIGTERM', 'SIGTERM']);
});

test('still a target on the next sample stops the pane and notifies the operator', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  await r.advance(5000);
  await r.advance(1000);
  await r.run(p);
  assert.deepEqual(r.stops, ['a']);
  assert.equal(r.guardNotes().length, 2);
  assert.match(r.guardNotes()[1].title, /stopped/);
  await r.run(p);
  assert.deepEqual(r.stops, ['a'], 'one stop only');
});

test('back under the limit clears the stage and stops nothing', async () => {
  const r = rig();
  const root = 22917;
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  await r.advance(5000);
  r.set(root, shape('claude-resumed').tree);
  await r.advance(1000);
  await r.run(p);
  assert.deepEqual(r.stops, []);
  r.set(root, shape('claude-resumed', { mb: { 316450: 3000 } }).tree);
  const before = r.signals.length;
  await r.run(p);
  assert.ok(r.signals.length > before, 'a new crossing starts stage 1 again');
  assert.deepEqual(r.stops, []);
});

test('with no unprotected descendant nothing is signalled and the pane is stopped on the next sample', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-first-launch', { mb: { 1780: 3000, 317579: 1, 317581: 1 } }));
  r.set(1780, [shape('claude-first-launch', { mb: { 1780: 3000 } }).tree[0]]);
  await r.run(p);
  assert.deepEqual(r.signals, []);
  assert.deepEqual(r.stops, []);
  await r.advance(1000);
  await r.run(p);
  assert.deepEqual(r.stops, ['a']);
});

test('descendants that survive the pane stop get SIGKILL', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  await r.advance(5000);
  await r.advance(1000);
  await r.run(p);
  assert.deepEqual(r.stops, ['a']);
  r.signals.length = 0;
  r.dead.add(316450); // one descendant exits with the pane
  r.settings.enabled = false; // a stop that has begun is completed anyway
  await r.advance(15_000);
  assert.deepEqual(r.signals, [[22920, 'SIGKILL'], [316444, 'SIGKILL']]);
});

test('a pid whose start time changed is not signalled', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  r.starts.set(316450, 999);
  await r.run(p);
  assert.deepEqual(r.signals, [[316444, 'SIGTERM']]);
});

test('a shell pane over the hard limit is reported, nothing is signalled, and the hard limit adds no notification to the soft-limit one', async () => {
  const r = rig();
  const p = r.pane('sh', 'shell', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  await r.advance(60_000);
  await r.run(p);
  assert.equal(r.sampler.read('sh').state, 'over-hard');
  assert.deepEqual(r.signals, []);
  assert.deepEqual(r.stops, []);
  assert.equal(r.notes.length, 1);
});

test('a stop that throws is logged, the stage is cleared and the sampler keeps running', async () => {
  const r = rig();
  const p = r.pane('a', 'claude', shape('claude-first-launch', { mb: { 1780: 3000 } }));
  r.stopThrows = new Error('refused');
  await r.run(p);
  await r.advance(5000);
  await r.advance(1000);
  await r.run(p);
  assert.deepEqual(r.stops, ['a']);
  assert.ok(r.logs.some((l) => /refused/.test(l)));
  await r.advance(1000);
  await r.run(p);
  assert.deepEqual(r.stops, ['a'], 'stage 1 restarted; the stop waits for its grace');
  await r.advance(6000);
  await r.run(p);
  assert.deepEqual(r.stops, ['a', 'a']);
});

test('a pane whose walk failed in this sample is not a target in this sample', async () => {
  const r = rig();
  r.settings.enabled = false;
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  await r.run(p);
  assert.equal(r.sampler.read('a').state, 'over-hard');
  r.settings.enabled = true;
  r.set(22917, new Error('walk failed'));
  await r.run(p);
  assert.deepEqual(r.signals, []);
  assert.deepEqual(r.stops, []);
});

// Three panes: shell and agents. Every pane is its own tree; pids are offset.
function fleet(r, spec) {
  return spec.map(({ id, cli, mb }, i) => r.pane(id, cli, shape('claude-resumed', { offset: (i + 1) * 1_000_000, mb })));
}

test('over the total limit the heaviest agent pane is the target when it is over its soft limit; a heavier shell pane is not', async () => {
  const r = rig();
  const [a, b, sh] = fleet(r, [
    { id: 'a', cli: 'claude', mb: { 22920: 100, 316450: 1700 } },
    { id: 'b', cli: 'claude', mb: { 22920: 100, 316450: 1500 } },
    { id: 'sh', cli: 'shell', mb: { 316450: 4000 } },
  ]);
  await r.run(a, b, sh);
  assert.equal(r.sampler.total().state, 'over-total');
  assert.deepEqual(pidsOf(r.signals), [1_316_450, 1_316_444], 'only pane a');
});

test('over the total limit with every agent pane under its soft limit nothing is signalled or stopped, sample after sample', async () => {
  const r = rig();
  const panes = fleet(r, [
    { id: 'a', cli: 'claude', mb: { 316450: 300 } },
    { id: 'b', cli: 'claude', mb: { 316450: 300 } },
    { id: 'sh', cli: 'shell', mb: { 316450: 4500 } },
  ]);
  for (let i = 0; i < 3; i++) { await r.run(...panes); await r.advance(6000); }
  assert.equal(r.sampler.total().state, 'over-total');
  assert.deepEqual(r.signals, []);
  assert.deepEqual(r.stops, []);
});

test('over the total limit only one pane is a target at a time', async () => {
  const r = rig();
  const panes = fleet(r, [
    { id: 'a', cli: 'claude', mb: { 316450: 1900 } },
    { id: 'b', cli: 'claude', mb: { 316450: 2000 } },
    { id: 'c', cli: 'claude', mb: { 316450: 1700 } },
  ]);
  await r.run(...panes);
  assert.ok(pidsOf(r.signals).length > 0);
  assert.ok(pidsOf(r.signals).every((pid) => pid > 2_000_000 && pid < 3_000_000), 'only pane b');
});

test('over the total limit the largest pane is under its raised soft limit: the largest pane that is over its own soft limit is the target', async () => {
  const r = rig({ perSession: { a: { memorySoftBytes: 2200 * MIB, memoryHardBytes: 3000 * MIB } } });
  const panes = fleet(r, [
    { id: 'a', cli: 'claude', mb: { 22920: 100, 316450: 1900 } },
    { id: 'b', cli: 'claude', mb: { 22920: 100, 316450: 1500 } },
    { id: 'sh', cli: 'shell', mb: { 316450: 1500 } },
  ]);
  await r.run(...panes);
  assert.equal(r.sampler.read('a').state, 'ok');
  assert.ok(pidsOf(r.signals).length > 0);
  assert.ok(pidsOf(r.signals).every((pid) => pid > 2_000_000 && pid < 3_000_000), 'pane b is the target');
});

test('a total target still over its soft limit after stage 1, with the sum still over the total, is stopped below its own hard limit', async () => {
  const r = rig();
  const panes = fleet(r, [
    { id: 'a', cli: 'claude', mb: { 316450: 1600 } },
    { id: 'sh', cli: 'shell', mb: { 316450: 4000 } },
  ]);
  await r.run(...panes);
  assert.equal(r.sampler.read('a').state, 'over-soft');
  assert.ok(r.signals.length > 0);
  assert.deepEqual(r.stops, []);
  await r.advance(5000);
  await r.advance(1000);
  await r.run(...panes);
  assert.deepEqual(r.stops, ['a']);
});

test('with the guard disabled nothing is signalled or stopped', async () => {
  const r = rig({ settings: { enabled: false } });
  const p = r.pane('a', 'claude', shape('claude-resumed', { mb: { 316450: 3000 } }));
  for (let i = 0; i < 3; i++) { await r.run(p); await r.advance(6000); }
  assert.equal(r.sampler.read('a').state, 'over-hard');
  assert.deepEqual(r.signals, []);
  assert.deepEqual(r.stops, []);
});

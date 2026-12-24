// Memory enforcer: the "given up" phase. A pane whose stop tries are used up is left alone until it is
// below the limit that made it a target; a failed stop that is followed by a recovery starts at stage 1.
// Run with: node test/memory-enforcer-giveup.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMemoryEnforcer, KILL_GRACE_MS } from '../src/memory-enforcer.js';
import { createPaneMemorySampler } from '../src/pane-memory.js';
import { RESOURCE_GUARD_DEFAULTS } from '../src/resource-guard-config.js';

const MIB = 1024 * 1024;
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/pane-process-trees.json', import.meta.url), 'utf8'));
const resumed = (mb = {}) => fixtures['claude-resumed'].tree.map((p) => ({ ...p, rssBytes: p.pid in mb ? mb[p.pid] * MIB : p.rssBytes }));
const ROOT = fixtures['claude-resumed'].root;
const ESCALATE = 15_000;

function rig(settings = {}) {
  let now = 1_000_000;
  const timers = [];
  const out = { signals: [], stops: [], notes: [], logs: [], tree: resumed({ 316450: 2000 }), stopReturns: 'sent', stopThrows: null };
  out.settings = { ...RESOURCE_GUARD_DEFAULTS, ...settings };
  const sampler = createPaneMemorySampler({
    ports: { readProcessTree: async () => out.tree, notifyOperator: async () => {}, clock: () => now, log: (m) => out.logs.push(m) },
    settings: () => out.settings,
  });
  const enforcer = createMemoryEnforcer({
    ports: {
      signalProcess: (pid, sig) => { out.signals.push([pid, sig]); },
      stopPane: async (id) => { out.stops.push(id); if (out.stopThrows) throw out.stopThrows; return out.stopReturns; },
      notifyOperator: async (m) => { out.notes.push(m); },
      readStartTime: async (pid) => out.tree.find((x) => x.pid === pid)?.startTime ?? null,
      clock: () => now,
      setTimer: (fn, ms) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t; },
      clearTimer: (t) => { if (t) t.live = false; },
      stopEscalateMs: () => ESCALATE,
      log: (m) => out.logs.push(m),
    },
    settings: () => out.settings, sampler,
  });
  const session = { id: 'a', cli: 'claude', name: 'a' };
  const host = { pty: { pid: ROOT } };
  out.run = async () => { await sampler.sample(session, host); await enforcer.tick(session, host, { startedAt: now }); };
  out.advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((x, y) => x.at - y.at)[0];
      if (!due) break;
      due.live = false; now = Math.max(now, due.at);
      await due.fn();
      await new Promise((r) => setImmediate(r));
    }
    now = end;
  };
  out.guard = () => out.notes.filter((n) => /Memory guard/.test(n.title));
  out.couldNot = () => out.guard().filter((n) => /could not stop/i.test(n.title));
  return out;
}

test('a pane that is a target only through the total and cannot be stopped: 2 stops, one cut-back, one failure notice and one give-up notice in 10 minutes', async () => {
  const r = rig({ memoryTotalBytes: 1800 * MIB }); // 2000 MiB: above soft (1.5 GiB), below hard (2.5 GiB), over the total
  r.stopThrows = new Error('the kill failed'); // a failed try, not the refusal
  for (let t = 0; t < 600_000; t += 5000) { await r.run(); await r.advance(5000); }
  assert.equal(r.stops.length, 2, 'stop attempts');
  assert.equal(r.signals.filter(([, s]) => s === 'SIGTERM').length, 2, 'one cut-back (two victims)');
  assert.equal(r.guard().filter((n) => /cut back/.test(n.title)).length, 1);
  assert.equal(r.couldNot().length, 2);
  assert.doesNotMatch(r.couldNot()[0].body, /leaves it alone/);
  assert.match(r.couldNot()[1].body, /leaves it alone until it is below its soft limit\.$/);
});

test('a stop that throws once and a pane that drops and regrows over its hard limit: stage 1 comes before any stop', async () => {
  const r = rig();
  r.tree = resumed({ 316450: 3000 });
  r.stopThrows = new Error('boom');
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  assert.deepEqual(r.stops, ['a']);
  r.stopThrows = null;
  r.tree = resumed({ 316450: 10 });
  await r.run();
  await r.advance(600_000);
  r.tree = resumed({ 316450: 3000 });
  const signals = r.signals.length;
  await r.run();
  assert.ok(r.signals.length > signals, 'stage 1 signal');
  assert.deepEqual(r.stops, ['a'], 'no second stop before stage 1 ran');
});

test('stops that send no kill: one notice when the guard gives up, none after', async () => {
  const r = rig();
  r.tree = resumed({ 316450: 3000 });
  r.stopReturns = 'not-running';
  await r.run();
  await r.advance(KILL_GRACE_MS + 1000);
  await r.run();
  await r.advance(ESCALATE + KILL_GRACE_MS + 1000);
  await r.run();
  for (let i = 0; i < 6; i++) { await r.advance(5000); await r.run(); }
  assert.equal(r.stops.length, 2);
  assert.equal(r.couldNot().length, 1);
  assert.equal(r.logs.filter((l) => /giving up/.test(l)).length, 1);
});

test('a pane given up through the total is guarded again when it is below its soft limit (the total case; the hard case is in the lifecycle suite)', async () => {
  const r = rig({ memoryTotalBytes: 1800 * MIB });
  r.stopThrows = new Error('boom');
  for (let t = 0; t < 120_000; t += 5000) { await r.run(); await r.advance(5000); }
  assert.equal(r.stops.length, 2);
  r.tree = resumed({ 316450: 2200 }); // still over the total, still above soft: stays given up
  await r.run();
  assert.equal(r.stops.length, 2);
  r.tree = resumed({ 316450: 100 });
  await r.run();
  r.tree = resumed({ 316450: 2000 });
  const signals = r.signals.length;
  await r.run();
  assert.ok(r.signals.length > signals, 'stage 1 runs again');
  assert.equal(r.stops.length, 2);
});

test('the guard switched off while a pane is given up clears the phase', async () => {
  const r = rig({ memoryTotalBytes: 1800 * MIB });
  r.stopThrows = new Error('boom');
  for (let t = 0; t < 60_000; t += 5000) { await r.run(); await r.advance(5000); }
  assert.equal(r.stops.length, 2);
  r.settings = { ...r.settings, enabled: false };
  await r.run();
  r.settings = { ...r.settings, enabled: true };
  const signals = r.signals.length;
  await r.run();
  assert.ok(r.signals.length > signals, 'a new stage 1 after the switch');
});

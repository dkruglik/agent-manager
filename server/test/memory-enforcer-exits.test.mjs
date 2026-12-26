// Memory enforcer, several panes: the exits of the "given up" phase, the outcome notices of a launch and their cap, the stop outcomes.
// Run with: node test/memory-enforcer-exits.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMemoryEnforcer, KILL_GRACE_MS } from '../src/memory-enforcer.js';
import { createPaneMemorySampler } from '../src/pane-memory.js';
import { RESOURCE_GUARD_DEFAULTS } from '../src/resource-guard-config.js';

const MIB = 1024 * 1024;
const OFF = 1_000_000;
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/pane-process-trees.json', import.meta.url), 'utf8'));
const ROOT = fixtures['claude-resumed'].root;
const ESCALATE = 15_000;
const WAIT = ESCALATE + KILL_GRACE_MS + 1000;
const treeOf = (offset, mb) => fixtures['claude-resumed'].tree.map((p) => ({ ...p, pid: p.pid + offset, ppid: p.ppid + offset, rssBytes: p.pid === 316450 ? mb * MIB : p.rssBytes }));

// Panes 'a' (pids as in the fixture) and 'b' (pids + OFF); `mb` are the MiB of each pane's heaviest process.
function rig(settings = {}) {
  let now = 1_000_000;
  const timers = [];
  const out = { signals: [], stops: [], notes: [], logs: [], mb: { a: 2000, b: 100 }, stopThrows: null, stopReturns: 'sent', settings: { ...RESOURCE_GUARD_DEFAULTS, memorySoftBytes: 500 * MIB, memoryTotalBytes: 3000 * MIB, ...settings } };
  const tree = (pid) => (pid >= OFF ? treeOf(OFF, out.mb.b) : treeOf(0, out.mb.a));
  const sampler = createPaneMemorySampler({ ports: { readProcessTree: async (pid) => tree(pid), notifyOperator: async () => {}, clock: () => now, log: (m) => out.logs.push(m) }, settings: () => out.settings });
  const enforcer = createMemoryEnforcer({
    ports: {
      signalProcess: (pid, sig) => { out.signals.push([pid, sig]); },
      stopPane: async (id) => { out.stops.push(id); if (out.stopThrows) throw out.stopThrows; return out.stopReturns; },
      notifyOperator: async (m) => { out.notes.push(m); },
      readStartTime: async (pid) => tree(pid).find((x) => x.pid === pid)?.startTime ?? null,
      clock: () => now,
      setTimer: (fn, ms) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t; },
      clearTimer: (t) => { if (t) t.live = false; },
      stopEscalateMs: () => ESCALATE,
      log: (m) => out.logs.push(m),
    },
    settings: () => out.settings, sampler,
  });
  const panes = { a: [{ id: 'a', cli: 'claude', name: 'a' }, { pty: { pid: ROOT } }], b: [{ id: 'b', cli: 'claude', name: 'b' }, { pty: { pid: ROOT + OFF } }] };
  out.panes = panes;
  out.enforcer = enforcer;
  out.run = async (ids = ['a', 'b']) => { for (const id of ids) { const [s, h] = panes[id]; await sampler.sample(s, h); await enforcer.tick(s, h, { startedAt: now }); } };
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
  out.couldNot = () => out.notes.filter((n) => /could not stop/i.test(n.title));
  out.sigA = () => out.signals.filter(([pid]) => pid < OFF).length;
  // Pane a is the total target and its stop tries run out: stage 1, stop, stop, then the first sample after the wait.
  out.giveUpA = async () => {
    out.stopThrows = new Error('boom');
    await out.run(['a']); await out.advance(KILL_GRACE_MS + 1000);
    await out.run(['a']); await out.advance(WAIT);
    await out.run(['a']); await out.advance(WAIT);
    await out.run(['a']);
  };
  return out;
}

async function givenUpThroughTotal() {
  const r = rig({ memoryTotalBytes: 2000 * MIB });
  r.mb.b = 1500; // total 3500 over 2000; a (2000) is the larger pane above its soft limit
  await r.run();
  r.advance(0);
  await r.giveUpA();
  assert.equal(r.stops.filter((s) => s === 'a').length, 2);
  r.stopThrows = null;
  return r;
}

test('given up through the total, pane a is guarded again when its own state is OK although the total is still over', async () => {
  const r = await givenUpThroughTotal();
  r.mb.b = 2400; r.mb.a = 100; // a is below soft; the total (about 3000) is over
  await r.run();
  r.mb.a = 2500; // the largest pane above its soft limit again
  const before = r.sigA();
  await r.run(['a']);
  assert.ok(r.sigA() > before, 'stage 1 runs again');
  assert.ok(r.logs.some((l) => /a is guarded again/.test(l)));
});

test('given up through the total, pane a stays given up when the total is no longer over while a is still above its soft limit', async () => {
  const r = await givenUpThroughTotal();
  r.mb.b = 100; r.mb.a = 1300; // each pane also holds about 240 MiB of other processes, so the total (about 1900) is under 2000
  await r.run(['b', 'a']);
  r.mb.a = 2000; r.mb.b = 1500; // total over again
  await r.run(['b']);
  const before = r.sigA();
  await r.run(['a']);
  assert.equal(r.sigA(), before, 'no stage 1: only the pane\'s own OK state ends the phase');
  assert.ok(!r.logs.some((l) => /a is guarded again/.test(l)));
});

test('given up through the total, pane a above its hard limit while the total stays over is not guarded again', async () => {
  const r = await givenUpThroughTotal();
  const before = r.sigA();
  const stops = r.stops.length;
  r.mb.a = 4000; r.mb.b = 1500; // above hard, total about 5700 over 2000
  await r.run(['b']); await r.run(['a']);
  assert.equal(r.sigA(), before);
  assert.equal(r.stops.length, stops);
  assert.ok(!r.logs.some((l) => /a is guarded again/.test(l)));
});

test('given up through hard, a pane below hard that is still the total target stays given up; its cause switches to total and only its own OK state ends the phase', async () => {
  const r = rig({ memoryTotalBytes: 2000 * MIB });
  r.mb.a = 3000; r.mb.b = 1500; // a above hard (2500), total over
  await r.run(); r.advance(0);
  await r.giveUpA();
  assert.equal(r.stops.filter((s) => s === 'a').length, 2);
  r.stopThrows = null;
  const before = r.sigA(); const stops = r.stops.length;
  r.mb.a = 2000; // below hard, above soft, still the total target
  await r.run(['b']); await r.run(['a']);
  assert.equal(r.sigA(), before); assert.equal(r.stops.length, stops);
  assert.ok(!r.logs.some((l) => /a is guarded again/.test(l)));
  r.mb.a = 3000; r.mb.b = 100; // above hard again, total still over: stays given up through the total cause
  await r.run(['b']); await r.run(['a']);
  assert.equal(r.sigA(), before);
  r.mb.a = 100; // own state OK
  await r.run(['b']); await r.run(['a']);
  assert.equal(r.logs.filter((l) => /a is guarded again/.test(l)).length, 1);
});

test('given up through hard, a pane below hard that is not the total target is guarded again', async () => {
  const r = rig();
  r.mb.a = 3000;
  r.stopThrows = new Error('boom');
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']); await r.advance(WAIT);
  await r.run(['a']); await r.advance(WAIT);
  await r.run(['a']);
  r.mb.a = 1000; // below hard, above soft; the sum is under the total limit (3000)
  await r.run(['a']);
  assert.equal(r.logs.filter((l) => /a is guarded again/.test(l)).length, 1);
});

test('the give-up comes on the first sample after the second stop\'s wait, with one notice that says the guard leaves the pane alone', async () => {
  const r = rig();
  r.mb.a = 3000;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  await r.advance(WAIT); await r.run(['a']); // second stop
  assert.equal(r.stops.length, 2);
  assert.equal(r.logs.filter((l) => /giving up/.test(l)).length, 0, 'not yet: the second stop is still awaited');
  assert.equal(r.couldNot().length, 0);
  await r.advance(WAIT); await r.run(['a']);
  assert.equal(r.logs.filter((l) => /giving up/.test(l)).length, 1);
  assert.equal(r.couldNot().length, 1);
  assert.match(r.couldNot()[0].body, /did not end it\. The guard leaves it alone until it is below its hard limit and is not the total target\.$/);
  r.mb.a = 100;
  await r.run(['a']);
  assert.equal(r.logs.filter((l) => /a is guarded again/.test(l)).length, 1);
});

test('the "could not stop" notice goes out once per pane launch, not once per stage', async () => {
  const r = rig();
  r.mb.a = 3000; r.stopThrows = new Error('boom');
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.equal(r.couldNot().length, 1);
  assert.doesNotMatch(r.couldNot()[0].body, /leaves it alone/, 'a failed stop is not the give-up notice');
  r.mb.a = 100; await r.run(['a']); await r.advance(60_000);
  r.mb.a = 3000; await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.equal(r.stops.length, 2, 'a second stage stopped again');
  assert.equal(r.couldNot().length, 1);
});

test('only the outcome sent counts as a kill sent: a stop that answers nothing or not-running is logged as no kill and gives no "stopped" notice', async () => {
  for (const answer of [undefined, 'not-running']) {
    const r = rig();
    r.mb.a = 3000; r.stopReturns = answer;
    await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
    await r.run(['a']);
    assert.equal(r.stops.length, 1);
    assert.ok(r.logs.some((l) => /sent no kill/.test(l)), String(answer));
    assert.equal(r.notes.filter((n) => /stopped/.test(n.title)).length, 0, String(answer));
  }
  const r = rig();
  r.mb.a = 3000; r.stopReturns = 'kill-failed';
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.match(r.couldNot()[0].body, /the kill failed/);
});

test('a stop that was sent and is within its escalation wait keeps its stage when the pane dips below its limit and regrows', async () => {
  const r = rig();
  r.mb.a = 3000;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.equal(r.stops.length, 1);
  const before = r.signals.length;
  r.mb.a = 100; await r.run(['a']);
  r.mb.a = 3000; await r.run(['a']);
  assert.equal(r.signals.length, before, 'no second stage 1');
  assert.equal(r.stops.length, 1, 'no second stop within the wait');
  assert.equal(r.notes.filter((n) => /stopped/.test(n.title)).length, 1);
});

// R6-I2, R7-I1: every sent stop is logged, and a give-up is the last word: a "stopped" notice follows a
// "could not stop", and a give-up notice follows either.
test('a first stop that throws, a second that is sent and a pane that survives: could not stop, stopped, then the give-up notice', async () => {
  const r = rig();
  r.mb.a = 3000; r.stopThrows = new Error('boom');
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  r.stopThrows = null;
  await r.advance(WAIT); await r.run(['a']);
  assert.equal(r.stops.length, 2);
  assert.equal(r.couldNot().length, 1);
  assert.equal(r.notes.filter((n) => /stopped/.test(n.title)).length, 1);
  assert.match(r.notes.at(-1).title, /stopped/, 'a stop was sent');
  assert.equal(r.logs.filter((l) => /stop sent to a\b/.test(l)).length, 1);
  await r.advance(WAIT); await r.run(['a']); // the pane survived: the give-up speaks last
  assert.equal(r.couldNot().length, 2);
  assert.match(r.notes.at(-1).body, /stopping the pane did not end it\. The guard leaves it alone until /);
  for (let i = 0; i < 3; i++) { await r.advance(WAIT); await r.run(['a']); }
  assert.equal(r.couldNot().length, 2, 'a pane that stays given up is not announced again');
});

// R8-I1: the "stopped" and the give-up notice alternate with what happened; below the notice cap the last one is true.
const kinds = (r) => r.notes.filter((n) => !/cut back/.test(n.title)).map((n) => (/stopped/.test(n.title) ? 'stopped' : /leaves it alone/.test(n.body) ? 'gave-up' : 'failed'));

test('given up without a sent stop, recovered, then a sent stop and a pane that survives: the give-up is announced again, last', async () => {
  const r = rig({ memoryTotalBytes: 9000 * MIB });
  r.mb.a = 3000;
  await r.giveUpA();
  assert.deepEqual(kinds(r), ['failed', 'gave-up']);
  r.mb.a = 100; await r.run(['a']); await r.advance(60_000); // guarded again
  r.mb.a = 3000; r.stopThrows = null;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']); await r.advance(WAIT);
  assert.deepEqual(kinds(r), ['failed', 'gave-up', 'stopped']);
  await r.run(['a']); await r.advance(WAIT);
  await r.run(['a']);
  assert.deepEqual(kinds(r), ['failed', 'gave-up', 'stopped', 'gave-up']);
  assert.equal(r.logs.filter((l) => /giving up on stopping a\b/.test(l)).length, 2);
});

test('a "stopped" notice follows a give-up notice when a later stop of the same launch is sent', async () => {
  const r = rig({ memoryTotalBytes: 9000 * MIB });
  r.mb.a = 3000;
  for (let i = 0; i < 2; i++) { await r.run(['a']); await r.advance(i ? WAIT : KILL_GRACE_MS + 1000); }
  await r.run(['a']); await r.advance(WAIT);
  await r.run(['a']); // both stops were sent, the pane survived
  assert.deepEqual(kinds(r), ['stopped', 'gave-up']);
  r.mb.a = 100; await r.run(['a']); await r.advance(60_000);
  r.mb.a = 3000;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.deepEqual(kinds(r), ['stopped', 'gave-up', 'stopped']);
});

// R9-I1: the failed-try notice is part of the same record, so a stop sent after it is announced.
test('stopped, a dip, then a failed try and a sent retry: stopped, failed, stopped', async () => {
  const r = rig({ memoryTotalBytes: 9000 * MIB });
  r.mb.a = 3000;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']); // stop sent, the pane survives
  r.mb.a = 100; await r.advance(WAIT); await r.run(['a']);
  assert.ok(r.logs.some((l) => /a is no longer a target; the stop did not end the pane/.test(l)), r.logs.join('\n'));
  r.mb.a = 3000; r.stopThrows = new Error('boom');
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  r.stopThrows = null;
  await r.advance(WAIT); await r.run(['a']);
  assert.deepEqual(kinds(r), ['stopped', 'failed', 'stopped']);
});

// R9-S5: a second give-up with no "stopped" between is only logged.
test('given up, recovered, and both stops fail again: the second give-up is only logged', async () => {
  const r = rig({ memoryTotalBytes: 9000 * MIB });
  r.mb.a = 3000;
  await r.giveUpA();
  r.mb.a = 100; await r.run(['a']); await r.advance(60_000);
  r.mb.a = 3000;
  await r.giveUpA();
  assert.deepEqual(kinds(r), ['failed', 'gave-up']);
  assert.equal(r.logs.filter((l) => /giving up on stopping a\b/.test(l)).length, 2);
});

// R9-S2: a pane that survives every stop, recovers and goes over again must not flood the operator.
test('alternating "stopped" and give-up notices end after 8 per launch, and the 8th says so', async () => {
  const r = rig({ memoryTotalBytes: 9000 * MIB });
  for (let i = 0; i < 8; i++) {
    r.mb.a = 3000;
    await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
    await r.run(['a']); await r.advance(WAIT);
    await r.run(['a']); await r.advance(WAIT);
    await r.run(['a']); // given up after two sent stops
    r.mb.a = 100; await r.run(['a']); await r.advance(60_000);
  }
  assert.equal(r.stops.length, 16);
  assert.deepEqual(kinds(r), ['stopped', 'gave-up', 'stopped', 'gave-up', 'stopped', 'gave-up', 'stopped', 'gave-up']);
  assert.match(r.notes.at(-1).body, /it may still be running over its limit\. Further stops and give-ups are only in the server log until the pane is relaunched\.$/);
  assert.doesNotMatch(r.notes.at(-2).body, /server log/);
  // R10-S5: past the cap everything is logged, and a relaunch or clear() starts a new count.
  const cycle = async () => {
    r.mb.a = 3000;
    await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
    await r.run(['a']); await r.advance(WAIT);
    await r.run(['a']); await r.advance(WAIT);
    await r.run(['a']);
    r.mb.a = 100; await r.run(['a']); await r.advance(60_000);
  };
  await cycle();
  assert.equal(kinds(r).length, 8);
  assert.ok(r.logs.some((l) => /not notified \(notice cap reached\): .*the pane is stopped/.test(l)));
  r.panes.a[1] = { pty: { pid: ROOT } };
  await cycle();
  assert.equal(kinds(r).length, 10, 'a relaunch gets its notices');
  r.enforcer.clear('a');
  await cycle();
  assert.equal(kinds(r).length, 12, 'a cleared pane gets its notices');
});

test('a relaunched pane and a cleared pane get their notices again', async () => {
  const r = rig({ memoryTotalBytes: 9000 * MIB });
  r.mb.a = 3000;
  await r.giveUpA();
  assert.deepEqual(kinds(r), ['failed', 'gave-up']);
  r.panes.a[1] = { pty: { pid: ROOT } }; // a new launch of the same session
  await r.giveUpA();
  assert.deepEqual(kinds(r), ['failed', 'gave-up', 'failed', 'gave-up']);
  r.enforcer.clear('a');
  await r.giveUpA();
  assert.deepEqual(kinds(r), ['failed', 'gave-up', 'failed', 'gave-up', 'failed', 'gave-up']);
});

test('every sent stop is logged, also the ones after the launch\'s "stopped" notice', async () => {
  const r = rig();
  for (let i = 0; i < 2; i++) {
    r.mb.a = 3000;
    await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
    await r.run(['a']); await r.advance(WAIT);
    r.mb.a = 100; await r.run(['a']); await r.advance(60_000);
  }
  assert.equal(r.stops.length, 2);
  assert.equal(r.notes.filter((n) => /stopped/.test(n.title)).length, 1);
  assert.equal(r.logs.filter((l) => /stop sent to a\b/.test(l)).length, 2);
});

// R6-I3: a pane given up at its hard limit stays given up while it is above it, with the total not over.
test('a pane given up at its hard limit is left alone while it stays over it and the total is not over', async () => {
  const r = rig({ memoryTotalBytes: 9000 * MIB });
  r.mb.a = 3000;
  await r.giveUpA();
  const stops = r.stops.length;
  const signals = r.signals.length;
  for (let i = 0; i < 6; i++) { await r.run(['a']); await r.advance(WAIT); }
  assert.equal(r.stops.length, stops, 'no further stop');
  assert.equal(r.signals.length, signals, 'no further signal');
  assert.equal(r.logs.filter((l) => /guarded again/.test(l) && !/giving up/.test(l)).length, 0);
});

test('a surviving pane that crosses its limit again and again gets one "stopped" notice per launch', async () => {
  const r = rig();
  r.mb.a = 3000;
  for (let i = 0; i < 3; i++) {
    r.mb.a = 3000;
    await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
    await r.run(['a']); await r.advance(WAIT);
    r.mb.a = 100; await r.run(['a']); await r.advance(60_000);
  }
  assert.equal(r.stops.length, 3);
  assert.equal(r.notes.filter((n) => /stopped/.test(n.title)).length, 1);
});

test('a launch whose last notice said "stopped" gets the give-up notice', async () => {
  const r = rig();
  r.mb.a = 3000;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']); await r.advance(WAIT);
  await r.run(['a']); await r.advance(WAIT);
  await r.run(['a']);
  assert.equal(r.notes.filter((n) => /stopped/.test(n.title)).length, 1);
  assert.equal(r.couldNot().length, 1);
  assert.match(r.couldNot()[0].body, /did not end it\. The guard leaves it alone until it is below its hard limit and is not the total target\.$/);
});

test('the "could not stop" notice is per pane launch: a new host object and a clear() each get one again', async () => {
  const r = rig();
  r.mb.a = 3000; r.stopThrows = new Error('boom');
  const fail = async () => { await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000); await r.run(['a']); };
  await fail();
  assert.equal(r.couldNot().length, 1);
  r.panes.a = [r.panes.a[0], { pty: { pid: ROOT } }]; // a relaunch
  await fail();
  assert.equal(r.couldNot().length, 2);
  r.enforcer.clear('a');
  await fail();
  assert.equal(r.couldNot().length, 3);
});

test('a stop sent and waited out, then a dip below the limit and a regrowth, starts at stage 1 again', async () => {
  const r = rig();
  r.mb.a = 3000;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']); await r.advance(WAIT);
  r.mb.a = 100; await r.run(['a']);
  const before = r.signals.length;
  r.mb.a = 3000; await r.run(['a']);
  assert.ok(r.signals.length > before, 'a new stage 1');
});

// R10-S5: the "stop did not end the pane" line needs a sent stop.
test('a pane that falls below its limit after the cut-back alone writes no "stop did not end the pane" line', async () => {
  const r = rig();
  r.mb.a = 3000;
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000); // stage 1 has finished: the child was ended, no stop of the pane was sent
  r.mb.a = 100; await r.run(['a']);
  assert.equal(r.logs.filter((l) => /the stop did not end the pane/.test(l)).length, 0, r.logs.join('\n'));
});

// S5
test('an unexpected stop outcome is logged with its value, and the give-up says the pane could not be stopped', async () => {
  const r = rig();
  r.mb.a = 3000; r.stopReturns = 'queued';
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.ok(r.logs.some((l) => /sent no kill.*queued/.test(l)));
  await r.advance(WAIT); await r.run(['a']); await r.advance(WAIT); await r.run(['a']);
  assert.equal(r.couldNot().length, 1);
  assert.match(r.couldNot()[0].body, /the pane could not be stopped\. The guard leaves it alone/);
  assert.doesNotMatch(r.couldNot()[0].body, /did not end it/);
});

test('a stop refused for a shared Codex task gives up at once with one notice that says the guard leaves the pane alone', async () => {
  const r = rig();
  r.mb.a = 3000; r.stopThrows = Object.assign(new Error('This task runs on the shared server.'), { statusCode: 409, code: 'codex-shared-stop-unsupported' });
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.equal(r.stops.length, 1);
  assert.equal(r.couldNot().length, 1);
  assert.match(r.couldNot()[0].body, /runs on the shared server \(codex-shared-stop-unsupported\)\. The guard leaves it alone until it is below its hard limit and is not the total target\.$/);
  await r.advance(WAIT); await r.run(['a']);
  assert.equal(r.stops.length, 1, 'no second stop');
});

// R6-S4: only that refusal ends the tries; any other 409 is a failed try like the rest.
test('a stop that throws another 409 is tried again before the guard gives up', async () => {
  const r = rig();
  r.mb.a = 3000; r.stopThrows = Object.assign(new Error('the pane is busy'), { statusCode: 409, code: 'some-other-refusal' });
  await r.run(['a']); await r.advance(KILL_GRACE_MS + 1000);
  await r.run(['a']);
  assert.doesNotMatch(r.couldNot()[0].body, /leaves it alone/);
  assert.match(r.couldNot()[0].body, /the pane is busy \(some-other-refusal\)\.$/, 'the failed try names the error code');
  await r.advance(WAIT); await r.run(['a']);
  assert.equal(r.stops.length, 2, 'a second stop');
});

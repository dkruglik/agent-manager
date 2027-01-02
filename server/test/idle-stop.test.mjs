// Idle stop (F11, REQ-9): the decision for one session, the setting and the timer, with an injected clock and ports.
// The process rule runs the real finder (proc-launch.js) over a fake /proc. Run with: node test/idle-stop.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { randomUUID } from 'node:crypto';
import { idleStopVerdict, normalizeIdleStop, createIdleStop, isCliProcess } from '../src/idle-stop.js';
import { cliById } from '../src/config.js';

const HOUR = 3600000, NOW = 100 * 24 * HOUR;
const ROOT = 900001;
const RUN = randomUUID(), OLD = randomUUID();
const BASH = ['bash', '-lc', 'export AM_PANE_PID=$$; claude --session-id x || exec claude'];

/** A fake /proc: rows of {pid, ppid, argv, pgrp, sid, marker}. */
function fakeProc(t, rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-idle-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const add = ({ pid, ppid = ROOT, argv, pgrp = ROOT, sid = ROOT, marker = null }) => {
    const p = path.join(dir, String(pid)); fs.mkdirSync(p);
    fs.writeFileSync(path.join(p, 'stat'), `${pid} (x) S ${ppid} ${pgrp} ${sid} ${'0 '.repeat(15)}${pid}`);
    fs.writeFileSync(path.join(p, 'cmdline'), argv.join('\0') + '\0');
    fs.writeFileSync(path.join(p, 'environ'), marker ? `HOME=/x\0AM_LAUNCH=${marker}\0` : 'HOME=/x\0');
  };
  rows.forEach(add);
  return { dir, add };
}
const claudeRows = [{ pid: ROOT, ppid: 1, argv: BASH, marker: RUN }, { pid: 900002, argv: ['claude', '--session-id', 'x'], marker: RUN }];
const own = (pid, over) => ({ pid, ppid: pid, pgrp: pid, sid: pid, ...over }); // its own group and session

function fixture(t, { rows = claudeRows, session = {}, pane = {}, paneOver, ...over } = {}) {
  const proc = fakeProc(t, rows);
  const s = { id: 's1', cli: 'claude', lastRunIds: [OLD, RUN], ...session };
  const view = { state: 'waiting', changedAt: NOW - 25 * HOUR, lastInputAt: NOW - 25 * HOUR, inputRequired: false, viewers: 0, inputInFlight: false, busyLine: null,
    rootPid: ROOT, rootStart: String(ROOT), runId: RUN, ...(typeof pane === 'function' ? {} : pane), ...paneOver };
  const ports = { pane: () => view, resumes: () => true, groupOf: () => null, jobs: () => [], creating: () => [], outboxRows: () => [],
    liveSubagents: () => 0, helpers: () => [], cliBin: (id) => cliById(id)?.bin, procRoot: proc.dir, now: () => NOW, ...(typeof pane === 'function' ? { pane } : {}), ...over };
  return { s, view, ports, proc, verdict: (after = '24h') => idleStopVerdict(s, { after, ports }) };
}
const kept = (f, reason) => assert.deepEqual(f.verdict(), { stop: false, reason });

test('a pane that meets every condition is stopped', (t) => {
  assert.deepEqual(fixture(t).verdict(), { stop: true });
});

test('the setting: never, missing or invalid stops nothing', (t) => {
  for (const raw of [undefined, null, {}, { after: '1h' }, { after: 6 }, { after: 'toString' }, { after: ['6h'] }, '6h']) {
    assert.deepEqual(normalizeIdleStop(raw), { after: 'never' }, JSON.stringify(raw));
  }
  for (const after of ['never', '6h', '24h', '72h']) assert.deepEqual(normalizeIdleStop({ after }), { after });
  const f = fixture(t);
  assert.deepEqual([f.verdict('never').reason, f.verdict('bogus').reason, f.verdict('72h').reason, f.verdict('6h').stop], ['off', 'off', 'recent-screen', true]);
});

const blockers = [
  ['a pane that does not run', 'not-running', { pane: () => null }],
  ['a pane that is working', 'not-waiting', {}, { state: 'working' }],
  ['a shell at its prompt', 'not-waiting', {}, { state: 'idle' }],
  ['a screen that changed lately', 'recent-screen', {}, { changedAt: NOW - HOUR }],
  ['input that arrived lately, not yet on screen', 'recent-input', {}, { lastInputAt: NOW - 1000 }],
  ['a prompt being typed right now', 'input-in-flight', {}, { inputInFlight: true }],
  ['an open input request', 'input-required', {}, { inputRequired: true }],
  ['unsent text on the input line', 'input-line-busy', {}, { busyLine: { code: 'input-line-busy', length: 5 } }],
  ['an attached viewer', 'viewer', {}, { viewers: 1 }],
  ['a launch that would not resume', 'no-resume', { resumes: () => false }],
  ['a pinned group', 'pinned', { groupOf: () => ({ pinnedAt: 'x' }) }],
  ['an open job as parent', 'delegation', { jobs: () => [{ parentId: 's1', targetId: 't', state: 'ready' }] }],
  ['an open job as target', 'delegation', { jobs: () => [{ parentId: 'p', targetId: 's1', state: 'watching' }] }],
  ['a delegation being created', 'delegation', { creating: () => [{ parentId: 'p', targetId: 's1' }] }],
  ['a pending queued prompt', 'outbox', { outboxRows: () => [{ parentId: 'p', targetId: 's1', state: 'pending' }] }],
  ['a queued prompt it sent', 'outbox', { outboxRows: () => [{ parentId: 's1', targetId: 't', state: 'sending' }] }],
  ['a live subagent', 'subagents', { liveSubagents: () => 1 }],
];
for (const [name, reason, portOver, paneOver] of blockers) {
  test(`${name} keeps the pane`, (t) => {
    const f = fixture(t, { ...portOver, paneOver });
    kept(f, reason);
  });
}
test('a pinned session keeps the pane', (t) => kept(fixture(t, { session: { pinnedAt: 'x' } }), 'pinned'));

test('missing information keeps the pane: an unavailable store, an unknown answer, a port that throws or is async', (t) => {
  const boom = () => { throw Object.assign(new Error('x'), { code: 'EIO' }); };
  for (const name of ['pane', 'resumes', 'groupOf', 'jobs', 'creating', 'outboxRows', 'liveSubagents', 'helpers', 'now']) {
    const thrown = fixture(t, { [name]: boom }).verdict();
    assert.deepEqual([thrown.stop, thrown.reason], [false, 'error'], name);
  }
  for (const over of [{ jobs: () => null }, { creating: () => undefined }, { outboxRows: () => null }, { liveSubagents: () => null }, { resumes: () => undefined },
    { resumes: async () => true }, { liveSubagents: () => 'unknown' }, { helpers: () => null }]) assert.equal(fixture(t, over).verdict().stop, false, Object.keys(over)[0]);
  for (const key of ['state', 'changedAt', 'lastInputAt', 'inputRequired', 'viewers', 'inputInFlight', 'busyLine', 'rootPid', 'rootStart', 'runId']) {
    const f = fixture(t); delete f.view[key];
    assert.equal(f.verdict().stop, false, key);
  }
});

// ---- the processes of the launches -----------------------------------------------------------
const procs = (t, extra, over = {}) => fixture(t, { rows: [...claudeRows, ...extra], ...over });

test('a tool process in the pane keeps it, also one that only names the CLI in its arguments', (t) => {
  kept(procs(t, [own(900003, { ppid: 900002, argv: ['sleep', '600'], marker: RUN })]), 'process');
  kept(procs(t, [{ pid: 900003, argv: ['node', 'server.js', '--name', 'claude'] }]), 'process');
  kept(procs(t, [own(900003, { ppid: 900002, argv: ['claude', '-p', 'x'], marker: RUN })]), 'process'); // the CLI run by a tool
  kept(procs(t, [{ pid: 900003, argv: ['/bin/sh', '-c', 'claude'] }]), 'process');
});

test('a nohup job with parent 1, left by an earlier launch, keeps the pane', (t) => {
  kept(procs(t, [own(900003, { ppid: 1, argv: ['npm', 'run', 'dev'], marker: OLD })]), 'process');
});

test('a node dev server beside a node MCP helper keeps the pane; the helper alone does not', (t) => {
  const mcp = { pid: 900003, ppid: 900002, argv: ['node', '/opt/mcp/server.js'], marker: RUN }, dev = { pid: 900004, ppid: 900002, argv: ['node', 'vite'], marker: RUN };
  const helpers = () => [/^node \/opt\/mcp\/server\.js$/];
  assert.equal(procs(t, [mcp], { helpers }).verdict().stop, true);
  kept(procs(t, [mcp, dev], { helpers }), 'process');
});

test('a resting Vibe pane whose only other process is its app server (its session, no marker) is stopped', (t) => {
  const rows = [{ pid: ROOT, ppid: 1, argv: ['/usr/bin/python3', '/usr/local/bin/vibe', '--trust'], marker: RUN },
    { pid: 900003, argv: ['/opt/vibe/bin/vibe-app-server', '--private'], pgrp: 900003, sid: ROOT }];
  const helpers = (cli) => (cli === 'vibe' ? [/^\S*vibe-app-server( |$)/] : []);
  assert.equal(fixture(t, { rows, session: { cli: 'vibe' }, helpers }).verdict().stop, true);
  kept(fixture(t, { rows, session: { cli: 'vibe' } }), 'process');
});

test('the recorded launches are read together with the current one', (t) => {
  const f = procs(t, [own(900003, { ppid: 1, argv: ['x'], marker: RUN })], { session: { lastRunIds: undefined } });
  kept(f, 'process');
});

test('a root that cannot be confirmed keeps the pane', (t) => {
  kept(fixture(t, { pane: { rootStart: '1' } }), 'root-unknown');
  kept(fixture(t, { pane: { rootPid: 900099, rootStart: '900099' } }), 'root-unknown');
});

test('the CLI process is a direct child of a shell root, known by its program, not by its arguments', () => {
  const is = (argv, over = {}) => isCliProcess({ argv, ppid: ROOT, pgrp: ROOT, rootPid: ROOT, rootArgv: BASH, bin: 'claude', ...over });
  assert.equal(is(['claude']), true);
  assert.equal(is(['/usr/local/bin/claude', '--resume']), true);
  assert.equal(is(['node', '/usr/lib/node_modules/.bin/claude']), true);
  assert.equal(is(['python3.12', '/x/bin/claude']), true);
  assert.equal(is(['node', 'server.js', 'claude']), false);
  assert.equal(is(['grep', 'claude']), false);
  assert.equal(is(['claude'], { ppid: 900002 }), false);
  assert.equal(is(['claude'], { pgrp: 900003 }), false);
  assert.equal(is(['claude'], { rootArgv: ['claude'] }), false, 'a root that is the CLI excuses no second one');
  assert.equal(is(['claude'], { bin: undefined }), false);
});

// ---- the timer --------------------------------------------------------------------------------
function timer(t, over = {}) {
  const f = fixture(t), stopped = [], lines = [], ticks = [];
  let setting = { after: '24h' }, running = true;
  f.ports.pane = (id) => (running && id === 's1' ? f.view : null);
  const idle = createIdleStop({ settings: () => setting, sessions: () => [f.s, { id: 'off', cli: 'claude' }], ports: f.ports,
    stop: (id) => { stopped.push(id); running = false; return 'sent'; }, log: (l) => lines.push(l),
    timers: { setInterval: (fn, ms) => { ticks.push([fn, ms]); return { unref() {} }; }, clearInterval: () => ticks.pop() }, ...over });
  return { f, idle, stopped, lines, ticks, set: (v) => { setting = v; } };
}

test('the timer fires every 5 minutes, stops an idle pane once and logs one line', (t) => {
  const x = timer(t), end = x.idle.start();
  assert.equal(x.ticks[0][1], 300000);
  x.ticks[0][0](); x.ticks[0][0]();
  assert.deepEqual(x.stopped, ['s1']);
  assert.equal(x.lines.length, 1); assert.match(x.lines[0], /s1/);
  end(); assert.equal(x.ticks.length, 0);
});

test('never stops nothing, and a changed setting applies on the next tick', (t) => {
  const x = timer(t); x.set({ after: 'never' }); x.idle.sweep(); assert.deepEqual(x.stopped, []);
  x.set({ after: '6h' }); x.idle.sweep(); assert.deepEqual(x.stopped, ['s1']);
});

test('the stop runs in the same synchronous step as the check: input queued behind it cannot come first', async (t) => {
  const order = [], x = timer(t, { stop: () => order.push('stop') });
  const resumes = x.f.ports.resumes; x.f.ports.resumes = (s) => { queueMicrotask(() => order.push('input')); return resumes(s); };
  x.idle.sweep(); await null;
  assert.deepEqual(order.slice(0, 2), ['stop', 'input']);
});

test('one session whose check or stop throws does not end the sweep', async (t) => {
  const x = timer(t, { sessions: () => [{ id: 'bad', cli: 'claude' }, { id: 's1', cli: 'claude', lastRunIds: [RUN] }], stop: (id) => { x.stopped.push(id); throw Object.assign(new Error('secret'), { code: 'codex-shared-stop-unsupported' }); } });
  x.f.ports.pane = (id) => { if (id === 'bad') throw new Error('boom'); return x.f.view; };
  await x.idle.sweep();
  assert.deepEqual(x.stopped, ['s1']);
  assert.ok(!x.lines.join().includes('secret'));
});

test('a stop whose kill failed is not logged as stopped', (t) => {
  const x = timer(t, { stop: () => 'kill-failed' });
  x.idle.sweep();
  assert.equal(x.lines.length, 1);
  assert.doesNotMatch(x.lines[0], /stopped/);
  assert.match(x.lines[0], /s1 .*kill-failed/);
  assert.doesNotMatch(x.lines[0], /kept/, 'the sweep still ends the pane');
});

test('the transcript is looked up only for a pane nothing in memory keeps', (t) => {
  for (const over of [{ jobs: () => [{ parentId: 's1', targetId: 't', state: 'ready' }] }, { outboxRows: () => [{ parentId: 'p', targetId: 's1', state: 'pending' }] },
    { liveSubagents: () => 1 }, { paneOver: { rootStart: null } }]) {
    let looked = 0;
    assert.equal(fixture(t, { resumes: () => { looked++; return true; }, ...over }).verdict().stop, false);
    assert.equal(looked, 0, Object.keys(over)[0]);
  }
});

/** Two sessions that are both idle; `log` records each check and stop in order. */
function pair(t) {
  const log = [], list = [{ id: 's1', cli: 'claude', lastRunIds: [RUN] }, { id: 's2', cli: 'claude', lastRunIds: [RUN] }];
  const f = fixture(t);
  f.ports.pane = (id) => { log.push(`check ${id}`); return f.view; };
  const ticks = [];
  const idle = createIdleStop({ settings: () => ({ after: '24h' }), sessions: () => list, ports: f.ports,
    stop: (id) => { log.push(`stop ${id}`); return 'sent'; }, log: () => {},
    timers: { setInterval: (fn) => { ticks.push(fn); return { unref() {} }; }, clearInterval: () => {} } });
  return { log, list, idle };
}

test('a pass yields between sessions, and no second pass overlaps it', async (t) => {
  const x = pair(t), pass = x.idle.sweep();
  assert.deepEqual(x.log, ['check s1', 'stop s1'], 'the check and its stop in one step, the next session later');
  await x.idle.sweep();
  await pass;
  assert.deepEqual(x.log, ['check s1', 'stop s1', 'check s2', 'stop s2']);
  await x.idle.sweep();
  assert.equal(x.log.length, 8, 'the next pass runs again');
});

test('a session that changed while the pass yielded is judged as it is then', async (t) => {
  const x = pair(t), pass = x.idle.sweep();
  x.list[1] = { ...x.list[1], pinnedAt: 'now' };
  await pass;
  assert.deepEqual(x.log.filter((l) => l.startsWith('stop')), ['stop s1']);
});

test('a stopped timer ends the pass that is running', async (t) => {
  const x = pair(t), end = x.idle.start(), pass = x.idle.sweep();
  end();
  await pass;
  assert.deepEqual(x.log, ['check s1', 'stop s1']);
});

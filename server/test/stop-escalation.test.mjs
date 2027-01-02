// A stop ends the whole launch of a pane, not only its process group: descendants, the pane's
// session and every process carrying the launch marker AM_LAUNCH (REQ-6, plan flow F8).
//
// Every real signal goes through kill-guard.mjs, which refuses a process this test did not start.
//
// Run with: node test/stop-escalation.test.mjs [part of a test name]
import { own, carriesOwner } from './kill-guard.mjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'am-stop-escalation-'));
const HOOK = path.join(TMP, 'hook.sh');
const RC = path.join(TMP, 'rc.bashrc');
const TREE = path.join(TMP, 'tree.mjs');
fs.writeFileSync(RC, `[ -f '${HOOK}' ] && . '${HOOK}'\n`);
Object.assign(process.env, {
  DATA_DIR: path.join(TMP, 'data'), AM_BASHRC: RC, AM_STOP_ESCALATE_MS: '200',
  CLAUDE_CONFIG_DIR: path.join(TMP, 'claude-cfg'), CODEX_HOME: path.join(TMP, 'codex-home'),
  HOME: path.join(TMP, 'home'),
});
fs.mkdirSync(process.env.HOME, { recursive: true });
// Marks what this file starts, so the cleanup touches nothing else. Set before runner.js is
// imported: panes take their environment from this process.
const MARK = `am-stop-escalation=${crypto.randomUUID()}`;
process.env.STOP_ESCALATION_RUN = MARK;
const unmarked = []; // the children started with an empty environment

// One node process of a test tree, described by a JSON spec (see `launch` below).
fs.writeFileSync(TREE, `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const [dir, json] = process.argv.slice(2);
const spec = JSON.parse(json);
const note = (line) => fs.appendFileSync(dir + '/' + spec.name + '.log', line + '\\n');
const child = (s) => new Promise((resolve) => {
  const env = s.env === 'empty' ? {} : { ...process.env, ...s.env };
  spawn(process.execPath, [process.argv[1], dir, JSON.stringify(s)], { detached: !!s.detached, env, stdio: 'ignore' }).unref();
  const ready = () => fs.existsSync(dir + '/' + s.name + '.pid') ? resolve() : setTimeout(ready, 10);
  ready();
});
if (spec.hup === 'ignore') process.on('SIGHUP', () => note('HUP'));
if (spec.term === 'ignore') process.on('SIGTERM', () => note('TERM'));
if (spec.onTerm) process.on('SIGTERM', async () => { note('TERM'); await child(spec.onTerm); process.exit(0); });
for (const s of spec.spawn || []) await child(s);
fs.writeFileSync(dir + '/' + spec.name + '.tmp', String(process.pid));
fs.renameSync(dir + '/' + spec.name + '.tmp', dir + '/' + spec.name + '.pid');
setInterval(() => {}, 1000);
`);

const cfg = await import('../src/config.js');
const sessions = await import('../src/sessions.js');
const runner = await import('../src/runner.js');
cfg.ensureDirs();
sessions.init();

const STUBBORN = { hup: 'ignore', term: 'ignore' };

function stat(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    return { state: f[0], ppid: Number(f[1]), pgrp: Number(f[2]), sid: Number(f[3]), start: f[19] };
  } catch { return null; }
}
const alive = (pid) => { const s = stat(pid); return !!s && s.state !== 'Z' && s.state !== 'X'; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, what, ms = 15_000) {
  for (const end = Date.now() + ms; !cond();) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** A stand-in pane root: leader of its own session and group, like a pty's child. */
async function launch(spec, { runId = crypto.randomUUID(), env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(TMP, 'tree-'));
  const proc = spawn(process.execPath, [TREE, dir, JSON.stringify({ name: 'root', ...spec })],
    { detached: true, stdio: 'ignore', env: { ...process.env, AM_LAUNCH: runId, ...env } });
  proc.unref();
  const pid = (name) => Number(fs.readFileSync(`${dir}/${name}.pid`, 'utf8'));
  await until(() => fs.existsSync(`${dir}/root.pid`), 'the tree', 30_000);
  const log = (name) => { try { return fs.readFileSync(`${dir}/${name}.log`, 'utf8'); } catch { return ''; } };
  return {
    runId, dir, pid, log, started: (name) => fs.existsSync(`${dir}/${name}.pid`),
    root: { pid: proc.pid, start: stat(proc.pid).start },
  };
}

function session(ids) {
  const s = sessions.create({ name: 'swept', cli: 'shell', path: '' });
  sessions.update(s.id, { lastRunIds: ids });
  return sessions.get(s.id);
}
const idsOf = (s) => sessions.get(s.id)?.lastRunIds;

/** The injected kill port: forwards to the guarded process.kill and records each signal. */
function recorder(onSignal) {
  const sent = [];
  const t0 = Date.now();
  const kill = (target, signal) => {
    if (signal !== 0) {
      const entry = { target, signal, at: Date.now() - t0, alive: target > 0 && alive(target) };
      sent.push(entry);
      onSignal?.(entry);
    }
    return process.kill(target, signal);
  };
  const to = (pid, signal) => sent.filter((e) => e.target === pid && (!signal || e.signal === signal));
  return { sent, kill, to };
}
const FAST = { detachedFloorMs: 300 };

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------- a running pane ----------

test('a descendant that traps SIGHUP and SIGTERM is gone after the escalation time, also when the root exits at once', async () => {
  const t = await launch({ spawn: [{ name: 'child', ...STUBBORN }] });
  const s = session([t.runId]);
  const child = t.pid('child');
  let rootAtGroupKill;
  const port = recorder((e) => { if (e.target === -t.root.pid) rootAtGroupKill = alive(t.root.pid); });
  const done = runner.sweepLaunches(s, idsOf(s), t.root, { ...FAST, kill: port.kill });
  await sleep(120);
  assert.ok(alive(child), 'still alive before the escalation time');
  assert.deepEqual(idsOf(s), [t.runId], 'the id stays while a process of it runs');
  await done;
  await until(() => !alive(child), 'the child to die');
  const kills = port.sent.filter((e) => e.signal === 'SIGKILL');
  assert.ok(kills.some((e) => e.target === -t.root.pid), 'the group is signalled');
  assert.equal(rootAtGroupKill, false, 'the root had already exited');
  assert.match(t.log('child'), /TERM/);
  assert.ok(kills.every((e) => e.at >= 200), 'no SIGKILL before the escalation time');
  assert.deepEqual(idsOf(s), []);
});

test('a member outside the pane group is alive after the escalation time and gone after the detached wait', async () => {
  const t = await launch({ spawn: [{ name: 'far', detached: true, ...STUBBORN }] });
  const s = session([t.runId]);
  const far = t.pid('far');
  const port = recorder();
  const done = runner.sweepLaunches(s, idsOf(s), t.root, { ...FAST, kill: port.kill });
  await sleep(250);
  assert.ok(alive(far), 'alive after the escalation time');
  await done;
  await until(() => !alive(far), 'the detached member to die');
  const [kill] = port.to(far, 'SIGKILL');
  assert.ok(kill.at >= 300 && kill.alive, `SIGKILL after the detached wait (${kill.at} ms)`);
  assert.equal(port.to(far)[0].signal, 'SIGTERM', 'a detached member gets SIGTERM before SIGKILL');
});

test('a sweep without a root applies the detached wait to every member', async () => {
  const t = await launch({ ...STUBBORN, spawn: [{ name: 'child', ...STUBBORN }] });
  const s = session([t.runId]);
  const port = recorder();
  const done = runner.sweepLaunches(s, idsOf(s), null, { ...FAST, kill: port.kill });
  await sleep(250);
  assert.ok(alive(t.root.pid) && alive(t.pid('child')), 'both alive after the escalation time');
  await done;
  await until(() => !alive(t.root.pid) && !alive(t.pid('child')), 'both to die');
  assert.ok(port.sent.filter((e) => e.signal === 'SIGKILL').every((e) => e.at >= 300 && e.target > 0), 'no group signal, no early SIGKILL');
});

test('the root gets SIGHUP before the members get SIGTERM', async () => {
  const t = await launch({ spawn: [{ name: 'child' }, { name: 'far', detached: true }] });
  const port = recorder();
  await runner.sweepLaunches(session([t.runId]), [t.runId], t.root, { ...FAST, kill: port.kill });
  assert.deepEqual(port.sent[0] && [port.sent[0].target, port.sent[0].signal], [t.root.pid, 'SIGHUP']);
  assert.ok(port.to(t.pid('child'), 'SIGTERM').length && port.to(t.pid('far'), 'SIGTERM').length);
  assert.equal(port.to(t.root.pid, 'SIGTERM').length, 0, 'the root gets no SIGTERM');
});

test('a pane that exits cleanly gets no SIGKILL and the sweep finishes before the kill times', async () => {
  const t = await launch({ spawn: [{ name: 'child' }, { name: 'far', detached: true }] });
  const s = session([t.runId]);
  const port = recorder();
  const t0 = Date.now();
  await runner.sweepLaunches(s, idsOf(s), t.root, { detachedFloorMs: 20_000, kill: port.kill });
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(port.sent.filter((e) => e.signal === 'SIGKILL').length, 0);
  assert.deepEqual(idsOf(s), []);
});

test('a process found only by descent and a member started after the first listing are both gone', async () => {
  // `plain` has an empty environment and its own session, so only descent finds it, and only
  // while the root lives. `late` is started by a SIGTERM handler, after the first listing.
  const t = await launch({
    spawn: [
      { name: 'plain', detached: true, env: 'empty', ...STUBBORN },
      { name: 'starter', detached: true, hup: 'ignore', onTerm: { name: 'late', detached: true, ...STUBBORN } },
    ],
  });
  const plain = t.pid('plain');
  own(plain); // no KILLGUARD_OWNER in its environment
  unmarked.push({ pid: plain, start: stat(plain).start });
  assert.equal(carriesOwner(plain), false);
  const port = recorder();
  const done = runner.sweepLaunches(session([t.runId]), [t.runId], t.root, { detachedFloorMs: 5000, kill: port.kill });
  await until(() => t.started('late'), 'the late process');
  const late = t.pid('late');
  assert.ok(alive(plain) && alive(late));
  await done;
  await until(() => !alive(late) && !alive(plain), 'both to die');
});

test('a process started by a SIGTERM handler, after every listed one ended, is found before the sweep finishes', async () => {
  const t = await launch({ spawn: [{ name: 'starter', detached: true, hup: 'ignore', onTerm: { name: 'late', detached: true, ...STUBBORN } }] });
  const s = session([t.runId]);
  const port = recorder();
  // Both kill times lie well past the other deaths, so only the listing before the finish can
  // find `late`: a kill-time listing would take it in without a SIGTERM.
  process.env.AM_STOP_ESCALATE_MS = '5000';
  const done = runner.sweepLaunches(s, idsOf(s), t.root, { detachedFloorMs: 6000, kill: port.kill });
  process.env.AM_STOP_ESCALATE_MS = '200';
  await until(() => /TERM/.test(t.log('late')), 'the late process to get SIGTERM');
  const late = t.pid('late');
  await sleep(300);
  assert.ok(alive(late), 'alive after its SIGTERM and before the detached wait');
  assert.equal(port.to(late, 'SIGKILL').length, 0);
  assert.deepEqual(idsOf(s), [t.runId], 'the id stays until the late process is gone');
  await done;
  await until(() => !alive(late), 'the late process to die');
  assert.ok(port.to(late, 'SIGKILL')[0].at >= 6000);
  assert.deepEqual(idsOf(s), []);
});

test('a setsid process whose parent exited is found by its AM_LAUNCH and gone', async () => {
  const runId = crypto.randomUUID();
  const t = await launch({}, { runId });
  const orphan = await launch({ ...STUBBORN }, { runId }); // own session, not a descendant of t
  await runner.sweepLaunches(session([runId]), [runId], t.root, { ...FAST, kill: recorder().kill });
  await until(() => !alive(orphan.root.pid), 'the orphan to die');
});

test('a process in the pane session with its own group and no marker is gone, though the root exits at once', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'job-'));
  const pidFile = path.join(dir, 'pid');
  // `set -m` gives the job its own group inside the shell's session.
  const script = `set -m; env -u AM_LAUNCH bash -c 'trap "" HUP TERM; echo $$ > ${pidFile}; exec sleep 30' & wait`;
  const runId = crypto.randomUUID();
  const proc = spawn('bash', ['-c', script], { detached: true, stdio: 'ignore', env: { ...process.env, AM_LAUNCH: runId } });
  proc.unref();
  await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').endsWith('\n'), 'the job');
  const job = Number(fs.readFileSync(pidFile, 'utf8'));
  await sleep(50);
  assert.equal(stat(job).sid, proc.pid);
  assert.notEqual(stat(job).pgrp, proc.pid);
  const port = recorder();
  const done = runner.sweepLaunches(session([runId]), [runId], { pid: proc.pid, start: stat(proc.pid).start }, { ...FAST, kill: port.kill });
  await sleep(250);
  assert.ok(alive(job));
  await done;
  await until(() => !alive(job), 'the job to die');
});

test('a member found by marker and session that left the session after SIGTERM is killed', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'leaver-'));
  const pidFile = path.join(dir, 'pid');
  // Not a group leader, so `exec setsid` moves this very process into a new session.
  const leaver = `trap "" HUP; trap 'trap "" TERM; exec setsid sleep 30' TERM; echo $$ > ${pidFile}; while :; do sleep 0.05 & wait $!; done`;
  fs.writeFileSync(path.join(dir, 'leaver.sh'), leaver);
  const runId = crypto.randomUUID();
  const proc = spawn('bash', ['-c', `bash ${dir}/leaver.sh & wait`], { detached: true, stdio: 'ignore', env: { ...process.env, AM_LAUNCH: runId } });
  proc.unref();
  await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').endsWith('\n'), 'the leaver');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  process.env.AM_STOP_ESCALATE_MS = '3000'; // read at the call: time to handle SIGTERM under load
  const done = runner.sweepLaunches(session([runId]), [runId], { pid: proc.pid, start: stat(proc.pid).start }, { ...FAST, kill: recorder().kill });
  process.env.AM_STOP_ESCALATE_MS = '200';
  await until(() => stat(pid)?.sid === pid, 'it to leave the session');
  assert.ok(alive(pid));
  await done;
  await until(() => !alive(pid), 'the leaver to die');
});

test('the excluded process and its descendants are not signalled, and the group is not signalled as a whole', async () => {
  const t = await launch({
    spawn: [
      { name: 'daemon-keep-me', ...STUBBORN, spawn: [{ name: 'served', detached: true, ...STUBBORN }] },
      { name: 'other', ...STUBBORN },
    ],
  });
  const port = recorder();
  await runner.sweepLaunches(session([t.runId]), [t.runId], t.root, { ...FAST, exclude: [/"name":"daemon-keep-me"/], kill: port.kill });
  await until(() => !alive(t.pid('other')), 'the other member to die');
  for (const name of ['daemon-keep-me', 'served']) {
    assert.equal(port.to(t.pid(name)).length, 0, `${name} gets no signal`);
    assert.ok(alive(t.pid(name)), `${name} lives`);
  }
  assert.ok(port.sent.every((e) => e.target > 0), 'no group signal');
});

test('the AM server stand-in inside the pane group is not signalled and no group signal is sent', async () => {
  const t = await launch({
    spawn: [{ name: 'server', ...STUBBORN, spawn: [{ name: 'under', detached: true, ...STUBBORN }] }, { name: 'other', ...STUBBORN }],
  });
  const standIn = t.pid('server');
  assert.equal(stat(standIn).pgrp, t.root.pid, 'the stand-in sits in the pane group');
  const port = recorder();
  await runner.sweepLaunches(session([t.runId]), [t.runId], t.root, { ...FAST, protect: [standIn], kill: port.kill });
  await until(() => !alive(t.pid('under')) && !alive(t.pid('other')), 'the others to die');
  assert.equal(port.to(standIn).length, 0);
  assert.ok(alive(standIn));
  assert.equal(port.to(t.root.pid, 'SIGKILL').length, 0, 'its ancestor, the root, is spared too');
  assert.ok(port.sent.every((e) => e.target > 0), 'no group signal');
});

test('a process of another launch is not signalled', async () => {
  const t = await launch({ ...STUBBORN });
  const other = await launch({ ...STUBBORN });
  const port = recorder();
  await runner.sweepLaunches(session([t.runId]), [t.runId], null, { ...FAST, kill: port.kill });
  assert.equal(port.to(other.root.pid).length, 0);
  assert.ok(alive(other.root.pid));
});

test('a new launch made during the escalation stays alive and its id stays recorded', async () => {
  const old = await launch({ spawn: [{ name: 'child', ...STUBBORN }] });
  const s = session([old.runId]);
  const done = runner.sweepLaunches(s, idsOf(s), old.root, { ...FAST, kill: recorder().kill });
  const next = await launch({ ...STUBBORN });
  sessions.update(s.id, { lastRunIds: [...idsOf(s), next.runId] });
  await done;
  await until(() => !alive(old.pid('child')), 'the old child to die');
  assert.ok(alive(next.root.pid));
  assert.deepEqual(idsOf(s), [next.runId]);
});

// ---------- the finder and the recheck, on a made-up /proc ----------

function fakeProc(rows) {
  const dir = fs.mkdtempSync(path.join(TMP, 'proc-'));
  const write = (pid, { ppid = 1, pgrp = pid, sid = pgrp, start = '500', env = [], cmd = 'job', state = 'S' }) => {
    fs.mkdirSync(`${dir}/${pid}`, { recursive: true });
    fs.writeFileSync(`${dir}/${pid}/stat`, `${pid} (a ) b) ${state} ${ppid} ${pgrp} ${sid} ${'0 '.repeat(15)}${start} 0\n`);
    fs.writeFileSync(`${dir}/${pid}/environ`, env.map((e) => `${e}\0`).join(''));
    fs.writeFileSync(`${dir}/${pid}/cmdline`, `${cmd}\0`);
  };
  for (const [pid, row] of Object.entries(rows)) write(pid, row);
  return { dir, write, remove: (pid) => fs.rmSync(`${dir}/${pid}`, { recursive: true, force: true }) };
}
/** Records and never forwards: these pids are not real processes. */
function fakeKill(onSignal) {
  const sent = [];
  let now = 0;
  return {
    sent,
    clock: { now: () => now, sleep: async (ms) => { now += ms; } },
    kill: (target, signal) => { if (signal !== 0) { sent.push({ target, signal, at: now }); onSignal?.(target, signal); } },
  };
}
const ID = '11111111-2222-4333-8444-555555555555';
const marked = { env: [`AM_LAUNCH=${ID}`] };

test('the default detached wait is 12 000 ms and the runner passes no other value', async () => {
  assert.equal(runner.DETACHED_KILL_FLOOR_MS, 12_000);
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill();
  await runner.sweepLaunches(session([ID]), [ID], null, { procRoot: proc.dir, kill: port.kill, clock: port.clock });
  assert.deepEqual(port.sent.map((e) => [e.target, e.signal, e.at]), [[100001, 'SIGTERM', 0], [100001, 'SIGKILL', 12_000]]);
  const source = fs.readFileSync(new URL('../src/runner.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /detachedFloorMs\s*:/);
});

test('a process whose start time differs from the one listed is not signalled again', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill((pid, signal) => { if (signal === 'SIGTERM') proc.write(pid, { start: '900' }); });
  await runner.sweepLaunches(session([ID]), [ID], null, { procRoot: proc.dir, kill: port.kill, clock: port.clock });
  assert.deepEqual(port.sent.map((e) => e.signal), ['SIGTERM']);
});

test('only an exact AM_LAUNCH entry with a well-formed id matches', async () => {
  const { launchProcesses } = await import('../src/proc-launch.js');
  const proc = fakeProc({
    100001: marked,
    100002: { env: [`XAM_LAUNCH=${ID}`] },
    100003: { env: [`AM_LAUNCH=${ID}0`] },
    100004: { env: [`OTHER=AM_LAUNCH=${ID}`] },
    100005: { env: ['AM_LAUNCH='] },
    100006: { env: ['AM_LAUNCH=abc'] },
    100007: { ...marked, state: 'Z' },
  });
  const pids = (runIds, extra) => launchProcesses({ runIds, procRoot: proc.dir, ...extra }).members.map((m) => m.pid);
  assert.deepEqual(pids([ID]), [100001]);
  assert.deepEqual(pids(['', 'abc', undefined, null]), []);
  assert.deepEqual(pids([ID], { uid: process.getuid() + 1 }), [], 'another user');
});

test('a group id of 1 or below, and a root without a start time, are never used', async () => {
  const { launchProcesses } = await import('../src/proc-launch.js');
  const proc = fakeProc({ 1: { pgrp: 1 }, 100001: { pgrp: 1 }, 100002: { pgrp: 0 }, 100003: { pgrp: 100009, sid: 100009 } });
  for (const [rootPid, rootStart] of [[1, '500'], [0, '500'], [-5, '500'], [100009, undefined], [100009, '']]) {
    assert.deepEqual(launchProcesses({ runIds: [], rootPid, rootStart, procRoot: proc.dir }).members, [], `root ${rootPid}`);
  }
  assert.deepEqual(launchProcesses({ runIds: [], rootPid: 100009, rootStart: '500', procRoot: proc.dir }).members.map((m) => m.pid), [100003]);
  const port = fakeKill();
  await runner.sweepLaunches(session([ID]), [ID], { pid: 1, start: '500' }, { procRoot: proc.dir, kill: port.kill, clock: port.clock });
  assert.deepEqual(port.sent, []);
});

test('a reused root pid disables the root rules', async () => {
  const { launchProcesses } = await import('../src/proc-launch.js');
  const proc = fakeProc({ 100009: { start: '900' }, 100003: { pgrp: 100009, ppid: 100009 } });
  assert.deepEqual(launchProcesses({ runIds: [], rootPid: 100009, rootStart: '500', procRoot: proc.dir }).members, []);
});

test('a member whose start time cannot be read is not signalled', async () => {
  const proc = fakeProc({ 100001: marked });
  fs.writeFileSync(`${proc.dir}/100001/stat`, '100001 (job) S 1 100001');
  const port = fakeKill();
  await runner.sweepLaunches(session([ID]), [ID], null, { procRoot: proc.dir, kill: port.kill, clock: port.clock });
  assert.deepEqual(port.sent, []);
});

test('a sweep that cannot list is logged, keeps the ids, and still hangs up the root', async () => {
  const s = session([ID]);
  let hungUp = 0;
  const errors = [];
  const { warn } = console;
  console.warn = (line) => errors.push(line);
  try {
    await runner.sweepLaunches(s, [ID], { pid: 100009, start: '500', hangup: () => { hungUp++; } }, { procRoot: path.join(TMP, 'no-such') });
  } finally { console.warn = warn; }
  assert.equal(hungUp, 1);
  assert.equal(errors.length, 1);
  assert.deepEqual(idsOf(s), [ID]);
});

test('AM itself, its parent and their ancestors are spared without being named, and their other children are not', async () => {
  const { launchProcesses } = await import('../src/proc-launch.js');
  // As when AM was started by hand from one of its own panes: all of it carries the pane's marker.
  const above = 100001, other = 100002;
  const proc = fakeProc({ [above]: marked, [process.ppid]: { ...marked, ppid: above }, [process.pid]: { ...marked, ppid: process.ppid }, [other]: { ...marked, ppid: above } });
  const { members, spared } = launchProcesses({ runIds: [ID], procRoot: proc.dir });
  assert.deepEqual(members.map((m) => m.pid), [other]);
  for (const pid of [process.pid, process.ppid, above]) assert.ok(spared.has(pid), `spared ${pid}`);
});

// ---------- after the last SIGKILL (I-01) ----------

async function warnings(body) {
  const lines = [], { warn } = console;
  console.warn = (line) => lines.push(String(line));
  try { await body(); } finally { console.warn = warn; }
  return lines;
}

/** One marked fake process; `onKill` says what its SIGKILL does to the fake /proc. */
async function sweptFake(onKill, onTick) {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill((pid, signal) => { if (signal === 'SIGKILL') onKill?.(proc, pid); });
  const { sleep: tick } = port.clock;
  port.clock.sleep = async (ms) => { await tick(ms); onTick?.(proc, port.clock.now()); };
  const s = session([ID]);
  const lines = await warnings(() => runner.sweepLaunches(s, [ID], null, { procRoot: proc.dir, kill: port.kill, clock: port.clock }));
  return { ids: idsOf(s), lines, ended: port.clock.now() };
}

test('a process that survives its SIGKILL keeps the launch ids and is reported, after a bounded wait', async () => {
  const { ids, lines, ended } = await sweptFake();
  assert.deepEqual(ids, [ID]);
  assert.match(lines.join('\n'), /still run/);
  assert.ok(ended > 12_000 && ended <= 20_000, `a short bounded wait (${ended} ms)`);
});

test('a process forked just before the last SIGKILL keeps the launch ids', async () => {
  const { ids } = await sweptFake((proc, pid) => { proc.remove(pid); proc.write(100002, marked); });
  assert.deepEqual(ids, [ID]);
});

test('a listing that fails after the last SIGKILL keeps the launch ids', async () => {
  const { ids, lines } = await sweptFake((proc) => fs.rmSync(proc.dir, { recursive: true }));
  assert.deepEqual(ids, [ID]);
  assert.ok(lines.length);
});

test('a process that takes a moment to die still releases the launch ids', async () => {
  const { ids, lines } = await sweptFake(null, (proc, now) => { if (now >= 12_500) proc.remove(100001); });
  assert.deepEqual(ids, []);
  assert.deepEqual(lines, []);
});

// ---------- a listing that fails, and entries that cannot be read ----------

/** Makes `fs[name]` throw `code` for paths `when` picks, while `body` runs. */
async function failing(name, code, when, body) {
  const real = fs[name];
  fs[name] = (target, ...rest) => {
    if (when(String(target))) throw Object.assign(new Error(`synthetic ${code}`), { code });
    return real(target, ...rest);
  };
  try { await body(); } finally { fs[name] = real; }
}

/** One marked fake process that dies by SIGKILL; `fails(now)` says whether a listing fails then. */
async function sweptUnlisted(fails) {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill((pid, signal) => { if (signal === 'SIGKILL') proc.remove(pid); });
  const s = session([ID]);
  let lines;
  await failing('readdirSync', 'EMFILE', (target) => target === proc.dir && fails(port.clock.now()), async () => {
    lines = await warnings(() => runner.sweepLaunches(s, [ID], null, { procRoot: proc.dir, kill: port.kill, clock: port.clock }));
  });
  return { ids: idsOf(s), lines, signals: port.sent.map((e) => e.signal) };
}

test('a listing that fails at a kill time does not skip the SIGKILL of the members already known', async () => {
  const { ids, lines, signals } = await sweptUnlisted((now) => now >= 11_000);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(ids, [ID], 'nothing shows that they ended');
  assert.equal(lines.filter((l) => l.includes('synthetic')).length, 1, lines.join('\n'));
});

test('a listing that fails a moment is tried again, a bounded number of times', async () => {
  let left = 2, calls = 0;
  const once = await sweptUnlisted(() => left-- > 0);
  assert.deepEqual([once.signals, once.ids, once.lines], [['SIGTERM', 'SIGKILL'], [], []]);
  const never = await sweptUnlisted(() => { calls++; return true; });
  assert.deepEqual([never.signals, never.ids], [[], [ID]]);
  assert.equal(calls, 3);
});

test('an entry of /proc that cannot be read is logged once, unless it ended or may not be looked into', async () => {
  const { launchProcesses } = await import('../src/proc-launch.js');
  const proc = fakeProc({ 100001: marked, 100002: marked });
  const list = (code) => warnings(() => failing('readFileSync', code, (target) => target.startsWith(proc.dir) && target.endsWith('/environ'),
    async () => { for (let i = 0; i < 2; i++) launchProcesses({ runIds: [ID], procRoot: proc.dir }); }));
  for (const code of ['ENOENT', 'ESRCH', 'EACCES', 'EPERM']) assert.deepEqual(await list(code), [], code);
  const lines = await list('EIO');
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /EIO/);
});

// ---------- what cannot be read, and what outlives a sweep ----------

const STAT = (proc, pid) => (target) => target === `${proc.dir}/${pid}/stat`;

/** The sweep of `runIds` over a fake /proc, with its warnings. */
async function sweptOver(proc, s, port, root = null, extra = {}) {
  const lines = await warnings(() => runner.sweepLaunches(s, [ID], root, { procRoot: proc.dir, kill: port.kill, clock: port.clock, ...extra }));
  return { ids: idsOf(s), lines, signals: port.sent.map((e) => [e.target, e.signal]) };
}

test('an entry that cannot be read is not taken for an ended process, and is not signalled', async () => {
  const { memberAlive, stillMember } = await import('../src/proc-launch.js');
  const proc = fakeProc({ 100001: marked });
  const member = { pid: 100001, start: '500', descent: true };
  for (const code of ['ENOENT', 'ESRCH', 'EIO', 'EMFILE']) {
    await failing('readFileSync', code, STAT(proc, 100001), async () => {
      assert.equal(memberAlive(member, proc.dir), !['ENOENT', 'ESRCH'].includes(code), `alive: ${code}`);
      assert.equal(stillMember(member, { procRoot: proc.dir }), false, `identified: ${code}`);
    });
  }
});

test('a moment in which a member cannot be read does not end the sweep', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill();
  const s = session([ID]);
  let got;
  await failing('readFileSync', 'EIO', (target) => STAT(proc, 100001)(target) && port.clock.now() > 0 && port.clock.now() < 1000,
    async () => { got = await sweptOver(proc, s, port); });
  assert.deepEqual(got.signals, [[100001, 'SIGTERM'], [100001, 'SIGKILL']]);
  assert.deepEqual(got.ids, [ID]);
});

test('a member that stays unreadable is not signalled again and keeps the ids', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill();
  const s = session([ID]);
  let got;
  await failing('readFileSync', 'EMFILE', (target) => STAT(proc, 100001)(target) && port.clock.now() > 0,
    async () => { got = await sweptOver(proc, s, port); });
  assert.deepEqual(got.signals, [[100001, 'SIGTERM']]);
  assert.deepEqual(got.ids, [ID]);
  assert.doesNotMatch(got.lines.join('\n'), /SIGKILL/, 'none was sent');
});

test('a process whose environment cannot be read at a listing keeps the ids', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill();
  const s = session([ID]);
  let got;
  await failing('readFileSync', 'EMFILE', (target) => target === `${proc.dir}/100001/environ`,
    async () => { got = await sweptOver(proc, s, port); });
  assert.deepEqual([got.signals, got.ids], [[], [ID]]);
});

/** A root and an unmarked member of its group: only the root rules find it, and only while the root is swept. */
function unmarkedSurvivor() {
  const proc = fakeProc({ 100009: marked, 100003: { ppid: 100009, pgrp: 100009, sid: 100009 } });
  const port = fakeKill();
  const root = { pid: 100009, start: '500', hangup: () => proc.remove(100009) };
  return { proc, port, root, s: session([ID]) };
}

test('a survivor without the marker is not forgotten by the next sweep', async () => {
  const { proc, port, root, s } = unmarkedSurvivor();
  assert.deepEqual((await sweptOver(proc, s, port, root, { exclude: [] })).ids, [ID]);
  const next = fakeKill();
  const again = await sweptOver(proc, s, next);
  assert.deepEqual(again.signals, [[100003, 'SIGTERM'], [100003, 'SIGKILL']]);
  assert.deepEqual(again.ids, [ID]);
  proc.remove(100003);
  assert.deepEqual((await sweptOver(proc, s, fakeKill())).ids, [], 'gone, so nothing keeps the ids');
  assert.equal(port.sent.length > 0, true);
});

test('a survivor whose pid now belongs to a later process is not signalled by the next sweep', async () => {
  const { proc, port, root, s } = unmarkedSurvivor();
  await sweptOver(proc, s, port, root);
  proc.write(100003, { start: '900' });
  const again = await sweptOver(proc, s, fakeKill());
  assert.deepEqual([again.signals, again.ids], [[], []]);
});

test('the survivor warning names pid and command name only', async () => {
  const proc = fakeProc({ 100001: { ...marked, cmd: 'job --token not-to-be-logged' } });
  const got = await sweptOver(proc, session([ID]), fakeKill());
  const text = got.lines.join('\n');
  assert.match(text, /after SIGKILL.*100001 \(a \) b\)/);
  assert.doesNotMatch(text, /not-to-be-logged|--token/);
});

test('a process that was never sent SIGKILL is not reported as having survived it', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill((pid, signal) => { if (signal === 'SIGKILL') { proc.remove(pid); proc.write(100002, marked); } });
  const got = await sweptOver(proc, session([ID]), port);
  assert.match(got.lines.join('\n'), /still run.*100002/);
  assert.doesNotMatch(got.lines.join('\n'), /SIGKILL/);
});

test('the tries of a failing listing are apart, and a first listing that fails does not give up at once', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill((pid, signal) => { if (signal === 'SIGKILL') proc.remove(pid); });
  const s = session([ID]);
  const at = [];
  let got;
  await failing('readdirSync', 'EMFILE', (target) => target === proc.dir && at.push(port.clock.now()) <= 2,
    async () => { got = await sweptOver(proc, s, port); });
  assert.ok(at[0] < at[1] && at[1] < at[2] && at[2] <= 500, `a short wait between tries: ${at.slice(0, 3)}`);
  assert.deepEqual([got.signals.map(([, name]) => name), got.ids], [['SIGTERM', 'SIGKILL'], []]);
});

test('a survivor is polled by itself: /proc is listed only at the start, the kill and the end of the wait', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill();
  const s = session([ID]);
  let listings = 0, got;
  await failing('readdirSync', 'EIO', (target) => { if (target === proc.dir && port.clock.now() >= 12_000) listings++; return false; },
    async () => { got = await sweptOver(proc, s, port); });
  assert.deepEqual(got.ids, [ID]);
  assert.ok(listings <= 2, `${listings} listings from the kill on`);
});

test('a listing that fails after every known process ended keeps the launch ids', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill((pid) => proc.remove(pid));
  const s = session([ID]);
  let got;
  await failing('readdirSync', 'EMFILE', (target) => target === proc.dir && port.sent.length > 0,
    async () => { got = await sweptOver(proc, s, port); });
  assert.deepEqual([got.signals, got.ids], [[[100001, 'SIGTERM']], [ID]]);
});

test('a survivor known only by descent keeps the launch ids', async () => {
  const proc = fakeProc({ 100009: {}, 100003: { ppid: 100009, pgrp: 100003, sid: 100003 } });
  const port = fakeKill();
  const got = await sweptOver(proc, session([ID]), port, { pid: 100009, start: '500', hangup: () => proc.remove(100009) });
  assert.deepEqual(got.signals, [[100003, 'SIGTERM'], [100003, 'SIGKILL']]);
  assert.deepEqual(got.ids, [ID]);
});

test('a known member that a later listing spares is not killed', async () => {
  const proc = fakeProc({ 100001: marked });
  const port = fakeKill((pid, signal) => { if (signal === 'SIGTERM') proc.write(pid, { ...marked, cmd: 'keep-me' }); });
  const got = await sweptOver(proc, session([ID]), port, null, { exclude: [/keep-me/] });
  assert.deepEqual(got.signals, [[100001, 'SIGTERM']]);
});

/** Makes the fake /proc say that `pid` belongs to another user, while `body` runs. */
async function foreignTo(proc, pid, body) {
  const real = fs.statSync;
  fs.statSync = (target, ...rest) => (String(target) === `${proc.dir}/${pid}` ? { uid: process.getuid() + 1 } : real(target, ...rest));
  try { await body(); } finally { fs.statSync = real; }
}

for (const code of ['EPERM', 'EIO']) {
  test(`another user's entry that always fails with ${code} does not keep the launch ids`, async () => {
    const proc = fakeProc({ 100002: {} });
    const port = fakeKill();
    const s = session([ID]);
    let got;
    await foreignTo(proc, 100002, () => failing('readFileSync', code, STAT(proc, 100002), async () => { got = await sweptOver(proc, s, port); }));
    assert.deepEqual([got.ids, got.signals, got.lines], [[], [], []]);
    assert.equal(port.clock.now(), 0, 'nothing to wait for');
  });
}

test('a known member whose pid now belongs to another user counts as ended, also when it cannot be read', async () => {
  const { memberAlive } = await import('../src/proc-launch.js');
  const proc = fakeProc({ 100002: {} });
  const member = { pid: 100002, start: '500' };
  await failing('readFileSync', 'EPERM', STAT(proc, 100002), async () => {
    assert.equal(memberAlive(member, proc.dir), true, 'still ours: it cannot be told');
    await foreignTo(proc, 100002, async () => assert.equal(memberAlive(member, proc.dir), false));
  });
});

test('an entry of our own user that cannot be read keeps the ids while it lasts, and the warning names it', async () => {
  const { launchProcesses } = await import('../src/proc-launch.js');
  const proc = fakeProc({ 100002: {} });
  const unsure = () => launchProcesses({ runIds: [ID], procRoot: proc.dir }).unsure;
  await warnings(() => failing('readFileSync', 'EIO', STAT(proc, 100002), async () => assert.equal(unsure(), true)));
  assert.equal(unsure(), false, 'a passing error leaves nothing behind');
  // The owner cannot be read either: it may be ours.
  await warnings(() => failing('statSync', 'EIO', (target) => target === `${proc.dir}/100002`,
    () => failing('readFileSync', 'EIO', STAT(proc, 100002), async () => assert.equal(unsure(), true))));
  let got;
  await failing('readFileSync', 'EIO', STAT(proc, 100002), async () => { got = await sweptOver(proc, session([ID]), fakeKill()); });
  assert.deepEqual(got.ids, [ID]);
  assert.match(got.lines.join('\n'), /cannot tell.*pid 100002.*EIO/);
});

test('a member that is another user\'s by the time of the recheck is not killed', async () => {
  const { stillMember } = await import('../src/proc-launch.js');
  const proc = fakeProc({ 100001: marked });
  assert.equal(stillMember({ pid: 100001, start: '500', descent: true }, { procRoot: proc.dir }), true);
  const port = fakeKill();
  const s = session([ID]);
  const real = fs.statSync;
  fs.statSync = (target, ...rest) => (port.sent.length && String(target) === `${proc.dir}/100001` ? { uid: process.getuid() + 1 } : real(target, ...rest));
  try { await sweptOver(proc, s, port); } finally { fs.statSync = real; }
  assert.deepEqual(port.sent.map((e) => e.signal), ['SIGTERM']);
});

// ---------- two sweeps of one session at a time (S3-01) ----------

/** A fake kill whose waits do not pass until `release()`. */
function gatedKill(onSignal) {
  const port = fakeKill(onSignal);
  const { sleep: tick } = port.clock;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  port.clock.sleep = async (ms) => { await gate; await tick(ms); };
  return { ...port, release };
}

test('a second sweep that ends while another is pending does not clear the launch ids', async () => {
  const { proc, root, s } = unmarkedSurvivor();
  const first = gatedKill();
  await warnings(async () => {
    const pendingOne = runner.sweepLaunches(s, [ID], root, { procRoot: proc.dir, kill: first.kill, clock: first.clock });
    // The second has no root, so it finds nothing of the unmarked process.
    assert.deepEqual((await sweptOver(proc, s, fakeKill())).ids, [ID], 'the first is still pending');
    first.release();
    await pendingOne;
  });
  assert.deepEqual(idsOf(s), [ID]);
});

test('the last sweep does not clear the ids of a process another one gave up on', async () => {
  const { proc, root, s } = unmarkedSurvivor();
  proc.write(100005, marked);
  const first = gatedKill();
  const second = gatedKill((pid) => { if (pid === 100005) proc.remove(pid); });
  await warnings(async () => {
    const one = runner.sweepLaunches(s, [ID], root, { procRoot: proc.dir, kill: first.kill, clock: first.clock });
    const two = runner.sweepLaunches(s, [ID], null, { procRoot: proc.dir, kill: second.kill, clock: second.clock });
    first.release();
    await one; // 100003 survived it
    second.release();
    await two; // which never saw 100003
  });
  assert.deepEqual(idsOf(s), [ID]);
  proc.remove(100003);
  proc.remove(100005);
  assert.deepEqual((await sweptOver(proc, s, fakeKill())).ids, [], 'an ended survivor keeps nothing');
});

test('the last sweep also clears what an earlier one found ended while it was pending', async () => {
  const later = '99999999-2222-4333-8444-555555555555';
  const proc = fakeProc({ 100001: marked });
  const s = session([ID]);
  const first = gatedKill((pid) => proc.remove(pid));
  const one = runner.sweepLaunches(s, [ID], null, { procRoot: proc.dir, kill: first.kill, clock: first.clock });
  sessions.update(s.id, { lastRunIds: [ID, later] });
  const second = fakeKill();
  await runner.sweepLaunches(s, [ID, later], null, { procRoot: proc.dir, kill: second.kill, clock: second.clock });
  first.release();
  await one;
  assert.deepEqual(idsOf(s), []);
});

// ---------- the server's own environment ----------

test('a server started from a pane does not keep that pane\'s AM_LAUNCH, which its children would inherit', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const runner = await import(${JSON.stringify(new URL('../src/runner.js', import.meta.url).href)});
    process.stdout.write(JSON.stringify([process.env.AM_LAUNCH ?? null, runner.TERM_ENV.AM_LAUNCH ?? null]), () => process.exit(0));
  `], { env: { ...process.env, AM_LAUNCH: ID }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  await new Promise((resolve) => child.on('close', resolve));
  assert.deepEqual(JSON.parse(out.slice(out.lastIndexOf('['))), [null, null]);
});

// ---------- the runner: real panes ----------

const pane = (name) => sessions.create({ name, cli: 'shell', path: '' });
const settle = (id) => Promise.all(runner.pendingSweeps(id));
const job = (dir, name, { env = '', prefix = '', term = 'die' } = {}) => `${env} ${prefix} '${process.execPath}' '${TREE}' '${dir}' '{"name":"${name}","hup":"ignore","term":"${term}"}' </dev/null >/dev/null 2>&1 &`;
const pidIn = async (dir, name) => {
  await until(() => fs.existsSync(`${dir}/${name}.pid`), name, 15_000);
  return Number(fs.readFileSync(`${dir}/${name}.pid`, 'utf8'));
};

test('a launch marks the pane with AM_LAUNCH and records it; a job outlives its CLI and a sweep ends it', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'job-'));
  // Like OpenCode's tool shells: AM_RUN_ID blanked, AM_LAUNCH kept. setsid leaves the session.
  fs.writeFileSync(HOOK, `${job(dir, 'nohup', { env: 'AM_RUN_ID=', prefix: 'setsid' })}\nwhile [ ! -f '${dir}/nohup.pid' ]; do read -t 0.05 <> <(:); done\nexit\n`);
  const s = pane('exits');
  runner.ensureRunning(s, 80, 24);
  const runId = runner.runIdOf(s.id);
  assert.deepEqual(idsOf(s), [runId]);
  const pid = await pidIn(dir, 'nohup');
  await until(() => !runner.isRunning(s.id), 'the CLI to exit', 15_000);
  assert.ok(fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`AM_LAUNCH=${runId}`));
  assert.ok(alive(pid));
  assert.equal(runner.stop(s.id), 'not-running', 'a stop of a session that is not running sweeps nothing');
  assert.ok(alive(pid));
  runner.sweepLeftovers(s.id);
  await settle(s.id);
  await until(() => !alive(pid), 'the job to die');
  assert.deepEqual(idsOf(s), []);
});

test('stopping a relaunched pane also ends a job an earlier launch left', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'job-'));
  fs.writeFileSync(HOOK, `${job(dir, 'a', { prefix: 'nohup' })}\nwhile [ ! -f '${dir}/a.pid' ]; do read -t 0.05 <> <(:); done\nexit\n`);
  const s = pane('relaunched');
  runner.ensureRunning(s, 80, 24);
  const first = runner.runIdOf(s.id);
  const a = await pidIn(dir, 'a');
  await until(() => !runner.isRunning(s.id), 'launch A to exit', 15_000);
  fs.writeFileSync(HOOK, `touch '${dir}/up'\n`);
  runner.ensureRunning(sessions.get(s.id), 80, 24);
  const second = runner.runIdOf(s.id);
  await until(() => fs.existsSync(`${dir}/up`), 'launch B', 15_000);
  assert.deepEqual(idsOf(s), [first, second]);
  assert.ok(alive(a), 'a relaunch sweeps nothing');
  assert.equal(runner.stop(s.id), 'sent');
  assert.equal(runner.pendingSweeps(s.id).length, 1);
  await settle(s.id);
  await until(() => !alive(a), "A's job to die");
  assert.deepEqual(idsOf(s), []);
  assert.deepEqual(runner.pendingSweeps(s.id), []);
});

test('a restart during the escalation leaves the new launch alive and its id recorded', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'job-'));
  // `set +m` keeps the child in the pane's group, so it gets the short escalation time.
  fs.writeFileSync(HOOK, `set +m\n${job(dir, 'child', { term: 'ignore' })}\nset -m\nwhile [ ! -f '${dir}/child.pid' ]; do read -t 0.05 <> <(:); done\n`);
  const s = pane('restarted');
  runner.ensureRunning(s, 80, 24);
  const first = runner.runIdOf(s.id);
  const child = await pidIn(dir, 'child');
  fs.writeFileSync(HOOK, `touch '${dir}/up'\n`);
  // Longer than a restart takes, so the sweep is still pending when the new pane starts.
  process.env.AM_STOP_ESCALATE_MS = '3000';
  try { await runner.restart(sessions.get(s.id)); } finally { process.env.AM_STOP_ESCALATE_MS = '200'; }
  assert.equal(runner.pendingSweeps(s.id).length, 1);
  const second = runner.runIdOf(s.id);
  assert.notEqual(second, first);
  assert.ok(alive(child), 'the restart did not wait for the sweep');
  await until(() => fs.existsSync(`${dir}/up`), 'the new launch', 15_000);
  await settle(s.id);
  await until(() => !alive(child), 'the old child to die');
  assert.ok(runner.isRunning(s.id));
  assert.deepEqual(idsOf(s), [second]);
  runner.stop(s.id);
  await settle(s.id);
});

test('past 20 recorded launches the ids without a live process are dropped, never a live one', async () => {
  const live = await launch({ ...STUBBORN });
  const dead = Array.from({ length: 19 }, () => crypto.randomUUID());
  fs.writeFileSync(HOOK, '');
  const s = pane('many');
  sessions.update(s.id, { lastRunIds: [live.runId, ...dead] });
  runner.ensureRunning(sessions.get(s.id), 80, 24);
  assert.deepEqual(idsOf(s), [live.runId, runner.runIdOf(s.id)]);
  runner.stop(s.id);
  await until(() => !runner.isRunning(s.id) && !runner.runIdOf(s.id), 'the pane to stop');
  process.kill(live.root.pid, 'SIGKILL');
});

test('past 20 recorded launches, a host without /proc keeps the newest 20; a listing that fails for now keeps all', async () => {
  fs.writeFileSync(HOOK, '');
  const notADir = path.join(TMP, 'not-a-proc');
  fs.writeFileSync(notADir, '');
  for (const [procRoot, kept] of [[path.join(TMP, 'no-proc'), 20], [notADir, 26]]) {
    const old = Array.from({ length: 25 }, () => crypto.randomUUID());
    const s = pane(`unlisted-${kept}`);
    sessions.update(s.id, { lastRunIds: old });
    runner.setTestPorts({ procRoot });
    const lines = await warnings(() => runner.ensureRunning(sessions.get(s.id), 80, 24));
    runner.setTestPorts({ procRoot: undefined });
    assert.deepEqual(idsOf(s), [...old, runner.runIdOf(s.id)].slice(-kept), lines.join('\n'));
    runner.stop(s.id);
    await until(() => !runner.isRunning(s.id), 'the pane to stop');
    await settle(s.id);
  }
});

// ---------- the server: session answers, archive and delete ----------

async function withServer(records, body) {
  const { nativeFetch } = await import('./native-client.mjs');
  const { freePort } = await import('./free-port.mjs');
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(TMP, 'server-'));
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(records));
  const { SPACE_ID, AM_DISTRIBUTE_SKILLS, ...env } = process.env;
  const guard = new URL('./kill-guard.mjs', import.meta.url).href;
  const server = spawn(process.execPath, ['--import', guard, 'src/index.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...env, PORT: String(port), DATA_DIR: dataDir, BIND_HOST: '127.0.0.1', AM_BASHRC: '/nonexistent', AM_ALLOW_MISSING_ORIGIN: '1', AM_CLAUDE_MODEL_PROBE: '0', AM_VIBE_SPAWN_GUARD: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => server.once('exit', resolve));
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const api = async (method, route, payload) => {
    const res = await nativeFetch(`http://127.0.0.1:${port}${route}${route.includes('?') ? '&' : '?'}from=operator`,
      { method, headers: { 'content-type': 'application/json' }, ...(payload ? { body: JSON.stringify(payload) } : {}) });
    const text = await res.text();
    assert.ok(res.ok, `${method} ${route} answered ${res.status} ${text}`);
    return JSON.parse(text);
  };
  const stored = (id) => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8')).find((r) => r.id === id);
  try {
    let up = false;
    for (let i = 0; i < 200 && !up; i++) {
      up = await nativeFetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok).catch(() => false);
      if (!up) await sleep(100);
    }
    assert.ok(up, `the server did not start:\n${log}`);
    await body({ api, stored });
  } finally {
    server.kill('SIGKILL');
    await exited;
  }
}

const record = (id, extra) => ({ id, name: id, cli: 'shell', path: '', sessionUuid: crypto.randomUUID(), createdAt: new Date().toISOString(), everStarted: true, ...extra });

test('session answers leave lastRunIds out; archive and delete without a pane sweep the recorded launches', async () => {
  const archived = await launch({ hup: 'ignore' });
  const deleted = await launch({ hup: 'ignore' });
  await withServer([
    record('to-archive', { lastRunIds: [archived.runId] }),
    record('to-delete', { lastRunIds: [deleted.runId], archivedAt: new Date().toISOString() }),
    record('kept', { lastRunIds: [crypto.randomUUID()] }),
  ], async ({ api, stored }) => {
    const clean = (answer, what) => assert.ok(!('lastRunIds' in answer), `${what} carries lastRunIds`);
    for (const s of (await api('GET', '/api/tree')).sessions) clean(s, 'the listing');
    clean(await api('POST', '/api/sessions/kept/pin'), 'pin');
    clean(await api('POST', '/api/sessions/kept/unpin'), 'unpin');
    clean(await api('PUT', '/api/sessions/kept', { name: 'renamed' }), 'rename');
    clean(await api('POST', '/api/sessions/kept/unarchive'), 'unarchive');
    clean(await api('POST', '/api/sessions', { name: 'new', cli: 'shell' }), 'create');
    assert.equal(stored('kept').lastRunIds.length, 1, 'the record keeps them');
    assert.ok(alive(archived.root.pid) && alive(deleted.root.pid));

    clean(await api('POST', '/api/sessions/to-archive/archive'), 'archive');
    await until(() => !alive(archived.root.pid), 'the archived session leftovers to die');
    await until(() => stored('to-archive').lastRunIds.length === 0, 'the ids to be cleared');
    assert.ok(alive(deleted.root.pid));

    await api('DELETE', '/api/sessions/to-delete');
    await until(() => !alive(deleted.root.pid), 'the deleted session leftovers to die');
  });
});

// ---------- run ----------

// The sweep's timers are unref'd; keep the test alive while it awaits one.
const keepAlive = setInterval(() => {}, 1000);
function reap() {
  const marked = fs.readdirSync('/proc').map(Number).filter((pid) => {
    if (!pid || pid === process.pid) return false;
    try { return fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`STOP_ESCALATION_RUN=${MARK}`); } catch { return false; }
  });
  for (const pid of [...marked, ...unmarked.filter((p) => stat(p.pid)?.start === p.start).map((p) => p.pid)]) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
  return marked;
}
let failed = 0;
const reaped = [];
const only = process.argv[2];
if (!runner.ghosttyReady()) console.log('SKIP the runner tests (libghostty-vt unavailable)');
for (const { name, fn } of tests.filter((t) => !only || t.name.includes(only))) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(e.stack || e).split('\n').slice(0, 5).join('\n     ')}`);
  }
  reaped.push(...reap());
}
// A killed process may still be writing: the folder goes only once all have exited.
await until(() => !reaped.some(alive), 'the processes of this file to exit');
clearInterval(keepAlive);
fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10 });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

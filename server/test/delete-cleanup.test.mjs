// Delete blocks the relaunch, waits for the exit, the sweeps and the last history write, removes
// the history file and forgets the id (REQ-7, plan flow F9).
//
// The sweep is injected through runner.setTestPorts, so nothing here waits a real kill time.
// Every real signal goes through kill-guard.mjs.
//
// Run with: node test/delete-cleanup.test.mjs [part of a test name]
import './kill-guard.mjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'am-delete-cleanup-'));
// The shell pane reads AM_BASHRC as its rcfile, so a test sets a pane's traps through it.
const RC = path.join(TMP, 'rc.bashrc');
const HOOK = path.join(TMP, 'hook.sh');
fs.writeFileSync(RC, `[ -f '${HOOK}' ] && . '${HOOK}'\n`);
const rc = (text = '') => fs.writeFileSync(HOOK, `${text}\n`);
rc();
Object.assign(process.env, {
  DATA_DIR: path.join(TMP, 'data'), AM_BASHRC: RC, AM_STOP_ESCALATE_MS: '1500', AM_HISTORY_SAVE_MS: '50',
  CLAUDE_CONFIG_DIR: path.join(TMP, 'claude-cfg'), CODEX_HOME: path.join(TMP, 'codex-home'),
  HOME: path.join(TMP, 'home'),
});
fs.mkdirSync(process.env.HOME, { recursive: true });
// Marks what this file starts, so the cleanup touches nothing else.
const MARK = `am-delete-cleanup=${crypto.randomUUID()}`;
process.env.DELETE_CLEANUP_RUN = MARK;

const cfg = await import('../src/config.js');
const sessions = await import('../src/sessions.js');
const runner = await import('../src/runner.js');
const { codexBindings } = await import('../src/codex-context.js');
const { SessionRuntime } = await import('../src/session-runtime.js');
const { procStat } = await import('../src/proc-launch.js');
cfg.ensureDirs();
sessions.init();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, what, ms = 15_000) {
  for (const end = Date.now() + ms; !(await cond());) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await sleep(20);
  }
}
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const historyFile = (dataDir, id) => path.join(dataDir, 'state', 'terminal-history', `${id}.json`);
const history = (id) => historyFile(process.env.DATA_DIR, id);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------- the runner, in this process ----------

const pane = async (name, hook = '') => {
  // The lines after the hook put a saved line in scrollback once the hook has run.
  rc(`${hook}\nseq 60`);
  const s = sessions.create({ name, cli: 'shell', path: '' });
  runner.ensureRunning(s, 80, 24);
  await until(() => fs.existsSync(history(s.id)) && fs.readFileSync(history(s.id), 'utf8').includes('"30"'), 'the rc file in the history');
  return sessions.get(s.id);
};
// As the real sweep does once nothing of a launch runs: its ids leave the record.
const ended = (id, ids) => {
  const record = sessions.get(id);
  if (record?.lastRunIds) sessions.update(id, { lastRunIds: record.lastRunIds.filter((each) => !ids.includes(each)) });
};
const sweepsWith = (sweep) => runner.setTestPorts({ sweepLaunches: (session, ids, root) => { root?.hangup(); return sweep().then(() => ended(session.id, ids)); } });
const remove = (id) => () => sessions.remove(id);

test('while a delete runs, no launch and no second delete; a failed removal clears the mark', async () => {
  sweepsWith(() => Promise.resolve());
  const s = sessions.create({ name: 'marked', cli: 'shell', path: '' });
  const gate = deferred();
  const first = runner.withDeletion(s.id, async () => { await gate.promise; throw new Error('removal failed'); });
  assert.throws(() => runner.ensureRunning(s, 80, 24), { code: 'session-deleting', statusCode: 409 });
  assert.throws(() => runner.refuseWhileDeleting(s.id), { code: 'session-deleting' });
  await assert.rejects(runner.withDeletion(s.id, remove(s.id)), { code: 'session-deleting' });
  gate.resolve();
  await assert.rejects(first, /removal failed/);
  runner.refuseWhileDeleting(s.id);
});

test('a stop that throws clears the mark and removes nothing', async () => {
  const s = sessions.create({ name: 'shared', cli: 'codex', path: '' });
  codexBindings.bind({ session: s, threadId: crypto.randomUUID(), endpointId: 'a'.repeat(64), cwd: TMP, expectedRevision: 0 });
  let removed = false;
  await assert.rejects(runner.withDeletion(s.id, () => { removed = true; }), { code: 'codex-shared-stop-unsupported' });
  assert.equal(removed, false);
  runner.refuseWhileDeleting(s.id);
});

test('a running pane exits before its history is removed, and the runner forgets the id', async () => {
  sweepsWith(() => Promise.resolve());
  const s = await pane('running', "trap 'seq 60; exit' HUP");
  assert.ok(runner.launchedThisBoot(s.id));
  await runner.withDeletion(s.id, remove(s.id));
  assert.ok(!fs.existsSync(history(s.id)), 'no history file');
  assert.equal(runner.launchedThisBoot(s.id), false);
  assert.equal(runner.runIdOf(s.id), null);
});

test('a pane that does not exit in time loses its record, and its exit removes the file again', async () => {
  sweepsWith(() => Promise.resolve());
  // The shell ignores the hangup and writes only after the delete has removed the record.
  const go = path.join(TMP, 'go');
  // Still inside its rcfile, so the ignored hangup does not end it.
  const pidFile = path.join(TMP, 'stubborn.pid');
  const s = await pane('stubborn', `seq 60; trap '' HUP; echo $$ > '${pidFile}'; while [ ! -f '${go}' ]; do sleep 0.05; done; seq 70; sleep 30`);
  const alive = () => fs.existsSync(`/proc/${Number(fs.readFileSync(pidFile, 'utf8'))}`);
  await runner.withDeletion(s.id, remove(s.id), { exitLimitMs: 100 });
  assert.equal(sessions.get(s.id), null);
  assert.ok(alive(), 'the pane outlived the delete');
  fs.writeFileSync(go, '');
  await until(() => fs.existsSync(history(s.id)), 'the late write that brings the file back');
  await until(() => !alive(), 'the escalation to end the pane');
  await until(() => !fs.existsSync(history(s.id)), 'its removal after the exit flush', 3000);
});

test('a pane that was only stopped keeps its history file', async () => {
  sweepsWith(() => Promise.resolve());
  const s = await pane('stopped');
  runner.stop(s.id);
  await sleep(500); // the pane exits on the hangup and saves once more
  assert.ok(fs.existsSync(history(s.id)));
});

test('a sweep that never settles does not hold the delete: it is refused and the record stays', async () => {
  sweepsWith(() => new Promise(() => {}));
  const s = await pane('hung-sweep');
  await assert.rejects(runner.withDeletion(s.id, remove(s.id), { sweepLimitMs: 100 }), { code: 'session-sweep-pending', statusCode: 409 });
  assert.ok(sessions.get(s.id), 'the record and its launch ids stay while a process may need SIGKILL');
  assert.equal(sessions.get(s.id).lastRunIds.length, 1);
  assert.ok(fs.existsSync(history(s.id)));
  runner.refuseWhileDeleting(s.id);
});

test('a history write that never settles does not hold the delete, and is undone if it lands', async () => {
  sweepsWith(() => Promise.resolve());
  const writeFile = fs.promises.writeFile;
  const gate = deferred();
  const s = await pane('hung-write', "trap 'seq 60; exit' HUP");
  fs.promises.writeFile = async (file, ...args) => {
    if (String(file).includes(s.id)) await gate.promise;
    return writeFile(file, ...args);
  };
  try {
    await runner.withDeletion(s.id, remove(s.id), { historyLimitMs: 100 });
    assert.equal(sessions.get(s.id), null);
    assert.ok(!fs.existsSync(history(s.id)));
    gate.resolve();
    await sleep(300);
    assert.ok(!fs.existsSync(history(s.id)), 'the late write is removed as well');
  } finally { fs.promises.writeFile = writeFile; gate.resolve(); }
});

test('a history file that cannot be removed does not keep the session', async () => {
  sweepsWith(() => Promise.resolve());
  const s = sessions.create({ name: 'unremovable', cli: 'shell', path: '' });
  fs.mkdirSync(path.join(history(s.id), 'in-the-way'), { recursive: true }); // rm without `recursive` refuses a folder
  await runner.withDeletion(s.id, remove(s.id));
  assert.equal(sessions.get(s.id), null);
});

test('the session runtime forgets the id, also with a status check in flight', async () => {
  const status = deferred();
  const runtime = new SessionRuntime({ codex: { status: () => status.promise }, bindings: { forSession: () => null } });
  const session = { id: 'shared-1', cli: 'codex', codexSharedOnly: true };
  runtime.states.set(session.id, { status: 'idle', at: 0 });
  const pending = runtime.refresh(session);
  runtime.forget(session.id);
  status.resolve({ status: 'idle' });
  await pending;
  assert.equal(runtime.states.has(session.id), false);
  assert.equal(runtime.checks.size, 0);
});

test('a stop hands the sweep the pane root with its start time', async () => {
  const roots = [];
  runner.setTestPorts({ sweepLaunches: (session, ids, root) => { roots.push(root); root?.hangup(); return Promise.resolve().then(() => ended(session.id, ids)); } });
  const s = await pane('rooted');
  const pid = runner.idlePane(s).rootPid;
  const start = procStat(pid).start;
  runner.stop(s.id);
  assert.deepEqual([roots[0].pid, roots[0].start], [pid, start]);
  await until(() => !runner.isRunning(s.id), 'the pane to stop');
});

// The real sweep over a /proc that cannot be read; no pane runs, so nothing is signalled.
async function unlistable(procRoot, body) {
  const calls = [];
  runner.setTestPorts({ procRoot, sweepLaunches: (session, ids, root) => { calls.push(ids); return runner.sweepLaunches(session, ids, root, { procRoot }); } });
  const { warn } = console;
  console.warn = () => {};
  try { await body(calls); } finally { console.warn = warn; runner.setTestPorts({ procRoot: undefined }); }
}
const leftover = (name) => {
  const s = sessions.create({ name, cli: 'shell', path: '' });
  sessions.update(s.id, { lastRunIds: [crypto.randomUUID()] });
  return sessions.get(s.id);
};

test('a sweep that could not list refuses the delete and keeps record and ids; a retry sweeps again', async () => {
  const s = leftover('unlisted');
  const notADir = path.join(TMP, 'not-a-proc');
  fs.writeFileSync(notADir, '');
  await unlistable(notADir, async (calls) => {
    await assert.rejects(runner.withDeletion(s.id, remove(s.id)), { code: 'session-sweep-pending', statusCode: 409 });
    assert.deepEqual(sessions.get(s.id)?.lastRunIds, s.lastRunIds);
    await assert.rejects(runner.withDeletion(s.id, remove(s.id)), { code: 'session-sweep-pending' });
    assert.equal(calls.length, 2);
  });
  sweepsWith(() => Promise.resolve());
  await runner.withDeletion(s.id, remove(s.id));
  assert.equal(sessions.get(s.id), null);
});

test('a host without /proc, where nothing can ever be listed, still deletes', async () => {
  const s = leftover('no-proc');
  await unlistable(path.join(TMP, 'no-proc'), () => runner.withDeletion(s.id, remove(s.id)));
  assert.equal(sessions.get(s.id), null);
});

// The real sweep over a made-up /proc that holds one entry of another user which can never be read.
for (const code of ['EPERM', 'EIO']) {
  test(`another user's /proc entry that always fails with ${code} does not keep a session from being deleted`, async () => {
    const procRoot = fs.mkdtempSync(path.join(TMP, 'proc-'));
    fs.mkdirSync(path.join(procRoot, '100002'));
    const s = leftover(`foreign-${code}`);
    const { readFileSync, statSync } = fs;
    fs.readFileSync = (target, ...rest) => {
      if (String(target) === `${procRoot}/100002/stat`) throw Object.assign(new Error(`synthetic ${code}`), { code });
      return readFileSync(target, ...rest);
    };
    fs.statSync = (target, ...rest) => (String(target) === `${procRoot}/100002` ? { uid: process.getuid() + 1 } : statSync(target, ...rest));
    let now = 0;
    const clock = { now: () => now, sleep: async (ms) => { now += ms; } };
    const { warn } = console;
    console.warn = () => {};
    runner.setTestPorts({ procRoot, sweepLaunches: (session, ids, root) => runner.sweepLaunches(session, ids, root, { procRoot, clock }) });
    try { await runner.withDeletion(s.id, remove(s.id)); } finally {
      Object.assign(fs, { readFileSync, statSync });
      console.warn = warn;
      runner.setTestPorts({ procRoot: undefined });
    }
    assert.equal(sessions.get(s.id), null);
  });
}

test('a delete refuses a survivor whose launch id left the record, until it has ended', async () => {
  const procRoot = fs.mkdtempSync(path.join(TMP, 'proc-'));
  const s = leftover('dropped-id');
  const dir = path.join(procRoot, '100002');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'stat'), `100002 (job) S 1 100002 100002 ${'0 '.repeat(15)}500 0\n`);
  fs.writeFileSync(path.join(dir, 'environ'), `AM_LAUNCH=${s.lastRunIds[0]}\0`);
  fs.writeFileSync(path.join(dir, 'cmdline'), 'job\0');
  let now = 0;
  const clock = { now: () => now, sleep: async (ms) => { now += ms; } };
  const { warn } = console;
  console.warn = () => {};
  runner.setTestPorts({ procRoot, sweepLaunches: (session, ids, root) => runner.sweepLaunches(session, ids, root, { procRoot, clock, kill: () => {} }) });
  try {
    await assert.rejects(runner.withDeletion(s.id, remove(s.id)), { code: 'session-sweep-pending' });
    // As a later launch does past its limit, for an id whose processes carry no marker.
    sessions.update(s.id, { lastRunIds: [] });
    await assert.rejects(runner.withDeletion(s.id, remove(s.id)), { code: 'session-sweep-pending', statusCode: 409 });
    fs.rmSync(dir, { recursive: true });
    await runner.withDeletion(s.id, remove(s.id));
  } finally {
    console.warn = warn;
    runner.setTestPorts({ procRoot: undefined });
  }
  assert.equal(sessions.get(s.id), null);
});

// ---------- the server, with an injected sweep ----------

// Loaded into the server with --import: the sweep ports, and a slow history write, both steered
// over IPC. Nothing else in the server can turn them on.
const hookFile = path.join(TMP, 'hook.mjs');
fs.writeFileSync(hookFile, `
  import fs from 'node:fs';
  let hold = false, keep = false, slowMs = 0, sweeps = 0, fake, launchedThisBoot;
  const held = [];
  // Installed on the first message, so the runner is not loaded ahead of the server's own graph:
  // libghostty's binding then aborts Node on the first terminal.
  const install = async () => {
    const runner = await import(${JSON.stringify(new URL('../src/runner.js', import.meta.url).href)});
    const sessions = await import(${JSON.stringify(new URL('../src/sessions.js', import.meta.url).href)});
    launchedThisBoot = runner.launchedThisBoot;
    // As the real sweep does once nothing of a launch runs: its ids leave the record.
    const ended = (id, ids) => {
      const record = sessions.get(id);
      if (record?.lastRunIds) sessions.update(id, { lastRunIds: record.lastRunIds.filter((each) => !ids.includes(each)) });
    };
    runner.setTestPorts({ sweepLaunches: (session, ids, root) => {
      sweeps++;
      root?.hangup();
      // The real sweep over a made-up /proc, with no signal sent and no real waiting.
      if (fake) {
        let now = 0;
        return runner.sweepLaunches(session, ids, root, { procRoot: fake, kill: () => {}, clock: { now: () => now, sleep: async (ms) => {
          if (hold) await new Promise((resolve) => held.push(resolve)); // a held sweep stays pending
          now += ms;
        } } });
      }
      const done = hold ? new Promise((resolve) => held.push(resolve)) : Promise.resolve();
      const keeps = keep; // a sweep that could not finish leaves the ids
      return done.then(() => { if (!keeps) ended(session.id, ids); });
    } });
  };
  const writeFile = fs.promises.writeFile;
  fs.promises.writeFile = async (file, ...args) => {
    if (slowMs && String(file).includes('terminal-history')) await new Promise((r) => setTimeout(r, slowMs));
    return writeFile(file, ...args);
  };
  process.on('message', async (m) => {
    if (m.install) await install();
    if (m.fake !== undefined) {
      fake = m.fake || undefined;
      (await import(${JSON.stringify(new URL('../src/runner.js', import.meta.url).href)})).setTestPorts({ procRoot: fake });
    }
    if (m.hold !== undefined) hold = m.hold;
    if (m.keep !== undefined) keep = m.keep;
    if (m.slowMs !== undefined) slowMs = m.slowMs;
    if (m.release) held.splice(0).forEach((resolve) => resolve());
    process.send({ reply: m.n, held: held.length, sweeps, launched: m.id ? launchedThisBoot(m.id) : undefined });
  });
`);

let server;
async function startServer() {
  const { nativeFetch } = await import('./native-client.mjs');
  const { freePort } = await import('./free-port.mjs');
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(TMP, 'server-'));
  const { SPACE_ID, AM_DISTRIBUTE_SKILLS, ...env } = process.env;
  const child = spawn(process.execPath, ['--import', new URL('./kill-guard.mjs', import.meta.url).href, '--import', hookFile, 'src/index.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...env, PORT: String(port), DATA_DIR: dataDir, BIND_HOST: '127.0.0.1', AM_STOP_ESCALATE_MS: '1500', AM_INPUT_READY_QUIET_MS: '150', AM_ALLOW_MISSING_ORIGIN: '1', AM_CLAUDE_MODEL_PROBE: '0', AM_VIBE_SPAWN_GUARD: '0' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const api = async (method, route, body) => {
    const res = await nativeFetch(`http://127.0.0.1:${port}${route}${route.includes('?') ? '&' : '?'}from=operator`,
      { method, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000), ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  let seq = 0;
  const tell = (message) => new Promise((resolve) => {
    const n = ++seq;
    const onReply = (m) => { if (m.reply === n) { child.off('message', onReply); resolve(m); } };
    child.on('message', onReply);
    child.send({ ...message, n });
  });
  let up = false;
  for (let i = 0; i < 300 && !up; i++) {
    up = await nativeFetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok).catch(() => false);
    if (!up) await sleep(100);
  }
  assert.ok(up, `the server did not start:\n${log}`);
  await tell({ install: true });
  const ok = async (method, route, body) => {
    const res = await api(method, route, body);
    assert.ok(res.status < 300, `${method} ${route} answered ${res.status} ${JSON.stringify(res.body)}\n${log.slice(-1500)}`);
    return res.body;
  };
  const row = async (id) => (await ok('GET', '/api/tree')).sessions.find((s) => s.id === id);
  const stored = (id) => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8')).find((s) => s.id === id);
  return {
    child, api, ok, tell, row, stored, dataDir, log: () => log,
    file: (id) => historyFile(dataDir, id),
    create: async (name) => (await ok('POST', '/api/sessions', { name, cli: 'shell', path: '' })).id,
    // Start the pane (or start it again) and wait until this launch's command is saved: the
    // history file holds scrollback only, hence the lines after the marker.
    run: async (id) => {
      const ran = () => {
        try { return fs.readFileSync(historyFile(dataDir, id), 'utf8').split('ran-42').length; } catch { return 1; }
      };
      const before = ran();
      // An archived pane may still be closing: until it has exited, a prompt is refused and nothing is typed.
      await until(async () => {
        const res = await api('POST', `/api/sessions/${id}/input`, { text: 'echo ran-$((40+2)); seq 60' });
        if (res.status === 409 && res.body?.error === 'session is not running') return false;
        assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
        return true;
      }, 'the pane to take the command');
      await until(() => ran() > before, 'the command in the history file');
    },
    archive: async (id) => {
      await ok('POST', `/api/sessions/${id}/archive`);
      await until(async () => !(await row(id)).terminalRunning, 'the pane to exit');
    },
  };
}
const withServer = (fn) => async () => {
  server ||= await startServer();
  rc();
  await server.tell({ hold: false, keep: false, slowMs: 0, fake: '', release: true });
  await fn(server);
};
const settledFlag = (promise) => {
  const state = { done: false };
  promise.finally(() => { state.done = true; });
  return state;
};
const refused = (res, what) => {
  assert.equal(res.status, 409, `${what}: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.code, 'session-deleting', what);
};

test('delete keeps its checks, and with nothing left running answers at once', withServer(async (s) => {
  const id = await s.create('plain');
  const early = await s.api('DELETE', `/api/sessions/${id}`);
  assert.deepEqual([early.status, early.body.code], [409, 'not-archived']);
  const t0 = Date.now();
  await s.ok('DELETE', `/api/sessions/${id}?ifNeverStarted=1`);
  assert.ok(Date.now() - t0 < 1000);
  const ran = await s.create('ran');
  await s.run(ran);
  const claimed = await s.api('DELETE', `/api/sessions/${ran}?ifNeverStarted=1`);
  assert.deepEqual([claimed.status, claimed.body.error], [409, 'session has already started']);
  await s.archive(ran);
  const t1 = Date.now();
  await s.ok('DELETE', `/api/sessions/${ran}`);
  assert.ok(Date.now() - t1 < 1000);
  assert.ok(!fs.existsSync(s.file(ran)));
  assert.equal((await s.tell({ id: ran })).launched, false, 'the runner holds no entry');
}));

test('deleting a relaunched, running pane leaves no history file, also when the exit flush is slow', withServer(async (s) => {
  rc("trap 'seq 60; exit' HUP");
  const id = await s.create('slow-exit');
  await s.run(id);
  await s.archive(id);
  await s.run(id); // a prompt relaunches an archived session
  assert.equal((await s.row(id)).terminalRunning, true);
  await s.tell({ slowMs: 700 });
  const t0 = Date.now();
  await s.ok('DELETE', `/api/sessions/${id}`);
  assert.ok(Date.now() - t0 >= 600, 'the delete waited for the write');
  await sleep(900);
  assert.ok(!fs.existsSync(s.file(id)));
  assert.equal(s.stored(id), undefined);
}));

test('a delete just after an archive, with its last write still pending, leaves no history file', withServer(async (s) => {
  rc("trap 'seq 60; exit' HUP");
  const id = await s.create('just-archived');
  await s.run(id);
  await s.tell({ slowMs: 700 });
  await s.archive(id); // the host is gone; its last write is still running
  await s.ok('DELETE', `/api/sessions/${id}`);
  await sleep(900);
  assert.ok(!fs.existsSync(s.file(id)));
}));

test('during the delete a prompt, a restore, a rename, a pin and a second delete are refused', withServer(async (s) => {
  const id = await s.create('refusing');
  await s.run(id);
  await s.archive(id);
  rc("trap '' HUP"); // the pane lives until the escalation
  await s.run(id);
  const deleting = s.api('DELETE', `/api/sessions/${id}`);
  const state = settledFlag(deleting);
  await sleep(200);
  assert.equal((await s.row(id)).terminalRunning, false);
  refused(await s.api('POST', `/api/sessions/${id}/input`, { text: 'too late' }), 'a prompt before the pane exited');
  refused(await s.api('POST', `/api/sessions/${id}/unarchive`), 'restore');
  refused(await s.api('PUT', `/api/sessions/${id}`, { name: 'other' }), 'rename');
  refused(await s.api('POST', `/api/sessions/${id}/pin`), 'pin');
  refused(await s.api('DELETE', `/api/sessions/${id}`), 'second delete');
  assert.equal(state.done, false, 'all of it while the delete was still open');
  assert.equal((await deleting).status, 200);
  assert.ok(!fs.existsSync(s.file(id)));
}));

test('the record and its launch ids stay until the sweep is done; then the delete answers', withServer(async (s) => {
  const id = await s.create('held');
  await s.run(id);
  await s.tell({ keep: true });
  await s.archive(id); // its sweep leaves the id, so the delete has something to sweep
  await s.tell({ hold: true, keep: false });
  const deleting = s.api('DELETE', `/api/sessions/${id}`);
  const state = settledFlag(deleting);
  await until(async () => (await s.tell({})).held === 1, 'the sweep to start');
  await sleep(300);
  assert.equal(state.done, false);
  assert.equal(s.stored(id).lastRunIds.length, 1, 'the record keeps its ids');
  refused(await s.api('PUT', `/api/sessions/${id}`, { name: 'other' }), 'rename');
  const t0 = Date.now();
  await s.tell({ release: true });
  assert.equal((await deleting).status, 200);
  assert.ok(Date.now() - t0 < 1000, 'as soon as the sweep ended');
  assert.equal(s.stored(id), undefined);
}));

test('a delete waits for the sweep an earlier archive left pending', withServer(async (s) => {
  const id = await s.create('earlier');
  await s.run(id);
  await s.tell({ hold: true });
  await s.archive(id); // its sweep stays pending
  await s.tell({ hold: false }); // the delete's own sweep ends at once
  const deleting = s.api('DELETE', `/api/sessions/${id}`);
  const state = settledFlag(deleting);
  await sleep(500);
  assert.equal(state.done, false, 'still waiting for the archive sweep');
  assert.ok(s.stored(id));
  await s.tell({ release: true });
  assert.equal((await deleting).status, 200);
  assert.equal(s.stored(id), undefined);
}));

test('archive and delete refuse while a process a sweep gave up on still runs, and not after it ended', withServer(async (s) => {
  const id = await s.create('survivor');
  await s.run(id);
  const [runId] = s.stored(id).lastRunIds;
  const procRoot = fs.mkdtempSync(path.join(TMP, 'proc-'));
  fs.mkdirSync(path.join(procRoot, '100002'));
  fs.writeFileSync(path.join(procRoot, '100002', 'stat'), `100002 (job) S 1 100002 100002 ${'0 '.repeat(15)}500 0\n`);
  fs.writeFileSync(path.join(procRoot, '100002', 'environ'), `AM_LAUNCH=${runId}\0`);
  fs.writeFileSync(path.join(procRoot, '100002', 'cmdline'), 'job\0');
  await s.tell({ fake: procRoot });
  await s.archive(id); // its sweep gives up on 100002
  await until(() => s.log().includes('processes still run after SIGKILL, keeping the launch ids: 100002'), 'the sweep to give up');
  for (const [method, route] of [['POST', `/api/sessions/${id}/archive`], ['DELETE', `/api/sessions/${id}`]]) {
    const res = await s.api(method, route);
    assert.deepEqual([res.status, res.body.code], [409, 'session-sweep-pending'], method);
  }
  fs.rmSync(path.join(procRoot, '100002'), { recursive: true });
  await s.ok('POST', `/api/sessions/${id}/archive`);
  await s.ok('DELETE', `/api/sessions/${id}`);
}));

// A session whose archive left a process that no sweep can end, with that process in a made-up /proc.
const GAVE_UP = 'processes still run after SIGKILL, keeping the launch ids: 100002';
const REFUSED = /the session is stopped but not archived\. The server log's \[sweep\] line names the process.*try the archive again in some seconds/;
const gaveUps = (s) => s.log().split(GAVE_UP).length - 1;
async function withSurvivor(s, name) {
  const id = await s.create(name);
  await s.run(id);
  const [runId] = s.stored(id).lastRunIds;
  const procRoot = fs.mkdtempSync(path.join(TMP, 'proc-'));
  const dir = path.join(procRoot, '100002');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'stat'), `100002 (job) S 1 100002 100002 ${'0 '.repeat(15)}500 0\n`);
  fs.writeFileSync(path.join(dir, 'environ'), `AM_LAUNCH=${runId}\0`);
  fs.writeFileSync(path.join(dir, 'cmdline'), 'job\0');
  await s.tell({ fake: procRoot });
  const before = gaveUps(s);
  await s.archive(id);
  await until(() => gaveUps(s) > before, 'the sweep to give up');
  await s.ok('POST', `/api/sessions/${id}/unarchive`);
  return { id, dir };
}
async function refusedArchive(s, id) {
  const res = await s.api('POST', `/api/sessions/${id}/archive`);
  assert.deepEqual([res.status, res.body.code], [409, 'session-sweep-pending'], JSON.stringify(res.body));
  assert.match(res.body.error, REFUSED);
  assert.equal(s.stored(id).archivedAt, undefined, 'not archived');
}

test('a refused archive stops the pane that was started again, and the repeat succeeds once the survivor ended', withServer(async (s) => {
  const { id, dir } = await withSurvivor(s, 'restarted-survivor');
  await s.run(id);
  assert.equal((await s.row(id)).terminalRunning, true);
  const before = (await s.tell({})).sweeps;
  const gone = gaveUps(s);
  await refusedArchive(s, id);
  await until(async () => !(await s.row(id)).terminalRunning, 'the pane to be stopped');
  await until(() => gaveUps(s) > gone, 'the new sweep');
  assert.equal((await s.tell({})).sweeps - before, 1, 'the sweep of that stop');
  fs.rmSync(dir, { recursive: true });
  await s.ok('POST', `/api/sessions/${id}/archive`);
  assert.ok(s.stored(id).archivedAt);
}));

test('repeated refused archives start one sweep while it is pending, and still stop a pane started meanwhile', withServer(async (s) => {
  const { id, dir } = await withSurvivor(s, 'clicked-often');
  const before = (await s.tell({})).sweeps;
  await s.tell({ hold: true });
  for (let i = 0; i < 4; i++) await refusedArchive(s, id);
  assert.equal((await s.tell({})).sweeps - before, 1);
  await s.run(id);
  await refusedArchive(s, id);
  await until(async () => !(await s.row(id)).terminalRunning, 'the pane to be stopped');
  assert.equal((await s.tell({})).sweeps - before, 2);
  fs.rmSync(dir, { recursive: true });
  await s.tell({ hold: false, release: true });
  await s.ok('POST', `/api/sessions/${id}/archive`);
}));

test('a survivor is swept again also when its launch id left the record', async () => {
  const procRoot = fs.mkdtempSync(path.join(TMP, 'proc-'));
  const s = leftover('swept-again');
  const dir = path.join(procRoot, '100002');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'stat'), `100002 (job) S 1 100002 100002 ${'0 '.repeat(15)}500 0\n`);
  fs.writeFileSync(path.join(dir, 'environ'), `AM_LAUNCH=${s.lastRunIds[0]}\0`);
  fs.writeFileSync(path.join(dir, 'cmdline'), 'job\0');
  let now = 0;
  const clock = { now: () => now, sleep: async (ms) => { now += ms; } };
  const settled = () => Promise.all(runner.pendingSweeps(s.id));
  const { warn } = console;
  console.warn = () => {};
  runner.setTestPorts({ procRoot, sweepLaunches: (session, ids, root) => runner.sweepLaunches(session, ids, root, { procRoot, clock, kill: () => {} }) });
  try {
    runner.sweepLeftovers(s.id);
    await settled();
    sessions.update(s.id, { lastRunIds: [] });
    runner.sweepLeftovers(s.id);
    assert.equal(runner.pendingSweeps(s.id).length, 1);
    await settled();
    fs.rmSync(dir, { recursive: true });
    runner.refuseWhileSurvivors(s.id, 'delete'); // an ended one no longer counts
    runner.sweepLeftovers(s.id);
    assert.equal(runner.pendingSweeps(s.id).length, 0);
  } finally {
    console.warn = warn;
    runner.setTestPorts({ procRoot: undefined });
  }
});

// ---------- run ----------

const keepAlive = setInterval(() => {}, 1000);
function reap() {
  for (const name of fs.readdirSync('/proc')) {
    const pid = Number(name);
    if (!pid || pid === process.pid || pid === server?.child.pid) continue;
    let env;
    try { env = fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0'); } catch { continue; }
    if (env.includes(`DELETE_CLEANUP_RUN=${MARK}`)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  }
}
let failed = 0;
const only = process.argv[2];
for (const { name, fn } of tests.filter((t) => !only || t.name.includes(only))) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(e.stack || e).split('\n').slice(0, 5).join('\n     ')}`);
    if (e.cause) console.log(`     cause: ${e.cause.message || e.cause}`);
    if (server) console.log(server.log().slice(-6000));
  }
}
// A killed process may still be writing: the folder goes only once all have exited.
if (server) {
  const exited = new Promise((resolve) => server.child.once('exit', resolve));
  server.child.kill('SIGKILL');
  await exited;
}
server = undefined;
reap();
clearInterval(keepAlive);
fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10 });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

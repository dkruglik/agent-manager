// A launch that throws answers 503 launch-failed with the session id; a first prompt that has to
// be typed waits for the pane to be ready; POST /api/agents records spawnedBy (REQ-8, REQ-10).
//
// The real server with a fake pane, installed through runner.setTestPorts: no CLI process is
// started. Every real signal goes through kill-guard.mjs.
//
// Run with: node test/launch-failure.test.mjs [part of a test name]
import './kill-guard.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { nativeFetch } from './native-client.mjs';
import { freePort } from './free-port.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'am-launch-failure-'));
const dataDir = path.join(TMP, 'data');
const bin = path.join(TMP, 'bin');
const home = path.join(TMP, 'home');
for (const dir of [bin, home]) fs.mkdirSync(dir);
// Installed as far as the routes can tell; the fake pane never runs them.
for (const name of ['claude', 'hermes', 'openclaw', 'codex']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

// Loaded into the server with --import; the ports are installed on the first IPC message.
const hookFile = path.join(TMP, 'hook.mjs');
fs.writeFileSync(hookFile, `
  import { ApiError } from ${JSON.stringify(new URL('../src/api-errors.js', import.meta.url).href)};
  let fail = false, screen = 'ready', ticker = null;
  const panes = new Map(); // session id -> { writes, emit }
  const SCREENS = {
    ready: '\\x1b[2J\\x1b[H\\u276f ',
    dialog: '\\x1b[2J\\x1b[HDo you trust this folder?\\r\\n\\u276f 1. Yes\\r\\n  2. No\\r\\nEnter to confirm \\u00b7 Esc to cancel\\r\\n',
  };
  const launch = (session) => {
    if (fail === 'decided') throw new ApiError(409, 'synthetic-refusal', 'synthetic refusal');
    if (fail) throw new Error('synthetic launch failure at /private/example');
    let data = null;
    const exits = [];
    const pane = { writes: [], emit: (text) => data?.(text) };
    panes.set(session.id, pane);
    setImmediate(() => { if (SCREENS[screen]) pane.emit(SCREENS[screen]); });
    return {
      write: (text) => pane.writes.push(String(text)),
      resize: () => {},
      kill: () => setImmediate(() => exits.splice(0).forEach((f) => f({ exitCode: 0 }))),
      onData: (f) => { data = f; },
      onExit: (f) => exits.push(f),
    };
  };
  process.on('message', async (m) => {
    if (m.install) {
      const runner = await import(${JSON.stringify(new URL('../src/runner.js', import.meta.url).href)});
      runner.setTestPorts({ launch });
    }
    if (m.fail !== undefined) fail = m.fail;
    if (m.screen !== undefined) {
      screen = m.screen;
      clearInterval(ticker);
      let n = 0;
      if (SCREENS[screen]) for (const p of panes.values()) p.emit(SCREENS[screen]);
      if (screen === 'busy') ticker = setInterval(() => { for (const p of panes.values()) p.emit('working ' + (n++) + '\\r\\n'); }, 50);
    }
    process.send({ reply: m.n, writes: m.id ? (panes.get(m.id)?.writes.join('') ?? null) : undefined });
  });
`);

const port = await freePort();
const { SPACE_ID, AM_DISTRIBUTE_SKILLS, ...env } = process.env;
const child = spawn(process.execPath, ['--import', new URL('./kill-guard.mjs', import.meta.url).href, '--import', hookFile, 'src/index.js'], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...env, PATH: `${bin}:${env.PATH}`, HOME: home, DATA_DIR: dataDir, PORT: String(port), BIND_HOST: '127.0.0.1',
    CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'), XDG_CONFIG_HOME: path.join(home, 'config'),
    AM_BASHRC: '/nonexistent', AM_ALLOW_MISSING_ORIGIN: '1', AM_CLAUDE_MODEL_PROBE: '0', AM_VIBE_SPAWN_GUARD: '0',
    AM_CODEX_SHARED_CREATE: '0', AM_INPUT_READY_TIMEOUT_MS: '1200', AM_INPUT_READY_QUIET_MS: '200', AM_PROMPT_RETRY_SCHEDULE_MS: '200',
  },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
});
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, what, ms = 10_000) {
  for (const end = Date.now() + ms; !(await cond());) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await sleep(30);
  }
}
let seq = 0;
const tell = (message) => new Promise((resolve) => {
  const n = ++seq;
  const onReply = (m) => { if (m.reply === n) { child.off('message', onReply); resolve(m); } };
  child.on('message', onReply);
  child.send({ ...message, n });
});
const typed = async (id) => (await tell({ id })).writes ?? '';
const api = async (method, route, body, headers = {}) => {
  const res = await nativeFetch(`http://127.0.0.1:${port}${route}`, {
    method, headers: { 'x-am-request': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const created = async (route, body, headers) => {
  const res = await api('POST', route, body, headers);
  assert.equal(res.status, 201, `${route}: ${res.status} ${JSON.stringify(res.body)}\n${log.slice(-1500)}`);
  return res.body;
};
const stored = (id) => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8')).find((s) => s.id === id);
const spawnAs = (from, cli, prompt = 'do X', extra = '') => api('POST', `/api/agents?from=${from}&cli=${cli}${extra}`, { prompt });
const failedLaunch = (res) => {
  assert.equal(res.status, 503, `${res.status} ${JSON.stringify(res.body)}\n${log.slice(-1500)}`);
  const { errorId, id, ...rest } = res.body;
  assert.deepEqual(rest, { error: 'The agent could not be started.', code: 'launch-failed' });
  assert.ok(id, 'the answer names the session');
  return id;
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
let parent;

for (const cli of ['claude', 'hermes']) {
  test(`a ${cli} launch that throws answers 503 with the id, keeps no prompt, and can be deleted`, async () => {
    await tell({ fail: true });
    const id = failedLaunch(await spawnAs(parent, cli));
    const record = stored(id);
    assert.equal(record.pendingPrompt, undefined);
    assert.equal(record.everStarted, false);
    assert.equal(record.spawnedBy, parent);
    const gone = await api('DELETE', `/api/sessions/${id}?ifNeverStarted=1`);
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal(stored(id), undefined);
  });
}

test('the operator quick start answers the same, and a retry to that session delivers', async () => {
  await tell({ fail: true });
  const id = failedLaunch(await api('POST', '/api/sessions', { cli: 'claude', prompt: 'quick task' }));
  assert.equal(stored(id).pendingPrompt, undefined);
  assert.equal(stored(id).spawnedBy, undefined);
  await tell({ fail: false });
  const retry = await api('POST', `/api/sessions/${id}/input`, { text: 'quick task' });
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(stored(id).everStarted, true);
});

test('a retry whose launch fails again answers launch-failed and leaves no prompt for a later open', async () => {
  await tell({ fail: true });
  const id = failedLaunch(await api('POST', '/api/sessions', { cli: 'claude', prompt: 'quick task' }));
  assert.equal(failedLaunch(await api('POST', `/api/sessions/${id}/input`, { text: 'quick task' })), id);
  assert.equal(stored(id).pendingPrompt, undefined);
  assert.equal(stored(id).everStarted, false);
  assert.equal(failedLaunch(await api('POST', `/api/agents/${id}/prompt?from=${parent}`, { text: 'quick task' })), id);
  assert.equal(stored(id).pendingPrompt, undefined);
});

test('a launch refused with a reason answers launch-failed with the id and that code, and logs the cause', async () => {
  await tell({ fail: 'decided' });
  for (const res of [await spawnAs(parent, 'claude'), await api('POST', '/api/sessions', { cli: 'claude', prompt: 'quick task' })]) {
    assert.equal(res.status, 503, `${res.status} ${JSON.stringify(res.body)}`);
    const { id, errorId, ...rest } = res.body;
    assert.deepEqual(rest, { error: 'The agent could not be started.', code: 'launch-failed', launchCode: 'synthetic-refusal' });
    assert.ok(stored(id), 'the id names the session that stays');
    await until(() => log.includes(`[launch] ${id}: synthetic-refusal synthetic refusal`), 'the cause in the log', 2000);
  }
});

test('spawnedBy is the verified sender only, never a body, the operator or an adopt', async () => {
  const child1 = await created(`/api/agents?from=${parent}&cli=claude`, { prompt: 'do X', spawnedBy: 'somebody-else' });
  assert.equal(stored(child1.id).spawnedBy, parent);
  const roster = await api('GET', '/api/sessions');
  assert.equal(roster.body.find((s) => s.id === child1.id).spawnedBy, parent, 'shown with the session');
  const ui = await created('/api/sessions', { cli: 'claude', spawnedBy: parent, id: 'chosen-by-the-caller' });
  assert.equal(stored(ui.id).spawnedBy, undefined);
  assert.notEqual(ui.id, 'chosen-by-the-caller');
  const claimed = await created(`/api/agents?cli=claude`, { from: parent, prompt: 'do X' }, { 'x-am-origin': 'operator' });
  assert.equal(stored(claimed.id).spawnedBy, undefined, 'the audited origin is not that agent');
  // An adopt needs the conversation's transcript, recorded for the workspaces root.
  const uuid = randomUUID();
  const cwd = fs.realpathSync(path.join(dataDir, 'workspaces'));
  const project = path.join(home, 'claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, `${uuid}.jsonl`), `${JSON.stringify({ type: 'user', cwd, sessionId: uuid, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hi' } })}\n`);
  const adopted = await created(`/api/agents/adopt?from=${parent}&cli=claude&adoptSessionUuid=${uuid}&path=.`, {});
  assert.equal(stored(adopted.id).spawnedBy, undefined);
});

for (const [cli, quiet] of [['hermes', 'an empty prompt'], ['openclaw', 'a quiet screen']]) {
  test(`a ${cli} prompt is typed only after ${quiet}`, async () => {
    await tell({ fail: false, screen: 'busy' });
    const res = await spawnAs(parent, cli, `typed-${cli}`);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await sleep(500);
    assert.ok(!(await typed(res.body.id)).includes(`typed-${cli}`), 'nothing typed into a busy pane');
    await tell({ screen: 'ready' });
    await until(async () => (await typed(res.body.id)).includes(`typed-${cli}`), 'the prompt');
    assert.equal(stored(res.body.id).pendingPrompt, undefined);
  });
}

test('a dialog on the screen gets nothing typed, and the session says the delivery failed', async () => {
  await tell({ fail: false, screen: 'dialog' });
  const res = await spawnAs(parent, 'hermes', 'never typed');
  assert.equal(res.status, 201);
  await until(() => stored(res.body.id).deliveryError, 'the delivery error');
  assert.equal(stored(res.body.id).deliveryError.code, 'input-not-ready');
  assert.ok(!(await typed(res.body.id)).includes('never typed'));
});

test('a pane that stays busy gets nothing typed and a delivery error', async () => {
  await tell({ fail: false, screen: 'busy' });
  const res = await spawnAs(parent, 'openclaw', 'never typed either');
  assert.equal(res.status, 201);
  await until(() => stored(res.body.id).deliveryError, 'the delivery error');
  assert.equal(stored(res.body.id).deliveryError.code, 'input-not-ready');
  assert.equal(stored(res.body.id).deliveryError.from, 'parent');
  assert.ok(!(await typed(res.body.id)).includes('never typed either'));
});

// ---------- run ----------

let failed = 0;
try {
  let up = false;
  for (let i = 0; i < 300 && !up; i++) {
    up = await nativeFetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok).catch(() => false);
    if (!up) await sleep(100);
  }
  assert.ok(up, `the server did not start:\n${log}`);
  await tell({ install: true });
  parent = (await created('/api/sessions', { name: 'parent', cli: 'claude' })).id;

  // The store accepts an id the server chose (a spawn reservation), never a second time.
  test('sessions.create takes a server-chosen id, and shared Codex creation records spawnedBy', async () => {
    process.env.DATA_DIR = path.join(TMP, 'unit');
    const config = await import('../src/config.js');
    const sessions = await import('../src/sessions.js');
    config.ensureDirs();
    sessions.init();
    const made = sessions.create({ name: 'reserved', cli: 'claude', id: 'reserved-abc123', spawnedBy: 'p-1' });
    assert.deepEqual([made.id, made.spawnedBy], ['reserved-abc123', 'p-1']);
    assert.throws(() => sessions.create({ name: 'again', cli: 'claude', id: 'reserved-abc123' }), /exists/);
    assert.equal(sessions.createCodexReference({ name: 'c', path: '', threadId: randomUUID(), spawnedBy: 'p-1' }).spawnedBy, 'p-1');
  });

  const only = process.argv[2];
  for (const { name, fn } of tests.filter((t) => !only || t.name.includes(only))) {
    try {
      await tell({ fail: false, screen: 'ready' });
      await fn();
      console.log(`PASS ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}\n     ${String(e.message || e).split('\n').slice(0, 4).join('\n     ')}`);
    }
  }
} catch (e) {
  failed++;
  console.log(`FAIL setup\n     ${e.stack}`);
} finally {
  child.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

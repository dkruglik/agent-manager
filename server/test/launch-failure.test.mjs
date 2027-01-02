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
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { runSuite, sleep, startServer } from './fake-pane-server.mjs';

let server, parent;
const tell = (message) => server.tell(message);
const typed = (id) => server.typed(id);
const api = (...args) => server.api(...args);
const created = (...args) => server.created(...args);
const stored = (id) => server.stored(id);
const until = (cond, what, ms = 10_000) => server.until(cond, what, ms);
const spawnAs = (from, cli, prompt = 'do X', extra = '') => api('POST', `/api/agents?from=${from}&cli=${cli}${extra}`, { prompt });
const failedLaunch = (res) => {
  assert.equal(res.status, 503, `${res.status} ${JSON.stringify(res.body)}\n${server.log().slice(-1500)}`);
  const { errorId, id, ...rest } = res.body;
  assert.deepEqual(rest, { error: 'The agent could not be started.', code: 'launch-failed' });
  assert.ok(id, 'the answer names the session');
  return id;
};

// Installed as far as the routes can tell; the fake pane never runs it (the others are the helper's).
const prepare = ({ bin }) => fs.writeFileSync(path.join(bin, 'openclaw'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
// A server that does not give up on a pane while a test is still preparing it.
const startPatient = (env = {}) => startServer({ prepare, env: { AM_INPUT_READY_TIMEOUT_MS: '60000', AM_INPUT_READY_QUIET_MS: '2000', ...env } });
const bound = (s) => ({
  tell: (message) => s.tell(message), typed: (id) => s.typed(id), api: (...args) => s.api(...args),
  created: (...args) => s.created(...args), stored: (id) => s.stored(id), until: (...args) => s.until(...args),
});

const tests = [];
const test = (name, fn) => tests.push([name, async () => { await tell({ fail: false, screen: 'ready', writeFail: null }); await fn(); }]);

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
    await until(() => server.log().includes(`[launch] ${id}: synthetic-refusal synthetic refusal`), 'the cause in the log', 2000);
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
  const claimed = await created(`/api/agents?cli=claude`, { from: parent, prompt: 'do X' }, 'operator');
  assert.equal(stored(claimed.id).spawnedBy, undefined, 'the audited origin is not that agent');
  // An adopt needs the conversation's transcript, recorded for the workspaces root.
  const uuid = randomUUID();
  const cwd = fs.realpathSync(path.join(server.dataDir, 'workspaces'));
  const project = path.join(server.home, 'claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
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
  // The mark of the delivery itself stays: the first-prompt handler does not write its cautious one over it.
  await until(() => server.log().includes(`[quickstart] ${res.body.id}: first prompt not delivered (input-not-ready)`), 'the first-prompt handler');
  const { code, typed: wasTyped, summary } = stored(res.body.id).deliveryError;
  assert.deepEqual([code, wasTyped], ['input-not-ready', false]);
  assert.match(summary, /: nothing was typed$/);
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

test('a first prompt refused after the 201 is a delivery error on the session, without its text', async () => {
  // Not ready, so the prompt waits, for as long as the test needs. OpenClaw: a quiet screen is enough, whatever it shows.
  const patient = await startPatient();
  try {
  const { tell, typed, created, stored, until } = bound(patient);
  await tell({ screen: 'busy' });
  const { id } = await created('/api/sessions', { cli: 'openclaw', prompt: 'first task not-to-be-logged' });
  const ws = new WebSocket(`ws://127.0.0.1:${patient.port}/ws?session=${id}`, { headers: { 'x-am-request': '1' } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ t: 'i', d: 'half a thought' }));
  await until(async () => (await typed(id)).includes('half a thought'), 'the typing');
  await tell({ draft: id });
  ws.close();
  const error = await until(() => stored(id).deliveryError, 'the delivery error');
  assert.equal(error.code, 'input-line-busy', JSON.stringify(error));
  assert.equal(error.typed, false);
  assert.match(error.summary, /not delivered \(input-line-busy\): nothing was typed/);
  assert.match(patient.log(), new RegExp(`${id}: .*input-line-busy`));
  assert.doesNotMatch(JSON.stringify(error) + patient.log(), /not-to-be-logged|half a thought/);
  assert.ok(!(await typed(id)).includes('first task'), 'nothing of it is typed');
  } finally { await patient.stop(); }
});

// ---------- a first prompt that fails after the 201 without a refusal of its own (S3-03) ----------

const FAILED_FIRST = 'The first prompt could not be delivered. The server log names the cause.';
// `typed` says whether a write of the prompt went through before the failure.
for (const [how, cause, typed] of [['system', 'EIO: synthetic write failure', false], ['quoting', 'Error', false],
  ['coded', 'ERR_INVALID_ARG_TYPE', false],
  ['enter', 'EIO: synthetic write failure', true], ['multiline', 'EIO: synthetic write failure forged line', false]]) {
  test(`a first prompt that fails with a ${how} error is a delivery error with fixed text, and the log names the cause`, async () => {
    const patient = await startPatient();
    try {
    const { tell, created, stored, until } = bound(patient);
    await tell({ screen: 'busy', writeFail: how });
    // A line of the prompt that reads like a stack frame.
    const { id } = await created('/api/sessions', { cli: 'openclaw', prompt: 'first task not-to-be-logged\n    at not-to-be-logged' });
    await tell({ screen: 'ready' });
    const error = await until(() => stored(id).deliveryError, 'the delivery error');
    assert.deepEqual([error.message, error.typed, error.code], [FAILED_FIRST, typed, how === 'quoting' ? 'first-prompt-failed' : how === 'coded' ? 'ERR_INVALID_ARG_TYPE' : 'EIO']);
    assert.match(error.summary, /not delivered \(.*\): it may be on its input line; check before sending it again/);
    assert.ok(patient.log().includes(`[quickstart] ${id}: first prompt not delivered (${cause})\n`), patient.log().slice(-1500));
    // Without a system call the cause alone says nothing, so the stack frames follow it.
    const after = patient.log().split(`[quickstart] ${id}: first prompt not delivered (${cause})\n`)[1];
    assert.equal(/^\s+at .*runner\.js/m.test(after.split('\n[')[0]), how === 'quoting' || how === 'coded', after.slice(0, 600));
    assert.doesNotMatch(JSON.stringify(error) + patient.log(), /not-to-be-logged/);
    } finally { await patient.stop(); }
  });
}

test('line breaks in a sender name cannot start a line of their own in the delivery-failure log', async () => {
  const { id: forger } = await created('/api/sessions', { cli: 'claude', name: 'evil\n[input] forged\rline' });
  await tell({ screen: 'dialog' });
  const { id } = await created(`/api/agents?from=${forger}&cli=hermes`, { prompt: 'do X' });
  await until(() => stored(id).deliveryError, 'the delivery error');
  const line = await until(() => server.log().split('\n').find((l) => l.startsWith(`[input] ${id}: delivery failed`)), 'the log line');
  assert.match(line, /evil \[input\] forged line not delivered/);
  assert.ok(!line.includes('\r'));
});

test('line breaks in a sender name cannot start a line of their own in the duplicate-prompt log', async () => {
  const { id: forger } = await created('/api/sessions', { cli: 'claude', name: 'twice\n[input] forged\rline' });
  const { id } = await created('/api/sessions', { cli: 'claude' });
  assert.equal((await api('POST', `/api/sessions/${id}/input`, { text: 'start' })).status, 200);
  await tell({ mute: id }); // the first copy stays pending
  const send = () => server.api('POST', `/api/agents/${id}/prompt?from=${forger}`, { text: 'same words' }, forger);
  const first = send();
  await until(async () => (await typed(id)).includes('same words'), 'the first copy');
  const second = send();
  const line = await until(() => server.log().split('\n').find((l) => l.startsWith(`[input] ${id}: duplicate prompt from`)), 'the log line');
  assert.match(line, /from twice \[input\] forged line \(pending\)/);
  assert.ok(!line.includes('\r'));
  await tell({ calm: id });
  await Promise.all([first, second]);
});

test('a first prompt the privacy lock drops is not marked as a delivery error', async () => {
  let open = false; // whether the fake Hub shows the Space as public
  const hub = http.createServer((req, res) => {
    const space = req.url === '/api/spaces/fixture/space';
    const seen = space && (req.headers.authorization || open);
    res.writeHead(seen ? 200 : space ? 401 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(seen ? { id: 'fixture/space', private: !open, runtime: { volumes: [] } } : {}));
  });
  await new Promise((resolve) => hub.listen(0, '127.0.0.1', resolve));
  const locking = await startPatient({ SPACE_ID: 'fixture/space', HF_ENDPOINT: `http://127.0.0.1:${hub.address().port}`, HF_TOKEN: 'hf_fixture_not_a_real_token', AM_VISIBILITY_CHECK_MS: '200' });
  try {
    const { tell, created, stored, until, api } = bound(locking);
    await until(async () => (await api('GET', '/api/info')).body?.locked === false, 'the unlock');
    await tell({ screen: 'busy' });
    const { id } = await created('/api/sessions', { cli: 'openclaw', prompt: 'dropped by the lock' });
    open = true;
    await until(() => locking.log().includes(`[quickstart] ${id}: first prompt not delivered (locked)`), 'the drop');
    assert.equal(stored(id).deliveryError, undefined);
  } finally {
    await locking.stop();
    hub.closeAllConnections();
    hub.close();
  }
});

// The store accepts an id the server chose (a spawn reservation), never a second time.
test('sessions.create takes a server-chosen id, and shared Codex creation records spawnedBy', async () => {
  process.env.DATA_DIR = path.join(server.tmp, 'unit');
  const config = await import('../src/config.js');
  const sessions = await import('../src/sessions.js');
  config.ensureDirs();
  sessions.init();
  const made = sessions.create({ name: 'reserved', cli: 'claude', id: 'reserved-abc123', spawnedBy: 'p-1' });
  assert.deepEqual([made.id, made.spawnedBy], ['reserved-abc123', 'p-1']);
  assert.throws(() => sessions.create({ name: 'again', cli: 'claude', id: 'reserved-abc123' }), /exists/);
  assert.equal(sessions.createCodexReference({ name: 'c', path: '', threadId: randomUUID(), spawnedBy: 'p-1' }).spawnedBy, 'p-1');
});

await runSuite(tests, {
  async before() {
    server = await startServer({
      prepare,
      // The duplicate-prompt test waits out a paste that never shows.
      env: { AM_INPUT_READY_TIMEOUT_MS: '1200', AM_PASTE_SHOWN_TIMEOUT_MS: '2000' },
    });
    parent = (await created('/api/sessions', { name: 'parent', cli: 'claude' })).id;
  },
  after: () => server?.stop(),
});

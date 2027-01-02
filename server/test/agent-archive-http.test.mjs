// POST /api/agents/:id/archive (REQ-10, F10) through the real server and fake panes.
// Run with: node test/agent-archive-http.test.mjs [part of a test name]
import './kill-guard.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { CodexBindings, endpointIdentity } from '../src/codex-bindings.js';
import { startServer, runSuite, sleep } from './fake-pane-server.mjs';

let am, parent, other;
const tests = [];
const test = (name, fn) => tests.push([name, async () => { await am.tell({ fail: false, screen: 'ready', hold: false, stall: null }); await fn(); }]);

const agent = async () => (await am.created('/api/sessions', { cli: 'claude' })).id;
const spawnChild = async (from = parent) => (await am.created(`/api/agents?from=${from}&cli=claude`, { prompt: 'do X' }, from)).id;
const archive = (server, from, id, origin = from) => server.api('POST', `/api/agents/${id}/archive?from=${from}`, undefined, origin);
const state = async (id) => (await am.api('GET', `/api/agents/${id}`)).body.state;
const resting = (id) => am.until(async () => ['waiting', 'idle', 'stopped'].includes(await state(id)), `${id} to rest`);
const child = async () => { const id = await spawnChild(); await resting(id); return id; };
async function refused(code, id, from = parent, status = 409) {
  const res = await archive(am, from, id);
  assert.deepEqual([res.status, res.body.code], [status, code], JSON.stringify(res.body));
  assert.equal(am.stored(id)?.archivedAt, undefined, 'not archived');
}
async function archived(id, from = parent) {
  const res = await archive(am, from, id);
  assert.equal(res.status, 200, `${res.status} ${JSON.stringify(res.body)}\n${am.log().slice(-1500)}`);
  assert.deepEqual([res.body.ok, res.body.id, res.body.archived], [true, id, true]);
  assert.ok(am.stored(id).archivedAt);
}

test('the spawner archives its resting child, which is stopped; a repeat changes nothing', async () => {
  const id = await child();
  await archived(id);
  await am.until(async () => (await state(id)) === 'stopped', 'the child to stop');
  const at = am.stored(id).archivedAt;
  await sleep(20);
  await archived(id);
  assert.equal(am.stored(id).archivedAt, at);
});

test('the call is audited with its sender and target', async () => {
  const id = await child();
  await archived(id);
  const route = `/api/agents/${id}/archive`;
  const record = await am.until(async () => {
    const files = fs.readdirSync(am.dataDir, { recursive: true }).filter((f) => f.endsWith('.jsonl'));
    return files.flatMap((f) => fs.readFileSync(path.join(am.dataDir, f), 'utf8').split('\n')).find((line) => line.includes(route));
  }, 'the audit record');
  assert.ok(record.includes(parent));
});

test('only the spawner, speaking for itself, may archive', async () => {
  const id = await child();
  await refused('not-spawned-by-caller', id, other);
  await refused('not-spawned-by-caller', await agent());
  const byBody = await am.api('POST', `/api/agents/${id}/archive`, { from: parent }, other);
  assert.deepEqual([byBody.status, byBody.body.code], [403, 'sender-mismatch'], JSON.stringify(byBody.body));
  assert.equal(am.stored(id).archivedAt, undefined);
  const unknown = await archive(am, parent, 'no-such-agent');
  assert.equal(unknown.status, 404);
});

test('a working child is refused', async () => {
  const id = await child();
  await am.tell({ busy: id });
  await am.until(async () => (await state(id)) === 'working', 'the child to work');
  await refused('agent-busy', id);
  await am.tell({ calm: id });
});

test('a child with a prompt still being typed into it is refused', async () => {
  const id = await child();
  await am.tell({ mute: id });
  const sent = am.api('POST', `/api/sessions/${id}/input`, { text: 'still arriving' });
  await am.until(async () => (await am.typed(id)).includes('still arriving'), 'the text');
  await refused('agent-busy', id);
  await sent;
  await am.tell({ calm: id });
});

test('a pinned child, and a child in a pinned group, are refused', async () => {
  const id = await child();
  assert.equal((await am.api('POST', `/api/sessions/${id}/pin`, {})).status, 200);
  await refused('agent-pinned', id);
  const grouped = await child();
  const group = (await am.api('POST', '/api/groups', { name: 'kept' })).body.id;
  assert.equal((await am.api('POST', '/api/move', { ref: `s:${grouped}`, to: { kind: 'into', groupId: group } })).status, 200);
  assert.equal((await am.api('POST', `/api/groups/${group}/pin`, {})).status, 200);
  await refused('agent-pinned', grouped);
});

test('a child in a job without an outcome, then still owed to its parent, is refused', async () => {
  const caller = await agent();
  const requestId = randomUUID();
  const made = await am.created(`/api/agents?from=${caller}&cli=claude`, { prompt: 'job-task', requestId, completion: 'notify' }, caller);
  await am.until(async () => (await am.typed(made.id)).includes('job-task'), 'the task');
  await resting(made.id);
  await refused('delegation-active', made.id, caller);
  // The child answers, and the callback cannot be delivered: its parent does not start.
  await am.tell({ fail: true });
  const job = () => JSON.parse(fs.readFileSync(path.join(am.dataDir, 'delegations', `${requestId}.json`), 'utf8'));
  const project = path.join(am.home, 'claude', 'projects', 'fake');
  fs.mkdirSync(project, { recursive: true });
  const records = [{ type: 'user', message: { content: `[message from ${am.stored(caller).name}:] job-task\n\n[AM delegation ${requestId}]` } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }];
  fs.writeFileSync(path.join(project, `${am.stored(made.id).sessionUuid}.jsonl`), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  await am.until(async () => job().evidence.outcome === 'completed', 'the outcome', 30_000);
  assert.notEqual(job().state, 'delivered');
  await refused('delegation-active', made.id, caller);
});

test('a child with a queued prompt of its own is refused', async () => {
  const id = await child();
  const busyTarget = await agent();
  // A prompt that is still being typed into the target keeps the child's own one queued.
  assert.equal((await am.api('POST', `/api/sessions/${busyTarget}/input`, { text: 'start' })).status, 200);
  await am.tell({ mute: busyTarget });
  const typing = am.api('POST', `/api/sessions/${busyTarget}/input`, { text: 'first in line' });
  await am.until(async () => (await am.typed(busyTarget)).includes('first in line'), 'the text');
  const sent = await am.api('POST', `/api/agents/${busyTarget}/prompt?from=${id}`, { requestId: randomUUID(), text: 'later' }, id);
  assert.equal(sent.body.delivery?.state, 'pending', JSON.stringify(sent.body));
  await resting(id);
  await refused('delegation-active', id);
  await typing;
  await am.tell({ calm: busyTarget });
});

test('a child being deleted is refused', async () => {
  const id = await child();
  await am.tell({ hold: true });
  assert.equal((await am.api('POST', `/api/sessions/${id}/archive`, {})).status, 200);
  const deleted = am.api('DELETE', `/api/sessions/${id}`);
  await sleep(200);
  const res = await archive(am, parent, id);
  assert.deepEqual([res.status, res.body.code], [409, 'session-deleting'], JSON.stringify(res.body));
  await am.tell({ hold: false });
  assert.equal((await deleted).status, 200);
});

test('archiving a running child starts one sweep', async () => {
  const id = await child();
  const before = (await am.tell({})).sweeps;
  await archived(id);
  assert.equal((await am.tell({})).sweeps - before, 1);
});

// ---------- servers of their own ----------

const record = (id, extra = {}) => ({ id, name: id, cli: 'claude', path: '', sessionUuid: randomUUID(), everStarted: true, createdAt: new Date().toISOString(), ...extra });
const seeded = [record('parent'), record('child', { spawnedBy: 'parent' })];
for (const [dir, code] of [['delegations', 'delegation-unavailable'], ['agent-outbox', 'outbox-unavailable']]) {
  test(`with the ${dir} store down the call answers 503 ${code}`, async () => {
    const server = await startServer({ prepare: ({ dataDir }) => {
      fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(seeded));
      fs.writeFileSync(path.join(dataDir, dir), 'not a folder');
    } });
    try {
      const res = await archive(server, 'parent', 'child');
      assert.deepEqual([res.status, res.body.code], [503, code], JSON.stringify(res.body));
      assert.equal(server.stored('child').archivedAt, undefined);
    } finally { await server.stop(); }
  });
}

test('with the delegation store down, an id it holds on disk stays reserved', async () => {
  const reserved = randomUUID(), job = randomUUID();
  let dir;
  const server = await startServer({ prepare: ({ dataDir }) => {
    fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(seeded));
    dir = path.join(dataDir, 'delegations');
    fs.mkdirSync(path.join(dir, 'spawn'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'spawn', `${reserved}.json`), '{}');
    fs.writeFileSync(path.join(dir, `${job}.json`), '{}');
    fs.writeFileSync(path.join(dir, '.unlistable'), ''); // so the store does not load; its files can still be seen
  } });
  try {
    assert.equal((await server.api('GET', `/api/delegations/${job}?from=parent`, undefined, 'parent')).status, 503, 'the store is down');
    for (const requestId of [reserved, job]) {
      const res = await server.api('POST', '/api/agents/child/prompt?from=parent', { text: 'x', requestId }, 'parent');
      assert.deepEqual([res.status, res.body.code], [409, 'delegation-conflict'], JSON.stringify(res.body));
    }
  } finally {
    await server.stop();
  }
});

test('a child that a delegation is just being created for is refused', async () => {
  const other = record('other'), kid = seeded[1];
  const server = await startServer({ prepare: ({ dataDir, home }) => {
    fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify([...seeded, other]));
    const project = path.join(home, 'claude', 'projects', 'stalled');
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, `${kid.sessionUuid}.jsonl`), `${JSON.stringify({ type: 'user', sessionId: kid.sessionUuid, message: { content: 'hi' } })}\n`);
  } });
  try {
    await server.tell({ stall: kid.sessionUuid }); // the creation reads the child's transcript and waits there
    const requestId = randomUUID();
    const creating = server.api('POST', '/api/agents/child/prompt?from=other', { text: 'more work', completion: 'notify', requestId }, 'other');
    await server.until(async () => (await server.tell({})).stalled > 0, 'the creation to read');
    assert.ok(!fs.existsSync(path.join(server.dataDir, 'delegations', `${requestId}.json`)), 'no job yet');
    const res = await archive(server, 'parent', 'child');
    assert.deepEqual([res.status, res.body.code], [409, 'delegation-active'], JSON.stringify(res.body));
    assert.equal(server.stored('child').archivedAt, undefined);
    await server.tell({ stall: null });
    await creating;
  } finally { await server.stop(); }
});

test('a child with a process an earlier sweep could not end is refused, until that process ended', async () => {
  const server = await startServer();
  try {
    const { id: from } = await server.created('/api/sessions', { cli: 'claude' });
    const { id } = await server.created(`/api/agents?from=${from}&cli=claude`, { prompt: 'do X' }, from);
    await server.until(async () => ['waiting', 'idle', 'stopped'].includes((await server.api('GET', `/api/agents/${id}`)).body.state), 'the child to rest');
    const procRoot = path.join(server.tmp, 'proc'), dir = path.join(procRoot, '100002');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'stat'), `100002 (job) S 1 100002 100002 ${'0 '.repeat(15)}500 0\n`);
    fs.writeFileSync(path.join(dir, 'environ'), `AM_LAUNCH=${server.stored(id).lastRunIds[0]}\0`);
    fs.writeFileSync(path.join(dir, 'cmdline'), 'job\0');
    await server.tell({ giveUp: procRoot });
    // The operator's archive leaves the survivor; unarchived, the child is the spawner's to archive again.
    assert.equal((await server.api('POST', `/api/sessions/${id}/archive`, {})).status, 200);
    await server.until(() => server.log().includes('keeping the launch ids: 100002'), 'the sweep to give up');
    assert.equal((await server.api('POST', `/api/sessions/${id}/unarchive`, {})).status, 200);
    const res = await archive(server, from, id);
    assert.deepEqual([res.status, res.body.code], [409, 'session-sweep-pending'], JSON.stringify(res.body));
    assert.equal(server.stored(id).archivedAt, undefined, 'not archived');
    fs.rmSync(dir, { recursive: true });
    const again = await archive(server, from, id);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.ok(server.stored(id).archivedAt);
  } finally { await server.stop(); }
});

test('a shared Codex child is archived without a stop', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-arch-'));
  const home = path.join(root, 'codex'), socket = path.join(root, 's'), rollout = path.join(home, 'sessions', 'rollout.jsonl');
  fs.mkdirSync(path.dirname(rollout), { recursive: true });
  const threadId = randomUUID();
  const calls = [];
  const daemon = http.createServer(), wss = new WebSocketServer({ server: daemon });
  let cwd;
  wss.on('connection', (ws) => ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    calls.push(m.method);
    if (m.id === undefined) return;
    const result = m.method === 'initialize' ? { codexHome: home, userAgent: 'fixture/0.162.1' }
      : m.method === 'thread/turns/list' ? { data: [{ id: 'turn', status: 'completed', items: [] }] }
        : { thread: { id: threadId, name: 'shared child', cwd, path: rollout, status: { type: 'idle', activeFlags: [] }, canAcceptDirectInput: true, parentThreadId: null, forkedFromId: null } };
    ws.send(JSON.stringify({ id: m.id, result }));
  }));
  daemon.listen(socket);
  await once(daemon, 'listening');
  fs.chmodSync(socket, 0o600);
  const shared = record('shared-child', { cli: 'codex', codexSessionId: threadId, codexSharedOnly: true, spawnedBy: 'parent' });
  const server = await startServer({
    env: { AM_CODEX_SHARED_SOCKET: socket, AM_CODEX_SHARED_HOME: home, CODEX_HOME: home, AM_CODEX_BINDINGS_PILOT: '1' },
    prepare: ({ dataDir }) => {
      cwd = path.join(dataDir, 'workspaces');
      fs.mkdirSync(cwd, { recursive: true });
      cwd = fs.realpathSync(cwd);
      fs.writeFileSync(rollout, `${JSON.stringify({ type: 'session_meta', timestamp: new Date().toISOString(), payload: { id: threadId, cwd } })}\n`);
      fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify([seeded[0], shared]));
      new CodexBindings(path.join(dataDir, 'codex-bindings.json')).bind({ session: shared, threadId, endpointId: endpointIdentity({ socket, home }), cwd, expectedRevision: 0 });
    },
  });
  try {
    const res = await archive(server, 'parent', 'shared-child');
    assert.equal(res.status, 200, `${res.status} ${JSON.stringify(res.body)}\n${server.log().slice(-1500)}`);
    assert.ok(server.stored('shared-child').archivedAt);
    assert.ok(!calls.some((c) => /interrupt|archive|turn\/start/.test(c || '')), 'nothing was asked of the task');
  } finally {
    await server.stop();
    wss.close();
    daemon.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await runSuite(tests, {
  async before() {
    am = await startServer();
    parent = await agent();
    other = await agent();
  },
  after: () => am?.stop(),
});

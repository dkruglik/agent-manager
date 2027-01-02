// POST /api/agents with completion:"notify" (REQ-2, F7) through the real server and a fake pane.
// Run with: node test/spawn-callback-http.test.mjs [part of a test name]
import './kill-guard.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startServer, runSuite, sleep } from './fake-pane-server.mjs';

let am, parent, other, shell, group, otherGroup;
const tests = [];
const test = (name, fn) => tests.push([name, async () => { await am.tell({ fail: false, screen: 'ready', hold: false }); await fn(); }]);

const spawnBody = (text = 'do X', requestId = randomUUID()) => ({ prompt: text, requestId, completion: 'notify' });
const post = (from, body, { cli = 'claude', extra = '', origin = from } = {}) => am.api('POST', `/api/agents?from=${from}&cli=${cli}${extra}`, body, origin);
const ok = async (from, body, options) => {
  const res = await post(from, body, options);
  assert.equal(res.status, 201, `${res.status} ${JSON.stringify(res.body)}\n${am.log().slice(-1500)}`);
  return res.body;
};
const job = (id) => { try { return JSON.parse(fs.readFileSync(path.join(am.dataDir, 'delegations', `${id}.json`), 'utf8')); } catch { return null; } };
const reservation = (id) => { try { return fs.readFileSync(path.join(am.dataDir, 'delegations', 'spawn', `${id}.json`), 'utf8'); } catch { return null; } };
const agent = async () => (await am.created('/api/sessions', { cli: 'claude' })).id;
const count = () => am.sessions().length;
const times = (text, part) => text.split(part).length - 1;

/** A refusal creates neither a session nor a reservation. */
async function refused(status, code, body, options = {}, from = parent) {
  const before = count();
  const res = await post(from, body, options);
  assert.deepEqual([res.status, res.body.code], [status, code], JSON.stringify(res.body));
  assert.equal(count(), before, 'no session was created');
  if (body.requestId) assert.equal(reservation(body.requestId), null, 'nothing was reserved');
}

test('a spawn answers 201 with its delegation, records the parent and types the task once, into an empty prompt', async () => {
  const body = spawnBody('spawn-task-one');
  const made = await ok(parent, body, { extra: '&name=worker' });
  assert.equal(made.completionSubscribed, true);
  assert.equal(made.delegation.id, body.requestId);
  assert.deepEqual([made.name, made.cli], ['worker', 'claude']);
  assert.equal(typeof made.workdir, 'string');
  const record = am.stored(made.id);
  assert.equal(record.spawnedBy, parent);
  assert.equal(record.pendingPrompt, undefined);
  assert.ok(!JSON.stringify(record).includes('spawn-task-one'), 'the task is not kept on the session');
  assert.deepEqual([job(body.requestId).parentId, job(body.requestId).targetId], [parent, made.id]);
  await am.until(async () => (await am.typed(made.id)).includes('spawn-task-one'), 'the task');
  assert.equal(times(await am.typed(made.id), 'spawn-task-one'), 1);
  assert.ok(!reservation(body.requestId).includes('spawn-task-one'), 'the reservation holds no prompt');
  assert.ok(!am.log().includes('spawn-task-one'), 'the server logs no prompt');
});

test('a repeat answers the same agent, also after the caller changed group and folder', async () => {
  const caller = await agent();
  assert.equal((await am.api('POST', '/api/move', { ref: `s:${caller}`, to: { kind: 'into', groupId: group } })).status, 200);
  const body = spawnBody('task-repeat');
  const first = await ok(caller, body);
  assert.equal(first.group, 'alpha');
  const before = count();
  assert.equal((await am.api('POST', '/api/move', { ref: `s:${caller}`, to: { kind: 'into', groupId: otherGroup } })).status, 200);
  const again = await ok(caller, body);
  assert.deepEqual([again.id, again.delegation.id, again.group], [first.id, body.requestId, 'alpha']);
  assert.equal(count(), before);
});

test('the same requestId for another model or CLI is a conflict and returns no session', async () => {
  const body = spawnBody('task-conflict');
  await ok(parent, body);
  const before = count();
  for (const options of [{ extra: '&name=another' }, { extra: '&group=none' }, { extra: '&model=nope' }, { cli: 'cursor' }]) {
    const res = await post(parent, body, options);
    assert.deepEqual([res.status, res.body.code, res.body.id], [409, 'delegation-conflict', undefined], JSON.stringify(res.body));
  }
  assert.equal(count(), before);
});

test('a dialog gets nothing typed and no job; the repeat resumes the same agent', async () => {
  await am.tell({ screen: 'dialog' });
  const body = spawnBody('task-dialog');
  const before = count();
  const res = await post(parent, body);
  assert.deepEqual([res.status, res.body.code], [409, 'input-not-ready'], JSON.stringify(res.body));
  const id = res.body.id;
  assert.ok(id, 'the answer names the session');
  assert.equal(job(body.requestId), null);
  assert.ok(!(await am.typed(id)).includes('task-dialog'));
  await am.tell({ screen: 'ready' });
  assert.equal((await ok(parent, body)).id, id);
  assert.equal(count(), before + 1);
});

test('the job appears only after the empty prompt, and a repeat during the wait shares the agent', async () => {
  await am.tell({ screen: 'busy' });
  const body = spawnBody('task-wait');
  const before = count();
  const first = post(parent, body);
  await sleep(400);
  const second = post(parent, body);
  assert.equal(job(body.requestId), null, 'no job while the pane is busy');
  assert.equal(count(), before + 1);
  await am.tell({ screen: 'ready' });
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual([a.status, b.status], [201, 201], JSON.stringify([a.body, b.body]));
  assert.equal(a.body.id, b.body.id);
  assert.equal(count(), before + 1);
});

test('a launch that throws answers 503 launch-failed with the id, and the repeat spawn-failed', async () => {
  // A refusal of the start names its code, both times; any other error names none.
  for (const [fail, launchCode] of [['decided', 'synthetic-refusal'], [true, undefined]]) {
    await am.tell({ fail });
    const body = spawnBody(`task-launch-${fail}`);
    const res = await post(parent, body);
    assert.deepEqual([res.status, res.body.code, res.body.launchCode], [503, 'launch-failed', launchCode], JSON.stringify(res.body));
    await am.tell({ fail: false });
    const again = await post(parent, body);
    assert.deepEqual([again.status, again.body.code, again.body.id, again.body.launchCode], [409, 'spawn-failed', res.body.id, launchCode]);
  }
});

test('only the sender itself subscribes a callback', async () => {
  // A `?from=` is the audited origin itself; one that names its sender in the body can differ from it.
  for (const origin of [other, 'operator']) {
    const body = { ...spawnBody(), from: parent };
    const before = count();
    const res = await am.api('POST', '/api/agents?cli=claude', body, origin);
    assert.deepEqual([res.status, res.body.code], [403, 'sender-mismatch'], JSON.stringify(res.body));
    assert.equal(count(), before);
    assert.equal(reservation(body.requestId), null);
  }
});

test('completion is refused on adopt, for another value, and without a usable requestId or CLI', async () => {
  await refused(400, 'invalid-launch-option', spawnBody(), { extra: `&adoptSessionUuid=${randomUUID()}&path=.` });
  const adopt = await am.api('POST', `/api/agents/adopt?from=${parent}&cli=claude&adoptSessionUuid=${randomUUID()}&path=.`, spawnBody(), parent);
  assert.equal(adopt.status, 400, JSON.stringify(adopt.body));
  await refused(400, 'invalid-input', { prompt: 'do X', requestId: randomUUID(), completion: 'always' });
  await refused(400, 'invalid-input', { prompt: 'do X', requestId: randomUUID(), completion: null });
  await refused(400, 'invalid-input', { prompt: 'do X', completion: 'notify' });
  await refused(400, 'invalid-input', { prompt: 'x'.repeat(40001), requestId: randomUUID(), completion: 'notify' });
  await refused(400, 'completion-unsupported-cli', spawnBody(), { cli: 'hermes' });
  await am.tell({ env: { AM_CODEX_BINDINGS_PILOT: '1', AM_CODEX_SHARED_CREATE: '1' } });
  await refused(400, 'invalid-launch-option', spawnBody(), { cli: 'codex' });
  await am.tell({ env: { AM_CODEX_BINDINGS_PILOT: '0', AM_CODEX_SHARED_CREATE: '0' } });
  await refused(409, 'delegation-unsupported', spawnBody(), {}, shell);
});

test('a model or folder the creation refuses reserves nothing, and the corrected request is accepted', async () => {
  const body = spawnBody('task-model');
  await refused(400, 'invalid-launch-option', body, { extra: '&model=no-such-model' });
  await refused(400, 'invalid-input', body, { extra: '&path=../outside' });
  await refused(400, 'invalid-input', body, { extra: '&group=no-such-group' });
  await ok(parent, body);
});

test('an agent that is itself delegated cannot spawn with a callback', async () => {
  const child = (await ok(parent, spawnBody('task-chain'))).id;
  await refused(409, 'delegation-busy', spawnBody(), {}, child);
});

test('while the spawned agent is deleted a repeat answers its job or spawn-session-gone, and creates nothing', async () => {
  // With a job.
  const done = spawnBody('task-delete-job');
  const withJob = await ok(parent, done);
  // Without one: the pane showed a dialog.
  await am.tell({ screen: 'dialog' });
  const open = spawnBody('task-delete-nojob');
  const timedOut = await post(parent, open);
  assert.equal(timedOut.status, 409);
  await am.tell({ screen: 'ready' });
  // The sweep the archive's stop starts is held, so the delete that follows stays open.
  await am.tell({ hold: true });
  for (const id of [withJob.id, timedOut.body.id]) assert.equal((await am.api('POST', `/api/sessions/${id}/archive`, {})).status, 200);
  const deletes = [withJob.id, timedOut.body.id].map((id) => am.api('DELETE', `/api/sessions/${id}`));
  await sleep(300);
  const before = count();
  assert.equal((await ok(parent, done)).id, withJob.id);
  const gone = await post(parent, open);
  assert.deepEqual([gone.status, gone.body.code, gone.body.id], [409, 'spawn-session-gone', timedOut.body.id], JSON.stringify(gone.body));
  assert.equal(count(), before);
  await am.tell({ hold: false });
  for (const res of await Promise.all(deletes)) assert.equal(res.status, 200, JSON.stringify(res.body));
  const after = await post(parent, open);
  assert.deepEqual([after.status, after.body.code], [409, 'spawn-session-gone']);
  assert.equal(count(), before - 2);
});

test('an id a spawn has reserved cannot be taken by a queued prompt', async () => {
  await am.tell({ screen: 'dialog' });
  const body = spawnBody('task-reserved');
  assert.equal((await post(parent, body)).status, 409);
  const res = await am.api('POST', `/api/agents/${other}/prompt?from=${parent}`, { requestId: body.requestId, text: 'queued' }, parent);
  assert.deepEqual([res.status, res.body.code], [409, 'delegation-conflict'], JSON.stringify(res.body));
});

test('a spawn without completion answers as before', async () => {
  const res = await am.created(`/api/agents?from=${parent}&cli=claude`, { prompt: 'plain' }, parent);
  assert.deepEqual([res.completionSubscribed, res.delegation], [undefined, undefined]);
  assert.equal(am.stored(res.id).spawnedBy, parent);
});

await runSuite(tests, {
  async before() {
    am = await startServer();
    parent = await agent();
    other = await agent();
    shell = (await am.created('/api/sessions', { cli: 'shell' })).id;
    for (const name of ['alpha', 'beta']) {
      const made = await am.api('POST', '/api/groups', { name });
      assert.ok(made.status < 300, JSON.stringify(made.body));
      if (name === 'alpha') group = made.body.id; else otherGroup = made.body.id;
    }
  },
  after: () => am?.stop(),
});

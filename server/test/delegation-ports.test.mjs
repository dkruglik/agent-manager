// The prepare and notify ports of index.js, built by delegation-ports.js (REQ-16, REQ-17, REQ-18).
// Run with: node test/delegation-ports.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { randomUUID } from 'node:crypto';
import { makePrepare, makeNotify, makeLocate, dispatchText } from '../src/delegation-ports.js';

const sessions = {
  vibe: { id: 'vibe', cli: 'vibe', name: 'v', sessionUuid: 'vs' }, cursor: { id: 'cursor', cli: 'cursor', name: 'u', sessionUuid: 'cs' },
  gemini: { id: 'gemini', cli: 'gemini', name: 'g' }, local: { id: 'local', cli: 'codex', name: 'l' }, claude: { id: 'claude', cli: 'claude', name: 'c' },
  shared: { id: 'shared', cli: 'codex', name: 'x', shared: true }, remote: { id: 'remote', cli: 'remote', name: 'r' },
  opencode: { id: 'opencode', cli: 'opencode', name: 'o' }, child: { id: 'child', cli: 'claude', name: 'kid' },
};
const shared = (s) => s?.shared === true;
const store = { get: (id) => sessions[id] };
const tmp = (t) => { const r = fs.mkdtempSync(path.join(os.tmpdir(), 'am-ports-')); t.after(() => fs.rmSync(r, { recursive: true, force: true })); return r; };
const codexInput = (log) => ({ agentSource: (id) => ({ id, name: id }), context: () => {}, sendFromAgent: async (...a) => { log.push(a); return { ok: true }; } });

function notifyFixture(t) {
  const dir = tmp(t), delivered = [], sent = [];
  const notify = makeNotify({ store, shared, codexInput: codexInput(sent), dir,
    deliver: async (parent, ...rest) => { delivered.push(parent.id); assert.ok(fs.existsSync(path.join(dir, 'notify', callbackId + '.json')), 'receipt must exist before the paste'); return true; } });
  let callbackId = randomUUID();
  const job = (parentId) => ({ id: randomUUID(), parentId, targetId: 'child', targetIdentity: JSON.stringify({ id: 'child', sessionUuid: 'k1', name: 'kid', cli: 'claude', threadId: null, binding: null }), callbackId, evidence: { outcome: 'completed', reason: 'end-turn' } });
  return { dir, delivered, sent, notify, job, newId: () => (callbackId = randomUUID()), receipt: () => path.join(dir, 'notify', callbackId + '.json') };
}
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

for (const parent of ['vibe', 'cursor', 'gemini', 'local', 'claude']) {
  test(`notify: a ${parent} parent is pasted through the receipt, once per callback id`, async (t) => {
    const f = notifyFixture(t), job = f.job(parent);
    await f.notify(job, () => {});
    assert.deepEqual(f.delivered, [parent]);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.receipt(), 'utf8')), { status: 'accepted' });
    assert.deepEqual(await f.notify(job, () => {}), { ok: true, repeated: true });
    assert.deepEqual(f.delivered, [parent]);
    assert.deepEqual(f.sent, []);
  });
}

test('notify: a callback whose receipt already reads sending is never pasted and is notification-uncertain', async (t) => {
  const f = notifyFixture(t), job = f.job('vibe');
  fs.mkdirSync(path.join(f.dir, 'notify'), { recursive: true }); fs.writeFileSync(f.receipt(), JSON.stringify({ status: 'sending' }));
  assert.equal(await code(f.notify(job, () => {})), 'delegation-notify-uncertain');
  assert.deepEqual(f.delivered, []);
});

test('notify: a remote or missing parent is 409 delegation-unsupported and nothing is delivered', async (t) => {
  const f = notifyFixture(t);
  for (const id of ['remote', 'gone']) assert.equal(await code(f.notify(f.job(id), () => {})), 'delegation-unsupported', id);
  assert.deepEqual(f.delivered, []);
  assert.equal(fs.existsSync(path.join(f.dir, 'notify')), false);
});

test('notify: a shared Codex parent goes to sendFromAgent and writes no notify receipt', async (t) => {
  const f = notifyFixture(t), job = f.job('shared');
  await f.notify(job, () => {});
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], 'shared');
  assert.equal(f.sent[0][1].requestId, job.callbackId);
  assert.deepEqual(f.delivered, []);
  assert.equal(fs.existsSync(path.join(f.dir, 'notify')), false);
});

function prepareFixture(overrides = {}) {
  const calls = [];
  const prepare = makePrepare({ store, shared, codexInput: codexInput([]), state: async () => 'waiting', refreshCursorPin: () => {}, refreshVibePin: () => {},
    sharedCodexRollout: async () => '/rollout', cursorTranscriptPath: async () => '/cursor', vibeTranscriptPath: async () => '/vibe',
    traceLocation: async (s) => { calls.push(s.id); return { path: '/sqlite.db' }; }, traceCheckpoint: (file) => ({ file, size: 0 }), ...overrides });
  return { prepare, calls };
}

test('prepare: a remote parent or target, or a missing session, is 409 delegation-unsupported, never delegation-trace', async () => {
  const { prepare, calls } = prepareFixture({ traceLocation: async () => null });
  for (const [parent, target] of [['remote', 'claude'], ['claude', 'remote'], ['gone', 'claude'], ['claude', 'gone']]) {
    assert.equal(await code(prepare(parent, target, 'x')), 'delegation-unsupported', `${parent}->${target}`);
  }
  assert.deepEqual(calls, []);
});

test('prepare: a state-tier target is prepared with tier "state", no trace and no trace lookup', async () => {
  const { prepare, calls } = prepareFixture({ traceLocation: async () => null });
  for (const [parent, target] of [['claude', 'gemini'], ['claude', 'opencode'], ['claude', 'local'], ['gemini', 'opencode']]) {
    const out = await prepare(parent, target, 'x');
    assert.equal(out.tier, 'state', `${parent}->${target}`); assert.equal(out.cursor.file, null);
  }
  assert.deepEqual(calls, []);
  assert.equal((await prepareFixture().prepare('gemini', 'vibe', 'x')).tier, 'transcript');
});

test('prepare: any promptable parent with a transcript-tier target is prepared; the trace is required only for those targets', async () => {
  const { prepare } = prepareFixture({ vibeTranscriptPath: async () => null, cursorTranscriptPath: async () => null, traceLocation: async () => null, sharedCodexRollout: async () => null });
  // claude has no pinned trace here, so a transcript-tier target fails with delegation-trace
  assert.equal(await code(prepare('gemini', 'child', 'x')), 'delegation-trace');
  const ok = prepareFixture();
  const out = await ok.prepare('gemini', 'child', 'x');
  assert.equal(out.cli, 'claude'); assert.equal(out.cursor.file, '/sqlite.db');
  assert.equal((await ok.prepare('gemini', 'vibe', 'x')).vibe.chat, 'vs');
  assert.equal((await ok.prepare('local', 'cursor', 'x')).cursor.chat, 'cs');
  assert.equal((await ok.prepare('claude', 'shared', 'x')).cursor.file, '/rollout');
});

test('prepare returns the sender name it hashed, and the dispatch text uses the name stored on the job, not the parent\'s current name', async () => {
  const { prepare } = prepareFixture();
  const out = await prepare('claude', 'child', 'hello');
  assert.equal(out.senderName, 'c');
  assert.equal(out.expectedText, '[message from c:] hello');
  const job = { senderName: out.senderName };
  assert.equal(dispatchText(job, 'renamed', 'hello', false), out.expectedText);
  const sharedOut = await prepareFixture().prepare('claude', 'shared', 'x');
  assert.equal(sharedOut.senderName, 'claude');
  assert.equal(dispatchText({ senderName: 'old' }, 'renamed', 'payload', true), 'payload');
});
test('a job without a stored name falls back to the current parent name', () => {
  assert.equal(dispatchText({}, 'now', 'p', false), '[message from now:] p');
});

test('prepare returns busy without touching the trace when the target is working; an unsupported pair still throws delegation-unsupported', async () => {
  const touched = [];
  const { prepare, calls } = prepareFixture({ state: async () => 'working', refreshCursorPin: () => touched.push('cursor-pin'), refreshVibePin: () => touched.push('vibe-pin'),
    traceCheckpoint: () => { touched.push('checkpoint'); return {}; } });
  assert.deepEqual(await prepare('claude', 'child', 'x'), { busy: true, cli: 'claude', tier: 'transcript' });
  assert.deepEqual(await prepare('claude', 'cursor', 'x'), { busy: true, cli: 'cursor', tier: 'transcript' });
  assert.deepEqual(await prepare('claude', 'gemini', 'x'), { busy: true, cli: 'gemini', tier: 'state' });
  assert.deepEqual(touched, []); assert.deepEqual(calls, []);
  assert.equal(await code(prepare('remote', 'claude', 'x')), 'delegation-unsupported');
  assert.equal(await code(prepare('claude', 'remote', 'x')), 'delegation-unsupported');
});

// The callback is attributed from what the job stored at create time, never from the live target (F5).
const pasteFixture = (t) => {
  const dir = tmp(t), texts = [], names = [], sent = [];
  const codex = { agentSource: () => { throw Object.assign(Error(), { code: 'codex-sender-archived' }); }, sendFromAgent: async (...a) => { sent.push(a); return { ok: true }; } };
  const notify = makeNotify({ store, shared, codexInput: codex, dir, deliver: async (parent, input, name) => { texts.push(input.text); names.push(name); return true; } });
  const job = (parentId, targetIdentity) => ({ id: randomUUID(), parentId, targetId: 'child', targetIdentity, callbackId: randomUUID(), evidence: { outcome: 'uncertain', reason: 'target-gone' } });
  return { notify, job, texts, names, sent };
};

test('notify: a gone target is named from the stored identity', async (t) => {
  const f = pasteFixture(t);
  await f.notify(f.job('claude', JSON.stringify({ id: 'child', sessionUuid: 'k1', name: 'Old name', cli: 'claude', threadId: 'th-1', binding: null })), () => {});
  assert.deepEqual(f.names, ['Old name']);
  assert.match(f.texts[0], /^\[message from Old name:\] \[AM source \{"amSessionId":"child","threadId":"th-1"\}\]\n\[AM delegation result /);
});

test('notify: a missing or malformed stored identity falls back to the target id and types no control bytes', async (t) => {
  const f = pasteFixture(t);
  const hostile = JSON.stringify({ id: 'x\u001b[2J\u007f', name: 'a]\r\n[b\u009b', threadId: 'y\u009b', cli: 'claude' });
  for (const identity of [undefined, '{broken', 'null', '[1]', '"t1"', JSON.stringify({ id: 7, name: {}, threadId: [] }), hostile]) {
    await f.notify(f.job('claude', identity), () => {});
    const text = f.texts.at(-1), head = text.slice(0, text.indexOf('\n'));
    assert.match(head, /^\[message from [^\[\]\x00-\x1f\x7f-\x9f]+:\] \[AM source \{"amSessionId":"child","threadId":null\}\]$/, String(identity));
    assert.doesNotMatch(f.names.at(-1), /[\x00-\x1f\x7f-\x9f\[\]]/);
  }
});

test('notify: a shared Codex parent is handed the stored sender, in the shape agentSource returns', async (t) => {
  const f = pasteFixture(t), identity = { id: 'child', sessionUuid: 'k1', name: 'kid', cli: 'claude', threadId: null, binding: null };
  await f.notify(f.job('shared', JSON.stringify(identity)), () => {});
  assert.equal(JSON.stringify(f.sent[0][3].source), JSON.stringify(identity));
  assert.equal(f.sent[0][2], 'child');
});

// ---- the Claude late pin and locate (F7) ------------------------------------------------
test('prepare: a Claude target with a sessionUuid and no transcript is pinned by that id', async () => {
  const { prepare } = prepareFixture({ store: { get: (id) => id === 'claude' ? { ...sessions.claude, sessionUuid: 'u-1' } : sessions[id] }, traceLocation: async () => null });
  const p = await prepare('vibe', 'claude', 'do');
  assert.deepEqual([p.cursor, p.vibe], [{ file: null, chat: 'u-1', offset: 0 }, undefined]);
});

test('prepare: a Claude target with a transcript is pinned as before, without a chat', async () => {
  const { prepare } = prepareFixture({ store: { get: (id) => id === 'claude' ? { ...sessions.claude, sessionUuid: 'u-1' } : sessions[id] }, traceCheckpoint: (file) => ({ file, size: 0 }) });
  assert.deepEqual((await prepare('vibe', 'claude', 'do')).cursor, { file: '/sqlite.db', size: 0 });
});

test('locate: Claude is found by its id across project folders, Cursor and Vibe as before', async () => {
  const asked = [];
  const locate = makeLocate({ traceLocation: async (s) => { asked.push(s); return s.sessionUuid === 'u-1' ? { path: '/c.jsonl' } : null; },
    cursorTranscriptPath: async (id) => '/cursor/' + id, vibeTranscriptPath: async (id) => '/vibe/' + id });
  assert.deepEqual([await locate('claude', 'u-1'), await locate('claude', 'u-2'), await locate('cursor', 'c'), await locate('vibe', 'v')],
    ['/c.jsonl', null, '/cursor/c', '/vibe/v']);
  assert.deepEqual(asked[0], { cli: 'claude', sessionUuid: 'u-1' });
});

// Vibe session ownership: which session a pane's process holds (via the active
// lock files), when the pin follows it, and the delegation marker search over
// journals. Run with: node test/vibe-conversation.test.mjs
import test from 'node:test';

import assert from 'node:assert/strict';

import fs from 'node:fs';

import os from 'node:os';

import path from 'node:path';

import { vibeSessionForPid, vibeRepin, vibeTranscriptWithMarker, vibeUserText, vibeActionResult, vibePartTool, vibeNewestJournal, vibeApprovalPoll } from '../src/vibe-conversation.js';

const A = 'f4c51f89-1111-4222-8333-444455556666';

const B = '37c13ac9-1111-4222-8333-444455556666';

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-conv-'));
  const activeDir = path.join(tmp, 'active');
  const procRoot = path.join(tmp, 'proc');
  const root = path.join(tmp, 'unified');
  fs.mkdirSync(activeDir, { recursive: true });
  // procRoot/<pid>/stat: "<pid> (comm) S <ppid> …" — ppid is the field after the last ')'
  const proc = (pid, ppid) => {
    fs.mkdirSync(path.join(procRoot, String(pid)), { recursive: true });
    fs.writeFileSync(path.join(procRoot, String(pid), 'stat'), `${pid} (vibe) S ${ppid} ${pid} ${pid} 0 -1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`);
  };
  const lock = (id, pid) => fs.writeFileSync(path.join(activeDir, `${id}.lock.json`), JSON.stringify({ process_id: pid, session_id: id, acquired_at: 'x' }));
  const journal = (id, name, text) => {
    const d = path.join(root, id, 'journal');
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, name);
    fs.writeFileSync(f, text);
    return f;
  };
  return { tmp, activeDir, procRoot, root, proc, lock, journal, opts: { activeDir, procRoot } };
}

test('one lock whose process is in the pane tree resolves to that session', () => {
  const f = fixture();
  f.proc(100, 1); f.proc(200, 100); // pane root 100, vibe child 200
  f.lock(A, 200);
  assert.deepEqual(vibeSessionForPid(100, f.opts), { id: A });
});

test('the pane root itself holding the lock also counts', () => {
  const f = fixture();
  f.proc(100, 1);
  f.lock(A, 100);
  assert.deepEqual(vibeSessionForPid(100, f.opts), { id: A });
});

test('two sessions in the tree are ambiguous', () => {
  const f = fixture();
  f.proc(100, 1); f.proc(200, 100); f.proc(201, 200);
  f.lock(A, 200); f.lock(B, 201);
  assert.equal(vibeSessionForPid(100, f.opts), null);
});

test('a lock from a process outside the pane tree is ignored', () => {
  const f = fixture();
  f.proc(100, 1); f.proc(999, 1);
  f.lock(A, 999);
  assert.equal(vibeSessionForPid(100, f.opts), null);
});

test('malformed locks are skipped', () => {
  const f = fixture();
  f.proc(100, 1);
  fs.writeFileSync(path.join(f.activeDir, 'junk.lock.json'), 'not json');
  fs.writeFileSync(path.join(f.activeDir, 'x.lock.json'), JSON.stringify({ process_id: 'no', session_id: 'no' }));
  assert.equal(vibeSessionForPid(100, f.opts), null);
});

test('bad root pid returns null', () => {
  assert.equal(vibeSessionForPid(0, {}), null);
  assert.equal(vibeSessionForPid(null, {}), null);
});

test('vibeRepin never takes a claimed session and follows a move', () => {
  const claimed = new Set([B]);
  assert.equal(vibeRepin({ owned: { id: A }, pinned: 'old', claimed }), A);
  assert.equal(vibeRepin({ owned: { id: B }, pinned: 'old', claimed }), null);
  assert.equal(vibeRepin({ owned: { id: A }, pinned: A, claimed }), null);
  assert.equal(vibeRepin({ owned: null, pinned: A, claimed }), null);
});

test('marker search finds the one journal holding it', async () => {
  const f = fixture();
  const marker = '[AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  const f1 = f.journal(A, '0000000000000001.jsonl', `{"type":"core_input","payload":{"input":{"type":"user_message","content":[{"type":"text","text":"do it ${marker}"}]}}}\n`);
  f.journal(B, '0000000000000001.jsonl', '{"type":"core_input","payload":{"input":{"type":"user_message","content":[{"type":"text","text":"unrelated"}]}}}\n');
  const hit = await vibeTranscriptWithMarker({ root: f.root, marker, since: 0 });
  assert.deepEqual(hit, { file: f1, session: A });
  assert.equal(await vibeTranscriptWithMarker({ root: f.root, marker, since: 0, exclude: f1 }), null);
});

test('a marker in two journals is ambiguous and moves nothing', async () => {
  const f = fixture();
  const marker = '[AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  f.journal(A, '0000000000000001.jsonl', `x ${marker}\n`);
  f.journal(B, '0000000000000001.jsonl', `y ${marker}\n`);
  assert.equal(await vibeTranscriptWithMarker({ root: f.root, marker, since: 0 }), null);
});

test('marker search ignores stale files', async () => {
  const f = fixture();
  const marker = '[AM delegation x]';
  const old = f.journal(A, '0000000000000001.jsonl', `old ${marker}\n`);
  const past = Date.now() - 60_000;
  const st = fs.statSync(old);
  fs.utimesSync(old, st.atime, new Date(past));
  assert.equal(await vibeTranscriptWithMarker({ root: f.root, marker, since: Date.now() - 1000 }), null);
});

test('vibeNewestJournal picks the last journal file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-journal-'));
  const root = path.join(tmp, '.vibe', 'logs', 'session', 'unified');
  const journal = (id, name, text) => {
    const d = path.join(root, id, 'journal');
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, name);
    fs.writeFileSync(f, text);
    return f;
  };
  assert.equal(await vibeNewestJournal(A, { HOME: tmp }), null);
  journal(A, '0000000000000001.jsonl', 'a\n');
  const f2 = journal(A, '0000000000000002.jsonl', 'b\n');
  assert.equal(await vibeNewestJournal(A, { HOME: tmp }), f2);
  assert.equal(await vibeNewestJournal('not-a-uuid', { HOME: tmp }), null);
});

test('journal record shapes', () => {
  const user = { type: 'core_input', payload: { input: { type: 'user_message', content: [{ type: 'text', text: 'hello\n' }] } } };
  assert.equal(vibeUserText(user), 'hello');
  assert.equal(vibeUserText({ type: 'action_result' }), null);
  assert.equal(vibeUserText({ type: 'core_input', payload: { input: { type: 'user_message', content: [{ type: 'text', text: '   ' }] } } }), null);
  const res = { type: 'action_result', payload: { result: { result: { finish_reason: 'tool_call', parts: [{ content: [{ type: 'tool_call', name: 'bash', input: { command: 'ls' } }] }] } } } };
  assert.equal(vibeActionResult(res).finish_reason, 'tool_call');
  assert.deepEqual(vibePartTool(vibeActionResult(res).parts[0]), { name: 'bash', input: { command: 'ls' } });
  assert.equal(vibeActionResult(user), null);
});

// ---------- the pane's open permission request ----------
const rec = (r) => JSON.stringify(r) + '\n';
const asked = (id, createdAt) => rec({ type: 'callback_registered', payload: { callback_id: id, kind: 'approval', routing: { createdAt } } });
const answered = (id) => rec({ type: 'callback_resolved', payload: { callback_id: id, state: 'resolved' } });
const modelStep = rec({ type: 'action_result', payload: { result: { result: { finish_reason: 'tool_call', parts: [] } } } });
function approvalFixture(since = 0) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-approval-'));
  const dir = path.join(home, '.vibe', 'logs', 'session', 'unified', A, 'journal');
  fs.mkdirSync(dir, { recursive: true });
  const file = (n) => path.join(dir, `${String(n).padStart(16, '0')}.jsonl`);
  let time = 0;
  const poll = vibeApprovalPoll(() => A, { since, env: { HOME: home }, now: () => (time += 5000) });
  return { file, poll, add: (n, text) => fs.appendFileSync(file(n), text), token: () => poll()?.token ?? null };
}

test('an open approval is reported until it is answered, each with its own token', () => {
  const f = approvalFixture();
  assert.equal(f.poll(), null);
  f.add(1, asked('a1', 1000));
  assert.deepEqual(f.poll(), { kind: 'permission', source: 'vibe-journal', token: 'a1' });
  f.add(1, asked('a2', 2000));
  assert.equal(f.token(), 'a1');
  f.add(1, answered('a1'));
  assert.equal(f.token(), 'a2');
  f.add(1, answered('a2'));
  assert.equal(f.token(), null);
});

test('a half-written record is read once it is complete', () => {
  const f = approvalFixture(), text = asked('a1', 1000);
  f.add(1, text.slice(0, 40));
  assert.equal(f.token(), null);
  f.add(1, text.slice(40));
  assert.equal(f.token(), 'a1');
});

test('an approval stays open across a new journal, and its answer there or a later model step ends it', () => {
  for (const end of [answered('a1'), modelStep]) {
    const f = approvalFixture();
    f.add(1, asked('a1', 1000));
    assert.equal(f.token(), 'a1');
    f.add(2, '');
    fs.rmSync(f.file(1));
    assert.equal(f.token(), 'a1');
    f.add(2, end);
    assert.equal(f.token(), null);
  }
});

test('a request left open by an earlier run of the pane is not reported', () => {
  const f = approvalFixture(5000);
  f.add(1, asked('old', 4000));
  assert.equal(f.token(), null);
  f.add(1, asked('new', 6000));
  assert.equal(f.token(), 'new');
});

test('a pane that moves to another session drops the request of the old one', () => {
  const f = approvalFixture();
  f.add(1, asked('a1', 1000));
  let id = A, time = 0;
  const home = path.resolve(f.file(1), '../../../../../../..');
  const poll = vibeApprovalPoll(() => id, { env: { HOME: home }, now: () => (time += 5000) });
  assert.equal(poll()?.token, 'a1');
  id = B;
  assert.equal(poll(), null);
});

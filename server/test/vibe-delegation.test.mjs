// Vibe as a delegation target: inputText, consumeEvidence over journal records,
// delegationSupported pairs, and scanEvidence following the session journal.
// Run with: node test/vibe-delegation.test.mjs
import fs from 'node:fs';

import path from 'node:path';

import os from 'node:os';

import assert from 'node:assert/strict';

import test from 'node:test';

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-deleg-'));

process.env.DATA_DIR = path.join(process.env.HOME, 'data');

const { consumeEvidence, hash, inputText, scanEvidence, delegationSupported } = await import('../src/delegations.js');

const ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

const user = (text) => ({ type: 'core_input', payload: { input: { type: 'user_message', content: [{ type: 'text', text }] } } });

const result = (finish_reason, parts) => ({ type: 'action_result', payload: { result: { result: { finish_reason, parts } } } });

const textPart = (text) => ({ content: [{ type: 'text', text }] });

test('inputText keeps the vibe prompt verbatim', () => {
  assert.equal(inputText('  hello [AM delegation x]  ', 'vibe'), 'hello [AM delegation x]');
  assert.equal(inputText('<timestamp>x</timestamp>', 'vibe'), '<timestamp>x</timestamp>'); // no cursor wrappers stripped
});

test('a matching core_input is the matched turn, stop completes with the answer', () => {
  const prompt = 'review the diff\n\n[AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  const e = {};
  const expected = hash(inputText(prompt, 'vibe'));
  consumeEvidence(e, result('tool_call', [textPart('working')]), expected, 'vibe');
  assert.equal(!!e.matched, false); // assistant records alone never match
  consumeEvidence(e, user(prompt), expected, 'vibe');
  assert.equal(e.matched, true);
  assert.equal(e.outcome, undefined);
  consumeEvidence(e, result('tool_call', [textPart('still working')]), expected, 'vibe');
  assert.equal(e.outcome, undefined);
  consumeEvidence(e, result('stop', [textPart('done: two findings')]), expected, 'vibe');
  assert.equal(e.outcome, 'completed');
  assert.equal(e.reason, 'harness-turn-ended');
  assert.equal(e.answer, 'still workingdone: two findings'); // accumulates across steps, like the cursor branch
});

test('a non-matching user input after the match fails closed', () => {
  const expected = hash('the task');
  const e = {};
  consumeEvidence(e, user('the task'), expected, 'vibe');
  consumeEvidence(e, user('something else'), expected, 'vibe');
  assert.equal(e.outcome, 'uncertain');
  assert.equal(e.reason, 'another-user-input');
});

test('a wrong prompt hash never matches', () => {
  const e = {};
  consumeEvidence(e, user('other'), hash('the task'), 'vibe');
  assert.equal(!!e.matched, false);
  consumeEvidence(e, result('stop', [textPart('answer')]), hash('the task'), 'vibe');
  assert.equal(e.outcome, undefined); // no match, no outcome
});

test('a failed finish reason marks the job failed', () => {
  const expected = hash('the task');
  const e = {};
  consumeEvidence(e, user('the task'), expected, 'vibe');
  consumeEvidence(e, result('error', []), expected, 'vibe');
  assert.equal(e.outcome, 'failed');
  assert.equal(e.reason, 'harness-error');
});

test('stop with no accumulated answer is uncertain, not completed', () => {
  const expected = hash('the task');
  const e = {};
  consumeEvidence(e, user('the task'), expected, 'vibe');
  consumeEvidence(e, result('stop', []), expected, 'vibe');
  assert.equal(e.outcome, 'uncertain');
  assert.equal(e.reason, 'no-final-result');
});

test('delegationSupported: vibe is a child target like cursor', () => {
  const shared = () => false;
  const vibePane = { cli: 'vibe' };
  const cursorPane = { cli: 'cursor' };
  const claudePane = { cli: 'claude' };
  assert.equal(delegationSupported(claudePane, vibePane, shared), true);
  assert.equal(delegationSupported(claudePane, cursorPane, shared), true);
  assert.equal(delegationSupported(vibePane, { cli: 'claude' }, shared), true); // any promptable pane may be a parent
  assert.equal(delegationSupported({ cli: 'cursor' }, vibePane, shared), true);
  assert.equal(delegationSupported(vibePane, vibePane, shared), true);
});

test('delegationSupported: a remote agent is refused as parent and as target', () => {
  const shared = () => false;
  assert.equal(delegationSupported({ cli: 'remote' }, { cli: 'vibe' }, shared), false);
  assert.equal(delegationSupported({ cli: 'vibe' }, { cli: 'remote' }, shared), false);
});

test('scanEvidence follows the vibe journal and completes the job', async () => {
  const dir = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', ID, 'journal');
  fs.mkdirSync(dir, { recursive: true });
  const prompt = 'do the thing [AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  const file = path.join(dir, '0000000000000001.jsonl');
  fs.writeFileSync(file, [
    JSON.stringify(user(prompt)),
    JSON.stringify(result('tool_call', [textPart('working')])),
    JSON.stringify(result('stop', [textPart('all done')])),
    '',
  ].join('\n'));
  const job = { cli: 'vibe', expectedHash: hash(inputText(prompt, 'vibe')), evidence: {}, vibe: { session: ID, file, chat: ID } };
  await scanEvidence(job);
  assert.equal(job.evidence.matched, true);
  assert.equal(job.evidence.outcome, 'completed');
  assert.equal(job.evidence.answer, 'workingall done'); // assistant text accumulates across steps, like the cursor branch
  assert.equal(job.evidence.caughtUp, true);
});

test('scanEvidence resolves the newest journal after rotation', async () => {
  const dir = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', ID, 'journal');
  const prompt = 'rotate me [AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  fs.writeFileSync(path.join(dir, '0000000000000002.jsonl'), [
    JSON.stringify(user(prompt)),
    JSON.stringify(result('stop', [textPart('rotated answer')])),
    '',
  ].join('\n'));
  const job = { cli: 'vibe', expectedHash: hash(inputText(prompt, 'vibe')), evidence: {}, vibe: { session: ID, file: path.join(dir, '0000000000000001.jsonl'), chat: ID } };
  await scanEvidence(job);
  assert.equal(job.evidence.outcome, 'completed');
  assert.equal(job.evidence.answer, 'rotated answer');
  assert.ok(job.vibe.file.endsWith('0000000000000002.jsonl'));
});

test('scanEvidence carries a match across rotation instead of trace-rewritten', async () => {
  const dir = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', ID, 'journal');
  const prompt = 'carry me [AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  const oldFile = path.join(dir, '0000000000000003.jsonl');
  const newFile = path.join(dir, '0000000000000004.jsonl');
  // The matched prompt is scanned from the old journal first.
  fs.writeFileSync(oldFile, [JSON.stringify(user(prompt)), ''].join('\n'));
  const job = { cli: 'vibe', expectedHash: hash(inputText(prompt, 'vibe')), evidence: {}, vibe: { session: ID, file: oldFile, chat: ID } };
  await scanEvidence(job);
  assert.equal(job.evidence.matched, true);
  assert.equal(job.evidence.outcome, undefined);
  // Rotation: the new journal holds only the final answer, not the prompt.
  fs.writeFileSync(newFile, [JSON.stringify(result('stop', [textPart('after rotation')])), ''].join('\n'));
  await scanEvidence(job);
  assert.equal(job.evidence.matched, true, 'the match survives rotation');
  assert.equal(job.evidence.outcome, 'completed');
  assert.equal(job.evidence.answer, 'after rotation');
  assert.ok(job.vibe.file.endsWith('0000000000000004.jsonl'));
});

// ---------- journals pruned before a scan: the session checkpoint ----------
// Vibe 3.2.9 starts a new journal every few records, keeps only the last two, and leaves an
// empty one at the end of a turn. Its checkpoint (CURRENT -> generations/<n>/) keeps the prompt,
// the turn's status and the final answer. Shapes recorded from a live session, 2026-12-28.
let sessionNo = 0;
const vibeSession = (prompt) => {
  const id = `3f2b8c1e-5a4d-4e6f-9b7a-${String(++sessionNo).padStart(12, '0')}`;
  const root = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', id);
  const put = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  const journal = (seq, records) => put(`journal/${String(seq).padStart(16, '0')}.jsonl`, records.map((r) => JSON.stringify(r) + '\n').join(''));
  const checkpoint = (seq, { text = prompt, turn = 'turn-1', status, outcome }) => {
    const gen = String(seq).padStart(16, '0'), chunk = String(seq).padStart(64, '0'), entry = `rs-${turn}`;
    put(`chunks/${chunk}.json`, JSON.stringify([
      { id: entry, type: 'message', role: 'user', turnId: turn, content: [{ type: 'text', text }] },
      { id: 'assistant-1', type: 'message', role: 'assistant', turnId: turn, content: [{ type: 'text', text: 'on it' }] },
    ]));
    put(`generations/${gen}/manifest.json`, JSON.stringify({ projection_state: { chunks: [chunk] } }));
    put(`generations/${gen}/projection-state.json`, JSON.stringify({ snapshot: { latestTurn: { id: turn, inputEntryId: entry, status } } }));
    put(`generations/${gen}/checkpoint.json`, JSON.stringify({ turn: outcome ? { type: 'terminal', turn_id: turn, outcome } : { type: 'running', turn_id: turn } }));
    put('CURRENT', JSON.stringify({ generation: gen, session_id: id }));
  };
  const job = { cli: 'vibe', expectedHash: hash(inputText(prompt, 'vibe')), evidence: {}, vibe: { session: id, chat: id, file: null } };
  return { root, journal, checkpoint, job, drop: (seq) => fs.rmSync(path.join(root, `journal/${String(seq).padStart(16, '0')}.jsonl`)) };
};
const done = (text) => ({ type: 'completed', output: [{ type: 'text', text }] });

test('a turn whose journals are already gone completes from the checkpoint', async () => {
  const s = vibeSession('six subagents [AM delegation a]');
  s.journal(299, []);
  s.checkpoint(298, { status: 'completed', outcome: done('all 6 finished') });
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.matched, true);
  assert.equal(s.job.evidence.outcome, 'completed');
  assert.equal(s.job.evidence.reason, 'harness-turn-ended');
  assert.equal(s.job.evidence.answer, 'all 6 finished');
});

test('a turn that ends just before the journal changes completes', async () => {
  const s = vibeSession('end then rotate [AM delegation b]');
  s.journal(1, [user('end then rotate [AM delegation b]'), result('tool_call', [textPart('working')])]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.matched, true);
  assert.equal(s.job.evidence.outcome, undefined);
  s.journal(1, [user('end then rotate [AM delegation b]'), result('tool_call', [textPart('working')]), result('stop', [textPart('the end')])]);
  s.journal(20, []);
  s.checkpoint(19, { status: 'completed', outcome: done('the end') });
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.outcome, 'completed');
  assert.equal(s.job.evidence.answer, 'the end');
});

test('a prompt missed in the journal is matched mid-turn from the checkpoint and stays matched', async () => {
  const s = vibeSession('long turn [AM delegation c]');
  s.journal(40, [result('tool_call', [textPart('step')])]);
  s.checkpoint(39, { status: 'in_progress' });
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.matched, true);
  assert.equal(s.job.evidence.outcome, undefined);
  s.job.vibe = JSON.parse(JSON.stringify(s.job.vibe)); // the job is saved and restored
  s.journal(40, [result('tool_call', [textPart('step')]), result('stop', [textPart('answer')])]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.outcome, 'completed');
  assert.match(s.job.evidence.answer, /answer$/);
});

test('a match survives every scan of the new journal, not only the first', async () => {
  const s = vibeSession('grow twice [AM delegation d]');
  s.journal(1, [user('grow twice [AM delegation d]')]);
  await scanEvidence(s.job);
  s.journal(2, [result('tool_call', [textPart('one ')])]);
  await scanEvidence(s.job);
  s.journal(2, [result('tool_call', [textPart('one ')]), result('tool_call', [textPart('two ')])]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.outcome, undefined, 'a grown journal is not a rewritten trace');
  s.journal(2, [result('tool_call', [textPart('one ')]), result('tool_call', [textPart('two ')]), result('stop', [textPart('three')])]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.outcome, 'completed');
  assert.equal(s.job.evidence.answer, 'one two three', 'no text is counted twice');
});

test('a failed or interrupted turn in the checkpoint fails the job', async () => {
  for (const [status, outcome] of [['failed', { type: 'failed', error: { code: 'model_stream_failed' } }], ['interrupted', { type: 'interrupted', reason: 'client interrupt' }]]) {
    const s = vibeSession(`ends ${status} [AM delegation e]`);
    s.journal(9, []);
    s.checkpoint(8, { status, outcome });
    await scanEvidence(s.job);
    assert.equal(s.job.evidence.outcome, 'failed');
    assert.equal(s.job.evidence.reason, `harness-${status}`);
  }
});

test("another turn's checkpoint never matches, and a later turn ends a checkpoint match as uncertain", async () => {
  const s = vibeSession('mine [AM delegation f]');
  s.journal(5, []);
  s.checkpoint(4, { text: 'someone else', turn: 'turn-0', status: 'completed', outcome: done('not mine') });
  await scanEvidence(s.job);
  assert.equal(!!s.job.evidence.matched, false);
  assert.equal(s.job.evidence.outcome, undefined);
  s.journal(9, []);
  s.checkpoint(8, { status: 'in_progress' });
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.matched, true);
  s.journal(15, []);
  s.checkpoint(14, { text: 'next prompt', turn: 'turn-2', status: 'in_progress' });
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.outcome, 'uncertain');
  assert.equal(s.job.evidence.reason, 'turn-changed');
});

test('a checkpoint that is missing, half written or names a path outside the session is ignored, then read again', async () => {
  const s = vibeSession('retry me [AM delegation g]');
  s.journal(9, []);
  s.checkpoint(8, { status: 'completed', outcome: done('later') });
  const current = path.join(s.root, 'CURRENT'), good = fs.readFileSync(current);
  for (const bad of ['{"generation":', JSON.stringify({ generation: '../../x' }), JSON.stringify({ generation: '0000000000000007' })]) {
    fs.writeFileSync(current, bad);
    await scanEvidence(s.job);
    assert.equal(s.job.evidence.outcome, undefined);
  }
  fs.writeFileSync(current, good);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.outcome, 'completed');
});

// ---------- Vibe 3.2.9 journal shapes (recorded from live sessions, 2026-12-30) ----------
const LIVE = fs.readFileSync(new URL('./fixtures/vibe-journal-3.2.9.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const LIVE_PROMPT = 'check the diff\n\n[AM delegation 123e4567-e89b-12d3-a456-426614174000]';
const asked = (id, createdAt) => ({ type: 'callback_registered', payload: { callback_id: id, kind: 'approval', routing: { callbackId: id, createdAt } } });
const answered = (id) => ({ type: 'callback_resolved', payload: { callback_id: id, state: 'resolved', result: { output: { type: 'approval', decision: { type: 'approve' } } } } });

test('a 3.2.9 turn is matched in the journal and answers without its reasoning', async () => {
  const s = vibeSession(LIVE_PROMPT);
  s.journal(1, LIVE.slice(0, 5));
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.matched, true);
  assert.equal(s.job.evidence.outcome, undefined);
  s.journal(1, LIVE);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.outcome, 'completed');
  assert.equal(s.job.evidence.answer, 'Reading the diff. No findings.');
});

test('an open approval is recorded with its time, and cleared once every one is answered', async () => {
  const s = vibeSession(LIVE_PROMPT), records = [...LIVE.slice(0, 4), asked('a1', 2000), asked('a2', 1000)];
  s.journal(1, records);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.blockedSince, 1000);
  s.journal(1, [...records, answered('a2')]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.blockedSince, 2000);
  s.journal(1, [...records, answered('a2'), answered('a1')]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.blockedSince, undefined);
  assert.equal(s.job.evidence.outcome, undefined);
});

test('an open approval survives a new journal until it is answered there', async () => {
  const s = vibeSession(LIVE_PROMPT);
  s.journal(1, [...LIVE.slice(0, 4), asked('a1', 1000)]);
  await scanEvidence(s.job);
  s.journal(2, [LIVE[4]]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.blockedSince, 1000);
  s.journal(2, [LIVE[4], answered('a1')]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.blockedSince, undefined);
});

test('a later model step clears an approval whose answer was never read', async () => {
  const s = vibeSession(LIVE_PROMPT);
  s.journal(1, [...LIVE.slice(0, 4), asked('a1', 1000)]);
  await scanEvidence(s.job);
  s.journal(2, [LIVE[4], LIVE[3]]);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.blockedSince, undefined);
});

test('an approval already open when the checkpoint gives the match is still seen', async () => {
  const s = vibeSession(LIVE_PROMPT);
  s.journal(9, [LIVE[3], asked('a1', 1000)]);
  s.checkpoint(8, { status: 'in_progress' });
  await scanEvidence(s.job);
  await scanEvidence(s.job);
  assert.equal(s.job.evidence.matched, true);
  assert.equal(s.job.evidence.blockedSince, 1000);
});

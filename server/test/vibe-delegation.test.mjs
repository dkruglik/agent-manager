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

test('scanEvidence follows the vibe journal and completes the job', () => {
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
  scanEvidence(job);
  assert.equal(job.evidence.matched, true);
  assert.equal(job.evidence.outcome, 'completed');
  assert.equal(job.evidence.answer, 'workingall done'); // assistant text accumulates across steps, like the cursor branch
  assert.equal(job.evidence.caughtUp, true);
});

test('scanEvidence resolves the newest journal after rotation', () => {
  const dir = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', ID, 'journal');
  const prompt = 'rotate me [AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  fs.writeFileSync(path.join(dir, '0000000000000002.jsonl'), [
    JSON.stringify(user(prompt)),
    JSON.stringify(result('stop', [textPart('rotated answer')])),
    '',
  ].join('\n'));
  const job = { cli: 'vibe', expectedHash: hash(inputText(prompt, 'vibe')), evidence: {}, vibe: { session: ID, file: path.join(dir, '0000000000000001.jsonl'), chat: ID } };
  scanEvidence(job);
  assert.equal(job.evidence.outcome, 'completed');
  assert.equal(job.evidence.answer, 'rotated answer');
  assert.ok(job.vibe.file.endsWith('0000000000000002.jsonl'));
});

test('scanEvidence carries a match across rotation instead of trace-rewritten', () => {
  const dir = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', ID, 'journal');
  const prompt = 'carry me [AM delegation 123e4567-e89b-12d3-a456-426614174000]';
  const oldFile = path.join(dir, '0000000000000003.jsonl');
  const newFile = path.join(dir, '0000000000000004.jsonl');
  // The matched prompt is scanned from the old journal first.
  fs.writeFileSync(oldFile, [JSON.stringify(user(prompt)), ''].join('\n'));
  const job = { cli: 'vibe', expectedHash: hash(inputText(prompt, 'vibe')), evidence: {}, vibe: { session: ID, file: oldFile, chat: ID } };
  scanEvidence(job);
  assert.equal(job.evidence.matched, true);
  assert.equal(job.evidence.outcome, undefined);
  // Rotation: the new journal holds only the final answer, not the prompt.
  fs.writeFileSync(newFile, [JSON.stringify(result('stop', [textPart('after rotation')])), ''].join('\n'));
  scanEvidence(job);
  assert.equal(job.evidence.matched, true, 'the match survives rotation');
  assert.equal(job.evidence.outcome, 'completed');
  assert.equal(job.evidence.answer, 'after rotation');
  assert.ok(job.vibe.file.endsWith('0000000000000004.jsonl'));
});

// An unchanged native transcript is not read or re-parsed again (F7 performance).
// Run with: node test/delegation-scan-skip.test.mjs
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-skip-'));
process.env.DATA_DIR = path.join(process.env.HOME, 'data');
const { hash, inputText, scanEvidence } = await import('../src/delegations.js');

const PROMPT = 'skip me [AM delegation 123e4567-e89b-12d3-a456-426614174000]';
const SID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';
const lines = rs => rs.map(r => JSON.stringify(r)).join('\n') + '\n';
const cUser = text => ({ role: 'user', message: { content: [{ type: 'text', text }] } });
const cAsst = text => ({ role: 'assistant', message: { content: [{ type: 'text', text }] } });
const vUser = text => ({ type: 'core_input', payload: { input: { type: 'user_message', content: [{ type: 'text', text }] } } });
const vStop = text => ({ type: 'action_result', payload: { result: { result: { finish_reason: 'stop', parts: [{ content: [{ type: 'text', text }] }] } } } });
// Reads go through file handles; their class is not exported, so take it from one.
const probe = await fsp.open(new URL(import.meta.url));
const FileHandle = Object.getPrototypeOf(probe);
await probe.close();
const reads = t => { const m = t.mock.method(FileHandle, 'read'); return () => m.mock.callCount(); };
const tmp = name => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scan-file-')), name);

const cursorJob = file => ({ cli: 'cursor', expectedHash: hash(inputText(PROMPT, 'cursor')), evidence: {}, cursor: { file } });

test('an unchanged Cursor transcript is not read again; a changed one is', async t => {
  const file = tmp('t.jsonl');
  fs.writeFileSync(file, lines([cUser(PROMPT)]));
  const count = reads(t), job = cursorJob(file);
  await scanEvidence(job);
  const first = count(), snapshot = structuredClone(job.evidence);
  assert.ok(first > 0);
  assert.equal(job.evidence.matched, true);
  await scanEvidence(job); await scanEvidence(job);
  assert.equal(count(), first, 'no read while the file is unchanged');
  assert.deepEqual(job.evidence, snapshot, 'a skipped scan leaves the evidence as it was');
  fs.appendFileSync(file, lines([cAsst('done'), { type: 'turn_ended', status: 'success' }]));
  await scanEvidence(job);
  assert.ok(count() > first, 'a grown file is read');
  assert.equal(job.evidence.outcome, 'completed');
});

test('a rewritten Cursor transcript of the same size but a new mtime is read again', async t => {
  const file = tmp('t.jsonl');
  fs.writeFileSync(file, lines([cUser(PROMPT), cAsst('aaaa')]));
  fs.utimesSync(file, new Date(1e12), new Date(1e12));
  const count = reads(t), job = cursorJob(file);
  await scanEvidence(job);
  const first = count();
  assert.equal(job.evidence.answer, 'aaaa');
  fs.writeFileSync(file, lines([cUser(PROMPT), cAsst('bbbb')]));
  fs.utimesSync(file, new Date(1e12 + 5000), new Date(1e12 + 5000));
  await scanEvidence(job);
  assert.ok(count() > first, 'same size, new mtime: read again');
  assert.equal(job.evidence.answer, 'bbbb');
});

test('a Cursor transcript not ending on a record boundary is retried, not skipped', async t => {
  const file = tmp('t.jsonl');
  fs.writeFileSync(file, lines([cUser(PROMPT)]) + '{"role":"assi');
  const count = reads(t), job = cursorJob(file);
  await scanEvidence(job);
  assert.equal(job.evidence.caughtUp, false);
  const first = count();
  await scanEvidence(job);
  assert.ok(count() > first, 'the unfinished file is read again');
  fs.writeFileSync(file, lines([cUser(PROMPT)]));
  await scanEvidence(job);
  assert.equal(job.evidence.caughtUp, true);
  assert.equal(job.evidence.matched, true);
});

const vibeDir = () => {
  const dir = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', SID, 'journal');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const vibeJob = file => ({ cli: 'vibe', expectedHash: hash(inputText(PROMPT, 'vibe')), evidence: {}, vibe: { session: SID, file, chat: SID } });

test('an unchanged Vibe journal is not read again; a changed or rotated one is', async t => {
  const dir = vibeDir(), a = path.join(dir, '0000000000000001.jsonl'), b = path.join(dir, '0000000000000002.jsonl');
  fs.writeFileSync(a, lines([vUser(PROMPT)]));
  const count = reads(t), job = vibeJob(a);
  await scanEvidence(job);
  const first = count(), snapshot = structuredClone(job.evidence);
  assert.equal(job.evidence.matched, true);
  await scanEvidence(job); await scanEvidence(job);
  assert.equal(count(), first, 'no read while the journal is unchanged');
  assert.deepEqual(job.evidence, snapshot);
  fs.appendFileSync(a, lines([vStop('grown')]));
  await scanEvidence(job);
  const second = count();
  assert.ok(second > first, 'a grown journal is read');
  assert.equal(job.evidence.answer, 'grown');
  await scanEvidence(job);
  assert.equal(count(), second, 'unchanged again');
  fs.writeFileSync(b, lines([vStop('after rotation')]));
  await scanEvidence(job);
  assert.ok(count() > second, 'a rotated journal is read');
  assert.ok(job.vibe.file.endsWith('0000000000000002.jsonl'));
});

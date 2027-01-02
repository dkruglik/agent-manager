// Terminal jobs and their callback receipts are pruned after 30 days; a corrupt journal file is left in place.
// Run with: node test/delegation-prune.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { randomUUID } from 'node:crypto';
import { Delegations } from '../src/delegations.js';
import { JOB_RETENTION_MS, PRUNE_EVERY_MS, pruneJobs, startupErrorLine } from '../src/delegation-prune.js';
import { resetLogOnce } from '../src/log-once.js';

const DAY = 86400000;
const NOW = 100 * DAY;
function fixture(t, assertWritable = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-prune-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'journal'); fs.mkdirSync(path.join(dir, 'notify'), { recursive: true });
  const clock = { now: NOW };
  const job = (state, updatedAt) => { const id = randomUUID(), callbackId = randomUUID();
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ version: 1, id, parentId: 'p', targetId: 't', parentIdentity: 'p', targetIdentity: 't', cli: 'claude', key: 'k', state, createdAt: 1, expiresAt: 2, updatedAt, callbackId, evidence: {} }));
    fs.writeFileSync(path.join(dir, 'notify', callbackId + '.json'), '{}');
    return { id, callbackId }; };
  const has = (id) => fs.existsSync(path.join(dir, id + '.json')), hasReceipt = (c) => fs.existsSync(path.join(dir, 'notify', c + '.json'));
  const open = () => new Delegations({ dir, identity: (id) => id, state: async () => 'waiting', assertWritable: (...a) => assertWritable(...a), now: () => clock.now });
  return { dir, clock, job, has, hasReceipt, open };
}

test('a terminal job 30 days after its last update is deleted with its receipt; one a day younger and every non-terminal job stay', (t) => {
  const f = fixture(t);
  const old = f.job('delivered', NOW - JOB_RETENTION_MS), young = f.job('failed', NOW - JOB_RETENTION_MS + DAY);
  const active = f.job('watching', NOW - 90 * DAY), ready = f.job('ready', NOW - 90 * DAY);
  const d = f.open(); d.lastFind.set(old.id, 1);
  pruneJobs(d);
  assert.equal(f.has(old.id), false); assert.equal(f.hasReceipt(old.callbackId), false);
  assert.equal(d.jobs.has(old.id), false); assert.equal(d.written.has(old.id), false); assert.equal(d.lastFind.has(old.id), false);
  for (const j of [young, active, ready]) { assert.equal(f.has(j.id), true); assert.equal(f.hasReceipt(j.callbackId), true); assert.equal(d.jobs.has(j.id), true); }
});

test('a pruned id can be used for new work, and the 10000 cap frees up', async (t) => {
  const f = fixture(t);
  const old = f.job('expired', NOW - 31 * DAY); const d = f.open();
  for (let i = 0; i < 9999; i++) d.jobs.set('fill' + i, { id: 'fill' + i, state: 'delivered', updatedAt: NOW - 31 * DAY, callbackId: 'x' });
  await assert.rejects(d.create('a', 'b', { requestId: randomUUID(), text: 'x' }), { code: 'delegation-limit' });
  pruneJobs(d);
  assert.equal(d.jobs.size, 0); assert.equal(d.claims(old.id), false);
  d.prepare = async () => { throw Object.assign(new Error('stop'), { code: 'stop-here' }); };
  await assert.rejects(d.create('a', 'b', { requestId: old.id, text: 'x' }), { code: 'stop-here' });
});

test('a failed delete is retried on the next pass and does not stop the other jobs', (t) => {
  const f = fixture(t); resetLogOnce();
  const bad = f.job('delivered', NOW - 40 * DAY), good = f.job('cancelled', NOW - 40 * DAY);
  const receipt = path.join(f.dir, 'notify', bad.callbackId + '.json');
  fs.rmSync(receipt); fs.mkdirSync(receipt); // unlink of a directory fails with a non-ENOENT code
  const d = f.open(); const warns = []; const orig = console.warn; console.warn = (l) => warns.push(String(l));
  try { pruneJobs(d); pruneJobs(d); } finally { console.warn = orig; }
  assert.equal(f.has(good.id), false); assert.equal(d.jobs.has(good.id), false);
  assert.equal(f.has(bad.id), true); assert.equal(d.jobs.has(bad.id), true); assert.equal(d.written.has(bad.id), true);
  assert.equal(warns.length, 1); assert.match(warns[0], new RegExp(bad.id)); assert.doesNotMatch(warns[0], new RegExp(good.id));
  fs.rmdirSync(receipt); pruneJobs(d);
  assert.equal(f.has(bad.id), false); assert.equal(d.jobs.has(bad.id), false);
});

test('pruning runs at most once an hour and not while the space is locked', async (t) => {
  let locked = true; const f = fixture(t, () => { if (locked) throw Object.assign(new Error('locked'), { code: 'space-locked' }); });
  const a = f.job('delivered', NOW - 40 * DAY); const d = f.open();
  await d.tick(); assert.equal(f.has(a.id), true);
  locked = false; await d.tick(); assert.equal(f.has(a.id), false);
  const b = f.job('delivered', NOW - 40 * DAY); d.jobs.set(b.id, JSON.parse(fs.readFileSync(path.join(f.dir, b.id + '.json'))));
  f.clock.now += PRUNE_EVERY_MS - 1; await d.tick(); assert.equal(f.has(b.id), true);
  f.clock.now += 1; await d.tick(); assert.equal(f.has(b.id), false);
});

test('a corrupt job file no longer fails the load: it is left in place and its id stays reserved', (t) => {
  const f = fixture(t);
  const bad = randomUUID(); fs.writeFileSync(path.join(f.dir, bad + '.json'), '{not json');
  const old = randomUUID(); fs.writeFileSync(path.join(f.dir, old + '.json'), JSON.stringify({ version: 2, id: old }));
  const good = f.job('watching', NOW);
  const d = f.open();
  assert.deepEqual([...d.jobs.keys()], [good.id]);
  assert.equal(d.claims(bad), true); assert.equal(d.claims(old), true);
  assert.equal(f.has(bad), true); assert.equal(f.has(old), true);
});

test('a startup error that is not a journal load error names its type and code, never its message or path', () => {
  const eacces = Object.assign(new Error('EACCES: permission denied, mkdir /secret/data/delegations'), { code: 'EACCES' });
  const line = startupErrorLine(eacces);
  assert.equal(line, '[delegations] unavailable (Error: EACCES); automatic follow-up disabled');
  assert.doesNotMatch(line, /secret|permission/);
  assert.equal(startupErrorLine(new ReferenceError('x is not defined')), '[delegations] unavailable (ReferenceError); automatic follow-up disabled');
  assert.equal(startupErrorLine({ name: '../../x', code: 'a b' }), '[delegations] unavailable; automatic follow-up disabled');
  assert.equal(startupErrorLine(undefined), '[delegations] unavailable; automatic follow-up disabled');
});

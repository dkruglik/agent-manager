// Settings, Resource guard group: the draft is checked with the server's rules,
// valid values reach the config write, and the server's error text is what is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-rg-settings-'));
const load = async (entry, name) => {
  const outfile = path.join(tmp, name);
  await build({ entryPoints: [path.join(WEB, entry)], outfile, bundle: true, format: 'esm', platform: 'neutral' });
  return import(pathToFileURL(outfile).href);
};
const { draftOf, parseDraft, resyncDraft, resyncState } = await load('src/resourceGuardSettings.ts', 'rg.mjs');
const api = await load('src/api.ts', 'api.mjs');
fs.rmSync(tmp, { recursive: true, force: true });

const stored = {
  enabled: true, maxLiveSubagents: 3, memorySoftBytes: 1610612736, memoryHardBytes: 2684354560,
  memoryTotalBytes: 4831838208, sampleIntervalSecs: 5, staleSlotSecs: 1800,
};

test('the Settings group saves valid values and shows the server\'s error for invalid ones', async () => {
  const draft = { ...draftOf(stored), maxLiveSubagents: '5', memorySoftBytes: '2', memoryHardBytes: '3', memoryTotalBytes: '6' };
  const ok = parseDraft(draft, stored);
  assert.deepEqual(ok.value, { ...stored, maxLiveSubagents: 5, memorySoftBytes: 2147483648, memoryHardBytes: 3221225472, memoryTotalBytes: 6442450944 });

  // A value that is not a number is refused in the browser, nothing is sent.
  assert.match(parseDraft({ ...draft, maxLiveSubagents: 'abc' }, stored, 'maxLiveSubagents').error, /whole number/);
  // A value the browser accepts but the server refuses: the server's text is shown.
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = { url: String(url), body: JSON.parse(init.body) };
    return { ok: false, status: 400, json: async () => ({ code: 'invalid-input', error: 'memoryHardBytes must be an integer greater than memorySoftBytes' }) };
  };
  const bad = parseDraft({ ...draft, memorySoftBytes: '3', memoryHardBytes: '2' }, stored);
  assert.equal(bad.error, undefined);
  await assert.rejects(api.saveConfig({ resourceGuard: bad.value }, 'rev-1'),
    /memoryHardBytes must be an integer greater than memorySoftBytes/);
  assert.equal(sent.body.resourceGuard.memoryHardBytes, 2147483648);
});

test('the draft round-trips the stored values', () => {
  assert.deepEqual(parseDraft(draftOf(stored), stored).value, stored);
});

test('after adopting a changed value, editing one field changes only that field', () => {
  const adopted = { ...stored, memoryHardBytes: 4 * 1073741824, enabled: false };
  const staleDraft = draftOf(stored);
  const r = parseDraft({ ...staleDraft, maxLiveSubagents: '5' }, adopted, 'maxLiveSubagents');
  assert.deepEqual(r.value, { ...adopted, maxLiveSubagents: 5 });
});

test('an invalid field is reported by its field name with a plain label', () => {
  const r = parseDraft({ ...draftOf(stored), memorySoftBytes: 'x' }, stored, 'memorySoftBytes');
  assert.equal(r.field, 'memorySoftBytes');
  assert.doesNotMatch(r.error, /memorySoftBytes/);
});

test('the form\'s own save keeps the other drafts; a change from outside replaces them', () => {
  const typing = { ...draftOf(stored), memorySoftBytes: 'abc', maxLiveSubagents: '4' };
  const own = parseDraft(typing, stored, 'maxLiveSubagents').value;
  // The stored value now equals what the form committed: nothing is rebuilt.
  assert.equal(resyncDraft(typing, own, own), typing);
  assert.equal(resyncDraft(typing, own, own).memorySoftBytes, 'abc');
  // A reload or "take theirs" gives a value the form did not commit: the draft is rebuilt.
  const theirs = { ...stored, memoryHardBytes: 4 * 1073741824 };
  assert.deepEqual(resyncDraft(typing, theirs, own), draftOf(theirs));
  // Before the form has committed anything, a new value is outside.
  assert.deepEqual(resyncDraft(typing, theirs, null), draftOf(theirs));
});

test('a rebuilt draft forgets what the form committed, so the same value coming back from outside is not mistaken for the form\'s own', () => {
  const five = { ...stored, maxLiveSubagents: 5 };
  const four = { ...stored, maxLiveSubagents: 4 };
  // 1. The form commits 5.
  let s = resyncState(draftOf(five), five, five);
  assert.equal(s.draft.maxLiveSubagents, '5');
  // 2. "Take theirs" brings 4: the draft is rebuilt.
  s = resyncState(s.draft, four, s.committed);
  assert.equal(s.draft.maxLiveSubagents, '4');
  assert.equal(s.committed, null);
  // 3. Another client saved 5 and the page reloads: the draft must follow, not keep 4.
  s = resyncState(s.draft, five, s.committed);
  assert.equal(s.draft.maxLiveSubagents, '5');
});

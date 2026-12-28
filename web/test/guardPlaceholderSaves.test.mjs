// The settings store and a guard shown as placeholders: its saves leave resourceGuard out until
// the operator edits the guard, an old conflict's note does not come back, and a refused value is known.
// Run with: node test/guardPlaceholderSaves.test.mjs  (from web/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(WEB, 'test', `.guard-placeholder-${process.pid}.mjs`); // beside node_modules, so react resolves
const STUB = `
export class SettingsConflict extends Error { constructor(m, code, rev, value, guard = null) { super(m); this.code = code; this.rev = rev; this.value = value; this.guard = guard; } }
export class SettingsRejected extends Error {}
export const net = { sent: [], next: null };
export const saveConfig = async (body, base) => {
  net.sent.push({ body: JSON.parse(JSON.stringify(body)), base });
  if (net.hang) { net.hang = false; return new Promise(() => {}); } // an answer that never comes
  const n = net.next; net.next = null;
  if (n) throw n;
  return { ok: true, ...body, rev: 'rev-' + net.sent.length, resourceGuardProblem: null, resourceGuardEnforcing: true };
};
export const getConfig = async () => net.stored ?? ({});
export const getSecrets = async () => ({});
export const saveSecrets = async (body, base) => { net.sent.push({ body, base }); const n = net.next; net.next = null; if (n) throw n; return { ok: true, rev: 'srev-' + net.sent.length }; };
export const getDerivedStatus = async () => ({ pending: false });
`;
await build({
  // The store and the alert that reads it, in one bundle, so both see the same store.
  stdin: { contents: `export * from './src/lib/settingsSaves.ts';\nexport { default as SettingsSaveAlert } from './src/components/SettingsSaveAlert.tsx';`, resolveDir: WEB, loader: 'ts' },
  outfile: out, bundle: true, format: 'esm', platform: 'node', packages: 'external', jsx: 'automatic',
  plugins: [{
    name: 'api-stub',
    setup(b) {
      b.onResolve({ filter: /^\.\.\/api$/ }, () => ({ path: 'api-stub', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `${STUB}\nglobalThis.__api = { net, SettingsConflict, SettingsRejected };`, loader: 'js' }));
    },
  }],
});
let S;
try { S = await import(pathToFileURL(out).href); } finally { fs.rmSync(out, { force: true }); }
const { net, SettingsConflict, SettingsRejected } = globalThis.__api;

const PLACEHOLDER = { enabled: false, maxLiveSubagents: 3 };
const cfg = (askAboveUsd, resourceGuard = PLACEHOLDER) => ({ jobs: { askAboveUsd }, resourceGuard });
const PROBLEM = { rev: 'r0', resourceGuard: PLACEHOLDER, resourceGuardProblem: 'the stored resourceGuard is not valid', resourceGuardEnforcing: false };
const tick = () => new Promise((res) => setImmediate(res));
// One store for the whole file: each test starts with nothing owed and no failure waiting.
test.beforeEach(() => { net.next = null; net.hang = false; net.stored = null; S.adoptServerSettings('config'); S.adoptServerSettings('secrets'); });

test('a page that read placeholders leaves resourceGuard out of its saves, "Keep mine" included', async () => {
  S.noteServerRead('config', PROBLEM);
  await S.configSaver.request(cfg(5));
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
  assert.equal(net.sent.at(-1).body.jobs.askAboveUsd, 5);
  // The file was corrected by hand: the next save is stale, and "Keep mine" sends the page's copy again.
  net.next = new SettingsConflict('stale', 'stale', 'r-hand', cfg(1, { enabled: true, maxLiveSubagents: 4 }), { problem: null, enforcing: true });
  await S.configSaver.request(cfg(6));
  await tick();
  await S.overwriteSettings('config');
  assert.equal(net.sent.at(-1).base, 'r-hand');
  assert.equal('resourceGuard' in net.sent.at(-1).body, false, 'the placeholder is not stored over the corrected guard');
});

test('a guard value that differs from the placeholders read is an edit: it is sent, and so is every later one', async () => {
  S.noteServerRead('config', PROBLEM);
  await S.configSaver.request(cfg(7, { enabled: true, maxLiveSubagents: 3 }));
  assert.deepEqual(net.sent.at(-1).body.resourceGuard, { enabled: true, maxLiveSubagents: 3 });
  await S.configSaver.request(cfg(7, PLACEHOLDER)); // unticked again: the operator's choice now
  assert.deepEqual(net.sent.at(-1).body.resourceGuard, PLACEHOLDER);
});

test('a read without a problem sends the guard as before', async () => {
  S.noteServerRead('config', { rev: 'r1', resourceGuardProblem: null, resourceGuardEnforcing: true });
  await S.configSaver.request(cfg(8, { enabled: true, maxLiveSubagents: 2 }));
  assert.deepEqual(net.sent.at(-1).body.resourceGuard, { enabled: true, maxLiveSubagents: 2 });
});

test('"Use theirs" does not bring back a note that a later read has cleared (review R6-S3)', async () => {
  S.noteServerRead('config', { rev: 'r2', resourceGuardProblem: null, resourceGuardEnforcing: true });
  net.next = new SettingsConflict('stale', 'stale', 'r3', cfg(1), { problem: 'old note', enforcing: true });
  await S.configSaver.request(cfg(9));
  await tick();
  assert.equal(S.settingsSlot('config').conflict.guard.problem, 'old note');
  S.noteServerRead('config', { rev: 'r3', resourceGuardProblem: null, resourceGuardEnforcing: true });
  S.adoptServerSettings('config');
  assert.equal(S.settingsSlot('config').guard.problem, null);
});

test('a save refused as invalid is marked, so no Retry is offered; the next accepted save clears the mark', async () => {
  S.noteServerRead('config', { rev: 'r4', resourceGuardProblem: null, resourceGuardEnforcing: true });
  net.next = new SettingsRejected('the stored resourceGuard is not valid');
  await S.configSaver.request(cfg(10));
  await tick();
  assert.equal(S.settingsSlot('config').rejected, true);
  await S.configSaver.request(cfg(11));
  await tick();
  assert.equal(S.settingsSlot('config').rejected, false);
});

// Review R11-I4: once the operator edited the guard, only taking the server's values (a reload, "Use theirs") may leave it out again.
const EDITED = { enabled: true, maxLiveSubagents: 3 };
test('an edited guard survives a conflict and a background read: "Keep mine" sends it', async () => {
  S.noteServerRead('config', PROBLEM);
  net.next = new SettingsConflict('stale', 'stale', 'r-other', cfg(1), { problem: PROBLEM.resourceGuardProblem, enforcing: false });
  await S.configSaver.request(cfg(20, EDITED));
  await tick();
  S.noteServerRead('config', { ...PROBLEM, rev: 'r-other' }); // a read while the edit is still owed
  await S.overwriteSettings('config');
  assert.deepEqual(net.sent.at(-1).body.resourceGuard, EDITED);
});

test('an edited guard survives a failed save and a background read: Retry sends it', async () => {
  S.noteServerRead('config', PROBLEM);
  net.next = new Error('503');
  await S.configSaver.request(cfg(21, EDITED));
  await tick();
  assert.equal(S.settingsSlot('config').rejected, false, 'only an invalid value is marked as not retryable');
  S.noteServerRead('config', PROBLEM);
  await S.configSaver.retry();
  assert.deepEqual(net.sent.at(-1).body.resourceGuard, EDITED);
});

test('"Use theirs" on placeholders marks them unedited again; on real values it does not', async () => {
  S.noteServerRead('config', { rev: 'r9', resourceGuardProblem: null, resourceGuardEnforcing: true });
  net.next = new SettingsConflict('stale', 'stale', 'r10', cfg(1), { problem: 'bad', enforcing: false });
  await S.configSaver.request(cfg(22, EDITED));
  await tick();
  S.adoptServerSettings('config');
  assert.equal(S.settingsSlot('config').guardPlaceholder, true);
  net.next = new SettingsConflict('stale', 'stale', 'r11', cfg(1), { problem: 'bad', enforcing: true });
  await S.configSaver.request(cfg(23));
  await tick();
  S.adoptServerSettings('config');
  assert.equal(S.settingsSlot('config').guardPlaceholder, false, 'an enforced last good value is not a placeholder');
});

// The placeholder state through "Use theirs" and through the secrets page (review R13-I1, I2, S1; R14-S1, S2).
test('after "Use theirs" on placeholders the next save leaves the guard out', async () => {
  S.noteServerRead('config', { rev: 'r20', resourceGuard: { enabled: true, maxLiveSubagents: 5 }, resourceGuardProblem: null, resourceGuardEnforcing: true });
  net.next = new SettingsConflict('stale', 'stale', 'r21', cfg(1), { problem: 'bad', enforcing: false });
  await S.configSaver.request(cfg(30, { enabled: true, maxLiveSubagents: 5 }));
  await tick();
  S.adoptServerSettings('config');
  await S.configSaver.request(cfg(31)); // the adopted value with another field changed
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
});

test('a secrets read does not end the placeholder state of the config page', async () => {
  S.noteServerRead('config', PROBLEM);
  S.noteServerRead('secrets', { rev: 's1' });
  await S.configSaver.request(cfg(32));
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
});

test('"Use theirs" on a conflict that carries no value does not throw, and the placeholder state stays', async () => {
  S.noteServerRead('config', PROBLEM);
  net.next = new SettingsConflict('stale', 'stale', null, null, null);
  await S.configSaver.request(cfg(33));
  await tick();
  assert.doesNotThrow(() => S.adoptServerSettings('config'));
  await S.configSaver.request(cfg(34)); // the form is unchanged: still the placeholders it read
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
});

test('"Use theirs" on the secrets page does not end the placeholder state of the config page', async () => {
  S.noteServerRead('config', PROBLEM);
  net.next = new SettingsConflict('stale', 'stale', 's9', { a: 'theirs' }, null);
  await S.secretsSaver.request({ a: 'mine' });
  await tick();
  S.adoptServerSettings('secrets');
  await S.configSaver.request(cfg(35));
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
});

// Review R11-S4: after a lost answer the page asks what is stored. A guard edit that is not in the
// stored value must not be reported as saved.
test('a lost answer counts as landed only when the stored value holds what was sent, the guard and the agent permissions included', () => {
  const stored = { jobs: { askAboveUsd: 5 }, agentPermissions: { a: true }, resourceGuard: { enabled: true, maxLiveSubagents: 4, staleSlotSecs: 1800 } };
  const sent = { jobs: { askAboveUsd: 5 }, agentPermissions: { a: true }, resourceGuard: { enabled: true, maxLiveSubagents: 4 } };
  const ok = { resourceGuardProblem: null, resourceGuardEnforcing: true };
  assert.equal(S.configLanded(sent, { ...stored, ...ok }, true), true, 'keys the server adds to the guard do not count');
  assert.equal(S.configLanded(sent, { ...stored, ...ok, resourceGuard: { ...stored.resourceGuard, maxLiveSubagents: 3 } }, true), false, 'the guard edit is not stored');
  assert.equal(S.configLanded(sent, { ...stored, ...ok, resourceGuard: { ...stored.resourceGuard, maxLiveSubagents: 3 } }, false), true, 'a guard that was left out of the save is not compared');
  assert.equal(S.configLanded(sent, { ...stored, resourceGuardProblem: 'bad', resourceGuardEnforcing: false }, true), false, 'placeholders read back are not the guard that was sent');
  assert.equal(S.configLanded(sent, { ...stored, ...ok, agentPermissions: { a: false } }, true), false);
  // Review R15-I2: the server stores the Claude switches in its own order; the page adds a switch at the end.
  const mine = { ...sent, agentPermissions: { claude: { allow: [], deny: [], blockWrites: true, blockReads: true } } };
  const disk = { ...stored, ...ok, agentPermissions: { claude: { allow: [], deny: [], blockReads: true, blockWrites: true } } };
  assert.equal(S.configLanded(mine, disk, true), true, 'the same switches in the server\'s order are what was sent');
  assert.equal(S.configLanded(mine, { ...disk, agentPermissions: { claude: { allow: [], deny: ['x'], blockReads: true, blockWrites: true } } }, true), false);
  const two = (allow) => ({ ...disk, agentPermissions: { claude: { allow, deny: [], blockReads: true, blockWrites: true } } });
  assert.equal(S.configLanded(two(['a', 'b']), two(['b', 'a']), true), false, 'a list in another order is another value');
  // Review R16: only plain objects are sorted; a list stays a list.
  assert.equal(S.configLanded({ ...mine, agentPermissions: {} }, { ...disk, agentPermissions: [] }, true), false, 'an empty list is not an empty object');
  assert.equal(S.configLanded({ ...mine, agentPermissions: ['a'] }, { ...disk, agentPermissions: { 0: 'a' } }, true), false);
  assert.equal(S.configLanded(sent, { ...stored, ...ok, jobs: { askAboveUsd: 6 } }, true), false);
});

// Review R11-S7: what the operator is offered. A refused value has no Retry: sending it again cannot work.
test('the save alert offers Retry for a failure, "Keep mine" for a conflict, and neither for a value the server refused', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const alert = () => renderToStaticMarkup(createElement(S.SettingsSaveAlert, { onOpen() {} }));
  S.noteServerRead('config', { rev: 'r40', resourceGuard: PLACEHOLDER, resourceGuardProblem: null, resourceGuardEnforcing: true });
  net.next = new Error('503');
  await S.configSaver.request(cfg(50));
  await tick();
  assert.match(alert(), />Retry</);
  net.next = new SettingsRejected('maxLiveSubagents must be an integer from 1 to 64');
  await S.configSaver.request(cfg(51));
  await tick();
  assert.match(alert(), /was not saved — maxLiveSubagents must be/);
  assert.doesNotMatch(alert(), />Retry<|>Keep mine</);
  assert.match(alert(), />Open settings</);
  net.next = new SettingsConflict('stale', 'stale', 'r41', cfg(1), null);
  await S.configSaver.request(cfg(52));
  await tick();
  assert.match(alert(), />Keep mine</);
  S.adoptServerSettings('config');
  assert.equal(alert(), '');
});

// Review R13-S5: the store's two slots, the copy it sends, and a read while a save is owed.
test('the two settings kinds have separate slots, and a save leaves the page\'s own value untouched', async () => {
  assert.notEqual(S.settingsSlot('config'), S.settingsSlot('secrets'));
  S.noteServerRead('config', PROBLEM);
  const mine = cfg(60);
  await S.configSaver.request(mine);
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
  assert.deepEqual(mine.resourceGuard, PLACEHOLDER, 'the guard is left out of what is sent, not removed from the page\'s value');
});

test('a read while an unedited save is owed does not move the base or the placeholder state', async () => {
  S.noteServerRead('config', PROBLEM);
  net.next = new Error('503');
  await S.configSaver.request(cfg(61));
  await tick();
  const rev = S.settingsSlot('config').rev;
  S.noteServerRead('config', { rev: 'r-later', resourceGuard: { enabled: true, maxLiveSubagents: 9 }, resourceGuardProblem: null, resourceGuardEnforcing: true });
  assert.equal(S.settingsSlot('config').rev, rev, 'the owed save keeps its base');
  assert.equal(S.settingsSlot('config').guardPlaceholder, true, 'the form still shows the placeholders');
  await S.configSaver.retry();
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
});

test('a copy of the guard values that were read is not an edit (the form rebuilds the object, in the same key order)', async () => {
  S.adoptServerSettings('config');
  S.noteServerRead('config', { ...PROBLEM, resourceGuard: { enabled: false, maxLiveSubagents: 3 } });
  await S.configSaver.request(cfg(62, { ...{ enabled: false, maxLiveSubagents: 3 } }));
  assert.equal('resourceGuard' in net.sent.at(-1).body, false);
});

// Review R15: the lost-answer check on a page that shows placeholders runs through the saver itself.
test('a lost answer on a page showing placeholders reads as saved when the rest landed, not as a conflict', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  S.noteServerRead('config', PROBLEM);
  net.hang = true;
  const saving = S.configSaver.request(cfg(70));
  await tick();
  t.mock.timers.tick(15_000); // the answer is lost
  await saving.catch(() => {});
  await tick();
  // What is stored: the save landed (new revision, the other setting), the guard is still the invalid one.
  net.stored = { ...PROBLEM, rev: 'r1', jobs: { askAboveUsd: 70 } };
  const sends = net.sent.length;
  await S.configSaver.retry();
  await tick();
  net.stored = null;
  assert.equal(S.settingsSlot('config').conflict, null, 'not offered as somebody else\'s change');
  assert.equal(net.sent.length, sends, 'nothing is sent again');
  assert.equal(S.settingsSlot('config').rev, 'r1');
});

// Resource guard settings: defaults, validation, last-good keeping, per-agent override merge.
// Run with: node test/resource-guard-config.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESOURCE_GUARD_DEFAULTS, normalizeResourceGuard, checkResourceGuard,
  createResourceGuardKeeper, checkOverride, effectiveResourceGuard, guardSwitchSource, dropRetiredKeys,
} from '../src/resource-guard-config.js';

test('missing settings give the documented defaults', () => {
  assert.deepEqual(normalizeResourceGuard(undefined), {
    enabled: true, maxLiveSubagents: 3, staleSlotSecs: 1800,
  });
  assert.deepEqual(normalizeResourceGuard({ maxLiveSubagents: 5 }), { ...RESOURCE_GUARD_DEFAULTS, maxLiveSubagents: 5 });
});

test('a value out of range or of the wrong type is refused', () => {
  assert.match(checkResourceGuard({ maxLiveSubagents: 33 }), /maxLiveSubagents/);
  assert.match(checkResourceGuard({ staleSlotSecs: 1 }), /staleSlotSecs/);
  assert.match(checkResourceGuard({ enabled: 'yes' }), /enabled/);
  assert.equal(checkResourceGuard(undefined), null);
});

// The memory limits were removed: a settings file, an override or an open page of the version before still carries them.
test('the retired memory keys are ignored, whatever they hold, and never come back out', () => {
  const old = { memorySoftBytes: 5, memoryHardBytes: 'x', memoryTotalBytes: -1, sampleIntervalSecs: 0 };
  const plain = { ...RESOURCE_GUARD_DEFAULTS, maxLiveSubagents: 4 };
  assert.deepEqual(normalizeResourceGuard({ maxLiveSubagents: 4, ...old }), plain);
  assert.equal(checkResourceGuard({ maxLiveSubagents: 4, ...old }), null);
  assert.deepEqual(dropRetiredKeys({ maxLiveSubagents: 4, ...old }), { maxLiveSubagents: 4 });
  for (const other of [undefined, null, 'x']) assert.equal(dropRetiredKeys(other), other);
  assert.equal(checkOverride({ maxLiveSubagents: 4, ...old }), null);
  assert.deepEqual(effectiveResourceGuard({ ...RESOURCE_GUARD_DEFAULTS }, { maxLiveSubagents: 4, ...old }), plain);
  const keeper = createResourceGuardKeeper({ log: () => {} });
  assert.deepEqual(keeper.normalize({ maxLiveSubagents: 4, ...old }), plain);
  assert.equal(keeper.problem(), null);
});

test('an unreadable or invalid stored value keeps the last good one and logs once per problem', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  // no good read yet: the defaults, with the guard off (count only)
  assert.deepEqual(keeper.unreadable('file broken'), { ...RESOURCE_GUARD_DEFAULTS, enabled: false });
  assert.match(logs[0], /using the defaults/);
  assert.equal(keeper.normalize({ maxLiveSubagents: 5 }).maxLiveSubagents, 5);
  keeper.unreadable('file broken');
  keeper.unreadable('file broken');
  assert.equal(keeper.current().maxLiveSubagents, 5);
  // the good read after the first problem logged that enforcement is back (R3-I1), then one line per change of the problem text
  assert.match(logs[1], /the guard is enforcing/);
  assert.equal(logs.length, 3, 'one line per change of the problem text');
  assert.match(logs[2], /keeping the last good/);
  assert.equal(keeper.normalize({ maxLiveSubagents: 99 }).maxLiveSubagents, 5);
  assert.equal(logs.length, 4);
  assert.equal(keeper.normalize(undefined).maxLiveSubagents, 3); // a missing key is a deliberate default
});

test('a request with an unknown key or a non-object is refused', () => {
  assert.match(checkResourceGuard({ maxLiveSubagent: 1 }), /maxLiveSubagent/);
  assert.match(checkResourceGuard(null), /object/);
  assert.equal(checkResourceGuard({ maxLiveSubagents: 2 }), null);
});

test('a per-agent override replaces only the keys it names', () => {
  const instance = normalizeResourceGuard({ maxLiveSubagents: 4 });
  assert.deepEqual(effectiveResourceGuard(instance, { maxLiveSubagents: 1 }), { ...instance, maxLiveSubagents: 1 });
  assert.deepEqual(effectiveResourceGuard(instance, undefined), instance);
  assert.match(checkOverride({ maxLiveSubagents: 0 }), /maxLiveSubagents/);
  assert.match(checkOverride({ staleSlotSecs: 900 }), /staleSlotSecs cannot be overridden/);
  assert.deepEqual(effectiveResourceGuard(instance, { maxLiveSubagents: 'x' }), instance, 'a damaged stored override is ignored');
});

test('S1: until a good read happened the keeper counts only, logs that once, and retries the read', () => {
  const logs = [];
  const reads = [];
  let file = { unreadable: 'EIO' };
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m), read: () => { reads.push(1); return file; } });
  assert.equal(keeper.current().enabled, false, 'no read yet: count only');
  keeper.unreadable('EIO');
  assert.equal(keeper.current().enabled, false);
  assert.equal(keeper.retry(), false);
  assert.equal(keeper.retry(), false);
  assert.equal(logs.length, 1, 'logged once for the same problem');
  assert.match(logs[0], /count only/);
  file = { value: { resourceGuard: { maxLiveSubagents: 5 } } };
  assert.equal(keeper.retry(), true);
  assert.equal(keeper.current().maxLiveSubagents, 5);
  assert.equal(keeper.current().enabled, true);
  const n = reads.length;
  assert.equal(keeper.retry(), true);
  assert.equal(reads.length, n, 'no read once there was a good one');
});

test('S1: a file that is absent is a good read of no settings', () => {
  const keeper = createResourceGuardKeeper({ log: () => {}, read: () => ({ value: null }) });
  assert.equal(keeper.retry(), true);
  assert.deepEqual(keeper.current(), RESOURCE_GUARD_DEFAULTS);
});

test('S10: names inherited from Object are not settings', () => {
  for (const k of ['constructor', 'toString', '__proto__']) {
    assert.match(checkResourceGuard(JSON.parse(`{"${k}": 1}`)), /not a resourceGuard setting/);
  }
});

test('R3-I1: the keeper reports its problem and whether it enforces, apart from the value', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.unreadable('EIO');
  assert.equal(keeper.problem(), 'the settings file could not be read');
  assert.equal(keeper.enforcing(), false);
  assert.equal(keeper.hasGood(), false);
  keeper.normalize({ maxLiveSubagents: 0 });
  assert.match(keeper.problem(), /^the stored resourceGuard is not valid: maxLiveSubagents/);
  assert.equal(keeper.enforcing(), false);
  keeper.normalize({ maxLiveSubagents: 4 });
  assert.equal(keeper.problem(), null);
  assert.equal(keeper.enforcing(), true);
  assert.ok(logs.some((m) => /the guard is enforcing/.test(m)));
  keeper.normalize({ enabled: false });
  assert.equal(keeper.enforcing(), false, 'switched off on purpose: not enforcing, no problem');
  assert.equal(keeper.problem(), null);
});

test('W-1: a bad read after a good one reports a problem while the guard still enforces', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 4 });
  keeper.normalize({ maxLiveSubagents: 0 });
  assert.ok(keeper.problem());
  assert.equal(keeper.enforcing(), true);
  assert.equal(keeper.current().maxLiveSubagents, 4);
});

test('W-7: the recovery line says what happened, also after a good value earlier in this run', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 4 });
  keeper.normalize({ maxLiveSubagents: 0 });
  keeper.normalize({ maxLiveSubagents: 5 });
  assert.ok(logs.some((m) => /a valid resourceGuard is in force; the guard is enforcing/.test(m)), logs.join('\n'));
});

test('R6-I1: a problem that ends with the guard switched off is logged as such', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 0 });
  keeper.normalize({ enabled: false });
  assert.ok(logs.some((m) => /a valid resourceGuard is in force; the guard is switched off/.test(m)), logs.join('\n'));
});

test('R7-S6: the line that a problem ended is logged once, not on every good read', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 0 });
  keeper.normalize({ maxLiveSubagents: 4 });
  keeper.normalize({ maxLiveSubagents: 4 });
  keeper.normalize({ maxLiveSubagents: 5 });
  assert.equal(logs.filter((m) => /a valid resourceGuard is in force/.test(m)).length, 1, logs.join('\n'));
});

test('R9-S1: every change of enabled between two good values is logged, an unchanged one is not', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 4 });
  keeper.normalize({ maxLiveSubagents: 5 });
  assert.equal(logs.length, 0, logs.join('\n'));
  keeper.normalize({ enabled: false });
  assert.match(logs.at(-1), /the guard is now switched off/);
  keeper.normalize({ enabled: false, maxLiveSubagents: 6 });
  assert.equal(logs.length, 1);
  keeper.normalize({ enabled: true });
  assert.match(logs.at(-1), /the guard is now enforcing/);
});

test('R10-S4: the switch line says whether a save or a read of the file switched the guard', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 4 });
  keeper.normalize({ enabled: false }, 'save');
  assert.match(logs.at(-1), /the guard is now switched off \(by a settings save\)$/);
  keeper.normalize({ enabled: true });
  assert.match(logs.at(-1), /the guard is now enforcing \(read from the settings file\)$/);
});

test('R10-S5: a read that ends a problem and changes enabled writes one line', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 4 });
  keeper.normalize({ maxLiveSubagents: 0 });
  const before = logs.length;
  keeper.normalize({ enabled: false });
  assert.equal(logs.length, before + 1, logs.join('\n'));
  assert.match(logs.at(-1), /a valid resourceGuard is in force; the guard is switched off/);
});

// Review R11-S5.
test('the switch is a save\'s when the save sent `enabled` or replaced an invalid stored guard; the line that ends a problem names its source too', () => {
  assert.equal(guardSwitchSource({ resourceGuard: { enabled: false } }), 'save');
  assert.equal(guardSwitchSource({ resourceGuard: { maxLiveSubagents: 4 } }), 'read', 'a partial guard without enabled did not switch it');
  assert.equal(guardSwitchSource({ jobs: {} }), 'read');
  assert.equal(guardSwitchSource({ resourceGuard: null }), 'read');
  // Review R15-I3: over an invalid stored guard the save writes the whole guard, from the last good value or the defaults.
  assert.equal(guardSwitchSource({ resourceGuard: { maxLiveSubagents: 4 } }, true), 'save');
  assert.equal(guardSwitchSource({ jobs: {} }, true), 'save', 'an omitted guard over an invalid one is rewritten by the save too');
  assert.equal(guardSwitchSource({ jobs: {} }, false), 'read');
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  keeper.normalize({ maxLiveSubagents: 0 });
  keeper.normalize({ enabled: true }, 'save');
  assert.match(logs.at(-1), /a valid resourceGuard is in force; the guard is enforcing \(by a settings save\)$/);
  keeper.normalize({ maxLiveSubagents: 0 });
  keeper.normalize({ enabled: false });
  assert.match(logs.at(-1), /a valid resourceGuard is in force; the guard is switched off \(read from the settings file\)$/);
});

// Resource guard settings: defaults, validation, last-good keeping, per-agent override merge.
// Run with: node test/resource-guard-config.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESOURCE_GUARD_DEFAULTS, normalizeResourceGuard, checkResourceGuard,
  createResourceGuardKeeper, checkOverride, effectiveResourceGuard,
} from '../src/resource-guard-config.js';

const GIB = 1024 ** 3;

test('missing settings give the documented defaults', () => {
  assert.deepEqual(normalizeResourceGuard(undefined), {
    enabled: true, maxLiveSubagents: 3, memorySoftBytes: 1610612736, memoryHardBytes: 2684354560,
    memoryTotalBytes: 4831838208, sampleIntervalSecs: 5, staleSlotSecs: 1800,
  });
  assert.deepEqual(normalizeResourceGuard({ maxLiveSubagents: 5 }), { ...RESOURCE_GUARD_DEFAULTS, maxLiveSubagents: 5 });
});

test('a hard limit not above the soft limit is refused', () => {
  assert.match(checkResourceGuard({ memorySoftBytes: 2 * GIB, memoryHardBytes: 2 * GIB }), /memoryHardBytes/);
  assert.match(checkResourceGuard({ memorySoftBytes: 2 * GIB, memoryHardBytes: GIB }), /memoryHardBytes/);
  assert.equal(checkResourceGuard({ memorySoftBytes: GIB, memoryHardBytes: 2 * GIB }), null);
});

test('a total limit below the hard limit is refused', () => {
  assert.match(checkResourceGuard({ memoryHardBytes: 3 * GIB, memoryTotalBytes: 2 * GIB }), /memoryTotalBytes/);
  assert.equal(checkResourceGuard({ memoryHardBytes: 3 * GIB, memoryTotalBytes: 3 * GIB }), null);
  assert.match(checkResourceGuard({ maxLiveSubagents: 33 }), /maxLiveSubagents/);
  assert.match(checkResourceGuard({ enabled: 'yes' }), /enabled/);
});

test('an unreadable or invalid stored value keeps the last good one and logs once per problem', () => {
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  assert.deepEqual(keeper.unreadable('file broken'), RESOURCE_GUARD_DEFAULTS);
  assert.match(logs[0], /using the defaults/);
  assert.equal(keeper.normalize({ maxLiveSubagents: 5 }).maxLiveSubagents, 5);
  keeper.unreadable('file broken');
  keeper.unreadable('file broken');
  assert.equal(keeper.current().maxLiveSubagents, 5);
  assert.equal(logs.length, 2, 'one line per change of the problem text');
  assert.match(logs[1], /keeping the last good/);
  assert.equal(keeper.normalize({ maxLiveSubagents: 99 }).maxLiveSubagents, 5);
  assert.equal(logs.length, 3);
  assert.equal(keeper.normalize(undefined).maxLiveSubagents, 3); // a missing key is a deliberate default
});

test('a request with an unknown key or a non-object is refused', () => {
  assert.match(checkResourceGuard({ maxLiveSubagent: 1 }), /maxLiveSubagent/);
  assert.match(checkResourceGuard(null), /object/);
  assert.equal(checkResourceGuard({ maxLiveSubagents: 2 }), null);
});

test('a per-agent override replaces only the keys it names', () => {
  const instance = normalizeResourceGuard({ maxLiveSubagents: 4 });
  const merged = effectiveResourceGuard(instance, { maxLiveSubagents: 1 });
  assert.equal(merged.maxLiveSubagents, 1);
  assert.equal(merged.memorySoftBytes, instance.memorySoftBytes);
  assert.equal(merged.memoryHardBytes, instance.memoryHardBytes);
  assert.deepEqual(effectiveResourceGuard(instance, undefined), instance);
  assert.equal(checkOverride({ memoryHardBytes: GIB * 5 }, instance) !== null, true);
  // an instance change that breaks the override: its memory keys are ignored, the count is kept
  const moved = normalizeResourceGuard({ memorySoftBytes: Math.round(2.2 * GIB), memoryHardBytes: Math.round(2.6 * GIB) });
  const kept = effectiveResourceGuard(moved, { maxLiveSubagents: 2, memoryHardBytes: 2 * GIB });
  assert.equal(kept.maxLiveSubagents, 2);
  assert.equal(kept.memoryHardBytes, moved.memoryHardBytes);
});

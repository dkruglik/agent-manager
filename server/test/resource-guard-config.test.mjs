// Resource guard settings: defaults, validation, last-good keeping, per-agent override merge.
// Run with: node test/resource-guard-config.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

test('an unreadable settings file keeps the last good values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-rg-cfg-'));
  const file = path.join(dir, 'am-config.json');
  const logs = [];
  const keeper = createResourceGuardKeeper({ log: (m) => logs.push(m) });
  assert.deepEqual(keeper.load(file), RESOURCE_GUARD_DEFAULTS); // missing file
  fs.writeFileSync(file, JSON.stringify({ resourceGuard: { maxLiveSubagents: 5 } }));
  assert.equal(keeper.load(file).maxLiveSubagents, 5);
  fs.writeFileSync(file, '{ not json');
  assert.equal(keeper.load(file).maxLiveSubagents, 5);
  fs.writeFileSync(file, JSON.stringify({ resourceGuard: { maxLiveSubagents: 99 } }));
  assert.equal(keeper.load(file).maxLiveSubagents, 5);
  assert.ok(logs.length >= 2);
  fs.rmSync(dir, { recursive: true, force: true });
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

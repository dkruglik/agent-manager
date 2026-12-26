// Pane header resources: text for subagents and memory, "not counted" for a null count,
// and an over-budget mark that carries a text label (not colour alone).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-pane-resources-'));
const out = path.join(tmp, 'paneResources.mjs');
await build({ entryPoints: [path.join(WEB, 'src/paneResources.ts')], outfile: out, bundle: true, format: 'esm', platform: 'neutral' });
const { describeResources, reduceResources, resourceLabel, resourceTitle } = await import(pathToFileURL(out).href);
fs.rmSync(tmp, { recursive: true, force: true });

const GIB = 1073741824;
const res = (over = {}) => ({
  subagents: { alive: 2, total: 5, limit: 3, unguardedAllows: 0 },
  memory: { rssBytes: 1.2 * GIB, peakBytes: 1.8 * GIB, softBytes: 1.5 * GIB, hardBytes: 2.5 * GIB, state: 'ok', sampledAt: '2026-12-23T10:00:00.000Z' },
  ...over,
});

test('the pane header shows alive of limit, total started, and memory now and at peak', () => {
  const d = describeResources(res());
  assert.equal(d.subagents, '2 of 3 subagents alive');
  assert.equal(d.started, '5 started');
  assert.equal(d.memory, '1.2 GiB now, 1.8 GiB peak');
  assert.equal(d.mark, null);
});

test("a null count is shown as 'not counted'", () => {
  const d = describeResources(res({ subagents: { alive: null, total: null, limit: null, unguardedAllows: null } }));
  assert.equal(d.subagents, 'subagents not counted');
  assert.equal(d.started, 'started not counted');
  const codex = describeResources(res({ subagents: { alive: null, total: 3, limit: null, unguardedAllows: null } }));
  assert.equal(codex.started, '3 started');
});

test('an over-budget pane shows the mark with a text label', () => {
  const soft = describeResources(res({ memory: { ...res().memory, state: 'over-soft' } }));
  assert.match(soft.mark.label, /over soft memory limit/i);
  const hard = describeResources(res({ memory: { ...res().memory, state: 'over-hard' } }));
  assert.match(hard.mark.label, /over hard memory limit/i);
  assert.notEqual(soft.mark.label, hard.mark.label);
});

test('a pane with no memory sample shows no memory text and no mark', () => {
  const d = describeResources(res({ memory: null }));
  assert.equal(d.memory, null);
  assert.equal(d.mark, null);
  assert.equal(describeResources(null), null);
});

test('a failed poll keeps the old figures marked not updated; a stopped pane clears them', () => {
  const first = reduceResources({ res: null, stale: false }, { type: 'ok', res: res() });
  assert.equal(first.stale, false);
  const failed = reduceResources(first, { type: 'failed' });
  assert.equal(failed.res, first.res);
  assert.equal(failed.stale, true);
  assert.equal(describeResources(failed.res, failed.stale).stale, true);
  assert.equal(describeResources(first.res, false).stale, false);
  const recovered = reduceResources(failed, { type: 'ok', res: res() });
  assert.equal(recovered.stale, false);
  assert.deepEqual(reduceResources(failed, { type: 'stopped' }), { res: null, stale: false });
});

test('memory marked stale by the server is shown as not updated', () => {
  const d = describeResources(res({ memory: { ...res().memory, stale: true } }), false);
  assert.equal(d.stale, true);
});

test('a Claude pane without the hook says why its subagents are not counted', () => {
  const d = describeResources(res({ subagents: { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-not-installed' } }));
  assert.equal(d.subagents, 'subagents not counted: the spawn hook is not installed');
});

test('a Claude pane with jq or curl missing names that cause', () => {
  const d = describeResources(res({ subagents: { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-tools-missing' } }));
  assert.equal(d.subagents, 'subagents not counted: jq or curl is missing');
});

test('a Vibe pane whose hook has not reported says so', () => {
  const d = describeResources(res({ subagents: { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-silent' } }));
  assert.equal(d.subagents, 'subagents not counted: the spawn hook has not reported yet');
});

test('spawns allowed without the guard are shown as a count', () => {
  const d = describeResources(res({ subagents: { alive: 1, total: 2, limit: 3, unguardedAllows: 4 } }));
  assert.equal(d.unguarded, '4 allowed without the guard');
  assert.equal(describeResources(res()).unguarded, null);
});

test('a first sample that failed shows that memory is not measured, not a figure', () => {
  const d = describeResources(res({ memory: { ...res().memory, rssBytes: null, peakBytes: null, state: null, sampledAt: null, stale: true } }));
  assert.equal(d.memory, 'memory not measured');
  assert.equal(d.mark, null);
});

test('a pane whose first sample failed shows "memory not measured" and the figures as not updated', () => {
  const d = describeResources(res({ memory: { rssBytes: null, peakBytes: null, softBytes: 1.5 * GIB, hardBytes: 2.5 * GIB, state: null, sampledAt: null, stale: true } }));
  assert.equal(d.memory, 'memory not measured');
  assert.equal(d.stale, true);
  assert.equal(d.mark, null);
});

// REQ-15: the header's accessible name replaces its content for a screen reader, so it carries the mark.
test("the header's accessible name carries the figures, the over-budget label and 'not updated'", () => {
  const ok = resourceLabel(describeResources(res()));
  assert.equal(ok, 'Resources: 2 of 3 subagents alive · 5 started · 1.2 GiB now, 1.8 GiB peak');
  const soft = resourceLabel(describeResources(res({ memory: { ...res().memory, state: 'over-soft' } })));
  assert.match(soft, /1\.2 GiB now.* · over soft memory limit$/);
  const hard = resourceLabel(describeResources(res({ memory: { ...res().memory, state: 'over-hard' } }), true));
  assert.match(hard, / · not updated · over hard memory limit$/);
});

test('the server\'s reason for a hook that was not installed is in the tooltip and the accessible name, not in the header line', () => {
  const why = '/home/x/.vibe/hooks.toml does not parse (Invalid TOML)';
  const d = describeResources(res({ subagents: { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-not-installed', detail: why } }));
  assert.equal(d.subagents, 'subagents not counted: the spawn hook is not installed');
  assert.match(resourceTitle(d), /the spawn hook is not installed \(.*does not parse.*\) · /);
  assert.match(resourceLabel(d), /does not parse/);
  assert.equal(resourceTitle(describeResources(res())), '2 of 3 subagents alive · 5 started · 1.2 GiB now, 1.8 GiB peak');
});

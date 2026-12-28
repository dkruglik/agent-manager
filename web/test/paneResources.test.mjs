// Pane header resources: text for the subagents of a pane, and "not counted" with its reason.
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

const res = (over = {}) => ({
  subagents: { alive: 2, total: 5, limit: 3, unguardedAllows: 0 },
  ...over,
});

test('the pane header shows alive of limit and total started', () => {
  const d = describeResources(res());
  assert.equal(d.subagents, '2 of 3 subagents alive');
  assert.equal(d.started, '5 started');
});

test('a Codex pane shows only its started total', () => {
  const codex = describeResources(res({ subagents: { alive: null, total: 3, limit: null, unguardedAllows: null } }));
  assert.equal(codex.subagents, 'subagents not counted');
  assert.equal(codex.started, '3 started');
});

// Shell, Cursor and the other CLIs AM counts nothing for: two "not counted" texts would say nothing.
test('a pane with nothing counted and no reason shows no figures at all', () => {
  assert.equal(describeResources(res({ subagents: { alive: null, total: null, limit: null, unguardedAllows: null } })), null);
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

// REQ-15: the header's accessible name replaces its content for a screen reader.
test("the header's accessible name carries the figures and 'not updated'", () => {
  assert.equal(resourceLabel(describeResources(res())), 'Resources: 2 of 3 subagents alive · 5 started');
  assert.equal(resourceLabel(describeResources(res(), true)), 'Resources: 2 of 3 subagents alive · 5 started · not updated');
});

test('the server\'s reason for a hook that was not installed is in the tooltip and the accessible name, not in the header line', () => {
  const why = '/home/x/.vibe/hooks.toml does not parse (Invalid TOML)';
  const d = describeResources(res({ subagents: { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-not-installed', detail: why } }));
  assert.equal(d.subagents, 'subagents not counted: the spawn hook is not installed');
  assert.match(resourceTitle(d), /the spawn hook is not installed \(.*does not parse.*\)/);
  assert.match(resourceLabel(d), /does not parse/);
  assert.equal(resourceTitle(describeResources(res())), '2 of 3 subagents alive · 5 started');
});

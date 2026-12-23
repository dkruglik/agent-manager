// The spawn-guard hook's installation facts (review N-I5, S17): the jq/curl check, and the registered PreToolUse timeout against the script's own limits.
// Run with: node test/spawn-guard-install.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-install-'));
process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude');
process.env.DATA_DIR = path.join(TMP, 'data');
process.env.HOME = TMP;
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
const runner = await import('../src/runner.js');
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'am-spawn-guard-hook.sh');

test('the jq and curl check reports a missing tool, the lookup is cached for 60 s, and the tools coming back clears it', () => {
  const have = new Set(['jq']);
  let lookups = 0;
  const lookup = (tool) => { lookups += 1; return have.has(tool); };
  const lines = [];
  const warn = (line) => lines.push(line);
  let now = 1_000_000;
  const check = () => runner.warnIfToolsMissing({ lookup, now: () => now, warn });
  assert.equal(check(), false);
  assert.match(lines.join('\n'), /curl not found/);
  const done = lookups;
  now += 59_000;
  assert.equal(check(), false);
  assert.equal(lookups, done, 'cached within 60 s');
  assert.equal(lines.length, 1, 'logged once for the same state');
  have.add('curl');
  assert.equal(check(), false, 'still the cached answer');
  now += 2_000;
  assert.equal(check(), true);
  have.delete('jq');
  now += 61_000;
  assert.equal(check(), false);
  assert.match(lines.at(-1), /jq not found/);
});

test('the registered PreToolUse timeout is larger than the script\'s acquire plus unguarded limits', () => {
  const script = fs.readFileSync(SCRIPT, 'utf8');
  const find = (re, what) => {
    const m = re.exec(script);
    assert.ok(m, `the script no longer matches ${re} (${what}); update this test with the script`);
    return Number(m[1]);
  };
  const acquire = find(/\[ "\$event" = PreToolUse \] && timeout=(\d+)/, 'the acquire timeout');
  const unguarded = find(/post (\d+) "\$\(msg unguarded/, 'the unguarded timeout');
  assert.ok(acquire > 0 && unguarded > 0, `limits read from the script: ${acquire}, ${unguarded}`);
  assert.equal(runner.installClaudeRepinHook(), true);
  const hooks = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')).hooks;
  const entry = hooks.PreToolUse.find((m) => m.hooks.some((h) => h.command.includes('am-spawn-guard-hook.sh')));
  assert.ok(entry.hooks[0].timeout > acquire + unguarded, `${entry.hooks[0].timeout} vs ${acquire} + ${unguarded}`);
});

test('a pane that is not running has no spawn-guard status', async () => {
  assert.equal(runner.spawnGuardStatus('nothing-running'), null);
});

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('stop() of a session with no running pane answers not-running', () => {
  assert.equal(runner.stop('nothing-running'), 'not-running');
});

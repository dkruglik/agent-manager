// The Vibe spawn-guard hook tables in the user-level hooks.toml: appended once, every other byte kept.
// Run with: node test/vibe-spawn-guard-install.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';
import { installVibeSpawnGuard, removeVibeSeenMarkers, vibeGuardInstallRefusal } from '../src/vibe-spawn-guard-install.js';

const COMMAND = "'/app/scripts/am-vibe-spawn-guard-hook.sh'";
function rig(t, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'home', 'hooks.toml');
  if (content !== undefined) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
  const logs = [];
  return { file, logs, install: (command = COMMAND) => installVibeSpawnGuard({ file, command, log: (m) => logs.push(m) }) };
}
const OWN = '# my hooks\n[[hooks]]\nname = "mine"\ntype = "pre_tool"\nmatch = "re:bash"\nstrict = true\ncommand = "python guard.py"\ntimeout = 10.0';

test('the AM hook tables are added once and other tables are kept byte for byte', (t) => {
  const r = rig(t, OWN); // no final newline
  assert.equal(r.install(), true);
  const text = fs.readFileSync(r.file, 'utf8');
  assert.ok(text.startsWith(`${OWN}\n`), 'the existing bytes come first, then a newline');
  const hooks = parse(text).hooks;
  assert.deepEqual(hooks.filter((h) => h.name.startsWith('am-spawn-guard')).map((h) => [h.name, h.type, h.command, h.timeout, h.strict, h.match]), [
    ['am-spawn-guard-pre-tool', 'pre_tool', COMMAND, 6, undefined, undefined],
    ['am-spawn-guard-pre-agent', 'pre_agent', COMMAND, 3, undefined, undefined],
    ['am-spawn-guard-post-agent', 'post_agent', COMMAND, 3, undefined, undefined],
  ]);
  assert.equal(hooks[0].name, 'mine');
  assert.equal(r.install(), true);
  assert.equal(fs.readFileSync(r.file, 'utf8'), text, 'a second install writes nothing');
});

test('a missing file and a missing folder are created', (t) => {
  const r = rig(t);
  assert.equal(r.install(), true);
  assert.equal(parse(fs.readFileSync(r.file, 'utf8')).hooks.length, 3);
});

test('a hooks.toml that does not parse is left unchanged', (t) => {
  const broken = '[[hooks]\nname = ';
  const r = rig(t, broken);
  assert.equal(r.install(), false);
  assert.equal(fs.readFileSync(r.file, 'utf8'), broken);
  assert.match(r.logs.join('\n'), /does not parse/);
});

test('AM tables that name another script are left alone and reported', (t) => {
  const r = rig(t);
  r.install("'/old/am-vibe-spawn-guard-hook.sh'");
  const text = fs.readFileSync(r.file, 'utf8');
  assert.equal(r.install(), false);
  assert.equal(fs.readFileSync(r.file, 'utf8'), text);
  assert.match(r.logs.join('\n'), /another command/);
});

test('a test or dev server does not install: the runner\'s switch, or a server started inside a pane', () => {
  assert.equal(vibeGuardInstallRefusal({}), null);
  assert.match(vibeGuardInstallRefusal({ AM_VIBE_SPAWN_GUARD: '0' }), /AM_VIBE_SPAWN_GUARD is 0/);
  assert.match(vibeGuardInstallRefusal({ AM_ID: 'claude-1' }), /inside an Agent Manager pane/);
  assert.equal(vibeGuardInstallRefusal({ AM_VIBE_SPAWN_GUARD: '1' }), null);
});

test('the marker folder of a run is removed when the pane exits', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-markers-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'am-vibe-seen-run-7');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'child-1'), '');
  fs.mkdirSync(path.join(tmp, 'am-vibe-seen-run-8'));
  removeVibeSeenMarkers('run-7', { tmpdir: tmp });
  assert.deepEqual(fs.readdirSync(tmp), ['am-vibe-seen-run-8']);
  removeVibeSeenMarkers('../x', { tmpdir: tmp }); // not a run id: nothing is removed
  removeVibeSeenMarkers('run-9', { tmpdir: tmp }); // no folder: no error
  assert.deepEqual(fs.readdirSync(tmp), ['am-vibe-seen-run-8']);
});

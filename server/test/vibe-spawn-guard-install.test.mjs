// The Vibe spawn-guard hook tables in the user-level hooks.toml: appended once, every other byte kept.
// Run with: node test/vibe-spawn-guard-install.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { installVibeSpawnGuard, makeVibeSeenDir, removeVibeSeenDir, vibeGuardInstallRefusal } from '../src/vibe-spawn-guard-install.js';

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

// Review R11-C1: [[hooks]] tables cannot follow a `hooks` defined another way; appending would break the file.
for (const [shape, content] of [
  ['an inline array', 'hooks = [{ name = "mine", type = "pre_tool", command = "x" }]\n'],
  ['an empty array', 'hooks = []\n'],
  ['a table', '[hooks]\nx = 1\n'],
  ['a sub-table', '[hooks.x]\ny = 1\n'],
  ['a scalar', 'hooks = 1\n'],
]) {
  test(`a valid file that defines hooks as ${shape} is left unchanged and reported`, (t) => {
    const r = rig(t, content);
    assert.equal(r.install(), false);
    assert.equal(fs.readFileSync(r.file, 'utf8'), content);
    assert.match(r.logs.join('\n'), /add the tables by hand/);
  });
}

test('every installed file parses, also after a file with other content and comments', (t) => {
  for (const content of [undefined, '', '# only a comment', 'other = 1\n[section]\nk = "v"\n', OWN]) {
    const r = rig(t, content);
    assert.equal(r.install(), true, String(content));
    assert.equal(parse(fs.readFileSync(r.file, 'utf8')).hooks.filter((h) => h.name.startsWith('am-spawn-guard')).length, 3);
  }
});

test('a partial set of AM tables, or one of another type, is not taken as installed', (t) => {
  const r = rig(t, `[[hooks]]\nname = "am-spawn-guard-pre-tool"\ntype = "pre_tool"\ncommand = ${JSON.stringify(COMMAND)}\n`);
  assert.equal(r.install(), false);
  const wrongType = rig(t);
  wrongType.install();
  fs.writeFileSync(wrongType.file, fs.readFileSync(wrongType.file, 'utf8').replace('type = "pre_agent"', 'type = "post_tool"'));
  assert.equal(wrongType.install(), false);
});

test('a file that cannot be read is reported, never taken as installed', (t) => {
  const r = rig(t);
  fs.mkdirSync(r.file, { recursive: true }); // a folder where the file should be
  assert.equal(r.install(), false);
  assert.match(r.logs.join('\n'), /not installed/);
});

// Review R12-I3: the write itself.
test('a file that cannot be replaced is reported with unchanged bytes and no temp file left', { skip: process.getuid?.() === 0 }, (t) => {
  const r = rig(t, OWN);
  const dir = path.dirname(r.file);
  fs.chmodSync(dir, 0o500);
  let installed;
  try { installed = r.install(); } finally { fs.chmodSync(dir, 0o700); }
  assert.equal(installed, false);
  assert.match(r.logs.join('\n'), /writing .* failed/);
  assert.equal(fs.readFileSync(r.file, 'utf8'), OWN);
  assert.deepEqual(fs.readdirSync(dir), ['hooks.toml']);
});

test('the file keeps its mode, a new file is private, a linked file stays a link, and no temp file is left', (t) => {
  const kept = rig(t, OWN);
  fs.writeFileSync(`${kept.file}.am-tmp-${process.pid}`, 'left by a crashed start', { mode: 0o666 });
  fs.chmodSync(kept.file, 0o600);
  assert.equal(kept.install(), true);
  assert.equal(fs.statSync(kept.file).mode & 0o777, 0o600, 'not the mode of the leftover');
  fs.writeFileSync(kept.file, OWN);
  fs.chmodSync(kept.file, 0o640);
  assert.equal(kept.install(), true);
  assert.equal(fs.statSync(kept.file).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(path.dirname(kept.file)), ['hooks.toml']);
  const fresh = rig(t);
  fresh.install();
  assert.equal(fs.statSync(fresh.file).mode & 0o777, 0o600);
  const linked = rig(t);
  const real = path.join(path.dirname(path.dirname(linked.file)), 'real.toml');
  fs.mkdirSync(path.dirname(linked.file), { recursive: true });
  fs.writeFileSync(real, OWN);
  fs.symlinkSync(real, linked.file);
  assert.equal(linked.install(), true);
  assert.ok(fs.lstatSync(linked.file).isSymbolicLink());
  assert.equal(parse(fs.readFileSync(real, 'utf8')).hooks.length, 4);
});

test('a temp name that cannot be used is reported as the write error; another server\'s temp file is left alone', (t) => {
  const r = rig(t, OWN);
  const other = `${r.file}.am-tmp-1`;
  fs.writeFileSync(other, 'another server is writing');
  assert.equal(r.install(), true);
  assert.equal(fs.readFileSync(other, 'utf8'), 'another server is writing');
  const blocked = rig(t, OWN);
  fs.mkdirSync(`${blocked.file}.am-tmp-${process.pid}`);
  assert.equal(blocked.install(), false);
  assert.match(blocked.logs.join('\n'), /writing .* failed/);
  assert.equal(fs.readFileSync(blocked.file, 'utf8'), OWN);
});

test('a test or dev server does not install: the runner\'s switch, a server inside a pane, or a temporary data folder', () => {
  const env = { DATA_DIR: '/data' };
  assert.equal(vibeGuardInstallRefusal(env), null);
  assert.match(vibeGuardInstallRefusal({ ...env, AM_VIBE_SPAWN_GUARD: '0' }), /AM_VIBE_SPAWN_GUARD is 0/);
  assert.match(vibeGuardInstallRefusal({ ...env, AM_ID: 'claude-1' }), /inside an Agent Manager pane/);
  assert.equal(vibeGuardInstallRefusal({ ...env, AM_VIBE_SPAWN_GUARD: '1' }), null);
  assert.match(vibeGuardInstallRefusal({ DATA_DIR: path.join(os.tmpdir(), 'am-x', 'data') }), /system temp folder/);
  assert.equal(vibeGuardInstallRefusal({ DATA_DIR: `${os.tmpdir()}2/data` }), null, 'a sibling of the temp folder is not inside it');
});

test('the marker folder of a launch is private, and only such a folder is removed when the pane exits', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-markers-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = makeVibeSeenDir({ tmpdir: tmp });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  fs.writeFileSync(path.join(dir, 'child-1'), '');
  const other = path.join(tmp, 'keep');
  fs.mkdirSync(other);
  removeVibeSeenDir(other); // not a marker folder: kept
  removeVibeSeenDir(null);
  removeVibeSeenDir(dir);
  assert.deepEqual(fs.readdirSync(tmp), ['keep']);
  removeVibeSeenDir(dir); // already gone: no error
});

// Review R11-I1: a test server is kept out of the real Vibe home by its temporary data folder, so every
// suite that starts the server must give it one (or set the switch itself); the runner's switch is the second lock.
test('the suites in test/ that start the server with spawn() name a temporary data folder or the switch, and the runner sets the switch', async () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const starters = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs'))
    .filter((f) => /spawn\([^\n]*\n?[^\n]*['"`]src\/index\.js['"`]/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.ok(starters.length > 30, `found ${starters.length}`);
  const bare = starters.filter((f) => { const s = fs.readFileSync(path.join(dir, f), 'utf8'); return !(/AM_VIBE_SPAWN_GUARD/.test(s) || (/DATA_DIR/.test(s) && /mkdtemp/.test(s))); });
  assert.deepEqual(bare, []);
  const { suiteEnv } = await import('../../scripts/run-suites.mjs');
  assert.equal(suiteEnv({}, {}).AM_VIBE_SPAWN_GUARD, '0');
  assert.equal(suiteEnv({ AM_VIBE_SPAWN_GUARD: '1' }, {}).AM_VIBE_SPAWN_GUARD, '0', 'a suite cannot switch it on');
  assert.equal(suiteEnv({}, { AM_VIBE_SPAWN_GUARD: '1' }).AM_VIBE_SPAWN_GUARD, '0', 'nor can the shell');
});

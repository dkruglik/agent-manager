// The Vibe spawn-guard hook tables in the user-level hooks.toml: appended once, every other byte kept.
// Run with: node test/vibe-spawn-guard-install.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { installVibeSpawnGuard, makeVibeSeenDir, removeVibeSeenDir, sweepVibeSeenDirs, vibeGuardInstallRefusal } from '../src/vibe-spawn-guard-install.js';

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
  assert.match(r.logs.join('\n'), /writing failed \(EACCES/);
  assert.equal(fs.readFileSync(r.file, 'utf8'), OWN);
  assert.deepEqual(fs.readdirSync(dir), ['hooks.toml']);
});

test('the file keeps its mode whatever the umask, and no temp file is left', (t) => {
  const kept = rig(t, OWN);
  fs.chmodSync(kept.file, 0o640);
  const umask = process.umask(0o077);
  try { assert.equal(kept.install(), true); } finally { process.umask(umask); }
  assert.equal(fs.statSync(kept.file).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(path.dirname(kept.file)), ['hooks.toml']);
});

test('a new file is private', (t) => {
  const fresh = rig(t);
  fresh.install();
  assert.equal(fs.statSync(fresh.file).mode & 0o777, 0o600);
});

test('a linked file stays a link, also when its target does not exist yet', (t) => {
  const linked = rig(t);
  const real = path.join(path.dirname(path.dirname(linked.file)), 'real.toml');
  fs.mkdirSync(path.dirname(linked.file), { recursive: true });
  fs.writeFileSync(real, OWN);
  fs.symlinkSync(real, linked.file);
  assert.equal(linked.install(), true);
  assert.ok(fs.lstatSync(linked.file).isSymbolicLink());
  assert.equal(parse(fs.readFileSync(real, 'utf8')).hooks.length, 4);
  const dangling = rig(t);
  const later = path.join(path.dirname(path.dirname(dangling.file)), 'later.toml');
  fs.mkdirSync(path.dirname(dangling.file), { recursive: true });
  fs.symlinkSync(later, dangling.file);
  assert.equal(dangling.install(), true);
  assert.ok(fs.lstatSync(dangling.file).isSymbolicLink(), 'the link is not replaced by a file');
  assert.equal(parse(fs.readFileSync(later, 'utf8')).hooks.length, 3);
});

test('a temp file another server is writing is left alone; one left long ago by a crashed start is removed', (t) => {
  const r = rig(t, OWN);
  const fresh = `${r.file}.am-tmp-1-aaaa`;
  const old = `${r.file}.am-tmp-2-bbbb`;
  fs.writeFileSync(fresh, 'another server is writing');
  fs.writeFileSync(old, 'left by a crash');
  const hourAgo = new Date(Date.now() - 3_600_000);
  fs.utimesSync(old, hourAgo, hourAgo);
  assert.equal(r.install(), true);
  assert.deepEqual(fs.readdirSync(path.dirname(r.file)).sort(), ['hooks.toml', 'hooks.toml.am-tmp-1-aaaa']);
});

test('a file the operator changed while the install ran is not overwritten', (t) => {
  const r = rig(t, OWN);
  const edited = `${OWN}\n# edited meanwhile\n`;
  const installed = installVibeSpawnGuard({ file: r.file, command: COMMAND, log: (m) => r.logs.push(m), beforeReplace: () => fs.writeFileSync(r.file, edited) });
  assert.equal(installed, false);
  assert.match(r.logs.join('\n'), /changed while/);
  assert.equal(fs.readFileSync(r.file, 'utf8'), edited);
  assert.deepEqual(fs.readdirSync(path.dirname(r.file)), ['hooks.toml']);
});

test('a folder that cannot be made is reported', (t) => {
  const r = rig(t);
  fs.writeFileSync(path.dirname(r.file), 'a file where the Vibe home should be');
  assert.equal(r.install(), false);
  assert.match(r.logs.join('\n'), /not installed/);
  assert.doesNotMatch(r.logs.join('\n'), /\n\s+at /, 'a file system error is reported without a stack');
});

test('a table of the operator whose name only starts like AM\'s does not block the install', (t) => {
  const mine = '[[hooks]]\nname = "am-spawn-guard-mine"\ntype = "pre_tool"\ncommand = "true"\n';
  const r = rig(t, mine);
  assert.equal(r.install(), true);
  assert.equal(parse(fs.readFileSync(r.file, 'utf8')).hooks.length, 4);
});

test('the reason of a skip is handed to the caller, without the log\'s frame', (t) => {
  const r = rig(t, 'hooks = [');
  const reasons = [];
  assert.equal(installVibeSpawnGuard({ file: r.file, command: COMMAND, log: () => {}, onSkip: (why) => reasons.push(why) }), false);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /hooks\.toml does not parse/);
  assert.doesNotMatch(reasons[0], /subagents are not limited/);
});

test('a test or dev server does not install: the runner\'s switch, a server inside a pane, or a temporary data folder', () => {
  const env = { DATA_DIR: '/data' };
  assert.equal(vibeGuardInstallRefusal(env), null);
  assert.match(vibeGuardInstallRefusal({ ...env, AM_VIBE_SPAWN_GUARD: '0' }), /AM_VIBE_SPAWN_GUARD is 0/);
  assert.match(vibeGuardInstallRefusal({ ...env, AM_ID: 'claude-1' }), /inside an Agent Manager pane/);
  assert.equal(vibeGuardInstallRefusal({ ...env, AM_VIBE_SPAWN_GUARD: '1' }), null);
  assert.match(vibeGuardInstallRefusal({ DATA_DIR: path.join(os.tmpdir(), 'am-x', 'data') }), /system temp folder/);
  assert.equal(vibeGuardInstallRefusal({ DATA_DIR: `${os.tmpdir()}2/data` }), null, 'a sibling of the temp folder is not inside it');
  const tmpData = { DATA_DIR: path.join(os.tmpdir(), 'am-x', 'data') };
  assert.equal(vibeGuardInstallRefusal(tmpData, path.join(os.tmpdir(), 'am-x', 'home', '.vibe')), null, 'a Vibe home that is itself temporary is no operator\'s file');
  assert.match(vibeGuardInstallRefusal(tmpData, '/home/someone/.vibe'), /system temp folder/);
  assert.match(vibeGuardInstallRefusal({ ...tmpData, AM_VIBE_SPAWN_GUARD: '0' }, path.join(os.tmpdir(), 'h')), /AM_VIBE_SPAWN_GUARD is 0/, 'the switch still wins');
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

test('a marker folder that cannot be made or removed is logged, never thrown', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-seen-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const logs = [];
  assert.equal(makeVibeSeenDir({ tmpdir: path.join(tmp, 'missing'), log: (m) => logs.push(m) }), null);
  assert.match(logs[0], /no marker folder/);
  const a = makeVibeSeenDir({ tmpdir: tmp });
  const b = makeVibeSeenDir({ tmpdir: tmp });
  assert.notEqual(a, b, 'each launch has its own folder');
  assert.match(path.basename(a), new RegExp(`^am-vibe-seen-${process.pid}-`));
  assert.doesNotThrow(() => removeVibeSeenDir(path.join(tmp, 'am-vibe-seen-0-gone')));
  assert.doesNotThrow(() => removeVibeSeenDir(null));
});

test('at start the marker folders of servers that no longer run are removed; those of a running server stay', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-seen-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const name of ['am-vibe-seen-111-aaaaaa', 'am-vibe-seen-222-bbbbbb', `am-vibe-seen-${process.pid}-cccccc`, 'am-vibe-seen-old-style', 'other']) fs.mkdirSync(path.join(tmp, name));
  fs.writeFileSync(path.join(tmp, 'am-vibe-seen-111-aaaaaa', 'child-1'), '');
  fs.writeFileSync(path.join(tmp, 'am-vibe-seen-333-file'), 'not a folder');
  fs.symlinkSync(path.join(tmp, 'other'), path.join(tmp, 'am-vibe-seen-444-link')); // a link to a folder is not swept, nor what it names
  assert.equal(sweepVibeSeenDirs({ tmpdir: tmp, alive: (pid) => pid === 222 }), 1);
  assert.deepEqual(fs.readdirSync(tmp).sort(), ['am-vibe-seen-222-bbbbbb', 'am-vibe-seen-333-file', 'am-vibe-seen-444-link', `am-vibe-seen-${process.pid}-cccccc`, 'am-vibe-seen-old-style', 'other'].sort());
  assert.equal(sweepVibeSeenDirs({ tmpdir: path.join(tmp, 'missing'), log: () => {} }), 0);
});

// True when every value given to DATA_DIR traces back, through path.join steps, to a mkdtemp result
// in the same file. One assignment of a name that does is enough: the check does not see scopes, so a
// name set again elsewhere (another test's own `root`) cannot be told apart. Comments and destructuring patterns (`const { DATA_DIR: x } = process.env`) are skipped.
function dataDirFromMkdtemp(source) {
  const text = source.replace(/(^|\s)\/\/[^\n]*/g, '$1').replace(/(?:const|let|var)\s*\{[^}]*\}\s*=/g, '');
  const values = [...text.matchAll(/\bDATA_DIR['"]?\s*(?::|=(?!=))\s*([^,;}\n]+)/g)].map((m) => m[1].trim());
  if (/[{,]\s*DATA_DIR\s*[,}]/.test(text)) values.push('DATA_DIR'); // the shorthand { DATA_DIR }
  const traces = (expr, depth = 0) => {
    if (/^(fs\.)?mkdtemp(Sync)?\(/.test(expr)) return true;
    const join = /^path\.(?:join|resolve)\(\s*([A-Za-z_$][\w$]*)/.exec(expr);
    const name = join ? join[1] : /^([A-Za-z_$][\w$]*)$/.exec(expr)?.[1];
    if (!name || name === 'process' || depth > 4) return false;
    const defs = [...text.matchAll(new RegExp(`\\b${name}\\s*=(?!=)\\s*([^;\\n]+)`, 'g'))].map((m) => m[1].trim());
    return defs.some((d) => traces(d, depth + 1));
  };
  return values.length > 0 && values.every((v) => traces(v));
}

// Review R11-I1, R12-S3: a test server is kept out of the real Vibe home by its temporary data folder
// (or by the switch, set to 0 in its own environment); the runner's switch is the second lock.
// Checked for every file in server/test, server/ and web/test that starts src/index.js.
test('each file that starts the server gives it a data folder made in the temp folder, or sets the switch to 0; the runner sets the switch', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repo = path.join(here, '..', '..');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]));
  const files = [...walk(here), ...fs.readdirSync(path.join(here, '..')).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join(here, '..', f)), ...walk(path.join(repo, 'web', 'test'))]
    .filter((f) => f.endsWith('.mjs'));
  // These two name src/index.js only to read or rewrite it as text; they start no server.
  const readers = new Set(['delegation-delivery.test.mjs', 'dev-preview.test.mjs']);
  const starts = (text) => /['"`]src\/index\.js['"`]/.test(text) && /\b(spawn|startChild|fork|execFile)\(/.test(text);
  const starters = files.filter((f) => !readers.has(path.basename(f)) && path.basename(f) !== path.basename(fileURLToPath(import.meta.url)) && starts(fs.readFileSync(f, 'utf8')));
  for (const known of ['spawn-guard-http.test.mjs', 'codex-coordination-live.test.mjs', 'migration.test.mjs', 'fixture-server.mjs']) {
    assert.ok(starters.some((f) => path.basename(f) === known), `${known} is found as a file that starts the server`);
  }
  const safe = (text) => /AM_VIBE_SPAWN_GUARD['"]?\s*:\s*['"]0['"]/.test(text) || dataDirFromMkdtemp(text);
  assert.deepEqual(starters.filter((f) => !safe(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(repo, f)), []);
  assert.equal(safe('// AM_VIBE_SPAWN_GUARD is mentioned\nspawn(node, ["src/index.js"])'), false, 'a mention in a comment does not count');
  assert.equal(safe('env: { AM_VIBE_SPAWN_GUARD: \'1\' }'), false, 'the switch set to 1 does not count');
  // Review R15: a DATA_DIR and a mkdtemp call that are not related do not count.
  assert.equal(safe('const a = fs.mkdtempSync(x);\nconst env = { DATA_DIR: "/data" };'), false);
  assert.equal(safe('const root = fs.mkdtempSync(x);\nconst data = path.join(root, "d");\nenv = { DATA_DIR: data };'), true);
  assert.equal(safe('// DATA_DIR: the temp one\nconst root = fs.mkdtempSync(x);\nconst env = { DATA_DIR: process.env.DATA_DIR };'), false, 'a comment or an inherited value does not count');
  assert.equal(safe('const root = fs.mkdtempSync(x);\nconst env = { url: "http://h", DATA_DIR: root };'), true, 'a URL in a string is no comment');
  assert.equal(safe('const DATA_DIR = fs.mkdtempSync(x);\nconst env = { DATA_DIR };'), true, 'the shorthand names a traced variable');
  assert.equal(safe('const DATA_DIR = process.env.DATA_DIR;\nconst env = { DATA_DIR };'), false, 'a shorthand for an inherited value');
  const { suiteEnv } = await import('../../scripts/run-suites.mjs');
  assert.equal(suiteEnv({}, {}).AM_VIBE_SPAWN_GUARD, '0');
  assert.equal(suiteEnv({ AM_VIBE_SPAWN_GUARD: '1' }, {}).AM_VIBE_SPAWN_GUARD, '0', 'a suite cannot switch it on');
  assert.equal(suiteEnv({}, { AM_VIBE_SPAWN_GUARD: '1' }).AM_VIBE_SPAWN_GUARD, '0', 'nor can the shell');
});

// Review R15 suggestions.
test('a re-read error other than a missing file is reported with its code, not as an edit made meanwhile', { skip: process.getuid?.() === 0 }, (t) => {
  const r = rig(t, OWN);
  const reasons = [];
  const installed = installVibeSpawnGuard({ file: r.file, command: COMMAND, log: () => {}, onSkip: (why) => reasons.push(why), beforeReplace: () => fs.chmodSync(r.file, 0o000) });
  fs.chmodSync(r.file, 0o600);
  assert.equal(installed, false);
  assert.match(reasons[0], /re-reading the file failed \(EACCES/);
  assert.equal(fs.readFileSync(r.file, 'utf8'), OWN);
});

test('a file removed between the read and the rename is not recreated', (t) => {
  const r = rig(t, OWN);
  assert.equal(installVibeSpawnGuard({ file: r.file, command: COMMAND, log: (m) => r.logs.push(m), beforeReplace: () => fs.rmSync(r.file) }), false);
  assert.match(r.logs.join('\n'), /changed while/);
  assert.deepEqual(fs.readdirSync(path.dirname(r.file)), []);
});

test('a dangling link with a relative target is written beside the link, not in the working folder', (t) => {
  const r = rig(t);
  fs.mkdirSync(path.dirname(r.file), { recursive: true });
  fs.symlinkSync('later.toml', r.file);
  assert.equal(r.install(), true);
  assert.equal(parse(fs.readFileSync(path.join(path.dirname(r.file), 'later.toml'), 'utf8')).hooks.length, 3);
  assert.equal(fs.existsSync(path.join(process.cwd(), 'later.toml')), false);
});

test('a fault in the installer logs its stack, and the reason handed to the pane holds none', (t) => {
  const r = rig(t, OWN);
  const reasons = [];
  assert.equal(installVibeSpawnGuard({ file: r.file, command: COMMAND, log: (m) => r.logs.push(m), onSkip: (why) => reasons.push(why), now: () => { throw new TypeError('boom'); } }), false);
  assert.match(r.logs[0], /boom[\s\S]*\n\s+at /);
  assert.equal(reasons[0].includes('\n'), false, reasons[0]);
});

test('a folder that can be written but not listed still takes the tables; the temp-file sweep says it was skipped', { skip: process.getuid?.() === 0 }, (t) => {
  const r = rig(t, OWN);
  fs.chmodSync(path.dirname(r.file), 0o300);
  let installed;
  try { installed = r.install(); } finally { fs.chmodSync(path.dirname(r.file), 0o700); } // before the rig's cleanup
  assert.equal(installed, true, r.logs.join('\n'));
  assert.match(r.logs.join('\n'), /old temp files were not checked/);
});

test('a Vibe home in the temp folder whose hooks.toml, or the home itself, links outside it is refused', { skip: path.relative(os.tmpdir(), os.homedir()).startsWith('..') ? false : 'the home folder is inside the temp folder' }, (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-home-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const tmpData = { DATA_DIR: path.join(tmp, 'data') };
  const outside = path.join(os.homedir(), '.vibe-am-test-never-created');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  fs.symlinkSync(path.join(outside, 'hooks.toml'), path.join(home, 'hooks.toml'));
  assert.match(vibeGuardInstallRefusal(tmpData, home), /system temp folder/, 'the file written would be outside');
  const linkedHome = path.join(tmp, 'linked');
  fs.symlinkSync(os.homedir(), linkedHome);
  const toExisting = path.join(tmp, 'to-existing');
  fs.mkdirSync(toExisting);
  // An existing file outside the temp folder, so nothing is written: Node itself, when it is installed outside.
  fs.symlinkSync(process.execPath, path.join(toExisting, 'hooks.toml'));
  const rel = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(process.execPath));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    assert.match(vibeGuardInstallRefusal(tmpData, toExisting), /system temp folder/, 'a link to an existing file outside');
  } else t.diagnostic('the link-to-an-existing-file case is skipped: Node is installed in the temp folder');
  assert.match(vibeGuardInstallRefusal(tmpData, linkedHome), /system temp folder/);
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  assert.equal(vibeGuardInstallRefusal(tmpData, plain), null);
});

test('the sweep goes on past a folder that vanished, and counts only folders it removed', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-seen-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const name of ['am-vibe-seen-111-a', 'am-vibe-seen-222-b', 'am-vibe-seen-333-c']) fs.mkdirSync(path.join(tmp, name));
  const logs = [];
  // A second server removes 222's folder while this one is between its listing and its check.
  const alive = (pid) => { if (pid === 111) fs.rmSync(path.join(tmp, 'am-vibe-seen-222-b'), { recursive: true }); return false; };
  assert.equal(sweepVibeSeenDirs({ tmpdir: tmp, alive, log: (m) => logs.push(m) }), 2);
  assert.deepEqual(fs.readdirSync(tmp), []);
  assert.deepEqual(logs, []);
});

test('a marker folder that could not be removed is not counted as removed', { skip: process.getuid?.() === 0 }, (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-seen-test-'));
  const stuck = path.join(tmp, 'am-vibe-seen-111-a', 'inner');
  fs.mkdirSync(stuck, { recursive: true });
  fs.writeFileSync(path.join(stuck, 'marker'), '');
  fs.chmodSync(stuck, 0o500); // its file cannot be removed
  try {
    const logs = [];
    assert.equal(sweepVibeSeenDirs({ tmpdir: tmp, alive: () => false, log: (m) => logs.push(m) }), 0);
    assert.match(logs.join('\n'), /could not be removed/);
  } finally { fs.chmodSync(stuck, 0o700); fs.rmSync(tmp, { recursive: true, force: true }); }
});

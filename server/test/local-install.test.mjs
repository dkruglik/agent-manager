// Local Node/systemd deployments resolve app-owned lifecycle helpers from the
// checkout instead of relying on the Docker image's /app layout.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-local-install-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.XDG_CONFIG_HOME = path.join(tmp, 'config');
fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });

const runner = await import('../src/runner.js');
const config = await import('../src/config.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scripts = path.join(root, 'scripts');

assert.equal(config.resolveBindHost({ AM_BIND_HOST: '127.0.0.2' }), '127.0.0.2');
assert.equal(config.resolveBindHost({ BIND_HOST: '::1', AM_BIND_HOST: '127.0.0.2' }), '::1');
assert.equal(config.internalHostForUrl({ AM_BIND_HOST: '127.0.0.2' }), '127.0.0.2');
assert.equal(config.resolveBindHost({}), '127.0.0.1', 'local installs bind only to loopback by default');
assert.equal(config.resolveBindHost({ BIND_HOST: '0.0.0.0' }), '0.0.0.0', 'the bind address is configurable');
const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
assert.match(dockerfile, /\bBIND_HOST=0\.0\.0\.0\b/, 'the container remains reachable through its proxy');

// Where the app must call ITSELF. listen(PORT, BIND_HOST) binds one address
// unless it is a wildcard, so a configured bind host takes 127.0.0.1 away.
assert.equal(config.internalHostForUrl({}), '127.0.0.1');
assert.equal(config.internalHostForUrl({ BIND_HOST: '0.0.0.0' }), '127.0.0.1', 'a wildcard bind still answers on loopback');
assert.equal(config.internalHostForUrl({ BIND_HOST: '::' }), '127.0.0.1');
assert.equal(config.internalHostForUrl({ BIND_HOST: '127.0.0.2' }), '127.0.0.2', 'a specific interface is the only one bound');
assert.equal(config.internalHostForUrl({ BIND_HOST: '::1' }), '[::1]', 'an IPv6 literal is bracketed for a URL');

assert.equal(runner.installClaudeRepinHook(), true);
const settings = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
const quote = (value) => `'${value.replace(/'/g, `'\\''`)}'`;
assert.equal(settings.hooks.SessionStart[0].hooks[0].command, quote(path.join(scripts, 'am-repin-hook.sh')));
assert.equal(settings.hooks.Notification[0].hooks[0].command, quote(path.join(scripts, 'am-input-required-hook.sh')));

// Exercise the defaults from a real checkout path containing shell syntax.
const spacedRoot = path.join(tmp, "checkout with spaces and 'quotes'");
fs.cpSync(path.join(root, 'server', 'src'), path.join(spacedRoot, 'server', 'src'), { recursive: true });
fs.copyFileSync(path.join(root, 'server', 'package.json'), path.join(spacedRoot, 'server', 'package.json'));
fs.symlinkSync(path.join(root, 'server', 'node_modules'), path.join(spacedRoot, 'server', 'node_modules'));
fs.mkdirSync(path.join(spacedRoot, 'scripts'), { recursive: true });
for (const name of ['am-repin-hook.sh', 'am-input-required-hook.sh', 'am-claude-approval-hook.sh', 'am-spawn-guard-hook.sh']) {
  fs.writeFileSync(path.join(spacedRoot, 'scripts', name), '#!/bin/sh\nprintf hook-ok\n', { mode: 0o755 });
}
const { pathToFileURL } = await import('node:url');
const spacedRunner = await import(pathToFileURL(path.join(spacedRoot, 'server', 'src', 'runner.js')));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'spaced-claude');
fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR);
assert.equal(spacedRunner.installClaudeRepinHook(), true);
const spacedSettings = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json')));
for (const event of Object.values(spacedSettings.hooks)) {
  const result = spawnSync('sh', ['-c', event[0].hooks[0].command], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'hook-ok');
}

assert.equal(runner.installOpencodeRepinPlugin(), true);
const installedPlugin = path.join(process.env.XDG_CONFIG_HOME, 'opencode', 'plugins', 'am-agent-manager.js');
assert.equal(fs.readFileSync(installedPlugin, 'utf8'), fs.readFileSync(path.join(scripts, 'am-opencode-repin.js'), 'utf8'));

const installer = path.join(scripts, 'install-local-clis.sh');
const allowlist = path.join(scripts, 'cli-allowlist.sh');
// Default-mode runs use an empty allowlist file: the committed am-install-clis (claude and cursor) is checked on its own below.
const emptyAllowlist = path.join(tmp, 'empty-allowlist');
fs.writeFileSync(emptyAllowlist, '# no allowlist\n');
assert.notEqual(fs.statSync(installer).mode & 0o111, 0, 'CLI installer is executable');
assert.notEqual(fs.statSync(allowlist).mode & 0o111, 0, 'allowlist parser is executable');
assert.equal(spawnSync('sh', ['-n', installer]).status, 0, 'CLI installer parses as POSIX shell');
assert.equal(spawnSync('sh', ['-n', allowlist]).status, 0, 'allowlist parser parses as POSIX shell');

// Required versus optional, the Dockerfile's own split. A fake npm stands in
// for the registry: the real openclaw package refuses to install on the Node
// version the others need, and making that fatal meant the recommended
// no-argument run could not finish on a supported runtime.
const fakeBin = path.join(tmp, 'fakebin');
fs.mkdirSync(fakeBin, { recursive: true });
const npmLog = path.join(tmp, 'npm.log');
const curlLog = path.join(tmp, 'curl.log');
const writeFakeNpm = (failing) => {
  fs.writeFileSync(path.join(fakeBin, 'npm'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${npmLog}'`,
    'for a in "$@"; do',
    `  case "$a" in ${failing}*) echo "preinstall: unsupported Node" >&2; exit 1 ;; esac`,
    'done',
    // Stand up the binary the installer then looks for on PATH.
    'for a in "$@"; do',
    '  case "$a" in',
    '    @anthropic-ai/claude-code*) name=claude ;;',
    '    @openai/codex*) name=codex ;;',
    '    opencode-ai*) name=opencode ;;',
    '    @earendil-works/pi-coding-agent*) name=pi ;;',
    '    openclaw*) name=openclaw ;;',
    '    *) continue ;;',
    '  esac',
    `  printf '#!/bin/sh\\nprintf %s\\n' "$name 1.0.0" > "${fakeBin}/$name"`,
    `  chmod 755 "${fakeBin}/$name"`,
    'done',
    'exit 0',
  ].join('\n'), { mode: 0o755 });
};
// A download that fails. The default run must not reach it: cursor, fx and
// antigravity are opt-in, not part of the historical local set.
fs.writeFileSync(path.join(fakeBin, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${curlLog}'\nexit 1\n`, { mode: 0o755 });
// A host with cursor-agent already installed would make the failed-download case look installed.
const pathWithout = (name) => (process.env.PATH || '').split(path.delimiter)
  .filter((dir) => dir && !fs.existsSync(path.join(dir, name))).join(path.delimiter);
const runInstaller = (args = [], extra = {}) => {
  fs.writeFileSync(npmLog, '');
  fs.writeFileSync(curlLog, '');
  const env = {
    ...process.env,
    PATH: `${fakeBin}:${pathWithout('cursor-agent')}`,
    NPM_CONFIG_PREFIX: path.join(tmp, 'prefix'),
  };
  delete env.AM_INSTALL_CLIS;
  delete env.AM_INSTALL_CLIS_FILE;
  return spawnSync('sh', [installer, ...args], { encoding: 'utf8', env: { ...env, AM_INSTALL_CLIS_FILE: emptyAllowlist, ...extra } });
};
const plan = (profile, extra = {}) => {
  const env = { ...process.env };
  delete env.AM_INSTALL_CLIS;
  delete env.AM_INSTALL_CLIS_FILE;
  return spawnSync('sh', [allowlist, 'plan', profile], { encoding: 'utf8', env: { ...env, AM_INSTALL_CLIS_FILE: emptyAllowlist, ...extra } });
};
const planOf = (result) => Object.fromEntries(result.stdout.trim().split('\n').filter(Boolean).map((line) => {
  const [id, action, need] = line.split(' ');
  return [id, `${action} ${need}`];
}));

writeFakeNpm('openclaw');
const optionalFails = runInstaller();
assert.equal(optionalFails.status, 0,
  `an optional CLI failing must not fail the recommended run:\n${optionalFails.stderr}\n${optionalFails.stdout}`);
assert.match(optionalFails.stdout, /Not installed: openclaw/, 'and the run says which one it skipped');
assert.equal(fs.readFileSync(curlLog, 'utf8'), '', 'the default local run does not fetch cursor, fx or antigravity');

writeFakeNpm('@anthropic-ai/claude-code');
const requiredFails = runInstaller();
assert.equal(requiredFails.status, 1, 'a CLI the manager needs still stops the run');
assert.match(requiredFails.stderr, /claude did not install/);

// The committed file is comments only, so both profiles keep today's set.
const localDefault = plan('local');
assert.equal(localDefault.status, 0, localDefault.stderr);
assert.deepEqual(planOf(localDefault), {
  claude: 'install required', codex: 'install required',
  opencode: 'install optional', pi: 'install optional', openclaw: 'install optional',
  cursor: 'skip optional', vibe: 'skip optional', hermes: 'skip optional', fx: 'skip optional', antigravity: 'skip optional',
});
// The committed file is what a real checkout installs: claude and cursor.
const committed = plan('local', { AM_INSTALL_CLIS_FILE: path.join(scripts, '..', 'am-install-clis') });
assert.equal(committed.status, 0, committed.stderr);
assert.equal(planOf(committed).cursor, 'install optional');
assert.equal(planOf(committed).codex, 'skip required');
const imageDefault = plan('docker');
assert.equal(imageDefault.status, 0, imageDefault.stderr);
for (const id of Object.keys(planOf(localDefault))) {
  assert.equal(planOf(imageDefault)[id].startsWith('install '), true, `${id} is in the image's historical set`);
}

const listed = path.join(tmp, 'am-install-clis');
fs.writeFileSync(listed, '# Claude Code and Cursor only\nclaude\ncursor-agent\n# codex stays out\n');
const fromFile = plan('docker', { AM_INSTALL_CLIS: '', AM_INSTALL_CLIS_FILE: listed });
assert.equal(fromFile.status, 0, fromFile.stderr);
assert.equal(planOf(fromFile).claude, 'install required');
assert.equal(planOf(fromFile).cursor, 'install optional');
assert.equal(planOf(fromFile).codex, 'skip required', 'a required CLI left off the allowlist is skipped');
assert.equal(planOf(fromFile).hermes, 'skip optional');
assert.equal(planOf(fromFile).openclaw, 'skip optional');
assert.equal(planOf(fromFile).antigravity, 'skip optional');

const commented = path.join(tmp, 'commented');
fs.writeFileSync(commented, '# claude\n\n# cursor\n');
const blanks = plan('local', { AM_INSTALL_CLIS: '   \n', AM_INSTALL_CLIS_FILE: commented });
assert.deepEqual(planOf(blanks), planOf(localDefault), 'an empty variable and a comments-only file keep the default');

const envWins = plan('docker', { AM_INSTALL_CLIS: 'opencode, agy', AM_INSTALL_CLIS_FILE: listed });
assert.equal(envWins.status, 0, envWins.stderr);
assert.equal(planOf(envWins).opencode, 'install optional');
assert.equal(planOf(envWins).antigravity, 'install optional', 'agy is the antigravity alias');
assert.equal(planOf(envWins).claude, 'skip required', 'a non-empty AM_INSTALL_CLIS replaces the file');

const unknown = plan('local', { AM_INSTALL_CLIS: 'claude,not-a-cli' });
assert.equal(unknown.status, 2);
assert.match(unknown.stderr, /unknown CLI 'not-a-cli'/);

const oneShot = runInstaller(['--plan', 'cursor', 'claude']);
assert.equal(oneShot.status, 0, oneShot.stderr);
assert.equal(planOf(oneShot).claude, 'install required');
assert.equal(planOf(oneShot).cursor, 'install optional');
assert.equal(planOf(oneShot).codex, 'skip required', 'command-line ids replace the allowlist for that run');
assert.equal(fs.readFileSync(npmLog, 'utf8'), '', '--plan installs nothing');

writeFakeNpm('does-not-match');
const argsWin = runInstaller(['opencode'], { AM_INSTALL_CLIS: 'claude' });
assert.equal(argsWin.status, 0, argsWin.stderr);
assert.match(fs.readFileSync(npmLog, 'utf8'), /opencode-ai/);
assert.doesNotMatch(fs.readFileSync(npmLog, 'utf8'), /claude-code/);

writeFakeNpm('@anthropic-ai/claude-code');
const excludedRequired = runInstaller([], { AM_INSTALL_CLIS: 'opencode' });
assert.equal(excludedRequired.status, 0, 'omitting claude does not fail the run when claude would not have installed');
assert.doesNotMatch(fs.readFileSync(npmLog, 'utf8'), /claude-code/);
assert.match(excludedRequired.stdout, /Skipped \(not on the install allowlist\):.*\bclaude\b/);
const stillRequired = runInstaller([], { AM_INSTALL_CLIS: 'claude,opencode' });
assert.equal(stillRequired.status, 1, 'claude stays required when the allowlist selects it');
assert.match(stillRequired.stderr, /claude did not install/);

writeFakeNpm('openclaw');
const onlyOptional = runInstaller([], { AM_INSTALL_CLIS: 'openclaw' });
assert.equal(onlyOptional.status, 0, onlyOptional.stderr);
assert.match(onlyOptional.stdout, /Not installed: openclaw/);
assert.match(onlyOptional.stdout, /Skipped \(not on the install allowlist\):/);

const rejected = runInstaller(['nope']);
assert.equal(rejected.status, 2);
assert.match(rejected.stderr, /unknown CLI 'nope'/);
assert.equal(fs.readFileSync(npmLog, 'utf8'), '', 'an unknown id fails before any install');

// A selected cursor whose lookup fails is best-effort. A downloaded tarball
// that does not unpack still fails the run, same as the image build.
const cursorSoft = runInstaller([], { AM_INSTALL_CLIS: 'cursor' });
assert.equal(cursorSoft.status, 0, `${cursorSoft.stderr}\n${cursorSoft.stdout}`);
assert.match(cursorSoft.stdout, /Not installed: cursor/);
if (process.platform === 'linux' && process.arch === 'x64') {
  assert.match(fs.readFileSync(curlLog, 'utf8'), /cursor\.com\/install/, 'a selected cursor looks up the newest build');
  const curlBin = path.join(tmp, 'curlbin');
  fs.mkdirSync(curlBin);
  fs.writeFileSync(path.join(curlBin, 'curl'), [
    '#!/bin/sh',
    'prev=',
    'for a in "$@"; do',
    '  if [ "$prev" = -o ]; then printf "not a tarball\\n" > "$a"; exit 0; fi',
    '  prev=$a',
    'done',
    'printf "%s\\n" \'DOWNLOAD_URL="https://downloads.cursor.com/lab/2026.10.22-abc123/linux/x64/agent-cli-package.tar.gz"\'',
    'exit 0',
  ].join('\n'), { mode: 0o755 });
  const cursorHard = runInstaller([], {
    AM_INSTALL_CLIS: 'cursor',
    PATH: `${curlBin}:${process.env.PATH}`,
  });
  assert.equal(cursorHard.status, 1, `${cursorHard.stderr}\n${cursorHard.stdout}`);
  assert.match(cursorHard.stderr, /downloaded but did not install or run/);
} else {
  assert.match(cursorSoft.stderr, /linux\/x64 only/);
  assert.equal(fs.readFileSync(curlLog, 'utf8'), '', 'a non-linux/x64 host does not download the tarball');
}

// fx and agy are upstream's pinned-pointer installs (ADD + verified RUN), not allowlist-gated.
for (const id of ['claude', 'codex', 'opencode', 'pi', 'openclaw', 'cursor', 'hermes']) {
  assert.match(dockerfile, new RegExp(`am_cli_install ${id} 1`), `${id} is gated in the image`);
}
// Each RUN is a new shell, so a gate that forgot to load the allowlist would
// install that CLI even when the file says not to.
for (const chunk of dockerfile.split(/^RUN /m).slice(1)) {
  if (chunk.includes('am_cli_install ')) {
    assert.match(chunk, /am_cli_allowlist_load/, 'an install step reloads the allowlist in its own shell');
  }
}
assert.match(dockerfile, /am_install_cursor/);
assert.match(dockerfile, /ADD https:\/\/releases\.fx\.sh\/latest\.txt/);
assert.match(dockerfile, /manifests\/linux_amd64\.json/);
assert.match(dockerfile, /am_install_hermes/);
assert.match(dockerfile, /am_link_hermes/);
assert.match(dockerfile, /SKIPPED/, 'the image inventory can say a CLI was left off the allowlist');
assert.doesNotMatch(dockerfile, /npm install -g @anthropic-ai\/claude-code@latest @openai\/codex@latest/);
const allowlistText = fs.readFileSync(allowlist, 'utf8');
assert.match(allowlistText, /@anthropic-ai\/claude-code@latest/);
assert.match(allowlistText, /cursor\.com\/install/, 'cursor tracks the newest build, shared with the image');
assert.doesNotMatch(allowlistText, /CURSOR_SHA256/, 'cursor is not hash-pinned');

// ---- the other app-owned paths, from the same spaced checkout ----
const spacedShare = await import(pathToFileURL(path.join(spacedRoot, 'server', 'src', 'share.js')));
const exporter = spacedShare.__exporterPathForTest;
assert.ok(!exporter.includes('%'), `exporter path is percent-encoded: ${exporter}`);
assert.equal(exporter, path.join(spacedRoot, 'scripts', 'share-session.mjs'));
fs.writeFileSync(path.join(spacedRoot, 'scripts', 'share-session.mjs'), '');
assert.ok(fs.existsSync(exporter), 'the resolved exporter path is the one on disk');

const rcfile = path.join(spacedRoot, 'session.bashrc');
fs.writeFileSync(rcfile, '');
process.env.AM_BASHRC = rcfile;
const rcRunner = await import(`${pathToFileURL(path.join(spacedRoot, 'server', 'src', 'runner.js'))}?bashrc`);
const launched = spawnSync('sh', ['-c', `set -- ${rcRunner.__bashLaunchForTest.replace(/^exec bash /, '')}; printf '%s\\n' "$#"`], { encoding: 'utf8' });
assert.equal(launched.status, 0, launched.stderr);
assert.equal(launched.stdout.trim(), '3', 'the rcfile path stays one argument');

// ---- a real server on a NON-WILDCARD bind ----
//
// The string checks above say what BIND_HOST resolves to. They cannot say
// whether the app can still reach ITSELF: listen(PORT, BIND_HOST) binds one
// address, so with a specific interface configured the scheduler's own HTTP
// call and the generated agent instructions must not point at 127.0.0.1.
{
  const net = await import('node:net');
  const { spawn } = await import('node:child_process');
  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port: p } = probe.address(); probe.close(() => resolve(p)); });
  });
  const bind = '127.0.0.2';
  const dataDir = path.join(tmp, 'bind-data');
  // From the spaced checkout, so the statusline hook this boot writes is a real
  // one resolved through a path that needs quoting.
  const statuslineCfg = path.join(tmp, 'bind-claude');
  fs.writeFileSync(path.join(spacedRoot, 'server', 'claude-statusline.mjs'), 'process.stdout.write("statusline-ok");\n');
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: path.join(spacedRoot, 'server'),
    env: {
      ...process.env, SPACE_ID: '', AM_DISTRIBUTE_SKILLS: '', PORT: String(port), BIND_HOST: bind,
      DATA_DIR: dataDir, PUBLIC_DIR: path.join(tmp, 'bind-public'),
      AM_BASHRC: '/nonexistent', NODE_ENV: 'test',
      AM_ALLOWED_ORIGINS: 'https://agents.example.com', CLAUDE_CONFIG_DIR: statuslineCfg,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    let up = false;
    for (let i = 0; i < 120 && !up; i++) {
      up = await fetch(`http://${bind}:${port}/api/health`).then((r) => r.ok).catch(() => false);
      if (!up) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(up, 'the configured interface answers');
    const internal = await fetch(`http://${bind}:${port}/api/crons/nonexistent/run`, {
      method: 'POST', headers: { 'X-AM-Request': '1', 'x-am-origin': 'operator' },
    });
    assert.equal(internal.status, 404, `internal calls reach the cron route: ${await internal.text()}`);
    const foreignOrigin = await fetch(`http://${bind}:${port}/api/crons/nonexistent/run`, {
      method: 'POST', headers: { 'X-AM-Request': '1', 'x-am-origin': 'operator', Origin: `http://${bind}:${port}` },
    });
    assert.equal(foreignOrigin.status, 403, 'internal Host admission does not broaden browser-origin trust');
    // Without this the assertions below would pass on a wildcard bind too.
    const loopback = await fetch(`http://127.0.0.1:${port}/api/health`).then(() => true).catch(() => false);
    assert.equal(loopback, false, '127.0.0.1 is genuinely not bound');

    // The instructions the app writes for its own agents must use an address
    // that answers. They used to say `localhost`, which this bind refuses.
    const skill = path.join(dataDir, 'workspaces', 'skills', 'environment.md');
    for (let i = 0; i < 40 && !fs.existsSync(skill); i++) await new Promise((r) => setTimeout(r, 250));
    const generated = fs.readFileSync(skill, 'utf8');
    assert.ok(!/localhost:/.test(generated), 'generated agent instructions no longer point at localhost');
    assert.ok(generated.includes(bind), 'they point at the address the server actually bound');
    assert.ok(generated.includes("X-AM-Request: 1"), 'generated callers retain request-admission headers');

    // And the statusline this boot configured has to survive the shell: an
    // unquoted script path splits and the command silently never runs.
    const statusline = JSON.parse(fs.readFileSync(path.join(statuslineCfg, 'settings.json'), 'utf8')).statusLine;
    const ran = spawnSync('sh', ['-c', `${statusline.command} </dev/null`], { encoding: 'utf8' });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stdout, 'statusline-ok');
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('local-install: ok');

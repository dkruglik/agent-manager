// am_install_vibe, the install the Dockerfile runs, against a stubbed uv.
// Promises mirrored from am_install_cursor: uv failing to resolve/download is
// best-effort (build succeeds, binary reported unavailable); a package that
// installs but does not link or run --version fails the build.
// Run with: node test/vibe-image.test.mjs
import assert from 'node:assert/strict';

import fs from 'node:fs';

import os from 'node:os';

import path from 'node:path';

import { spawnSync } from 'node:child_process';

import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const allowlist = path.join(repo, 'scripts', 'cli-allowlist.sh');
const allowlistSrc = fs.readFileSync(allowlist, 'utf8');

const dockerfile = fs.readFileSync(path.join(repo, 'Dockerfile'), 'utf8');

assert.match(dockerfile, /am_cli_install vibe 1/, 'the image installs vibe only when the allowlist says so');

assert.match(dockerfile, /am_install_vibe/, 'the image uses the shared installer');

// am_install_vibe shells out to `uv`, so the uv install must come first in the
// Dockerfile — otherwise the vibe RUN fails "command not found", which is
// best-effort, and the image ships without vibe.
assert.ok(
  dockerfile.indexOf('UV_INSTALL_DIR=/usr/local/bin') < dockerfile.indexOf('am_install_vibe'),
  'the uv install RUN must precede the vibe RUN block',
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-image-'));
// The as-node --version check (su) must be able to traverse this when the
// tests run as root in a container.
fs.chmodSync(tmp, 0o755);

// uvMode: 'ok' installs a working vibe, 'noversion' installs one whose
// --version fails, 'fail' makes uv itself fail.
const runInstall = (name, uvMode, withPyDir) => {
  const root = path.join(tmp, name);
  const stubs = path.join(root, 'stubs');
  const dest = path.join(root, 'opt', 'vibe');
  const bindir = path.join(root, 'bin');
  const py = withPyDir ? path.join(root, 'opt', 'uv-python') : null;
  const uvLog = path.join(root, 'uv-env.log');
  fs.mkdirSync(stubs, { recursive: true });
  fs.mkdirSync(bindir, { recursive: true });
  // The stub mirrors real uv: the tool dir and bin dir arrive as ENV VARS
  // (uv tool install has no --tool-dir flag — passing it once made the
  // install fail "unexpected argument" while the build stayed green), and
  // uv itself links the executable into UV_TOOL_BIN_DIR.
  const uv = ['#!/bin/sh', 'case "$*" in',
    `*"tool install"*)`,
    uvMode === 'fail' ? '  echo "uv: no solution" >&2; exit 1' : '  for a in "$@"; do if [ "$a" = "--tool-dir" ]; then echo "uv: unexpected argument --tool-dir" >&2; exit 9; fi; done',
    '  d=${UV_TOOL_DIR:?stub: no UV_TOOL_DIR} b=${UV_TOOL_BIN_DIR:?stub: no UV_TOOL_BIN_DIR}',
    '  echo "PY=${UV_PYTHON_INSTALL_DIR:-<unset>}" >> "$UV_LOG"',
    '  mkdir -p "$d/bin" "$b"',
    uvMode === 'ok'
      ? '  printf \'#!/bin/sh\\necho "vibe 9.9.9"\\n\' > "$d/bin/vibe"; cp "$d/bin/vibe" "$b/vibe"; chmod 0755 "$b/vibe"'
      : '  printf \'#!/bin/sh\\nexit 3\\n\' > "$d/bin/vibe"; cp "$d/bin/vibe" "$b/vibe"; chmod 0755 "$b/vibe"',
    '  exit 0;;',
    'esac', 'exit 0'].join('\n') + '\n';
  fs.writeFileSync(path.join(stubs, 'uv'), uv, { mode: 0o755 });
  // (the allowlist sets -e, so the installer call must sit in an if-condition
  // for the rc echo to run at all)
  const r = spawnSync('sh', ['-c',
    `. scripts/cli-allowlist.sh; if AM_VIBE_DEST="${dest}" AM_CLI_BINDIR="${bindir}" AM_CLI_TMP="${path.join(root, 'tmp')}" am_install_vibe; then echo "rc=0"; else echo "rc=1"; fi`],
    { cwd: repo, env: { ...process.env, PATH: `${stubs}${path.delimiter}${process.env.PATH}`, HOME: path.join(root, 'home'), UV_LOG: uvLog, ...(py ? { AM_VIBE_PYTHON_DIR: py } : {}) }, encoding: 'utf8' });
  return { r, dest, bindir };
};

{
  const { r, dest, bindir } = runInstall('ok', 'ok');
  assert.match(r.stdout, /rc=0/);
  assert.ok(fs.existsSync(path.join(dest, 'bin', 'vibe')), 'uv tool landed in the dest');
  const v = path.join(bindir, 'vibe');
  assert.ok(fs.existsSync(v), 'binary linked into bindir');
  // (MSYS ln -s copies rather than links on Windows; either way the link must run.)
  const ver = spawnSync('sh', [v, '--version'], { encoding: 'utf8' });
  assert.equal(ver.status, 0, `linked vibe --version must run: ${ver.stderr}`);
  assert.match(ver.stdout, /9\.9\.9/);
}

{
  const { r, bindir } = runInstall('uvfail', 'fail');
  assert.match(r.stdout, /rc=0/, 'a uv lookup failure is best-effort, not build-fatal');
  assert.ok(!fs.existsSync(path.join(bindir, 'vibe')), 'no binary linked');
  assert.match(r.stderr + r.stdout, /vibe install failed/, 'the failure is named');
}

{
  const { r } = runInstall('broken', 'noversion');
  assert.match(r.stdout, /rc=1/, 'an installed package that does not run --version fails the build');
}

// The image builds as root, so uv's default managed-python dir
// (/root/.local/share/uv/python) is unreadable for the runtime user node
// (/root is 0700) and /opt/vibe/bin/python would point into it: vibe would
// pass the build's root --version check and fail in every pane as node. The
// Dockerfile therefore points AM_VIBE_PYTHON_DIR at a world-readable dir, and
// am_install_vibe forwards it to uv as UV_PYTHON_INSTALL_DIR and chmods it.
assert.match(dockerfile, /AM_VIBE_PYTHON_DIR=\/opt\/uv-python am_install_vibe/,
  'the vibe RUN sets AM_VIBE_PYTHON_DIR=/opt/uv-python');
assert.match(allowlistSrc, /UV_PYTHON_INSTALL_DIR="\$py"/,
  'am_install_vibe forwards AM_VIBE_PYTHON_DIR to uv');
assert.match(allowlistSrc, /chmod -R a\+rX "\$dest"/,
  'the tool venv is made world-readable');
assert.match(allowlistSrc, /chmod -R a\+rX "\$py"/,
  'the managed python dir is made world-readable');
assert.match(allowlistSrc, /su -s \/bin\/sh node/,
  'the build-fatal --version check runs as the runtime user when root');

{
  const { r } = runInstall('pydir', 'ok', true);
  assert.match(r.stdout, /rc=0/);
  const log = fs.readFileSync(path.join(tmp, 'pydir', 'uv-env.log'), 'utf8');
  assert.ok(log.includes(`PY=${path.join(tmp, 'pydir', 'opt', 'uv-python')}`),
    `uv got UV_PYTHON_INSTALL_DIR=AM_VIBE_PYTHON_DIR, stub saw: ${log}`);
}

{
  const { r } = runInstall('nopy', 'ok');
  assert.match(r.stdout, /rc=0/);
  const log = fs.readFileSync(path.join(tmp, 'nopy', 'uv-env.log'), 'utf8');
  assert.match(log, /PY=<unset>/,
    'without AM_VIBE_PYTHON_DIR uv keeps its per-user python default (local installs)');
}

console.log('vibe-image: all assertions passed');

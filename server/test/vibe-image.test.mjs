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

// uvMode: 'ok' installs a working vibe, 'noversion' installs one whose
// --version fails, 'fail' makes uv itself fail.
const runInstall = (name, uvMode) => {
  const root = path.join(tmp, name);
  const stubs = path.join(root, 'stubs');
  const dest = path.join(root, 'opt', 'vibe');
  const bindir = path.join(root, 'bin');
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
    { cwd: repo, env: { ...process.env, PATH: `${stubs}${path.delimiter}${process.env.PATH}`, HOME: path.join(root, 'home') }, encoding: 'utf8' });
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

console.log('vibe-image: all assertions passed');

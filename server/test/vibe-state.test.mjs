// scripts/agent-state.sh for the Vibe CLI: the vibe adapter checkpoints
// ~/.vibe ($VIBE_LIVE -> $VIBE_DURABLE) and NEVER copies .env (the
// MISTRAL_API_KEY) — on checkpoint, restore, prune or migrate-vibe.
// Everything runs in a temporary tree. Run with: node test/vibe-state.test.mjs
import { spawnSync } from 'node:child_process';

import fs from 'node:fs';

import os from 'node:os';

import path from 'node:path';

import { fileURLToPath } from 'node:url';

import assert from 'node:assert/strict';

import test from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));

const script = path.resolve(here, '../../scripts/agent-state.sh');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-state-'));

// Git Bash on Windows has no flock: stub it (the lock is advisory between
// checkpoints; a stub that always wins is the single-writer case).
const stubs = path.join(root, 'stubs');

fs.mkdirSync(stubs, { recursive: true });

fs.writeFileSync(path.join(stubs, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

// MSYS sh splits arguments on '/', not '\\': hand it POSIX paths (Windows
// drive paths only; already-POSIX paths pass through).
const px = (p) => {
  const s = String(p);
  return /^[A-Za-z]:[\\/]/.test(s)
    ? '/' + s.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => d.toLowerCase())
    : s;
};

const data = path.join(root, 'durable');

const local = path.join(root, 'local');

const inherited = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ']
  .filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));

const env = { ...inherited, PATH: stubs + path.delimiter + inherited.PATH,
  HOME: px(path.join(root, 'home')), DATA_DIR: px(data), AM_LOCAL: px(local), AGENT_STATE_BUDGET: '120' };

for (const [k, live, durable] of [['CODEX', 'codex', 'codex'], ['CLAUDE', 'claude', 'claude'], ['GEMINI', 'gemini-home/.gemini', 'gemini'],
  ['OPENCLAW', 'openclaw', 'openclaw'], ['OPENCODE', 'opencode', 'opencode'], ['HERMES', 'hermes', 'hermes'], ['FX', 'fx-home', 'fx'],
  ['ANTIGRAVITY', 'antigravity-home', 'antigravity'], ['CURSOR', 'cursor-home', 'cursor'], ['VIBE', 'vibe-home', 'vibe']]) {
  env[{ CODEX: 'CODEX_HOME', CLAUDE: 'CLAUDE_CONFIG_DIR', OPENCLAW: 'OPENCLAW_STATE_DIR' }[k] || `${k}_LIVE`] = px(path.join(local, live));
  env[`${k}_DURABLE`] = px(path.join(data, 'state', durable));
}

env.GEMINI_CLI_HOME = px(path.join(local, 'gemini-home'));

const LIVE = path.join(local, 'vibe-home');          // Windows side, for fs assertions

const DUR = path.join(data, 'state', 'vibe');

const run = (args, extra = {}) => spawnSync('sh', [px(script), ...args], { env: { ...env, ...extra }, encoding: 'utf8' });

// The script needs flock and an rsync that takes POSIX paths as local. Git Bash
// on Windows has neither (chocolatey's rsync is a native build that reads the
// drive colon as "remote"), and the repo's other agent-state suites skip this
// environment the same way. Probe exactly that before running anything.
const probe = spawnSync('sh', ['-c',
  `command -v flock >/dev/null 2>&1 || exit 1; d=$(mktemp -d); mkdir -p "$d/a" "$d/b"; touch "$d/a/x"; rsync -a "$d/a/" "$d/b/" 2>/dev/null || exit 1; [ -f "$d/b/x" ]`],
  { encoding: 'utf8' });

if (probe.status !== 0) {
  console.log('SKIP: no flock / POSIX-path rsync in this environment (Windows Git Bash); runs in Linux CI');
  process.exit(0);
}

const SID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

function seedLive() {
  fs.rmSync(LIVE, { recursive: true, force: true });
  fs.mkdirSync(path.join(LIVE, 'logs', 'session', 'unified', SID, 'journal'), { recursive: true });
  fs.mkdirSync(path.join(LIVE, 'logs', 'session', 'active'), { recursive: true });
  fs.writeFileSync(path.join(LIVE, '.env'), 'MISTRAL_API_KEY=secret-value\n');
  fs.writeFileSync(path.join(LIVE, 'config.toml'), '[tools.bash]\n');
  fs.writeFileSync(path.join(LIVE, 'logs', 'session', 'unified', SID, 'journal', '0000000000000001.jsonl'), '{"type":"core_input"}\n');
  fs.writeFileSync(path.join(LIVE, 'logs', 'session', 'active', `${SID}.lock.json`), `{"process_id":1,"session_id":"${SID}"}\n`);
}

test('checkpoint copies the vibe tree but never .env', () => {
  seedLive();
  const r = run(['checkpoint']);
  assert.equal(r.status, 0, `checkpoint failed: ${r.stderr}`);
  assert.ok(fs.existsSync(path.join(DUR, 'config.toml')), 'config.toml checkpointed');
  assert.ok(fs.existsSync(path.join(DUR, 'logs', 'session', 'unified', SID, 'journal', '0000000000000001.jsonl')), 'journal checkpointed');
  assert.ok(!fs.existsSync(path.join(DUR, '.env')), '.env must never reach the durable tree');
  assert.ok(!fs.existsSync(path.join(DUR, 'logs', 'session', 'active', `${SID}.lock.json`)), 'live lock stays local');
});

test('migrate-vibe moves a legacy ~/.vibe, excluding .env, and rejects other names', () => {
  const legacy = path.join(root, 'legacy-home', '.vibe');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, '.env'), 'MISTRAL_API_KEY=secret-value\n');
  fs.writeFileSync(path.join(legacy, 'config.toml'), '[tools.bash]\n');
  fs.writeFileSync(path.join(legacy, 'unique-marker.txt'), 'migrated\n');
  const bad = run(['migrate-vibe', px(path.join(root, 'legacy-home', 'not-vibe'))]);
  assert.equal(bad.status, 2, 'a non-.vibe directory is a usage error');
  const r = run(['migrate-vibe', px(legacy)]);
  assert.equal(r.status, 0, `migrate-vibe failed: ${r.stderr}`);
  assert.ok(fs.existsSync(path.join(DUR, 'unique-marker.txt')), 'legacy file migrated');
  assert.ok(!fs.existsSync(path.join(DUR, '.env')), '.env excluded from the migration');
});

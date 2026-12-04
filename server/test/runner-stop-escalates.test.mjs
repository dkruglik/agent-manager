// stop() sends one SIGHUP. A shell that does not die on it (still starting up,
// or ignoring it) used to stay alive, holding its PTY, until the process exited.
// stop() now escalates to SIGKILL after a grace period.
//
// Run with: node test/runner-stop-escalates.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'am-stop-escalates-'));
const RC = path.join(TMP, 'ignore-hup.bashrc');
const READY = path.join(TMP, 'ready');
fs.writeFileSync(RC, `trap '' HUP\ntouch '${READY}'\n`);
process.env.DATA_DIR = path.join(TMP, 'data');
process.env.AM_BASHRC = RC;
process.env.AM_STOP_ESCALATE_MS = '800';
process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude-cfg');
process.env.CODEX_HOME = path.join(TMP, 'codex-home');
process.env.HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });

const cfg = await import('../src/config.js');
const sessions = await import('../src/sessions.js');
const runner = await import('../src/runner.js');
cfg.ensureDirs();
sessions.init();

// isRunning() is already false once stop() has run, so look for the real process.
const shellAlive = () => spawnSync('pgrep', ['-P', String(process.pid), 'bash']).status === 0;

const until = async (cond, ms) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (cond()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return cond();
};

try {
  if (!runner.ghosttyReady()) {
    console.log('SKIP (libghostty-vt unavailable)');
  } else {
    const s = sessions.create({ name: 'ignores-hup', cli: 'shell', path: '' });
    runner.ensureRunning(s, 80, 24);
    assert.ok(await until(() => fs.existsSync(READY), 15_000), 'the shell is up and ignoring SIGHUP');
    runner.stop(s.id);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(shellAlive(), 'one SIGHUP does not stop this shell (the premise)');
    assert.ok(await until(() => !shellAlive(), 6000), 'stop() escalates until the shell is gone');
    console.log('PASS stop() kills a shell that survives SIGHUP');
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(0);

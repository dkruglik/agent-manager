// A plain delegation to a fresh Claude pane types nothing while a dialog is up, and completes from the transcript the
// pane writes under its --session-id (F7, late pin), through a real server and a stand-in `claude`.
// Run with: node test/delegation-late-pin-http.test.mjs
import './kill-guard.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.join(testDir, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-late-pin-'));
  const home = path.join(root, 'home'), publicDir = path.join(root, 'public'), data = path.join(root, 'data'), bin = path.join(root, 'bin'), fake = path.join(root, 'fake');
  for (const d of [home, publicDir, data, bin, fake]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<html>fixture</html>');
  const standIn = path.join(bin, 'claude');
  fs.writeFileSync(standIn, `#!/bin/sh\n[ "$1" = --version ] && { echo '2.1.325 (Claude Code)'; exit 0; }\ncase " $* " in *' --session-id '*) ;; *) exit 0;; esac\n`
    + `echo "$$" >> '${path.join(fake, 'started')}'\nFAKE_DIR='${fake}' FAKE_TRANSCRIPT=1 exec '${process.execPath}' '${path.join(testDir, 'fixtures', 'fake-claude-tui.mjs')}' "$@"\n`, { mode: 0o755 });
  // The pane is a login shell, which resets PATH: its profile puts the stand-in first again.
  fs.writeFileSync(path.join(home, '.profile'), `PATH='${bin}':"$PATH"\n`);
  const mode = (view) => fs.writeFileSync(path.join(fake, 'mode'), JSON.stringify({ view }));
  const log = (name) => { try { return fs.readFileSync(path.join(fake, name), 'utf8').trim().split('\n'); } catch { return []; } };
  const srv = net.createServer(); srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  const port = srv.address().port; await new Promise((r) => srv.close(r));
  const api = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--import', './test/kill-guard.mjs', 'src/index.js'], { cwd: serverDir, stdio: 'ignore', env: {
    KILLGUARD_OWNER: process.env.KILLGUARD_OWNER,
    PATH: `${bin}:${process.env.PATH}`, HOME: home, DATA_DIR: data, PORT: String(port), PUBLIC_DIR: publicDir, AM_BASHRC: '/nonexistent',
    CODEX_HOME: path.join(home, 'codex'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'share'),
    AM_REPIN_DIR: path.join(root, 'repin'), AM_INPUT_REQUIRED_DIR: path.join(root, 'input-required'),
    AM_ALLOW_MISSING_ORIGIN: '1', AM_TEST_REPAINT_CMD: 'bash --noprofile --norc -i' } });
  const call = async (method, url, body) => {
    const r = await fetch(api + url, { method, headers: { 'x-am-request': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  t.after(async () => {
    // Deleting the panes' sessions ends their processes before the server goes.
    try { for (const s of (await call('GET', '/api/sessions')).body.sessions) await call('DELETE', `/api/sessions/${s.id}`); } catch {}
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close'); child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000); await closed; clearTimeout(timer);
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${api}/api/health`)).ok) break; } catch {}
    if (i > 300 || child.exitCode !== null) throw new Error('the server did not start');
    await sleep(100);
  }
  return { call, mode, log, data };
}

const until = async (what, fn, ms = 40000) => {
  for (const end = Date.now() + ms; ;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(250);
  }
};

test('a plain delegation to a fresh Claude pane waits out a dialog, is typed into the empty prompt and completes', { timeout: 120000 }, async (t) => {
  const f = await fixture(t);
  f.mode('dialog');
  const mk = async (cli, name) => (await f.call('POST', '/api/sessions', { cli, name, path: '.' })).body;
  const parent = await mk('test-repaint', 'parent'), target = await mk('claude', 'target');
  const requestId = randomUUID();
  const made = await f.call('POST', `/api/agents/${target.id}/prompt?from=${parent.id}`, { requestId, text: 'Review the change', completion: 'notify' });
  assert.ok(made.status < 300, JSON.stringify(made.body));
  const job = () => { try { return JSON.parse(fs.readFileSync(path.join(f.data, 'delegations', `${requestId}.json`), 'utf8')); } catch { return null; } };
  assert.deepEqual([job().state, job().promptGated], ['dispatch-pending', true]);
  await until('the tick to start the pane', () => f.log('started').filter(Boolean).length);
  await sleep(12000); // two tick passes over a running pane that shows the dialog
  assert.deepEqual([f.log('pastes').filter(Boolean), f.log('enters').filter(Boolean), job().state], [[], [], 'dispatch-pending']);
  f.mode('main');
  const done = await until('the job to complete', () => { const j = job(); return j.evidence.outcome ? j : null; }, 60000);
  assert.deepEqual([done.evidence.outcome, done.evidence.answer], ['completed', 'Answer from the stand-in']);
  assert.equal(f.log('pastes').length, 1);
  assert.deepEqual(f.log('enters'), ['main']);
  assert.equal(f.log('started').length, 1, 'the stand-in ran once and was not replaced by a fallback launch');
});

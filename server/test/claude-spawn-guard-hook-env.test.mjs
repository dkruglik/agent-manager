// scripts/am-spawn-guard-hook.sh: which Claude process counts as the pane's own (a direct child of
// the pane root, review C2), the stderr line for each way the hook turns itself off (I8) and a
// server that never answers (S21). The test starts every process it uses.
// Run with: node test/claude-spawn-guard-hook-env.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePort } from './free-port.mjs';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'am-spawn-guard-hook.sh');
const PRE = { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_01A' };
const ALLOW = { decision: 'allow', alive: 1, limit: 3, counted: true };
const which = (bin) => execFileSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).trim();

async function fixture(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { seen.push(JSON.parse(raw)); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(ALLOW)); });
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  return { port, seen };
}

function runHook(payload, { port, env = {}, path: PATH = process.env.PATH }) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', [HOOK], {
      env: { PATH, HOME: process.env.HOME, AM_ID: 'agent-1', AM_RUN_ID: 'run-1', AM_CLI: 'claude', AM_HOST: '127.0.0.1',
        AM_PORT: String(port), AM_PANE_PID: String(process.pid), CLAUDE_PID: String(process.pid), CLAUDE_CODE_ENTRYPOINT: 'cli', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

// A process of the test's own: `sleep` run under the name `name`, in a temp dir.
function startSleeper(t, name = 'sleeper') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-hook-proc-'));
  fs.symlinkSync(which('sleep'), path.join(dir, name));
  const child = spawn(path.join(dir, name), ['30'], { stdio: 'ignore' });
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  return child;
}
const waitStat = async (pid) => { for (let i = 0; i < 100 && !fs.existsSync(`/proc/${pid}/stat`); i++) await new Promise((r) => setTimeout(r, 20)); };

test('a Claude process that is a direct child of the pane root posts', async (t) => {
  const am = await fixture(t);
  const child = startSleeper(t);
  await waitStat(child.pid);
  const r = await runHook(PRE, { port: am.port, env: { CLAUDE_PID: String(child.pid) } });
  assert.equal(r.code, 0);
  assert.equal(am.seen.length, 1);
  assert.equal(am.seen[0].event, 'acquire');
});

test('a Claude process whose command name holds a space and a parenthesis still posts', async (t) => {
  const am = await fixture(t);
  const child = startSleeper(t, 'a b) c');
  await waitStat(child.pid);
  const r = await runHook(PRE, { port: am.port, env: { CLAUDE_PID: String(child.pid) } });
  assert.equal(r.code, 0);
  assert.equal(am.seen.length, 1);
});

test('a grandchild of the pane root (a claude under a tool shell) posts nothing', async (t) => {
  const am = await fixture(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-hook-gc-'));
  fs.symlinkSync(which('sleep'), path.join(dir, 'grand'));
  const shell = spawn('/bin/sh', ['-c', `${path.join(dir, 'grand')} 30 & echo $!; wait`], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { shell.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  const grandPid = await new Promise((r) => shell.stdout.once('data', (c) => r(String(c).trim())));
  t.after(() => { try { process.kill(Number(grandPid), 'SIGKILL'); } catch { /* already gone */ } });
  const r = await runHook(PRE, { port: am.port, env: { CLAUDE_PID: grandPid } });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(am.seen.length, 0);
});

test('every way the hook turns itself off exits 0, allows, and writes one stderr line', async (t) => {
  const am = await fixture(t);
  const only = (...bins) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-hook-path-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const b of bins) fs.symlinkSync(which(b), path.join(dir, b));
    return dir;
  };
  const cases = [
    ['jq missing', PRE, { path: only('curl', 'cat') }, /jq/],
    ['curl missing', PRE, { path: only('jq', 'cat') }, /curl/],
    ['no tool_use_id', { hook_event_name: 'PreToolUse', tool_name: 'Agent' }, {}, /tool_use_id/],
    ['stat unreadable', PRE, { env: { CLAUDE_PID: '999999' } }, /\/proc/],
  ];
  for (const [name, payload, opts, pattern] of cases) {
    const r = await runHook(payload, { port: am.port, ...opts });
    assert.equal(r.code, 0, name);
    assert.equal(r.stdout, '', name);
    assert.equal(r.stderr.trim().split('\n').length, 1, `${name}: ${r.stderr}`);
    assert.match(r.stderr, pattern, name);
  }
  assert.equal(am.seen.length, 0);
});

test('a server that accepts the connection and never answers: allow within about 4 s, one stderr line', async (t) => {
  const port = await freePort();
  const sockets = new Set();
  const server = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  const started = Date.now();
  const r = await runHook(PRE, { port });
  const took = Date.now() - started;
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.ok(took >= 2900 && took < 4900, `took ${took} ms: 3 s acquire plus 1 s unguarded post`);
});

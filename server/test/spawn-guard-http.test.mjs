// POST /api/agents/:id/spawn-guard through the real server (temp data dir).
// Run with: node test/spawn-guard-http.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { nativeFetch as fetch } from './native-client.mjs';
import { freePort } from './free-port.mjs';
import { cleanCliPath } from './clean-cli-path.mjs';

const { SPACE_ID, AM_DISTRIBUTE_SKILLS, AM_ALLOW_MISSING_ORIGIN, ...BASE_ENV } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A fake `claude` that only reports its launch id (AM_RUN_ID), so the test can post as its hook.
function fakeClaudeDir(root, home) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = --version ] && { echo 0.0.0; exit 0; } # the server asks each CLI for its version at start\nprintf '%s' "$AM_RUN_ID" > "${root}/run-$AM_ID"\nexec sleep 600\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.profile'), `export PATH="${bin}:$PATH"\n`);
  return bin;
}

async function boot(t, { withClaude = false, amConfig = null, blockConfigDir = false, noJq = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-sg-http-'));
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(dataDir, 'state'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  if (amConfig) fs.writeFileSync(path.join(dataDir, 'am-config.json'), JSON.stringify(amConfig));
  // A config directory under a regular file cannot be created: the hook install fails.
  if (blockConfigDir) fs.writeFileSync(path.join(root, 'blocker'), 'x');
  const claudeConfigDir = blockConfigDir ? path.join(root, 'blocker', '.claude') : path.join(home, '.claude');
  const port = await freePort();
  const bin = withClaude ? fakeClaudeDir(root, home) : null;
  const basePath = cleanCliPath(root, BASE_ENV.PATH, noJq ? ['jq'] : []); // no real agent CLI; `noJq` also hides jq
  const server = spawn(process.execPath, ['src/index.js'], {
    env: { ...BASE_ENV, PATH: bin ? `${bin}:${basePath}` : basePath, PORT: String(port), BIND_HOST: '127.0.0.1', DATA_DIR: dataDir, HOME: home, CLAUDE_CONFIG_DIR: claudeConfigDir, AM_BASHRC: '/nonexistent', AM_LIVE_HOME: home }, // not the operator's home: the disk check runs `du` over it
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});
  t.after(async () => {
    server.kill('SIGTERM');
    await Promise.race([new Promise((r) => server.once('exit', r)), sleep(3000)]);
    if (server.exitCode === null && !server.signalCode) { server.kill('SIGKILL'); await Promise.race([new Promise((r) => server.once('exit', r)), sleep(5000)]); } // bounded: a child that never reports its exit must not hang the teardown
    let why = '';
    for (let i = 0; i < 5 && fs.existsSync(root); i++) { try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { why = ` (${e.code || e.message})`; await sleep(100); } }
    assert.equal(fs.existsSync(root), false, `the test folder ${root} is left behind${why}`);
  });
  const api = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    if (await fetch(`${api}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await sleep(250);
  }
  // nativeFetch adds X-AM-Request itself; a call that must lack it uses the plain fetch.
  const call = async (route, { method = 'POST', body, headers = {}, plain = false } = {}) => {
    const r = await (plain ? globalThis.fetch : fetch)(`${api}${route}`, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const marker = { 'x-am-request': '1' };
  const operator = { ...marker, 'x-am-origin': 'operator' };
  if (withClaude) { // a prompt starts the pane; its launch id is written by the fake claude
    const id = (await call('/api/sessions', { body: { cli: 'claude', name: 'guard', prompt: 'hello' }, headers: operator })).body.id;
    const file = path.join(root, `run-${id}`);
    for (let i = 0; i < 100 && !(fs.existsSync(file) && fs.readFileSync(file, 'utf8')); i++) await sleep(100);
    return { call, marker, id, runId: fs.readFileSync(file, 'utf8') };
  }
  const id = (await call('/api/sessions', { body: { cli: 'files', path: '.', name: 'guard' }, headers: operator })).body.id;
  return { call, marker, id };
}
const acquire = { event: 'acquire', key: 'toolu_1', runId: 'run-x' };

test('a request without X-AM-Request is refused with 403', async (t) => {
  const env = await boot(t);
  const r = await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: acquire, plain: true });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'request-not-allowed');
});

test('a request without from is refused with 400 and one whose from is not the agent with 403, on a server started without AM_ALLOW_MISSING_ORIGIN', async (t) => {
  const env = await boot(t);
  const missing = await env.call(`/api/agents/${env.id}/spawn-guard`, { body: acquire, headers: env.marker });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'origin-required');
  const wrong = await env.call(`/api/agents/${env.id}/spawn-guard?from=operator`, { body: acquire, headers: env.marker });
  assert.equal(wrong.status, 403);
});

test('a run id that is not the pane\'s current launch answers allow without counting, and a bad body is refused with 400', async (t) => {
  const env = await boot(t);
  const route = `/api/agents/${env.id}/spawn-guard?from=${env.id}`;
  const stale = await env.call(route, { body: acquire, headers: env.marker });
  assert.equal(stale.status, 200, JSON.stringify(stale.body));
  assert.equal(stale.body.decision, 'allow');
  assert.equal(stale.body.counted, false);
  assert.equal(stale.body.limit, 3);
  const bad = await env.call(route, { body: { event: 'nope', runId: 'x' }, headers: env.marker });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'invalid-input');
  assert.match(JSON.stringify(bad.body), /event/);
  const noKey = await env.call(route, { body: { event: 'start', runId: 'x' }, headers: env.marker });
  assert.equal(noKey.status, 400);
  assert.match(JSON.stringify(noKey.body), /key/);
});

test('the exact bodies the hook sends are accepted: three acquires are allowed and the fourth is denied', async (t) => {
  const env = await boot(t, { withClaude: true });
  const route = `/api/agents/${env.id}/spawn-guard?from=${env.id}`;
  const send = (body) => env.call(route, { body: { runId: env.runId, ...body }, headers: env.marker });
  for (const key of ['toolu_1', 'toolu_2', 'toolu_3']) {
    const r = await send({ event: 'acquire', key, parentKey: null });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.decision, r.body.counted], ['allow', true]);
  }
  const fourth = await send({ event: 'acquire', key: 'toolu_4', parentKey: null });
  assert.equal(fourth.status, 200, JSON.stringify(fourth.body));
  assert.deepEqual([fourth.body.decision, fourth.body.counted, fourth.body.alive, fourth.body.limit], ['deny', false, 3, 3]);
  assert.match(fourth.body.reason, /3 subagents are alive/);
  const seenBy = async () => (await env.call(`/api/agents/${env.id}`, { method: 'GET' })).body.resources.subagents;
  const step = async (body) => {
    const r = await send(body);
    assert.equal(r.status, 200, `${body.event}: ${JSON.stringify(r.body)}`);
    return seenBy();
  };
  assert.deepEqual(await seenBy(), { alive: 3, total: 0, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'settled', key: 'toolu_1' }), { alive: 2, total: 0, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'acquire', key: 'toolu_5', parentKey: 'a1b2' }), { alive: 3, total: 0, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'settled', key: 'toolu_5' }), { alive: 2, total: 0, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'start', key: 'a1' }), { alive: 2, total: 1, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'stop', key: 'a1' }), { alive: 1, total: 1, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'reconcile', aliveKeys: [] }), { alive: 1, total: 1, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'reconcile', aliveKeys: ['a2', 'a3'] }), { alive: 3, total: 3, limit: 3, unguardedAllows: 0 });
  assert.deepEqual(await step({ event: 'unguarded', key: 'toolu_9' }), { alive: 3, total: 3, limit: 3, unguardedAllows: 1 });
});

test('a stored maxLiveSubagents reaches the runner decision at boot: limit 1, the second acquire is denied', async (t) => {
  const env = await boot(t, { withClaude: true, amConfig: { resourceGuard: { maxLiveSubagents: 1 } } });
  const route = `/api/agents/${env.id}/spawn-guard?from=${env.id}`;
  const send = (key) => env.call(route, { body: { runId: env.runId, event: 'acquire', key, parentKey: null }, headers: env.marker });
  const first = await send('toolu_1');
  assert.deepEqual([first.body.decision, first.body.limit], ['allow', 1], JSON.stringify(first.body));
  const second = await send('toolu_2');
  assert.deepEqual([second.body.decision, second.body.limit], ['deny', 1], JSON.stringify(second.body));
});

test('a hook that could not be installed shows as hook-not-installed in the agent DTO, and an acquire is answered with allow', async (t) => {
  const env = await boot(t, { withClaude: true, blockConfigDir: true });
  const row = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.deepEqual(row.body.resources.subagents, { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-not-installed' });
  const r = await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { runId: env.runId, event: 'acquire', key: 'toolu_1' }, headers: env.marker });
  assert.equal(r.body.decision, 'allow');
});

test('a pane launched while jq is missing from the server PATH shows hook-tools-missing with null figures, and an acquire is answered with allow', async (t) => {
  const env = await boot(t, { withClaude: true, noJq: true });
  const row = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.deepEqual(row.body.resources.subagents, { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-tools-missing' });
  const r = await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { runId: env.runId, event: 'acquire', key: 'toolu_1' }, headers: env.marker });
  assert.equal(r.body.decision, 'allow');
});

// Review R12-C1: every body the Vibe hook sends (server/test/vibe-spawn-guard-hook.test.mjs asserts these
// exact shapes) must pass the route's validator. A stale run id keeps the answer at "allow, not counted".
test('the bodies the Vibe hook sends are accepted by the route, hello included', async (t) => {
  const env = await boot(t);
  const root = 'e58f9919-568f-0f97-9b1b-bd2d2ca57707';
  const child = 'child-b9cf20b9837302e2e6c2caa2';
  const call = 'typescript:7:lSo50OW1S:0:tool:0';
  const bodies = [
    { event: 'hello', runId: 'run-1', key: root },
    { event: 'acquire', runId: 'run-1', key: call, parentKey: null },
    { event: 'unguarded', runId: 'run-1', key: call },
    { event: 'start', runId: 'run-1', key: child },
    { event: 'seen', runId: 'run-1', key: child },
    { event: 'stop', runId: 'run-1', key: child },
  ];
  for (const body of bodies) {
    const r = await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body, headers: env.marker });
    assert.equal(r.status, 200, `${body.event}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.decision, 'allow');
  }
  const bad = await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { event: 'bye', runId: 'run-1', key: root }, headers: env.marker });
  assert.equal(bad.status, 400);
});

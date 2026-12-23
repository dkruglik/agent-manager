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

const { SPACE_ID, AM_DISTRIBUTE_SKILLS, AM_ALLOW_MISSING_ORIGIN, ...BASE_ENV } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-sg-http-'));
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(dataDir, 'state'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const port = await freePort();
  const server = spawn('node', ['src/index.js'], {
    env: { ...BASE_ENV, PORT: String(port), DATA_DIR: dataDir, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), AM_BASHRC: '/nonexistent' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});
  t.after(async () => {
    server.kill('SIGTERM');
    await Promise.race([new Promise((r) => server.once('exit', r)), sleep(3000)]);
    for (let i = 0; i < 5; i++) { try { fs.rmSync(root, { recursive: true, force: true }); break; } catch { await sleep(100); } }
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
  const id = (await call('/api/sessions', { body: { cli: 'files', path: '.', name: 'guard' }, headers: { ...marker, 'x-am-origin': 'operator' } })).body.id;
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
  const noKey = await env.call(route, { body: { event: 'start', runId: 'x' }, headers: env.marker });
  assert.equal(noKey.status, 400);
});

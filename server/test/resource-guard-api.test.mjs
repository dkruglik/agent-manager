// Resource guard settings through the real server: /api/config and the override route.
// Run with: node test/resource-guard-api.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { nativeFetch as fetch } from './native-client.mjs';
import { freePort } from './free-port.mjs';

const { SPACE_ID, AM_DISTRIBUTE_SKILLS, ...BASE_ENV } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIB = 1024 ** 3;

// `root` boots a second server on a data folder an earlier boot left (the earlier boot owns the cleanup).
async function boot(t, existingRoot) {
  const root = existingRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'am-rg-api-'));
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
    if (existingRoot) return;
    for (let i = 0; i < 5; i++) { try { fs.rmSync(root, { recursive: true, force: true }); break; } catch { await sleep(100); } }
  });
  const api = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    if (await fetch(`${api}/api/health`).then((r) => r.ok).catch(() => false)) break;
    await sleep(250);
  }
  const call = async (route, method = 'GET', body) => {
    const r = await fetch(`${api}${route}`, {
      method, headers: { 'content-type': 'application/json', 'x-am-origin': 'operator', 'x-am-request': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const config = () => call('/api/config');
  const save = async (extra, base) => {
    const cur = await config();
    return call(`/api/config?base=${encodeURIComponent(base ?? cur.body.rev ?? '')}`, 'PUT', extra);
  };
  const newAgent = async () => (await call('/api/sessions', 'POST', { cli: 'files', path: '.', name: 'guard' })).body.id;
  return { root, dataDir, call, config, save, newAgent };
}
const stored = (env) => JSON.parse(fs.readFileSync(path.join(env.dataDir, 'am-config.json'), 'utf8'));

test('PUT /api/config with an invalid resourceGuard answers 400 and stores nothing', async (t) => {
  const env = await boot(t);
  const before = await env.config();
  assert.equal(before.body.resourceGuard.maxLiveSubagents, 3);
  for (const bad of [{ memorySoftBytes: 2 * GIB, memoryHardBytes: GIB }, { memoryHardBytes: 3 * GIB, memoryTotalBytes: 2 * GIB }, { maxLiveSubagents: 0 }, 'x']) {
    const r = await env.save({ resourceGuard: bad });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'invalid-input');
    assert.match(r.body.error, /resourceGuard|memory|maxLive/);
  }
  assert.equal(fs.existsSync(path.join(env.dataDir, 'am-config.json')), false);
  assert.deepEqual((await env.config()).body.resourceGuard, before.body.resourceGuard);
});

test('a settings save round-trips resourceGuard', async (t) => {
  const env = await boot(t);
  const r = await env.save({ resourceGuard: { maxLiveSubagents: 5, enabled: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuard.maxLiveSubagents, 5);
  assert.equal(r.body.resourceGuard.enabled, false);
  const got = (await env.config()).body.resourceGuard;
  assert.equal(got.maxLiveSubagents, 5);
  assert.equal(got.memoryHardBytes, 2684354560);
  assert.equal(stored(env).resourceGuard.maxLiveSubagents, 5);
});

test('a settings save that omits resourceGuard keeps the stored value', async (t) => {
  const env = await boot(t);
  assert.equal((await env.save({ resourceGuard: { maxLiveSubagents: 5 } })).status, 200);
  const r = await env.save({ archive: { after: 'week' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuard.maxLiveSubagents, 5);
  assert.equal(stored(env).resourceGuard.maxLiveSubagents, 5);
  assert.equal((await env.config()).body.archive.after, 'week');
});

test('two settings saves on the same base revision: the second is refused and resourceGuard is the first one\'s', async (t) => {
  const env = await boot(t);
  assert.equal((await env.save({ resourceGuard: { maxLiveSubagents: 2 } })).status, 200);
  const base = (await env.config()).body.rev;
  const first = await env.save({ resourceGuard: { maxLiveSubagents: 6 } }, base);
  assert.equal(first.status, 200);
  const second = await env.save({ resourceGuard: { maxLiveSubagents: 9 } }, base);
  assert.equal(second.status, 409);
  assert.equal((await env.config()).body.resourceGuard.maxLiveSubagents, 6);
});

test('the override route stores a valid override, refuses an invalid one with 400, and null clears it', async (t) => {
  const env = await boot(t);
  const id = await env.newAgent();
  const route = `/api/agents/${id}/resource-guard?from=operator`;
  const ok = await env.call(route, 'PUT', { maxLiveSubagents: 1 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.resourceGuard, { maxLiveSubagents: 1 });
  assert.equal(ok.body.effective.maxLiveSubagents, 1);
  for (const bad of [{ maxLiveSubagents: 0 }, { maxLiveSubagents: 'a' }, { memorySoftBytes: 1 }, { memoryHardBytes: 1 * GIB }, [], 5]) {
    const r = await env.call(route, 'PUT', bad);
    assert.equal(r.status, 400, JSON.stringify([bad, r.body]));
    assert.equal(r.body.code, 'invalid-input');
    assert.match(r.body.error, /maxLiveSubagents|memorySoftBytes|memoryHardBytes|object/);
  }
  const sessions = fs.readFileSync(path.join(env.dataDir, 'sessions.json'), 'utf8');
  assert.match(sessions, /"maxLiveSubagents": ?1/);
  const cleared = await env.call(route, 'PUT', null);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.resourceGuard, null);
  assert.equal(cleared.body.effective.maxLiveSubagents, 3);
});

test('the override route answers 404 for an unknown agent', async (t) => {
  const env = await boot(t);
  const r = await env.call('/api/agents/nope/resource-guard?from=operator', 'PUT', { maxLiveSubagents: 1 });
  assert.equal(r.status, 404);
});

test('an override hard limit above the instance total, or a soft limit above the instance hard limit, is refused with 400', async (t) => {
  const env = await boot(t);
  const id = await env.newAgent();
  const route = `/api/agents/${id}/resource-guard?from=operator`;
  const hard = await env.call(route, 'PUT', { memorySoftBytes: 2 * GIB, memoryHardBytes: 5 * GIB });
  assert.equal(hard.status, 400);
  assert.match(hard.body.error, /memoryHardBytes/);
  const soft = await env.call(route, 'PUT', { memorySoftBytes: 3 * GIB });
  assert.equal(soft.status, 400);
  assert.match(soft.body.error, /memoryHardBytes/);
});

test('an instance change that makes a stored override invalid is accepted, and that session uses the instance values', async (t) => {
  const env = await boot(t);
  const id = await env.newAgent();
  const route = `/api/agents/${id}/resource-guard?from=operator`;
  assert.equal((await env.call(route, 'PUT', { maxLiveSubagents: 2, memoryHardBytes: 2 * GIB })).status, 200);
  const r = await env.save({ resourceGuard: { memorySoftBytes: Math.round(2.2 * GIB), memoryHardBytes: Math.round(2.6 * GIB) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // the same override body, stored earlier, now resolves to the instance memory keys
  const again = await env.call(route, 'PUT', { maxLiveSubagents: 2 });
  assert.equal(again.body.effective.memoryHardBytes, Math.round(2.6 * GIB));
  const sessions = fs.readFileSync(path.join(env.dataDir, 'sessions.json'), 'utf8');
  assert.match(sessions, /"maxLiveSubagents": ?2/);
});

test('the agent list and one agent report resources through the real routes', async (t) => {
  const env = await boot(t);
  const id = await env.newAgent();
  const list = await env.call('/api/agents');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(Object.keys(list.body.resourceGuard).sort(), ['state', 'totalBytes', 'totalRssBytes']);
  assert.equal(list.body.resourceGuard.state, 'ok');
  const row = list.body.agents.find((a) => a.id === id);
  // a files pane: not an agent CLI, so nothing is counted and nothing is sampled
  assert.deepEqual(row.resources.subagents, { alive: null, total: null, limit: null, unguardedAllows: null });
  assert.equal(row.resources.memory, null);
  const one = await env.call(`/api/agents/${id}`);
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.deepEqual(one.body.resources, row.resources);
});

test('an unreadable am-config.json keeps the guard values the operator saved', async (t) => {
  const env = await boot(t);
  const id = await env.newAgent();
  assert.equal((await env.save({ resourceGuard: { enabled: false, maxLiveSubagents: 5 } })).status, 200);
  fs.writeFileSync(path.join(env.dataDir, 'am-config.json'), '{ not json');
  const route = `/api/agents/${id}/resource-guard?from=operator`;
  const r = await env.call(route, 'PUT', null);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.effective.maxLiveSubagents, 5);
  assert.equal(r.body.effective.enabled, false);
  const one = await env.call(`/api/agents/${id}`);
  assert.equal(one.status, 200);
});

test('a restarted server runs with the stored guard values on its first request', async (t) => {
  const first = await boot(t);
  assert.equal((await first.save({ resourceGuard: { maxLiveSubagents: 5 } })).status, 200);
  const id = await first.newAgent();
  const second = await boot(t, first.root); // same data folder; the first server keeps running but is not asked
  const r = await second.call(`/api/agents/${id}/resource-guard?from=operator`, 'PUT', null);
  assert.equal(r.body.effective.maxLiveSubagents, 5);
});

test('PUT /api/config refuses an unknown resourceGuard key and a null resourceGuard', async (t) => {
  const env = await boot(t);
  const typo = await env.save({ resourceGuard: { maxLiveSubagent: 1 } });
  assert.equal(typo.status, 400, JSON.stringify(typo.body));
  assert.match(typo.body.error, /maxLiveSubagent/);
  const nul = await env.save({ resourceGuard: null });
  assert.equal(nul.status, 400, JSON.stringify(nul.body));
  assert.equal(fs.existsSync(path.join(env.dataDir, 'am-config.json')), false);
});

test('a partial resourceGuard is completed from the stored value, not the defaults', async (t) => {
  const env = await boot(t);
  assert.equal((await env.save({ resourceGuard: { memorySoftBytes: 3 * GIB, memoryHardBytes: 4 * GIB, memoryTotalBytes: 6 * GIB } })).status, 200);
  // against the default soft limit (1.5 GiB) 2 GiB would pass; against the stored 3 GiB it must not
  const bad = await env.save({ resourceGuard: { memoryHardBytes: 2 * GIB } });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.match(bad.body.error, /memoryHardBytes/);
  const ok = await env.save({ resourceGuard: { maxLiveSubagents: 4 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.resourceGuard.memorySoftBytes, 3 * GIB);
  assert.equal(stored(env).resourceGuard.memorySoftBytes, 3 * GIB);
  assert.equal(stored(env).resourceGuard.maxLiveSubagents, 4);
});

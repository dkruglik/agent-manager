// A delegation whose target is gone stays readable and cancellable by its parent (REQ-3), through a real server.
// Run with: node test/delegation-target-gone-http.test.mjs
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

const serverDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-target-gone-'));
  const home = path.join(root, 'home'), publicDir = path.join(root, 'public'), data = path.join(root, 'data');
  for (const d of [home, publicDir, data]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<html>fixture</html>');
  const srv = net.createServer(); srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  const port = srv.address().port; await new Promise((r) => srv.close(r));
  const api = `http://127.0.0.1:${port}`;
  let child;
  const boot = async () => {
    child = spawn(process.execPath, ['src/index.js'], { cwd: serverDir, stdio: 'ignore', env: {
      PATH: process.env.PATH, HOME: home, DATA_DIR: data, PORT: String(port), PUBLIC_DIR: publicDir, AM_BASHRC: '/nonexistent',
      CODEX_HOME: path.join(home, 'codex'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'share'),
      AM_REPIN_DIR: path.join(root, 'repin'), AM_INPUT_REQUIRED_DIR: path.join(root, 'input-required'),
      AM_ALLOW_MISSING_ORIGIN: '1', AM_TEST_REPAINT_CMD: 'bash --noprofile --norc -i' } });
    for (let i = 0; i < 300; i++) {
      try { if ((await fetch(`${api}/api/health`)).ok) return; } catch {}
      if (child.exitCode !== null) throw new Error('the server exited');
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the server did not start');
  };
  const halt = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'close'); child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000); await closed; clearTimeout(timer);
  };
  t.after(async () => { await halt(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const call = async (method, url, body) => {
    const r = await fetch(api + url, { method, headers: { 'x-am-request': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { data, boot, halt, call };
}

test('the parent reads and cancels a job whose target was archived; a replaced parent still gets delegation-stale', async (t) => {
  const f = await fixture(t);
  await f.boot();
  const mk = async (name) => (await f.call('POST', '/api/sessions', { cli: 'test-repaint', name, path: '.' })).body;
  const parent = await mk('parent'), target = await mk('target');
  assert.equal((await f.call('POST', `/api/sessions/${target.id}/archive`)).status, 200);
  await f.halt();

  const saved = JSON.parse(fs.readFileSync(path.join(f.data, 'sessions.json'), 'utf8'));
  const identity = (id, over = {}) => { const s = saved.find((x) => x.id === id); return JSON.stringify({ id, sessionUuid: s.sessionUuid, name: s.name, cli: s.cli, threadId: null, binding: null, ...over }); };
  const now = Date.now();
  // The callback waits for its retry time, so nothing is typed while the routes are read.
  const job = (parentIdentity) => ({ version: 1, id: randomUUID(), key: 'k', callbackId: randomUUID(), parentId: parent.id, targetId: target.id, parentIdentity,
    targetIdentity: identity(target.id), cli: 'test-repaint', tier: 'state', state: 'ready', targetGone: true, callbackRetryAt: now + 3600000,
    createdAt: now, expiresAt: now + 86400000, evidence: { outcome: 'uncertain', reason: 'target-gone', outcomeAt: now } });
  const gone = job(identity(parent.id)), stale = job(identity(parent.id, { cli: 'claude' }));
  const dir = path.join(f.data, 'delegations'); fs.mkdirSync(dir, { recursive: true });
  for (const j of [gone, stale]) fs.writeFileSync(path.join(dir, `${j.id}.json`), JSON.stringify(j));
  await f.boot();

  const read = await f.call('GET', `/api/delegations/${gone.id}?from=${parent.id}`);
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.deepEqual([read.body.outcome, read.body.outcomeReason], ['uncertain', 'target-gone']);
  const cancelled = await f.call('POST', `/api/delegations/${gone.id}/cancel?from=${parent.id}`);
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.state, 'cancelled');

  for (const [method, url] of [['GET', `/api/delegations/${stale.id}`], ['POST', `/api/delegations/${stale.id}/cancel`]]) {
    const r = await f.call(method, `${url}?from=${parent.id}`);
    assert.deepEqual([r.status, r.body.code], [409, 'delegation-stale']);
  }
});

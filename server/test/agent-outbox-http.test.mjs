// The prompt outbox through a real server (plan it-3-outbox: REQ-11, REQ-14, REQ-25).
// Run with: node test/agent-outbox-http.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`  ok  ${what}`); } catch (e) {
    failed++; console.log(`  FAIL ${what}\n       ${String(e.message).split('\n').slice(0, 4).join(' / ')}`);
  }
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-outbox-http-'));
const DATA_DIR = path.join(root, 'data'); fs.mkdirSync(DATA_DIR, { recursive: true });
const PUBLIC_DIR = path.join(root, 'public'); fs.mkdirSync(PUBLIC_DIR);
fs.writeFileSync(path.join(PUBLIC_DIR, 'index.html'), '<html>fixture</html>');
const OUTBOX = path.join(DATA_DIR, 'agent-outbox'), DELEGATIONS = path.join(DATA_DIR, 'delegations');
const OUT = path.join(root, 'ran.txt'); fs.writeFileSync(OUT, '');
const ran = () => fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean);

const freePort = () => new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(String(port))); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch {} await sleep(200); }
  return false;
};
const PORT = await freePort();
const API = `http://127.0.0.1:${PORT}`;
const { SPACE_ID, AM_DISTRIBUTE_SKILLS, ...BASE } = process.env;
let backend; let logs = '';
const boot = async () => {
  logs = '';
  backend = spawn('node', ['src/index.js'], {
    cwd: path.join(HERE, '..'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...BASE, PORT, DATA_DIR, PUBLIC_DIR, AM_BASHRC: '/nonexistent', SPACE_HOST: '',
      AM_ALLOW_MISSING_ORIGIN: '1', AM_TEST_REPAINT_CMD: 'bash --noprofile --norc -i' },
  });
  backend.stdout.on('data', (d) => { logs += d; });
  backend.stderr.on('data', (d) => { logs += d; });
  if (!await until(() => fetch(`${API}/api/health`).then((r) => r.ok), 60_000)) throw new Error(`server did not start:\n${logs.slice(-1200)}`);
};
const stopBackend = async () => { backend.kill('SIGTERM'); await sleep(1200); try { backend.kill('SIGKILL'); } catch {} };
const hdr = { 'content-type': 'application/json', 'x-am-request': '1' };
const post = (p, body, extra = {}) => fetch(API + p, { method: 'POST', headers: { ...hdr, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = (p) => fetch(API + p);
const audit = () => fs.readFileSync(path.join(DATA_DIR, 'operations.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const mk = (name) => post('/api/sessions', { cli: 'test-repaint', name, path: '.' }).then((r) => r.json());
const runs = (marker) => `echo ${marker} >> ${OUT}`;

try {
  await boot();
  await post('/api/welcome/seen');
  const parent = await mk('parent'), target = await mk('target'), peer = await mk('peer');
  const prompt = (id, body, extra) => post(`/api/agents/${id}/prompt?from=${parent.id}`, body, extra);

  console.log('\n# the resolved requestId is validated before any use (REQ-11)');
  const files = () => (fs.existsSync(OUTBOX) ? fs.readdirSync(OUTBOX) : []);
  await check('a non-uuid requestId in the body is 400 and writes nothing', async () => {
    const r = await prompt(target.id, { text: runs('BAD1'), requestId: '../../etc/passwd' });
    assert.equal(r.status, 400); assert.equal((await r.json()).code, 'invalid-input');
    assert.deepEqual(files(), []);
  });
  await check('a non-uuid X-AM-Message-Id header is 400 and writes nothing', async () => {
    const r = await fetch(`${API}/api/agents/${target.id}/prompt?from=${parent.id}`, { method: 'POST',
      headers: { 'content-type': 'text/plain', 'x-am-request': '1', 'x-am-message-id': '../escape' }, body: runs('BAD2') });
    assert.equal(r.status, 400);
    assert.deepEqual(files(), []);
    assert.deepEqual(ran(), []);
  });

  console.log('\n# a prompt with a requestId (REQ-14)');
  const id = randomUUID();
  await check('is delivered through the outbox and the row is readable by the parent', async () => {
    const r = await prompt(target.id, { text: runs('QUEUED'), requestId: id });
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.equal(body.delivery.state, 'delivered');
    assert.equal(fs.existsSync(path.join(OUTBOX, id + '.json')), true);
    const typed = await until(async () => (await (await get(`/api/agents/${target.id}/tail?from=${parent.id}&lines=40`)).text()).includes('QUEUED'), 15000);
    assert.equal(typed, true, 'the prompt never reached the pane');
    const row = await (await get(`/api/outbox/${id}?from=${parent.id}`)).json();
    assert.equal(row.state, 'delivered'); assert.equal(row.attempts, 1);
    assert.equal(JSON.stringify(row).includes('QUEUED'), false, 'the row view carries no prompt text');
  });
  await check('a repeated POST of the same id is answered and not typed again', async () => {
    const r = await prompt(target.id, { text: runs('QUEUED'), requestId: id });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).delivery.state, 'delivered');
    await sleep(800);
    assert.equal((await (await get(`/api/outbox/${id}?from=${parent.id}`)).json()).attempts, 1);
  });
  await check('the same id with other text is 409', async () => {
    assert.equal((await prompt(target.id, { text: runs('OTHER'), requestId: id })).status, 409);
  });
  await check('a stranger reads 404 and cancel is a parent-scoped audited POST', async () => {
    assert.equal((await get(`/api/outbox/${id}?from=${target.id}`)).status, 404);
    const c = await post(`/api/outbox/${id}/cancel?from=${parent.id}`);
    assert.equal(c.status, 200); assert.equal((await c.json()).state, 'delivered');
    await sleep(300);
    const rows = audit();
    const promptRow = rows.find((r) => String(r.path).endsWith('/prompt') && r.status === 200 && JSON.stringify(r.request).includes(id));
    assert.ok(promptRow, 'no audit row for the prompt');
    const cancelRow = rows.find((r) => String(r.path) === `/api/outbox/${id}/cancel`);
    assert.ok(cancelRow, 'no audit row for the cancel');
    assert.equal(cancelRow.target?.id, target.id, 'the cancel is audited against the row\'s target pane');
    assert.equal(rows.some((r) => r.method === 'GET' && String(r.path).startsWith('/api/outbox')), false, 'reads are not audited');
  });
  await check('a prompt without a requestId keeps today\'s shape: no row, no delivery', async () => {
    const before = files().length;
    const r = await prompt(target.id, { text: runs('PLAIN') });
    const body = await r.json();
    assert.equal(r.status, 200); assert.equal('delivery' in body, false);
    assert.equal(files().length, before);
  });
  await stopBackend();

  console.log('\n# a corrupt agent-outbox file takes down only the outbox (REQ-25)');
  fs.mkdirSync(OUTBOX, { recursive: true });
  const bad = path.join(OUTBOX, randomUUID() + '.json'); fs.writeFileSync(bad, '{garbage');
  await boot();
  await check('/api/outbox and a prompt with a requestId answer 503', async () => {
    const g = await get(`/api/outbox/${randomUUID()}?from=${parent.id}`);
    assert.equal(g.status, 503); // 5xx bodies carry the generic envelope code
    const p = await prompt(target.id, { text: runs('NOPE'), requestId: randomUUID() });
    assert.equal(p.status, 503);
  });
  await check('prompts without a requestId and the delegation store are unaffected', async () => {
    const p = await prompt(target.id, { text: runs('NOID') });
    assert.equal(p.status, 200);
    const d = await get(`/api/delegations/${randomUUID()}?from=${parent.id}`);
    assert.equal(d.status, 404, 'delegations should be running (404 not-found, not 503)');
  });
  await stopBackend();

  console.log('\n# a corrupt delegation file is quarantined and both stores run (REQ-5)');
  fs.rmSync(bad);
  fs.mkdirSync(DELEGATIONS, { recursive: true });
  const badJob = path.join(DELEGATIONS, randomUUID() + '.json'); fs.writeFileSync(badJob, '{garbage');
  await boot();
  await check('the delegation routes work, the file is quarantined and a prompt with a requestId is still queued and delivered', async () => {
    const d = await get(`/api/delegations/${randomUUID()}?from=${parent.id}`);
    assert.equal(d.status, 404, 'delegations should be running (404 not-found, not 503)');
    assert.equal(fs.readFileSync(badJob, 'utf8'), '{garbage');
    const o = await get(`/api/outbox/${randomUUID()}?from=${parent.id}`);
    assert.equal(o.status, 404);
    const p = await prompt(target.id, { text: runs('STILLOK'), requestId: randomUUID() });
    assert.equal(p.status, 200, JSON.stringify(await p.json().catch(() => ({}))));
  });
  await stopBackend();

  console.log('\n# the parent of a queued prompt blocked on a busy line may call the clear route (REQ-4)');
  fs.rmSync(DELEGATIONS, { recursive: true, force: true });
  const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'sessions.json'), 'utf8'));
  const identity = (sid) => { const x = saved.find((r) => r.id === sid); return JSON.stringify({ id: sid, sessionUuid: x.sessionUuid, name: x.name, cli: x.cli, threadId: null, binding: null }); };
  const rowId = randomUUID(), now = Date.now();
  fs.writeFileSync(path.join(OUTBOX, rowId + '.json'), JSON.stringify({ version: 1, id: rowId, key: 'k', parentId: parent.id, targetId: target.id,
    parentIdentity: identity(parent.id), targetIdentity: identity(target.id), parentCli: 'test-repaint', targetCli: 'test-repaint', text: 'queued text',
    state: 'pending', reason: 'input-line-busy', attempts: 1, lastAttemptAt: now, nextAttemptAt: now + 3600000, createdAt: now, expiresAt: now + 3600000, answered: true }));
  await boot();
  const clear = (from) => post(`/api/agents/${target.id}/input-line?from=${from}`, { action: 'clear' });
  await check('the parent of that row is not refused (403) and a non-parent is', async () => {
    const asParent = await clear(parent.id);
    // Past the permission gate: the route went on to the pane, which is not running after this restart, so the clear itself is refused 409 input-not-ready.
    const body = await asParent.json().catch(() => ({}));
    assert.equal(asParent.status, 409, `the row's parent was not accepted: ${asParent.status} ${JSON.stringify(body)}`);
    assert.equal(body.code, 'input-not-ready');
    assert.equal((await clear(peer.id)).status, 403);
  });
  await check('once the row is cancelled the parent is refused again', async () => {
    assert.equal((await post(`/api/outbox/${rowId}/cancel?from=${parent.id}`)).status, 200);
    assert.equal((await clear(parent.id)).status, 403);
  });
} finally {
  await stopBackend();
  fs.rmSync(root, { recursive: true, force: true });
}
if (failed) { console.log(`\nagent-outbox-http: ${failed} failed`); process.exit(1); }
console.log('\nagent-outbox-http: the outbox answers over HTTP and fails independently');

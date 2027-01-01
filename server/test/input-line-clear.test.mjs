// `clear`: the one remediation for a wedged input line (REQ-1..REQ-5).
//
// A prompt refused with `input-line-busy` stays refused until someone empties
// the line, and nothing but the operator at the terminal could. This drives the
// route through a real server and two kinds of pane:
//   - a real interactive bash, where the line is judged against the picture
//     taken when it was last empty;
//   - a small fake TUI that draws a ruled composer (Claude Code's shape), whose
//     reaction to Ctrl+U is set by a mode file: clear it all, ignore it, or
//     take one line per press.
// What reaches the pane is read from the fake's own log of the bytes it
// received, so "nothing was written" is a fact about the pane, not the reply.
//
// Run with:  node test/input-line-clear.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as runner from '../src/runner.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`  ok  ${what}`); } catch (e) {
    failed++; console.log(`  FAIL ${what}\n       ${String(e.message).split('\n').slice(0, 4).join(' / ')}`);
  }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'input-line-clear-'));
const DATA_DIR = path.join(root, 'data'); fs.mkdirSync(DATA_DIR, { recursive: true });
const PUBLIC_DIR = path.join(root, 'public'); fs.mkdirSync(PUBLIC_DIR);
fs.writeFileSync(path.join(PUBLIC_DIR, 'index.html'), '<html>fixture</html>');
const OUT = path.join(root, 'ran.txt'); fs.writeFileSync(OUT, '');
const ran = () => fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean);
const runs = (marker) => `echo ${marker} >> ${OUT}`;

// The fake composer. $FAKE/mode is JSON, re-read on every key:
//   prefill — text already in the composer when it starts (a draft the tracker never saw)
//   ctrlU   — 'all' (Ctrl+U empties it), 'none' (ignored), 'line' (one line per press)
//   footer  — extra rows drawn under the box (a dialog's options)
// Every byte it receives is appended to $FAKE/received.
const FAKE = path.join(root, 'fake'); fs.mkdirSync(FAKE);
const RECEIVED = path.join(FAKE, 'received');
const setMode = (m) => fs.writeFileSync(path.join(FAKE, 'mode'), JSON.stringify(m));
const writes = () => (fs.existsSync(RECEIVED) ? fs.readFileSync(RECEIVED, 'utf8') : '').split('\x15').length - 1;
const tui = path.join(root, 'fake-box.mjs');
fs.writeFileSync(tui, `
import fs from 'node:fs';
const dir = process.env.FAKE;
const mode = () => { try { return JSON.parse(fs.readFileSync(dir + '/mode', 'utf8')); } catch { return {}; } };
const RULE = '\\u2500'.repeat(60);
let lines = (mode().prefill || '').split('\\n');
const draw = () => {
  const m = mode();
  const rows = m.vibe
    ? ['  \\u25cb 11 agents', '\\u2500'.repeat(30) + ' Mistral Large 4 (strong)[high] \\u00b7 auto approve \\u2500', ...lines.map((l, i) => (i ? '  ' : '> ') + l), '', '', RULE, '\\u2190 sessions', ...(m.footer || [])]
    : ['  an earlier answer', RULE, ...lines.map((l, i) => (i ? '  ' : '\\u276f\\u00a0') + l), RULE, '  Opus footer', ...(m.footer || [])];
  const row = 3 + lines.length - 1, col = 2 + lines[lines.length - 1].length;
  process.stdout.write('\\x1b[2J\\x1b[H' + rows.join('\\r\\n') + '\\x1b[' + (row) + ';' + (col + 1) + 'H');
};
process.stdin.setRawMode(true);
draw();
process.stdin.on('data', (d) => {
  const raw = d.toString();
  fs.appendFileSync(dir + '/received', raw);
  const s = raw.replace(/\\x1b\\[20[01]~/g, '');
  for (const ch of s) {
    if (ch === '\\x15') {
      const how = mode().ctrlU || 'all';
      if (how === 'all') lines = [''];
      else if (how === 'line') { lines.pop(); if (!lines.length) lines = ['']; }
    } else if (ch === '\\n') lines.push('');
    else if (ch >= ' ') lines[lines.length - 1] += ch;
  }
  draw();
});
setInterval(() => {}, 1000);
`);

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
      AM_ALLOW_MISSING_ORIGIN: '1', AM_TEST_REPAINT_CMD: 'bash --noprofile --norc -i',
      AM_TEST_CLAUDE_CMD: `env FAKE=${FAKE} ${process.execPath} ${tui}` },
  });
  backend.stdout.on('data', (d) => { logs += d; });
  backend.stderr.on('data', (d) => { logs += d; });
  if (!await until(() => fetch(`${API}/api/health`).then((r) => r.ok), 60_000)) throw new Error(`server did not start:\n${logs.slice(-1200)}`);
};
const stopBackend = async () => {
  backend.kill('SIGTERM');
  await sleep(1200);
  try { backend.kill('SIGKILL'); } catch {}
};
const hdr = { 'content-type': 'application/json', 'x-am-request': '1' };
const post = (p, body) => fetch(API + p, { method: 'POST', headers: hdr, body: body === undefined ? undefined : JSON.stringify(body) });
const clear = (id, from = 'operator', body = { action: 'clear' }) => post(`/api/agents/${id}/input-line?from=${from}`, body);
const detail = async (id) => (await fetch(`${API}/api/agents/${id}?from=operator`)).json();
const opts = (cli, name) => post('/api/sessions', { cli, name, path: '.' }).then((r) => r.json());
const open = async (cli, name, cols = 100) => {
  const made = await opts(cli, name);
  const ws = new WebSocket(`${API.replace('http', 'ws')}/ws?session=${made.id}&cols=${cols}&rows=30`, { headers: { 'x-am-request': '1' } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  await sleep(2500);
  return { id: made.id, ws, type: (d) => ws.send(JSON.stringify({ t: 'i', d })) };
};
const boxed = async (mode) => {
  fs.rmSync(RECEIVED, { force: true });
  setMode(mode);
  return open('test-claude', `box-${Math.random().toString(36).slice(2, 6)}`);
};
const prompt = (id, marker) => post(`/api/sessions/${id}/input`, { text: runs(marker) });

try {
  await boot();
  await post('/api/welcome/seen');

  console.log('\n# a typed line is cleared and the next prompt is accepted (REQ-2)');
  const bash = await open('test-repaint', 'clear-bash');
  const peer = await opts('test-repaint', 'peer');
  bash.type(runs('THEIRS'));
  await sleep(6000);                     // quiet: the screen has stopped changing
  const wrong = await clear(bash.id, 'operator', { action: 'submit' });
  await check('an action other than clear is 400 and writes nothing', async () => {
    assert.equal(wrong.status, 400, `answered ${wrong.status}`);
    await sleep(800);
    assert.deepEqual(ran(), [], 'something executed');
  });
  const cleared = await clear(bash.id);
  const clearedBody = await cleared.json().catch(() => ({}));
  await check('clear answers 200 {cleared:true} and the line is gone, not submitted', async () => {
    assert.equal(cleared.status, 200, `answered ${cleared.status}: ${JSON.stringify(clearedBody)}`);
    assert.equal(clearedBody.cleared, true);
    await sleep(800);
    assert.deepEqual(ran(), [], 'the cleared line was submitted');
  });
  const next = await prompt(bash.id, 'NEXT');
  await until(() => ran().includes('NEXT'), 8000);
  await check('and the next prompt is accepted', () => {
    assert.equal(next.status, 200, `POST /input answered ${next.status}`);
    assert.deepEqual(ran(), ['NEXT']);
  });
  await check('an operation row records actor, target and action', () => {
    const rows = fs.readFileSync(path.join(DATA_DIR, 'operations.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const row = rows.find((r) => String(r.path).endsWith('/input-line') && r.status === 200);
    assert.ok(row, 'no audit row for the clear');
    assert.equal(row.origin.id, 'operator');
    assert.equal(row.target.id, bash.id);
    assert.ok(JSON.stringify(row.request).includes('clear'), `the action is not in the audit row: ${JSON.stringify(row.request)}`);
  });
  console.log('\n# busyLine on the detail route only (REQ-1)');
  bash.type('SECRET-DRAFT-TEXT');
  await sleep(1200);
  const dRow = await detail(bash.id);
  const list = await (await fetch(`${API}/api/agents?from=operator`)).json();
  await check('the detail route reports code and length and no composer text', () => {
    assert.deepEqual(dRow.busyLine, { code: 'input-line-busy', length: 'SECRET-DRAFT-TEXT'.length });
    assert.equal(JSON.stringify(dRow).includes('SECRET-DRAFT-TEXT'), false, 'the line text leaked');
  });
  await check('the list route never carries it', () => {
    const row = list.agents.find((a) => a.id === bash.id);
    assert.ok(row, 'pane missing from the list');
    assert.equal('busyLine' in row, false);
  });
  await detail(bash.id); await detail(bash.id);
  const stillBusy = await prompt(bash.id, 'AFTERPOLLS');
  await check('polling the detail route leaves the guard armed', async () => {
    assert.equal(stillBusy.status, 409, `POST /input answered ${stillBusy.status}`);
    assert.deepEqual((await detail(bash.id)).busyLine?.code, 'input-line-busy');
  });
  await sleep(5500);
  const busyClear = await clear(bash.id);
  await sleep(500);
  await check('a clear line has no busyLine', async () => { assert.equal(busyClear.status, 200); assert.equal((await detail(bash.id)).busyLine ?? null, null); });

  console.log('\n# who may call (REQ-4)');
  bash.type('KEEP-ME');
  await sleep(5500);
  const before = ran().length;
  const stranger = await clear(bash.id, peer.id);
  await check('an unrelated agent is 403 and nothing is written', async () => {
    assert.equal(stranger.status, 403, `answered ${stranger.status}`);
    await sleep(500);
    assert.equal((await detail(bash.id)).busyLine?.length, 'KEEP-ME'.length, 'the line was touched');
    assert.equal(ran().length, before);
  });
  const headerOnly = await fetch(`${API}/api/agents/${bash.id}/input-line`, { method: 'POST',
    headers: { ...hdr, 'x-am-origin': peer.id }, body: JSON.stringify({ action: 'clear' }) });
  await sleep(300);
  await check('refusals, by query or by header, are audited under the actor', () => {
    assert.equal(headerOnly.status, 403);
    const rows = fs.readFileSync(path.join(DATA_DIR, 'operations.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const refused = rows.filter((r) => String(r.path).endsWith('/input-line') && r.status === 403 && r.origin?.id === peer.id);
    assert.ok(refused.length >= 2, `${refused.length} refusals audited under the peer: ${JSON.stringify(rows.filter((r) => String(r.path).endsWith('/input-line') && r.status === 403).map((r) => [r.origin, r.query]))}`);
  });
  await clear(bash.id);

  console.log('\n# a clear never interleaves with a delivery (REQ-5)');
  // A composer with a draft it never saw reads `text` whatever `quiet` says, so the
  // only thing that can hold the clear back is the send chain.
  const racer = await boxed({ prefill: 'draft', ctrlU: 'all' });
  const deliveryText = 'DELIVERY-ONE\nDELIVERY-TWO';
  const startedAt = Date.now();
  const delivering = post(`/api/sessions/${racer.id}/input`, { text: deliveryText }).then(async (r) => ({ at: Date.now(), status: r.status, body: await r.json().catch(() => ({})) }));
  await until(() => fs.existsSync(RECEIVED) && fs.readFileSync(RECEIVED, 'utf8').includes('DELIVERY-ONE'), 5000);
  const racingClear = await clear(racer.id).then(async (r) => ({ at: Date.now(), status: r.status, body: await r.json().catch(() => ({})) }));
  const delivered = await delivering;
  await check('the delivery is typed whole, then the clear writes its Ctrl+U after the final Enter', () => {
    const got = fs.readFileSync(RECEIVED, 'utf8');
    const ctrlU = got.indexOf('\x15');
    assert.ok(ctrlU > 0, `no Ctrl+U reached the pane: ${JSON.stringify(got)}`);
    assert.ok(got.slice(0, ctrlU).includes('DELIVERY-TWO'), 'the clear cut into the pasted text');
    assert.ok(got.lastIndexOf('\r', ctrlU) > got.indexOf('DELIVERY-TWO'), `the Ctrl+U landed before the delivery's Enter: ${JSON.stringify(got)}`);
    assert.equal(got.split('\x15').length - 1, 1);
  });
  await check('the clear answered only after the delivery had finished, with the exact status', () => {
    assert.ok(racingClear.at >= delivered.at, `the clear answered ${delivered.at - racingClear.at} ms before the delivery (started ${startedAt})`);
    assert.equal(racingClear.status, 200, JSON.stringify(racingClear.body));
    assert.equal(racingClear.body.cleared, true);
  });
  racer.ws.close();

  console.log('\n# a composer that cannot be read, or will not clear (REQ-3)');
  const idleBox = await boxed({ ctrlU: 'all' });
  const nothing = await clear(idleBox.id);
  await check('clearing an already empty composer is a 200 no-op and writes nothing', async () => {
    const body = await nothing.json().catch(() => ({}));
    assert.equal(nothing.status, 200, `answered ${nothing.status}: ${JSON.stringify(body)}`);
    assert.equal(body.cleared, false);
    assert.equal(writes(), 0);
  });
  idleBox.ws.close();

  const dialog = await boxed({ prefill: 'draft', footer: ['  1. Yes', '  Esc to cancel'] });
  const unreadable = await clear(dialog.id);
  await check('a dialog row below the composer is 409 input-line-unreadable and no byte is written', async () => {
    assert.equal(unreadable.status, 409);
    assert.equal((await unreadable.json()).code, 'input-line-unreadable');
    assert.equal(writes(), 0);
  });
  dialog.ws.close();

  const view = await boxed({ prefill: 'draft', footer: ['  Showing detailed transcript'] });
  const viewed = await clear(view.id);
  await check('a configured pane view is 409 input-pane-view and no byte is written', async () => {
    assert.equal(viewed.status, 409);
    assert.equal((await viewed.json()).code, 'input-pane-view');
    assert.equal(writes(), 0);
  });
  view.ws.close();

  const stubborn = await boxed({ prefill: 'draft the tracker never saw', ctrlU: 'none' });
  const stuck = await clear(stubborn.id);
  await check('a draft that survives Ctrl+U is 409 input-line-not-cleared after CLEAR_MAX_WRITES writes', async () => {
    assert.equal(stuck.status, 409);
    assert.equal((await stuck.json()).code, 'input-line-not-cleared');
    assert.equal(writes(), 3);
  });
  const refused = await prompt(stubborn.id, 'NOPE');
  await check('and the guard, armed by the failed clear, refuses the next prompt', () => {
    assert.equal(refused.status, 409, `POST /input answered ${refused.status}`);
  });
  stubborn.ws.close();

  const going = await boxed({ prefill: 'draft', ctrlU: 'none' });
  const dying = clear(going.id).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  await until(() => writes() >= 1, 5000);
  await post(`/api/sessions/${going.id}/stop`);
  const died = await dying;
  await check('a pane stopped mid-clear ends with 409 input-not-ready, not a 500', () => {
    assert.equal(died.status, 409, `${died.status} ${JSON.stringify(died.body)}`);
    assert.equal(died.body.code, 'input-not-ready');
    assert.ok(writes() <= 2, `kept writing to a stopped pane (${writes()} writes)`);
  });
  going.ws.close();

  const lines3 = await boxed({ prefill: 'one\ntwo\nthree', ctrlU: 'line' });
  const multi = await clear(lines3.id);
  await check('a three-line paste clears within the three writes', async () => {
    assert.equal(multi.status, 200, `answered ${multi.status}`);
    assert.equal(writes(), 3);
  });
  lines3.ws.close();

  const lines4 = await boxed({ prefill: 'one\ntwo\nthree\nfour', ctrlU: 'line' });
  const tooMany = await clear(lines4.id);
  await check('a four-line paste stops at three writes and answers not-cleared', async () => {
    assert.equal(tooMany.status, 409);
    assert.equal((await tooMany.json()).code, 'input-line-not-cleared');
    assert.equal(writes(), 3);
  });
  lines4.ws.close();

  const plain = await boxed({ prefill: 'a plain draft', ctrlU: 'all' });
  const plainClear = await clear(plain.id);
  await check('a located composer with a draft the tracker never saw clears in one write', async () => {
    assert.equal(plainClear.status, 200, `answered ${plainClear.status}`);
    assert.equal(writes(), 1);
  });
  plain.ws.close();

  console.log('\n# Vibe');
  await check('clear is offered on every CLI, Vibe included', () => {
    assert.equal(runner.clearSupported('vibe'), true);
    assert.equal(runner.clearSupported('claude'), true);
  });
  // A Vibe-shaped screen: the top rule carries a title, `>` is the prompt.
  const vibeOk = await boxed({ vibe: true, prefill: 'a vibe draft', ctrlU: 'all' });
  const vibeCleared = await clear(vibeOk.id);
  await check('a typed Vibe line is cleared and verified empty', async () => {
    assert.equal(vibeCleared.status, 200, `answered ${vibeCleared.status}`);
    assert.equal((await vibeCleared.json()).cleared, true);
    assert.equal(writes(), 1);
  });
  vibeOk.ws.close();
  const vibeStuck = await boxed({ vibe: true, prefill: 'a vibe draft', ctrlU: 'none' });
  const vibeNot = await clear(vibeStuck.id);
  await check('a Vibe line that Ctrl+U does not empty answers input-line-not-cleared', async () => {
    assert.equal(vibeNot.status, 409);
    assert.equal((await vibeNot.json()).code, 'input-line-not-cleared');
  });
  vibeStuck.ws.close();

  console.log('\n# the parent of an active delegation job (REQ-4)');
  const parent = await opts('test-repaint', 'parent');
  const finished = await opts('test-repaint', 'finished-parent');
  const queuedBusy = await opts('test-repaint', 'queued-busy-parent');
  const queuedOther = await opts('test-repaint', 'queued-other-parent');
  setMode({ ctrlU: 'all' });
  const target = await open('test-claude', 'delegate');
  await stopBackend();
  // The journal judges a job stale when either pane's identity differs from the one it recorded.
  const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'sessions.json'), 'utf8'));
  const identity = (id) => { const x = saved.find((r) => r.id === id); return JSON.stringify({ id, sessionUuid: x.sessionUuid, name: x.name, cli: x.cli, threadId: null, binding: null }); };
  const job = (state) => ({ version: 1, id: randomUUID(), key: 'k', callbackId: randomUUID(), parentId: parent.id, targetId: target.id,
    parentIdentity: identity(parent.id), targetIdentity: identity(target.id), cli: 'test-repaint', state, createdAt: Date.now(), expiresAt: Date.now() + 86400000, evidence: {}, audit: [] });
  const active = job('watching');
  // A parent whose only job on this target has ended is not an allowed caller.
  const done = { ...job('delivered'), id: randomUUID(), parentId: finished.id, parentIdentity: identity(finished.id) };
  // Outbox rows are the other way to hold a claim: only a queued prompt held back by a busy line counts.
  const queuedRow = (from, reason) => { const id = randomUUID(), now = Date.now(); return { version: 1, id, key: 'k', parentId: from.id, targetId: target.id,
    parentIdentity: identity(from.id), targetIdentity: identity(target.id), parentCli: 'test-repaint', targetCli: 'test-claude', text: 'queued text',
    state: 'pending', reason, attempts: 1, lastAttemptAt: now, nextAttemptAt: now + 3600000, createdAt: now, expiresAt: now + 3600000, answered: true }; };
  fs.mkdirSync(path.join(DATA_DIR, 'agent-outbox'), { recursive: true });
  for (const r of [queuedRow(queuedBusy, 'input-line-busy'), queuedRow(queuedOther, 'delegation-busy')]) fs.writeFileSync(path.join(DATA_DIR, 'agent-outbox', `${r.id}.json`), JSON.stringify(r));
  fs.mkdirSync(path.join(DATA_DIR, 'delegations'), { recursive: true });
  for (const j of [active, done]) fs.writeFileSync(path.join(DATA_DIR, 'delegations', `${j.id}.json`), JSON.stringify(j));
  await boot();
  const reopened = await fetch(`${API}/api/sessions`).then((r) => r.json());
  const live = reopened.find((s) => s.id === target.id);
  const ws = new WebSocket(`${API.replace('http', 'ws')}/ws?session=${target.id}&cols=100&rows=30`, { headers: { 'x-am-request': '1' } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  await sleep(2500);
  const asParent = await clear(target.id, parent.id);
  await check('a ?from= naming that parent is accepted as attribution', async () => {
    assert.ok(live, 'the target session was lost across the restart');
    assert.equal(asParent.status, 200, `answered ${asParent.status}: ${JSON.stringify(await asParent.json().catch(() => ({})))}`);
  });
  const asPeer = await clear(target.id, peer.id);
  await check('an agent that is not that parent is still 403', () => assert.equal(asPeer.status, 403));
  const asFinished = await clear(target.id, finished.id);
  await check('the parent of only a terminal (delivered) job is 403', () => assert.equal(asFinished.status, 403));
  const asQueuedBusy = await clear(target.id, queuedBusy.id);
  await check('the parent whose only claim is a queued input-line-busy prompt is accepted (200)', async () => {
    assert.equal(asQueuedBusy.status, 200, `answered ${asQueuedBusy.status}: ${JSON.stringify(await asQueuedBusy.json().catch(() => ({})))}`);
  });
  const asQueuedOther = await clear(target.id, queuedOther.id);
  await check('the parent of a queued prompt waiting for another reason is 403', async () => {
    assert.equal(asQueuedOther.status, 403, `answered ${asQueuedOther.status}`);
    assert.equal((await asQueuedOther.json()).code, 'input-line-forbidden');
  });
  ws.close();
} finally {
  await stopBackend();
  fs.rmSync(root, { recursive: true, force: true });
}

if (failed) { console.log(`\ninput-line-clear: ${failed} failed`); process.exit(1); }
console.log('\ninput-line-clear: a wedged input line can be emptied, and only provably');

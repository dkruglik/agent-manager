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
import WebSocket from 'ws';

const { SPACE_ID, AM_DISTRIBUTE_SKILLS, AM_ALLOW_MISSING_ORIGIN, ...BASE_ENV } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A fake `claude` that only reports its launch id (AM_RUN_ID), so the test can post as its hook.
function fakeClaudeDir(root, home) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = --version ] && { echo 0.0.0; exit 0; } # the server asks each CLI for its version at start\nprintf '%s' "$AM_VIBE_SEEN_DIR" > "${root}/seen-$AM_ID"\nprintf '%s' "$AM_RUN_ID" > "${root}/run-$AM_ID"\nexec sleep 600\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.profile'), `export PATH="${bin}:$PATH"\n`);
  return bin;
}

// The same for `vibe`. Its hook is installed only when the test asks: the runner's switch is 0 for every suite.
function fakeVibeDir(root, home) {
  const bin = fakeClaudeDir(root, home);
  fs.copyFileSync(path.join(bin, 'claude'), path.join(bin, 'vibe'));
  fs.chmodSync(path.join(bin, 'vibe'), 0o755);
  return bin;
}

// Moves the test server's clock 61 s ahead and waits until the server says it has.
async function clockAhead(env) {
  const was = Number(fs.existsSync(env.clockFile) ? fs.readFileSync(env.clockFile, 'utf8') : 0);
  env.server.kill('SIGUSR2');
  for (let i = 0; i < 200 && Number(fs.existsSync(env.clockFile) ? fs.readFileSync(env.clockFile, 'utf8') : 0) === was; i++) await sleep(25);
  assert.notEqual(Number(fs.readFileSync(env.clockFile, 'utf8')), was, 'the server clock did not move');
}

async function boot(t, { withClaude = false, withVibe = false, vibeHook = false, amConfig = null, blockConfigDir = false, noJq = false, movableClock = false, vibeHooksText = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-sg-http-'));
  // `movableClock`: the server's Date.now runs ahead by 61 s each time it gets SIGUSR2 from this test,
  // and it writes how far it is ahead to `clockFile`, so the test waits for the jump, not for a delay.
  const preload = path.join(root, 'clock.mjs');
  const clockFile = path.join(root, 'clock-ahead');
  if (movableClock) fs.writeFileSync(preload, `import fs from 'node:fs'; const real = Date.now; let ahead = 0; Date.now = () => real() + ahead; process.on('SIGUSR2', () => { ahead += 61_000; fs.writeFileSync(${JSON.stringify(clockFile)}, String(ahead)); });\n`);
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(dataDir, 'state'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  if (amConfig) fs.writeFileSync(path.join(dataDir, 'am-config.json'), JSON.stringify(amConfig));
  if (vibeHooksText !== null) { fs.mkdirSync(path.join(home, '.vibe'), { recursive: true }); fs.writeFileSync(path.join(home, '.vibe', 'hooks.toml'), vibeHooksText); }
  // A config directory under a regular file cannot be created: the hook install fails.
  if (blockConfigDir) fs.writeFileSync(path.join(root, 'blocker'), 'x');
  const claudeConfigDir = blockConfigDir ? path.join(root, 'blocker', '.claude') : path.join(home, '.claude');
  const port = await freePort();
  const bin = withVibe ? fakeVibeDir(root, home) : withClaude ? fakeClaudeDir(root, home) : null;
  const vibeEnv = withVibe ? { VIBE_HOME: path.join(home, '.vibe'), MISTRAL_API_KEY: 'test-key', AM_VIBE_SPAWN_GUARD: vibeHook ? '1' : '0', ...(vibeHook ? { AM_ID: '' } : {}) } : {}; // AM_ID: this suite may itself run inside a pane, which alone refuses the install
  const basePath = cleanCliPath(root, BASE_ENV.PATH, noJq ? ['jq'] : []); // no real agent CLI; `noJq` also hides jq
  const server = spawn(process.execPath, [...(movableClock ? ['--import', preload] : []), 'src/index.js'], {
    env: { ...BASE_ENV, PATH: bin ? `${bin}:${basePath}` : basePath, PORT: String(port), BIND_HOST: '127.0.0.1', DATA_DIR: dataDir, HOME: home, CLAUDE_CONFIG_DIR: claudeConfigDir, AM_BASHRC: '/nonexistent', AM_LIVE_HOME: home, ...vibeEnv }, // not the operator's home: the disk check runs `du` over it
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
  if (withClaude || withVibe) { // a prompt starts the pane; its launch id is written by the fake CLI
    const made = await call('/api/sessions', { body: { cli: withVibe ? 'vibe' : 'claude', name: 'guard', prompt: 'hello' }, headers: operator });
    assert.ok(made.body?.id, `no session: ${JSON.stringify(made.body)}`);
    const id = made.body.id;
    const file = path.join(root, `run-${id}`);
    for (let i = 0; i < 100 && !(fs.existsSync(file) && fs.readFileSync(file, 'utf8')); i++) await sleep(100);
    return { call, marker, operator, id, home, server, port, clockFile, runId: fs.readFileSync(file, 'utf8'), seenDir: fs.readFileSync(path.join(root, `seen-${id}`), 'utf8') };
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

// Review R12-C1: the events the Vibe hook sends, with the keys it uses (vibe-spawn-guard-hook.test.mjs asserts
// the bodies the script builds), must pass the route's validator. The run id is not the pane's, so the
// answers are plain allows; the Vibe test below posts to a real Vibe pane.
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

// Review R12-C1, R13-S5: the pieces joined. A Vibe pane with its hook installed is not counted until the hook calls.
test('a Vibe pane reads hook-silent until its hook says hello, then counts; the install wrote the tables into the test Vibe home', async (t) => {
  const env = await boot(t, { withVibe: true, vibeHook: true });
  const hooks = fs.readFileSync(path.join(env.home, '.vibe', 'hooks.toml'), 'utf8');
  assert.equal(hooks.match(/am-spawn-guard-/g).length, 3);
  const before = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.deepEqual(before.body.resources.subagents, { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-silent' });
  const hello = await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { event: 'hello', runId: env.runId, key: 'root-session' }, headers: env.marker });
  assert.deepEqual([hello.status, hello.body.decision, hello.body.counted], [200, 'allow', false]);
  const after = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.deepEqual(after.body.resources.subagents, { alive: 0, total: 0, limit: 3, unguardedAllows: 0 });
  await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { event: 'start', runId: env.runId, key: 'child-1' }, headers: env.marker });
  const counted = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.deepEqual([counted.body.resources.subagents.alive, counted.body.resources.subagents.total], [1, 1]);
  // The launch got a private marker folder, and the pane's exit removes it.
  assert.match(path.basename(env.seenDir), /^am-vibe-seen-\d+-/);
  assert.equal(fs.statSync(env.seenDir).mode & 0o777, 0o700);
  await env.call(`/api/sessions/${env.id}/stop`, { headers: env.operator });
  for (let i = 0; i < 50 && fs.existsSync(env.seenDir); i++) await sleep(100);
  assert.equal(fs.existsSync(env.seenDir), false, 'the marker folder is removed when the pane exits');
});

test('a Vibe pane on a server that did not install the hook says so, with the server\'s reason', async (t) => {
  const env = await boot(t, { withVibe: true });
  assert.equal(fs.existsSync(path.join(env.home, '.vibe', 'hooks.toml')), false);
  const row = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.deepEqual(row.body.resources.subagents, { alive: null, total: null, limit: null, unguardedAllows: null, reason: 'hook-not-installed', detail: 'AM_VIBE_SPAWN_GUARD is 0' });
});

// Review R15-I1: the turn time a Vibe pane reads by comes from the prompt AM typed, not from the journal
// (a Vibe journal has no prompt times).
test('a Vibe pane whose hook called once reads hook-silent a minute after a prompt that brought no call', async (t) => {
  const env = await boot(t, { withVibe: true, vibeHook: true, movableClock: true });
  const ahead = () => clockAhead(env);
  await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { event: 'hello', runId: env.runId, key: 'root-session' }, headers: env.marker });
  await ahead(); // the next turn begins more than 60 s after the last call
  const sent = await env.call(`/api/sessions/${env.id}/input`, { body: { text: 'next task' }, headers: env.operator });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const soon = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.equal(soon.body.resources.subagents.alive, 0, 'the call may still come');
  await ahead();
  const later = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.equal(later.body.resources.subagents.reason, 'hook-silent', JSON.stringify(later.body.resources.subagents));
  await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { event: 'hello', runId: env.runId, key: 'root-session' }, headers: env.marker });
  const back = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.equal(back.body.resources.subagents.alive, 0, 'a call ends the silence');
});

test('a Vibe pane whose hook the installer skipped carries the skip\'s reason as detail', async (t) => {
  const env = await boot(t, { withVibe: true, vibeHook: true, vibeHooksText: 'hooks = [' });
  const row = await env.call(`/api/agents/${env.id}`, { method: 'GET' });
  assert.equal(row.body.resources.subagents.reason, 'hook-not-installed');
  assert.match(row.body.resources.subagents.detail, /hooks\.toml does not parse/);
  assert.equal(fs.readFileSync(path.join(env.home, '.vibe', 'hooks.toml'), 'utf8'), 'hooks = [', 'the operator\'s file is left as it is');
});

test('a server that installs the Vibe hook removes, at start, the marker folders of servers that no longer run', async (t) => {
  const dead = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-seen-2147483646-')); // above any pid this kernel hands out
  t.after(() => fs.rmSync(dead, { recursive: true, force: true }));
  await boot(t, { withVibe: true, vibeHook: true });
  assert.equal(fs.existsSync(dead), false);
});

// Review R16-I1, R17-I1/I2: keys typed in the pane itself start no turn (an answer to Vibe's question,
// a slash command or a paste cannot be told from a prompt there); a prompt AM types does.
test('in a Vibe pane keys typed into the terminal start no turn; a prompt Agent Manager types does', async (t) => {
  const env = await boot(t, { withVibe: true, vibeHook: true, movableClock: true });
  const ws = new WebSocket(`ws://127.0.0.1:${env.port}/ws?session=${env.id}&cols=80&rows=24`, { headers: { 'x-am-request': '1' } });
  t.after(() => ws.close());
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const reason = async () => (await env.call(`/api/agents/${env.id}`, { method: 'GET' })).body.resources.subagents.reason;
  await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { event: 'hello', runId: env.runId, key: 'root-session' }, headers: env.marker });
  await clockAhead(env);
  // The frames are sent before the input below, on the same connection order the server reads them in.
  for (const d of ['an answer to a question\r', '/status\r', 'next task\r']) ws.send(JSON.stringify({ t: 'i', d }));
  const sent = await env.call(`/api/sessions/${env.id}/input`, { body: { text: 'probe of order' }, headers: env.operator });
  assert.equal(sent.status, 200);
  await clockAhead(env);
  assert.equal(await reason(), 'hook-silent', 'the prompt AM typed began a turn');
  await env.call(`/api/agents/${env.id}/spawn-guard?from=${env.id}`, { body: { event: 'hello', runId: env.runId, key: 'root-session' }, headers: env.marker });
  await clockAhead(env);
  for (const d of ['an answer to a question\r', 'next task\r']) ws.send(JSON.stringify({ t: 'i', d }));
  await env.call(`/api/agents/${env.id}`, { method: 'GET' }); // a request after the frames
  await clockAhead(env);
  await clockAhead(env);
  assert.equal(await reason(), undefined, 'keys typed in the pane began no turn');
});

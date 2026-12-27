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
import { cleanCliPath } from './clean-cli-path.mjs';

const { SPACE_ID, AM_DISTRIBUTE_SKILLS, ...BASE_ENV } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIB = 1024 ** 3;

// A fake `claude` that reports its launch id and sleeps, so a pane is really running (as spawn-guard-http does).
function fakeClaudeDir(root, home) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = --version ] && { echo 0.0.0; exit 0; } # the server asks each CLI for its version at start\nprintf '%s' "$AM_RUN_ID" > "${root}/run-$AM_ID"\nexec sleep 600\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.profile'), `export PATH="${bin}:$PATH"\n`);
  return bin;
}

// `existingRoot` boots on a data folder made by the test or left by an earlier boot. The boot removes the folder when
// its server has exited, so a test creates the folder and registers no removal of its own. A second boot on one
// folder removes it again after its own server has exited (it writes there after the first boot's removal).
async function boot(t, existingRoot, { withClaude = false } = {}) {
  const root = existingRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'am-rg-api-'));
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(dataDir, 'state'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); // the hook install writes settings.json there
  const port = await freePort();
  const bin = withClaude ? fakeClaudeDir(root, home) : null;
  const cleanPath = [bin, cleanCliPath(root, BASE_ENV.PATH)].filter(Boolean).join(path.delimiter); // no real agent CLI
  const server = spawn(process.execPath, ['src/index.js'], {
    env: { ...BASE_ENV, PATH: cleanPath, PORT: String(port), BIND_HOST: '127.0.0.1', DATA_DIR: dataDir, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), AM_BASHRC: '/nonexistent', AM_LIVE_HOME: home }, // not the operator's home: the disk check runs `du` over it
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  let log = '';
  server.stderr.on('data', (d) => { log += d; });
  const stop = async () => {
    if (server.exitCode !== null || server.signalCode) return;
    server.kill('SIGTERM');
    await Promise.race([new Promise((r) => server.once('exit', r)), sleep(3000)]);
    if (server.exitCode === null && !server.signalCode) { server.kill('SIGKILL'); await Promise.race([new Promise((r) => server.once('exit', r)), sleep(5000)]); } // bounded: a child that never reports its exit must not hang the teardown
  };
  const panes = [];
  t.after(async () => {
    // A pane's own `sleep 600` outlives the server unless the pane is stopped through the API first.
    for (const id of panes) await call(`/api/sessions/${id}/stop`, 'POST').catch((e) => console.warn(`pane ${id} was not stopped: ${e.message}`));
    await stop();
    let why = '';
    for (let i = 0; i < 5 && fs.existsSync(root); i++) { try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { why = ` (${e.code || e.message})`; await sleep(100); } }
    assert.equal(fs.existsSync(root), false, `the test folder ${root} is left behind${why}`);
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
  // A running Claude pane: a prompt starts it, the fake claude writes its launch id.
  const newClaude = async () => {
    const id = (await call('/api/sessions', 'POST', { cli: 'claude', name: 'guard', prompt: 'hello' })).body.id;
    const file = path.join(root, `run-${id}`);
    panes.push(id);
    for (let i = 0; i < 100 && !(fs.existsSync(file) && fs.readFileSync(file, 'utf8')); i++) await sleep(100);
    return id;
  };
  // The hook's own post: no operator origin, the launch id of the running pane.
  const hook = async (id, body) => {
    const runId = fs.readFileSync(path.join(root, `run-${id}`), 'utf8');
    const r = await fetch(`${api}/api/agents/${id}/spawn-guard?from=${id}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-am-request': '1' }, body: JSON.stringify({ runId, ...body }),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { root, dataDir, call, config, save, newAgent, newClaude, hook, stop, log: () => log };
}
const stored = (env) => JSON.parse(fs.readFileSync(path.join(env.dataDir, 'am-config.json'), 'utf8'));

test('PUT /api/config with an invalid resourceGuard answers 400 and stores nothing', async (t) => {
  const env = await boot(t);
  const before = await env.config();
  assert.equal(before.body.resourceGuard.maxLiveSubagents, 3);
  for (const [bad, cause] of [
    [{ memorySoftBytes: 2 * GIB, memoryHardBytes: GIB }, /memoryHardBytes must be an integer greater than memorySoftBytes/],
    [{ memoryHardBytes: 3 * GIB, memoryTotalBytes: 2 * GIB }, /memoryTotalBytes must be an integer, at least memoryHardBytes/],
    [{ maxLiveSubagents: 0 }, /maxLiveSubagents must be an integer between 1 and 32/],
    ['x', /resourceGuard must be an object/],
  ]) {
    const r = await env.save({ resourceGuard: bad });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'invalid-input');
    assert.match(r.body.error, cause);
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
  assert.equal(second.body.resourceGuardProblem, null, 'the refusal carries the guard note');
  assert.equal(second.body.resourceGuardEnforcing, true, 'and whether the guard enforces');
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
  for (const [bad, cause] of [
    [{ maxLiveSubagents: 0 }, /maxLiveSubagents must be an integer/],
    [{ maxLiveSubagents: 'a' }, /maxLiveSubagents must be an integer/],
    [{ memorySoftBytes: 1 }, /memorySoftBytes must be an integer of at least/],
    [{ memoryHardBytes: 1 * GIB }, /memoryHardBytes must be an integer greater than memorySoftBytes/],
    [[], /override must be an object or null/],
    [5, /override must be an object or null/],
  ]) {
    const r = await env.call(route, 'PUT', bad);
    assert.equal(r.status, 400, JSON.stringify([bad, r.body]));
    assert.equal(r.body.code, 'invalid-input');
    assert.match(r.body.error, cause);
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
  const env = await boot(t, undefined, { withClaude: true });
  const files = await env.newAgent();
  const id = await env.newClaude();
  let list;
  let row;
  for (let i = 0; i < 80; i++) { // the first sample comes with the first round
    list = await env.call('/api/agents');
    row = list.body.agents.find((a) => a.id === id);
    if (row?.resources.memory) break;
    await sleep(250);
  }
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(Object.keys(list.body.resourceGuard).sort(), ['stale', 'state', 'totalBytes', 'totalRssBytes']);
  assert.equal(list.body.resourceGuard.stale, false);
  assert.equal(list.body.resourceGuard.state, 'ok');
  assert.ok(list.body.resourceGuard.totalRssBytes > 0, JSON.stringify(list.body.resourceGuard));
  // a running Claude pane: counted subagents and a real sample
  assert.deepEqual(row.resources.subagents, { alive: 0, total: 0, limit: 3, unguardedAllows: 0 });
  assert.ok(row.resources.memory.rssBytes > 0, JSON.stringify(row.resources.memory));
  assert.equal(row.resources.memory.softBytes, 1610612736);
  assert.equal(row.resources.memory.stale, false);
  // a files pane: not an agent CLI, so nothing is counted and nothing is sampled
  const filesRow = list.body.agents.find((a) => a.id === files);
  assert.deepEqual(filesRow.resources.subagents, { alive: null, total: null, limit: null, unguardedAllows: null });
  assert.equal(filesRow.resources.memory, null);
  const one = await env.call(`/api/agents/${id}`);
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.deepEqual(one.body.resources.subagents, row.resources.subagents);
  assert.equal(one.body.resources.memory.hardBytes, row.resources.memory.hardBytes);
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

test('N-I6: opening Settings on an unreadable file keeps the saved guard values', async (t) => {
  const env = await boot(t);
  const id = await env.newAgent();
  assert.equal((await env.save({ resourceGuard: { enabled: false, maxLiveSubagents: 5 } })).status, 200);
  const route = `/api/agents/${id}/resource-guard?from=operator`;
  const before = (await env.call(route, 'PUT', null)).body.effective;
  fs.writeFileSync(path.join(env.dataDir, 'am-config.json'), '{ not json');
  const got = await env.config();
  assert.equal(got.status, 200, JSON.stringify(got.body));
  assert.ok(got.body.readError, 'the unreadable file is reported');
  assert.equal(got.body.resourceGuard.maxLiveSubagents, 5);
  assert.equal(got.body.resourceGuard.enabled, false);
  assert.deepEqual((await env.call(route, 'PUT', null)).body.effective, before);
});

test('a restarted server runs with the stored guard values on its first request', async (t) => {
  const first = await boot(t);
  assert.equal((await first.save({ resourceGuard: { maxLiveSubagents: 5 } })).status, 200);
  const id = await first.newAgent();
  await first.stop(); // the first server must not run beside the second on one data folder
  const second = await boot(t, first.root);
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

test('N-I1: a partial resourceGuard is checked against the stored values, not the defaults', async (t) => {
  const env = await boot(t);
  assert.equal((await env.save({ resourceGuard: { memorySoftBytes: 3 * GIB, memoryHardBytes: 4 * GIB, memoryTotalBytes: 6 * GIB } })).status, 200);
  // valid against the stored hard limit (4 GiB), but not against the default one (2.5 GiB)
  const ok = await env.save({ resourceGuard: { memorySoftBytes: Math.round(3.5 * GIB) } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.resourceGuard.memoryHardBytes, 4 * GIB);
  assert.equal(stored(env).resourceGuard.memorySoftBytes, Math.round(3.5 * GIB));
  const high = await env.save({ resourceGuard: { memoryHardBytes: 5 * GIB } }); // valid against the stored total
  assert.equal(high.status, 200, JSON.stringify(high.body));
  // breaks a cross-field rule against the stored values
  const bad = await env.save({ resourceGuard: { memorySoftBytes: 5 * GIB } });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.match(bad.body.error, /memoryHardBytes/);
  assert.equal(stored(env).resourceGuard.memorySoftBytes, Math.round(3.5 * GIB));
});

test('S15: a partial save is checked against a stored value that has a typo key; the typo is not kept', async (t) => {
  const env = await boot(t);
  fs.writeFileSync(path.join(env.dataDir, 'am-config.json'), JSON.stringify({ resourceGuard: { maxLiveSubagents: 4, memoryHardBytess: 1 } }));
  const r = await env.save({ resourceGuard: { sampleIntervalSecs: 7 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuard.maxLiveSubagents, 4);
  assert.equal(r.body.resourceGuard.sampleIntervalSecs, 7);
  assert.equal('memoryHardBytess' in stored(env).resourceGuard, false);
});

// A data folder whose am-config.json holds an invalid guard, booted from.
async function bootInvalidGuard(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-rg-api-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'am-config.json'), JSON.stringify({ resourceGuard: { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB } }));
  return boot(t, root);
}

test('R3-I1: a save of a body without the resourceGuard key beside an invalid stored guard leaves the guard as it is', async (t) => {
  const env = await bootInvalidGuard(t);
  const got = await env.config();
  assert.equal(got.status, 200);
  assert.ok(got.body.resourceGuardProblem, 'the problem is reported');
  assert.equal(got.body.resourceGuard.enabled, false);
  const r = await env.save({ archive: { after: 'week' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const file = stored(env);
  assert.equal(file.archive.after, 'week');
  assert.deepEqual(file.resourceGuard, { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB }, 'the invalid value is not replaced by the placeholder');
  assert.ok((await env.config()).body.resourceGuardProblem, 'still reported');
});

// R4-C1: the Settings page sends back the whole config it read, the measure-only placeholder included.
test('R4-C1: a save that echoes the measure-only placeholder beside an invalid stored guard leaves the guard as it is', async (t) => {
  const env = await bootInvalidGuard(t);
  const page = (await env.config()).body;
  assert.equal(page.resourceGuard.enabled, false, 'the page reads the placeholder');
  const r = await env.save({ ...page, archive: { after: 'week' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const file = stored(env);
  assert.equal(file.archive.after, 'week');
  assert.deepEqual(file.resourceGuard, { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB }, 'the placeholder is not stored');
  assert.deepEqual(r.body.resourceGuard, page.resourceGuard, 'the answer shows what the page showed, not the invalid stored value');
  assert.ok(r.body.resourceGuardProblem, 'the save answer still reports the problem');
  assert.equal(r.body.resourceGuardEnforcing, false);
  assert.ok((await env.config()).body.resourceGuardProblem, 'still reported');
});

test('R4-C1: a page save with a changed guard value beside an invalid stored guard stores it and clears the problem', async (t) => {
  const env = await bootInvalidGuard(t);
  const page = (await env.config()).body;
  const r = await env.save({ ...page, resourceGuard: { ...page.resourceGuard, enabled: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuardProblem, null);
  assert.equal(r.body.resourceGuardEnforcing, true);
  assert.equal(stored(env).resourceGuard.enabled, true);
  assert.equal(stored(env).resourceGuard.memoryHardBytes, 2684354560);
});

// R6-I1: the page's form is built on the placeholder, so an edited limit arrives with `enabled: false`.
test('R6-I1: a page save with one changed limit and the guard still off beside an invalid stored guard is refused, nothing is stored', async (t) => {
  const env = await bootInvalidGuard(t);
  const page = (await env.config()).body;
  const r = await env.save({ ...page, resourceGuard: { ...page.resourceGuard, maxLiveSubagents: 5 } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, 'invalid-input');
  assert.match(r.body.error, /switch the guard on/);
  assert.deepEqual(stored(env).resourceGuard, { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB });
  assert.ok((await env.config()).body.resourceGuardProblem, 'still reported');
  // The placeholder minus one key is the same case, not a partial save.
  const { staleSlotSecs: _dropped, ...nearEcho } = page.resourceGuard;
  const near = await env.save({ resourceGuard: nearEcho });
  assert.equal(near.status, 400);
  assert.match(near.body.error, /placeholders with the guard off/);
  // Switched on, the same edit is stored.
  const on = await env.save({ ...page, resourceGuard: { ...page.resourceGuard, maxLiveSubagents: 5, enabled: true } });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(stored(env).resourceGuard.maxLiveSubagents, 5);
  assert.equal(on.body.resourceGuardEnforcing, true);
});

test('R6-I1: only { enabled: false } beside an invalid stored guard stores the defaults switched off', async (t) => {
  const env = await bootInvalidGuard(t);
  const r = await env.save({ resourceGuard: { enabled: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuardProblem, null);
  assert.equal(r.body.resourceGuardEnforcing, false);
  assert.equal(stored(env).resourceGuard.enabled, false);
  assert.equal(stored(env).resourceGuard.memoryHardBytes, 2684354560);
});

// R7-S6: the refusal belongs to the measure-only state. With a good value the page shows the real values.
test('R7-S6: after a good value with the guard off, a limit edit beside a file gone invalid is stored, not refused', async (t) => {
  const env = await boot(t);
  assert.equal((await env.save({ resourceGuard: { enabled: false } })).status, 200);
  fs.writeFileSync(path.join(env.dataDir, 'am-config.json'), JSON.stringify({ resourceGuard: { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB } }));
  const page = (await env.config()).body;
  assert.equal(page.resourceGuard.enabled, false, 'the last good value is shown');
  const r = await env.save({ ...page, resourceGuard: { ...page.resourceGuard, maxLiveSubagents: 6 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(stored(env).resourceGuard.maxLiveSubagents, 6);
  assert.equal(stored(env).resourceGuard.enabled, false);
});

// R8-S2, R9-S5: a refused stale save reads the stored copy through the keeper, so its note is current.
// The old revision is sent with env.call: env.save would GET first, and a GET passes the file through the keeper.
test('R9-S5: a stale save after a hand correction answers 409 with the corrected values, no problem and enforcing', async (t) => {
  const env = await bootInvalidGuard(t);
  const page = (await env.config()).body;
  assert.ok(page.resourceGuardProblem);
  fs.writeFileSync(path.join(env.dataDir, 'am-config.json'), JSON.stringify({ resourceGuard: { maxLiveSubagents: 7 } }));
  const r = await env.call(`/api/config?base=${encodeURIComponent(page.rev)}`, 'PUT', { ...page, archive: { after: 'week' } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.value.resourceGuard.maxLiveSubagents, 7);
  assert.equal(r.body.resourceGuardProblem, null);
  assert.equal(r.body.resourceGuardEnforcing, true);
});

test('R3-I1: a whole valid resourceGuard replaces an invalid stored one and enforcement resumes', async (t) => {
  const env = await bootInvalidGuard(t);
  assert.ok((await env.config()).body.resourceGuardProblem);
  const r = await env.save({ resourceGuard: { enabled: true, maxLiveSubagents: 4, memorySoftBytes: GIB, memoryHardBytes: 2 * GIB, memoryTotalBytes: 4 * GIB, sampleIntervalSecs: 5, staleSlotSecs: 1800 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = (await env.config()).body;
  assert.equal(got.resourceGuardProblem, null);
  assert.equal(got.resourceGuard.enabled, true);
  assert.equal(stored(env).resourceGuard.enabled, true);
});

test('R3-I1: a partial resourceGuard beside an invalid stored one is completed from the defaults, enabled', async (t) => {
  const env = await bootInvalidGuard(t);
  const r = await env.save({ resourceGuard: { maxLiveSubagents: 4 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuard.enabled, true);
  assert.equal(r.body.resourceGuard.maxLiveSubagents, 4);
  assert.equal(r.body.resourceGuard.memoryHardBytes, 2684354560);
  assert.equal(stored(env).resourceGuard.enabled, true);
  assert.equal(r.body.resourceGuardEnforcing, true);
});

test('S13: a file that is not JSON at start measures only and reports readError', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-rg-api-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'am-config.json'), '{ not json');
  const env = await boot(t, root);
  const got = await env.config();
  assert.ok(got.body.readError);
  assert.equal(got.body.resourceGuard.enabled, false);
  assert.ok(got.body.resourceGuardProblem);
});

test('W-1: GET and PUT answers say whether the guard enforces, beside the problem', async (t) => {
  const env = await bootInvalidGuard(t);
  const got = (await env.config()).body;
  assert.ok(got.resourceGuardProblem);
  assert.equal(got.resourceGuardEnforcing, false, 'never good: measure only');
  const put = await env.save({ archive: { after: 'week' } });
  assert.equal(put.body.resourceGuardEnforcing, false);
  assert.ok(put.body.resourceGuardProblem, 'the PUT answer carries the problem');
  const ok = await boot(t);
  assert.equal((await ok.config()).body.resourceGuardEnforcing, true);
  assert.equal((await ok.save({ archive: { after: 'week' } })).body.resourceGuardEnforcing, true);
  fs.writeFileSync(path.join(ok.dataDir, 'am-config.json'), JSON.stringify({ resourceGuard: { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB } }));
  const later = (await ok.config()).body;
  assert.ok(later.resourceGuardProblem);
  assert.equal(later.resourceGuardEnforcing, true, 'the last good settings stay in force');
  const put2 = await ok.save({ archive: { after: 'month' } });
  assert.equal(put2.status, 200, JSON.stringify(put2.body));
  assert.equal(put2.body.resourceGuardEnforcing, true, 'the PUT answer says it enforces, not just that there is no problem');
  // After a good value a save without the key heals the file: the last good settings are written back.
  assert.equal(put2.body.resourceGuardProblem, null);
  assert.equal(stored(ok).resourceGuard.memoryHardBytes, 2684354560);
});

test('S10: a partial save is completed from the stored value, not the defaults', async (t) => {
  const env = await boot(t);
  fs.writeFileSync(path.join(env.dataDir, 'am-config.json'), JSON.stringify({ resourceGuard: { maxLiveSubagents: 4 } }));
  const r = await env.save({ resourceGuard: { sampleIntervalSecs: 7 } });
  assert.equal(r.body.resourceGuard.maxLiveSubagents, 4);
  assert.equal(r.body.resourceGuardProblem, null, 'the key is present in the PUT answer');
  assert.equal(r.body.resourceGuardEnforcing, true, 'no problem: the guard enforces');
  assert.ok('resourceGuardProblem' in r.body);
});

test('R5-S10: a partial resourceGuard beside an invalid stored one is completed from the last good values', async (t) => {
  const env = await boot(t);
  assert.equal((await env.save({ resourceGuard: { maxLiveSubagents: 5 } })).status, 200);
  fs.writeFileSync(path.join(env.dataDir, 'am-config.json'), JSON.stringify({ resourceGuard: { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB } }));
  const r = await env.save({ resourceGuard: { sampleIntervalSecs: 7 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuard.maxLiveSubagents, 5, 'the base is the last good value, not the defaults');
  assert.equal(r.body.resourceGuard.sampleIntervalSecs, 7);
});

test('S12: with the guard in measure-only state a Claude pane starts and its subagent acquires are allowed', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-rg-api-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'am-config.json'), JSON.stringify({ resourceGuard: { memorySoftBytes: 2 * GIB, memoryHardBytes: GIB } }));
  const env = await boot(t, root, { withClaude: true });
  const id = await env.newClaude();
  assert.ok(id);
  for (const key of ['toolu_1', 'toolu_2', 'toolu_3', 'toolu_4']) {
    const r = await env.hook(id, { event: 'acquire', key, parentKey: null });
    assert.equal(r.body.decision, 'allow', JSON.stringify(r.body));
  }
});

// Review R16: the log line that ends a problem names the save when the save replaced the invalid guard,
// also when the save did not send `enabled` (it took the switch from the last good value).
test('a partial save over an invalid stored guard ends the problem, and the log names the save as the source', async (t) => {
  const env = await boot(t);
  assert.equal((await env.save({ resourceGuard: { enabled: true, maxLiveSubagents: 3 } })).status, 200);
  const file = path.join(env.dataDir, 'am-config.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), resourceGuard: { enabled: 'yes' } }));
  assert.ok((await env.config()).body.resourceGuardProblem, 'the server read the invalid value');
  const r = await env.save({ resourceGuard: { maxLiveSubagents: 4 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.resourceGuardProblem, null);
  for (let i = 0; i < 40 && !/a valid resourceGuard is in force/.test(env.log()); i++) await sleep(50);
  assert.match(env.log(), /a valid resourceGuard is in force; the guard is enforcing \(by a settings save\)/);
});

// scripts/am-vibe-spawn-guard-hook.sh against a local fixture AM. The payloads are the ones the it-1
// probe recorded from Vibe 3.2.7 (docs/plans/subagent_memory_guard.plan.md, section 1), except
// `childTool`, which is assumed: a child's own tool call was never recorded.
// The hook runs under stand-in processes named sh, vibe-app-server and vibe-rs: links to the shell.
// Run with: node test/vibe-spawn-guard-hook.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePort } from './free-port.mjs';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'am-vibe-spawn-guard-hook.sh');
const DENY = { decision: 'deny', reason: '3 subagents are alive; wait for one to finish, then retry.', alive: 3, limit: 3, counted: false };
const ALLOW = { decision: 'allow', alive: 1, limit: 3, counted: true };
const ROOT = 'e58f9919-568f-0f97-9b1b-bd2d2ca57707';
const CHILD = 'child-b9cf20b9837302e2e6c2caa2';
const CALL = 'typescript:7:lSo50OW1S:0:tool:0';
const P = {
  spawn: { hook_event_name: 'pre_tool', tool_name: 'agents.spawn', tool_call_id: CALL, session_id: ROOT, parent_session_id: null, tool_input: { name: 'x', message: 'm' } },
  rootTool: { hook_event_name: 'pre_tool', tool_name: 'self.wait', tool_call_id: 'l3LqSDCTz', session_id: ROOT, parent_session_id: null },
  childTool: { hook_event_name: 'pre_tool', tool_name: 'bash', tool_call_id: 'c1', session_id: CHILD, parent_session_id: ROOT },
  childStart: { hook_event_name: 'pre_agent', session_id: CHILD, parent_session_id: ROOT, agent_name: 'x' },
  childStop: { hook_event_name: 'post_agent', session_id: CHILD, parent_session_id: ROOT },
  rootStart: { hook_event_name: 'pre_agent', session_id: ROOT, parent_session_id: null },
  rootStop: { hook_event_name: 'post_agent', session_id: ROOT, parent_session_id: null },
};

async function fixture(t, reply = () => [200, ALLOW]) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const [status, json] = reply(seen.at(-1).body);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  return { port, seen };
}

// Stand-in processes: the kernel names a process after the file it was started from.
const BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-hook-'));
for (const name of ['sh', 'vibe-rs', 'vibe-app-server']) fs.symlinkSync(fs.realpathSync('/bin/sh'), path.join(BIN, name));
process.on('exit', () => fs.rmSync(BIN, { recursive: true, force: true }));
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const V = (name) => q(path.join(BIN, name));
// `; :` keeps each shell alive as the parent of the next one (a lone last command would replace it).
const CHAINS = {
  // the pane root is vibe-rs itself (first launch)
  pane: (hook) => `${V('vibe-rs')} -c ${q(`export AM_PANE_PID=$$; ${V('vibe-app-server')} -c ${q(`${V('sh')} -c ${q(`${hook}; :`)}; :`)}; :`)}`,
  // the pane root is a shell with vibe-rs as its child (a resumed pane)
  resumed: (hook) => `${V('sh')} -c ${q(`export AM_PANE_PID=$$; ${V('vibe-rs')} -c ${q(`${V('vibe-app-server')} -c ${q(`${V('sh')} -c ${q(`${hook}; :`)}; :`)}; :`)}; :`)}`,
  // a `vibe -p` started from the pane's tool shell: its vibe-rs is three levels below the pane root
  nested: (hook) => `${V('vibe-rs')} -c ${q(`export AM_PANE_PID=$$; ${V('vibe-app-server')} -c ${q(`${V('sh')} -c ${q(`${V('vibe-rs')} -c ${q(`${V('vibe-app-server')} -c ${q(`${V('sh')} -c ${q(`${hook}; :`)}; :`)}; :`)}; :`)}; :`)}; :`)}`,
  // not under Vibe at all
  bare: (hook) => `export AM_PANE_PID=$$; ${hook}; :`,
};

let runs = 0;
function runHook(payload, { port, chain = 'pane', env = {}, seenDir }) {
  return new Promise((resolve) => {
    // The chain's shells always end with 0, so the hook's own exit status is written to a file.
    const statusFile = path.join(BIN, `status-${++runs}`);
    const child = spawn('/bin/sh', ['-c', CHAINS[chain](`sh ${q(HOOK)}; echo $? > ${q(statusFile)}`)], {
      env: { PATH: process.env.PATH, AM_ID: 'vibe-1', AM_RUN_ID: 'run-1', AM_PORT: String(port), AM_CLI: 'vibe', ...(seenDir ? { AM_VIBE_SEEN_DIR: seenDir } : {}), ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = ''; let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', () => {
      const raw = fs.readFileSync(statusFile, 'utf8').trim();
      assert.match(raw, /^\d+$/, 'the hook wrote its exit status');
      resolve({ code: Number(raw), out: out.trim(), err: err.trim() });
    });
    child.stdin.on('error', () => {}); // a hook that exits before it reads its payload
    child.stdin.end(JSON.stringify(payload));
  });
}

test('pre_tool for agents.spawn posts acquire; a deny answer prints Vibe\'s deny JSON with the reason', async (t) => {
  const am = await fixture(t, () => [200, DENY]);
  const r = await runHook(P.spawn, am);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(am.seen[0].body, { event: 'acquire', runId: 'run-1', key: CALL, parentKey: null });
  assert.equal(am.seen[0].url, '/api/agents/vibe-1/spawn-guard?from=vibe-1');
  assert.equal(am.seen[0].headers['x-am-request'], '1');
  assert.deepEqual(JSON.parse(r.out), { decision: 'deny', reason: DENY.reason });
});

test('an allowed spawn prints nothing', async (t) => {
  const am = await fixture(t);
  const r = await runHook(P.spawn, am);
  assert.equal(r.out, '');
  assert.equal(am.seen.length, 1);
});

test('pre_tool for another tool by the root posts nothing', async (t) => {
  const am = await fixture(t);
  const r = await runHook(P.rootTool, am);
  assert.equal(r.code, 0);
  assert.equal(am.seen.length, 0);
});

const seenDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vibe-seen-')); t.after(() => { fs.chmodSync(d, 0o700); fs.rmSync(d, { recursive: true, force: true }); }); return d; };

test('pre_tool by a child posts seen with the child session id, and not again within 5 minutes', async (t) => {
  const am = await fixture(t);
  const dir = seenDir(t);
  await runHook(P.childTool, { ...am, seenDir: dir });
  await runHook(P.childTool, { ...am, seenDir: dir });
  assert.deepEqual(am.seen.map((s) => s.body), [{ event: 'seen', runId: 'run-1', key: CHILD }]);
  const marker = path.join(dir, CHILD); // one file per child; an old one lets the next seen through
  assert.ok(fs.existsSync(marker), fs.readdirSync(dir).join(' '));
  const old = new Date(Date.now() - 301_000);
  fs.utimesSync(marker, old, old);
  await runHook(P.childTool, { ...am, seenDir: dir });
  assert.equal(am.seen.length, 2);
});

// Review R11-I3, S3.
test('a seen post that fails leaves no marker, so the next tool call tries again', async (t) => {
  let n = 0;
  const am = await fixture(t, () => (n++ === 0 ? [500, {}] : [200, ALLOW]));
  const dir = seenDir(t);
  await runHook(P.childTool, { ...am, seenDir: dir });
  assert.deepEqual(fs.readdirSync(dir), []);
  await runHook(P.childTool, { ...am, seenDir: dir });
  assert.equal(am.seen.length, 2);
});

test('a marker folder that is a link, or missing, or not given gets no write: seen is posted each time', async (t) => {
  const am = await fixture(t);
  const real = seenDir(t);
  const link = `${real}-link`;
  fs.symlinkSync(real, link);
  t.after(() => fs.rmSync(link, { force: true }));
  for (const dir of [link, path.join(real, 'missing'), undefined]) {
    const before = am.seen.length;
    const a = await runHook(P.childTool, { ...am, seenDir: dir });
    const b = await runHook(P.childTool, { ...am, seenDir: dir });
    assert.equal(am.seen.length, before + 2, String(dir));
    assert.equal(a.code + b.code, 0);
  }
  assert.deepEqual(fs.readdirSync(real), []);
});

test('a marker folder that cannot be written still posts seen and the hook exits 0', { skip: process.getuid?.() === 0 }, async (t) => {
  const am = await fixture(t);
  const dir = seenDir(t);
  fs.chmodSync(dir, 0o500);
  const r = await runHook(P.childTool, { ...am, seenDir: dir });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /cannot write a marker/);
  assert.equal(am.seen.length, 1);
});

test('a child pre_agent posts start and a child post_agent posts stop with the child session id', async (t) => {
  const am = await fixture(t);
  await runHook(P.childStart, am);
  await runHook(P.childStop, am);
  assert.deepEqual(am.seen.map((s) => s.body), [{ event: 'start', runId: 'run-1', key: CHILD }, { event: 'stop', runId: 'run-1', key: CHILD }]);
});

// Review R11-I2: the root's turn start is the hook's sign of life.
test('the root\'s own pre_agent posts hello; its post_agent posts nothing', async (t) => {
  const am = await fixture(t);
  await runHook(P.rootStart, am);
  await runHook(P.rootStop, am);
  assert.deepEqual(am.seen.map((s) => s.body), [{ event: 'hello', runId: 'run-1', key: ROOT }]);
});

test('a hook that is not under vibe-app-server posts nothing and says so on stderr; the silent exits write nothing', async (t) => {
  const am = await fixture(t);
  const r = await runHook(P.spawn, { ...am, chain: 'bare' });
  assert.equal(am.seen.length, 0);
  assert.match(r.err, /not under vibe-app-server and vibe-rs/);
  assert.equal(r.code, 0);
  const nested = await runHook(P.spawn, { ...am, chain: 'nested' });
  const otherCli = await runHook(P.spawn, { ...am, env: { AM_CLI: 'claude' } });
  const rootTool = await runHook(P.rootTool, am);
  assert.equal(nested.err + otherCli.err + rootTool.err, '');
});

test('the script file is executable: hooks.toml runs it directly', () => {
  assert.ok(fs.statSync(HOOK).mode & 0o100);
});

test('an unreachable AM allows the spawn', async () => {
  const port = await freePort(); // nothing listens
  const r = await runHook(P.spawn, { port });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.match(r.err, /the call is allowed/);
});

test('an AM error answer allows the spawn and reports it as unguarded', async (t) => {
  let n = 0;
  const am = await fixture(t, () => (n++ === 0 ? [500, {}] : [200, ALLOW]));
  const r = await runHook(P.spawn, am);
  assert.equal(r.out, '');
  assert.deepEqual(am.seen.map((s) => s.body.event), ['acquire', 'unguarded']);
});

test('a hook whose ancestry is sh, vibe-app-server, vibe-rs under the pane root posts, on a first launch and resumed', async (t) => {
  const am = await fixture(t);
  await runHook(P.spawn, { ...am, chain: 'pane' });
  await runHook(P.spawn, { ...am, chain: 'resumed' });
  assert.equal(am.seen.length, 2);
});

test('a nested vibe-rs whose parent is a tool shell named sh posts nothing; neither does a hook outside Vibe', async (t) => {
  const am = await fixture(t, () => [200, DENY]);
  const nested = await runHook(P.spawn, { ...am, chain: 'nested' });
  const bare = await runHook(P.spawn, { ...am, chain: 'bare' });
  assert.equal(am.seen.length, 0);
  assert.equal(nested.out + bare.out, '');
});

test('a pane of another CLI, or without a run id, posts nothing', async (t) => {
  const am = await fixture(t);
  await runHook(P.spawn, { ...am, env: { AM_CLI: 'claude' } });
  await runHook(P.spawn, { ...am, env: { AM_RUN_ID: '' } });
  assert.equal(am.seen.length, 0);
});

// Review R13-S4: the path every Vibe of this user takes outside Agent Manager.
test('outside Agent Manager the hook exits 0, prints nothing and posts nothing', async (t) => {
  const am = await fixture(t, () => [200, ALLOW]);
  const r = await runHook(P.spawn, { ...am, env: { AM_ID: '' } });
  assert.deepEqual([r.code, r.out, r.err, am.seen.length], [0, '', '', 0]);
});

// scripts/am-spawn-guard-hook.sh against a local fixture AM, with the payloads
// the it-1 probe recorded (docs/plans/subagent_memory_guard.plan.md, section 1).
// Run with: node test/claude-spawn-guard-hook.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePort } from './free-port.mjs';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'am-spawn-guard-hook.sh');
const PANE = String(process.pid); // the hook's "pane root" is this test process
const DENY = { decision: 'deny', reason: '3 subagents are alive; wait for one to finish, then retry.', alive: 3, limit: 3, counted: false };
const ALLOW = { decision: 'allow', alive: 1, limit: 3, counted: true };

// Fixture AM: records every request, answers with `reply(body)` (status, json).
async function fixture(t, reply = () => [200, ALLOW]) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const [status, json] = reply(body);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  return { port, seen };
}

function runHook(payload, { port, env = {} }) {
  return new Promise((resolve) => {
    const child = spawn('sh', [HOOK], {
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: os.tmpdir(),
        AM_ID: 'agent-1', AM_RUN_ID: 'run-1', AM_CLI: 'claude', AM_HOST: '127.0.0.1',
        AM_PORT: String(port), AM_PANE_PID: PANE, CLAUDE_PID: PANE, CLAUDE_CODE_ENTRYPOINT: 'cli', ...env,
      },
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

const pre = (extra = {}) => ({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_01A', tool_input: { prompt: 'x' }, ...extra });

test('PreToolUse posts acquire with the tool_use_id; a deny answer prints Claude\'s deny JSON with the reason', async (t) => {
  const am = await fixture(t, () => [200, DENY]);
  const r = await runHook(pre(), am);
  assert.equal(r.code, 0);
  assert.equal(am.seen.length, 1);
  assert.deepEqual(am.seen[0].body, { event: 'acquire', runId: 'run-1', key: 'toolu_01A', parentKey: null });
  assert.deepEqual(JSON.parse(r.stdout), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: DENY.reason } });
});

test('an allow answer prints nothing and exits 0', async (t) => {
  const am = await fixture(t);
  const r = await runHook(pre(), am);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(am.seen.length, 1);
});

test('a PreToolUse inside a subagent posts that subagent\'s agent_id as parentKey', async (t) => {
  const am = await fixture(t);
  await runHook(pre({ agent_id: 'a1b2c3', agent_type: 'general-purpose' }), am);
  assert.equal(am.seen[0].body.parentKey, 'a1b2c3');
  assert.equal(am.seen[0].body.key, 'toolu_01A');
});

test('every request carries from=$AM_ID and the X-AM-Request header', async (t) => {
  const am = await fixture(t);
  await runHook(pre(), am);
  await runHook({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'x' }, am);
  assert.equal(am.seen.length, 2);
  for (const q of am.seen) {
    assert.equal(q.method, 'POST');
    assert.equal(q.url, '/api/agents/agent-1/spawn-guard?from=agent-1');
    assert.equal(q.headers['x-am-request'], '1');
    assert.match(q.headers['content-type'], /application\/json/);
  }
});

test('SubagentStart posts start and SubagentStop posts stop with the agent_id', async (t) => {
  const am = await fixture(t);
  const a = await runHook({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'general-purpose' }, am);
  const b = await runHook({ hook_event_name: 'SubagentStop', agent_id: 'a1' }, am);
  assert.deepEqual(am.seen.map((q) => q.body), [
    { event: 'start', runId: 'run-1', key: 'a1' },
    { event: 'stop', runId: 'run-1', key: 'a1' },
  ]);
  assert.equal(a.stdout + b.stdout, '');
});

test('PostToolUse and PostToolUseFailure for Agent post settled with the tool_use_id', async (t) => {
  const am = await fixture(t);
  await runHook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_01A', tool_response: { agentId: 'a1', status: 'async_launched' } }, am);
  await runHook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Agent', tool_use_id: 'toolu_01B' }, am);
  await runHook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_01C' }, am);
  assert.deepEqual(am.seen.map((q) => q.body), [
    { event: 'settled', runId: 'run-1', key: 'toolu_01A' },
    { event: 'settled', runId: 'run-1', key: 'toolu_01B' },
  ]);
});

test('Stop posts reconcile with the running subagent ids of background_tasks, and posts nothing when the field is absent', async (t) => {
  const am = await fixture(t);
  await runHook({ hook_event_name: 'Stop', background_tasks: [
    { id: 'a1', type: 'subagent', status: 'running' },
    { id: 'a2', type: 'subagent', status: 'completed' },
    { id: 'b1', type: 'shell', status: 'running' },
    { id: 'a3', type: 'subagent', status: 'running' },
  ] }, am);
  await runHook({ hook_event_name: 'Stop', background_tasks: [] }, am);
  await runHook({ hook_event_name: 'Stop', stop_hook_active: false }, am);
  assert.deepEqual(am.seen.map((q) => q.body), [
    { event: 'reconcile', runId: 'run-1', aliveKeys: ['a1', 'a3'] },
    { event: 'reconcile', runId: 'run-1', aliveKeys: [] },
  ]);
});

test('an unreachable AM allows the spawn, writes one stderr line, exits 0, and tries the unguarded post with the key', async (t) => {
  // A server that fails the acquire (500) and records the unguarded post.
  const am = await fixture(t, (body) => (body.event === 'acquire' ? [500, { error: 'boom' }] : [200, ALLOW]));
  const r = await runHook(pre(), am);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /HTTP 500/);
  assert.deepEqual(am.seen.map((q) => q.body), [
    { event: 'acquire', runId: 'run-1', key: 'toolu_01A', parentKey: null },
    { event: 'unguarded', runId: 'run-1', key: 'toolu_01A' },
  ]);
  // Nothing listens at all: still allow, one line, exit 0.
  const dead = await freePort();
  const r2 = await runHook(pre(), { port: dead });
  assert.equal(r2.code, 0);
  assert.equal(r2.stdout, '');
  assert.equal(r2.stderr.trim().split('\n').length, 1);
  assert.match(r2.stderr, /curl exit 7/); // connection refused
  // An unparseable body is also an allow.
  const junk = http.createServer((q, s) => { s.end('not json'); });
  const port = await freePort();
  await new Promise((res) => junk.listen(port, '127.0.0.1', res));
  t.after(() => new Promise((res) => junk.close(res)));
  const r3 = await runHook(pre(), { port });
  assert.equal(r3.code, 0);
  assert.equal(r3.stdout, '');
});

test('a Claude process that is not the pane\'s own posts nothing', async (t) => {
  const am = await fixture(t, () => [200, DENY]);
  const strangers = [
    { CLAUDE_PID: '999999' }, // not the pane and not its child
    { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' },
    { AM_PANE_PID: '' },
    { AM_RUN_ID: '' },
    { AM_CLI: 'vibe' },
    { AM_ID: 'bad id;' },
  ];
  for (const env of strangers) {
    const r = await runHook(pre(), { port: am.port, env });
    assert.equal(r.code, 0, JSON.stringify(env));
    assert.equal(r.stdout, '', JSON.stringify(env));
  }
  assert.equal(am.seen.length, 0);
});

test('the real readSidecar returns the ids of a whole sidecar and null for a missing or half-written one', async () => {
  const { createSubagentPorts } = await import('../src/subagent-ports.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-sidecar-'));
  try {
    const transcript = path.join(root, 'conv.jsonl');
    const dir = path.join(root, 'conv', 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent-whole.meta.json'), JSON.stringify({ toolUseId: 'toolu_9', parentAgentId: 'p1', agentType: 'x' }));
    fs.writeFileSync(path.join(dir, 'agent-main.meta.json'), JSON.stringify({ toolUseId: 'toolu_8' }));
    fs.writeFileSync(path.join(dir, 'agent-half.meta.json'), '{"toolUseId":"toolu_');
    fs.writeFileSync(path.join(dir, 'agent-whole.jsonl'), '{}\n');
    fs.utimesSync(path.join(dir, 'agent-whole.jsonl'), 1700000000, 1700000000);
    const ports = createSubagentPorts({ locate: async () => ({ path: transcript }) });
    const s = { id: 'x' };
    assert.deepEqual(await ports.readSidecar(s, 'whole'), { toolUseId: 'toolu_9', parentAgentId: 'p1' });
    assert.deepEqual(await ports.readSidecar(s, 'main'), { toolUseId: 'toolu_8', parentAgentId: null });
    assert.equal(await ports.readSidecar(s, 'half'), null);
    assert.equal(await ports.readSidecar(s, 'missing'), null);
    assert.equal(await ports.readSidecar(s, '../etc'), null);
    assert.equal(await ports.readLastWrote(s, 'whole'), 1700000000000);
    assert.equal(await ports.readLastWrote(s, 'missing'), null);
    const none = createSubagentPorts({ locate: async () => null });
    assert.equal(await none.readSidecar(s, 'whole'), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an empty agent_id on SubagentStart or SubagentStop posts nothing and writes one stderr line (review S5)', async (t) => {
  const am = await fixture(t);
  for (const event of ['SubagentStart', 'SubagentStop']) {
    const r = await runHook({ hook_event_name: event, agent_type: 'x' }, am);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
    assert.match(r.stderr, /agent_id/);
  }
  assert.equal(am.seen.length, 0);
});

test('a jq that cannot build the body writes one stderr line and allows (review S5)', async (t) => {
  const am = await fixture(t);
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'jq-shim-'));
  t.after(() => fs.rmSync(shim, { recursive: true, force: true }));
  const real = (await import('node:child_process')).execFileSync('sh', ['-c', 'command -v jq']).toString().trim();
  fs.writeFileSync(path.join(shim, 'jq'), `#!/bin/sh\n[ "$1" = "-nc" ] && exit 5\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const r = await runHook(pre(), { ...am, env: { PATH: `${shim}:${process.env.PATH}` } });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.match(r.stderr, /body/);
  assert.equal(am.seen.length, 0);
});

test('a 200 answer with an unreadable body on an acquire allows with one stderr line and one unguarded report (review S5)', async (t) => {
  const am = await fixture(t, () => [200, 'not an answer']);
  const r = await runHook(pre(), am);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.deepEqual(am.seen.map((q) => q.body.event), ['acquire', 'unguarded']);
  assert.equal(am.seen[1].body.key, 'toolu_01A');
});

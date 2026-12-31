// The real prepare -> create -> scan path for each target CLI. Only the outer ports are fakes;
// the job is never built by hand, so a field prepare returns and create drops shows up here.
// Run with: node test/delegation-pipeline.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';

process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'deleg-pipeline-'));
process.env.DATA_DIR = path.join(process.env.HOME, 'data');

const {Delegations, traceCheckpoint, hash, inputText} = await import('../src/delegations.js');
const {makePrepare} = await import('../src/delegation-ports.js');

const SESSION = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';
const line = r => JSON.stringify(r) + '\n';
const old = {
  claude: {type: 'assistant', message: {content: [{type: 'text', text: 'old'}], stop_reason: 'end_turn'}},
  cursor: {role: 'assistant', message: {content: [{type: 'text', text: 'old'}]}},
  vibe: {type: 'action_result', payload: {result: {result: {finish_reason: 'stop', parts: [{content: [{type: 'text', text: 'old'}]}]}}}},
};
const records = {
  claude: {
    user: t => ({type: 'user', message: {content: t}}),
    end: [{type: 'assistant', message: {content: [{type: 'text', text: 'claude done'}], stop_reason: 'end_turn'}}],
  },
  cursor: {
    user: t => ({role: 'user', message: {content: [{type: 'text', text: `<timestamp>Tuesday, Nov 3, 2026, 5:44 PM (UTC)</timestamp>\n<user_query>\n${t}\n</user_query>`}]}}),
    end: [{role: 'assistant', message: {content: [{type: 'text', text: 'cursor done'}]}}, {type: 'turn_ended', status: 'success'}],
  },
  vibe: {
    user: t => ({type: 'core_input', payload: {input: {type: 'user_message', content: [{type: 'text', text: t}]}}}),
    end: [{type: 'action_result', payload: {result: {result: {finish_reason: 'stop', parts: [{content: [{type: 'text', text: 'vibe done'}]}]}}}}],
  },
};

function harness(t, cli) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deleg-pipeline-run-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  let file;
  if (cli === 'vibe') {
    const dir = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified', SESSION, 'journal');
    fs.mkdirSync(dir, {recursive: true});
    file = path.join(dir, '0000000000000001.jsonl');
  } else file = path.join(root, 'trace.jsonl');
  fs.writeFileSync(file, line(old[cli]));
  const panes = {
    parent: {id: 'parent', name: 'boss', cli: 'claude'},
    target: {id: 'target', name: 'worker', cli, ...(cli !== 'claude' ? {sessionUuid: SESSION} : {})},
  };
  const state = {parent: 'working', target: 'waiting'};
  let notifications = 0;
  const prepare = makePrepare({
    store: {get: id => panes[id]}, shared: () => false,
    codexInput: {context() {}, agentSource: id => ({id, name: panes[id].name})},
    state: async id => state[id], refreshCursorPin() {}, refreshVibePin() {},
    sharedCodexRollout: async () => null, cursorTranscriptPath: async () => file, vibeTranscriptPath: async () => file,
    traceLocation: async () => ({path: file}), traceCheckpoint,
  });
  const d = new Delegations({
    dir: path.join(root, 'journal'), identity: id => 'id-' + id, state: async id => state[id],
    assertWritable() {}, now: () => 1000, prepare,
    dispatch: async (j, payload) => {fs.appendFileSync(file, line(records[cli].user(`[message from boss:] ${payload}`)));},
    notify: async () => {notifications++; return {ok: true, queued: true};},
  });
  return {d, file, state, panes, notified: () => notifications, root};
}

test("a Vibe target's job keeps the pin that prepare returned and completes from the child's journal", async t => {
  const cli = 'vibe';
  const h = harness(t, cli);
  const {id} = await h.d.create('parent', 'target', {requestId: randomUUID(), text: 'review the diff'});
  const job = h.d.jobs.get(id);
  assert.equal(job.vibe?.session, SESSION);
  assert.equal(job.vibe?.chat, SESSION);
  for (const r of records.vibe.end) fs.appendFileSync(h.file, line(r));
  await h.d.tick();
  assert.equal(h.d.get(id, 'parent').outcome, 'completed');
  assert.equal(h.d.get(id, 'parent').result, 'vibe done');
  h.state.parent = 'waiting';
  await h.d.tick();
  assert.equal(h.notified(), 1);
});

test('a Claude target and a Cursor target complete through the same prepare, create, scan path', async t => {
  for (const cli of ['claude', 'cursor']) {
    const h = harness(t, cli);
    const {id} = await h.d.create('parent', 'target', {requestId: randomUUID(), text: 'review the diff'});
    await h.d.tick();
    assert.equal(h.d.get(id, 'parent').outcome, null, cli);
    for (const r of records[cli].end) fs.appendFileSync(h.file, line(r));
    await h.d.tick();
    assert.equal(h.d.get(id, 'parent').outcome, 'completed', cli);
    h.state.parent = 'waiting';
    await h.d.tick();
    assert.equal(h.notified(), 1, cli);
  }
});

test('a Vibe job with no pinned session ends uncertain with a trace reason instead of watching', async t => {
  const h = harness(t, 'vibe');
  h.d.prepare = async () => ({cli: 'vibe', tier: 'transcript', expectedText: 'x', vibe: undefined});
  const {id} = await h.d.create('parent', 'target', {requestId: randomUUID(), text: 'review'});
  await h.d.tick();
  const view = h.d.get(id, 'parent');
  assert.equal(view.outcome, 'uncertain');
  assert.match(view.outcomeReason, /^trace-unavailable-or-changed/);
});

test("a denied spawn in the child's transcript leaves the delegation completed, not uncertain", async t => {
  const h = harness(t, 'claude');
  const {id} = await h.d.create('parent', 'target', {requestId: randomUUID(), text: 'review the diff'});
  const fixture = fs.readFileSync(new URL('./fixtures/claude-denied-spawn.jsonl', import.meta.url), 'utf8');
  fs.appendFileSync(h.file, fixture.endsWith('\n') ? fixture : fixture + '\n');
  await h.d.tick();
  assert.equal(h.d.get(id, 'parent').outcome, null);
  for (const r of records.claude.end) fs.appendFileSync(h.file, line(r));
  await h.d.tick();
  const view = h.d.get(id, 'parent');
  assert.equal(view.outcome, 'completed');
  assert.equal(view.result, 'claude done');
});

// The record kinds and their order are those of a live Vibe 3.2.7 journal (2026-12-26); the deny output and the
// failed tool result are hand-built, because no live denial was recorded yet. After the turn's last completion
// Vibe writes the post_agent hook's records, as the live journal does.
test("a denied spawn in a Vibe child's journal leaves the delegation completed, not uncertain", async t => {
  const h = harness(t, 'vibe');
  const {id} = await h.d.create('parent', 'target', {requestId: randomUUID(), text: 'review the diff'});
  fs.appendFileSync(h.file, fs.readFileSync(new URL('./fixtures/vibe-denied-spawn.jsonl', import.meta.url), 'utf8'));
  await h.d.tick();
  assert.equal(h.d.get(id, 'parent').outcome, null, 'the turn still runs after the denial');
  const turnEnd = {action_id: 'a9', type: 'hook_completed', result: {hook: 'post_agent_turn', output: {type: 'accept'}}};
  for (const r of [...records.vibe.end,
    {type: 'action_result', payload: {action_id: 'a9', state: 'succeeded', result: turnEnd}},
    {type: 'core_input', payload: {input: {input_id: 9, protocol_version: 1, command: turnEnd}}}]) fs.appendFileSync(h.file, line(r));
  await h.d.tick();
  const view = h.d.get(id, 'parent');
  assert.equal(view.outcome, 'completed', view.outcomeReason);
  assert.equal(view.result, 'Spawning a helper.vibe done');
});

test('a Vibe permission request blocks the delegation only after a minute without an answer', async t => {
  const h = harness(t, 'vibe');
  let now = 1000;
  h.d.now = () => now;
  const asked = {type: 'callback_registered', payload: {callback_id: 'a1', kind: 'approval', routing: {callbackId: 'a1', createdAt: 1000}}};
  const {id} = await h.d.create('parent', 'target', {requestId: randomUUID(), text: 'review the diff'});
  fs.appendFileSync(h.file, line(asked));
  h.state.target = 'input-required'; // the pane shows the request at once
  await h.d.tick();
  now = 60_999;
  await h.d.tick();
  assert.equal(h.d.get(id, 'parent').outcome, null);
  now = 61_000;
  await h.d.tick();
  const view = h.d.get(id, 'parent');
  assert.equal(view.outcome, 'blocked');
  assert.equal(view.outcomeReason, 'input-required');
});

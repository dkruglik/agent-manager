// Idle stop (F11, REQ-9) through the real server with fake panes: the setting in /api/config, the
// ports the timer reads, and what keeps a pane. Nothing real runs: a pane's processes are files
// under a fake /proc, and the server's clock is moved by a test port.
// Run with: node test/idle-stop-http.test.mjs
import './kill-guard.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { runSuite, sleep, startServer } from './fake-pane-server.mjs';

const DAY = 24 * 3600_000;
const ROLLOUT = { id: 'codex-with', bare: 'codex-without' };
const questions = fs.mkdtempSync(path.join(os.tmpdir(), 'am-idle-questions-')); // the CLIs' input-required markers
let server, proc, nextPid = 5_000_000; // above pid_max: no such process can exist

const seeded = (id, extra) => ({ id, name: id, cli: 'codex', path: id, sessionUuid: crypto.randomUUID(), codexSessionId: crypto.randomUUID(), everStarted: true, createdAt: new Date().toISOString(), ...extra });
const prepare = ({ tmp, dataDir, bin }) => {
  for (const name of ['vibe', 'cursor-agent']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const rollout = path.join(tmp, 'rollout.jsonl');
  fs.writeFileSync(rollout, '{}\n');
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify([
    seeded(ROLLOUT.id, { codexRollout: rollout }), seeded(ROLLOUT.bare, {}),
  ]));
};

// ---------- the fake /proc ----------
function processEntry(pid, { ppid = 1, pgrp = pid, sid = pid, argv, marker }) {
  const dir = path.join(proc, String(pid));
  fs.mkdirSync(path.join(dir, 'fd'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'stat'), `${pid} (x) S ${ppid} ${pgrp} ${sid} ${'0 '.repeat(15)}${pid} 0`);
  fs.writeFileSync(path.join(dir, 'cmdline'), argv.map((arg) => `${arg}\0`).join(''));
  fs.writeFileSync(path.join(dir, 'environ'), marker ? `AM_LAUNCH=${marker}\0` : '');
}
const child = (pane, argv, extra = {}) => {
  const pid = ++nextPid;
  processEntry(pid, { ppid: pane.pid, sid: pane.pid, argv, marker: pane.runId(), ...extra });
  return pid;
};

// ---------- panes ----------
/** Starts the session's pane on a pid whose root process is `argv`. */
async function launch(id, argv, how) {
  const pid = ++nextPid;
  processEntry(pid, { argv });
  await server.tell({ nextPid: pid });
  await how(id);
  return { id, pid, runId: () => server.stored(id).lastRunIds.at(-1) };
}
const attach = (id, { keep = false } = {}) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?session=${id}&cols=80&rows=24`, { headers: { 'x-am-request': '1' } });
  ws.once('error', reject);
  ws.once('message', () => {
    if (keep) return resolve(ws);
    ws.once('close', () => resolve(null));
    ws.close();
  });
});
// A new session with no prompt starts nothing until its terminal is opened.
async function create(cli, argv = [cli]) {
  const res = await server.api('POST', '/api/sessions', { cli });
  assert.ok(res.status < 300, `create ${cli}: ${res.status} ${JSON.stringify(res.body)}`);
  return launch(res.body.id, argv, attach);
}
const transcript = (id) => {
  const dir = path.join(server.home, 'claude', 'projects', 'p');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${server.stored(id).sessionUuid}.jsonl`), '{}\n');
};
async function claude() {
  const pane = await create('claude');
  transcript(pane.id);
  return pane;
}
const vibeFolder = (id) => fs.mkdirSync(path.join(server.home, '.vibe', 'logs', 'session', 'unified', server.stored(id).sessionUuid), { recursive: true });

// ---------- the timer ----------
const stops = (id) => server.log().split(`[idle-stop] stopped ${id} `).length - 1;
const sweep = async () => {
  assert.equal((await server.tell({ sweep: true })).idleTimer, true, 'the server started no idle timer');
  await sleep(150);
};
/** Which of the panes one more pass stops. */
async function swept(panes) {
  assert.equal((await setting('24h')).status, 200);
  const before = Object.entries(panes).map(([name, p]) => [name, p.id, stops(p.id)]);
  await sweep();
  return before.filter(([, id, n]) => stops(id) > n).map(([name]) => name).sort();
}
const later = (ms) => server.tell({ offset: ms });
const setting = async (after) => {
  const now = await server.api('GET', '/api/config');
  return server.api('PUT', `/api/config?base=${encodeURIComponent(now.body.rev ?? '')}`, { ...now.body, idleStop: after === undefined ? undefined : { after } });
};
const agentPost = (route, from, body) => server.api('POST', `${route}?from=${from}`, body, from);

const tests = [
  ['GET and PUT /api/config carry idleStop', async () => {
    assert.deepEqual((await server.api('GET', '/api/config')).body.idleStop, { after: 'never' });
    const put = await setting('72h');
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(put.body.idleStop, { after: '72h' });
    const kept = await setting(undefined);
    assert.deepEqual(kept.body.idleStop, { after: '72h' }, `a save without it keeps it: ${kept.status} ${JSON.stringify(kept.body).slice(0, 400)}`);
    for (const bad of [{ after: '1h' }, { after: 1 }, {}, 'never', null]) {
      const res = await server.api('PUT', '/api/config', { idleStop: bad });
      assert.equal(res.status, 400, `${JSON.stringify(bad)}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    const stale = await server.api('PUT', '/api/config?base=stale', { idleStop: { after: '6h' } });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.deepEqual(stale.body.value.idleStop, { after: '72h' });
    const file = path.join(server.dataDir, 'am-config.json');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(stored.idleStop, { after: '72h' });
    fs.writeFileSync(file, JSON.stringify({ ...stored, idleStop: { after: 'soon' } }));
    assert.deepEqual((await server.api('GET', '/api/config')).body.idleStop, { after: 'never' }, 'an invalid stored value');
    assert.equal((await setting('never')).status, 200);
  }],

  ['never stops nothing; an idle pane past the time is stopped once', async () => {
    const pane = await claude();
    await later(3 * DAY + 3600_000);
    await sweep();
    assert.equal(stops(pane.id), 0, 'never');
    await setting('24h');
    await later(23 * 3600_000);
    await sweep();
    assert.equal(stops(pane.id), 0, 'not yet');
    await later(25 * 3600_000);
    await sweep();
    await sweep();
    assert.equal(stops(pane.id), 1);
    assert.match(server.log(), new RegExp(`\\[idle-stop\\] stopped ${pane.id} after 24h idle`));
    await later(0);
  }],

  ['the next prompt starts a pane that idle stop ended, on its own conversation', async () => {
    const pane = await claude();
    const first = pane.runId(), conversation = server.stored(pane.id).sessionUuid;
    await later(25 * 3600_000);
    assert.deepEqual(await swept({ pane }), ['pane']);
    await later(0);
    // A restarted pane first takes its saved history back, which outlasts the fake server's short readiness wait.
    const again = await launch(pane.id, ['claude'], async (id) => {
      const res = await server.api('POST', `/api/agents/${id}/prompt?from=${ROLLOUT.id}`, { text: 'back to work' }, ROLLOUT.id);
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });
    assert.notEqual(again.runId(), first, 'a new launch');
    assert.equal(server.stored(pane.id).sessionUuid, conversation);
    assert.ok((await server.typed(pane.id)).includes('back to work'), 'the prompt is typed into it');
  }],

  ['a pin, a pinned group, a viewer, a delegation, a queued prompt, a subagent keep a pane', async () => {
    const panes = {};
    for (const name of ['control', 'pinned', 'grouped', 'mate', 'viewed', 'parent', 'target', 'sender', 'busy', 'subagent']) panes[name] = await claude();
    assert.equal((await server.api('POST', `/api/sessions/${panes.pinned.id}/pin`, {})).status, 200);
    const moved = await server.api('POST', '/api/move', { ref: `s:${panes.grouped.id}`, to: { kind: 'pair', sessionId: panes.mate.id } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const group = (await server.api('GET', '/api/tree')).body.groups.find((g) => g.sessionIds?.includes(panes.grouped.id));
    assert.equal((await server.api('POST', `/api/groups/${group.id}/pin`, {})).status, 200);
    const viewer = await attach(panes.viewed.id, { keep: true });
    const job = await agentPost(`/api/agents/${panes.target.id}/prompt`, panes.parent.id, { completion: 'notify', requestId: crypto.randomUUID(), text: 'work' });
    assert.equal(job.status, 202, JSON.stringify(job.body));
    // Text left on its input line: a queued prompt to it waits in the outbox.
    const typing = await attach(panes.busy.id, { keep: true });
    typing.send(JSON.stringify({ t: 'i', d: 'half a thought' }));
    await server.until(async () => (await server.typed(panes.busy.id)).includes('half a thought'), 'the typing');
    typing.close();
    const row = await agentPost(`/api/agents/${panes.busy.id}/prompt`, panes.sender.id, { requestId: crypto.randomUUID(), text: 'queued' });
    assert.equal(row.body.delivery?.state, 'pending', JSON.stringify(row.body));
    const hook = (body) => agentPost(`/api/agents/${panes.subagent.id}/spawn-guard`, panes.subagent.id, { runId: panes.subagent.runId(), key: 'k', ...body });
    assert.equal((await hook({ event: 'acquire' })).body.decision, 'allow');

    await later(25 * 3600_000);
    assert.deepEqual(await swept(panes), ['control']);

    // Without the block each of them is stopped, so the block was the reason.
    await server.api('POST', `/api/sessions/${panes.pinned.id}/unpin`, {});
    await server.api('POST', `/api/groups/${group.id}/unpin`, {});
    viewer.close();
    await server.until(async () => (await server.api('GET', '/api/agents')).status === 200, 'the viewer to leave');
    await sleep(200);
    assert.equal((await hook({ event: 'settled' })).status, 200);
    assert.deepEqual(await swept(panes), ['grouped', 'mate', 'pinned', 'subagent', 'viewed']);
    await later(0);
  }],

  ['a prompt, also one that could not be typed, starts the idle time again', async () => {
    const quiet = await claude(), prompted = await claude(), sender = await claude();
    // Text left on the input line: the prompt is refused before anything of it is typed.
    const viewer = await attach(prompted.id, { keep: true });
    viewer.send(JSON.stringify({ t: 'i', d: 'half a thought' }));
    await server.until(async () => (await server.typed(prompted.id)).includes('half a thought'), 'the typing');
    viewer.close();
    await later(25 * 3600_000);
    const res = await agentPost(`/api/agents/${prompted.id}/prompt`, sender.id, { text: 'hello' });
    assert.equal(res.body.code, 'input-line-busy', JSON.stringify(res.body));
    // The line is empty again, so only the time of that prompt can keep the pane.
    await server.tell({ calm: prompted.id });
    await sleep(400);
    assert.deepEqual(await swept({ quiet, prompted }), ['quiet']);
    await later(0);
  }],

  ['a draft on the input line, and a prompt AM could not confirm, keep a pane', async () => {
    const control = await claude(), draft = await claude(), newline = await claude(), unconfirmed = await claude(), sender = await claude();
    const viewer = await attach(draft.id, { keep: true });
    viewer.send(JSON.stringify({ t: 'i', d: 'half a thought' }));
    await server.until(async () => (await server.typed(draft.id)).includes('half a thought'), 'the typing');
    // Shift+Enter, as the web terminal sends it (terminalKeys.ts): a new line in the draft, no submit.
    viewer.send(JSON.stringify({ t: 'i', d: '\x1b\r' }));
    await server.until(async () => (await server.typed(draft.id)).endsWith('\x1b\r'), 'the new line');
    // Ctrl+J sends a line feed: a new line too.
    const ctrlJ = await attach(newline.id, { keep: true });
    for (const d of ['half a thought', '\n']) ctrlJ.send(JSON.stringify({ t: 'i', d }));
    await server.until(async () => (await server.typed(newline.id)).endsWith('\n'), 'the Ctrl+J');
    ctrlJ.close();
    viewer.close();
    // Nothing of what AM types shows, so the line reads empty; the text may still be painted later.
    await server.tell({ mute: unconfirmed.id });
    const res = await agentPost(`/api/agents/${unconfirmed.id}/prompt`, sender.id, { text: 'hello' });
    assert.equal(res.body.code, 'input-not-confirmed', JSON.stringify(res.body));
    await sleep(400);
    await later(25 * 3600_000);
    assert.deepEqual(await swept({ control, draft, newline, unconfirmed }), ['control']);
    const before = await server.typed(draft.id);
    const prompt = await agentPost(`/api/agents/${draft.id}/prompt`, sender.id, { text: 'hello' });
    assert.equal(prompt.body.code, 'input-line-busy', JSON.stringify(prompt.body));
    assert.equal(await server.typed(draft.id), before, 'nothing of the prompt is typed');
    await later(0);
  }],

  ['Enter in an agent pane, and a line feed in a shell, leave no draft behind', async () => {
    const control = await claude(), entered = await claude(), shell = await create('shell');
    const viewer = await attach(entered.id, { keep: true });
    for (const d of ['half a thought', '\r']) viewer.send(JSON.stringify({ t: 'i', d }));
    await server.until(async () => (await server.typed(entered.id)).endsWith('\r'), 'the Enter');
    viewer.close();
    await sleep(400);
    // A line that cannot be read keeps a pane only while something typed may still be on it.
    await server.tell({ unreadable: entered.id });
    await later(25 * 3600_000);
    assert.deepEqual(await swept({ control, entered }), ['control', 'entered']);
    await server.tell({ unreadable: null });
    await later(0);
    // The fake screen still shows the text after a line feed, which a shell would have run.
    const typing = await attach(shell.id, { keep: true });
    for (const d of ['half a command', '\n']) typing.send(JSON.stringify({ t: 'i', d }));
    await server.until(async () => (await server.typed(shell.id)).endsWith('\n'), 'the line feed');
    typing.close();
    const prompt = await server.api('POST', `/api/sessions/${shell.id}/input`, { text: 'echo next' });
    assert.equal(prompt.status, 200, JSON.stringify(prompt.body));
    assert.ok((await server.typed(shell.id)).includes('echo next'));
  }],

  ['a line that cannot be read keeps the pane, though nothing was seen on it', async () => {
    const control = await claude(), hidden = await claude();
    const viewer = await attach(hidden.id, { keep: true });
    viewer.send(JSON.stringify({ t: 'i', d: 'x' }));
    await server.until(async () => (await server.typed(hidden.id)).includes('x'), 'the typing');
    viewer.close();
    await server.tell({ calm: hidden.id }); // the line reads empty again
    await sleep(400);
    await server.tell({ unreadable: hidden.id });
    await later(25 * 3600_000);
    assert.deepEqual(await swept({ control, hidden }), ['control']);
    await server.tell({ unreadable: null });
    assert.deepEqual(await swept({ hidden }), ['hidden'], 'the failing read was the reason');
    await later(0);
  }],

  ['a pane with an open question is kept, though its screen is at rest', async () => {
    const control = await claude(), asking = await claude();
    const marker = path.join(questions, `${asking.id}.json`);
    fs.writeFileSync(marker, JSON.stringify({ amId: asking.id, runId: asking.runId(), cli: 'claude', kind: 'question', source: 'claude-notification', at: Date.now() }));
    await later(25 * 3600_000);
    assert.deepEqual(await swept({ control, asking }), ['control']);
    fs.rmSync(marker);
    assert.deepEqual(await swept({ asking }), ['asking'], 'the question was the reason');
    await later(0);
  }],

  ['a resting Vibe pane with its app server is stopped; another process of the launch keeps it', async () => {
    const panes = {};
    for (const name of ['resting', 'server', 'folderless', 'earlier']) panes[name] = await create('vibe', ['/usr/local/bin/vibe', '--trust']);
    for (const name of ['resting', 'server', 'earlier']) vibeFolder(panes[name].id);
    const appServer = (pane) => child(pane, ['vibe-app-server'], { marker: null });
    for (const name of ['resting', 'server', 'folderless']) appServer(panes[name]);
    child(panes.server, ['node', '/srv/mcp-server.js']);
    child(panes.server, ['node', '/srv/node_modules/.bin/vite']);
    // A nohup job of an earlier launch: parent 1, its own group and session, only its marker.
    const first = panes.earlier.runId();
    await server.tell({ keep: true }); // the stop's sweep leaves the id, as when a job of the launch survives it
    assert.equal((await server.api('POST', `/api/sessions/${panes.earlier.id}/stop`, {})).status, 200);
    await server.until(async () => (await server.api('GET', '/api/agents')).body.agents.find((a) => a.id === panes.earlier.id)?.state === 'stopped', 'the first launch to end');
    await server.tell({ keep: false });
    const job = ++nextPid;
    processEntry(job, { argv: ['sleep', '600'], marker: first });
    panes.earlier = await launch(panes.earlier.id, ['/usr/local/bin/vibe'], attach);
    appServer(panes.earlier);
    await later(25 * 3600_000);
    assert.deepEqual(await swept(panes), ['resting']);
    fs.rmSync(path.join(proc, String(job)), { recursive: true });
    assert.deepEqual(await swept(panes), ['earlier']);
    await later(0);
  }],

  ['Codex is stopped only with its rollout, Cursor only with its pinned chat open', async () => {
    const panes = {
      rollout: await launch(ROLLOUT.id, ['codex'], attach),
      bare: await launch(ROLLOUT.bare, ['codex'], attach),
      open: await create('cursor', ['cursor-agent']),
      unread: await create('cursor', ['cursor-agent']),
      other: await create('cursor', ['cursor-agent']),
    };
    const hold = (pane, chat) => {
      const db = path.join(server.home, '.cursor', 'chats', 'a'.repeat(32), chat, 'store.db');
      fs.mkdirSync(path.dirname(db), { recursive: true });
      fs.writeFileSync(db, '');
      fs.symlinkSync(db, path.join(proc, String(pane.pid), 'fd', '3'));
    };
    hold(panes.open, server.stored(panes.open.id).sessionUuid);
    hold(panes.other, crypto.randomUUID());
    await later(25 * 3600_000);
    assert.deepEqual(await swept(panes), ['open', 'rollout']);
    await later(0);
  }],

  ['a pane whose session is being deleted is kept', async () => {
    // Codex: no subagent count, so nothing else keeps it (a Claude pane being stopped is kept for that).
    const pane = { id: ROLLOUT.id };
    assert.equal((await setting('24h')).status, 200);
    assert.equal((await server.api('POST', `/api/sessions/${pane.id}/archive`, {})).status, 200);
    await launch(pane.id, ['codex'], attach);
    await server.tell({ hold: true, stubborn: pane.id }); // the pane outlives the delete's hangup
    const deleted = server.api('DELETE', `/api/sessions/${pane.id}`);
    await sleep(300);
    await later(25 * 3600_000);
    const before = stops(pane.id); // an earlier test stopped this session once
    await sweep();
    assert.equal(stops(pane.id), before);
    await server.tell({ hold: false, yielding: pane.id });
    const gone = await deleted;
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    await later(0);
  }],

  ['a Claude pane whose spawn hook is not installed is kept: its count says nothing', async () => {
    const hooked = server, fake = proc;
    // No config dir: no hooks are installed, and Claude keeps its transcripts under HOME.
    server = await startServer({ env: { CLAUDE_CONFIG_DIR: '' } });
    try {
      proc = path.join(server.tmp, 'proc');
      fs.mkdirSync(proc);
      await server.tell({ procRoot: proc });
      const pane = await create('claude');
      const dir = path.join(server.home, '.claude', 'projects', 'p');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${server.stored(pane.id).sessionUuid}.jsonl`), '{}\n');
      await later(25 * 3600_000);
      assert.deepEqual(await swept({ pane }), []);
    } finally {
      await server.stop();
      server = hooked;
      proc = fake;
    }
  }],

  ['a Vibe pane whose spawn hook is not installed is kept: its subagents run inside its app server', async () => {
    const hooked = server, fake = proc;
    server = await startServer({ prepare, env: { VIBE_HOME: '', AM_VIBE_SPAWN_GUARD: '0' } });
    try {
      proc = path.join(server.tmp, 'proc');
      fs.mkdirSync(proc);
      await server.tell({ procRoot: proc });
      const pane = await create('vibe', ['/usr/local/bin/vibe']);
      vibeFolder(pane.id);
      await later(25 * 3600_000);
      assert.deepEqual(await swept({ pane }), []);
    } finally {
      await server.stop();
      server = hooked;
      proc = fake;
    }
  }],

  ['with the delegation store or the outbox down, an idle pane is kept', async () => {
    const hooked = server, fake = proc;
    for (const store of ['delegations', 'agent-outbox', null]) {
      server = await startServer({
        prepare: ({ dataDir }) => { if (store) fs.writeFileSync(path.join(dataDir, store), 'not a folder'); },
        env: { AM_VIBE_SPAWN_GUARD: '', AM_ID: '' },
      });
      try {
        proc = path.join(server.tmp, 'proc');
        fs.mkdirSync(proc);
        await server.tell({ procRoot: proc });
        const pane = await claude();
        await later(25 * 3600_000);
        assert.deepEqual(await swept({ pane }), store ? [] : ['pane'], store || 'with both up it is stopped');
      } finally {
        await server.stop();
        server = hooked;
        proc = fake;
      }
    }
  }],

  ['shutdown stops the timer', async () => {
    await server.tell({ shutdown: true });
    await server.until(() => server.log().includes('[test] idle timer cleared'), 'the timer to be cleared');
  }],
];

await runSuite(tests, {
  async before() {
    server = await startServer({ prepare, env: { AM_INPUT_READY_TIMEOUT_MS: '15000', AM_PASTE_SHOWN_TIMEOUT_MS: '500', AM_INPUT_REQUIRED_DIR: questions, AM_VIBE_SPAWN_GUARD: '', AM_ID: '', VIBE_HOME: '', CURSOR_CONFIG_DIR: '' } });
    proc = path.join(server.tmp, 'proc');
    fs.mkdirSync(proc);
    await server.tell({ procRoot: proc });
  },
  after: async () => { await server?.stop(); fs.rmSync(questions, { recursive: true, force: true }); },
});

// The real server with fake panes (runner.setTestPorts), for route suites: no CLI process starts.
// Import kill-guard.mjs before this.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { nativeFetch } from './native-client.mjs';
import { freePort } from './free-port.mjs';

// Loaded into the server with --import; the ports are installed on the first IPC message.
const hook = (runnerUrl) => `
  import fs from 'node:fs';
  import { ApiError } from ${JSON.stringify(new URL('api-errors.js', runnerUrl).href)};
  let fail = false, screen = 'ready', ticker = null, held = null, keep = false, sweeps = 0, stall = null, writeFail = null;
  const stubborn = new Set(); // panes a kill does not end
  const stalled = []; // reads of a path holding \`stall\`, waiting
  const realOpen = fs.promises.open;
  fs.promises.open = async (file, ...rest) => {
    if (stall && String(file).includes(stall)) await new Promise((resolve) => stalled.push(resolve));
    return realOpen(file, ...rest);
  };
  // A folder holding \`.unlistable\` cannot be listed, also for root, which a mode does not stop.
  const realReaddir = fs.readdirSync;
  fs.readdirSync = (dir, ...rest) => {
    if (fs.existsSync(String(dir) + '/.unlistable')) throw Object.assign(new Error('synthetic EACCES'), { code: 'EACCES' });
    return realReaddir(dir, ...rest);
  };
  const busy = new Map(), muted = new Set(); // per pane: its own busy ticker, and no echo of what is typed
  const panes = new Map(); // session id -> { writes, emit }
  const SCREENS = {
    ready: '\\x1b[2J\\x1b[H\\u276f ',
    dialog: '\\x1b[2J\\x1b[HDo you trust this folder?\\r\\n\\u276f 1. Yes\\r\\n  2. No\\r\\nEnter to confirm \\u00b7 Esc to cancel\\r\\n',
  };
  let nextPid = 0, idleTick = null, idleTimer = null; // idle stop: a pid a test chose, and the server's 5-minute timer
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms, ...rest) => {
    const timer = realSet(fn, ms, ...rest);
    if (ms === 300000) { idleTick = fn; idleTimer = timer; }
    return timer;
  };
  globalThis.clearInterval = (timer) => {
    if (timer && timer === idleTimer) console.log('[test] idle timer cleared');
    return realClear(timer);
  };
  const launch = (session) => {
    if (fail === 'decided') throw new ApiError(409, 'synthetic-refusal', 'synthetic refusal');
    if (fail) throw new Error('synthetic launch failure at /private/example');
    let data = null, typed = '';
    const exits = [];
    const pane = { writes: [], emit: (text) => data?.(text) };
    panes.set(session.id, pane);
    setImmediate(() => { if (SCREENS[screen]) pane.emit(SCREENS[screen]); });
    const pid = nextPid || undefined;
    nextPid = 0;
    return {
      pid,
      // Typed text shows behind the prompt marker, and Enter clears it, as a CLI's composer does.
      // Esc+Enter (what the web terminal sends for Shift+Enter) starts a new line of the draft.
      write: (chunk) => {
        const text = String(chunk);
        // A system error says what failed; any other error may quote what was being written.
        const system = (message) => Object.assign(new Error(message), { code: 'EIO', syscall: 'write' });
        if (writeFail === 'system') throw system('synthetic write failure');
        if (writeFail === 'multiline') throw system('synthetic write failure\\nforged line');
        if (writeFail === 'enter' && text === '\\r') throw system('synthetic write failure'); // the text is already in
        if (writeFail === 'quoting') throw new Error('cannot write ' + text);
        // A code without a syscall says no more than its name, and the message may still quote.
        if (writeFail === 'coded') throw Object.assign(new TypeError('cannot write ' + text), { code: 'ERR_INVALID_ARG_TYPE' });
        pane.writes.push(text);
        typed = text === '\\r' ? '' : typed + text.replace(/\\x1b\\[20[01]~/g, '').replace(/\\x1b\\r/g, '\\r\\n  ');
        if (!muted.has(session.id)) setImmediate(() => pane.emit(SCREENS.ready + typed));
      },
      resize: () => {},
      kill: () => { if (!stubborn.has(session.id)) setImmediate(() => exits.splice(0).forEach((f) => f({ exitCode: 0 }))); },
      onData: (f) => { data = f; },
      onExit: (f) => exits.push(f),
    };
  };
  process.on('message', async (m) => {
    if (m.install) {
      const runner = await import(${JSON.stringify(runnerUrl)});
      const sessions = await import(new URL('sessions.js', ${JSON.stringify(runnerUrl)}).href);
      // Hangs the pane up first, as the real sweep does, and like it takes the ids off the record once
      // done. A held sweep keeps a delete of a running pane waiting until it is released.
      runner.setTestPorts({ launch, sweepLaunches: (session, runIds, root) => {
        sweeps++;
        root?.hangup?.();
        const keeps = keep; // a sweep that could not finish leaves the ids
        return (held?.promise ?? Promise.resolve()).then(() => {
          if (keeps) return;
          const record = sessions.get(session.id);
          if (record?.lastRunIds) sessions.update(session.id, { lastRunIds: record.lastRunIds.filter((id) => !runIds.includes(id)) });
        });
      } });
    }
    if (m.procRoot) (await import(${JSON.stringify(runnerUrl)})).setTestPorts({ procRoot: m.procRoot });
    if (m.giveUp) { // the real sweep over a made-up /proc, with no signal sent and no real waiting
      const runner = await import(${JSON.stringify(runnerUrl)});
      let now = 0;
      const clock = { now: () => now, sleep: async (ms) => { now += ms; } };
      runner.setTestPorts({ procRoot: m.giveUp, sweepLaunches: (session, runIds, root) => runner.sweepLaunches(session, runIds, root, { procRoot: m.giveUp, kill: () => {}, clock }) });
    }
    if (m.offset !== undefined) (await import(${JSON.stringify(runnerUrl)})).setTestPorts({ now: () => Date.now() + m.offset });
    if (m.nextPid) nextPid = m.nextPid;
    if (m.sweep) idleTick?.();
    if (m.shutdown) setImmediate(() => process.emit('SIGTERM'));
    if (m.fail !== undefined) fail = m.fail;
    if (m.writeFail !== undefined) writeFail = m.writeFail;
    if (m.env) Object.assign(process.env, m.env);
    if (m.hold === true) { let release; held = { promise: new Promise((r) => { release = r; }) }; held.release = release; }
    if (m.hold === false) { held?.release(); held = null; }
    if (m.keep !== undefined) keep = m.keep;
    if (m.stubborn) stubborn.add(m.stubborn);
    if (m.yielding) stubborn.delete(m.yielding);
    if (m.stall !== undefined) { stall = m.stall; if (!stall) stalled.splice(0).forEach((resolve) => resolve()); }
    if (m.unreadable !== undefined) { // the terminal snapshot of that pane fails
      (await import(${JSON.stringify(runnerUrl)})).setTestPorts({ beforeSnapshot: (id) => { if (id === m.unreadable) throw new Error('synthetic snapshot failure'); } });
    }
    // One pane comes to rest with text on its line, in one step.
    if (m.draft) { clearInterval(ticker); panes.get(m.draft)?.emit(SCREENS.ready + 'half a thought'); }
    if (m.mute) muted.add(m.mute);
    if (m.busy) { let n = 0; busy.set(m.busy, setInterval(() => panes.get(m.busy)?.emit('working ' + (n++) + '\\r\\n'), 50)); }
    if (m.calm) { clearInterval(busy.get(m.calm)); muted.delete(m.calm); panes.get(m.calm)?.emit(SCREENS.ready); }
    if (m.screen !== undefined) {
      screen = m.screen;
      clearInterval(ticker);
      let n = 0;
      if (SCREENS[screen]) for (const p of panes.values()) p.emit(SCREENS[screen]);
      if (screen === 'busy') ticker = setInterval(() => { for (const p of panes.values()) p.emit('working ' + (n++) + '\\r\\n'); }, 50);
    }
    process.send({ reply: m.n, idleTimer: !!idleTick, sweeps, stalled: stalled.length, writes: m.id ? (panes.get(m.id)?.writes.join('') ?? null) : undefined });
  });
`;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startServer({ prepare = () => {}, env: extra = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-fake-pane-'));
  const dataDir = path.join(tmp, 'data'), bin = path.join(tmp, 'bin'), home = path.join(tmp, 'home');
  for (const dir of [dataDir, bin, home]) fs.mkdirSync(dir);
  // Installed as far as the routes can tell; the fake pane never runs them.
  for (const name of ['claude', 'hermes', 'codex']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  prepare({ tmp, dataDir, home, bin });
  const hookFile = path.join(tmp, 'hook.mjs');
  fs.writeFileSync(hookFile, hook(new URL('../src/runner.js', import.meta.url).href));

  const port = await freePort();
  const { SPACE_ID, AM_DISTRIBUTE_SKILLS, AM_CODEX_SHARED_SOCKET, AM_CODEX_SHARED_HOME, AM_CODEX_BINDINGS_PILOT, ...env } = process.env;
  const child = spawn(process.execPath, ['--import', new URL('./kill-guard.mjs', import.meta.url).href, '--import', hookFile, 'src/index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...env, PATH: `${bin}:${env.PATH}`, HOME: home, DATA_DIR: dataDir, PORT: String(port), BIND_HOST: '127.0.0.1',
      CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'), XDG_CONFIG_HOME: path.join(home, 'config'),
      AM_BASHRC: '/nonexistent', AM_CLAUDE_MODEL_PROBE: '0', AM_VIBE_SPAWN_GUARD: '0', AM_CODEX_SHARED_CREATE: '0',
      AM_INPUT_READY_TIMEOUT_MS: '1500', AM_INPUT_READY_QUIET_MS: '200', AM_PROMPT_RETRY_SCHEDULE_MS: '200', AM_ALLOW_MISSING_ORIGIN: '1',
      AM_PERSONAL_BOARD: '0', ...extra, // a suite may clear AM_ID, and the board must stay off
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  let seq = 0;
  const tell = (message) => new Promise((resolve) => {
    const n = ++seq;
    const onReply = (m) => { if (m.reply === n) { child.off('message', onReply); resolve(m); } };
    child.on('message', onReply);
    child.send({ ...message, n });
  });
  // `origin` null sends no header; a session id audits as that agent.
  const api = async (method, route, body, origin = null) => {
    const res = await nativeFetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: { 'x-am-request': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(origin ? { 'x-am-origin': origin } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const server = {
    tmp, dataDir, home, port, tell, api,
    log: () => log,
    typed: async (id) => (await tell({ id })).writes ?? '',
    sessions: () => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8')),
    stored: (id) => server.sessions().find((s) => s.id === id),
    async until(cond, what, ms = 15_000) {
      for (const end = Date.now() + ms; ;) {
        const value = await cond();
        if (value) return value;
        assert.ok(Date.now() < end, `timed out waiting for ${what}`);
        await sleep(50);
      }
    },
    async created(route, body, origin) {
      const res = await api('POST', route, body, origin);
      assert.equal(res.status, 201, `${route}: ${res.status} ${JSON.stringify(res.body)}\n${log.slice(-1500)}`);
      return res.body;
    },
    // Resolves once the server has exited and its folder is gone: until then it may still write there.
    async stop() {
      child.kill('SIGKILL');
      await exited;
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
    },
  };
  let up = false;
  for (let i = 0; i < 300 && !up; i++) {
    up = await nativeFetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok).catch(() => false);
    if (!up) await sleep(100);
  }
  if (!up) { await server.stop(); assert.fail(`the server did not start:\n${log}`); }
  await tell({ install: true });
  return server;
}

/** Runs the tests in order; `node <suite> part-of-a-name` runs a subset. Exits the process. */
export async function runSuite(tests, { before, after }) {
  let failed = 0;
  try {
    await before?.();
    for (const [name, fn] of tests.filter(([n]) => !process.argv[2] || n.includes(process.argv[2]))) {
      try { await fn(); console.log(`PASS ${name}`); } catch (e) {
        failed++;
        console.log(`FAIL ${name}\n     ${String(e.message || e).split('\n').slice(0, 6).join('\n     ')}`);
      }
    }
  } catch (e) {
    failed++;
    console.log(`FAIL setup\n     ${e.stack}`);
  } finally {
    await after?.();
  }
  console.log(failed ? `${failed} FAILED` : 'all passed');
  process.exit(failed ? 1 : 0);
}

// The timer that frees the slots of subagents that ended without a word: a real pane, the runner's own wiring.
// Run with: node test/slot-sweeper.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-slot-sweeper-'));
process.env.DATA_DIR = path.join(root, 'data');
process.env.HOME = path.join(root, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });

// The runner takes Date.now and setInterval when it loads and when a pane starts: a shifted clock and a list of the timers.
const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;
const realInterval = globalThis.setInterval;
const timers = [];
globalThis.setInterval = (fn, ms, ...rest) => { const t = realInterval(fn, ms, ...rest); timers.push({ fn, ms, t }); return t; };

const { createSlotSweeper, SWEEP_TICK_MS } = await import('../src/slot-sweeper.js');
const { ensureDirs } = await import('../src/config.js');
ensureDirs();
const runner = await import('../src/runner.js');

test('a subagent that ended without a report gives its place back while the pane runs, memory use never read', async (t) => {
  const session = { id: 'sweep-pane', cli: 'shell', name: 'sweep', path: '.' };
  t.after(async () => { await runner.stop(session.id); fs.rmSync(root, { recursive: true, force: true }); });
  runner.ensureRunning(session, 80, 24);
  for (const key of ['s1', 's2', 's3']) await runner.spawnGuard.start(session, { key });
  assert.equal(runner.spawnGuard.acquire(session, { key: 'p4' }).decision, 'deny');
  const mine = timers.filter((x) => x.ms === SWEEP_TICK_MS);
  assert.equal(mine.length, 1, 'one timer for every pane');
  assert.equal(mine[0].t.hasRef(), false, 'it does not keep the process alive');
  shift = 1801_000;
  await mine[0].fn();
  assert.equal(runner.spawnGuard.read(session).alive, 0);
  assert.equal(runner.spawnGuard.acquire(session, { key: 'p5' }).decision, 'allow');
});

test('a pane whose sweep fails is logged and the others are swept', async () => {
  const swept = [];
  const logs = [];
  const s = createSlotSweeper({
    sessions: () => [{ id: 'a' }, { id: 'b' }], log: (l) => logs.push(l),
    sweep: async (x) => { swept.push(x.id); if (x.id === 'a') throw new Error('boom'); },
  });
  await s.tick();
  assert.deepEqual(swept, ['a', 'b']);
  assert.match(logs.join(), /sweep of a failed: boom/);
});

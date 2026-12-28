// scripts/suite-memory.mjs: how many suites may run at once inside an Agent Manager pane, whose
// memory guard stops the heaviest process of a pane over its limit. Run with: node test/suite-memory.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';

const { memoryBudgetMb, mayStart, treesMb, NEW_SUITE_MB } = await import('../../scripts/suite-memory.mjs');
const MIB = 1024 * 1024;

const am = async (t, reply) => {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push([req.url, req.headers['x-am-request']]); reply(res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { env: { AM_ID: 'pane-1', AM_PORT: String(server.address().port) }, seen };
};
const json = (body) => (res) => res.end(JSON.stringify(body));

test('inside a pane the budget is what is left below its soft limit, less a margin', async (t) => {
  const { env, seen } = await am(t, json({ resources: { memory: { softBytes: 1536 * MIB, rssBytes: 300 * MIB } } }));
  assert.equal(await memoryBudgetMb(env), 1536 - 300 - 100);
  assert.deepEqual(seen, [['/api/agents/pane-1', '1']]);
});

test('a pane that is almost full still gets the room of one suite', async (t) => {
  const { env } = await am(t, json({ resources: { memory: { softBytes: 1536 * MIB, rssBytes: 1500 * MIB } } }));
  assert.equal(await memoryBudgetMb(env), NEW_SUITE_MB);
});

test('there is no budget outside a pane, without a limit, or when Agent Manager does not answer', async (t) => {
  assert.equal(await memoryBudgetMb({}), null);
  assert.equal(await memoryBudgetMb({ AM_ID: 'x', AM_PORT: '1' }), null, 'nothing listens there');
  const none = await am(t, json({ resources: { memory: null } }));
  assert.equal(await memoryBudgetMb(none.env), null);
  const broken = await am(t, (res) => { res.statusCode = 500; res.end('no'); });
  assert.equal(await memoryBudgetMb(broken.env), null);
  const silent = await am(t, () => {});
  assert.equal(await memoryBudgetMb(silent.env, { timeoutMs: 50 }), null);
});

test('a suite starts beside others only when it fits; alone it always starts', () => {
  const old = (mb) => ({ mb, ageMs: 60_000 });
  assert.equal(mayStart([], 10), true, 'the run always moves on');
  assert.equal(mayStart([old(5000)], null), true, 'no budget, no limit');
  assert.equal(mayStart([old(100)], 100 + NEW_SUITE_MB), true);
  assert.equal(mayStart([old(101)], 100 + NEW_SUITE_MB), false);
});

test('a suite that has just started counts as a full one until it shows its real size', () => {
  assert.equal(mayStart([{ mb: 5, ageMs: 100 }], 2 * NEW_SUITE_MB - 1), false);
  assert.equal(mayStart([{ mb: 5, ageMs: 60_000 }], 2 * NEW_SUITE_MB - 1), true);
  assert.equal(mayStart([{ mb: NEW_SUITE_MB + 50, ageMs: 100 }], 2 * NEW_SUITE_MB), false, 'a bigger real size counts');
});

test('a process is measured together with its children', async (t) => {
  const child = spawn('sh', ['-c', `"${process.execPath}" -e "console.log(1);setInterval(()=>{},1000)" & wait`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  t.after(() => process.kill(-child.pid, 'SIGKILL'));
  await new Promise((r) => child.stdout.once('data', r));
  const [mb, gone] = treesMb([child.pid, 2 ** 30]);
  assert.ok(mb > 20, `node under sh is counted: ${mb}`);
  assert.equal(gone, 0);
});

// scripts/suite-memory.mjs: how many suites may run at once inside an Agent Manager pane, whose
// memory guard stops the heaviest process of a pane over its limit. Run with: node test/suite-memory.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';

const { readLimits, budgetMb, mayStart, needMb, treesMb, SUITE_MB, BROWSER_MB, MAX_WAIT_MS } = await import('../../scripts/suite-memory.mjs');
const MIB = 1024 * 1024;

const am = async (t, reply) => {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push([req.url, req.headers['x-am-request']]); reply(res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { env: { AM_ID: 'pane-1', AM_PORT: String(server.address().port) }, seen };
};
const json = (body) => (res) => res.end(JSON.stringify(body));
const agents = (memory, resourceGuard = { totalRssBytes: 3000 * MIB, totalBytes: 4608 * MIB }) => ({
  agents: [{ id: 'other', resources: { memory: { rssBytes: 9 } } }, { id: 'pane-1', resources: { memory } }], resourceGuard,
});
const pane = { rssBytes: 300 * MIB, softBytes: 1536 * MIB, hardBytes: 2560 * MIB };

test("the limits are the pane's own and the host's, read from Agent Manager", async (t) => {
  const { env, seen } = await am(t, json(agents(pane)));
  assert.deepEqual(await readLimits(env), { paneMb: 300, softMb: 1536, hardMb: 2560, othersMb: 2700, totalMb: 4608 });
  assert.deepEqual(seen, [['/api/agents?from=pane-1', '1']]);
});

test('there are no limits outside a pane, with the guard off, or when Agent Manager does not answer', async (t) => {
  assert.equal(await readLimits({}), null);
  assert.equal(await readLimits({ AM_ID: 'x', AM_PORT: '1' }), null, 'nothing listens there');
  assert.equal(await readLimits((await am(t, json(agents(null)))).env), null);
  assert.equal(await readLimits((await am(t, json(agents(pane, null)))).env), null);
  assert.equal(await readLimits((await am(t, (res) => { res.statusCode = 500; res.end('no'); })).env), null);
  assert.equal(await readLimits((await am(t, () => {})).env, { timeoutMs: 50 }), null);
});

test('over its soft limit a pane is safe only while the host is under its total', () => {
  const at = (othersMb, more = {}) => budgetMb({ softMb: 1536, hardMb: 2560, totalMb: 4608, othersMb, ...more }, 300);
  assert.equal(at(2700), 4608 - 2700 - 300 - 100, 'up to the host total');
  assert.equal(at(500), 2560 - 300 - 100, 'never up to the hard limit');
  assert.equal(at(4500), 1536 - 300 - 100, 'a busy host leaves the room below the soft limit');
  assert.equal(at(2700, { hardMb: 1000 }), 600, 'a hard limit below the soft one still holds');
});

test('a browser suite needs more room than another one', () => {
  assert.equal(needMb("import { chromium } from 'playwright';"), BROWSER_MB);
  assert.equal(needMb("import test from 'node:test';"), SUITE_MB);
});

test('a suite starts beside others only when it fits', () => {
  const small = { mb: 5, needMb: SUITE_MB };
  assert.equal(mayStart([small], SUITE_MB, null, 0), true, 'no limits, no waiting');
  assert.equal(mayStart([small], SUITE_MB, 2 * SUITE_MB, 0), true);
  assert.equal(mayStart([small], SUITE_MB, 2 * SUITE_MB - 1, 0), false, 'a small suite still holds its full room');
  assert.equal(mayStart([{ mb: SUITE_MB + 1, needMb: SUITE_MB }], SUITE_MB, 2 * SUITE_MB, 0), false, 'a bigger real size counts');
  assert.equal(mayStart([small], BROWSER_MB, BROWSER_MB, MAX_WAIT_MS), false, 'waiting long does not put it beside another');
});

test('a suite that does not fit even alone waits for the host, then starts anyway', () => {
  assert.equal(mayStart([], BROWSER_MB, BROWSER_MB - 1, 0), false);
  assert.equal(mayStart([], BROWSER_MB, BROWSER_MB, 0), true);
  assert.equal(mayStart([], BROWSER_MB, BROWSER_MB - 1, MAX_WAIT_MS), true, 'the run never stalls');
});

test('a process is measured together with its children', async (t) => {
  const child = spawn('sh', ['-c', `"${process.execPath}" -e "console.log(1);setInterval(()=>{},1000)" & wait`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  t.after(() => process.kill(-child.pid, 'SIGKILL'));
  await new Promise((r) => child.stdout.once('data', r));
  const [mb, gone] = treesMb([child.pid, 2 ** 30]);
  assert.ok(mb > 20, `node under sh is counted: ${mb}`);
  assert.equal(gone, 0);
});

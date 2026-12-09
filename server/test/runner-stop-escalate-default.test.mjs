// stop() escalates to SIGKILL after a grace period. The default must not be
// shorter than the flush allowance stopAll() gives CLIs on shutdown, or a
// slow-flushing agent is killed mid-write when only its pane is closed.
//
// Run with: node test/runner-stop-escalate-default.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'am-stop-default-'));
process.env.DATA_DIR = path.join(TMP, 'data');
delete process.env.AM_STOP_ESCALATE_MS;
const runner = await import('../src/runner.js');

assert.ok(runner.stopEscalateMs() >= runner.DEFAULT_STOP_ALL_TIMEOUT_MS,
  `default ${runner.stopEscalateMs()}ms is shorter than stopAll's ${runner.DEFAULT_STOP_ALL_TIMEOUT_MS}ms`);
process.env.AM_STOP_ESCALATE_MS = '1234';
assert.equal(runner.stopEscalateMs(), 1234, 'AM_STOP_ESCALATE_MS overrides it');
console.log('PASS stop() escalation default is not shorter than the shutdown flush allowance');
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(0);

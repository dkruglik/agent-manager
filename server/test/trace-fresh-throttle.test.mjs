// A fresh request (?fresh=1 -> traceDigests({since})) must not be answered from
// the heavy-file duty-cycle throttle. A transcript whose last parse was slow is
// normally re-parsed at most once per cost x 10 ms; on a loaded host even a tiny
// file measures slow, so a reply written just before a fresh request was served
// stale. Run with:
//   node test/trace-fresh-throttle.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-fresh-'));
process.env.DATA_DIR = path.join(TMP, 'data');
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });

const { __statsForTest, __seedFileCostForTest, __parseClaudeForTest } = await import('../src/traces.js');

const line = (role, text, ts) => JSON.stringify({
  type: role, cwd: TMP, timestamp: ts,
  message: { role, id: `${role}-${ts}`, content: [{ type: 'text', text }] },
}) + '\n';

const file = path.join(TMP, 'session.jsonl');
fs.writeFileSync(file, line('user', 'go', '2026-01-01T00:00:00Z') + line('assistant', 'Reply one.', '2026-01-01T00:00:01Z'));
const reply = async (opts) => (await __statsForTest(file, __parseClaudeForTest, opts)).digest.lastAssistantText;

assert.equal(await reply(), 'Reply one.', 'first parse');

// The last parse was slow, and just now: the throttle window is wide open.
__seedFileCostForTest(file, 5000);
fs.appendFileSync(file, line('user', 'again', '2026-01-01T00:00:02Z') + line('assistant', 'Reply two.', '2026-01-01T00:00:03Z'));

assert.equal(await reply(), 'Reply one.', 'a plain build keeps the throttle: a heavy file is not re-parsed per poll');
assert.equal(await reply({ unthrottled: true }), 'Reply two.', 'a build asked for by a fresh request re-parses despite the throttle');
console.log('PASS fresh builds bypass the heavy-file throttle; plain builds keep it');
fs.rmSync(TMP, { recursive: true, force: true });

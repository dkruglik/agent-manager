// A delete removes a session's terminal history (REQ-7), and only after every write still in
// flight for it has settled, or the write-then-rename would bring the file back.
//
// Run with: node test/history-store.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTerminalHistoryCheckpoint, historySettled, removeTerminalHistory } from '../src/history-store.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'am-history-store-'));
const dir = path.join(TMP, 'history');
fs.mkdirSync(dir);
const snapshot = (text) => () => ({ cols: 80, scrollbackLines: [{ text }] });
const checkpoint = (id, text = 'hello') => createTerminalHistoryCheckpoint({
  directory: dir, id, delayMs: 10_000, snapshot: snapshot(text), blocked: () => false,
});

// A write that waits to be released.
const writeFile = fs.promises.writeFile;
function holdWrites() {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  fs.promises.writeFile = async (...args) => { await gate; return writeFile(...args); };
  return () => { fs.promises.writeFile = writeFile; release(); };
}

try {
  await checkpoint('done-1').flush();
  assert.ok(fs.existsSync(path.join(dir, 'done-1.json')));
  removeTerminalHistory(dir, 'done-1');
  assert.ok(!fs.existsSync(path.join(dir, 'done-1.json')), 'the file is removed');
  removeTerminalHistory(dir, 'done-1'); // none left is not an error
  console.log('PASS the history file of a session is removed');

  fs.writeFileSync(path.join(TMP, 'outside.json'), '{}');
  fs.writeFileSync(path.join(dir, 'a_b.json'), '{}');
  for (const id of ['../outside', 'a/b', '..', '.', '', undefined, null, 7]) {
    assert.throws(() => removeTerminalHistory(dir, id), /session id/, `id ${JSON.stringify(id)}`);
  }
  assert.ok(fs.existsSync(path.join(TMP, 'outside.json')) && fs.existsSync(path.join(dir, 'a_b.json')));
  console.log('PASS only a session id that names a file inside the history folder is accepted');

  const release = holdWrites();
  const slow = checkpoint('slow-1');
  slow.flush();
  let settled = false;
  const waiting = historySettled(dir, 'slow-1').then(() => { settled = true; });
  await historySettled(dir, 'another'); // another session is not held up
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'still waiting for the write');
  release();
  await waiting;
  assert.ok(fs.existsSync(path.join(dir, 'slow-1.json')), 'settled means renamed into place');
  console.log('PASS the pending write of a session is awaited by its id, also without its checkpoint');
} finally {
  fs.promises.writeFile = writeFile;
  fs.rmSync(TMP, { recursive: true, force: true });
}

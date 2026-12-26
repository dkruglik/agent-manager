// The /proc reader: stat parsing, error handling, start times, snapshot slicing.
// Run with: node test/proc-tree.test.mjs  (from server/)
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseStat, readProcessTree, readStartTime, readProcessSnapshot, sliceTree } from '../src/proc-tree.js';

const statLine = (pid, comm, ppid, start) => `${pid} (${comm}) S ${ppid} 1 1 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 ${start} 1000 100`;
const children = [];
after(() => { for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch {} } });
const waitFor = async (cond) => { for (let i = 0; i < 100; i++) { if (await cond()) return true; await new Promise((res) => setTimeout(res, 50)); } return false; };

function fakeProc(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-proc-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [pid, { stat, status }] of Object.entries(entries)) {
    fs.mkdirSync(path.join(dir, pid));
    if (stat === 'dir') fs.mkdirSync(path.join(dir, pid, 'stat')); else if (stat) fs.writeFileSync(path.join(dir, pid, 'stat'), stat);
    if (status) fs.writeFileSync(path.join(dir, pid, 'status'), status);
  }
  return dir;
}
const status = (kb) => `Name:\tx\nVmRSS:\t${kb} kB\n`;

test('parseStat reads the fields after the last ")" even when the command name holds ") R 1 ("', () => {
  const p = parseStat(statLine(4242, 'a) R 1 (b', 7, 987654));
  assert.deepEqual(p, { comm: 'a) R 1 (b', ppid: 7, startTime: 987654 });
});

test('readStartTime of a child the test started equals its start time in the tree, and is null once it is reaped', async () => {
  const c = spawn('sh', ['-c', 'sleep 60 & wait'], { stdio: 'ignore', detached: true });
  children.push(c);
  assert.ok(await waitFor(async () => (await readProcessTree(c.pid)).length >= 2));
  const tree = await readProcessTree(c.pid);
  const sleep = tree.find((p) => p.ppid === c.pid);
  assert.equal(typeof sleep.startTime, 'number');
  assert.equal(await readStartTime(sleep.pid), sleep.startTime);
  process.kill(sleep.pid, 'SIGKILL');
  assert.ok(await waitFor(async () => (await readStartTime(sleep.pid)) === null), 'null after the child is reaped');
});

test('a process that vanished (no stat file) is left out; any other read error fails the walk', async () => {
  const ok = fakeProc({ 10: { stat: statLine(10, 'root', 1, 5), status: status(100) }, 11: { stat: null } });
  const tree = await readProcessTree(10, ok);
  assert.deepEqual(tree.map((p) => [p.pid, p.rssBytes]), [[10, 100 * 1024]]);
  const bad = fakeProc({ 10: { stat: statLine(10, 'root', 1, 5), status: status(100) }, 12: { stat: 'dir' } });
  await assert.rejects(readProcessTree(10, bad), /EISDIR/);
  await assert.rejects(readStartTime(12, bad), /EISDIR/);
});

test('a status file that cannot be read for a reason other than ENOENT fails the walk', async () => {
  const dir = fakeProc({ 10: { stat: statLine(10, 'root', 1, 5) } });
  fs.mkdirSync(path.join(dir, '10', 'status'));
  await assert.rejects(readProcessTree(10, dir), /EISDIR/);
});

test('one snapshot serves every pane: slices hold only that pane\'s tree and read status only for it', async () => {
  const dir = fakeProc({
    10: { stat: statLine(10, 'a', 1, 5), status: status(100) }, 11: { stat: statLine(11, 'a2', 10, 6), status: status(50) },
    20: { stat: statLine(20, 'b', 1, 7), status: status(70) },
  });
  const snap = await readProcessSnapshot(dir);
  fs.rmSync(path.join(dir, '20', 'status'));
  const a = await sliceTree(snap, 10, dir);
  assert.deepEqual(a.map((p) => p.pid).sort(), [10, 11]);
  assert.deepEqual(await sliceTree(snap, 999, dir), []);
  assert.deepEqual(await readProcessTree(10, dir), a);
});

test('the snapshot skips and counts an entry it may not read', async () => {
  const dir = fakeProc({ 10: { stat: statLine(10, 'root', 1, 5), status: status(100) }, 11: { stat: 'dir' } });
  const orig = fs.promises.readFile;
  const denied = path.join(dir, '11', 'stat');
  fs.promises.readFile = async (f, ...a) => { if (f === denied) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return orig.call(fs.promises, f, ...a); };
  try {
    const seen = [];
    const snap = await readProcessSnapshot(dir, { onSkipped: (n) => seen.push(n) });
    assert.deepEqual(snap.map((p) => p.pid), [10]);
    assert.deepEqual(seen, [1]);
  } finally { fs.promises.readFile = orig; }
});

test('the snapshot reads in chunks of at most 128 at a time', async () => {
  const entries = {};
  for (let i = 1; i <= 300; i++) entries[String(i)] = { stat: statLine(i, 'p', 1, i) };
  const dir = fakeProc(entries);
  const orig = fs.promises.readFile;
  let open = 0; let peak = 0;
  fs.promises.readFile = async (...a) => { open++; peak = Math.max(peak, open); try { await new Promise((r) => setImmediate(r)); return await orig.apply(fs.promises, a); } finally { open--; } };
  try {
    assert.equal((await readProcessSnapshot(dir)).length, 300);
    assert.ok(peak <= 128, `peak ${peak}`);
  } finally { fs.promises.readFile = orig; }
});

test('a denied entry (EACCES or EPERM) is only skipped and counted; its readable child is not part of a slice whose tree does not hold it', async () => {
  const dir = fakeProc({
    10: { stat: statLine(10, 'root', 1, 5), status: status(100) }, 20: { stat: 'dir' }, 21: { stat: statLine(21, 'kid', 20, 9), status: status(50) },
    30: { stat: statLine(30, 'other', 1, 50), status: status(70) }, 40: { stat: 'dir' },
  });
  const orig = fs.promises.readFile;
  const code = { [path.join(dir, '20', 'stat')]: 'EACCES', [path.join(dir, '40', 'stat')]: 'EPERM' };
  fs.promises.readFile = async (f, ...a) => { if (code[f]) throw Object.assign(new Error(code[f]), { code: code[f] }); return orig.call(fs.promises, f, ...a); };
  try {
    const seen = [];
    const snap = await readProcessSnapshot(dir, { onSkipped: (n) => seen.push(n) });
    assert.deepEqual(seen, [2]);
    assert.deepEqual((await sliceTree(snap, 10, dir)).map((p) => p.pid), [10]);
    assert.deepEqual((await sliceTree(snap, 30, dir)).map((p) => p.pid), [30]);
  } finally { fs.promises.readFile = orig; }
});

test('a status file of a pane tree member that cannot be read (EACCES) still fails the slice', async () => {
  const dir = fakeProc({ 10: { stat: statLine(10, 'root', 1, 5), status: status(100) }, 11: { stat: statLine(11, 'kid', 10, 6), status: status(5) } });
  const snap = await readProcessSnapshot(dir);
  const orig = fs.promises.readFile;
  fs.promises.readFile = async (f, ...a) => { if (f === path.join(dir, '11', 'status')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return orig.call(fs.promises, f, ...a); };
  try { await assert.rejects(sliceTree(snap, 10, dir), { code: 'EACCES' }); } finally { fs.promises.readFile = orig; }
});

test('a snapshot read that fails for another reason (EIO) fails the whole snapshot', async () => {
  const dir = fakeProc({ 10: { stat: statLine(10, 'root', 1, 5), status: status(100) } });
  const orig = fs.promises.readFile;
  fs.promises.readFile = async (f, ...a) => { if (f === path.join(dir, '10', 'stat')) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return orig.call(fs.promises, f, ...a); };
  try { await assert.rejects(readProcessSnapshot(dir), { code: 'EIO' }); } finally { fs.promises.readFile = orig; }
});

test('a denied pid 1 and a daemon re-parented to it after both panes started do not fail either slice', async () => {
  const dir = fakeProc({
    1: { stat: 'dir' },
    100: { stat: statLine(100, 'paneA', 5, 10), status: status(100) },
    200: { stat: statLine(200, 'paneB', 5, 20), status: status(200) },
    300: { stat: statLine(300, 'daemon', 1, 30), status: status(300) },
  });
  const orig = fs.promises.readFile;
  fs.promises.readFile = async (f, ...a) => { if (f === path.join(dir, '1', 'stat')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return orig.call(fs.promises, f, ...a); };
  try {
    const snap = await readProcessSnapshot(dir);
    assert.deepEqual((await sliceTree(snap, 100, dir)).map((p) => p.pid), [100]);
    assert.deepEqual((await sliceTree(snap, 200, dir)).map((p) => p.pid), [200]);
  } finally { fs.promises.readFile = orig; }
});

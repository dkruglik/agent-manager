// Safety net for tests that send real signals: `process.kill` (node-pty's kill goes through it too)
// throws unless the target was started by this test. "Started by this test" means the process
// carries the run's KILLGUARD_OWNER entry in its environment (everything spawned below inherits
// it), or was registered with own(), for a child that clears its environment. A group is allowed
// only when every live member is. Import it first; a server under test gets it with `--import`.
import fs from 'node:fs';

// A suite takes a token of its own, so suites running side by side cannot signal each other; what
// it starts (a server under test) inherits it. The suite runner itself is left alone.
const script = process.argv[1] || '';
if (script.endsWith('.test.mjs') || !process.env.KILLGUARD_OWNER) {
  process.env.KILLGUARD_OWNER = `killguard-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
const ENTRY = `KILLGUARD_OWNER=${process.env.KILLGUARD_OWNER}`;
const realKill = process.kill.bind(process);
const registered = new Map(); // pid -> start time

function stat(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    return { state: f[0], ppid: Number(f[1]), pgrp: Number(f[2]), sid: Number(f[3]), start: f[19] };
  } catch { return null; }
}

export function own(pid) {
  const s = stat(pid);
  if (s) registered.set(pid, s.start);
}

export function carriesOwner(pid) {
  try { return fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(ENTRY); } catch { return false; }
}

function ancestors() {
  const set = new Set();
  for (let pid = process.ppid; pid > 1 && !set.has(pid); pid = stat(pid)?.ppid) set.add(pid);
  return set;
}

function owned(pid, s) {
  if (pid === process.pid) return true;
  if (ancestors().has(pid)) return false;
  if (s.state === 'Z') return true; // a signal to a zombie does nothing
  if (registered.get(pid) === s.start) return true;
  if (!carriesOwner(pid)) return false;
  // Remembered: a process that is exiting no longer shows its environment.
  registered.set(pid, s.start);
  return true;
}

const noSuchProcess = (target) => Object.assign(new Error(`kill-guard: no process ${target}`), { code: 'ESRCH' });

export function guardedKill(target, signal = 'SIGTERM') {
  if (signal === 0) return realKill(target, 0);
  if (!Number.isInteger(target) || Math.abs(target) <= 1) throw new Error(`kill-guard: refused ${signal} to ${target}`);
  const members = target > 0
    ? [[target, stat(target)]].filter(([, s]) => s)
    : fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map((n) => [Number(n), stat(n)]).filter(([, s]) => s?.pgrp === -target);
  if (!members.length) throw noSuchProcess(target);
  const foreign = members.find(([pid, s]) => !owned(pid, s));
  if (foreign) throw new Error(`kill-guard: refused ${signal} to ${target}: process ${foreign[0]} was not started by this test`);
  return realKill(target, signal);
}

if (!script.endsWith('run-suites.mjs')) process.kill = guardedKill;

import fs from 'node:fs/promises';

// The real `readProcessTree(rootPid)` port: the root and every descendant as
// `{ pid, ppid, startTime, rssBytes, comm }`, read from /proc. Linux only.
// A process that exits during the walk (ENOENT, ESRCH) is left out. In the
// snapshot an entry whose stat is not readable (EACCES, EPERM) is skipped and its
// pid is kept in `snapshot.denied`; any other error throws. A slice throws EACCES
// when a process that started after the pane's root has a denied pid as its
// parent (the denied process may be part of the tree), and when a status read fails
// for a reason other than a missing file. An unreadable /proc throws; a root that
// is gone gives [].

// /proc/<pid>/stat: the command name sits in parentheses and may hold spaces
// and parens itself, so fields are parsed after the LAST ')'.
export function parseStat(text) {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const rest = text.slice(close + 2).split(' '); // state ppid pgrp ... starttime is field 22
  const ppid = parseInt(rest[1], 10);
  const startTime = parseInt(rest[19], 10);
  if (!Number.isInteger(ppid) || !Number.isInteger(startTime)) return null;
  return { comm: text.slice(open + 1, close), ppid, startTime };
}

export function parseRssBytes(status) {
  const m = /^VmRSS:\s+(\d+)\s*kB/m.exec(status);
  return m ? Number(m[1]) * 1024 : 0; // kernel threads have no VmRSS
}

// Only a missing file means the process is gone; EMFILE, EACCES, EIO and the
// like are real read failures and fail the sample.
const GONE = new Set(['ENOENT', 'ESRCH']);
const readText = async (file) => {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if (GONE.has(e && e.code)) return null;
    throw e;
  }
};

async function readOne(pid, procRoot) {
  const text = await readText(`${procRoot}/${pid}/stat`);
  const stat = text === null ? null : parseStat(text);
  return stat && { pid, ...stat };
}

const DENIED = new Set(['EACCES', 'EPERM']);
const SNAPSHOT_CHUNK = 128;

// In the snapshot an entry this process may not read (hidepid, another user) is
// skipped and counted; sliceTree decides whether its absence matters for a pane.
async function readOneOrSkip(pid, procRoot) {
  try { return await readOne(pid, procRoot); } catch (e) {
    if (DENIED.has(e && e.code)) return 'denied';
    throw e;
  }
}

/**
 * Every process as `{ pid, ppid, startTime, comm }`: one readdir and one stat
 * read each, in chunks of 128. `onSkipped(count)` is called every call with the
 * number of entries skipped for EACCES or EPERM; other errors throw.
 */
export async function readProcessSnapshot(procRoot = '/proc', { onSkipped } = {}) {
  const pids = (await fs.readdir(procRoot)).filter((n) => /^\d+$/.test(n)).map(Number);
  const all = [];
  const denied = new Set();
  for (let i = 0; i < pids.length; i += SNAPSHOT_CHUNK) {
    const got = await Promise.all(pids.slice(i, i + SNAPSHOT_CHUNK).map((pid) => readOneOrSkip(pid, procRoot)));
    got.forEach((g, k) => { if (g === 'denied') denied.add(pids[i + k]); else if (g) all.push(g); });
  }
  all.denied = denied;
  if (onSkipped) onSkipped(denied.size);
  return all;
}

/** One pane's tree out of a snapshot; `status` is read only for its processes. */
export async function sliceTree(snapshot, rootPid, procRoot = '/proc') {
  const children = new Map();
  let root = null;
  for (const p of snapshot) {
    if (p.pid === rootPid) root = p;
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  if (!root) return [];
  const members = [root];
  for (let i = 0; i < members.length; i++) members.push(...(children.get(members[i].pid) || []).filter((c) => c.pid !== rootPid));
  const inTree = new Set(members.map((m) => m.pid));
  const orphan = snapshot.denied?.size && snapshot.find((p) => !inTree.has(p.pid) && snapshot.denied.has(p.ppid) && p.startTime >= root.startTime);
  if (orphan) throw Object.assign(new Error(`pid ${orphan.ppid} is not readable and is the parent of ${orphan.pid}; the tree of ${rootPid} may be incomplete`), { code: 'EACCES' });
  const out = await Promise.all(members.map(async (p) => {
    const text = await readText(`${procRoot}/${p.pid}/status`);
    return text === null ? null : { pid: p.pid, ppid: p.ppid, startTime: p.startTime, rssBytes: parseRssBytes(text), comm: p.comm };
  }));
  return out.filter(Boolean);
}

export async function readProcessTree(rootPid, procRoot = '/proc') {
  return sliceTree(await readProcessSnapshot(procRoot), rootPid, procRoot);
}

/** Start time of one pid (jiffies since boot), or null when it is gone. Other read errors throw. */
export async function readStartTime(pid, procRoot = '/proc') {
  const one = await readOne(pid, procRoot);
  return one ? one.startTime : null;
}

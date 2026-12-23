import fs from 'node:fs/promises';

// The real `readProcessTree(rootPid)` port: the root and every descendant as
// `{ pid, ppid, startTime, rssBytes, comm }`, read from /proc. Linux only.
// A process that exits during the walk is left out. An unreadable /proc
// throws; a root that is gone gives [].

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

async function readOne(pid, procRoot) {
  try {
    const stat = parseStat(await fs.readFile(`${procRoot}/${pid}/stat`, 'utf8'));
    return stat && { pid, ...stat };
  } catch {
    return null; // vanished
  }
}

export async function readProcessTree(rootPid, procRoot = '/proc') {
  const names = await fs.readdir(procRoot);
  const all = await Promise.all(names.filter((n) => /^\d+$/.test(n)).map((n) => readOne(Number(n), procRoot)));
  const children = new Map();
  let root = null;
  for (const p of all) {
    if (!p) continue;
    if (p.pid === rootPid) root = p;
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  if (!root) return [];
  const members = [root];
  for (let i = 0; i < members.length; i++) members.push(...(children.get(members[i].pid) || []).filter((c) => c.pid !== rootPid));
  const out = await Promise.all(members.map(async (p) => {
    try {
      const rssBytes = parseRssBytes(await fs.readFile(`${procRoot}/${p.pid}/status`, 'utf8'));
      return { pid: p.pid, ppid: p.ppid, startTime: p.startTime, rssBytes, comm: p.comm };
    } catch {
      return null;
    }
  }));
  return out.filter(Boolean);
}

/** Start time of one pid (jiffies since boot), or null when it is gone. */
export async function readStartTime(pid, procRoot = '/proc') {
  const one = await readOne(pid, procRoot);
  return one ? one.startTime : null;
}

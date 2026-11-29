import fs from 'node:fs';

// comm in /proc/<pid>/stat may itself contain spaces and parens, so parse
// after the LAST ')'. Tests inject readStat; production reads the live tree.
export function procIdentity(pid, readStat = (p) => fs.readFileSync(`/proc/${p}/stat`, 'utf8')) {
  let stat;
  try { stat = readStat(pid); } catch { return null; }
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const ppid = parseInt(stat.slice(close + 2).split(' ')[1], 10); // state ppid …
  return Number.isInteger(ppid) ? { comm: stat.slice(open + 1, close), ppid } : null;
}

// ppid of a pid from /proc/<pid>/stat, or null when it cannot be read.
export function procPpid(pid, procRoot = '/proc') {
  const identity = procIdentity(pid, (p) => fs.readFileSync(`${procRoot}/${p}/stat`, 'utf8'));
  return identity && Number.isInteger(identity.ppid) && identity.ppid > 0 ? identity.ppid : null;
}

/** Is `pid` the root itself or one of its descendants? (walk up, capped) */
export function isDescendantOf(pid, rootPid, procRoot = '/proc') {
  let cur = pid;
  for (let i = 0; i < 64 && Number.isInteger(cur) && cur > 1; i++) {
    if (cur === rootPid) return true;
    const ppid = procPpid(cur, procRoot);
    if (ppid === null) return false;
    cur = ppid;
  }
  return false;
}

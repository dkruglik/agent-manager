// The processes of a pane's launches, read from /proc (plan flow F8). A launch is marked by
// AM_LAUNCH=<runId> in the pane's environment; a running pane is also known by its root's process
// group, session and descendants. This module only lists and rechecks, it never signals.
import fs from 'node:fs';
import { sweepExclude } from './config.js';
import { codeOf, logOnce } from './log-once.js';

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRunId = (id) => typeof id === 'string' && RUN_ID.test(id);

// A listing takes an entry it cannot read for absent. That is expected of a process that just ended
// (ENOENT, ESRCH) and of one we may not look into (EACCES, EPERM). Anything else counts only for a
// process that may be our own user's: it is said once, and the listing can say that it may have
// missed one. Another user's entry never counts, however long it fails.
const GONE = new Set(['ENOENT', 'ESRCH']);
const CLOSED = new Set(['EACCES', 'EPERM']);
let missed = 0, lastMiss = null;
// Not ours only when its owner says so, or it has ended.
function mayBeOurs(pid, uid, procRoot) {
  try { return fs.statSync(`${procRoot}/${pid}`).uid === uid; } catch (e) { return !GONE.has(e?.code); }
}
function unreadable(e, absent, pid, uid, procRoot) {
  if (!GONE.has(e?.code) && !CLOSED.has(e?.code) && mayBeOurs(pid, uid, procRoot)) {
    missed++;
    lastMiss = { pid: Number(pid), code: codeOf(e) };
    logOnce(`proc-unreadable ${codeOf(e)}`, e, { scope: 'sweep' });
  }
  return absent;
}
/** A process that may or may not be there: it must neither count as ended nor be signalled. */
const CANNOT_TELL = Symbol('cannot tell');

// comm may itself contain spaces and parens, so parse after the LAST ')'. Without a readable
// start time a process cannot be told from a later one with its pid.
function readStat(pid, procRoot, uid = process.getuid?.()) {
  let raw;
  try { raw = fs.readFileSync(`${procRoot}/${pid}/stat`, 'utf8'); } catch (e) {
    unreadable(e, null, pid, uid, procRoot);
    return GONE.has(e?.code) ? null : CANNOT_TELL;
  }
  const f = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
  const [state, ppid, pgrp, sid] = [f[0], Number(f[1]), Number(f[2]), Number(f[3])];
  if (!/^\d+$/.test(f[19] || '') || ![ppid, pgrp, sid].every(Number.isInteger)) return CANNOT_TELL;
  const comm = raw.slice(raw.indexOf('(') + 1, raw.lastIndexOf(')'));
  return { state, ppid, pgrp, sid, start: f[19], comm };
}

/** The stat of a process, or null when it has ended or cannot be identified. */
export function procStat(pid, procRoot = '/proc') {
  const s = readStat(pid, procRoot);
  return s === CANNOT_TELL ? null : s;
}

const dead = (s) => s.state === 'Z' || s.state === 'X' || s.state === 'x';

function ownedBy(pid, uid, procRoot) {
  try { return fs.statSync(`${procRoot}/${pid}`).uid === uid; } catch (e) { return unreadable(e, false, pid, uid, procRoot); }
}

// The run id of a process, only from a whole NUL-delimited entry of its environment.
function markerOf(pid, wanted, uid, procRoot) {
  if (!wanted.size) return null;
  let environ;
  try { environ = fs.readFileSync(`${procRoot}/${pid}/environ`, 'latin1'); } catch (e) { return unreadable(e, null, pid, uid, procRoot); }
  for (const entry of environ.split('\0')) {
    const id = wanted.get(entry);
    if (id) return id;
  }
  return null;
}

function cmdlineOf(pid, uid, procRoot) {
  try { return fs.readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8').replace(/\0+$/, '').replaceAll('\0', ' '); } catch (e) { return unreadable(e, '', pid, uid, procRoot); }
}

// This process, the pids a caller adds, and all their ancestors: never signalled.
function protectedPids(extra, all) {
  const set = new Set();
  for (const from of [process.pid, process.ppid, ...extra]) {
    for (let pid = from; pid > 1 && !set.has(pid); pid = all.get(pid)?.ppid) set.add(pid);
  }
  return set;
}

function withDescendants(roots, children) {
  const set = new Set(roots);
  for (const pid of set) for (const child of children.get(pid) || []) set.add(child);
  return set;
}

/**
 * One pass over /proc. Members are own-user, live processes that carry one of `runIds`, or, when
 * the root is given with its start time, sit in its group or session or descend from it.
 * `spared` are the excluded and protected pids; `keepGroup` says the root's group holds a
 * process that must not be signalled, so the group is never signalled as a whole; `unsure` says an
 * entry that may be our own could not be read, for a reason other than that it had ended, that we
 * may not look into it, or that its stat could not be parsed, and `miss` names one by pid and code.
 * Throws when /proc itself cannot be listed.
 */
export function launchProcesses({
  runIds = [], rootPid, rootStart, exclude = sweepExclude, protect = [], procRoot = '/proc', uid = process.getuid?.(),
} = {}) {
  const missedBefore = missed;
  const all = new Map();
  for (const name of fs.readdirSync(procRoot)) {
    if (!/^\d+$/.test(name)) continue;
    const s = readStat(name, procRoot, uid);
    if (s && s !== CANNOT_TELL) all.set(Number(name), s);
  }
  const children = new Map();
  for (const [pid, { ppid }] of all) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  // A root pid that now has another start time was reused: none of the root rules apply.
  const root = Number.isInteger(rootPid) && rootPid > 1 && rootStart
    && (!all.has(rootPid) || all.get(rootPid).start === rootStart) ? rootPid : null;
  const descendants = root && all.has(root) ? withDescendants([root], children) : new Set();
  const wanted = new Map(runIds.filter(isRunId).map((id) => [`AM_LAUNCH=${id}`, id]));

  const found = [];
  const foreign = new Set();
  for (const [pid, s] of all) {
    if (pid <= 1 || dead(s)) continue;
    if (!ownedBy(pid, uid, procRoot)) { foreign.add(pid); continue; }
    const member = {
      pid, start: s.start, pgrp: s.pgrp, comm: s.comm,
      marker: markerOf(pid, wanted, uid, procRoot),
      group: !!root && s.pgrp === root,
      session: !!root && s.sid === root,
      descent: descendants.has(pid),
    };
    if (member.marker || member.group || member.session || member.descent) {
      found.push({ ...member, cmdline: cmdlineOf(pid, uid, procRoot) });
    }
  }
  // A shared daemon's descendants may serve other panes, so they are spared with it. Of the
  // protected processes only themselves: every pane descends from the AM server.
  const excluded = withDescendants(found.filter((m) => exclude.some((p) => m.cmdline.match(p))).map((m) => m.pid), children);
  const spared = new Set([...excluded, ...protectedPids(protect, all)]);
  const keepGroup = !!root && [...all].some(([pid, s]) => s.pgrp === root && !dead(s) && (spared.has(pid) || foreign.has(pid)));
  return { members: found.filter((m) => !spared.has(m.pid)), spared, keepGroup, root, unsure: missed > missedBefore, miss: missed > missedBefore ? lastMiss : null };
}

const isSame = (s, member) => !!s && s.start === member.start && !dead(s);

/**
 * May this very process (same pid and start time) still be running? A zombie is not. One that cannot
 * be read for another reason than having ended counts as running, unless its pid now belongs to
 * another user.
 */
export function memberAlive(member, procRoot = '/proc', uid = process.getuid?.()) {
  const s = readStat(member.pid, procRoot, uid);
  return s === CANNOT_TELL ? mayBeOurs(member.pid, uid, procRoot) : isSame(s, member);
}

/**
 * The recheck before SIGKILL, and before SIGTERM of a carried survivor: same start time, own user,
 * and one rule that found it still holds.
 * For a member found by group or descent the start time is the whole check: descent cannot be read
 * again once the root has exited, and the group is not compared.
 */
export function stillMember(member, { rootPid, procRoot = '/proc', uid = process.getuid?.() } = {}) {
  if (!isSame(procStat(member.pid, procRoot), member) || !ownedBy(member.pid, uid, procRoot)) return false;
  if (member.group || member.descent) return true;
  if (member.marker && markerOf(member.pid, new Map([[`AM_LAUNCH=${member.marker}`, member.marker]]), uid, procRoot)) return true;
  return member.session && procStat(member.pid, procRoot)?.sid === rootPid;
}

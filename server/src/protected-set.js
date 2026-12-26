// Protected set and victim choice of the hard limit. Pure functions over one
// process-tree sample: [{ pid, ppid, startTime, rssBytes, comm }].

/** A command name matches an entry of `names`; a trailing `*` means prefix. */
export const hasCliName = (comm, names) => names.some((n) => (n.endsWith('*') ? comm.startsWith(n.slice(0, -1)) : comm === n));

function index(tree) {
  const byPid = new Map(tree.map((p) => [p.pid, p]));
  const kids = new Map();
  for (const p of tree) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  return { byPid, kidsOf: (pid) => kids.get(pid) || [] };
}

/**
 * Pids that stage 1 must never signal: the pane root; the agent's known pid and
 * everything between it and the root; the first process named like the agent CLI
 * on each path from the root, and every process between it and the root; a named
 * process whose parent is protected (a named process under an unprotected one,
 * as in claude -> bash -> claude, is not); and, when no process matches the
 * CLI's names and no agent pid is known, every direct child of the root.
 */
export function protectedPids(tree, rootPid, names, exactAgentPid = null) {
  const { byPid, kidsOf } = index(tree);
  const out = new Set([rootPid]);
  const named = (p) => hasCliName(p.comm || '', names);
  const exactKnown = Number.isInteger(exactAgentPid) && byPid.has(exactAgentPid);
  if (exactKnown) { // known agent pid, and the chain up to the root
    for (let p = byPid.get(exactAgentPid); p && !out.has(p.pid); p = byPid.get(p.ppid)) out.add(p.pid);
  }
  const seen = new Set();
  const walk = (pid, path) => { // the first named process on each path
    if (seen.has(pid)) return;
    seen.add(pid);
    if (named(byPid.get(pid))) { for (const q of [...path, pid]) out.add(q); return; }
    for (const c of kidsOf(pid)) walk(c, [...path, pid]);
  };
  if (byPid.has(rootPid)) walk(rootPid, []);
  for (const queue = [...out]; queue.length;) { // named processes under a protected one
    for (const c of kidsOf(queue.shift())) if (!out.has(c) && named(byPid.get(c))) { out.add(c); queue.push(c); }
  }
  if (!exactKnown && !tree.some(named)) for (const c of kidsOf(rootPid)) out.add(c);
  return out;
}

/**
 * The unprotected descendant with the largest subtree memory (an ancestor
 * wins a tie), with that subtree as `members`, children before parents.
 */
export function heaviestSubtree(tree, protectedSet, rootPid) {
  const { byPid, kidsOf } = index(tree);
  const order = [];
  const depth = new Map([[rootPid, 0]]);
  for (let queue = [rootPid]; queue.length;) {
    const pid = queue.shift();
    order.push(pid);
    for (const c of kidsOf(pid)) if (!depth.has(c)) { depth.set(c, depth.get(pid) + 1); queue.push(c); }
  }
  const sums = new Map();
  for (const pid of [...order].reverse()) {
    sums.set(pid, (byPid.get(pid).rssBytes || 0) + kidsOf(pid).reduce((s, c) => s + (sums.get(c) || 0), 0));
  }
  let best = null;
  for (const pid of order) {
    if (pid === rootPid || protectedSet.has(pid)) continue;
    if (best === null || sums.get(pid) > sums.get(best)) best = pid;
  }
  if (best === null) return null;
  const members = [];
  for (let stack = [best]; stack.length;) {
    const pid = stack.pop();
    if (!protectedSet.has(pid)) members.push(byPid.get(pid));
    stack.push(...kidsOf(pid));
  }
  members.sort((a, b) => depth.get(b.pid) - depth.get(a.pid));
  return { pid: best, bytes: sums.get(best), members };
}

// Memory limits of a test run inside an Agent Manager pane, for run-suites.mjs. The pane's memory
// guard stops the heaviest process of a pane that is over its hard limit, or over its soft limit
// while all panes together are over the host's total: a full test run is such a process.
import fs from 'node:fs';

const MIB = 1024 * 1024;
export const SUITE_MB = 250;    // node, a test server and a pane
export const BROWSER_MB = 1200; // measured 1.0 to 1.3 GiB for Chromium and its helpers
const MARGIN_MB = 100;
export const MAX_WAIT_MS = 10 * 60_000; // for a busy host, over the whole run

/** The MiB a suite is expected to need, from its source. */
export const needMb = (src) => (/['"]playwright['"]/.test(src) ? BROWSER_MB : SUITE_MB);

/** The guard's limits and what is in use, in MiB, or null: not in a pane, guard off, or no answer. */
export async function readLimits(env = process.env, { timeoutMs = 2000 } = {}) {
  if (!env.AM_ID || !env.AM_PORT) return null;
  try {
    const res = await fetch(`http://${env.AM_HOST || '127.0.0.1'}:${env.AM_PORT}/api/agents?from=${encodeURIComponent(env.AM_ID)}`,
      { headers: { 'x-am-request': '1' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const { agents, resourceGuard: host } = await res.json();
    const pane = agents?.find((a) => a.id === env.AM_ID)?.resources?.memory;
    const mb = [pane?.rssBytes, pane?.softBytes, pane?.hardBytes, host?.totalRssBytes - pane?.rssBytes, host?.totalBytes].map((v) => Math.floor(v / MIB));
    if (!mb.every(Number.isFinite)) return null;
    const [paneMb, softMb, hardMb, othersMb, totalMb] = mb;
    return { paneMb, softMb, hardMb, othersMb, totalMb };
  } catch { return null; }
}

/** MiB the run may use now, beside the `baseMb` its pane used before it. */
export const budgetMb = ({ softMb, hardMb, othersMb, totalMb }, baseMb) =>
  Math.min(hardMb, Math.max(softMb, totalMb - othersMb)) - baseMb - MARGIN_MB;

/** Whether a suite that needs `need` fits beside `live` ([{ mb, needMb }]). One that does not fit even alone waits for the host, at most MAX_WAIT_MS. */
export function mayStart(live, need, budget, waitedMs) {
  if (budget === null) return true;
  if (!live.length && waitedMs >= MAX_WAIT_MS) return true;
  return live.reduce((sum, s) => sum + Math.max(s.mb, s.needMb), 0) + need <= budget;
}

/** Resident MiB of each process together with everything under it (Linux /proc; 0 when it is gone). */
export function treesMb(pids) {
  const own = new Map();
  const children = new Map();
  let names = [];
  try { names = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch { /* no /proc: every size is 0 */ }
  for (const d of names) {
    try {
      const status = fs.readFileSync(`/proc/${d}/status`, 'utf8');
      own.set(Number(d), Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] || 0) / 1024);
      const parent = Number(status.match(/^PPid:\s+(\d+)/m)?.[1]);
      children.set(parent, [...(children.get(parent) || []), Number(d)]);
    } catch { /* it exited meanwhile */ }
  }
  const sum = (pid) => (own.get(pid) || 0) + (children.get(pid) || []).reduce((total, child) => total + sum(child), 0);
  return pids.map(sum);
}

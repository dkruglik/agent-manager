// Memory limit of a test run inside an Agent Manager pane. The pane's memory guard may stop the
// run once the pane is over its soft limit, so run-suites.mjs starts another suite only when it fits.
import fs from 'node:fs';

const MIB = 1024 * 1024;
export const NEW_SUITE_MB = 250;  // a typical suite: its node process, a test server and a pane or browser
const NEW_SUITE_MS = 10_000;      // until then a suite's real size does not show yet
const MARGIN_MB = 100;

/** MiB the run may use beside what the pane uses already, or null for no limit (not in a pane, or not known). */
export async function memoryBudgetMb(env = process.env, { timeoutMs = 2000 } = {}) {
  if (!env.AM_ID || !env.AM_PORT) return null;
  try {
    const res = await fetch(`http://${env.AM_HOST || '127.0.0.1'}:${env.AM_PORT}/api/agents/${encodeURIComponent(env.AM_ID)}`,
      { headers: { 'x-am-request': '1' }, signal: AbortSignal.timeout(timeoutMs) });
    const memory = res.ok ? (await res.json()).resources?.memory : null;
    if (!memory?.softBytes || !Number.isFinite(memory.rssBytes)) return null;
    return Math.max(NEW_SUITE_MB, Math.floor((memory.softBytes - memory.rssBytes) / MIB) - MARGIN_MB);
  } catch { return null; }
}

/** Whether one more suite fits beside `live` ([{ mb, ageMs }]). Alone it always starts, so a run never stalls. */
export function mayStart(live, budgetMb) {
  if (budgetMb === null || !live.length) return true;
  const used = live.reduce((sum, s) => sum + (s.ageMs < NEW_SUITE_MS ? Math.max(s.mb, NEW_SUITE_MB) : s.mb), 0);
  return used + NEW_SUITE_MB <= budgetMb;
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

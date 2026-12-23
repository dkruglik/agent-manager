// Per-pane memory sampler (resource guard, F1). Walks each local PTY host's
// process tree, sums VmRSS, keeps the peak, and holds the soft-limit state
// and the total across panes. It only measures and notifies: stopping
// anything belongs to memory-enforcer.js.
//
// Ports (injected): readProcessTree(rootPid), notifyOperator({ title, body }),
// clock(), log(line). `settings(session)` returns the effective values of one
// session (instance settings with its override); `settings()` with no
// argument returns the instance values.

export const TOTAL_NOTIFY_PERIOD_MS = 600_000;
const MIB = 1024 * 1024;
const mib = (bytes) => `${Math.round(bytes / MIB)} MiB`;

export function createPaneMemorySampler({ ports, settings }) {
  const { readProcessTree, notifyOperator, clock } = ports;
  const log = ports.log || ((line) => console.warn(line));
  const panes = new Map(); // session id -> { host, rssBytes, peakBytes, state, sampledAt, softNotifiedAt, failed, failLogged, session, tree }
  let totalState = 'ok';
  let totalNotifiedAt = null;

  const notify = (message) => {
    log(`[resource-guard] ${message.title}: ${message.body}`);
    const failed = (e) => log(`[resource-guard] notification failed: ${(e && e.message) || e}`);
    try { Promise.resolve(notifyOperator(message)).catch(failed); } catch (e) { failed(e); }
  };

  const totalBytes = () => { let sum = 0; for (const p of panes.values()) sum += p.rssBytes; return sum; };

  function updateTotal() {
    const limit = settings().memoryTotalBytes;
    const sum = totalBytes();
    const next = sum >= limit ? 'over-total' : 'ok';
    if (next === 'over-total' && totalState !== 'over-total') {
      const now = clock();
      if (totalNotifiedAt === null || now - totalNotifiedAt >= TOTAL_NOTIFY_PERIOD_MS) {
        totalNotifiedAt = now;
        notify({ title: 'Host memory over its limit', body: `All panes use ${mib(sum)}, the limit is ${mib(limit)}. New subagents are refused.` });
      }
    }
    totalState = next;
  }

  function applyLimits(session, pane, { memorySoftBytes: soft, memoryHardBytes: hard }) {
    pane.state = pane.rssBytes >= hard ? 'over-hard' : pane.rssBytes >= soft ? 'over-soft' : 'ok';
    if (pane.rssBytes >= soft && pane.softNotifiedAt === null) {
      pane.softNotifiedAt = clock();
      notify({ title: `${session.name || session.id} uses a lot of memory`, body: `${session.name || session.id} (${session.id}) is at ${mib(pane.rssBytes)}, soft limit ${mib(soft)}.` });
    }
  }

  async function sample(session, host) {
    const pid = host?.pty?.pid;
    if (!Number.isInteger(pid) || pid <= 1) { panes.delete(session.id); updateTotal(); return; }
    let pane = panes.get(session.id);
    if (!pane || pane.host !== host) {
      pane = { host, rssBytes: 0, peakBytes: 0, state: 'ok', sampledAt: null, softNotifiedAt: null, failed: false, failLogged: false, session, tree: [] };
      panes.set(session.id, pane);
    }
    let tree;
    try {
      tree = await readProcessTree(pid);
      if (!Array.isArray(tree) || tree.length === 0) throw new Error('process tree is empty');
    } catch (e) {
      pane.failed = true;
      if (!pane.failLogged) { pane.failLogged = true; log(`[resource-guard] cannot read the process tree of ${session.id}: ${(e && e.message) || e}`); }
      return;
    }
    if (panes.get(session.id) !== pane) return; // cleared or relaunched while reading
    pane.failed = false;
    pane.rssBytes = tree.reduce((sum, p) => sum + (p.rssBytes || 0), 0);
    pane.peakBytes = Math.max(pane.peakBytes, pane.rssBytes);
    pane.sampledAt = clock();
    pane.session = session;
    pane.tree = tree;
    applyLimits(session, pane, settings(session));
    updateTotal();
  }

  return {
    sample,
    read(sessionId) {
      const p = panes.get(sessionId);
      return !p ? null : { rssBytes: p.rssBytes, peakBytes: p.peakBytes, state: p.state, sampledAt: p.sampledAt, failed: p.failed };
    },
    // The last good sample of every pane, with the tree it read, for the
    // enforcer: [{ id, session, host, rssBytes, state, failed, tree }].
    entries() {
      return [...panes].map(([id, p]) => ({ id, session: p.session, host: p.host, rssBytes: p.rssBytes, state: p.state, failed: p.failed, tree: p.tree || [] }));
    },
    total() { return { rssBytes: totalBytes(), state: totalState }; },
    clear(sessionId) { panes.delete(sessionId); updateTotal(); },
  };
}

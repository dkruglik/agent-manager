// Per-pane memory sampler of the resource guard. Walks each local PTY host's
// process tree, sums VmRSS, keeps the peak, and holds the soft-limit state
// and the total across panes. It only measures and notifies: stopping
// anything belongs to memory-enforcer.js. createSamplingLoop drives it with
// one shared timer and one /proc snapshot per round.
//
// Ports (injected): readProcessTree(rootPid), notifyOperator({ title, body }),
// clock(), log(line). `settings(session)` returns the effective values of one
// session (instance settings with its override); `settings()` with no
// argument returns the instance values.

export const TOTAL_NOTIFY_PERIOD_MS = 600_000;
export const FAILED_SAMPLES_LEFT_OUT = 3; // a pane that failed this many samples in a row leaves the total
export const PANE_STATE = Object.freeze({ OK: 'ok', OVER_SOFT: 'over-soft', OVER_HARD: 'over-hard' });
export const TOTAL_STATE = Object.freeze({ OK: 'ok', OVER: 'over-total' });
const MIB = 1024 * 1024;
export const mib = (bytes) => `${Math.round(bytes / MIB)} MiB`;
const reason = (e) => (e && e.message) || String(e);

/** Logs a message and sends it to the operator; a failing push is logged, never thrown. */
export function createNotifier(notifyOperator, log) {
  return (message) => {
    log(`[resource-guard] ${message.title}: ${message.body}`);
    const failed = (e) => log(`[resource-guard] notification failed: ${reason(e)}`);
    try { Promise.resolve(notifyOperator(message)).catch(failed); } catch (e) { failed(e); }
  };
}

export function createPaneMemorySampler({ ports, settings }) {
  const { readProcessTree, notifyOperator, clock } = ports;
  const log = ports.log || ((line) => console.warn(line));
  const panes = new Map(); // session id -> { host, rssBytes, peakBytes, state, sampledAt, softNotifiedAt, failed, failStreak, failLogged, session, tree }
  let totalState = TOTAL_STATE.OK;
  let totalNotifiedAt = null;
  const notify = createNotifier(notifyOperator, log);

  const counted = (p) => p.failStreak < FAILED_SAMPLES_LEFT_OUT;
  const totalBytes = () => { let sum = 0; for (const p of panes.values()) if (counted(p)) sum += p.rssBytes; return sum; };

  function updateTotal() {
    const limit = settings().memoryTotalBytes;
    const sum = totalBytes();
    const next = sum >= limit ? TOTAL_STATE.OVER : TOTAL_STATE.OK;
    if (next === TOTAL_STATE.OVER && totalState !== TOTAL_STATE.OVER) {
      const now = clock();
      if (totalNotifiedAt === null || now - totalNotifiedAt >= TOTAL_NOTIFY_PERIOD_MS) {
        totalNotifiedAt = now;
        const refusal = settings().enabled ? ' New subagents are refused.' : '';
        notify({ title: 'Host memory over its limit', body: `All panes use ${mib(sum)}, the limit is ${mib(limit)}.${refusal}` });
      }
    }
    totalState = next;
  }

  function applyLimits(session, pane, { memorySoftBytes: soft, memoryHardBytes: hard }) {
    pane.state = pane.rssBytes >= hard ? PANE_STATE.OVER_HARD : pane.rssBytes >= soft ? PANE_STATE.OVER_SOFT : PANE_STATE.OK;
    if (pane.rssBytes >= soft && pane.softNotifiedAt === null) {
      pane.softNotifiedAt = clock();
      notify({ title: `${session.name || session.id} uses a lot of memory`, body: `${session.name || session.id} (${session.id}) is at ${mib(pane.rssBytes)}, soft limit ${mib(soft)}.` });
    }
  }

  function sampleFailed(session, pane, e) {
    pane.failed = true;
    pane.failStreak += 1;
    if (!pane.failLogged) { pane.failLogged = true; log(`[resource-guard] cannot read the process tree of ${session.id}: ${reason(e)}`); }
    if (pane.failStreak === FAILED_SAMPLES_LEFT_OUT) {
      log(`[resource-guard] ${session.id} failed ${pane.failStreak} samples in a row and is left out of the total until it samples again`);
      updateTotal();
    }
  }

  // `readTree` replaces the port for one call: the shared loop passes a slice of its snapshot.
  async function sample(session, host, readTree = readProcessTree) {
    const pid = host?.pty?.pid;
    if (!Number.isInteger(pid) || pid <= 1) { panes.delete(session.id); updateTotal(); return; }
    let pane = panes.get(session.id);
    if (!pane || pane.host !== host) {
      pane = { host, rssBytes: 0, peakBytes: 0, state: PANE_STATE.OK, sampledAt: null, softNotifiedAt: null, failed: false, failStreak: 0, failLogged: false, session, tree: [] };
      panes.set(session.id, pane);
    }
    let tree;
    try {
      tree = await readTree(pid);
      if (!Array.isArray(tree) || tree.length === 0) throw new Error('process tree is empty');
    } catch (e) {
      sampleFailed(session, pane, e);
      return;
    }
    if (panes.get(session.id) !== pane) return; // cleared or relaunched while reading
    pane.failed = false;
    pane.failStreak = 0;
    pane.failLogged = false;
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

/**
 * One shared timer for every pane. Each round takes one /proc snapshot, slices
 * it per pane for the sampler, then runs `afterSample(session, host, { startedAt })`
 * (the enforcer tick and the sweep). Rounds never overlap, a fault in one pane
 * is logged and the others go on, and the timer is re-armed whatever happens.
 *
 * Ports: readSnapshot(), sliceTree(snapshot, pid), targets() -> [{ session, host }],
 * setTimer(fn, ms) -> handle (unref'd by the caller or here), clearTimer(h),
 * intervalMs() (read every round), log(line), clock().
 */
export function createSamplingLoop({ ports, sampler, afterSample }) {
  const { readSnapshot, targets, setTimer, clearTimer, intervalMs } = ports;
  const clock = ports.clock || Date.now;
  const log = ports.log || ((line) => console.warn(line));
  let timer = null;
  let running = false;

  const arm = (ms) => {
    timer = setTimer(round, ms);
    timer?.unref?.();
  };

  async function samplePane({ session, host }, snapshot, snapshotError) {
    const startedAt = clock();
    const readTree = snapshotError ? async () => { throw snapshotError; } : (pid) => ports.sliceTree(snapshot, pid);
    try {
      await sampler.sample(session, host, readTree);
      await afterSample(session, host, { startedAt });
    } catch (e) { log(`[resource-guard] sample of ${session && session.id} failed: ${reason(e)}`); }
  }

  async function round() {
    timer = null;
    running = true;
    try {
      const list = targets();
      if (list.length) {
        let snapshot = null;
        let snapshotError = null;
        try { snapshot = await readSnapshot(); } catch (e) { snapshotError = e; }
        for (const target of list) await samplePane(target, snapshot, snapshotError);
      }
    } catch (e) { log(`[resource-guard] sampling round failed: ${reason(e)}`); }
    running = false;
    let ms = 5000;
    try { ms = intervalMs(); } catch (e) { log(`[resource-guard] interval unreadable: ${reason(e)}`); }
    arm(ms);
  }

  return {
    // A new pane starts: sample at once. A round already under way picks the pane up itself.
    start() {
      if (running) return;
      if (timer) clearTimer(timer);
      arm(0);
    },
    stop() { if (timer) clearTimer(timer); timer = null; },
  };
}

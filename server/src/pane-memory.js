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
    const quiet = e && e.loggedForRound; // the loop already logged this snapshot failure once
    if (!pane.failLogged) { pane.failLogged = true; if (!quiet) log(`[resource-guard] cannot read the process tree of ${session.id}: ${reason(e)}`); }
    if (pane.failStreak === FAILED_SAMPLES_LEFT_OUT) {
      if (!quiet) log(`[resource-guard] ${session.id} failed ${pane.failStreak} samples in a row and is left out of the total until it samples again`);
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
 * (the enforcer tick) and, without holding up the next pane's sample,
 * `sweep(session, host)`. A pane never has two sweeps at once, and its next
 * enforcer step waits for its sweep. Rounds never overlap, a fault in one pane
 * is logged and the others go on, and the timer is re-armed whatever happens.
 * A pane launched during a round is sampled by a second round right after it.
 *
 * Ports: readSnapshot(), sliceTree(snapshot, pid), targets() -> [{ session, host }],
 * isCurrent(target) (optional: false once the host has exited or been replaced),
 * setTimer(fn, ms) -> handle (unref'd by the caller or here), clearTimer(h),
 * intervalMs() (read every round), log(line), clock().
 */
export function createSamplingLoop({ ports, sampler, afterSample, sweep }) {
  const { readSnapshot, targets, setTimer, clearTimer, intervalMs } = ports;
  const isCurrent = ports.isCurrent || (() => true);
  const clock = ports.clock || Date.now;
  const log = ports.log || ((line) => console.warn(line));
  const LAUNCH_REARM_WITHIN_MS = 1000;
  let timer = null;
  let dueAt = 0;
  let running = false;
  let launchedDuringRound = false;
  const sweeping = new Map(); // session id -> promise of its running sweep
  const slowSweeps = new Set(); // panes whose tick was skipped for a sweep that outlasts an interval (logged once)
  let failedRounds = 0; // rounds in a row that could not read the process list

  const arm = (ms) => {
    dueAt = clock() + ms;
    timer = setTimer(round, ms);
    timer?.unref?.();
  };

  function startSweep({ session, host }) {
    if (!sweep || sweeping.has(session.id)) return;
    const done = Promise.resolve().then(() => sweep(session, host))
      .catch((e) => log(`[resource-guard] sweep of ${session.id} failed: ${reason(e)}`))
      .finally(() => { if (sweeping.get(session.id) === done) sweeping.delete(session.id); });
    sweeping.set(session.id, done);
  }

  // One deadline for the whole round's sweep waits: one interval in total, however many
  // panes still sweep. The timer starts at the first wait and is unref'd when the injected timer allows.
  function roundDeadline() {
    const d = { handle: null, expired: Promise.resolve(false) };
    d.wait = () => {
      if (!d.handle) {
        d.expired = new Promise((res) => { d.handle = setTimer(() => res(false), Math.max(1, intervalOrDefault())); });
        d.handle?.unref?.();
      }
      return d.expired;
    };
    d.close = () => { if (d.handle) clearTimer(d.handle); };
    return d;
  }

  // Waits for the pane's previous sweep until the round's deadline; false: it is still running,
  // the pane's tick is skipped this round (logged once per pane until its sweep has ended).
  async function sweepFinished(id, deadline) {
    const running = sweeping.get(id);
    if (!running) { slowSweeps.delete(id); return true; }
    if (slowSweeps.has(id)) return false; // already marked slow and still running: no new wait, no new reaction
    const done = await Promise.race([running.then(() => true), deadline.wait()]);
    if (done) { slowSweeps.delete(id); return true; }
    if (!slowSweeps.has(id)) { slowSweeps.add(id); log(`[resource-guard] the sweep of ${id} runs longer than one interval; its limits are not enforced until it ends`); }
    return false;
  }

  function intervalOrDefault() {
    try { return intervalMs(); } catch { return 5000; }
  }

  async function samplePane(target, snapshot, snapshotError, deadline) {
    const { session, host } = target;
    try {
      if (!isCurrent(target)) return; // exited or relaunched since the round began
      const startedAt = clock();
      const readTree = snapshotError ? async () => { throw snapshotError; } : (pid) => ports.sliceTree(snapshot, pid);
      await sampler.sample(session, host, readTree);
      if (!isCurrent(target)) return;
      if (!(await sweepFinished(session.id, deadline))) return;
      await afterSample(session, host, { startedAt });
      startSweep(target);
    } catch (e) { log(`[resource-guard] sample of ${session && session.id} failed: ${reason(e)}`); }
  }

  // Logged on the first failed round, on the third (the limits are no longer enforced) and on recovery.
  async function readRound(list) {
    try {
      const snapshot = await readSnapshot();
      if (failedRounds > 0) log('[resource-guard] the process list can be read again');
      failedRounds = 0;
      return { snapshot, snapshotError: null };
    } catch (e) {
      failedRounds += 1;
      const why = `${e && e.code ? `${e.code}: ` : ''}${reason(e)}`;
      if (failedRounds === 1) log(`[resource-guard] cannot read the process list, ${list.length} pane(s) not sampled: ${why}`);
      if (failedRounds === FAILED_SAMPLES_LEFT_OUT) log(`[resource-guard] cannot read the process list for ${failedRounds} rounds in a row: panes are left out of the total, the limits are not enforced (${why})`);
      return { snapshot: null, snapshotError: Object.assign(new Error(reason(e)), { loggedForRound: true, code: e && e.code }) };
    }
  }

  async function round() {
    timer = null;
    running = true;
    const deadline = roundDeadline();
    try {
      const list = targets();
      if (list.length) {
        const { snapshot, snapshotError } = await readRound(list);
        for (const target of list) await samplePane(target, snapshot, snapshotError, deadline);
      }
    } catch (e) { log(`[resource-guard] sampling round failed: ${reason(e)}`); }
    deadline.close();
    running = false;
    let ms = 5000;
    try { ms = intervalMs(); } catch (e) { log(`[resource-guard] interval unreadable: ${reason(e)}`); }
    const again = launchedDuringRound;
    launchedDuringRound = false;
    arm(again ? 0 : ms);
  }

  return {
    // A new pane starts: sample at once, unless a round is running (it is followed
    // at once by another) or one is due within a second.
    start() {
      if (running) { launchedDuringRound = true; return; }
      if (timer && dueAt - clock() <= LAUNCH_REARM_WITHIN_MS) return;
      if (timer) clearTimer(timer);
      arm(0);
    },
    stop() { if (timer) clearTimer(timer); timer = null; },
  };
}

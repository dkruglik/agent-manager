// Hard limit and total limit of the resource guard. Stage 1 signals the
// heaviest unprotected descendant of a pane (SIGTERM, then SIGKILL after a
// grace); stage 2 stops the pane when it is still a target on a sample taken
// after stage 1. It decides on the samples of pane-memory.js and acts only
// through injected ports.
//
// Ports: signalProcess(pid, signal), stopPane(sessionId), notifyOperator({ title, body }),
// readStartTime(pid) -> start time or null, clock(), setTimer(fn, ms), clearTimer(handle),
// stopEscalateMs(), log(line). `settings(session)` gives a session's effective values.
// A guard fault is logged and never thrown out of tick() or a timer.
import { cliById, isAgentCli } from './config.js';
import { protectedPids, heaviestSubtree } from './protected-set.js';
import { PANE_STATE, TOTAL_STATE, mib, createNotifier } from './pane-memory.js';

export const KILL_GRACE_MS = 5000;
// Phases of a pane's stage: SIGTERM sent and the kill timer pending; the grace is
// over and a later sample may stop the pane; a stop was tried (it may have failed).
export const STAGE = Object.freeze({ GRACE: 'grace', READY: 'ready', STOPPING: 'stopping' });
const MAX_STOP_RETRIES = 1;
const reason = (e) => (e && e.message) || String(e);
const label = (session) => session.name || session.id;

const processNames = (session) => {
  const names = cliById(session.cli)?.processNames;
  return isAgentCli(session.cli) && Array.isArray(names) && names.length ? names : null;
};

export function createMemoryEnforcer({ ports, settings, sampler }) {
  const { signalProcess, stopPane, readStartTime, clock, setTimer, clearTimer } = ports;
  const log = ports.log || ((line) => console.warn(line));
  // id -> { host, session, phase, graceDoneAt, timer, victims, stopTries, retryAt, stopFailNoted }
  const stages = new Map();
  const notified = new Map(); // id -> host that already got the stage 1 notification
  const note = createNotifier(ports.notifyOperator, log);

  // Each pid is re-read just before its signal; a changed start time means
  // the pid belongs to another process now, and nothing is sent. Returns the
  // number of signals sent.
  async function signalAll(list, signal) {
    let sent = 0;
    for (const rec of list) {
      try {
        const start = await readStartTime(rec.pid);
        if (start !== rec.startTime) {
          log(`[resource-guard] ${signal} to ${rec.pid} skipped: ${start === null ? 'the process is gone' : 'the pid belongs to another process now (start time changed)'}`);
          continue;
        }
        signalProcess(rec.pid, signal);
        sent += 1;
        log(`[resource-guard] ${signal} to ${rec.pid} (${rec.comm}, ${mib(rec.rssBytes)})`);
      } catch (e) { log(`[resource-guard] ${signal} to ${rec.pid} skipped: ${reason(e)}`); }
    }
    return sent;
  }

  // The one pane the total limit acts on: the largest agent pane at or above its own soft limit.
  function totalTargetId() {
    if (sampler.total().state !== TOTAL_STATE.OVER) return null;
    let best = null;
    for (const e of sampler.entries()) {
      if (!e.session || e.failed || !processNames(e.session) || e.state === PANE_STATE.OK) continue;
      if (best === null || e.rssBytes > best.rssBytes) best = e;
    }
    return best && best.id;
  }

  const isTarget = (entry) => entry.state === PANE_STATE.OVER_HARD || totalTargetId() === entry.id;

  function clearStage(id) {
    const st = stages.get(id);
    if (st?.timer) clearTimer(st.timer);
    stages.delete(id);
  }

  async function graceExpired(id, st) {
    st.timer = null;
    try {
      if (stages.get(id) === st && settings(st.session).enabled) await signalAll(st.victims, 'SIGKILL');
    } catch (e) {
      log(`[resource-guard] kill step of ${id} failed: ${reason(e)}`);
    } finally {
      if (stages.get(id) === st) { st.phase = STAGE.READY; st.graceDoneAt = clock(); }
    }
  }

  function announceCutBack(session, entry, choice, sent) {
    if (sent === 0 || notified.get(session.id) === entry.host) return;
    notified.set(session.id, entry.host);
    const top = choice.members[choice.members.length - 1];
    const kids = choice.members.length - 1;
    const what = kids > 0 ? `${top.comm} and its ${kids} children` : top.comm;
    note({ title: `Memory guard cut back a process in ${label(session)}`, body: `${label(session)} (${session.id}) is at ${mib(entry.rssBytes)}. Stopped ${what} (${mib(choice.bytes)}).` });
  }

  async function stageOne(session, host, entry) {
    const root = host.pty.pid;
    const prot = protectedPids(entry.tree, root, processNames(session), host.exactAgentPid);
    const choice = heaviestSubtree(entry.tree, prot, root);
    const st = { host, session, phase: choice ? STAGE.GRACE : STAGE.READY, graceDoneAt: clock(), timer: null, victims: choice ? choice.members : [], stopTries: 0, retryAt: 0, stopFailNoted: false };
    stages.set(session.id, st);
    if (!choice) return;
    st.graceDoneAt = null;
    st.timer = setTimer(() => { graceExpired(session.id, st).catch((e) => log(`[resource-guard] kill step of ${session.id} failed: ${reason(e)}`)); }, KILL_GRACE_MS);
    announceCutBack(session, entry, choice, await signalAll(choice.members, 'SIGTERM'));
  }

  async function stageTwo(session, host, entry, st) {
    const rest = entry.tree.filter((p) => p.pid !== host.pty.pid);
    st.phase = STAGE.STOPPING;
    st.stopTries += 1;
    st.retryAt = clock() + ports.stopEscalateMs() + KILL_GRACE_MS;
    try {
      await stopPane(session.id);
    } catch (e) {
      log(`[resource-guard] stopping ${session.id} failed: ${reason(e)}`);
      if (!st.stopFailNoted) {
        st.stopFailNoted = true;
        note({ title: `Memory guard could not stop ${label(session)}`, body: `${label(session)} (${session.id}) is at ${mib(entry.rssBytes)} and is still over its limit; stopping the pane failed: ${reason(e)}.` });
      }
      return;
    }
    note({ title: `Memory guard stopped ${label(session)}`, body: `${label(session)} (${session.id}) is at ${mib(entry.rssBytes)} and is still over its limit; the pane is stopped.` });
    // Completed even if the guard is switched off meanwhile: the pane is gone.
    setTimer(() => { signalAll(rest, 'SIGKILL').catch((e) => log(`[resource-guard] kill after the stop of ${session.id} failed: ${reason(e)}`)); }, ports.stopEscalateMs());
  }

  // A stop that returned while the pane is still sampled is tried once more
  // after the escalation time plus the grace; a failed stop is retried the same way.
  const mayRetryStop = (st, startedAt) => st.stopTries <= MAX_STOP_RETRIES && startedAt >= st.retryAt;

  async function run(session, host, startedAt) {
    const entry = sampler.entries().find((e) => e.id === session.id);
    if (!entry || entry.host !== host || !processNames(session)) return;
    let st = stages.get(session.id);
    if (st && st.host !== host) { clearStage(session.id); st = undefined; }
    if (!settings(session).enabled) {
      if (st && st.phase !== STAGE.STOPPING) clearStage(session.id);
      return;
    }
    if (entry.failed) return;
    if (!st) {
      if (isTarget(entry)) await stageOne(session, host, entry);
      return;
    }
    if (st.phase === STAGE.GRACE) return;
    if (st.phase === STAGE.READY && startedAt < st.graceDoneAt) return; // sampled before the SIGKILL landed
    if (st.phase === STAGE.STOPPING && !(mayRetryStop(st, startedAt) && isTarget(entry))) return;
    if (st.phase === STAGE.READY && !isTarget(entry)) { clearStage(session.id); return; }
    await stageTwo(session, host, entry, st);
  }

  return {
    async tick(session, host, { startedAt = clock() } = {}) {
      try { await run(session, host, startedAt); } catch (e) { log(`[resource-guard] enforcing ${session && session.id} failed: ${reason(e)}`); }
    },
    clear(id) { clearStage(id); notified.delete(id); },
  };
}

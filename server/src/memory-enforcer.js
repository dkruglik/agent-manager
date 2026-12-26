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
// over and a later sample may stop the pane; a stop was tried (it may have failed);
// the stop tries are used up, or a stop was refused, and the guard leaves the pane alone
// until it is below the limit that made it a target. Cause 'hard': it is below its hard limit and is not
// the total target at that moment (if it is, its cause switches to 'total' in place).
// Cause 'total': its own state is OK. The total falling under its limit does not end it.
export const STAGE = Object.freeze({ GRACE: 'grace', READY: 'ready', STOPPING: 'stopping', GIVEN_UP: 'given-up' });
const MAX_STOP_RETRIES = 1;
// Outcome notices per pane launch: a pane that survives every stop and keeps crossing its limit must not flood the operator.
const MAX_OUTCOME_NOTICES = 8;
// The text of an error, without a final period: it is put inside a sentence.
const reason = (e) => String((e && e.message) || e).replace(/\.+$/, '');
const label = (session) => session.name || session.id;

const processNames = (session) => {
  const names = cliById(session.cli)?.processNames;
  return isAgentCli(session.cli) && Array.isArray(names) && names.length ? names : null;
};

export function createMemoryEnforcer({ ports, settings, sampler }) {
  const { signalProcess, stopPane, readStartTime, clock, setTimer, clearTimer } = ports;
  const log = ports.log || ((line) => console.warn(line));
  // id -> { host, session, phase, graceDoneAt, timer, victims, stopTries, retryAt, stopSent, cause }
  const stages = new Map();
  const notified = new Map(); // id -> host that already got the stage 1 notification
  const stopNoted = new Map(); // id -> host that already got a "could not stop" notification for a failed try
  // id -> { host, kind, count }: the last outcome notice of this launch ('failed', 'stopped' or
  // 'gave-up') and how many were sent. A notice is sent unless its kind was the last one sent, so
  // the operator's last notice says what happened last; after MAX_OUTCOME_NOTICES the rest is logged.
  const lastNotice = new Map();
  // Sends an outcome notice, or logs its text when the kind repeats or the launch's notices are used up.
  function announce(session, entry, kind, title, body) {
    const last = lastNotice.get(session.id);
    const count = last && last.host === entry.host ? last.count : 0;
    if (count >= MAX_OUTCOME_NOTICES) { log(`[resource-guard] not notified (notice cap reached): ${body}`); return; }
    if (count > 0 && last.kind === kind) { log(`[resource-guard] not notified (same as the last notice): ${body}`); return; }
    lastNotice.set(session.id, { host: entry.host, kind, count: count + 1 });
    // The last notice of a launch must not claim a state: later outcomes are not announced.
    const tail = count + 1 === MAX_OUTCOME_NOTICES
      ? ' This pane keeps crossing its limit and has survived stops in this launch, so it may still be running over its limit. Further stops and give-ups are only in the server log until the pane is relaunched.' : '';
    note({ title, body: body + tail });
  }
  const note = createNotifier(ports.notifyOperator, log);

  // Each pid is re-read just before its signal; a changed start time means
  // the pid belongs to another process now, and nothing is sent. Returns the
  // records whose signal was sent. A SIGKILL to a process that is already gone
  // is the normal outcome of a SIGTERM and is not logged.
  async function signalAll(list, signal) {
    const sent = [];
    for (const rec of list) {
      try {
        const start = await readStartTime(rec.pid);
        if (start !== rec.startTime) {
          if (start !== null || signal !== 'SIGKILL') log(`[resource-guard] ${signal} to ${rec.pid} skipped: ${start === null ? 'the process is gone' : 'the pid belongs to another process now (start time changed)'}`);
          continue;
        }
        signalProcess(rec.pid, signal);
        sent.push(rec);
        log(`[resource-guard] ${signal} to ${rec.pid} (${rec.comm}, ${mib(rec.rssBytes)})`);
      } catch (e) { log(`[resource-guard] ${signal} to ${rec.pid} skipped: ${reason(e)}`); }
    }
    return sent;
  }

  // The one pane the total limit acts on: the largest agent pane at or above its own soft limit.
  // A failed pane and a pane the guard gave up on are left out; `includeGivenUp` is the id of one
  // given-up pane to count all the same (asked for that pane itself, to see whether it would be the target).
  function totalTargetId(includeGivenUp = null) {
    if (sampler.total().state !== TOTAL_STATE.OVER) return null;
    let best = null;
    for (const e of sampler.entries()) {
      if (!e.session || e.failed || !processNames(e.session) || e.state === PANE_STATE.OK) continue;
      const st = stages.get(e.id);
      if (st && st.phase === STAGE.GIVEN_UP && e.id !== includeGivenUp) continue;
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

  // `sent` are the records whose signal went out, children before parents. The
  // notice names the last one (the root of the heaviest unprotected subtree, unless its
  // start time changed) and counts the others signalled with it.
  function announceCutBack(session, entry, sent) {
    if (sent.length === 0 || notified.get(session.id) === entry.host) return;
    notified.set(session.id, entry.host);
    const top = sent[sent.length - 1];
    const kids = sent.length - 1;
    const what = kids > 0 ? `${top.comm} and ${kids} more under it` : top.comm;
    const bytes = sent.reduce((sum, r) => sum + (r.rssBytes || 0), 0);
    note({ title: `Memory guard cut back a process in ${label(session)}`, body: `${label(session)} (${session.id}) is at ${mib(entry.rssBytes)}. Stopped ${what} (${mib(bytes)}).` });
  }

  async function stageOne(session, host, entry) {
    const root = host.pty.pid;
    const prot = protectedPids(entry.tree, root, processNames(session), host.exactAgentPid);
    const choice = heaviestSubtree(entry.tree, prot, root);
    const cause = entry.state === PANE_STATE.OVER_HARD ? 'hard' : 'total';
    const st = { host, session, phase: choice ? STAGE.GRACE : STAGE.READY, graceDoneAt: clock(), timer: null, victims: choice ? choice.members : [], stopTries: 0, retryAt: 0, stopSent: false, cause };
    stages.set(session.id, st);
    if (!choice) return;
    st.graceDoneAt = null;
    st.timer = setTimer(() => { graceExpired(session.id, st).catch((e) => log(`[resource-guard] kill step of ${session.id} failed: ${reason(e)}`)); }, KILL_GRACE_MS);
    announceCutBack(session, entry, await signalAll(choice.members, 'SIGTERM'));
  }

  // A failed stop try: one "could not stop" notice per pane launch; later failures are only logged,
  // and so is a failed try after the launch's give-up notice (giveUp sets the same mark).
  function couldNotStop(session, entry, why) {
    const text = `${label(session)} (${session.id}) is at ${mib(entry.rssBytes)} and is still over its limit; ${why}.`;
    if (stopNoted.get(session.id) === entry.host) { log(`[resource-guard] ${text}`); return; }
    stopNoted.set(session.id, entry.host);
    announce(session, entry, 'failed', `Memory guard could not stop ${label(session)}`, text);
  }

  // Every sent stop is logged. The "stopped" notice goes out unless it was the launch's last
  // outcome notice: a pane that crosses its limit again and again gets one, and a stop after a
  // failed try or a give-up is announced (up to the notice cap). One SIGKILL sweep per stage, however many stops were tried.
  function onStopSent(session, entry, st, rest) {
    const first = !st.stopSent;
    st.stopSent = true;
    log(`[resource-guard] stop sent to ${session.id} at ${mib(entry.rssBytes)}`);
    announce(session, entry, 'stopped', `Memory guard stopped ${label(session)}`, `${label(session)} (${session.id}) is at ${mib(entry.rssBytes)} and is still over its limit; the pane is stopped.`);
    if (!first) return;
    // Completed even if the guard is switched off meanwhile: the pane is gone.
    setTimer(() => { signalAll(rest, 'SIGKILL').catch((e) => log(`[resource-guard] kill after the stop of ${session.id} failed: ${reason(e)}`)); }, ports.stopEscalateMs());
  }

  // What ends the given-up phase, for the notice and the log.
  const exitText = (st) => (st.cause === 'hard' ? 'it is below its hard limit and is not the total target' : 'it is below its soft limit');

  // The stop tries are used up, or a stop cannot succeed. The give-up is announced unless it was
  // the last outcome notice with the same exit condition, so below the notice cap it is the last
  // word on a pane the guard leaves alone.
  function giveUp(session, entry, st, why) {
    st.phase = STAGE.GIVEN_UP;
    log(`[resource-guard] giving up on stopping ${session.id}; it is guarded again once ${exitText(st)}`);
    const cause = why || (st.stopSent ? 'stopping the pane did not end it' : 'the pane could not be stopped');
    const text = `${label(session)} (${session.id}) is at ${mib(entry.rssBytes)} and is still over its limit; ${cause}.`;
    stopNoted.set(session.id, entry.host);
    announce(session, entry, `gave-up:${st.cause}`, `Memory guard could not stop ${label(session)}`, `${text} The guard leaves it alone until ${exitText(st)}.`);
  }

  // The one refusal the stop port has: a Codex pane bound to the shared server (runner.js stop()).
  const cannotSucceed = (e) => e && e.code === 'codex-shared-stop-unsupported';

  // The stop port answers 'sent', 'not-running' or 'kill-failed': 'sent' is a kill sent,
  // 'kill-failed' a failed try, anything else "no kill sent" (logged with its value).
  async function stageTwo(session, host, entry, st) {
    const rest = entry.tree.filter((p) => p.pid !== host.pty.pid);
    st.phase = STAGE.STOPPING;
    st.stopTries += 1;
    st.retryAt = clock() + ports.stopEscalateMs() + KILL_GRACE_MS;
    try {
      const outcome = await stopPane(session.id);
      if (outcome === 'kill-failed') couldNotStop(session, entry, 'stopping the pane failed: the kill failed (see the server log)');
      else if (outcome !== 'sent') log(`[resource-guard] stopping ${session.id} sent no kill (the stop answered ${String(outcome)})`);
      else onStopSent(session, entry, st, rest);
    } catch (e) {
      if (cannotSucceed(e)) giveUp(session, entry, st, `stopping the pane failed: ${reason(e)} (${e.code})`);
      else couldNotStop(session, entry, `stopping the pane failed: ${reason(e)}${e && e.code ? ` (${e.code})` : ''}`);
    }
  }

  // A given-up pane is guarded again below the limit that made it a target. Cause 'hard': below
  // its hard limit and not the total target (a total target switches its cause to 'total' in place,
  // with no new cycle). Cause 'total': its own state is OK.
  function recovered(st, entry) {
    if (st.cause === 'total') return entry.state === PANE_STATE.OK;
    if (entry.state === PANE_STATE.OVER_HARD) return false;
    if (totalTargetId(entry.id) !== entry.id) return true;
    st.cause = 'total';
    return false;
  }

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
    if (st.phase === STAGE.GIVEN_UP) {
      if (recovered(st, entry)) { log(`[resource-guard] ${session.id} is guarded again`); clearStage(session.id); }
      return;
    }
    const waiting = st.phase === STAGE.STOPPING && startedAt < st.retryAt;
    if (!isTarget(entry)) { // the next excursion starts at stage 1
      if (waiting && st.stopSent) return;
      if (st.stopSent) log(`[resource-guard] ${session.id} is no longer a target; the stop did not end the pane`);
      clearStage(session.id);
      return;
    }
    if (waiting) return;
    if (st.phase === STAGE.STOPPING && st.stopTries > MAX_STOP_RETRIES) { giveUp(session, entry, st); return; } // the first sample after the second stop's wait
    await stageTwo(session, host, entry, st);
  }

  return {
    async tick(session, host, { startedAt = clock() } = {}) {
      try { await run(session, host, startedAt); } catch (e) { log(`[resource-guard] enforcing ${session && session.id} failed: ${reason(e)}`); }
    },
    clear(id) { clearStage(id); notified.delete(id); stopNoted.delete(id); lastNotice.delete(id); },
  };
}

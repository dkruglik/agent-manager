// Hard limit and total limit (plan F2): stage 1 signals the heaviest
// unprotected descendant, stage 2 stops the pane. It decides on the samples
// of pane-memory.js and acts only through injected ports.
//
// Ports: signalProcess(pid, signal), stopPane(sessionId), notifyOperator({ title, body }),
// readStartTime(pid) -> start time or null, clock(), setTimer(fn, ms), clearTimer(handle),
// stopEscalateMs(), log(line). `settings(session)` gives a session's effective values.
// A guard fault is logged and never thrown out of tick() or a timer.
import { cliById, isAgentCli } from './config.js';
import { protectedPids, heaviestSubtree } from './protected-set.js';

export const KILL_GRACE_MS = 5000;
const MIB = 1024 * 1024;
const mib = (bytes) => `${Math.round(bytes / MIB)} MiB`;
const reason = (e) => (e && e.message) || String(e);

const processNames = (session) => {
  const names = cliById(session.cli)?.processNames;
  return isAgentCli(session.cli) && Array.isArray(names) && names.length ? names : null;
};

export function createMemoryEnforcer({ ports, settings, sampler }) {
  const { signalProcess, stopPane, readStartTime, clock, setTimer, clearTimer } = ports;
  const log = ports.log || ((line) => console.warn(line));
  const stages = new Map(); // id -> { host, session, graceDone, graceDoneAt, timer, stopped, victims }
  const notified = new Map(); // id -> host that already got the stage 1 notification

  const note = (title, body) => {
    log(`[resource-guard] ${title}: ${body}`);
    const failed = (e) => log(`[resource-guard] notification failed: ${reason(e)}`);
    try { Promise.resolve(ports.notifyOperator({ title, body })).catch(failed); } catch (e) { failed(e); }
  };

  // Each pid is re-read just before its signal; a changed start time means
  // the pid belongs to another process now, and nothing is sent.
  async function signalAll(list, signal) {
    for (const rec of list) {
      try {
        if ((await readStartTime(rec.pid)) !== rec.startTime) continue;
        signalProcess(rec.pid, signal);
        log(`[resource-guard] ${signal} to ${rec.pid} (${rec.comm}, ${mib(rec.rssBytes)})`);
      } catch (e) { log(`[resource-guard] ${signal} to ${rec.pid} failed: ${reason(e)}`); }
    }
  }

  // The one pane the total limit acts on: the largest agent pane at or above its own soft limit.
  function totalTargetId() {
    if (sampler.total().state !== 'over-total') return null;
    let best = null;
    for (const e of sampler.entries()) {
      if (!e.session || !processNames(e.session) || e.state === 'ok') continue;
      if (best === null || e.rssBytes > best.rssBytes) best = e;
    }
    return best && best.id;
  }

  const isTarget = (entry) => entry.state === 'over-hard' || totalTargetId() === entry.id;

  function clearStage(id) {
    const st = stages.get(id);
    if (st?.timer) clearTimer(st.timer);
    stages.delete(id);
  }

  async function graceExpired(id, st) {
    st.timer = null;
    try {
      if (stages.get(id) === st && settings(st.session).enabled) await signalAll(st.victims, 'SIGKILL');
    } catch (e) { log(`[resource-guard] kill step of ${id} failed: ${reason(e)}`); }
    if (stages.get(id) !== st) return;
    st.graceDone = true;
    st.graceDoneAt = clock();
  }

  async function stageOne(session, host, entry) {
    const root = host.pty.pid;
    const prot = protectedPids(entry.tree, root, processNames(session), host.exactAgentPid);
    const choice = heaviestSubtree(entry.tree, prot, root);
    const st = { host, session, graceDone: !choice, graceDoneAt: clock(), timer: null, stopped: false, victims: choice ? choice.members : [] };
    stages.set(session.id, st);
    if (!choice) return;
    const name = session.name || session.id;
    if (notified.get(session.id) !== host) {
      notified.set(session.id, host);
      note(`Memory guard cut back a process in ${name}`, `${name} (${session.id}) is at ${mib(entry.rssBytes)}. Stopped ${choice.members[choice.members.length - 1].comm} and its ${choice.members.length - 1} children (${mib(choice.bytes)}).`);
    }
    st.graceDone = false;
    st.timer = setTimer(() => { graceExpired(session.id, st).catch(() => {}); }, KILL_GRACE_MS);
    await signalAll(choice.members, 'SIGTERM');
  }

  async function stageTwo(session, host, entry, st) {
    const name = session.name || session.id;
    const rest = entry.tree.filter((p) => p.pid !== host.pty.pid);
    st.stopped = true;
    note(`Memory guard stopped ${name}`, `${name} (${session.id}) is still at ${mib(entry.rssBytes)} after a process was stopped; the pane is stopped.`);
    try {
      await stopPane(session.id);
    } catch (e) {
      log(`[resource-guard] stopping ${session.id} failed: ${reason(e)}`);
      clearStage(session.id);
      return;
    }
    // Completed even if the guard is switched off meanwhile: the pane is gone.
    setTimer(() => { signalAll(rest, 'SIGKILL').catch((e) => log(`[resource-guard] ${reason(e)}`)); }, ports.stopEscalateMs());
  }

  async function run(session, host, startedAt) {
    const entry = sampler.entries().find((e) => e.id === session.id);
    if (!entry || entry.host !== host || !processNames(session)) return;
    let st = stages.get(session.id);
    if (st && st.host !== host) { clearStage(session.id); st = undefined; }
    if (!settings(session).enabled) { if (st && !st.stopped) clearStage(session.id); return; }
    if (entry.failed || st?.stopped) return;
    if (st && (!st.graceDone || startedAt < st.graceDoneAt)) return;
    const target = isTarget(entry);
    if (!st) { if (target) await stageOne(session, host, entry); return; }
    if (!target) { clearStage(session.id); return; }
    await stageTwo(session, host, entry, st);
  }

  return {
    async tick(session, host, { startedAt = clock() } = {}) {
      try { await run(session, host, startedAt); } catch (e) { log(`[resource-guard] enforcing ${session && session.id} failed: ${reason(e)}`); }
    },
    clear(id) { clearStage(id); notified.delete(id); },
  };
}

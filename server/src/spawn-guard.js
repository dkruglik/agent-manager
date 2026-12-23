// Per-session subagent slots (resource guard, plan sections 5 and 6).
//
// A pending slot is an allowed spawn that has not started; a live slot is a
// running subagent. `alive` is both. State is in memory, per session, and ends
// with the pane (clear). Every method that changes slots does so synchronously
// after its port reads, so two requests cannot interleave between the count
// check and the write.
//
// Ports: settings(session) effective values; clock(); isOverTotal();
// readSidecar(session, agentId) -> { toolUseId, parentAgentId } | null;
// readLastWrote(session, agentId) -> ms | null; log(line).
import { YOUNG_SLOT_MS, applyReconcile, applySweep, reconcileMissing, staleKeys } from './spawn-guard-sync.js';

export const PENDING_SLOT_MS = 60_000;
export const SWEEP_PERIOD_MS = 60_000;
export const TOTAL_DENY_TEXT = 'Host memory is over its limit; wait, then retry.';
export const denyText = (alive) => `${alive} subagents are alive; wait for one to finish, then retry.`;
export { YOUNG_SLOT_MS };

const fresh = () => ({
  pending: new Map(), live: new Map(), total: 0, unguardedAllows: 0,
  everLive: new Set(), stopped: new Set(), lastSweepAt: null,
});
const isKey = (v) => typeof v === 'string' && v.length > 0;

export function createSpawnGuard({ settings, clock, isOverTotal, readSidecar, readLastWrote, log = (line) => console.warn(line) }) {
  const states = new Map();
  const stateOf = (session) => {
    let st = states.get(session.id);
    if (!st) { st = fresh(); states.set(session.id, st); }
    return st;
  };
  const limitOf = (session) => settings(session || undefined).maxLiveSubagents;
  const prune = (st) => {
    const cutoff = clock() - PENDING_SLOT_MS;
    for (const [key, p] of st.pending) if (p.acquiredAt <= cutoff) st.pending.delete(key);
  };
  const aliveOf = (st) => { prune(st); return st.pending.size + st.live.size; };
  const guarded = (fn) => async (...args) => {
    try { return await fn(...args); } catch (e) { log(`[spawn-guard] ${(e && e.message) || e}`); return null; }
  };
  const sidecarOf = guarded(async (session, key) => {
    const sc = await readSidecar(session, key);
    return sc && typeof sc === 'object' ? sc : null;
  });
  // Parent of a live slot made from a sidecar: its parentAgentId, null for the
  // main agent, or 'unknown' when the sidecar could not be read.
  const parentFrom = (sc) => (!sc ? 'unknown' : isKey(sc.parentAgentId) ? sc.parentAgentId : null);

  function acquire(session, { key, parentKey = null }) {
    const st = stateOf(session);
    const limit = limitOf(session);
    const alive = aliveOf(st);
    const answer = (decision, extra) => ({ decision, alive: aliveOf(st), limit, ...extra });
    if (st.pending.has(key)) return answer('allow', { counted: true });
    const record = () => st.pending.set(key, { acquiredAt: clock(), parentKey: isKey(parentKey) ? parentKey : parentKey === null ? null : 'unknown' });
    if (!settings(session).enabled) { record(); return answer('allow', { counted: true }); }
    if (isOverTotal()) return answer('deny', { reason: TOTAL_DENY_TEXT, counted: false });
    if (alive >= limit) return answer('deny', { reason: denyText(alive), counted: false });
    record();
    return answer('allow', { counted: true });
  }

  async function start(session, { key }) {
    const sc = await sidecarOf(session, key);
    const st = stateOf(session);
    const now = clock();
    prune(st);
    const live = st.live.get(key);
    if (live) { live.lastSeenAt = now; return; }
    if (st.stopped.has(key)) {
      if (st.everLive.has(key)) {
        st.live.set(key, { startedAt: now, lastSeenAt: now, parentKey: parentFrom(sc) });
        st.stopped.delete(key);
        return;
      }
      bindPending(st, key, sc); // the subagent already ended: only its pending slot goes
      st.everLive.add(key); st.total += 1;
      return;
    }
    const bound = bindPending(st, key, sc);
    st.live.set(key, { startedAt: now, lastSeenAt: now, parentKey: sc ? parentFrom(sc) : bound && bound.matched ? bound.slot.parentKey : 'unknown' });
    st.everLive.add(key); st.total += 1;
  }

  // Removes and returns the pending slot a start belongs to: the one named by
  // the sidecar's toolUseId, else the oldest.
  function bindPending(st, key, sc) {
    const named = sc && st.pending.has(sc.toolUseId) ? sc.toolUseId : null;
    const pick = named ?? st.pending.keys().next().value;
    if (pick === undefined) return null;
    const slot = st.pending.get(pick);
    st.pending.delete(pick);
    return { slot, matched: named !== null };
  }

  function stop(session, { key }) {
    const st = stateOf(session);
    st.live.delete(key);
    st.stopped.add(key);
  }

  function settled(session, { key }) { stateOf(session).pending.delete(key); }

  function seen(session, { key }) {
    const st = stateOf(session);
    const now = clock();
    const live = st.live.get(key);
    if (live) { live.lastSeenAt = now; return; }
    if (st.stopped.has(key)) return;
    st.live.set(key, { startedAt: now, lastSeenAt: now, parentKey: 'unknown' });
    if (!st.everLive.has(key)) { st.everLive.add(key); st.total += 1; }
  }

  function unguarded(session, { key }) {
    const st = stateOf(session);
    prune(st);
    if (st.pending.has(key)) return false;
    st.unguardedAllows += 1;
    return true;
  }

  async function reconcile(session, { aliveKeys }) {
    const st = stateOf(session);
    const sidecars = new Map();
    for (const key of reconcileMissing(st, aliveKeys)) sidecars.set(key, await sidecarOf(session, key));
    applyReconcile(st, aliveKeys, (key) => parentFrom(sidecars.get(key)), clock());
    prune(st);
  }

  // At most once a minute per session; only a Claude slot has a transcript to read.
  async function sweep(session) {
    const st = states.get(session.id);
    if (!st) return;
    const now = clock();
    prune(st);
    if (st.live.size === 0 || (st.lastSweepAt !== null && now - st.lastSweepAt < SWEEP_PERIOD_MS)) return;
    st.lastSweepAt = now;
    const staleMs = settings(session).staleSlotSecs * 1000;
    const keys = staleKeys(st, now, staleMs);
    const transcripts = session.cli === 'claude';
    const wrote = new Map();
    if (transcripts) for (const key of keys) wrote.set(key, await guarded(readLastWrote)(session, key));
    applySweep(st, keys, wrote, clock(), staleMs, transcripts);
  }

  function read(session) {
    const st = states.get(session.id) || fresh();
    const alive = aliveOf(st);
    return {
      alive, total: st.total, limit: limitOf(session), unguardedAllows: st.unguardedAllows,
      pending: [...st.pending.keys()],
      live: [...st.live].map(([key, s]) => ({ key, ...s })),
    };
  }

  const clear = (sessionId) => { states.delete(sessionId); };

  // One hook call. `currentRunId` is the pane's live AM_RUN_ID (null when none).
  async function handle(session, currentRunId, body) {
    const { event } = body;
    if (!session || !currentRunId || body.runId !== currentRunId) {
      log(`[spawn-guard] ${event} for ${session ? session.id : 'an unknown session'} ignored: run id does not match the pane's current launch`);
      return { decision: 'allow', alive: session ? read(session).alive : 0, limit: limitOf(session), counted: false };
    }
    let result = { counted: true };
    if (event === 'acquire') result = acquire(session, body);
    else if (event === 'start') await start(session, body);
    else if (event === 'stop') stop(session, body);
    else if (event === 'settled') settled(session, body);
    else if (event === 'seen') seen(session, body);
    else if (event === 'reconcile') await reconcile(session, body);
    else if (event === 'unguarded') result = { counted: unguarded(session, body) };
    return { decision: 'allow', alive: read(session).alive, limit: limitOf(session), ...result };
  }

  return { acquire, start, stop, settled, seen, reconcile, sweep, unguarded, clear, read, handle };
}

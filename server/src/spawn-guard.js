// Per-session subagent slots (resource guard; rules in docs/plans/subagent_memory_guard.plan.md).
//
// A pending slot is an allowed spawn that has not started; a live slot is a
// running subagent. `alive` is both. State is in memory, per session, and ends
// with the pane (clear). Every method that changes slots does so synchronously
// after its port reads, so two requests cannot interleave between the count
// check and the write.
//
// Ports: settings(session) effective values; clock(); isOverTotal();
// readSidecar(session, agentId) -> { toolUseId, parentAgentId } | null;
// readLastWrote(session, agentId) -> ms | null; log(line). Both reads take the folder from the optional
// subagentDir(session) -> path | null as a third argument, so a round resolves it once.
import { KEY_STATE, MAX_LIVE, UNKNOWN_PARENT, applyReconcile, applySweep, reconcileMissing, remember, staleKeys } from './spawn-guard-sync.js';

export const PENDING_SLOT_MS = 60_000;
export const SWEEP_PERIOD_MS = 60_000;
export const SILENT_AFTER_MS = 60_000;
export const TOTAL_DENY_TEXT = 'Host memory is over its limit; wait, then retry.';
export const denyText = (alive) => `${alive} subagents are alive; wait for one to finish, then retry.`;

const fresh = () => ({
  pending: new Map(), live: new Map(), total: 0, unguardedAllows: 0,
  known: new Map(), lastSweepAt: null, fullLogged: false,
  reported: false, lastCallAt: null, silentLogged: false, // a hook call of this launch arrived, and when the last one did
  // known: subagent id -> KEY_STATE, capped (spawn-guard-sync.js)
});
const isKey = (v) => typeof v === 'string' && v.length > 0;

export function createSpawnGuard({ settings, clock, isOverTotal, readSidecar, readLastWrote, subagentDir, log = (line) => console.warn(line) }) {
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
  // A port that throws reads as "unknown" (null) and is logged with its session and key.
  const guarded = (what, fn) => async (session, key, dir) => {
    try { return await fn(session, key, dir); } catch (e) { log(`[spawn-guard] ${what} of ${key} in ${session.id} failed: ${(e && e.message) || e}`); return null; }
  };
  const sidecarOf = guarded('sidecar', async (session, key, dir) => {
    const sc = await readSidecar(session, key, dir);
    return sc && typeof sc === 'object' ? sc : null;
  });
  const lastWroteOf = guarded('transcript time', readLastWrote);
  // The sidecar folder once per round: undefined when there is no port (each read finds it itself).
  const dirOf = async (session) => {
    try { return subagentDir ? await subagentDir(session) : undefined; } catch (e) {
      log(`[spawn-guard] subagent folder of ${session.id} failed: ${(e && e.message) || e}`);
      return null;
    }
  };
  // False, with one log line per fill (re-armed below the cap), once the session's live slots reach MAX_LIVE.
  const hasRoom = (session, st) => {
    if (st.live.size < MAX_LIVE) { st.fullLogged = false; return true; } // below the cap again: the next fill logs again
    if (!st.fullLogged) log(`[spawn-guard] ${session.id} holds ${MAX_LIVE} live subagent slots: no more are recorded`);
    st.fullLogged = true;
    return false;
  };
  // Parent of a live slot made from a sidecar: its parentAgentId, null for the
  // main agent, or UNKNOWN_PARENT when the sidecar could not be read.
  const parentFrom = (sc) => (!sc ? UNKNOWN_PARENT : isKey(sc.parentAgentId) ? sc.parentAgentId : null);

  function acquire(session, { key }) {
    const st = stateOf(session);
    const limit = limitOf(session);
    const alive = aliveOf(st);
    const answer = (decision, extra) => ({ decision, alive: aliveOf(st), limit, ...extra });
    if (st.pending.has(key)) return answer('allow', { counted: true });
    const record = () => st.pending.set(key, { acquiredAt: clock() });
    const enabled = settings(session).enabled;
    if (enabled && isOverTotal()) return answer('deny', { reason: TOTAL_DENY_TEXT, counted: false });
    if (enabled && alive >= limit) return answer('deny', { reason: denyText(alive), counted: false });
    if (!enabled && alive >= MAX_LIVE) return answer('allow', { counted: false }); // off: allowed, but no new key past the cap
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
    const state = st.known.get(key);
    const slot = () => ({ startedAt: now, lastSeenAt: now, parentKey: parentFrom(sc) });
    if (state === KEY_STATE.ENDED) return; // a repeated start of a subagent that already ended
    if (state !== KEY_STATE.EARLY_STOP && !hasRoom(session, st)) return;
    if (state === KEY_STATE.EARLY_STOP) { // its stop came first: only its pending slot goes
      bindPending(st, sc);
      remember(st, key, KEY_STATE.ENDED); st.total += 1;
    } else if (state) { // stopped, or dropped by a reconcile or the sweep: its own slot again, nothing else
      st.live.set(key, slot());
      remember(st, key, KEY_STATE.LIVE);
    } else {
      bindPending(st, sc);
      st.live.set(key, slot());
      remember(st, key, KEY_STATE.LIVE); st.total += 1;
    }
  }

  // Removes the pending slot a start belongs to: the one named by
  // the sidecar's toolUseId, else the oldest.
  function bindPending(st, sc) {
    const pick = sc && st.pending.has(sc.toolUseId) ? sc.toolUseId : st.pending.keys().next().value;
    if (pick === undefined) return;
    st.pending.delete(pick);
  }

  function stop(session, { key }) {
    const st = stateOf(session);
    st.live.delete(key);
    const state = st.known.get(key);
    if (!state) remember(st, key, KEY_STATE.EARLY_STOP);
    else if (state === KEY_STATE.LIVE) remember(st, key, KEY_STATE.STOPPED);
  }

  function settled(session, { key }) { stateOf(session).pending.delete(key); }

  function seen(session, { key }) {
    const st = stateOf(session);
    const now = clock();
    const live = st.live.get(key);
    if (live) { live.lastSeenAt = now; return; }
    const state = st.known.get(key);
    if ((state && state !== KEY_STATE.LIVE) || !hasRoom(session, st)) return;
    st.live.set(key, { startedAt: now, lastSeenAt: now, parentKey: UNKNOWN_PARENT });
    if (!state) st.total += 1;
    remember(st, key, KEY_STATE.LIVE);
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
    const missing = reconcileMissing(st, aliveKeys);
    const dir = missing.length ? await dirOf(session) : undefined;
    const sidecars = new Map(await Promise.all(missing.map(async (key) => [key, await sidecarOf(session, key, dir)])));
    applyReconcile(st, aliveKeys, (key) => parentFrom(sidecars.get(key)), clock(), () => hasRoom(session, st));
    prune(st);
  }

  // At most once a minute per session; only a Claude slot has a transcript to read.
  // `abandoned()` is true once the caller stopped waiting: the list read here is old then, and nothing is applied.
  async function sweep(session, abandoned = () => false) {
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
    const dir = transcripts && keys.length ? await dirOf(session) : undefined;
    if (transcripts) await Promise.all(keys.map(async (key) => wrote.set(key, await lastWroteOf(session, key, dir))));
    if (abandoned()) { log(`[spawn-guard] abandoned sweep of ${session.id} applied nothing`); return; }
    applySweep(st, keys, wrote, clock(), staleMs, transcripts);
  }

  // `promptedAt` (ms, or null when unknown) is when the pane's last turn began. A hook that calls at
  // the start of every turn (Vibe) is silent when no call came, or when a turn began more than
  // SILENT_AFTER_MS after the last call and the same time has passed since.
  function isSilent(session, st, promptedAt) {
    if (!st.reported) return true;
    if (promptedAt == null || promptedAt - st.lastCallAt <= SILENT_AFTER_MS || clock() - promptedAt <= SILENT_AFTER_MS) return false;
    if (!st.silentLogged) log(`[spawn-guard] ${session.id} had a turn and no hook call since ${new Date(st.lastCallAt).toISOString()}: its subagents are not counted`);
    st.silentLogged = true;
    return true;
  }

  function read(session, { promptedAt = null } = {}) {
    const st = states.get(session.id) || fresh();
    const alive = aliveOf(st);
    return {
      alive, total: st.total, limit: limitOf(session), unguardedAllows: st.unguardedAllows, reported: st.reported,
      silent: isSilent(session, st, promptedAt),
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
    Object.assign(stateOf(session), { reported: true, lastCallAt: clock(), silentLogged: false });
    let result = { counted: true };
    if (event === 'hello') result = { counted: false }; // only the sign of life above
    else if (event === 'acquire') result = acquire(session, body);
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

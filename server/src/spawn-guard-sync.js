// Reconcile and sweep rules of the spawn guard (docs/plans/subagent_memory_guard.plan.md).
// Pure functions over one session's state; the ports are read by spawn-guard.js
// before these run, so the slot changes themselves stay synchronous.

const YOUNG_SLOT_MS = 10_000;
// `known` stays under MAX_KNOWN only because MAX_LIVE is below it: remember() never evicts a key with a
// live slot, so at most MAX_LIVE keys are immune and an older STOPPED or ENDED key always can go.
// A STOPPED or ENDED key that was evicted counts as new if it starts again (the total reads one too
// high). At MAX_LIVE a start of a new key is dropped whole, so `total` under-counts; that fails safe,
// since the live count stays at the cap and, with the guard enabled, every acquire is denied (with it
// off an acquire is allowed and not recorded).
const MAX_KNOWN = 1024;
export const MAX_LIVE = 256; // live slots per session: a pane can post any key
// Parent not known. The hook's validator refuses the same string as a real parent id.
export const UNKNOWN_PARENT = 'unknown';

// What a session remembers about a subagent id (st.known).
//   LIVE       it has run; its slot may or may not be held now (a reconcile or the sweep drops slots)
//   STOPPED    it ran and stopped; a late start may record its slot again
//   EARLY_STOP its stop arrived before its first start
//   ENDED      EARLY_STOP after that first start: nothing more is recorded for it
export const KEY_STATE = Object.freeze({ LIVE: 'live', STOPPED: 'stopped', EARLY_STOP: 'early-stop', ENDED: 'ended' });

/**
 * Sets a key's state. Past MAX_KNOWN keys one goes: never one with a live slot,
 * an EARLY_STOP entry first, else the oldest of the rest.
 */
export function remember(st, key, state) {
  st.known.delete(key);
  st.known.set(key, state);
  if (st.known.size <= MAX_KNOWN) return;
  let oldest;
  for (const [k, v] of st.known) {
    if (k === key || st.live.has(k)) continue;
    if (v === KEY_STATE.EARLY_STOP) { oldest = k; break; }
    if (oldest === undefined) oldest = k;
  }
  if (oldest !== undefined) st.known.delete(oldest);
}

const held = (st, key) => st.live.has(key) || (st.known.has(key) && st.known.get(key) !== KEY_STATE.LIVE);

// A live slot survives a reconcile when it is listed, descends from a listed
// slot, is younger than 10 s, or has an unknown parent (the sweep bounds those).
function kept(st, key, slot, listed, now) {
  if (listed.has(key) || slot.parentKey === UNKNOWN_PARENT || now - slot.startedAt < YOUNG_SLOT_MS) return true;
  const seen = new Set([key]);
  for (let up = slot.parentKey; typeof up === 'string' && !seen.has(up); up = st.live.get(up)?.parentKey) {
    if (listed.has(up)) return true;
    seen.add(up);
  }
  return false;
}

/** Ids a reconcile may have to add: listed, not held, not stopped or ended. */
export const reconcileMissing = (st, aliveKeys) => aliveKeys.filter((k) => !held(st, k));

export function applyReconcile(st, aliveKeys, parentOf, now, onFull = () => {}) {
  const listed = new Set(aliveKeys);
  for (const [key, slot] of [...st.live]) if (!kept(st, key, slot, listed, now)) st.live.delete(key);
  for (const key of reconcileMissing(st, aliveKeys)) {
    if (st.live.size >= MAX_LIVE) { onFull(); break; }
    st.live.set(key, { startedAt: now, lastSeenAt: now, parentKey: parentOf(key) });
    if (!st.known.has(key)) st.total += 1;
    remember(st, key, KEY_STATE.LIVE);
  }
}

/** Live slots whose last sign of life is older than the stale period. */
export const staleKeys = (st, now, staleMs) => [...st.live].filter(([, s]) => now - s.lastSeenAt > staleMs).map(([k]) => k);

// `wrote` maps a stale key to its transcript's last write time, or null. A
// Claude slot with a newer write is renewed; one whose file cannot be read is
// kept until twice the stale period; every other stale slot is dropped.
export function applySweep(st, keys, wrote, now, staleMs, usesTranscripts) {
  for (const key of keys) {
    const slot = st.live.get(key);
    if (!slot) continue;
    const at = wrote.get(key);
    if (usesTranscripts && Number.isFinite(at) && at > slot.lastSeenAt) slot.lastSeenAt = at;
    else if (usesTranscripts && !Number.isFinite(at) && now - slot.lastSeenAt <= 2 * staleMs) continue;
    else st.live.delete(key);
  }
}

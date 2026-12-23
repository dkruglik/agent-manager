// Reconcile and sweep rules of the spawn guard (plan section 6, F4 steps 5 and 7).
// Pure functions over one session's state; the ports are read by spawn-guard.js
// before these run, so the slot changes themselves stay synchronous.

export const YOUNG_SLOT_MS = 10_000;

// A live slot survives a reconcile when it is listed, descends from a listed
// slot, is younger than 10 s, or has an unknown parent (the sweep bounds those).
function kept(st, key, slot, listed, now) {
  if (listed.has(key) || slot.parentKey === 'unknown' || now - slot.startedAt < YOUNG_SLOT_MS) return true;
  const seen = new Set([key]);
  for (let up = slot.parentKey; typeof up === 'string' && !seen.has(up); up = st.live.get(up)?.parentKey) {
    if (listed.has(up)) return true;
    seen.add(up);
  }
  return false;
}

/** Ids a reconcile may have to add: listed, not held, not stopped. */
export const reconcileMissing = (st, aliveKeys) => aliveKeys.filter((k) => !st.live.has(k) && !st.stopped.has(k));

export function applyReconcile(st, aliveKeys, parentOf, now) {
  const listed = new Set(aliveKeys);
  for (const [key, slot] of [...st.live]) if (!kept(st, key, slot, listed, now)) st.live.delete(key);
  for (const key of reconcileMissing(st, aliveKeys)) {
    st.live.set(key, { startedAt: now, lastSeenAt: now, parentKey: parentOf(key) });
    if (!st.everLive.has(key)) { st.everLive.add(key); st.total += 1; }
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

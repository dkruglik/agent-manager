// One timer for every running pane: it asks the spawn guard to drop the slots of
// subagents that ended without a report. The guard itself reads a session's
// transcripts at most once a minute (SWEEP_PERIOD_MS in spawn-guard.js).
export const SWEEP_TICK_MS = 15_000;

export function createSlotSweeper({ sessions, sweep, log = (line) => console.warn(line) }) {
  let timer = null;
  // The panes are swept side by side, so one whose reads hang holds up no other.
  const tick = () => Promise.all(sessions().map(async (session) => {
    try { await sweep(session); } catch (e) { log(`[spawn-guard] sweep of ${session.id} failed: ${(e && e.message) || e}`); }
  }));
  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(tick, SWEEP_TICK_MS);
      timer.unref();
    },
  };
}

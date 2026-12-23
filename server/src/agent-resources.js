import { isAgentCli } from './config.js';
import { PANE_STATE } from './pane-memory.js';

// The `resources` field of an agent (GET /api/agents, GET /api/agents/:id) and
// the list's `resourceGuard` total. Pure: the guard, the sampler and the Codex
// roster come in as ports, so index.js only wires them.
//
// Null rules: `alive` is a number for Claude, null for
// every other CLI. `total` is the guard's count for Claude, the roster
// length for Codex, null otherwise. `limit` and `unguardedAllows` exist where
// AM counts live subagents (alive is a number). `memory` is null with no local
// PTY host or before the first sample.
// Only Claude has a spawn hook; a Vibe pane must not read as "0 of 3", which
// would look guarded. The same goes for a Claude pane launched without the hook
// installed (`spawnInstalled(id)` is false): its counter would read 0 of 3 while
// nothing is counted; it carries `reason: 'hook-not-installed'` beside the nulls.
// `spawnInstalled` is null when no pane runs.
//
// Three shapes share the name `resourceGuard` elsewhere: the instance settings
// (am-config.json), a session's override (3 keys of them), and the list total
// built by resourceGuardTotal below.
const CODEX_TOTAL_TTL_MS = 60_000;

/**
 * The Codex subagent total per session, read from the roster at most once per
 * `ttlMs`. A session with no running host is not read: its last value (or
 * null) is returned. A roster error gives null and is logged once per session.
 */
export function createCodexTotalCache({ roster, now = Date.now, ttlMs = CODEX_TOTAL_TTL_MS, log = console.warn }) {
  const entries = new Map(); // session id -> { at, total, errorLogged, shapeLogged }
  const read = async (session, running) => {
    const e = entries.get(session.id) || { at: -Infinity, total: null, errorLogged: false };
    entries.set(session.id, e);
    if (!running || now() - e.at < ttlMs) return e.total;
    e.at = now();
    try {
      const r = await roster(session);
      e.total = r && Array.isArray(r.agents) ? r.agents.length : null;
      if (e.total === null && !e.shapeLogged) log(`[resource-guard] subagent roster of ${session.id} has an unexpected shape`);
      e.shapeLogged = e.total === null;
      e.errorLogged = false;
    } catch (err) {
      e.total = null;
      if (!e.errorLogged) log(`[resource-guard] subagent roster of ${session.id} could not be read: ${(err && err.message) || err}`);
      e.errorLogged = true;
    }
    return e.total;
  };
  // Forget the sessions that no longer exist.
  read.prune = (liveIds) => { for (const id of entries.keys()) if (!liveIds.has(id)) entries.delete(id); };
  return read;
}

export async function agentResources(session, { readMemory, readSpawn, settingsOf, codexTotal, spawnInstalled = () => null }) {
  const cfg = settingsOf(session);
  let subagents = { alive: null, total: null, limit: null, unguardedAllows: null };
  const hookMissing = session.cli === 'claude' && spawnInstalled(session.id) === false;
  const m = isAgentCli(session.cli) || session.cli === 'shell' ? readMemory(session.id) : null;
  if (hookMissing) {
    // The same nulls as an uncounted CLI, plus the reason, so the client can say why.
    subagents.reason = 'hook-not-installed';
  } else if (session.cli === 'claude') {
    const s = readSpawn(session);
    subagents = { alive: s.alive, total: s.total, limit: s.limit, unguardedAllows: s.unguardedAllows };
  } else if (session.cli === 'codex') {
    subagents.total = await codexTotal(session, m != null);
  }
  const memory = !m || m.sampledAt == null ? null : {
    rssBytes: m.rssBytes,
    peakBytes: m.peakBytes,
    softBytes: cfg.memorySoftBytes,
    hardBytes: cfg.memoryHardBytes,
    // From the limits of this request, so a changed limit shows at once.
    state: m.rssBytes >= cfg.memoryHardBytes ? PANE_STATE.OVER_HARD : m.rssBytes >= cfg.memorySoftBytes ? PANE_STATE.OVER_SOFT : PANE_STATE.OK,
    sampledAt: new Date(m.sampledAt).toISOString(),
    // The last sample failed, so these figures are old.
    stale: m.failed === true,
  };
  return { subagents, memory };
}

/**
 * The list total (`resourceGuard` of GET /api/agents).
 * @typedef {{ totalRssBytes: number, totalBytes: number, state: string, stale: boolean }} ResourceGuardTotal
 * `stale` is true when panes run and none has a fresh sample (every last
 * snapshot failed, or none was taken yet), so the sum cannot be trusted.
 * @param {{ rssBytes: number, state: string }} total
 * @param {{ memoryTotalBytes: number }} instance
 * @param {{ sampledAt: number|null, failed: boolean }[]} panes one reading per running pane
 * @returns {ResourceGuardTotal}
 */
export const resourceGuardTotal = (total, instance, panes = []) => ({
  totalRssBytes: total.rssBytes,
  totalBytes: instance.memoryTotalBytes,
  state: total.state,
  stale: panes.length > 0 && !panes.some((p) => p.sampledAt != null && !p.failed),
});

import { isAgentCli } from './config.js';

// The `resources` field of an agent (GET /api/agents, GET /api/agents/:id) and
// the list's `resourceGuard` total. Pure: the guard, the sampler and the Codex
// roster come in as ports, so index.js only wires them.
//
// Null rules (plan section 8): `alive` is a number for Claude, null for
// every other CLI. `total` is the guard's count for Claude, the roster
// length for Codex, null otherwise. `limit` and `unguardedAllows` exist where
// AM counts live subagents (alive is a number). `memory` is null with no local
// PTY host or before the first sample.
// Vibe joins this set with its hook (plan it-7); until then a Vibe pane must
// not read as "0 of 3", which would look guarded.
const COUNTED = new Set(['claude']);

export async function agentResources(session, { readMemory, readSpawn, settingsOf, roster }) {
  const cfg = settingsOf(session);
  let subagents = { alive: null, total: null, limit: null, unguardedAllows: null };
  if (COUNTED.has(session.cli)) {
    const s = readSpawn(session);
    subagents = { alive: s.alive, total: s.total, limit: s.limit, unguardedAllows: s.unguardedAllows };
  } else if (session.cli === 'codex') {
    const r = await roster(session).catch(() => null);
    if (r && Array.isArray(r.agents)) subagents.total = r.agents.length;
  }
  const m = isAgentCli(session.cli) || session.cli === 'shell' ? readMemory(session.id) : null;
  const memory = !m || m.sampledAt == null ? null : {
    rssBytes: m.rssBytes,
    peakBytes: m.peakBytes,
    softBytes: cfg.memorySoftBytes,
    hardBytes: cfg.memoryHardBytes,
    state: m.state,
    sampledAt: new Date(m.sampledAt).toISOString(),
  };
  return { subagents, memory };
}

export const resourceGuardTotal = (total, instance) => ({
  totalRssBytes: total.rssBytes,
  totalBytes: instance.memoryTotalBytes,
  state: total.state,
});

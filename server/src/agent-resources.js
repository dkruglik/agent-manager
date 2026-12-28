// The `resources` field of an agent (GET /api/agents, GET /api/agents/:id).
// Pure: the guard and the Codex roster come in as ports, so index.js only wires them.
//
// Null rules: `alive` is a number for Claude and Vibe, null for
// every other CLI, and null with a `reason` when the pane's hook is not active (not installed,
// jq or curl missing, or a Vibe hook that has not called yet). `total` is the guard's count for Claude and Vibe, the roster
// length for Codex, null otherwise. `limit` and `unguardedAllows` exist where
// AM counts live subagents (alive is a number).
// Claude and Vibe have a spawn hook; a pane of another CLI must not read as "0 of 3",
// which would look guarded. The same goes for a Claude or Vibe pane launched without the hook
// installed (`spawnInstalled(id)` is false or a reason string): its counter would
// read 0 of 3 while nothing is counted; it carries `reason` beside the nulls:
// 'hook-not-installed' (the hook is missing; `detail` then holds the server's reason when it has one), 'hook-tools-missing' (`jq` or
// `curl` is not on the server's PATH) or, for Vibe, 'hook-silent' (no hook call of
// this launch has arrived).
// `spawnInstalled` is null when no pane runs.
//
// Two shapes share the name `resourceGuard` elsewhere: the instance settings
// (am-config.json) and a session's override (maxLiveSubagents only).
const CODEX_TOTAL_TTL_MS = 60_000;

/**
 * The Codex subagent total per session, read from the roster at most once per
 * `ttlMs`. A session with no running host is not read: its last value (or
 * null) is returned. A roster error gives null and is logged once per run of failures (a good read
 * re-arms it), per session.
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

// `detail` goes to the pane's tooltip as is: it may hold a file path and a file system error text.
export async function agentResources(session, { isRunning, readSpawn, codexTotal, spawnInstalled = () => null, spawnDetail = () => null }) {
  let subagents = { alive: null, total: null, limit: null, unguardedAllows: null };
  // spawnInstalled gives true, null, or the reason (false reads as 'hook-not-installed').
  const counted = session.cli === 'claude' || session.cli === 'vibe';
  const status = counted ? spawnInstalled(session.id) : null;
  const hookMissing = status === false || typeof status === 'string';
  // A Vibe hook that does nothing (another process shape after an update) is silent until its first
  // call: the pane must not read as "0 of 3" then. Vibe calls at the start of a turn; Claude's hook
  // calls only on a spawn, so a Claude pane is never silent.
  const spawn = counted && !hookMissing ? readSpawn(session) : null;
  const silent = session.cli === 'vibe' && status === true && !!spawn && spawn.silent === true;
  if (silent) {
    subagents.reason = 'hook-silent';
  } else if (hookMissing) {
    // The same nulls as an uncounted CLI, plus the reason, so the client can say why.
    subagents.reason = status === 'hook-tools-missing' ? status : 'hook-not-installed';
    const detail = subagents.reason === 'hook-not-installed' ? spawnDetail(session.id) : null;
    if (detail) subagents.detail = detail; // why the server did not install it, as its log says
  } else if (counted) {
    const s = spawn;
    subagents = { alive: s.alive, total: s.total, limit: s.limit, unguardedAllows: s.unguardedAllows };
  } else if (session.cli === 'codex') {
    subagents.total = await codexTotal(session, isRunning(session.id));
  }
  return { subagents };
}

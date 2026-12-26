// Real readSidecar / readLastWrote ports for the spawn guard (spawn-guard.js; rules in
// docs/plans/subagent_memory_guard.plan.md).
// They read the files subagentRoster (traces.js) lists, one subagent at a time,
// but with a strict parse: a half-written sidecar is null, not an empty object,
// so it can never read as "spawned by the main agent".
import path from 'node:path';
import fsp from 'node:fs/promises';
import { traceLocation } from './traces.js';

const AGENT_ID = /^[A-Za-z0-9_-]+$/;
// A file that is not there yet, or half written, reads as null; any other error
// (permissions, I/O) is thrown, and the guard logs it with the session and key.
const missing = (e) => e && (e.code === 'ENOENT' || e instanceof SyntaxError);

export function createSubagentPorts({ locate = traceLocation } = {}) {
  /** The folder of a session's subagent files, or null. A caller reading many ids resolves it once. */
  async function subagentDir(session) {
    const loc = await locate(session);
    if (!loc?.path) return null;
    return path.join(String(loc.path).replace(/\.jsonl$/, ''), 'subagents');
  }
  async function readSidecar(session, agentId, folder) {
    if (!AGENT_ID.test(agentId || '')) return null;
    const dir = folder === undefined ? await subagentDir(session) : folder;
    if (!dir) return null;
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(dir, `agent-${agentId}.meta.json`), 'utf8'));
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
      const id = (v) => (typeof v === 'string' && AGENT_ID.test(v) ? v : null);
      return { toolUseId: id(meta.toolUseId), parentAgentId: id(meta.parentAgentId) };
    } catch (e) { if (missing(e)) return null; throw e; }
  }
  async function readLastWrote(session, agentId, folder) {
    if (!AGENT_ID.test(agentId || '')) return null;
    const dir = folder === undefined ? await subagentDir(session) : folder;
    if (!dir) return null;
    try { return Math.round((await fsp.stat(path.join(dir, `agent-${agentId}.jsonl`))).mtimeMs); } catch (e) { if (missing(e)) return null; throw e; }
  }
  return { readSidecar, readLastWrote, subagentDir };
}

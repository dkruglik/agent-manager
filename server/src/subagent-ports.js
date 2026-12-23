// Real readSidecar / readLastWrote ports for the spawn guard (spawn-guard.js).
// They read the files subagentRoster (traces.js) lists, one subagent at a time,
// but with a strict parse: a half-written sidecar is null, not an empty object,
// so it can never read as "spawned by the main agent".
import path from 'node:path';
import fsp from 'node:fs/promises';
import { traceLocation } from './traces.js';

const AGENT_ID = /^[A-Za-z0-9_-]+$/;

export function createSubagentPorts({ locate = traceLocation } = {}) {
  async function dirOf(session) {
    const loc = await locate(session);
    if (!loc?.path) return null;
    return path.join(String(loc.path).replace(/\.jsonl$/, ''), 'subagents');
  }
  async function readSidecar(session, agentId) {
    if (!AGENT_ID.test(agentId || '')) return null;
    const dir = await dirOf(session);
    if (!dir) return null;
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(dir, `agent-${agentId}.meta.json`), 'utf8'));
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
      const id = (v) => (typeof v === 'string' && AGENT_ID.test(v) ? v : null);
      return { toolUseId: id(meta.toolUseId), parentAgentId: id(meta.parentAgentId) };
    } catch { return null; }
  }
  async function readLastWrote(session, agentId) {
    if (!AGENT_ID.test(agentId || '')) return null;
    const dir = await dirOf(session);
    if (!dir) return null;
    try { return Math.round((await fsp.stat(path.join(dir, `agent-${agentId}.jsonl`))).mtimeMs); } catch { return null; }
  }
  return { readSidecar, readLastWrote };
}

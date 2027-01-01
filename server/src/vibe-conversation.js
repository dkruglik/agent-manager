import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isDescendantOf } from './proc-util.js';
import { readTail } from './cursor-conversation.js';

export { isDescendantOf };

// Vibe CLI (mistral-vibe) keeps every session under
// ~/.vibe/logs/session/unified/<uuid>/ : meta.json, journal/*.jsonl (the
// append-only recovery journal) and chunks/*.json (the public transcript
// entries, each with createdAt). While a session runs it holds
// ~/.vibe/logs/session/active/<uuid>.lock.json with {process_id, session_id,
// acquired_at} (shape observed in docs/trace-schemas/vibe.md), which is what
// names the pane's session exactly — the analog of Cursor's
// open store.db fd, without needing /proc/<pid>/fd.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const vibeHome = (env = process.env) => env.VIBE_HOME || path.join(env.HOME || os.homedir(), '.vibe');

export const vibeSessionsRoot = (env = process.env) => path.join(vibeHome(env), 'logs', 'session', 'unified');

export const vibeActiveDir = (env = process.env) => path.join(vibeHome(env), 'logs', 'session', 'active');

export const vibeSessionDir = (id, env = process.env) => path.join(vibeSessionsRoot(env), id);

/** The session's journal files, oldest first. */
function vibeJournalFiles(id, env = process.env) {
  return vibeJournalFilesIn(vibeSessionsRoot(env), id);
}

function vibeJournalFilesIn(root, id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return [];
  const dir = path.join(root, id, 'journal');
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
      .map((f) => path.join(dir, f));
  } catch (e) {
    // An unreadable journal dir must not look like "no sessions yet" without a trace.
    vibeFsError(e, dir, id);
    return [];
  }
}

/** The session's newest journal file — the delegation trace. mtime decides
 *  (rotation flush ordering is not guaranteed); a tie goes to the lexically
 *  later name, and the lexical last is only the fallback when no stat
 *  succeeded. */
export async function vibeNewestJournal(id, env = process.env) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const dir = path.join(vibeSessionDir(id, env), 'journal');
  let files;
  try { files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort().map((f) => path.join(dir, f)); }
  catch (e) { vibeFsError(e, dir, id); return null; }
  let newest = files.at(-1) ?? null;
  let newestMtime = -1;
  for (const f of files) {
    let m = -1;
    try { m = (await fsp.stat(f)).mtimeMs; } catch { continue; }
    if (m >= newestMtime) { newestMtime = m; newest = f; }
  }
  return newest;
}

function newestOf(files) {
  if (!files.length) return null;
  let newest = files[files.length - 1];
  let newestMtime = -1;
  for (const f of files) {
    let m = -1;
    try { m = fs.statSync(f).mtimeMs; } catch { continue; }
    if (m >= newestMtime) { newestMtime = m; newest = f; }
  }
  return newest;
}

const readJson = async (...parts) => JSON.parse(await fsp.readFile(path.join(...parts), 'utf8'));

/**
 * The session's latest turn as its newest checkpoint records it:
 * {generation, turnId, status, prompt, output}, or null. Vibe starts a new
 * journal every few records and keeps only the last two, so a turn's prompt and
 * its end can both be gone from the journals; CURRENT names the generation that
 * still has them. `known` is the generation the caller has already used: when it
 * is still current, only CURRENT is read and the result is null. A checkpoint
 * that is missing, or replaced while it is read, is null: the next scan retries.
 */
export async function vibeCheckpointTurn(id, { known = null, env = process.env } = {}) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const dir = vibeSessionDir(id, env);
  try {
    const { generation } = await readJson(dir, 'CURRENT');
    if (typeof generation !== 'string' || !/^\d+$/.test(generation) || generation === known) return null;
    const gen = path.join(dir, 'generations', generation);
    const turn = (await readJson(gen, 'projection-state.json')).snapshot?.latestTurn;
    if (!turn?.id) return null;
    let entry = null;
    for (const chunk of (await readJson(gen, 'manifest.json')).projection_state?.chunks || []) {
      if (!/^[0-9a-f]{64}$/.test(chunk)) continue;
      const entries = await readJson(dir, 'chunks', `${chunk}.json`);
      entry = Array.isArray(entries) ? entries.find((e) => e?.id === turn.inputEntryId && e.role === 'user') : null;
      if (entry) break;
    }
    const last = (await readJson(gen, 'checkpoint.json')).turn;
    return {
      generation, turnId: turn.id, status: turn.status,
      prompt: entry ? vibePartText(entry).trim() : null,
      output: last?.turn_id === turn.id ? vibePartText({ content: last.outcome?.output }) : '',
    };
  } catch (e) {
    if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) vibeFsError(e, dir, id);
    return null;
  }
}

// Cached resolution of a session's transcript path, mirroring
// cursorTranscriptPath: a transient stat failure keeps the cached path, a
// lasting one (EACCES, EPERM, ELOOP, ...) drops it and rescans.
const VIBE_TRANSIENT = new Set(['EIO', 'EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY']);
const vibePaths = new Map();
const vibeFsError = (e, p, id) => {
  const code = e && e.code ? e.code : 'UNKNOWN';
  if (!vibeLogged.has(`${code}:${p}`)) {
    vibeLogged.add(`${code}:${p}`);
    console.warn(`[vibe] ${code} on ${p} (session ${id}): ${e && e.message ? e.message : ''}`);
  }
  return code;
};
const vibeLogged = new Set();

const hasRecords = (f) => { try { return fs.statSync(f).size > 0; } catch { return false; } };

export async function vibeTranscriptPath(id, env = process.env) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const isFile = async (p) => {
    try { return (await fsp.stat(p)).isFile(); } catch (e) {
      return VIBE_TRANSIENT.has(vibeFsError(e, p, id)) ? null : false;
    }
  };
  // The newest journal wins over the known one: Vibe starts a new one during a turn. The
  // empty one it leaves at the end of a turn shows nothing, so one with records goes first.
  const files = vibeJournalFiles(id, env);
  const file = newestOf(files.filter(hasRecords)) || newestOf(files);
  if (file && (await isFile(file)) !== false) {
    vibePaths.set(id, file);
    return file;
  }
  const known = vibePaths.get(id);
  if (known && (await isFile(known)) !== false) return known;
  vibePaths.delete(id);
  return null;
}

// ---------- pin: which session a pane's process holds ----------
// (procPpid / isDescendantOf live in proc-util.js, shared with runner.js)

/**
 * The one session whose active lock names a process in the pane's process
 * tree, or null. Zero matches: the pane has not opened a session yet. Several:
 * ambiguous (a subagent's lock), so no guess. A /proc that cannot be read
 * fails closed (null).
 */
export function vibeSessionForPid(rootPid, { activeDir = vibeActiveDir(), procRoot = '/proc' } = {}) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return null;
  let names;
  try { names = fs.readdirSync(activeDir); } catch (e) {
    // An unreadable active dir fails closed (null) but must leave evidence —
    // otherwise the pin watcher no-ops forever with zero trace.
    vibeFsError(e, activeDir, 'pin');
    return null;
  }
  const ids = new Set();
  for (const name of names) {
    if (!name.endsWith('.lock.json')) continue;
    let lock;
    try { lock = JSON.parse(fs.readFileSync(path.join(activeDir, name), 'utf8')); } catch { continue; }
    const pid = Number(lock?.process_id);
    const id = typeof lock?.session_id === 'string' && UUID_RE.test(lock.session_id) ? lock.session_id : null;
    if (!id || !Number.isInteger(pid) || pid <= 1) continue;
    if (!isDescendantOf(pid, rootPid, procRoot)) continue;
    ids.add(id);
  }
  return ids.size === 1 ? { id: [...ids][0] } : null;
}

/** The id a session should move its pin to, or null to stay. Never takes a
 *  session another session already pins. */
export function vibeRepin({ owned, pinned, claimed }) {
  if (!owned || owned.id === pinned || claimed.has(owned.id)) return null;
  return owned.id;
}

// ---------- delegation marker search ----------

/**
 * The journal whose newest records hold `marker`, among sessions written since
 * `since` (ms), or null. A delegated message ends with its unique
 * `[AM delegation <id>]` marker, so this names the session the pane really
 * used even when its process tree cannot be read. Two candidates are ambiguous
 * (the marker quoted somewhere else): no guess.
 */
export async function vibeTranscriptWithMarker({
  root = vibeSessionsRoot(), marker, since, exclude = null,
}) {
  if (typeof marker !== 'string' || !marker) return null;
  let sessionIds;
  try { sessionIds = await fsp.readdir(root); } catch (e) {
    // Without this the search silently never ran and a delegation sits
    // waiting until expiry with no evidence why.
    vibeFsError(e, root, 'marker-search');
    return null;
  }
  const hits = [];
  for (const id of sessionIds) {
    if (!UUID_RE.test(id)) continue;
    for (const file of vibeJournalFilesIn(root, id)) {
      if (file === exclude) continue;
      try {
        const st = await fsp.stat(file);
        if (!st.isFile() || st.mtimeMs < since) continue;
        if ((await readTail(file, st.size)).includes(marker)) hits.push({ file, session: id });
      } catch (e) { vibeFsError(e, file, id); /* gone or unreadable: not a candidate */ }
      if (hits.length > 1) return null;
    }
  }
  return hits.length === 1 ? hits[0] : null;
}

// ---------- journal record shapes (shared by the reader and delegations) ----------

/** A core_input record's input: Vibe 3.2.9 wraps it in `command`, 3.1.5 did not. */
function vibeInput(record) {
  if (record?.type !== 'core_input') return null;
  return record.payload?.input?.command ?? record.payload?.input ?? null;
}

/** A journal core_input record's user text, or null when it is not one. */
export function vibeUserText(record) {
  const input = vibeInput(record);
  if (!input || input.type !== 'user_message') return null;
  const items = Array.isArray(input.content) ? input.content : [];
  const text = items.filter((c) => c?.type === 'text').map((c) => c.text || '').join('\n').trim();
  return text ? text : null;
}

/** The client message id a core_input record carries (for chunk timestamps). */
export function vibeUserMessageId(record) {
  const input = vibeInput(record);
  const items = Array.isArray(input?.content) ? input.content : [];
  return items.map((c) => c?._meta?.vibe_client_message_id).find((v) => typeof v === 'string') || null;
}

/** A journal action_result record's model result ({finish_reason, parts}), or null (a hook or a tool result). */
export function vibeActionResult(record) {
  if (!record || record.type !== 'action_result') return null;
  const res = record.payload?.result?.result;
  return res?.finish_reason || Array.isArray(res?.parts) ? res : null;
}

/** The approval a record opens ({id, at}) or answers ({id, answered:true}), or null. */
export function vibeApproval(record) {
  const p = record?.payload;
  if (typeof p?.callback_id !== 'string') return null;
  if (record.type === 'callback_resolved') return { id: p.callback_id, answered: true };
  if (record.type !== 'callback_registered' || p.kind !== 'approval') return null;
  return { id: p.callback_id, at: Number(p.routing?.createdAt) || 0 };
}

const APPROVAL_POLL_MS = 1000;

/**
 * A pane's open permission request as its journal records it, for the
 * input-required tracker: () => {kind, source, token} or null. Reads only what
 * was added since the last call, at most once a second. A request made before
 * `since` (this launch) belongs to a run that has ended and is not on screen.
 */
export function vibeApprovalPoll(sessionId, { since = 0, env = process.env, now = Date.now } = {}) {
  let id = null, open = new Map(), offsets = new Map(), readAt = -Infinity;
  const read = (file) => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const { size } = fs.fstatSync(fd);
      const from = offsets.get(file) || 0;
      if (size <= from) return;
      const buf = Buffer.alloc(size - from);
      const end = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, from)).lastIndexOf(10);
      if (end < 0) return;
      offsets.set(file, from + end + 1);
      for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
        if (!line.includes('"callback_') && !line.includes('"finish_reason"')) continue;
        let record;
        try { record = JSON.parse(line); } catch { continue; }
        const approval = vibeApproval(record);
        if (approval?.answered) open.delete(approval.id);
        else if (approval && approval.at >= since) open.set(approval.id, approval.at);
        else if (vibeActionResult(record)) open.clear(); // the model goes on only when every request is settled
      }
    } finally { fs.closeSync(fd); }
  };
  return () => {
    const current = sessionId();
    if (current !== id) { id = current; open = new Map(); offsets = new Map(); readAt = -Infinity; }
    const time = now();
    if (id && time - readAt >= APPROVAL_POLL_MS) {
      readAt = time;
      // Vibe keeps two journals; the older one can still hold an unread answer.
      for (const file of vibeJournalFiles(id, env).slice(-2)) {
        try { read(file); } catch (e) { if (e.code !== 'ENOENT') vibeFsError(e, file, id); }
      }
    }
    const [token] = open.keys();
    return token === undefined ? null : { kind: 'permission', source: 'vibe-journal', token };
  };
}

/** One result part's text content; reasoning is not an answer. 3.2.9 puts `text` on the part itself. */
export function vibePartText(part) {
  if (part?.type === 'reasoning') return '';
  if (part?.type === 'text') return part.text || '';
  const items = Array.isArray(part?.content) ? part.content : [];
  return items.filter((c) => c?.type === 'text').map((c) => c.text || '').join('\n');
}

/** One result part's tool call ({name, input}), or null. */
export function vibePartTool(part) {
  if (part?.type === 'tool_call') {
    let input = part.arguments_json ?? null;
    try { input = JSON.parse(input); } catch { /* shown as Vibe wrote it */ }
    return { name: part.name || 'tool', input };
  }
  const items = Array.isArray(part?.content) ? part.content : [];
  const c = items.find((x) => x?.type === 'tool_call' || x?.type === 'tool_use');
  return c ? { name: c.name || 'tool', input: c.input ?? c.arguments ?? null } : null;
}

/**
 * Prompt timestamps from an explicit unified-sessions root
 * (…/logs/session/unified): chunks/*.json entries carry createdAt and an id
 * that the journal's core_input references as vibe_client_message_id.
 * Returns a Map id -> epoch ms. Missing chunks leave prompts untimed.
 */
export function vibeChunkTimesIn(root, id) {
  const map = new Map();
  let files;
  try {
    files = fs.readdirSync(path.join(root, id, 'chunks')).filter((f) => f.endsWith('.json')).sort();
  } catch { return map; }
  for (const f of files) {
    let entries;
    try { entries = JSON.parse(fs.readFileSync(path.join(root, id, 'chunks', f), 'utf8')); } catch { continue; }
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      if (typeof e?.id === 'string' && Number.isFinite(e?.createdAt)) map.set(e.id, e.createdAt);
    }
  }
  return map;
}

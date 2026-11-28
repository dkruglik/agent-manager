import fs from 'node:fs';

import fsp from 'node:fs/promises';

import os from 'node:os';

import path from 'node:path';

// Vibe CLI (mistral-vibe) keeps every session under
// ~/.vibe/logs/session/unified/<uuid>/ : meta.json, journal/*.jsonl (the
// append-only recovery journal) and chunks/*.json (the public transcript
// entries, each with createdAt). While a session runs it holds
// ~/.vibe/logs/session/active/<uuid>.lock.json with {process_id, session_id},
// which is what names the pane's session exactly — the analog of Cursor's
// open store.db fd, without needing /proc/<pid>/fd.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const vibeHome = (env = process.env) => env.VIBE_HOME || path.join(env.HOME || os.homedir(), '.vibe');

export const vibeSessionsRoot = (env = process.env) => path.join(vibeHome(env), 'logs', 'session', 'unified');

export const vibeActiveDir = (env = process.env) => path.join(vibeHome(env), 'logs', 'session', 'active');

export const vibeSessionDir = (id, env = process.env) => path.join(vibeSessionsRoot(env), id);

/** The session's journal files, oldest first. */
export function vibeJournalFiles(id, env = process.env) {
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
    // Once per path, like vibeFsError: an unreadable root must not look like
    // "no sessions yet" without a trace.
    const code = e && e.code ? e.code : 'UNKNOWN';
    if (!vibeLogged.has(`${code}:${dir}`)) {
      vibeLogged.add(`${code}:${dir}`);
      console.warn(`[vibe] ${code} on ${dir}: ${e && e.message ? e.message : ''}`);
    }
    return [];
  }
}

/** The session's newest journal file — the delegation trace. Names are
 *  zero-padded sequence numbers, so lexical last == newest; mtime breaks any
 *  tie defensively. */
export function vibeNewestJournal(id, env = process.env) {
  const files = vibeJournalFiles(id, env);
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

export async function vibeTranscriptPath(id, env = process.env) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const isFile = async (p) => {
    try { return (await fsp.stat(p)).isFile(); } catch (e) {
      return VIBE_TRANSIENT.has(vibeFsError(e, p, id)) ? null : false;
    }
  };
  const known = vibePaths.get(id);
  if (known) {
    const k = await isFile(known);
    if (k !== false) return known;
    vibePaths.delete(id);
  }
  const file = vibeNewestJournal(id, env);
  if (file && (await isFile(file)) !== false) {
    vibePaths.set(id, file);
    return file;
  }
  return null;
}

// ---------- pin: which session a pane's process holds ----------

// ppid of a pid from /proc/<pid>/stat; the comm field may contain spaces and
// parens, so parse after the LAST ')'.
function procPpid(pid, procRoot) {
  try {
    const stat = fs.readFileSync(`${procRoot}/${pid}/stat`, 'utf8');
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number(rest[1]);
    return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
  } catch {
    return null;
  }
}

/** Is `pid` the root itself or one of its descendants? (walk up, capped) */
export function isDescendantOf(pid, rootPid, procRoot = '/proc') {
  let cur = pid;
  for (let i = 0; i < 64 && Number.isInteger(cur) && cur > 1; i++) {
    if (cur === rootPid) return true;
    const ppid = procPpid(cur, procRoot);
    if (ppid === null) return false;
    cur = ppid;
  }
  return false;
}

/**
 * The one session whose active lock names a process in the pane's process
 * tree, or null. Zero matches: the pane has not opened a session yet. Several:
 * ambiguous (a subagent's lock), so no guess. A /proc that cannot be read
 * fails closed and is logged once.
 */
export function vibeSessionForPid(rootPid, { activeDir = vibeActiveDir(), procRoot = '/proc' } = {}) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return null;
  let names;
  try { names = fs.readdirSync(activeDir); } catch { return null; }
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

const TAIL_BYTES = 4 * 1024 * 1024;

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
  try { sessionIds = await fsp.readdir(root); } catch { return null; }
  const hits = [];
  for (const id of sessionIds) {
    if (!UUID_RE.test(id)) continue;
    for (const file of vibeJournalFilesIn(root, id)) {
      if (file === exclude) continue;
      try {
        const st = await fsp.stat(file);
        if (!st.isFile() || st.mtimeMs < since) continue;
        if ((await readTail(file, st.size)).includes(marker)) hits.push({ file, session: id });
      } catch { /* gone or unreadable: not a candidate */ }
      if (hits.length > 1) return null;
    }
  }
  return hits.length === 1 ? hits[0] : null;
}

async function readTail(file, size) {
  const fh = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const bytes = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(bytes);
    await fh.read(buf, 0, bytes, size - bytes);
    return buf.toString('utf8');
  } finally { await fh.close(); }
}

// ---------- journal record shapes (shared by the reader and delegations) ----------

/** A journal core_input record's user text, or null when it is not one. */
export function vibeUserText(record) {
  if (!record || record.type !== 'core_input') return null;
  const input = record.payload?.input;
  if (!input || input.type !== 'user_message') return null;
  const items = Array.isArray(input.content) ? input.content : [];
  const text = items.filter((c) => c?.type === 'text').map((c) => c.text || '').join('\n');
  return text.trim() ? text : null;
}

/** The client message id a core_input record carries (for chunk timestamps). */
export function vibeUserMessageId(record) {
  if (!record || record.type !== 'core_input') return null;
  const items = Array.isArray(record.payload?.input?.content) ? record.payload.input.content : [];
  return items.map((c) => c?._meta?.vibe_client_message_id).find((v) => typeof v === 'string') || null;
}

/** A journal action_result record's model result ({finish_reason, parts}), or null. */
export function vibeActionResult(record) {
  if (!record || record.type !== 'action_result') return null;
  return record.payload?.result?.result || null;
}

/** One result part's text content. */
export function vibePartText(part) {
  const items = Array.isArray(part?.content) ? part.content : [];
  return items.filter((c) => c?.type === 'text').map((c) => c.text || '').join('\n');
}

/** One result part's tool call ({name, input}), or null. */
export function vibePartTool(part) {
  const items = Array.isArray(part?.content) ? part.content : [];
  const c = items.find((x) => x?.type === 'tool_call' || x?.type === 'tool_use');
  return c ? { name: c.name || 'tool', input: c.input ?? c.arguments ?? null } : null;
}

/**
 * Best-effort prompt timestamps: chunks/*.json entries carry createdAt and an
 * id that the journal's core_input references as vibe_client_message_id.
 * Returns a Map id -> epoch ms. Missing chunks simply leave prompts untimed.
 */
/** Prompt timestamps from an explicit unified-sessions root (…/logs/session/unified). */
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

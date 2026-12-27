// Installs the subagent guard hook for Mistral Vibe (scripts/am-vibe-spawn-guard-hook.sh)
// in the user-level hooks.toml, which Vibe loads without a trust step.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';

const PREFIX = 'am-spawn-guard';
// [name, type, timeout in seconds]. pre_tool has no `match`: the script also reports a child's own
// tool calls. Its timeout covers the script's worst case, as for Claude: 3 s for the acquire post,
// 1 s for the `unguarded` post, under 1 s for process starts. No `strict`: a failing hook allows the call.
const TABLES = [[`${PREFIX}-pre-tool`, 'pre_tool', 6], [`${PREFIX}-pre-agent`, 'pre_agent', 3], [`${PREFIX}-post-agent`, 'post_agent', 3]];

const OWN_NAMES = new Set(TABLES.map(([name]) => name));
const TMP_MARK = '.am-tmp-';
const STALE_TMP_MS = 10 * 60_000;

// The file to write for `file`: the target of a link, also of one whose target does not exist yet
// (followed one level: in a chain of links to nothing, the link that `file` points to is replaced).
function writeTarget(file) {
  try { return fs.realpathSync(file); } catch { /* not there, or a link to nothing */ }
  try { return path.resolve(path.dirname(file), fs.readlinkSync(file)); } catch { return file; }
}

// Temp files of starts that crashed long ago. A fresh one may belong to a server that starts now.
// Best effort: a folder that cannot be listed, or a file that cannot be removed, is logged and the install goes on.
function removeStaleTemps(target, now, log) {
  const dir = path.dirname(target);
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { log(`[vibe] old temp files were not checked: ${e.message}`); return; }
  for (const name of names) {
    if (!name.startsWith(`${path.basename(target)}${TMP_MARK}`)) continue;
    try { if (now - fs.statSync(path.join(dir, name)).mtimeMs > STALE_TMP_MS) fs.rmSync(path.join(dir, name), { force: true }); } catch (e) {
      if (e.code !== 'ENOENT') log(`[vibe] the old temp file ${name} could not be removed: ${e.message}`);
    }
  }
}

// Writes `next` beside `target` and renames it over it: no half-written file. `unchanged()` is asked
// right before the rename, so an edit made before that check is not lost; one made in the moment
// between the check and the rename still is. Returns null, or why nothing was written.
function replaceFile(target, next, unchanged) {
  const tmp = `${target}${TMP_MARK}${process.pid}-${crypto.randomBytes(4).toString('hex')}`; // no other server has this name
  try {
    const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
    const fd = fs.openSync(tmp, 'wx', mode);
    try { fs.writeSync(fd, next); fs.fchmodSync(fd, mode); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } // fchmod: the umask must not narrow a kept mode
    if (!unchanged()) { fs.rmSync(tmp, { force: true }); return 'it changed while Agent Manager was installing; restart Agent Manager'; }
    fs.renameSync(tmp, target);
    return null;
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the write error is the one to report */ }
    return `${e.reread ? 're-reading the file failed' : 'writing failed'} (${e.message})`;
  }
}

/**
 * Adds AM's hook tables to `file` when they are not there. The existing text is kept (as read in
 * UTF-8) and the tables follow it; the file is replaced by a rename, so it is a new file on disk.
 * Nothing is written unless the result parses: a file that does not parse, one that defines `hooks`
 * in another form than `[[hooks]]` tables (which cannot be followed by such tables), and AM tables
 * that are incomplete or name another command are left as they are. Only tables with AM's three
 * exact names count as AM's. `command` is a shell command line. Returns true when the three tables
 * are in the file; otherwise false, with the reason logged and handed to `onSkip`.
 * `beforeReplace` is a seam for tests: it runs between the write of the temp file and the rename.
 */
export function installVibeSpawnGuard({ file, command, log = console.warn, onSkip = () => {}, beforeReplace = () => {}, now = Date.now }) {
  const skipped = (why, stack = '') => { onSkip(why); log(`[vibe] spawn-guard hook not installed: ${why}; subagents are not limited in Vibe panes${stack}`); return false; };
  try {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') return skipped(`${file} unreadable (${e.message})`);
    }
    const firstLine = (e) => String(e.message).split('\n')[0];
    let doc;
    try { doc = parse(text); } catch (e) { return skipped(`${file} does not parse (${firstLine(e)})`); }
    const isOwn = (h) => OWN_NAMES.has(h?.name);
    const own = Array.isArray(doc.hooks) ? doc.hooks.filter(isOwn) : [];
    const complete = (hooks) => TABLES.every(([name, type]) => hooks.some((h) => h.name === name && h.type === type && h.command === command));
    if (own.length) {
      return complete(own) ? true : skipped(`${file} holds ${PREFIX} tables that are incomplete or name another command; remove them and restart Agent Manager`);
    }
    const tables = TABLES.map(([name, type, timeout]) => `[[hooks]]\nname = ${JSON.stringify(name)}\ntype = ${JSON.stringify(type)}\ncommand = ${JSON.stringify(command)}\ntimeout = ${timeout}.0\n`).join('\n');
    const lead = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    const next = `${text}${lead}# Agent Manager subagent guard\n${tables}`;
    let after;
    try { after = parse(next); } catch (e) {
      return skipped(`${file} cannot take [[hooks]] tables (${firstLine(e)}); add the tables by hand`);
    }
    if (!Array.isArray(after.hooks) || !complete(after.hooks.filter(isOwn))) return skipped(`${file} cannot take [[hooks]] tables; add the tables by hand`);
    const target = writeTarget(file);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    removeStaleTemps(target, now(), log);
    const unchanged = () => {
      beforeReplace();
      try { return fs.readFileSync(target, 'utf8') === text; } catch (e) {
        if (e.code !== 'ENOENT') { e.reread = true; throw e; } // reported with its code by replaceFile
        return text === '';
      }
    };
    const failed = replaceFile(target, next, unchanged);
    if (failed) return skipped(`${file}: ${failed}`);
    log(`[vibe] spawn-guard hook installed in ${file}`);
    return true;
  } catch (e) { return e.syscall ? skipped(`${file}: ${e.message}`) : skipped(`${file}: ${e.message}`, `\n${e.stack}`); } // not a file system error: a fault in this module, with its stack after the sentence
}

/**
 * Why this server must not touch the operator's Vibe hooks, or null. Three refusals: AM_VIBE_SPAWN_GUARD
 * is exactly 0 (an operator's switch; the test runner sets it), the server runs inside an Agent Manager
 * pane (AM_ID), or its DATA_DIR lies in the system temp folder (a test server; an unset DATA_DIR is not checked).
 * The third does not apply when the Vibe home (`vibeHomeDir`) and the hooks.toml written there, links
 * followed, are both in the temp folder.
 * A server started by hand outside a pane with a real data folder does install.
 */
export function vibeGuardInstallRefusal(env = process.env, vibeHomeDir = null) {
  if (env.AM_VIBE_SPAWN_GUARD === '0') return 'AM_VIBE_SPAWN_GUARD is 0';
  if (env.AM_ID) return 'this server runs inside an Agent Manager pane';
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const inside = (dir, root) => { const rel = path.relative(real(root), real(dir)); return !rel.startsWith('..') && !path.isAbsolute(rel); };
  // A Vibe home that is itself in the temp folder (a test that sets VIBE_HOME) is no operator's file.
  if (vibeHomeDir && inside(vibeHomeDir, os.tmpdir()) && inside(writeTarget(path.join(vibeHomeDir, 'hooks.toml')), os.tmpdir())) return null;
  if (env.DATA_DIR && inside(env.DATA_DIR, os.tmpdir())) return 'the data folder is in the system temp folder, as for a test server';
  return null;
}

const SEEN_PREFIX = 'am-vibe-seen-';
/**
 * A private folder (mode 0700) for the hook's "seen" markers of one pane launch, or null when it
 * cannot be made. Its name carries this server's pid, so a later start can tell whose it was.
 */
export function makeVibeSeenDir({ tmpdir = os.tmpdir(), log = console.warn } = {}) {
  try { return fs.mkdtempSync(path.join(tmpdir, `${SEEN_PREFIX}${process.pid}-`)); } catch (e) {
    log(`[vibe] no marker folder for this launch (${e.message}); a subagent's tool calls are then reported each time`);
    return null;
  }
}

/** Removes a folder made by makeVibeSeenDir, and nothing else. Errors are logged, never thrown. */
export function removeVibeSeenDir(dir, { log = console.warn } = {}) {
  if (typeof dir !== 'string' || !path.basename(dir).startsWith(SEEN_PREFIX)) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
    log(`[vibe] the marker folder ${dir} could not be removed: ${e.message}`);
  }
}

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/**
 * Removes the marker folders of servers that no longer run (a crash leaves them): this user's
 * folders whose name carries the pid of a dead process. Returns how many were removed. Never throws;
 * a folder that vanished meanwhile (a second server swept it) is skipped.
 */
export function sweepVibeSeenDirs({ tmpdir = os.tmpdir(), alive = pidAlive, log = console.warn } = {}) {
  let removed = 0;
  try {
    for (const name of fs.readdirSync(tmpdir)) {
      const pid = Number(new RegExp(`^${SEEN_PREFIX}(\\d+)-`).exec(name)?.[1]);
      const dir = path.join(tmpdir, name);
      if (!pid || pid === process.pid || alive(pid)) continue;
      let st;
      try { st = fs.lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') log(`[vibe] the marker folder ${dir} was not checked: ${e.message}`); continue; }
      if (!st.isDirectory() || st.uid !== process.getuid?.()) continue;
      removeVibeSeenDir(dir, { log });
      try { if (fs.lstatSync(dir, { throwIfNoEntry: false }) === undefined) removed += 1; } catch (e) { log(`[vibe] the marker folder ${dir} was not checked after its removal: ${e.message}`); }
    }
  } catch (e) { log(`[vibe] old marker folders were not checked: ${e.message}`); }
  return removed;
}

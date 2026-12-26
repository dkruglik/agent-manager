// Installs the subagent guard hook for Mistral Vibe (scripts/am-vibe-spawn-guard-hook.sh)
// in the user-level hooks.toml, which Vibe loads without a trust step.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';

const PREFIX = 'am-spawn-guard';
// [name, type, timeout in seconds]. pre_tool has no `match`: the script also reports a child's own
// tool calls. Its timeout covers the script's worst case, as for Claude: 3 s for the acquire post,
// 1 s for the `unguarded` post, under 1 s for process starts. No `strict`: a failing hook allows the call.
const TABLES = [[`${PREFIX}-pre-tool`, 'pre_tool', 6], [`${PREFIX}-pre-agent`, 'pre_agent', 3], [`${PREFIX}-post-agent`, 'post_agent', 3]];

/**
 * Adds AM's hook tables to `file` when they are not there. The existing content is kept byte for
 * byte and the tables follow it. Nothing is written unless the result parses: a file that does not
 * parse, one that defines `hooks` in another form than `[[hooks]]` tables (which cannot be followed
 * by such tables), and AM tables that are incomplete or name another command are left as they are.
 * `command` is a shell command line. Returns true when the three tables are in the file.
 */
export function installVibeSpawnGuard({ file, command, log = console.warn }) {
  const skipped = (why) => { log(`[vibe] spawn-guard hook not installed: ${why}; subagents are not limited in Vibe panes`); return false; };
  try {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') return skipped(`${file} unreadable (${e.message})`);
    }
    const firstLine = (e) => String(e.message).split('\n')[0];
    let doc;
    try { doc = parse(text); } catch (e) { return skipped(`${file} does not parse (${firstLine(e)})`); }
    const isOwn = (h) => typeof h?.name === 'string' && h.name.startsWith(PREFIX);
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
    // The whole new text goes to a file beside it and replaces the old one in one step: no half-written file.
    let target = file;
    try { target = fs.realpathSync(file); } catch { /* not there yet */ }
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const tmp = `${target}.am-tmp-${process.pid}`; // its own name: a second server starting now has another
    try {
      fs.rmSync(tmp, { force: true }); // a leftover of a crashed start with this pid, with a mode of its own; one with another pid stays
      fs.writeFileSync(tmp, next, { flag: 'wx', mode: fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600 });
      fs.renameSync(tmp, target);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* the write error below is the one to report */ }
      return skipped(`writing ${file} failed (${e.message})`);
    }
    log(`[vibe] spawn-guard hook installed in ${file}`);
    return true;
  } catch (e) { return skipped(`${file}: ${e.syscall ? e.message : e.stack}`); } // not a file system error: a fault in this module, with its stack
}

/**
 * Why this server must not touch the operator's Vibe hooks, or null. Three refusals: AM_VIBE_SPAWN_GUARD
 * is exactly 0 (an operator's switch; the test runner sets it), the server runs inside an Agent Manager
 * pane (AM_ID), or its DATA_DIR lies in the system temp folder (a test server; an unset DATA_DIR is not checked).
 * A server started by hand outside a pane with a real data folder does install.
 */
export function vibeGuardInstallRefusal(env = process.env) {
  if (env.AM_VIBE_SPAWN_GUARD === '0') return 'AM_VIBE_SPAWN_GUARD is 0';
  if (env.AM_ID) return 'this server runs inside an Agent Manager pane';
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const inside = (dir, root) => { const rel = path.relative(real(root), real(dir)); return !rel.startsWith('..') && !path.isAbsolute(rel); };
  if (env.DATA_DIR && inside(env.DATA_DIR, os.tmpdir())) return 'the data folder is in the system temp folder, as for a test server';
  return null;
}

const SEEN_PREFIX = 'am-vibe-seen-';
/** A private folder (mode 0700) for the hook's "seen" markers of one pane launch, or null when it cannot be made. */
export function makeVibeSeenDir({ tmpdir = os.tmpdir(), log = console.warn } = {}) {
  try { return fs.mkdtempSync(path.join(tmpdir, SEEN_PREFIX)); } catch (e) {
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

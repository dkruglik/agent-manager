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
 * Appends AM's hook tables to `file` when they are not there. Existing bytes are never changed:
 * the tables are added as text at the end. A file that does not parse, or AM tables that are
 * incomplete or name another command, are left as they are. `command` is a shell command line.
 * Returns true when the three tables are in place.
 */
export function installVibeSpawnGuard({ file, command, log = console.warn }) {
  const skipped = (why) => { log(`[vibe] spawn-guard hook not installed: ${why}; subagents are not limited in Vibe panes`); return false; };
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') return skipped(`${file} unreadable (${e.message})`);
  }
  let doc;
  try { doc = parse(text); } catch (e) { return skipped(`${file} does not parse (${String(e.message).split('\n')[0]})`); }
  const hooks = Array.isArray(doc.hooks) ? doc.hooks : [];
  const own = hooks.filter((h) => typeof h?.name === 'string' && h.name.startsWith(PREFIX));
  if (own.length) {
    const complete = TABLES.every(([name, type]) => own.some((h) => h.name === name && h.type === type && h.command === command));
    return complete ? true : skipped(`${file} holds ${PREFIX} tables that are incomplete or name another command; remove them and restart Agent Manager`);
  }
  const tables = TABLES.map(([name, type, timeout]) => `[[hooks]]\nname = ${JSON.stringify(name)}\ntype = ${JSON.stringify(type)}\ncommand = ${JSON.stringify(command)}\ntimeout = ${timeout}.0\n`).join('\n');
  const lead = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${lead}# Agent Manager subagent guard\n${tables}`);
  } catch (e) { return skipped(`writing ${file} failed (${e.message})`); }
  log(`[vibe] spawn-guard hook installed in ${file}`);
  return true;
}

/**
 * Why this server must not touch the operator's Vibe hooks, or null. A server started inside an
 * Agent Manager pane (AM_ID is set there) is a test or dev server, and the test runner sets
 * AM_VIBE_SPAWN_GUARD=0: neither may write into the real Vibe home.
 */
export function vibeGuardInstallRefusal(env = process.env) {
  if (env.AM_VIBE_SPAWN_GUARD === '0') return 'AM_VIBE_SPAWN_GUARD is 0';
  if (env.AM_ID) return 'this server runs inside an Agent Manager pane';
  return null;
}

/** Removes the hook's "seen" marker folder of one pane launch. Errors are logged, never thrown. */
export function removeVibeSeenMarkers(runId, { tmpdir = os.tmpdir(), log = console.warn } = {}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(String(runId || ''))) return;
  try { fs.rmSync(path.join(tmpdir, `am-vibe-seen-${runId}`), { recursive: true, force: true }); } catch (e) {
    log(`[vibe] the marker folder of run ${runId} could not be removed: ${e.message}`);
  }
}

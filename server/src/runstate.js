import { sharedCodexMode } from './codex-launch-policy.js';
import { codexBindings } from './codex-context.js';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, PASSIVE_CLIS, cliById, isRemote } from './config.js';
import { createJsonStore } from './json-store.js';
import { list as listSessions, get as getSession } from './sessions.js';
import { isRunning, paneRootPid, ensureRunning, ghosttyReady, promptReady, hasPromptDetector, runIdOf, launchedThisBoot } from './runner.js';
import { traceDigests } from './traces.js';

// The server owns every PTY, so a Space sleep, a reboot, or a factory reset ends
// all of them at once. Files and conversations survive on the bucket, but coming
// back means clicking each agent again — and a shell that was running something
// is simply gone, with nothing to show it ever mattered.
//
// So keep a RUNSTATE snapshot on the bucket: which sessions were alive, and
// which had a process actually running in them. On the next boot that snapshot
// is the record of what was up when the lights went out, and the sessions that
// were still yours get started again — detached, each resuming its own pinned
// conversation (runner.commandFor) with its scrollback replayed from the
// terminal history checkpoint. Everything else stays stopped: a restart is not
// an excuse to boot every agent you ever created.
//
// "revive", not "restore": in this codebase restore already means replaying a
// terminal's serialized grid to a viewer, which is a different thing entirely.
const RUNSTATE_FILE = path.join(DATA_DIR, 'runstate.json');
const store = createJsonStore(RUNSTATE_FILE, {
  empty: () => null,
  validate(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || !parsed.sessions || typeof parsed.sessions !== 'object' || Array.isArray(parsed.sessions)) {
      throw new TypeError('runstate.json must contain a snapshot object with sessions');
    }
    return parsed;
  },
});

export const isPoisoned = () => store.isPoisoned();

// How often the snapshot is refreshed. Frequent enough that a sleep loses at
// most half a minute of truth, rare enough to be invisible on the FUSE bucket.
const SNAPSHOT_MS = 30_000;
// A staggered boot: each revived session is a PTY plus a whole CLI booting, and
// launching them in one burst is what would make a restart feel like a crash.
const REVIVE_GAP_MS = 4000;
// Reviving is meant to bring your workbench back, not to recreate a fleet.
// Beyond this we start the most recently active ones and SAY so in the logs
// rather than quietly pretending the rest weren't running (see session-revive.md).
const MAX_REVIVE = 32;
// A Space that has been down for a season shouldn't wake up mid-thought. The
// recency rule bounds itself; this is the backstop for the work-in-flight one,
// whose whole point is that it carries no clock.
const STALE_SNAPSHOT_DAYS = 30;
// Resuming a conversation brings back the transcript, not the turn: whatever
// the agent was doing — a tool call, a sub-agent, the background listener it
// keeps for peer messages — died with the old process, and the resumed CLI just
// sits at its prompt. So each revived agent is told once, as soon as it can
// take input. Addressed to every revived agent rather than only those caught
// mid-turn: an idle one has lost its listeners too, and the text itself tells
// one that had finished that there is nothing to pick up.
export const CONTINUE_TEXT = '[Agent Manager:] Agent Manager was restarted, which interrupted this session: '
  + 'running tool calls and background listeners were stopped. If your turn was not finished, continue where '
  + 'you left off and restart any listeners you need. If it was, there is nothing to do.';
// A resumed TUI replays its conversation before it can take input; a long one
// on a busy boot (dozens of CLIs starting 4 s apart) takes a while.
const CONTINUE_READY_MS = 120_000;

// The snapshot as it was when this process started — read once, before the
// watch below starts overwriting it.
let previous = null;
let lastWritten = '';
// Boot revivals are staggered, so the first new snapshot must wait for them:
// writing at 30s would record a half-revived Space as the whole truth. Set in
// init() so it holds on EVERY boot path — the ones that revive nothing because
// something went wrong (no engine, Space locked) are exactly the ones where
// erasing the record does the most damage.
let settleAt = 0;

// The per-session settled result of THIS boot's revive: 'sent', 'skipped' or
// 'gave-up' (see reviveResult). One round per init(). `decided` flips once the
// revive plan is known (or revive turned out not to run); `pending` is the set
// of sessions revive is still working on.
let settled = new Map();
let waiters = new Map();
let pending = new Set();
let decided = false;

function resetResults() {
  for (const list of waiters.values()) for (const r of list) r('skipped');
  settled = new Map(); waiters = new Map(); pending = new Set(); decided = false;
}
function settle(id, result) {
  if (settled.has(id)) return;
  settled.set(id, result);
  pending.delete(id);
  for (const r of waiters.get(id) || []) r(result);
  waiters.delete(id);
}
// The plan is known: `start` are being worked on, `gaveUp` are over the cap.
// Everyone else is answered 'skipped' now, including waiters that registered early.
function decide(start = [], gaveUp = []) {
  if (decided) return;
  decided = true;
  for (const id of start) pending.add(id);
  for (const id of gaveUp) settle(id, 'gave-up');
  for (const id of [...waiters.keys()]) if (!pending.has(id)) settle(id, 'skipped');
}

/**
 * The settled revive outcome of one session, for callers that must not race
 * CONTINUE_TEXT (the messenger drain). Resolves to:
 *   'sent'     the continue message was delivered;
 *   'gave-up'  revive meant to tell it and could not: no empty prompt within
 *              the ready limit (120 s), over the cap of 32, a privacy lock,
 *              or the delivery failed;
 *   'skipped'  nothing will be sent: `continue: false`, not in the plan (also
 *              revive disabled, no previous run, no terminal engine, a stale
 *              snapshot), a CLI without a prompt detector, a shell, or a
 *              session the operator started or archived first.
 * Before reviveOnBoot has decided its plan the promise waits; every path out
 * of reviveOnBoot decides, and index.js calls reviveSkipAll() where it does
 * not call reviveOnBoot at all (a locked Space), so no waiter hangs. Never
 * rejects. init() starts a new round.
 */
export function reviveResult(id) {
  if (settled.has(id)) return Promise.resolve(settled.get(id));
  if (decided && !pending.has(id)) return Promise.resolve('skipped');
  return new Promise((resolve) => {
    if (!waiters.has(id)) waiters.set(id, []);
    waiters.get(id).push(resolve);
  });
}

/**
 * Revive will not run this boot (index.js: the Space is locked at boot):
 * every session is 'skipped', now.
 */
export function reviveSkipAll() { decide(); }

/** Load the previous boot's snapshot. Call once, before startRunstateWatch(). */
export function init() {
  previous = store.load();
  lastWritten = '';
  // Hold the first write for a full cycle from here, whatever happens next. A
  // boot that revives nothing — engine missing, Space still locked, revive
  // switched off — must not answer by wiping the record of what was running:
  // that record is the only reason the next boot can do better.
  settleAt = Date.now() + SNAPSHOT_MS;
  resetResults();
  return previous;
}

// Is anything running INSIDE this shell — a foreground command, or a `make &`
// left in the background? The pane's root process is the interactive bash, and
// anything it started is a child of it, which Linux hands us directly. One small
// procfs read, no subprocess, no /proc walk.
//
// SHELLS ONLY, on purpose. "Pane root == the thing you're talking to" is false
// for most agent CLIs: `codex` is a `#!/usr/bin/env node` launcher that keeps
// the native binary as a permanent child, and every `cont || exec run` launch
// shape leaves bash as the pane root with the CLI as its child. Both report a
// child forever, which would make the window mean nothing for those sessions —
// they would revive on every restart regardless. Agents don't need this signal
// anyway: they have a transcript, so the recency rule can see them. A shell has
// nothing else, which is the whole reason this rule exists.
function hasLiveChildren(pid) {
  if (!pid) return false;
  try { return fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().length > 0; }
  catch { return false; } // no procfs / process already gone
}

// A terminal answers the TUI's questions by itself: on attach, xterm replies to
// device-attribute and cursor-position queries, and those replies travel the
// same socket frame as your keystrokes (the client sends all of onData; only its
// own control-claiming path distinguishes real keys). Counting them would make
// "you sent this session something" mean "a pane was open on it", which is not
// the question the revive window asks. Match only the shapes a terminal EMITS in
// reply — DA/CPR/window-report/DECRPM and DCS/OSC answers — never a key: arrow
// keys and friends end in uppercase A-D or `~`, none of which appear here.
const REPLY = /^(?:\x1b\[[?>!]?[0-9;]*\$?[cRty]|\x1bP[\s\S]*?\x1b\\|\x1b\][\s\S]*?(?:\x07|\x1b\\))+$/;
export function isTerminalReply(d) {
  return typeof d === 'string' && d.length > 0 && REPLY.test(d);
}

/** What is alive right now, and where something is actually running. */
function snapshot() {
  const sessions = {};
  for (const s of listSessions()) {
    // Passive panels are views, and a remote agent runs on someone's laptop —
    // neither is a process this server could ever start.
    if (PASSIVE_CLIS.includes(s.cli) || isRemote(s.cli)) continue;
    if (!isRunning(s.id)) continue;
    sessions[s.id] = {
      running: true,
      work: s.cli === 'shell' && hasLiveChildren(paneRootPid(s.id)),
    };
  }
  return { at: new Date().toISOString(), sessions };
}

/**
 * Write the snapshot now. Deliberately NOT hooked to SIGTERM: by the time a
 * shutdown signal lands the PTYs may already be going down, so a final write is
 * as likely to record an empty Space as a true one — and it would overwrite the
 * good record with it. A 30s-stale truth beats a fresh lie.
 */
export function saveRunstate() {
  const snap = snapshot();
  // The set of live sessions changes rarely; don't rewrite the bucket for a
  // timestamp nobody reads.
  const body = JSON.stringify(snap.sessions);
  if (body === lastWritten) return;
  try {
    store.save(snap);
    // Only once it's actually on disk: a FUSE write that threw (or a poisoned
    // boot read) must be retried next cycle, not remembered as the state of the file.
    lastWritten = body;
  } catch (e) { console.error('[runstate] save failed:', e?.code ?? e?.name); }
}

/**
 * Keep the on-disk snapshot current for the next boot to read. Deliberately
 * writes nothing for the first cycle: until the boot revivals have finished, the
 * old snapshot is a truer record of what was running than the new one, and a
 * Space that crash-loops on boot must not erase it.
 */
export function startRunstateWatch({ intervalMs = SNAPSHOT_MS } = {}) {
  const t = setInterval(() => { if (Date.now() >= settleAt) saveRunstate(); }, intervalMs);
  if (t.unref) t.unref();
  return t;
}

/**
 * Which of the snapshotted sessions deserve to come back, most recently used
 * first. A session qualifies when it was alive in the snapshot AND either
 *   - you sent it something within `days` (your keystrokes in the pane, the
 *     Overview reply box, or a prompt in its transcript), or
 *   - something was still running in it at snapshot time.
 * The first rule is what keeps a working set alive across a reboot; the second
 * is what a shell running a long job leaves behind.
 *
 * Pure, and separate from the starting below, because this is the part with
 * rules in it: the arguments are all facts, the answer is just a list.
 */
export function selectRevivable({ snapshot: snap, sessions, digests, alive, days, now = Date.now() }) {
  const cutoff = now - days * 864e5;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const plan = [];
  for (const [id, rec] of Object.entries((snap && snap.sessions) || {})) {
    if (!rec || !rec.running) continue;
    const s = byId.get(id);
    if (!s) continue;                                        // deleted since
    if (PASSIVE_CLIS.includes(s.cli) || isRemote(s.cli) || !cliById(s.cli)) continue;
    if (alive.has(id)) continue;                             // already up somehow
    // `lastInputAt` is what YOU typed (index.js records it); the digest covers
    // prompts that arrived before we tracked that, and prompts from peers.
    const d = digests.get(id);
    const lastPrompt = Math.max(Number(s.lastInputAt) || 0, (d && d.lastPromptTs) || 0);
    const recent = lastPrompt >= cutoff;
    // `work` is only meaningful for a shell (see hasLiveChildren). Re-checked
    // here rather than trusted, so a snapshot written before that was true
    // can't revive an agent on a signal that was never valid for it.
    const busy = !!rec.work && s.cli === 'shell';
    if (!recent && !busy) continue;
    plan.push({
      id, name: s.name, cli: s.cli, at: lastPrompt, why: recent ? 'prompted recently' : 'work in flight',
      // Only an agent has a turn to continue; a shell's job is simply gone.
      tell: s.cli !== 'shell',
    });
  }
  return plan.sort((a, b) => b.at - a.at);
}

/**
 * Tell a just-revived agent that its work was cut off, once its CLI is
 * positively at an empty prompt (runner.promptReady: never into a dialog, and
 * never while the CLI reports one open).
 *
 * Bound to one launch, `runId`: the message is about THAT process's lost
 * work. A stop, restart or archive while it waits ends the wait, and a
 * replacement process does not inherit it — the check is repeated right up to
 * the keystrokes (sendInput's runId). `signal` is the privacy-lock scope the
 * message was scheduled under; a lock landing at any point drops it for good,
 * even if the Space is unlocked again before the pane is ready.
 * Resolves true when delivered, false when it was not (and says why if that is
 * not simply the operator having stopped the pane).
 */
export async function tellRevived(id, send, opts) {
  return (await tellOutcome(id, send, opts)) === 'sent';
}

// tellRevived with the reason it did not: 'sent', 'gave-up' (no empty prompt in
// time, a privacy lock, or the delivery failed) or 'skipped' (no prompt
// detector, or the process was stopped / archived: nothing is coming).
async function tellOutcome(id, send, { runId = runIdOf(id), signal = null, readyMs = CONTINUE_READY_MS, pollMs = 200 } = {}) {
  // A CLI whose empty composer cannot be recognised would only ever time out;
  // say so now, by name, rather than after two silent minutes.
  const cli = getSession(id)?.cli;
  if (!hasPromptDetector(cli)) {
    console.log(`[revive] ${getSession(id)?.name || id}: no prompt detector for ${cli}, not sent`);
    return 'skipped';
  }
  const deadline = Date.now() + readyMs;
  const ended = () => {
    if (signal?.aborted) return 'locked';
    const s = getSession(id);
    if (!s || s.archivedAt) return 'archived';
    if (!runId || runIdOf(id) !== runId) return 'stopped';
    return null;
  };
  for (;;) {
    const why = ended();
    if (why) {
      if (why === 'locked') console.warn(`[revive] ${getSession(id)?.name || id}: the manager locked itself — not telling it to continue`);
      return why === 'locked' ? 'gave-up' : 'skipped';
    }
    if (promptReady(id)) break;
    if (Date.now() >= deadline) {
      console.warn(`[revive] ${getSession(id)?.name || id}: no empty prompt within ${Math.round(readyMs / 1000)}s (still loading, or showing a dialog) — not telling it to continue`);
      return 'gave-up';
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  try { await send(getSession(id), CONTINUE_TEXT, { runId, signal }); } catch (e) {
    // The code or the error name only: input-line-busy and friends quote terminal text in their message.
    console.error(`[revive] ${getSession(id)?.name || id}: continue message not delivered:`, e?.code ?? e?.name);
    return 'gave-up';
  }
  return 'sent';
}

/**
 * Start the sessions that were running when this Space last went down.
 * `send(session, text, { runId, signal })` delivers the continue message
 * (index.js passes its prompt-delivery path); `continue: false`, or no `send`,
 * starts them silently. `scope()` opens a privacy-lock scope ({ signal,
 * release }); each message holds one from the moment it is scheduled until it
 * is delivered or dropped.
 */
export async function reviveOnBoot(opts = {}) {
  try { return await reviveSessions(opts); }
  finally { decide(); }  // every way out: waiters on sessions never planned get 'skipped'
}

// `gapMs`, `readyMs` and `max` are for tests (injected clocks); index.js leaves them.
async function reviveSessions({ enabled = true, days = 3, continue: carryOn = true, send = null, scope = null,
  gapMs = REVIVE_GAP_MS, readyMs = CONTINUE_READY_MS, max = MAX_REVIVE } = {}) {
  if (!enabled) return [];
  if (!previous || !previous.sessions) return [];
  // No terminal engine means ensureRunning throws for every session; say it once
  // instead of a dozen times.
  if (!ghosttyReady()) {
    console.warn('[revive] no terminal engine — starting nothing');
    return [];
  }
  const age = Date.now() - (Date.parse(previous.at) || 0);
  if (age > STALE_SNAPSHOT_DAYS * 864e5) {
    console.log(`[revive] last snapshot is ${Math.round(age / 864e5)} days old — starting nothing`);
    return [];
  }

  let digests = new Map();
  try { digests = await traceDigests(); } catch (e) {
    console.warn(`[revive] trace digests unavailable (${e?.code ?? e?.name}); recency uses lastInputAt only`);
  }
  // Shared work belongs to Codex. Do not recreate its terminal on AM boot.
  // Unreadable bindings stop Codex revival rather than risking a competing writer.
  let bound;
  try { bound = new Set(codexBindings.read().map((r) => r.amSessionId)); }
  catch (e) {
    console.error('[revive] Codex bindings unavailable — skipping Codex revival:', e?.code ?? e?.name);
    bound = new Set(listSessions().filter((s) => s.cli === 'codex').map((s) => s.id));
  }
  if (sharedCodexMode() && listSessions().some(s => s.cli === 'codex' && !bound.has(s.id)))
    console.warn('[revive] codex-migration-required: unbound Codex sessions skipped; migrate their existing threads through the shared server.');
  const sessions = listSessions().filter((s) => !bound.has(s.id) && !(s.cli === 'codex' && (s.codexSharedOnly || sharedCodexMode())));
  const plan = selectRevivable({
    snapshot: previous,
    sessions,
    digests,
    alive: new Set(sessions.filter((s) => isRunning(s.id)).map((s) => s.id)),
    days,
  });
  if (!plan.length) return [];

  const start = plan.slice(0, max);
  const skipped = plan.slice(max);
  decide(start.map((p) => p.id), skipped.map((p) => p.id));
  console.log(`[revive] ${start.length} session(s) were running at shutdown — starting them again`);
  if (skipped.length) {
    console.log(`[revive] NOT starting ${skipped.length} more (cap ${max}): ${skipped.map((p) => p.name).join(', ')}`);
  }

  settleAt = Date.now() + start.length * gapMs + 5000;
  start.forEach((p, i) => {
    // Opened now, not at the slot: a lock that lands while this one waits its
    // turn must cancel its message too.
    const lock = carryOn && send && p.tell && scope ? scope() : null;
    const release = () => {
      try { lock?.release(); } catch (e) { console.error('[revive] lock release failed:', e?.code ?? e?.name); }
    };
    const t = setTimeout(() => {
      const s = getSession(p.id);
      // Deleted or archived between the plan and its turn; or opened by
      // someone since boot — still running, or stopped again on purpose.
      // Either way it is theirs now, and the slot must not start it.
      if (!s || s.archivedAt || launchedThisBoot(p.id)) { release(); settle(p.id, 'skipped'); return; }
      let started = false;
      try {
        started = ensureRunning(s);
        console.log(started
          ? `[revive] ${p.name} (${p.cli}) — ${p.why}`
          : `[revive] ${p.name} (${p.cli}) — skipped (already running)`);
      } catch (e) { console.error(`[revive] ${p.name}:`, e?.code ?? e?.name); }  // nothing started: nothing to wait for
      // Off the stagger: the next revival must not wait for this one's CLI.
      if (started && carryOn && send && p.tell) {
        tellOutcome(p.id, send, { runId: runIdOf(p.id), signal: lock?.signal || null, readyMs })
          .then((result) => { if (result === 'sent') console.log(`[revive] ${p.name}: told to continue`); return result; })
          .catch((e) => { console.error(`[revive] ${p.name}: continue message not delivered:`, e?.code ?? e?.name); return 'gave-up'; })
          .then((result) => { release(); settle(p.id, result); });
      } else { release(); settle(p.id, 'skipped'); }
    }, i * gapMs);
    if (t.unref) t.unref();
  });
  return start;
}

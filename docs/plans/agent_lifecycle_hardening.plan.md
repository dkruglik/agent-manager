---
name: Agent lifecycle and delegation hardening
overview: "Fix the defects a static read of the delegation, agent creation and agent removal code found on 2027-01-01: a finished child stays locked until its parent rests, a spawned agent's first task has no callback, a deleted or archived target ends its job without telling the parent, the delegation tick writes and fsyncs a journal on every transcript growth and reads transcripts synchronously, one unreadable journal file disables delegation, a stop leaves descendants of the pane alive, a delete leaves files and map entries behind, a failed launch still answers 201, agents cannot retire what they spawned, and a pane that waits for days keeps its CLI. No new dependency, no new environment variable. A memory cap and a cap on the number of agents are noted and postponed."
todos:
  - id: it-0-approvals
    content: "Approvals: the decisions in section 2 still marked default (Q1 to Q8 were decided on 2027-01-01); the two live checks (fresh-pane pin; helper processes of idle panes); no new npm dependency; branch feature/agent-lifecycle-hardening from origin/main Decisions approved by starting the run; open: the two live checks."
    status: in_progress
  - id: it-1-journal-load
    content: "A journal file that cannot be read, parsed, or that fails the version, id or shape check is quarantined and its id stays reserved; leftover .tmp files are removed at boot; one boot log line with the job count and the load time Built on feature/agent-lifecycle-hardening, 2027-01-02."
    status: completed
  - id: it-2-progress-persistence
    content: "A tick that only moved the scan position, flipped caughtUp or grew the answer is persisted at most once per 30 s; every state, outcome, match or delivery change is still persisted at once Built on feature/agent-lifecycle-hardening, 2027-01-02. Open: Vibe journal rotations are still written at once."
    status: completed
  - id: it-3-async-scan
    content: "Transcript scans use asynchronous reads, bounded by a timeout so one hung read cannot stop the tick and leaves its job's evidence unchanged; the scan I/O moves to its own module so delegation-scan.js stays under 300 code lines Built on feature/agent-lifecycle-hardening, 2027-01-02. Open: several reads that never settle can occupy the I/O threads."
    status: completed
  - id: it-4-lock-release
    content: "The busy rule: a job whose outcome is completed or failed, or that carries targetGone (set from it-5 on), no longer blocks new delegations to its target, and a gone target may also delegate; an agent owed a callback still cannot be made a target; the pending callback still goes out Built on feature/agent-lifecycle-hardening, 2027-01-02."
    status: completed
  - id: it-5-target-gone
    content: "A target that was deleted, archived or replaced marks the job targetGone whatever its outcome and ends a job without an outcome as uncertain (target-gone), from every state and path, and the parent gets its callback, attributed from the stored target identity (also for a shared Codex parent); a lost parent still ends stale Built on feature/agent-lifecycle-hardening, 2027-01-02. Open: after downtime the last look reads at most 4 MiB."
    status: completed
  - id: it-6-launch-failure
    content: "A spawn whose launch fails answers 503 launch-failed with the session id, through a narrow allow-list in the 5xx envelope; a first prompt that has to be typed goes through deliver() with an explicit readiness wait instead of a fixed 4 s sleep; POST /api/agents records spawnedBy Built on feature/agent-lifecycle-hardening, 2027-01-02. Open: a CLI that starts and exits at once still answers 201."
    status: completed
  - id: it-7-spawn-notify
    content: "POST /api/agents accepts completion:\"notify\" with a requestId: every refusal of create is checked first, the requestId is reserved before the session exists (repeats follow a state table), the agent is started without a launch prompt, and the task is sent as a delegation once the pane shows an empty prompt; a fresh Claude pane is pinned by its session id Built on feature/agent-lifecycle-hardening, 2027-01-02. Open: Claude only; not checked live."
    status: completed
  - id: it-8-stop-group
    content: "Stop escalation sends SIGKILL to the pane's launch set (group, session, descendants, and processes carrying the new AM_LAUNCH marker) that is still alive, also after the root exited; archive and delete sweep a launch whose CLI already exited by the session's lastRunIds Built on feature/agent-lifecycle-hardening, 2027-01-02. Open: a process that cleared its environment is not found; markers of other CLIs not checked live."
    status: completed
  - id: it-9-delete-cleanup
    content: "Deleting a session blocks its relaunch, waits for the exit and the last history write, then removes its terminal history file and clears the per-id entries the runner and the session runtime hold Built on feature/agent-lifecycle-hardening, 2027-01-02."
    status: completed
  - id: it-10-agent-retire
    content: "POST /api/agents/:id/archive lets an agent archive an agent it spawned (spawnedBy), when that agent rests and takes part in no non-terminal delegation or unfinished queued prompt Built on feature/agent-lifecycle-hardening, 2027-01-02."
    status: completed
  - id: it-11-idle-stop
    content: "Setting idleStop (off by default): a pane whose launch would resume its conversation, waiting longer than the chosen hours, with nothing pending and no process beyond the CLI and its helpers, is stopped and resumes on its next prompt Built on feature/agent-lifecycle-hardening, 2027-01-02. Open: a Codex draft that ends in a blank line can read as empty; not checked with real CLIs."
    status: completed
  - id: it-12-docs-verify
    content: "Workflow doc, delegation skill and its embedded text, README, ADR, release guide, full npm run verify, manual end-to-end runs Docs and release guide written; open: the manual live checks, which need a deploy."
    status: in_progress
isProject: false
---

# Agent lifecycle and delegation hardening

Plan written with the `feature-plan` skill (`:create`) on 2027-01-01. It is a
draft until a different agent runs `:check` and a human approves that review.

This repository is the Agent Manager (AM) itself: a plain Node.js ESM server in
`server/src`, tests in `server/test/*.test.mjs` (`node:test`), verify command
`npm run verify` at the root (`scripts/verify.mjs`). There is no TypeScript, no
database, no product roadmap file and no GitLab MCP, so there is no roadmap to
link and no work items to create. There is no fast and slow verify part here:
one suite is run with `node test/<name>.test.mjs` from `server/` while
iterating, and `npm run verify` before a push. Earlier plans in this area:
`docs/plans/agent_delegation_stability.plan.md` and
`docs/plans/delegation_reliability_fixes.plan.md`; their decisions stand unless
a row in section 2 says otherwise.

## 1. Context

A static read of the code on 2027-01-01 (commit `bf19ac7`) looked at delegation
between agents, agent creation and agent removal for stability, efficiency and
memory use. Nothing was run or measured. The findings this plan fixes:

| # | Finding | Evidence |
|---|---|---|
| A | A job stays active until its callback is pasted, which needs a resting parent. Until then every new delegation that touches the child is refused as `delegation-busy`, for up to 24 h | `server/src/delegations.js:76-78`, `:166` |
| B | `POST /api/agents` needs a prompt but takes no `completion:"notify"`, so the first task of a spawned agent has no callback | `server/src/index.js:1705-1769` |
| C | A deleted or archived target makes the job `stale`; no callback is sent | `server/src/delegations.js:66`, `:119`; `server/src/codex-input.js:227-230` |
| D | Each tick saves a watched job whenever its transcript grew (the offset is part of the change signature); a save is a write plus two `fsync` calls on the main thread | `server/src/delegations.js:46-54`, `:162` |
| E | Transcript scans read up to 4 MiB synchronously | `server/src/delegation-scan.js:118-133`, `:155-171`, `:244-259` |
| F | One journal file that is not valid JSON, or has a wrong version or id, throws out of the constructor and delegation is off for the instance | `server/src/delegations.js:36-40`; `server/src/index.js:600` |
| G | Stop sends `SIGHUP` to the pane's root and after 8 s `SIGKILL` to that one pid; when the root has exited the escalation does nothing, so descendants that ignored `SIGHUP` keep running | `server/src/runner.js:3967-3998` |
| H | Delete stops the pane and removes the record at once; the exit handler then flushes the terminal history again, and nothing removes that file. `pinWarnLast`, `launched` and `SessionRuntime.states` keep the id (`retryPending` is cleared by `endDeliveryRetry` in a `finally`) | `server/src/index.js:4494-4538`; `server/src/runner.js:2743-2771`; `server/src/history-store.js` (no remove function) |
| I | A quickstart launch that throws is only logged and the route answers 201. A CLI without a prompt flag gets its prompt typed after a fixed 4 s sleep; a failure there is only logged | `server/src/index.js:3875-3897` |
| J | An agent can stop a peer but cannot archive one it spawned; only the operator routes archive and delete | `server/src/index.js:1774-1782`, `:4125`, `:4494` |
| K | A pane that waits for days keeps its CLI process and its terminal (scrollback budget 64 MiB) | `server/src/runner.js:168`, `:2626` |
| L | Boot reads every journal file synchronously (up to 10 000); `.tmp` files left by a crash are never removed | `server/src/delegations.js:36-41` |

Intended outcome: delegation keeps working when a parent is busy, a target
disappears or a journal file is damaged; the tick costs little disk work; a
stop, an archive and a delete leave nothing running and nothing behind; a
caller learns at once when a spawn did not start.

### Postponed, noted only

The operator decided on 2027-01-01 to postpone these two. They are not built
here and no iteration prepares them.

1. **Memory cap (memory-aware admission).** AM has no memory limit since
   2026-12-28 (`docs/plans/subagent_memory_guard.plan.md`, "Memory limits
   removed"). The idea for later: read the container's own cgroup
   `memory.current`, `memory.max` and `memory.pressure` and refuse new spawns
   and new subagent slots above a threshold, without stopping anything.
2. **Agent cap.** Nothing limits how many agents exist or run, how deep agents
   spawn agents, or how fast (`createSession`, `server/src/index.js:3838`). The
   idea for later: a cap on running panes, a spawn depth limit and a quota per
   parent on `POST /api/agents`.

## 2. Agreed decisions

The operator accepted the default of every open question Q1 to Q8 on
2027-01-01 and decided Q9 and Q10 the same day ("Decided questions" at the end); the rows that name a question are
therefore decided. The other rows marked "default" were chosen by the author
and are accepted with it-0.

| Topic | Decision |
|---|---|
| Memory cap, agent cap | Postponed by the operator (2027-01-01), see section 1 |
| Lock release | A job stops blocking new delegations **to its target** once it has an outcome of `completed` or `failed` (decided, Q2), or once its target is gone, whatever its outcome (decided, Q10: the conversation the job ran in no longer exists, so a cleared Claude agent or a replaced agent takes new work, and may delegate, at the next tick, as it does today when the job turns `stale`). It keeps blocking while its parent is owed the callback: a job whose parent is the new target, or whose target is the new parent (unless that job carries `targetGone`), stays incompatible until the job is terminal (the `j.parentId===targetId` and `j.targetId===parentId` arms of `delegations.js:78` are kept). The 100 active-job limit keeps counting every non-terminal job (decided, Q6) |
| Target gone | Outcome `uncertain`, reason `target-gone`, confidence as the job's tier; the callback is sent, attributed from the target identity every job already stores at create time (`job.targetIdentity`, the JSON of `agentSource`: id, name, thread id, binding), never from the live target; this also covers jobs written before this plan. Only a lost or changed parent ends `stale` (default) |
| Progress persistence | At most one save per job per 30 s for a progress-only change; constant `PROGRESS_SAVE_MS`, no setting (default) |
| Quarantine | A journal file that cannot be read, parsed, or that fails the version, id or shape check is left in place, never deleted or rewritten; its id stays reserved for the life of the process and after a restart. The outbox is not the precedent for whole-file failures: its loader fails the whole load for bad JSON, version or name and quarantines only bad fields (`agent-outbox-store.js:25-27`); this plan takes its field rule (`validRow`) and applies it per file |
| Spawn with callback | `POST /api/agents` with a JSON body `{prompt, requestId, completion:"notify"}`. The `requestId` is reserved durably with the new session id and its keys before the session is created; every refusal check runs before that. The prompt does not ride the launch command; it is sent as a delegation once the pane shows an empty prompt (`promptReady`). Offered only for CLIs with a prompt detector and a transcript-tier delegation: Claude and Cursor today (Vibe has no prompt detector, `config.js`) (default) |
| Fresh-pane pin | A Claude pane started with `--session-id <sessionUuid>` (`runner.js:2361`) is pinned by that id, and the tick finds the file by that id once it appears, as it does for a fresh Cursor chat. This needs five changes, all in it-7 (F7, "Claude late pin"). Cursor keeps its existing late pin (default; the live check in it-0 confirms that the file appears under that id) |
| Launch failure status | 503 with code `launch-failed`; the session stays (stopped, never started) and the body carries its `id`, so the caller can delete it with `?ifNeverStarted=1` or retry by prompting it. This needs a narrow exception in the 5xx envelope (`api-errors.js:77-91`): an allow-list of public 5xx codes whose code and listed data keys pass through, and `id` added to the keys `apiErrorHandler` copies (decided, Q1) |
| Stop escalation | The launch set is the process group whose id is the pane root's pid, the processes in the pane's session or descended from its root, and every process of AM's user whose environment holds the launch marker `AM_LAUNCH` (a new variable beside `AM_RUN_ID`, `runner.js:2597`). At the stop the root gets `SIGHUP` as today and, after it, every other member gets `SIGTERM`. Members still alive get `SIGKILL`, each rechecked just before the signal: those in the pane's group after the escalation time (`stopEscalateMs()`, 8 s), those outside it after the detached wait, `max(stopEscalateMs(), 12 s)`; the session keeps the last launch ids, so archive and delete also reach a launch whose CLI already exited. The group alone misses an agent's tool shells, which run in their own group and session (checked live for Claude), and the background jobs of an interactive shell (`config.js:332`). Not reached: a detached process that clears or hides its environment. A per-pane cgroup is not possible in this container (`subagent_memory_guard.plan.md:278-280`) (decided, Q8) |
| Agent retire | Archive only, and only of an agent whose `spawnedBy` is the caller. Delete stays with the operator (default). The existing session archive and delete routes are not changed here (decided, Q4); an agent without `spawnedBy` cannot be archived by an agent (decided, Q7) |
| Idle stop | Setting `idleStop: {after: 'never' | '6h' | '24h' | '72h'}` in `am-config.json`, default `never`. A stop, not an archive. Only a session whose next launch would resume its own conversation, judged by the same test the launch uses; a pane whose launch has a process other than its root, the CLI and its helpers (found by the rules of F8; helpers matched by command line from a per-CLI list recorded in it-0) is kept (decided, Q3) |
| Boot load | Keep the synchronous load; log the count and the time. An asynchronous load is built only if a production boot logs more than 500 ms (default) |
| Dependencies | None new |

## 3. Security principles

- `?from=` is attribution, not authentication, as everywhere in the agent API.
  Routes that change something also require the audited origin to equal the
  sender (`req.operationOrigin?.id`, as `index.js:1621` does).
- An agent archives only what it spawned. `spawnedBy` is written by the server
  at creation and no route lets a caller set or change it.
- A process-group signal goes only to a group AM created: the id is the pid of
  a pane root AM spawned, is an integer above 1, and the group is checked alive
  first. AM never signals a pid or group it read from a request or a saved
  file; it signals only processes it found in `/proc` by the rules of F8.
- A quarantined journal file is never deleted, moved or rewritten by AM, and
  its content is never logged: the log names the file and a code only
  (`delegation-prune.js:23-26`).
- The callback for a lost target carries no text from the target. The result
  text stays untrusted data for the parent (`delegations.js:23`).
- The 5xx exception is an allow-list of codes and data keys, not a general
  pass-through: any other 5xx body is still replaced by `internal-error`.
- A spawn with a callback types nothing until the pane positively shows an
  empty prompt, never into a trust, login or update dialog, and never types the
  same task twice: the `requestId` is reserved before the session exists, and
  the existing dispatch rules apply unchanged.
- Stop sends `SIGKILL` only after rechecking that a process still belongs
  to the launch (F8 step 3: the same start time, and one rule that found it
  still holds, its `AM_LAUNCH` marker or its session; start time only for a
  member found by group or
  descent). The earlier `SIGTERM` goes only to members listed from `/proc` a
  moment before, by the same rules.
- Idle stop never stops a pane that is working, waits for an answer, runs a
  background process (found by the rules of F8: group, session, descent or
  `AM_LAUNCH`, parented or not), or takes part in an unfinished delegation or queued
  prompt.

## 4. Architecture

No new layer. `index.js` (4977 lines, see `docs/plans/file_size_debt.plan.md`)
gets wiring only; new logic goes into small modules with injected ports, as
`delegation-ports.js` does.

```
server/src/
  delegations.js            tick, create (busy rule reads the outcome), bounded scan, load via delegation-journal.js
  delegation-journal.js     NEW  load with quarantine and shape check, tmp cleanup, boot log line, save, progress throttle
  delegation-scan.js        evidence rules (consumeEvidence, decideState), unchanged behaviour
  delegation-scan-io.js     NEW  the async file reads: scanEvidence, scanCursor, scanVibe, traceCheckpoint
  vibe-conversation.js      vibeNewestJournal, vibeCheckpointTurn become async
  delegation-dispatch.js    targetGone(): outcome for a lost target, from every state and path
  delegation-ports.js       makeNotify attributes from job.targetIdentity; prepare pins a fresh Claude pane late and awaits traceCheckpoint; locate finds a Claude file by id; makeSpawnDelegation()
  codex-input.js            sendFromAgent takes a stored source (the job's targetIdentity) instead of a live lookup
  sessions.js               create() accepts a server-chosen id, so a reservation can name the session before it exists; records keep lastRunIds (set at launch, cleared by a sweep)
  delegation-spawn.js       NEW  spawn reservations: reserve, find, resume, prune (journal beside the delegations)
  api-errors.js             allow-list of public 5xx codes; `id` in the copied data keys
  api-validation.js         completion on POST /api/agents; the archive route; idleStop in /api/config
  proc-launch.js            NEW  launchProcesses({runIds, rootPid, rootStart}), filtered by sweepExclude from config.js; sweepLaunches in runner.js: the launch set (group, session, descent, AM_LAUNCH), with start time and cmdline; recheck before a signal
  codex-create.js           shared Codex creation records spawnedBy
  runner.js                 escalateStop() signals the launch set; sets AM_LAUNCH and lastRunIds at launch; archive and delete sweep without a host; forget(id); deleting flag refuses relaunch; resumeDecision(session) extracted from the launch
  config.js                 idleHelpers: per-CLI helper command-line patterns (Vibe starts with its private vibe-app-server), more recorded from idle panes in it-0
  web/src/App.tsx           keeps the ids of sessions being deleted (deleteSession, it-9); quick start reuses the session of a launch-failed answer (it-6)
  web/src/apiResponse.ts    copies `id` from an error answer (it-6; today only listed fields are copied, :32-36)
  web/src/components/Sidebar.tsx  shows "Deleting…" and disables Delete and Restore for those ids (the Delete button, :722-723)
  history-store.js          removeTerminalHistory(directory, id); pending checkpoint writes kept per session id until settled
  session-runtime.js        forget(id)
  agent-retire.js           NEW  pure decision: may this caller archive this agent
  idle-stop.js              NEW  pure decision plus one timer, ports injected
```

`delegations.js` keeps its public surface (`delegation-module-size.test.mjs`,
REQ-19 of the stability plan): every `server/src/delegation*.js` stays under
300 code lines. `delegation-scan.js` is close to that limit (291 lines in
total; the test counts code lines only, so the margin is somewhat larger), and
it-3 moves the I/O out before anything is added.

Extension point: `idle-stop.js` and `agent-retire.js` take a `blocked(session)`
port. The postponed memory cap and agent cap can later add their own admission
port beside them without touching the delegation modules.

## 5. Data model

Files only.

| Store | Change |
|---|---|
| `DATA_DIR/delegations/<id>.json` | The callback source is the existing `targetIdentity`, so jobs written before this plan are covered. A lost target sets `evidence.outcome='uncertain'`, `evidence.reason='target-gone'`. The journal may be up to 30 s behind memory for the scan position, `evidence.caughtUp` and the answer text; a restart then reads the transcript again from the saved position with the saved evidence, which gives the same result because both are saved in one write |
| `DATA_DIR/delegations/*.tmp` | Removed at boot when older than 60 s |
| `DATA_DIR/delegations/<id>.json`, lost target | New optional `targetGone: true`, set and saved by the tick that finds the target's identity gone (F5), whatever the outcome; it releases the lock (F4). An old job has none |
| `DATA_DIR/delegations/<id>.json`, spawned jobs | New optional `spawned: true`, written at create for a job made by a spawn (F7 step 6); an old job has none and is treated as not spawned |
| `DATA_DIR/delegations/spawn/<requestId>.json` | NEW. A spawn reservation: `{version:1, id, parentId, key, textKey, sessionId, state:'creating'|'created'|'delegated'|'failed', error, createdAt, updatedAt}` (`key` covers the text and the creation options; `textKey` is the key `create` computes for the job, which covers parent, target and text, `delegations.js:69-72`, F7 steps 2 and 3). Written with `fsync` before the session is created; the session id is chosen here and passed to `sessions.create`. The prune pass walks this folder too and removes a reservation 30 days after its `updatedAt`, with or without a job |
| `sessions.json` record | New optional `spawnedBy: <session id>`, set by `POST /api/agents` only. Old records have none and cannot be retired by an agent. New optional `lastRunIds: string[]`, appended at each launch and cleared by a sweep; above 20 ids a launch drops those no live process carries (F8); old records have none, and their earlier launches are not swept |
| `am-config.json` | New optional `idleStop: {after}`; missing or invalid reads as `never` |
| `STATE_DIR/terminal-history/<id>` | Removed on delete |

## 6. Key flows

**F1 - journal load.** For each `<uuid>.json`: read and parse. A file that
cannot be read (`EIO`, `EACCES`, any read error), is not JSON, has
`version !== 1`, an id that is not a uuid or does not match its name, or fails
the shape check: log one line with the file name and a code, add the name's
uuid to `quarantined`, continue. The shape check is the one the outbox applies
to a row (`validRow`): `parentId`, `targetId`, `key`, `callbackId` are
strings, `state` is a known state, `evidence` is an object, `createdAt` and
`expiresAt` are numbers. `claims(id)` answers true for a quarantined id, and
`create` with that `requestId` is refused with `delegation-conflict`. A
directory that cannot be listed still throws (delegation off, as today). After
the loop: remove `*.tmp` older than 60 s, then log
`[delegations] loaded <n> jobs (<q> quarantined) in <ms> ms`.

**F2 - progress persistence.** `save(j)` computes two signatures: the full one
(as today) and a stable one that leaves out the scan position
(`cursor.offset`, `vibe.offset`; `dev`, `ino`, `file` stay in),
`evidence.answer` and `evidence.caughtUp`. Stable signature changed: write now.
Only the full one changed: write when the last write of this job is 30 s or
more old, else keep the change in memory. A job that turns terminal, gets an
outcome, or starts a callback attempt always changes the stable signature, so
it is written at once with the newest position and answer.

**F3 - async scan.** `scanEvidence`, `scanCursor`, `scanVibeJournal` and
`traceCheckpoint` use `fs.promises` file handles with the same flags
(`O_RDONLY|O_NOFOLLOW`) and the same checks; so do the Vibe helpers they call
(`vibeNewestJournal`, `vibeCheckpointTurn`, `vibe-conversation.js:54-107`).
Every caller awaits: the tick already awaits the scan, and `prepare` awaits
`traceCheckpoint` (`delegation-ports.js:36`). Each scan is bounded by the same
`portTimeoutMs` the tick's other reads use (`bounded`, `delegations.js:68`):
a read that does not settle in time leaves the job's evidence unchanged (it is
not `scanFailed`, which sets a final `uncertain`, `delegations.js:204-207`),
and the tick moves on to the next job. The pending read is kept per job
(`scanPending`); while it is pending no second read starts for that job, and
the next pass awaits the same read again, bounded the same way. A read that
never settles leaves the job to its normal expiry (`expiresAt`, 24 h), which
then ends it as today; while a read is pending the 5-minute match deadline
(`delegations.js:152`, `delegation-dispatch.js:63-68`) is not applied to that
job, so a slow read does not end an unmatched job as `turn-not-matched`. The read's result is applied only when it settles for
the pass that awaits it and the job is still not terminal and has no outcome
(the check `delegations.js:151` already makes after awaits); a result that
settles after a cancel or expiry writes nothing.

**F4 - lock release.** In `create`, the busy rule becomes:
`active.some(j => (j.targetId===targetId && !released(j)) || (j.targetId===parentId && !j.targetGone) || j.parentId===targetId)`,
where `released(j)` is true when `j.evidence.outcome` is `completed` or
`failed`, or when `j.targetGone` is set. `targetGone` is a saved field of the
job (section 5) that F5 sets at the tick that finds the target's identity
gone while the parent's still holds, whatever the job's outcome is at that
moment: none (it then becomes `uncertain`/`target-gone`), `blocked`, or
`uncertain` for another reason. The conversation that job ran in is gone, so
a Claude agent cleared with `/clear`, or an agent that was replaced, takes
new work and may itself delegate or spawn with a callback at the next tick
(a job whose callback is being delivered at that moment, state `notifying`,
is skipped by the tick before the identity check, `delegations.js:118-119`,
so it releases when that delivery ends),
as today (today the job turns `stale`, a final state, whatever its outcome,
`delegations.js:119`), while its old parent still waits for the callback
with the recorded outcome. A `/clear` in a Cursor or Vibe target does not
change the identity (`delegation-identity.js:6`); its job ends
`target-chat-changed`, which keeps the lock as today (Q2). With a live
target, `blocked` and every `uncertain` outcome keep the lock (Q2). So a finished child may take new work from any parent, but an agent
that is owed a callback cannot be made the target of a new job, and a busy
child still cannot delegate (chained delegation stays refused, section 11).
`hasActive(parentId,targetId)` keeps its meaning (any non-terminal job)
because the input-line route uses it. A second job for the same target can now
be dispatched while the first waits for its callback; each job has its own
`callbackId` and receipt, so both callbacks go out, one per tick pass, when
the parent rests.

**F5 - target gone.** The tick splits `valid(j)` into `parentValid(j)` and
`targetValid(j)`. Parent not valid: `stale`, as today. Target not valid and
parent valid, job has no outcome: `targetGone(d, j)`. It first runs one last
bounded scan when the job has a pinned file (`watching`, `dispatching` or
`dispatch-uncertain`) (an answer written just
before the target went away still counts); if that gives no outcome it sets
`setOutcome(d,j,'uncertain','target-gone')`. It then drops `dispatchPayload`,
sets the state to `watching` when it was `dispatch-pending` or `dispatching`
(a non-terminal state the callback path accepts), saves, and continues to the
callback path. Every other way a lost target ends a job today goes through
one decision instead of `stale`: the re-dispatch check
(`delegation-dispatch.js:133`), a dispatch error answered with
`delegation-stale` (`:25`, `:112`), the re-pin (`:156`) and the state tier
(`:82`). `delegation-stale` is thrown when either identity changed
(`index.js:593`), so the decision rechecks both: parent not valid, `stale`;
parent valid and target not valid, `targetGone`; both valid (the change was
transient), by path: a dispatch error with `delegation-stale` and no typing
(`error.typed!==true`, `delegation-dispatch.js:25`) is classified `retry`,
so the job goes back to `dispatch-pending` with its payload and a backoff, as
the existing retry branch does (`:112-113`), and `save` keeps the payload
there (`delegations.js:45`); a re-pin of a `dispatch-pending` job keeps that
state and its payload and is tried again on the next pass; a state-tier
`unknown` (`:82`) with both identities valid keeps the job `watching`, and
its expiry bounds the wait. A job in `notifying` is left to its call. A job that already has an
outcome keeps it when its target disappears, and so does one whose last scan
finds an outcome; in every case where the target is gone and the parent is
valid the tick sets `targetGone: true` on the job and saves it, which
releases the lock (F4). The callback path and `paste`
check `parentValid` only, and `makeNotify` attributes the callback from
`job.targetIdentity` (data model), so no live lookup of the target can throw
(`codex-input.js:227-230`). For a shared Codex parent, `sendFromAgent`
(`codex-input.js:236-244`) gets an option `source`, the stored object: it is
used for the name and the AM source line, the receipt stamp is its JSON (the
same shape `agentSource` returns, so the receipt comparison is unchanged), and
`verifySource` checks the target thread and the store but no longer looks the
sender up again when a stored source is given. A receipt written by the old
code for a callback retried after the upgrade may not match the new stamp
(`codex-request-conflict`); the callback then ends `notification-uncertain`,
as any conflicting receipt does today. `GET /api/delegations/:id` and cancel answer for such a
job instead of `delegation-stale` (they check the parent only), and so does
a repeated `create` with the same `requestId` and text (`delegations.js:74`).
A Claude target after `/clear` also changes from `stale` to `target-gone`: its
new conversation id is a changed identity; so does a fresh Claude launch that
fell back to plain `exec claude` (`runner.js:2361`), whose conversation id is
not the pinned one.

**F6 - launch failure.** `createSession` returns `{session, launchError}` when
`ensureRunning` throws; its other callers (the cron runner, `index.js:3989`,
and `adoptClaudeSession`, `:3910`) log `launchError` as they log the throw
today, so their behaviour does not change. `POST /api/agents` and
`POST /api/sessions` answer 503 `launch-failed` with `{id, error}`, and the
prompt stored for the launch (`pendingPrompt`, `index.js:3881`, cleared today
only after a successful launch, `runner.js:2780-2782`) is cleared, so a
caller that spawns a replacement and a later open of the failed session do
not run the task twice; a retry sends the prompt again. For a CLI
without `withPrompt`, `ensureRunning` is called synchronously too, so a launch
that throws answers 503 the same way; only the typing of the first prompt is
detached: it goes through `deliver(session,{text},from,{afterStart:true})`.
`deliverInner` waits for readiness only when it started the pane itself
(`const started = runId ? false : ensureRunning(session); if (started) {`),
and `ensureRunning` answers false for a pane that already runs
(`runner.js:2541-2542`); the new `afterStart` option makes it run that same
wait (`promptReady` where the CLI has a detector, else `waitForInputReady`),
then type, retry on its schedule and mark `deliveryError` when it finally
fails. `test/visibility-lock.test.mjs` (a quickstart prompt still waiting at a
lock is dropped) keeps passing. The 5xx envelope lets `launch-failed` through with its `id` (section 2).
Limit: a CLI command that starts and exits at once does not throw (a
`bash -lc` wrapper), so it still answers 201; the pane then shows as stopped.

**F7 - spawn with a callback.** `POST /api/agents?cli=...&from=...` with
`{prompt, requestId, completion:"notify"}`:
1. Validate as today, plus: `requestId` is a uuid; the origin equals the
   sender; the CLI has a prompt detector (`hasPromptDetector`) and is a
   transcript-tier target, which today means Claude or Cursor (else 400
   `completion-unsupported-cli`); shared Codex creation (`codexCreation`)
   refuses the option with 400 `invalid-launch-option`; the delegation store
   is up (503 `delegation-unavailable`). The checks `createSession` makes before it
   stores a session (`assertCreatable`, `checkLaunchChoice` for model and
   effort, the folder rules, a taken remote name, `index.js:3840-3861`) are
   extracted as `checkCreation(options)` and run here too, before the
   reservation exists; `createSession` keeps calling the same function. A
   request refused for its model or folder therefore reserves nothing, and a
   corrected request may reuse the `requestId`.
2. Look up the reservation for `requestId` (`delegation-spawn.js`). Same
   parent and same `key`: act on it as the table below says. Different
   work: 409 `delegation-conflict`. The `key` of a spawn is the hash of the
   text together with the normalized creation options the route accepts (CLI,
   folder, name, model and every other launch option, in a fixed order), so a
   repeat that asks for another CLI, folder or model is different work and
   never gets the first session back. The job created in step 6 keeps the
   key `create` computes today (parent, target and text, `delegations.js:72`); the reservation holds both:
   the job key as `textKey`, computed with the reserved session id as the
   target.
3. Run `delegations.precheck(parentId, {requestId, text}, {ownReservation})`.
   It holds every refusal of `create` that does not depend on the target, and
   `create` calls it too, so the two cannot drift: the input rules (uuid, text
   of at most 40000 characters, `delegations.js:70`); a writable store; the
   parent's identity (`delegations.js:85`) and capability: a parent that
   cannot receive a callback (not promptable, remote, or a shared Codex parent
   without a `context`, `delegation-ports.js:18-26`) is refused with
   `delegation-unsupported`; the id claim (existing jobs, the creating slots,
   the outbox, quarantined ids, reservations; `create` answers its own
   existing job before it gets here, and on a spawn a job with the id whose
   target is not the reserved session is a `delegation-conflict`); the 100-job limit; and the parent arm of
   the busy rule: a caller that is itself the target of a non-terminal job
   without `targetGone` (F4), or
   of a job being created, is refused with `delegation-busy`
   (`delegations.js:75`, `:78`). A refusal answers its code and creates
   nothing. Order inside `create`: an existing job with the same `requestId`
   is answered first, as today (`delegations.js:73-74`); then `precheck` runs,
   and the reservation the spawn owns (same id, same parent, the reserved
   session as the target, and the same `create` key `textKey` the
   reservation also stores, which covers parent, target and text but no
   creation options, `delegations.js:69-72`)
   is exempt from the id claim (`ownReservation`), so the spawn's own
   reservation never reads as a conflict.
4. Choose the session id (the format `sessions.create` uses), write the
   reservation (`state:'creating'`, that id, the `key` and the `textKey`) with `fsync`,
   create the session with that id, no prompt and `spawnedBy`, then write the
   reservation `created`. Start it (`ensureRunning`); a throw is the launch
   failure of F6: reservation `failed` with the error code, 503
   `launch-failed` with the `id`.
5. Wait until the pane positively shows an empty prompt (`promptReady`,
   `runner.js:3852`), bounded by `INPUT_READY_TIMEOUT_MS`. A quiet screen alone
   is not enough: a fresh pane can show a trust, login or update dialog.
6. `delegations.create(parent, new, {requestId, text})`, then reservation
   `delegated`. `create` runs `precheck` again: nothing is held during the
   wait, so `delegation-busy` and `delegation-limit` can also occur here. The
   normal prepare, dispatch and scan rules apply; for Claude see "Claude late
   pin" below. A job created by a spawn is marked `spawned: true`, a saved
   field of the journal (section 5), so the rule holds after a restart; if `prepare`
   found the pane busy and queued it, its re-dispatch waits for `promptReady`,
   not only for a resting state (`delegation-dispatch.js:132`); when the
   target is stopped at that moment (after a restart or a stop), the
   re-dispatch starts it first (`ensureRunning`), as a dispatch to a stopped
   target does today, and then waits for `promptReady` on a later pass. Each
   such start counts as a dispatch attempt with the existing backoff
   (`MAX_DISPATCH_ATTEMPTS`, `backoffMs`), so a target that exits at once is
   not started on every tick.
7. Answer 201 with the session fields, `completionSubscribed:true` and
   `delegation`.

A repeat of the same request (same parent, same text and creation options). The job is looked up
first: a job with the `requestId` whose target is the reserved session answers 201 with the session fields and the
job as it is now (`delegations.get`), whatever the reservation says (this also
covers a crash between the job and the `delegated` write, which is then
written). Without a job, by reservation state and what became of the session:

| Reservation | Session | Answer and next step |
|---|---|---|
| `creating` | no record (crash between the reservation and the session) | create it with the reserved id, then steps 4 to 7 |
| `creating` | exists (crash after the session was stored, before `created`) | write `created`, then as `created` below |
| `created` | no record (deleted by the operator) | 409 `spawn-session-gone` with the `id`; reservation `failed` |
| `created` | archived | 409 `spawn-session-gone` with the `id`; reservation `failed` |
| `created` | exists, not running (restart, stop) | `ensureRunning` (a throw: `failed`, 503 `launch-failed`), then steps 5 to 7 |
| `created` | running | steps 5 to 7 |
| `delegated` | any (the job was pruned) | 201 with the session fields, or without them when the session is gone, and `delegation` from the reservation (`id`, state `unknown`) |
| `failed` | any | 409 `spawn-failed` with the `id` and the recorded code; a new task needs a new `requestId` |

Failure at step 5 or 6 answers the error's own status and code with the
session `id` (the codes that can occur there, `input-not-ready`,
`delegation-busy`, `delegation-limit` and `prepare-timeout`, are 409 or on the
5xx allow-list), and the reservation stays `created`, so a repeat resumes by
the table. A reservation file that cannot be read or parsed is quarantined as
a journal file is (F1), and its `requestId` stays claimed.

**Claude late pin (part of F7).** Five places change, each tested through the
real scan:
- `prepare` (`delegation-ports.js:33`): a Claude target with no trace file and
  a `sessionUuid` no longer throws `delegation-trace`; it returns
  `cursor:{file:null, chat:sessionUuid, offset:0}`. The pin stores the uuid
  as `chat`, because the tick's checks compare against `c.chat`.
- The tick (`delegations.js:127-128`): the branch that picks `c` also takes a
  Claude job with `j.cursor?.chat`, so the wait-for-file branch runs for it
  with the same match deadline and calls `locate(j.cli, c.chat)` with the uuid.
- `moved()` (`delegations.js:130`): for a Claude pane `cursorChat` returns the
  session's `sessionUuid` (`index.js:565`, `runner.js:2166`), which equals
  `c.chat`, so the pin is not read as moved; a `/clear` changes that uuid and
  the identity check before it ends the job `target-gone` (F5). The marker
  search `findTurn` (`delegations.js:142-147`) stays Cursor-only: it is
  skipped for Claude.
- `locate` (`index.js:563`, today Vibe or Cursor only): for Claude it finds the
  file by id the way `traceLocation` does, across the project folders, since
  the folder is not known in advance.
- The scan (`delegation-scan.js:250`): a file pinned late has no `dev` and
  `ino` yet; on first sight they are taken from `fstat` and saved, with offset
  0, so the check `s.dev!==c.dev || s.ino!==c.ino` holds from then on.
Tests use a `cursorChat` port that returns the uuid, as the real one does (the
default test port returns null and would hide a wrong `moved()`).
A Claude launch that falls back to plain `exec claude` writes under another
id; the job then ends `target-gone` (F5).

**F8 - stop.** The processes of a pane are those of its launch. Each launch
gets a lifetime marker `AM_LAUNCH=<runId>` in the pane's environment, beside
`AM_RUN_ID` (`runner.js:2597`). It is a separate variable because `AM_RUN_ID`
is an attribution marker that AM's own OpenCode plugin blanks for tool shells
on purpose (`scripts/am-opencode-repin.js:132-134`); no AM code blanks or
reads `AM_LAUNCH` for attribution, and it-0 checks that no CLI plugin does.
The launch's processes are found three ways, as one set:
- the process group whose id is the pane root's pid;
- the processes in the pane's session (field 6 of `/proc/<pid>/stat` equals
  the root's pid) or descended from the root (by `procPpid`); the live Vibe
  app servers, whose rewritten process title hides their environment, share
  the pane's session;
- every process of AM's user whose `/proc/<pid>/environ` holds
  `AM_LAUNCH=<runId>`; this reaches what the first two miss: a Claude agent's
  tool shell runs in its own group and session, and a `nohup` job it leaves
  has parent 1 (live check, review round 3).
The runner appends the launch's `runId` to the session record's `lastRunIds`
when it launches, so the set can be found
without a host: after the CLI exited on its own (`/exit`, a crash) and after
an AM restart in a container that stayed up. An id leaves the list only
through a sweep (step 4) or, when the list holds more than 20 ids at a launch,
through one `launchProcesses` pass that drops the ids no live process carries;
an id that a live process still carries is never dropped, so the list is
bounded by the launches that left something running. The field is internal:
every answer that returns a session record leaves it out (they copy the
record today: listing, create, archive and pin, for example `index.js:3728`,
`:3941`, `:4138`, `:4166`).

A sweep (`sweepLaunches(session, ids, root)`) works on a copy of ids taken
when it is called, never on the record's list at signal time:
1. At the call, before any signal, list the set: for each id in the copy,
   the processes carrying `AM_LAUNCH=<id>`; and, when a root is given (a
   running pane), the root's group, its session (field 6 of
   `/proc/<pid>/stat`) and its descendants (by `procPpid`), listed while the
   root is still alive. Each member is kept with its pid, its start time and
   the rule that found it (`launchProcesses` in a new `proc-launch.js`, beside
   `proc-util.js`: one pass over `/proc`, own user only, unreadable entries
   skipped). Members whose command line matches `sweepExclude` in `config.js`
   (empty by default; a shared daemon found in it-0 goes here) are dropped,
   and so are their descendants (by `procPpid`), which may carry the marker
   of the pane that started the daemon while they serve other panes. When
   an excluded process, or the AM server or one of its ancestors (below), is
   in the pane's group, the group `SIGKILL` of step 3
   is skipped and the group's other members are signalled one by one. The AM
   server's own process and its ancestors (`process.pid` and its parent
   chain) are always dropped too, whatever rule found them: only those
   processes themselves, never their descendants (every pane descends from
   the AM server), so an
   AM server that was started by hand from one of its own panes never
   signals itself when that pane is stopped.
2. With a root: the root gets the `SIGHUP` of the stop first, as today
   (`host.pty.kill` signals the root only), and only then the members get
   their signal, so the `bash` root of a first Claude launch
   (`runner.js:2361`) is already ending and does not start its fallback
   command when its child exits. Then, and at once in a sweep without a
   root, send `SIGTERM` to every listed member other than the root (group
   members usually get a `SIGHUP` from the kernel when the root exits, but
   not when the root ignores it), so a detached database or server and a
   group member of a root that ignores `SIGHUP` can close cleanly.
3. After `stopEscalateMs()`, and for members outside the pane's group after
   the detached wait, `max(stopEscalateMs(), detachedFloorMs)` (the Vibe app
   server allows itself 10 s to shut down, `TERMINATION_DEADLINE_S` in its
   `_termination.py`). `detachedFloorMs` is an option of `sweepLaunches`,
   12 000 by default (the constant `DETACHED_KILL_FLOOR_MS`); the runner
   passes no other value and there is no setting or environment variable for
   it, so only a test that calls the sweep directly shortens it. A sweep
   without a root has no group, so every member of it waits the detached
   wait. Between the signals the sweep checks every 100 ms whether a listed
   member or the group is still alive (by `/proc/<pid>/stat` state, so a
   zombie counts as gone). At each kill time (the escalation time for the
   group, the detached wait for the others): list again by the same rules (the session rule
   still works after the root exited, because Linux does not reuse a pid
   while it is still a session id), take the union with the first list, and
   for each member recheck its start time, plus one of the rules that found
   it: its marker, or its session; one rule that still holds is enough, so a
   member found by marker and by session that left the session after its
   `SIGTERM` is still killed by its marker (a member found by descent or by
   group only needs the start time); send `SIGKILL` to `-pgid` when the
   group is alive (`processGroupAlive`, `runner.js:4068`) and to each member
   that passed the recheck. A reused pid is never signalled. The sweep's
   promise settles at once when the first listing is empty and the group is
   not alive (the usual case for an archived session). Otherwise, when a
   100 ms check finds no listed member and no group alive, the sweep lists
   again by all the rules of step 1 before it finishes: an empty list and no
   group finish it; new processes (for example one a shutdown handler
   started) join the set, get their `SIGTERM` and the sweep goes on to its
   kill times. After the last kill time's listing and `SIGKILL` it finishes.
   It never finishes on the liveness check alone, so step 4 never removes an
   id while a process of it may still run. Each session keeps its pending sweeps
   (`pendingSweeps(id)`), so a later caller can await all of them.
4. Remove exactly the swept ids from the record's `lastRunIds`, leaving any id
   added since the call (a restart's new launch) in place.

Callers: `stop(id)` with a host sweeps the copy of `lastRunIds` (the current
launch and any earlier ones still recorded) with the root; archive and delete
of a session with no host sweep the copy without a root; F9 takes that copy
before the record is removed. `restart()` calls `stop()`
(`runner.js:3943-3947`) and then launches: the new launch's id is added after
the copy was taken, so the sweep neither kills the new pane nor drops its id.
A relaunch itself sweeps nothing (leftovers of the launch before it may be a
server the operator wants); the next stop of the running pane, or the next
archive or delete, ends them.

Limits, stated in section 11: a process that clears its environment and left
the pane's session (`env -i setsid ...`), a detached process whose rewritten
title hides its environment and that left the session, and, for a session
with no host (archive, delete after the CLI exited), any process without a
readable marker, since no root is left for the session rule, and processes started
by another service (a shared Codex app server's tools run under that server,
not the pane). A stop ends every process of the launch, detached background
work included (decided, Q8).

**F9 - delete.** In this order:
1. Mark the session `deleting` in the runner. While the mark is set,
   `ensureRunning` refuses to launch it (409 `session-deleting`), so a viewer
   or a prompt cannot relaunch the pane during the wait; the restore route
   (`POST /api/sessions/:id/unarchive`, `index.js:4195-4200`), a rename and a
   pin answer the same 409, so a session is never restored and then deleted.
   A repeated spawn whose reserved session is being deleted follows the
   repeat rule of F7 in its order: a job with the `requestId` is answered
   first (201 with the job as it is; the job then ends `target-gone`), and
   only without a job does the mark answer 409 `spawn-session-gone` with the
   `id` (its record is about to go).
2. `stop(s.id)`.
3. Await the host's `exitPromise` when there is a host, bounded by
   `stopEscalateMs() + 1000`, then the history write still in flight for that
   session id. The exit handler removes the host from `hosts`
   (`runner.js:2753`) and then calls `flush()` (`:2767`) without awaiting it,
   so after an archive the host is gone while its last write may still run,
   and its write-then-rename would bring the file back after a removal. The
   history store therefore keeps each checkpoint's pending write per session
   id until it settles (`settled()`, `history-store.js:95`), and the delete
   awaits that, with or without a host. The delete also awaits every pending
   sweep of the session (`pendingSweeps(id)`, so one started by an earlier
   archive is included) and its own, before the record is removed, so the
   record and its `lastRunIds` exist for as long as a member may still need
   its `SIGKILL`. Today a delete answers at once (`index.js:4525-4537`); with
   this plan it answers at once when nothing is left running, as soon as the
   last process ended, at about 8 s when a group member ignores its signals,
   and at about 12 s when a detached member ignores `SIGTERM` (section 8). If
   AM exits during that wait the record is still there with its ids, and the
   next archive or delete sweeps again.
4. `removeTerminalHistory`, `runner.forget(id)` (clears `launched`,
   `pinWarnLast`) and `sessionRuntime.forget(id)`, then the rest of the route
   as today (`store.remove`).
5. Clear the `deleting` mark, in a `finally`, so a `stop()` that throws (409
   for a shared Codex session, `runner.js:3968`) or a failed removal does not
   leave the session unlaunchable until a restart.
A pane that did not exit in time: the record is removed anyway (as today), after the sweep's promise settled, and
the `finally` clears the mark; a relaunch is then impossible anyway because
the record is gone, and the exit handler, when it runs, removes the history
file once more after its own flush settles.

**F10 - agent retire.** `POST /api/agents/:id/archive?from=<caller>`: the
origin equals the sender; the target exists; `target.spawnedBy === caller.id`;
the target is not working and has no open input request; no non-terminal job
(with or without an outcome) has it as parent or target, so no callback owed
to it or from it is lost; no outbox row in `pending` or `sending` has it as
sender or target; the delegation store and the outbox are both available (else
503 `delegation-unavailable` / `outbox-unavailable`, allowed through the 5xx
envelope). Then the same action as the operator's archive route
(`index.js:4125-4138`): stop, except for a shared Codex session, which that
route archives without a stop because `stop()` refuses it
(`runner.js:3968`); then set `archivedAt`. Refusals are 409 with a code:
`not-spawned-by-caller`, `agent-busy`, `delegation-active`, and
`agent-pinned` for a session the operator pinned or a session in a pinned
group (a grouped session cannot hold its own pin, `index.js:4163`, and a
spawned agent joins its caller's group) (decided, Q5). `spawnedBy` is recorded
by every creation path of `POST /api/agents` except adopt, `codexCreation`
included, so a shared Codex child can be retired; an adopted conversation was
not spawned by the caller and cannot be archived by it.

**F11 - idle stop.** One timer, every 5 minutes, when `idleStop.after` is not
`never`. A pane is stopped when all hold: it runs; its next launch would
resume its own conversation, judged by `resumeDecision(session)`, the test
extracted from the launch code so both use one rule (Claude: its transcript
exists for `sessionUuid`; Codex: `codexSessionId && codexRollout` and the rollout file exists, as the
launch tests (`runner.js:2424-2425`); Cursor: its
pinned chat, and the chat AM reads for the pane is that pinned chat (a pane
whose current chat AM cannot read, `cursor-conversation.js:28-34`, answers
no); Vibe: its session folder exists; every other CLI, `shell`,
`files`, `trace`, remote and shared Codex: no); its
state is `waiting` and its screen has not changed for the chosen time
(`agentInfo().age`); no input request is open; neither the session nor its
group is pinned; no viewer is attached (`host.subs` is empty); it is parent or
target of no non-terminal delegation and sender or target of no `pending` or
`sending` outbox row; its spawn guard counts no live subagent; and its
launch's processes, read at the moment of the stop with the same finder as F8
(`launchProcesses` with every id in `lastRunIds`, the ids the stop would
sweep, and the live root's pid and start time, so a detached job with parent
1, a job left by an earlier launch and a session member with a hidden
environment are all included), are
only the pane root (left out by pid, whatever its name: a first Claude launch
keeps `bash` as the root, `runner.js:2361`), the CLI's own process, and
helpers matched by full command line (`/proc/<pid>/cmdline`) against
`idleHelpers` in `config.js` (Vibe's default entry is its private
`vibe-app-server`, seen under every Vibe pane in the live checks), recorded as command-line patterns from idle
panes in it-0 (an MCP server and a dev server both run as `node`, so the name
is not enough). The last rule keeps a pane that waits on a silent build, a
`sleep` or serves a background process, whether or not it uses CPU; CPU time
is not used, because a live sample showed resting CLIs using CPU all the
time. There is one idle
window: the chosen time, measured by `agentInfo().age`. The
stop is the normal `stop(id)`; one log line names the session and the idle
time. The next prompt or a viewer starts it again, as for any stopped session.

## 7. Configuration

No new environment variable. `AM_STOP_ESCALATE_MS` and
`AM_INPUT_READY_TIMEOUT_MS` keep their meaning.

| Setting | Where | Default | Secret |
|---|---|---|---|
| `idleStop.after` | `am-config.json`, `GET`/`PUT /api/config`, Settings page | `never` | no |

## 8. HTTP API

| Route | Change |
|---|---|
| `POST /api/agents` | Accepts `completion:"notify"` and `requestId` in a JSON body (F7); an adopt request with `completion` is refused with 400 `invalid-launch-option` before the adopt branch returns (`index.js:1709-1712`); 201 adds `completionSubscribed` and `delegation`; 400 `completion-unsupported-cli` for a CLI without a prompt detector or transcript tier. 503 `launch-failed` with `id` when the launch throws (F6). Records `spawnedBy`, except on an adopt |
| `POST /api/sessions` | 503 `launch-failed` with `id` when the launch throws. The web quick start keeps that `id` in its inline recovery state and a retry sends the prompt to that session (the branch it already has for a session created before an upload, `web/src/App.tsx:1111`) instead of creating another. This needs `id` among the fields `web/src/apiResponse.ts:32-36` copies from an error answer, and the quick start without files in `web/src/components/Sidebar.tsx:502-507` handing that `id` back to its retry |
| `POST /api/agents/:id/archive` | New, F10. Audited like the other agent POST routes |
| `DELETE /api/sessions/:id` | Same answers as today, but it returns only when the session's sweeps settled (F9): at once with nothing left running, up to about 12 s when a detached process ignores `SIGTERM`. A second delete of the same session during that wait is refused with 409 `session-deleting`, and so are a restore (`POST /api/sessions/:id/unarchive`), a rename and a pin of it. The web page shows the session as "Deleting…" with its Delete and Restore controls disabled until the answer arrives (`web/src/App.tsx:1217-1219`, `web/src/components/Sidebar.tsx:722-723`) |
| `GET /api/delegations/:id`, `POST .../cancel` | Answer for a job whose target is gone; still 409 `delegation-stale` when the parent changed |
| `GET`/`PUT /api/config` | Carries `idleStop` |
| Every route | The 5xx envelope lets an allow-listed code through with its listed data keys: `launch-failed` (`id`), `prepare-timeout` (`id` on a spawn), `delegation-unavailable`, `outbox-unavailable`. These two are already documented to callers but reach them as `internal-error` today |

`server/src/api-validation.js` changes with the routes: `completion` is
allowed on `POST /api/agents` (today only on `/api/agents/:id/prompt`,
`api-validation.js:123`), the archive route gets its entry, and
`/api/config` accepts `idleStop`.

Compatibility: a caller that read 201 from a spawn as "started" now gets 503
when the launch failed; that is the intended change. A parent that polled a
job into `stale` after its target was deleted now sees `uncertain`
(`target-gone`) and gets a callback; such a job stays non-terminal until that
callback is delivered (it counts toward the 100-job limit and `hasActive`
until then), but it does not block new delegations to the agent, or by it (F4).
Everything else is additive. All routes
stay behind the privacy lock and the request policy, unchanged.

## 9. Iterations

Each iteration is one reviewable change with its own approval: tests first
(they fail), then the code, then `node test/<suite>.test.mjs` from `server/`
and `node test/delegation-module-size.test.mjs`; `npm run verify` before a
push. Time is injected (`now`, `clock`) in every unit test. The tests that
wait on a real clock, each for a time the test sets: the process test of
it-8, 200 ms (the escalation) and 300 ms (the detached wait); the it-3 tests
of a read that does not settle, a short `portTimeoutMs` (the existing
constructor option); the it-6 and it-7 tests of a pane that never becomes
ready, or becomes ready late, short values of the existing options
`AM_INPUT_READY_TIMEOUT_MS`, `AM_INPUT_READY_QUIET_MS` (the quiet time a
ready pane needs first, `runner.js:115`) and `AM_PROMPT_RETRY_SCHEDULE_MS`
(the delivery's retries, 96 s in total by default, `runner.js:134-135`). The it-9
delete tests go through the real server with an injected sweep, so they wait
on no real kill time.

**it-0 approvals.** The operator accepts or changes the rows of section 2 that are still
marked "default" (Q1 to Q10 are decided). Two live checks, no code change (the second sets `AM_LAUNCH`
by hand in the pane's launch environment). A first run on 2027-01-01 covered
Claude and Vibe ("Live checks run" at the end); what it left open is named
there and is what it-0 still has to do:
1. Start a fresh Claude pane with no prompt, type one message, and confirm its
   transcript appears under its `sessionUuid` (section 2, "Fresh-pane pin";
   passed for Claude on 2027-01-01);
   confirm the same late pin for a fresh Cursor pane as today. it-7 offers
   the option for a CLI only after its check passed.
2. With `AM_LAUNCH` set by hand, list the launch set (F8) of idle
   Claude, Codex, Cursor, Vibe and OpenCode panes (with and without MCP
   servers), confirm that each CLI's tool processes carry the marker or stay
   in the pane's session, that no CLI plugin blanks it, and whether a shared
   Claude daemon started by one pane carries that pane's marker (then it is
   added to `sweepExclude` by command line), stop and resume one Vibe pane and
   confirm its app server saves and exits within the longer wait, and record each CLI's helpers as
   command-line patterns in `idleHelpers`. it-11 does not start until this
   list exists.

**it-1 journal load (REQ-5, REQ-11).** Refactor first, no behaviour change:
move load and `save` into `delegation-journal.js`. Tests
(`delegation-journal.test.mjs`): a file with invalid JSON is skipped, the
other jobs load, and its id is refused by `create`; the same for a
wrong-version file, a file that fails the shape check (a version-1 job with no
`evidence`), and a file that cannot be read (injected read error); a `.tmp`
older than 60 s is removed and a fresh one is kept; the boot line names the
count. Changed expectations: `delegation-prune.test.mjs` where it expects the
throw, and its fixture (`:17`), whose jobs have no `key` or `expiresAt`, gets
the fields the shape check needs; `agent-outbox-http.test.mjs:146-152`, which
boots with a garbage journal file and expects the delegation routes to answer
503, now expects them to work and the file to be quarantined (the outbox part
of that test is unchanged); `agent-outbox.test.mjs:287` asserts that a garbage
journal throws and now expects the load to succeed with the file quarantined;
`input-line-clear.test.mjs:357-369` writes jobs without `key` and
`callbackId`, and its fixture gets the fields the shape check needs.

**it-2 progress persistence (REQ-4).** Tests (`delegation-journal.test.mjs`):
a scan that only moved the offset, or only flipped `caughtUp`, writes nothing
inside 30 s and writes once after; a new match, an outcome, a state change and
a callback attempt write at once; a store rebuilt from the journal after a
skipped write reaches the same outcome as one that was never restarted.

**it-3 async and bounded scan (REQ-12, NFR-2).** Refactor: move the reads to
`delegation-scan-io.js` with `fs.promises`, make `vibeNewestJournal` and
`vibeCheckpointTurn` async, and await `traceCheckpoint` in `prepare`
(`delegation-ports.js:36`). Tests: the existing `delegations.test.mjs`,
`delegation-pipeline.test.mjs`, `vibe-delegation.test.mjs` pass with awaited
scans. Changed expectations: the synchronous uses of `traceCheckpoint` in
`delegations.test.mjs` (`:13` and every later call, such as `:173`, `:288`,
`:352`, `:632`, `:728`, `:733`, `:980`), `delegation-delivery.test.mjs:27` and
`agent-outbox.test.mjs:149`, and of `vibeNewestJournal` in
`vibe-conversation.test.mjs:129-133`, become awaited;
`delegation-scan-skip.test.mjs:20` counts `fs.readSync` calls and counts the
reads of the new file-handle API instead. New tests: a cancel that lands
while a scan read is pending keeps the job `cancelled`; a scan read that does
not settle leaves the evidence unchanged for that pass, starts no second read,
and a second job in the same tick still gets its scan and its callback; the
late result settles into the next pass that awaits it; a read that never
settles leaves the job to its expiry.

**it-4 lock release (REQ-1).** it-4 builds the rule of F4 only; it reads
`targetGone` but nothing sets it before it-5, so its tests put the field on a
fixture job. Tests (`delegations.test.mjs`): with job 1
holding `completed` and a working parent, a second `create` for the same
target is accepted; with job 1 holding `blocked`, or `uncertain` for any
reason, and no `targetGone`, it is refused (section 2); with a fixture job 1
that holds `blocked` and `targetGone: true`, a new job to that target is
accepted, and, as a separate case from the same start, that target may itself
create a delegation to a third agent but not to job 1's parent (the two cases
are not combined: once the target has a new live job it may not delegate, and
once it is a parent it may not be a target, as chained delegation stays
refused);
while job 1 has no outcome it is refused as today; while parent A is owed job
1's callback, a `create` with A as target is refused; both callbacks are
delivered once the parent rests; `hasActive` still answers true for job 1.

**it-5 target gone (REQ-3).** Tests (`delegations.test.mjs`,
`delegation-delivery.test.mjs`, `delegation-state-tier.test.mjs`), through the
real `makeNotify` with a fake `deliver`: an archived target, a deleted target
(`codex-sender-stale`), a `dispatch-pending` job whose target is archived, a
target lost during dispatch and during a re-pin, and a state-tier job: each
ends `uncertain`/`target-gone` and the parent receives exactly one callback;
a `delegation-stale` answer before typing while both identities are still
valid returns the job to `dispatch-pending` with its payload; a lost parent ends `stale` with no callback;
an answer written just before the archive is still reported as `completed`;
a job with `completed` keeps it when the target disappears; the tick sets
and saves `targetGone` for each of them: a watching job with no outcome whose
Claude target is cleared gets `targetGone` at that tick and a new job to the
target is then accepted; a `blocked` job whose target is then cleared gets
`targetGone`, keeps `blocked`, lets a new job to the target in (one case) or
lets the cleared agent delegate to a third agent (a separate case), and the
parent still receives `blocked`; `targetGone` survives a restart; a Cursor
target after `/clear` ends `target-chat-changed` with no `targetGone` and
stays refused; a job whose callback is being delivered (`notifying`) when the
target is cleared gets the field only after that delivery ends; `GET` and a
repeated `create` answer for the target-gone job; through the HTTP routes
(`api-http.test.mjs`), `GET /api/delegations/:id` and `POST .../cancel` for a
target-gone job answer it, not 409 `delegation-stale` (`index.js:1650`,
`:1658`). A shared Codex parent
(`codex-input.test.mjs`), with the real `sendFromAgent` and a fake app server, receives the callback from an
archived target, and its receipt is written once. Changed expectations:
`delegations.test.mjs:377-393`, `:716-722` and `:921-929` expect `stale`
for a replaced or lost target and now expect `target-gone`;
`delegations.test.mjs:439-441` and `:864-867` and
`delegation-state-tier.test.mjs:161-162` keep both identities valid, so they
now expect the retry (`dispatch-pending` with its payload) and `watching`;
`delegations.test.mjs:395-398` throws for the parent too, so it stays `stale`;
`delegation-ports.test.mjs:24` builds jobs without `targetIdentity`, which
`makeNotify` now reads, and its fixture gets that field.

**it-6 launch failure and `spawnedBy` (REQ-8, REQ-10 part).** Tests
(`api-errors.test.mjs` for the envelope; `api-http.test.mjs` for the routes,
through the small launch seam the "Assumptions" name): a 503 with an
allow-listed code keeps its code and `id`, any other 5xx still reads
`internal-error`; a launch port that throws gives 503 `launch-failed` with the
id, also for a CLI without `withPrompt`, and the session can be deleted with
`ifNeverStarted=1`; for a CLI without `withPrompt` the first prompt goes
through the real `deliver` with `afterStart`, is typed only after the
readiness wait (a pane that stays busy gets nothing typed and a
`deliveryError`); `visibility-lock.test.mjs` keeps passing; the cron runner
and adopt still only log; every creation path of `POST /api/agents`,
`codexCreation` included, records `spawnedBy` (an adopt of an existing
conversation does not: an agent cannot archive what it adopted), and no route accepts it from a
body; after `launch-failed` the session holds no `pendingPrompt`. Web
(`web/test`): after a quick start answered with a real 503 `launch-failed`
body (parsed by `apiResponse.ts`, not a hand-made error object) for a quick
start without files, a retry sends the prompt to the session named by `id`
and creates no second session. A quick start with files is not changed: it
creates the session without a prompt and starts it through
`POST /api/sessions/:id/input` (`web/src/App.tsx:1069`, `index.js:1149`),
and already reuses that session on a retry.

**it-7 spawn with a callback (REQ-2).** Starts after the first it-0 live
check. Tests (`delegation-spawn.test.mjs` for the reservations and their
table; `delegation-ports.test.mjs` for `makeSpawnDelegation` and the Claude
late pin in `prepare` and `locate`; `delegations.test.mjs` for the tick's
wait and the scan's first sight of a late file, through the real scan;
`api-http.test.mjs` for the route): the session is created with the reserved
id, `spawnedBy` and no `pendingPrompt`; the job is created only after
`promptReady`; a pane that shows a dialog gets nothing typed, also when its
job was queued and re-dispatched; every row of the reservation table, with a
repeat after success, during the readiness wait (concurrent), after a
readiness timeout, after a restart, after a failed launch and after the
session was deleted; `precheck` refuses a caller that is itself the target of
an open job, and accepts a spawn by a cleared agent whose only open job
carries `targetGone`, a text over 40000 characters and a parent that cannot receive a
callback (a shell pane, a remote agent) before any session exists, and
`create` refuses the same through it; `create` does not refuse the spawn's
own reservation, and answers an existing job before `precheck`; a repeat
finds the job first (also when the `delegated` write was lost); a repeat with the same `requestId` and text but another CLI, folder or model
answers `delegation-conflict` and returns no session; a `create` with the
reserved `requestId` and text for a target other than the reserved session is
refused with `delegation-conflict`, and the spawn's own `create` is not; a
request refused for its model or folder leaves no reservation, and the
corrected request with the same `requestId` is accepted; a `created`
reservation whose session the operator deleted answers `spawn-session-gone`
and creates nothing; a queued spawned job whose target was stopped is started
and typed once `promptReady`; a damaged reservation file is quarantined; a reserved id cannot be taken by a
queued prompt; a reservation with no job is pruned after 30 days; a Claude job
pins by `sessionUuid` as `chat`, waits for the file with a `cursorChat` port
that returns the uuid (not read as moved), skips the marker search, takes
its `dev` and `ino` on first sight and matches the turn; an unsupported CLI and shared Codex creation are
refused, and an adopt request with `completion` answers 400 and adopts
nothing; a queued spawned job whose target keeps exiting is started at most
once per backoff step.

**it-8 stop group (REQ-6).** Finish rule: a sweep does not finish while a
listed process lives; it finishes early, without waiting for the kill times,
once every process has ended and a new listing is empty; a process started by
a member's `SIGTERM` handler after the first listing, while every process of
the first listing ends at once, is found by the listing before the finish;
that late process ignores `SIGHUP` and `SIGTERM` and is outside the pane's
group, so the test asserts it is still alive after its `SIGTERM` and before
the detached wait, and gone only after it, and its id stays in `lastRunIds` until then. Tests (`stop-escalation.test.mjs`, with a real
short-lived child tree, `AM_STOP_ESCALATE_MS=200` passed through the
existing option and `sweepLaunches` called with `detachedFloorMs: 300`; every
test process that must survive until the kill ignores both `SIGHUP` and
`SIGTERM`, so it can only end by the `SIGKILL` under test, and each such test
first asserts the process is still alive just before its kill time): a
descendant that traps `SIGHUP` and `SIGTERM` is gone after the
escalation, also when the root exited at once; a member outside the pane's
group is still alive after the escalation time and gone after the detached
wait; a sweep without a root applies the detached wait to every member; the
default `detachedFloorMs` is 12 000 and the runner passes no other value; the
root's `SIGHUP` is sent before the members' `SIGTERM`, asserted on the
order of the signals the sweep records through an injected `kill` port (the
fallback test alone does not prove it: the wrong order also passed 20 of 20
live runs); a process started with `env -i setsid` that only the descent rule
finds, and a member that starts after the first listing, are both gone (the
second listing and the union are needed); a descendant of a member
matched by `sweepExclude` is not signalled; an id whose processes are alive
stays in `lastRunIds` past 20 launches and ids without a live process are
dropped; a process started with `setsid`
whose parent exited (its own session, parent 1, the pane's `AM_LAUNCH`) is
gone; a process in the pane's session and its own group whose environment
carries no marker (a rewritten title) is gone, with a root that exits at once
on `SIGHUP`; a detached member receives `SIGTERM` before `SIGKILL`; a restart
during the escalation leaves the new launch alive and its id recorded; launch
A leaves a `nohup` job and its CLI exits, the session is relaunched as B, then
archived and deleted while B runs, and A's job is gone; a member whose command
line matches `sweepExclude` is not signalled; a listed process that is the
test's stand-in for the AM server or one of its ancestors is not signalled,
and its other descendants in the launch set are;
a member found by marker and session that left the session after `SIGTERM`
is killed; a process started under an OpenCode-style
environment with `AM_RUN_ID` blanked and `AM_LAUNCH` kept is gone; a pane
whose CLI already exited is archived and deleted, and a `nohup` job it left
(found by the session's `lastRunIds`) is gone; a process with another
`AM_LAUNCH` and a process whose start time
differs from the one listed are not signalled; a pane that exits cleanly gets
no `SIGKILL`; a group id of 1 or below is never signalled; the session
answers (list, create, archive, pin) do not carry `lastRunIds`.

**it-9 delete cleanup (REQ-7).** Tests (`history-store.test.mjs`,
`api-http.test.mjs`): after delete the history file does not exist, also when
the pane was running at the time, when the exit flush is slow (an injected
write that settles after the exit), and when the session was archived just
before, with its last write still pending; a relaunch during the wait is
refused with `session-deleting`; a `stop()` that throws still clears the
mark; a delete whose sweep still waits for a member outside the group keeps
the record and its `lastRunIds` until the sweep settles, and a delete with
nothing left answers at once, one whose processes end quickly answers as soon
as they end, and one after an archive whose sweep is still pending waits for
that sweep too (all through an injected sweep, so no real 12 s wait); a second
delete, a restore, a rename and a pin during the wait are refused with
`session-deleting`; `runner.forget` and
`sessionRuntime.forget` drop the id; a repeated spawn during the wait answers
201 with its job when one exists and 409 `spawn-session-gone` when none does.
Web (`web/test`): the session shows "Deleting…" and its Delete and Restore
controls are both disabled while the request is open.

**it-10 agent retire (REQ-10).** Tests (`agent-retire.test.mjs` for the pure
decision; `api-http.test.mjs` for the route): the spawner archives its resting
child; another agent is refused with `not-spawned-by-caller`; a working child
with `agent-busy`; a child in a job without an outcome, and a child still owed
a callback, with `delegation-active`; a child with a pending outbox row as
sender or target the same; a pinned child and a child in a pinned group with
`agent-pinned`; an unavailable store refuses; a session with no `spawnedBy` is
refused; a shared Codex child is archived without a stop.

**it-11 idle stop (REQ-9).** Starts after the second it-0 live check. Refactor
first: extract `resumeDecision(session)` from the launch code with no
behaviour change (the existing launch tests pass). Tests (`idle-stop.test.mjs`,
injected clock and ports): `never` stops nothing; a pane idle past the time
with nothing pending is stopped once; a resting Vibe pane whose only other
process is its `vibe-app-server` (in the pane's session, no readable marker)
is stopped, with the default `idleHelpers`; each blocking condition of F11, one test
each, keeps the pane: a pinned session, a pinned group, a process other than
the root, the CLI and its helpers carrying the launch marker `AM_LAUNCH` (also one
with parent 1, a `nohup` job left by an earlier launch of the same session
whose CLI exited, and a `node` dev server beside a `node` MCP helper), and a session whose `resumeDecision` is
no (a Codex session without `codexRollout`, a Vibe session without its
folder); the config normalizer reads a missing or invalid value as `never`.
Web: the Settings control, with `web/test` coverage as the other settings
have.

**it-12 docs and verification.** `docs/agent-delegation-workflow.md`;
`.cursor/skills/agent-manager-delegation/SKILL.md` then
`node scripts/sync-ai-rules.mjs --write` and `--check`; the embedded API text
in `index.js`; README; an ADR for the lock rule and the target-gone outcome
(`docs/adr/0002-delegation-lock-and-target-gone.md`); the release guide
(`docs/release_guides/agent-lifecycle-hardening.md`); `npm run verify`; the
manual runs of section 10. No personal data changes, so no privacy notice.

## 10. Verification summary

- Unit: the pure deciders (`agent-retire.js`, `idle-stop.js`), the journal
  load and throttle, the busy rule, the target-gone path.
- Integration: the HTTP suites for spawn, archive, delete and config; the
  5xx envelope; the process test for the stop escalation.
- Regression: every existing `delegation*.test.mjs`, `agent-outbox*.test.mjs`
  and `claude-background-agents.test.mjs` passes unchanged except where an
  iteration names a changed expectation.
- Manual, in a live instance: (1) spawn a Claude agent with
  `completion:"notify"` and receive the callback; (2) delegate to a child,
  keep the parent busy, delegate to the same child again after it finished;
  (3) archive a child during its task and receive the `target-gone` callback;
  (4) in a Claude pane, have the agent start `nohup sleep 600 &` through its
  tool shell (its own group and session, reached by `AM_LAUNCH`), stop the
  pane and confirm the process is gone; (4b) with idle stop at 6 h (the shortest offered, a run of about 7 h), confirm a
  pane running a `sleep` from its tool shell is kept and a resting one is
  stopped and resumes its conversation; (5) delete a session and confirm its history file is
  gone; (6) put one damaged file into `DATA_DIR/delegations`, restart, and
  confirm delegation works and the log names the file.

## 11. Out of scope / future

- The memory cap and the agent cap (section 1, "Postponed").
- "Resting" is read from 4 s of screen quiet (`BUSY_SECS`, `runner.js:103`);
  a silent tool run can read as waiting. Not changed here.
- `sessions.json` is rewritten whole on each update and looked up by a linear
  scan. Not changed here.
- Chained delegation (A to B, then B to C while A's job to B is not
  terminal) stays refused.
- An asynchronous journal load (section 2, "Boot load").
- A detached process that clears its environment and left the pane's session
  (`env -i setsid ...`), a detached process whose rewritten title hides its
  environment, and tools run by a shared Codex app server rather than the
  pane.
- A member that ignores `SIGTERM` when AM itself exits during the detached
  wait: the timer is lost. After a stop or an archive the launch id is still
  in the record and the next archive or delete sweeps again (a stop of a
  session that is not running does nothing, `runner.js:3972`); after a
  delete the record stays until the sweep settled (F9), so the same holds.
- Sweeping the leftovers of a previous launch at relaunch time (they are
  swept at the next stop of the running pane, or the next archive or delete,
  F8).
- A CLI command that exits at once without throwing (section 6, F6 limit).
- Idle stop does not stop an agent whose terminal is kept connected by an
  open browser tab, even hidden (decided, Q9).
- Idle stop loses a timer held inside a CLI (a scheduled wake-up); the
  setting is off by default and names this in its help text.
- `completion:"notify"` for shared Codex creation.
- An agent-facing delete.

## Requirements, acceptance criteria and traceability

### Functional requirements

- **REQ-1** WHEN a delegation is created THEN the system shall not treat as
  incompatible a non-terminal job to the same target whose outcome is
  `completed` or `failed`, or whose target no longer has the identity the job
  recorded (whatever its outcome), and shall not refuse a parent for a job
  of which it is such a gone target, and shall keep treating as incompatible every other
  non-terminal job to that target and every non-terminal job whose parent is
  the new target or whose target, still holding its identity, is the new
  parent.
- **REQ-2** WHEN `POST /api/agents` carries `completion:"notify"` and a uuid
  `requestId` for a supported CLI THEN the system shall reserve the
  `requestId`, create the agent, start it without a launch prompt, and send the
  prompt as a delegation with that `requestId` once the pane shows an empty
  prompt; WHEN the same request is repeated THEN the system shall create no
  second agent.
- **REQ-3** WHEN the target of a non-terminal job without an outcome no
  longer has the identity the job recorded while the parent still has its
  own, in any state and on any path
  (tick, re-dispatch, dispatch error, re-pin, state tier), THEN the system
  shall set the outcome `uncertain` with reason `target-gone` and deliver the
  callback to the parent, attributed from data stored on the job.
- **REQ-4** WHILE a job's only changes are its scan position, its
  `caughtUp` flag or its answer text, the system shall write its journal at
  most once per 30 s; WHEN any
  other field changes THEN the system shall write it in the same tick.
- **REQ-5** IF a journal file cannot be read or parsed, or fails the version,
  id or shape check, THEN the system shall skip it, log its name and a code, keep its id reserved,
  and load every other job.
- **REQ-6** WHEN a pane is stopped THEN the system shall send `SIGHUP` to its
  root and after that `SIGTERM` to every other process of its launch (in the
  pane's process group, in its session, descended from its root, or carrying
  the launch marker `AM_LAUNCH`); WHEN such a process is still alive after
  the escalation time (a member of the pane's group) or after the detached
  wait of at least 12 s (any other member), or WHEN a session without a
  running pane is archived or deleted while processes carry one of its
  recorded launch markers (`SIGTERM` at once, then the detached wait), THEN
  the system shall send them `SIGKILL`, and shall not signal a process whose
  start time differs, or for which no rule that found it still holds (for a
  process found only by descent or by group the start time is the check).
- **REQ-7** WHEN a session is deleted THEN the system shall refuse to
  relaunch it during the delete, and shall remove its terminal history file,
  after the pane's last history write has settled, and the in-memory entries
  keyed by its id.
- **REQ-8** IF the launch of a newly created agent throws, with or without a
  prompt flag, THEN the system shall answer 503 with code `launch-failed` and
  the session id in the body that reaches the caller.
- **REQ-9** WHERE `idleStop.after` is not `never`, WHEN a pane meets every
  condition of flow F11, including that its next launch would resume its own
  conversation and that its launch's processes are only its root, the CLI and its helpers,
  THEN the system shall stop it.
- **REQ-10** WHEN an agent asks to archive an agent whose `spawnedBy` is the
  caller, and that agent rests and takes part, as parent or target, sender or
  target, in no non-terminal job and no unfinished queued prompt, THEN the
  system shall archive it; otherwise the
  system shall refuse with a 409 code, or 503 when the delegation store or the
  outbox is unavailable.
- **REQ-11** WHEN the delegation store has loaded THEN the system shall log the
  number of jobs, the number quarantined and the load time, and shall have
  removed `.tmp` files older than 60 s.
- **REQ-12** The system shall read native transcripts for delegation scans
  with asynchronous file calls, bounded by a timeout, so that a read that does
  not settle affects only its own job.

### Non-functional requirements (ISO/IEC 25010:2023)

| Id | Category | Requirement |
|---|---|---|
| NFR-1 | Performance efficiency (time behaviour) | A tick with 100 watched jobs whose transcripts grew performs no more than 100 journal writes per 30 s |
| NFR-2 | Reliability (fault tolerance) | One damaged journal file, one hung scan read or one lost target affects only its own job |
| NFR-3 | Reliability (recoverability) | A restart after a skipped progress write reaches the same outcome as no restart |
| NFR-4 | Maintainability (modularity) | Every `server/src/delegation*.js` stays under 300 code lines; no new code in `index.js` beyond wiring and route handlers |
| NFR-5 | Security (accountability) | Every new mutating agent route is audited and checks the origin against the sender |
| NFR-6 | Compatibility | Journals, session records and settings files written before this plan load unchanged |

The feature has two UI changes: a Settings control in it-11, which follows
the existing Settings controls (the WCAG reference for this page), and a
"Deleting…" state with a disabled delete control in it-9, announced to
screen readers like the page's other busy states.

### Acceptance scenarios

```gherkin
Scenario: REQ-1 a finished child takes new work while its parent is busy
  Given parent A delegated to child B and the job has outcome "completed"
  And A is working, so the callback is not delivered yet
  When A creates a second delegation to B with a new requestId
  Then the second job is accepted
  And both callbacks are delivered after A rests

Scenario: REQ-1 a cleared agent takes new work at once
  Given parent A delegated to Claude child B, B's conversation was cleared and the job has outcome "uncertain" with reason "target-gone"
  And A is working, so the callback is not delivered yet
  When agent C creates a delegation to B
  Then the job is accepted

Scenario: REQ-1 a blocked job whose agent was cleared
  Given parent A delegated to Claude child B and the job has outcome "blocked"
  And A is working, so the callback is not delivered yet
  When B's conversation is cleared and the next tick has run
  Then a delegation from agent C to B is accepted
  And A later receives the callback with outcome "blocked"

Scenario: REQ-1 a cleared agent may delegate
  Given parent A delegated to Claude child B and the job has outcome "blocked"
  And A is working, so the callback is not delivered yet
  When B's conversation is cleared and the next tick has run
  Then a delegation from B to agent D is accepted
  And a delegation from B to A is refused with code "delegation-busy"

Scenario: REQ-1 an unfinished job still blocks
  Given parent A delegated to child B and the job has no outcome
  When agent C creates a delegation to B
  Then the request is refused with code "delegation-busy"

Scenario: REQ-2 spawn with a callback
  Given agent A and an installed CLI "claude"
  When A posts to /api/agents with prompt "do X", a uuid requestId and completion "notify"
  Then a session exists with spawnedBy equal to A and no pendingPrompt
  And a delegation with that requestId exists with A as parent and the new session as target
  And the response has completionSubscribed true

Scenario: REQ-2 the same request again creates nothing new
  Given the spawn above succeeded
  When A posts the same body again
  Then no second session exists
  And the response carries the same delegation id

Scenario: REQ-3 the target is archived during its task
  Given a watching job from A to B without an outcome
  When B is archived
  Then the job has outcome "uncertain" and reason "target-gone"
  And A receives exactly one callback for the job

Scenario: REQ-3 a lost parent gets nothing
  Given a watching job from A to B
  When A is deleted
  Then the job is "stale" and no callback is attempted

Scenario: REQ-4 progress is written at most every 30 seconds
  Given a watching job whose transcript grows on every tick
  When six ticks pass in 30 seconds with no state, match or outcome change
  Then the journal file was written at most once
  When the next tick records an outcome
  Then the journal file is written in that tick with the newest scan position

Scenario: REQ-5 one damaged journal file
  Given the delegations folder holds two valid jobs and one file with invalid JSON
  When the server starts
  Then both valid jobs are loaded and delegation is available
  And the log names the damaged file and a code
  And a create with the damaged file's id is refused with "delegation-conflict"

Scenario: REQ-6 a descendant that ignores SIGHUP and SIGTERM
  Given a running pane whose child process traps SIGHUP and SIGTERM, in the pane's process group
  When the pane is stopped
  Then the child has received SIGTERM and is still alive before the escalation time
  And no process of that group is alive after the escalation time

Scenario: REQ-6 an orphan in its own session
  Given a running pane that started a process with setsid, which carries the pane's AM_LAUNCH, ignores SIGTERM and whose parent has exited
  When the pane is stopped
  Then that process is still alive after the escalation time
  And it is not alive after the detached wait

Scenario: REQ-6 a job left by a CLI that already exited
  Given an agent started "nohup sleep 600 &" from its tool shell and its CLI then exited
  When the operator archives the session
  Then that process receives SIGTERM and is not alive

Scenario: REQ-6 a reused pid is not signalled
  Given a launch process that exited and whose pid now belongs to a process without that AM_LAUNCH
  When the escalation runs
  Then that process receives no signal

Scenario: REQ-7 delete leaves no history file
  Given a running session with a terminal history file
  When the session is archived and deleted
  Then the history file does not exist after the pane has exited
  And the runner and the session runtime hold no entry for its id

Scenario: REQ-8 the launch fails
  Given a CLI whose launch throws
  When an agent posts to /api/agents for that CLI
  Then the response is 503 with code "launch-failed" and a session id
  And DELETE /api/sessions/<id>?ifNeverStarted=1 removes that session

Scenario: REQ-9 an idle pane is stopped
  Given idleStop.after is "24h"
  And a Claude pane has been waiting for 25 hours with no viewer, no open request, no pin, no live subagent and no pending job or queued prompt
  When the idle timer fires
  Then the pane is stopped and a later prompt starts it again

Scenario: REQ-9 a pane with pending work is kept
  Given idleStop.after is "24h" and a pane idle for 25 hours is the parent of a job without a delivered callback
  When the idle timer fires
  Then the pane keeps running

Scenario: REQ-9 a pane with a background process is kept
  Given idleStop.after is "24h" and a Claude pane idle for 25 hours whose tree holds a "sleep 600" started by its tool shell
  When the idle timer fires
  Then the pane keeps running

Scenario: REQ-9 a job left by an earlier launch keeps the pane
  Given idleStop.after is "24h" and a Claude session whose earlier launch left "nohup npm run dev &" running after its CLI exited
  And the session was started again and its pane has been idle for 25 hours
  When the idle timer fires
  Then the pane keeps running and the earlier job is still alive

Scenario: REQ-9 a resting Vibe pane with its app server is stopped
  Given idleStop.after is "24h" and a Vibe pane idle for 25 hours whose only other process is its private vibe-app-server
  When the idle timer fires
  Then the pane and its app server are stopped

Scenario: REQ-9 a pane that would not resume is kept
  Given idleStop.after is "24h" and an idle Codex pane with no recorded rollout
  When the idle timer fires
  Then the pane keeps running

Scenario: REQ-10 the spawner archives its child
  Given agent A spawned agent B and B is waiting with no unfinished job
  When A posts to /api/agents/B/archive
  Then B is stopped and archived

Scenario: REQ-10 another agent is refused
  Given agent A spawned agent B
  When agent C posts to /api/agents/B/archive
  Then the response is 409 with code "not-spawned-by-caller"

Scenario: REQ-11 boot log and tmp cleanup
  Given the delegations folder holds three jobs and a .tmp file two minutes old
  When the server starts
  Then the .tmp file is gone
  And the log has one line with "loaded 3 jobs"

Scenario: REQ-12 a cancel during a scan read
  Given a watching job whose transcript read has not settled
  When the parent cancels the job
  Then the job stays "cancelled" after the read settles

Scenario: REQ-12 a read that never settles
  Given two watching jobs and the transcript read of the first never settles
  When the tick runs
  Then the first job's evidence is unchanged and no second read starts for it
  And the second job is scanned and its callback is delivered in the same tick

Scenario: REQ-1 an agent owed a callback is not a target
  Given parent A delegated to child B and the job has outcome "completed"
  And A is working, so the callback is not delivered yet
  When agent C creates a delegation to A
  Then the request is refused with code "delegation-busy"

Scenario: REQ-2 a repeat during the readiness wait
  Given A posted a spawn with a requestId and the new pane is not ready yet
  When A posts the same body again
  Then no second session exists
  And the answer names the session of the first request

Scenario: REQ-2 a refused spawn creates nothing
  Given the 100-job limit is reached
  When A posts a spawn with completion "notify"
  Then the request is refused with code "delegation-limit"
  And no session was created

Scenario: REQ-2 a spawn by an agent that is itself delegated
  Given agent A is the target of an open job from P
  When A posts a spawn with completion "notify"
  Then the request is refused with code "delegation-busy"
  And no session was created

Scenario: REQ-2 a repeat after a restart
  Given A's spawn reserved a requestId and created session B, and AM restarted before the job was created
  When A posts the same body again
  Then B is started, the job is created after B shows an empty prompt, and no second session exists

Scenario: REQ-2 a deleted spawn is not recreated
  Given A's spawn created session B and timed out waiting for an empty prompt
  And the operator deleted B
  When A posts the same body again
  Then the response is 409 "spawn-session-gone" and no session is created

Scenario: REQ-2 a parent that cannot receive a callback
  Given a shell pane S
  When S posts a spawn with completion "notify"
  Then the request is refused with code "delegation-unsupported"
  And no session was created

Scenario: REQ-2 a repeat that asks for another agent
  Given A's spawn with a requestId created a Claude session B
  When A posts the same requestId and prompt for the CLI "cursor"
  Then the response is 409 "delegation-conflict"
  And no session is created and B is not returned

Scenario: REQ-2 a repeat after a failed launch
  Given A's spawn failed with 503 "launch-failed"
  When A posts the same body again
  Then the response is 409 "spawn-failed" with the same session id

Scenario: REQ-3 a shared Codex parent gets the callback of an archived target
  Given a shared Codex parent A delegated to B
  When B is archived during its task
  Then A's thread receives one callback with outcome "uncertain" and reason "target-gone"

Scenario: REQ-3 a transient stale answer is retried
  Given a dispatch answered "delegation-stale" while both parent and target are still valid
  When the next tick runs
  Then the job is back in "dispatch-pending" with its payload and is dispatched again

Scenario: REQ-3 a queued job whose target is archived
  Given a job from A to B in state "dispatch-pending"
  When B is archived
  Then the job has outcome "uncertain" and reason "target-gone"
  And A receives exactly one callback for the job

Scenario: REQ-7 the record stays until the sweep is done
  Given a session whose launch left a process outside the pane's group that ignores SIGTERM
  When the session is deleted
  Then the session record and its launch ids exist until that process was killed
  And the delete answers after the detached wait

Scenario: REQ-7 no relaunch during the delete
  Given a running session that is being deleted
  When a prompt for it arrives before the pane has exited
  Then the relaunch is refused with code "session-deleting"
  And the history file does not exist after the delete

Scenario: REQ-8 the launch fails for a CLI without a prompt flag
  Given a CLI without a prompt flag whose launch throws
  When an agent posts to /api/agents with a prompt for that CLI
  Then the response is 503 with code "launch-failed" and a session id

Scenario: REQ-10 a working child is refused
  Given agent A spawned agent B and B is working
  When A posts to /api/agents/B/archive
  Then the response is 409 with code "agent-busy"

Scenario: REQ-10 a child with an unfinished job is refused
  Given agent A spawned agent B and B is the target of a job without a delivered callback
  When A posts to /api/agents/B/archive
  Then the response is 409 with code "delegation-active"
```

### Traceability

Test files marked NEW do not exist yet; the iteration creates them.

| REQ | Scenario | Test file | Iteration | Grounding (file:line, quote) |
|---|---|---|---|---|
| REQ-1 | REQ-1 (all six) | `server/test/delegations.test.mjs` | it-4 (the rule), it-5 (the two cleared-agent scenarios after a tick) | `delegations.js:78` "Target or parent participates in an incompatible outstanding delegation." |
| REQ-2 | REQ-2 (all ten) | `server/test/delegation-spawn.test.mjs` NEW, `server/test/delegation-ports.test.mjs`, `server/test/api-http.test.mjs` | it-7 | `index.js:1721` "a spawned agent needs a task — send the prompt as the request body" |
| REQ-3 | REQ-3 (all five) | `server/test/delegations.test.mjs`, `server/test/delegation-delivery.test.mjs`, `server/test/delegation-state-tier.test.mjs`, the shared-parent test in `server/test/codex-input.test.mjs` | it-5 | `delegations.js:119` "if(!this.valid(j)){j.state='stale';this.save(j);continue;}"; `delegation-ports.js:51` "const source=codexInput.agentSource(job.targetId);"; `codex-input.js:239` "const source = this.agentSource(sourceId)" |
| REQ-4 | REQ-4 | `server/test/delegation-journal.test.mjs` NEW | it-2 | `delegations.js:46` "const signature=hash(JSON.stringify({...j,updatedAt:null,audit:null}));" |
| REQ-5 | REQ-5 | `server/test/delegation-journal.test.mjs` NEW | it-1 | `delegations.js:39` "throw Object.assign(new Error('Invalid delegation journal'),{file:name,code:'invalid-journal'});" |
| REQ-6 | REQ-6 (all four) | `server/test/stop-escalation.test.mjs` NEW | it-8 | `runner.js:3996` "try { host.pty.kill('SIGKILL'); } catch {}"; `runner.js:2597` "AM_RUN_ID: runId," |
| REQ-7 | REQ-7 (all three) | `server/test/history-store.test.mjs` NEW, `server/test/api-http.test.mjs` | it-9 | `index.js:4533` "store.remove(s.id);"; `runner.js:2767` "host.historyCheckpoint.flush();" |
| REQ-8 | REQ-8 (both) | `server/test/api-errors.test.mjs` NEW, `server/test/api-http.test.mjs` | it-6 | `index.js:3882` "try { ensureRunning(store.get(s.id) \|\| s); } catch (e) { console.error('[quickstart]', e && e.message); }"; `api-errors.js:79` "code: 'internal-error'" |
| REQ-9 | REQ-9 (all six) | `server/test/idle-stop.test.mjs` NEW | it-11 | `runner.js:168` "const DEFAULT_SCROLLBACK_BYTES = 64 * 1024 * 1024;" |
| REQ-10 | REQ-10 (all four) | `server/test/agent-retire.test.mjs` NEW, `server/test/api-http.test.mjs` | it-6 (`spawnedBy`), it-10 | `index.js:1780` "stop(s.id);" (the only agent-facing removal today) |
| REQ-11 | REQ-11 | `server/test/delegation-journal.test.mjs` NEW | it-1 | `delegations.js:36` "for(const name of fs.readdirSync(dir).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))) {" |
| REQ-12 | REQ-12 (both) | `server/test/delegations.test.mjs`, `server/test/delegation-scan-skip.test.mjs` | it-3 | `delegations.js:206` "j.evidence.outcome='uncertain';"; `delegation-scan.js:252` "fs.readSync(fd,buf,0,bytes,c.offset);const end=buf.lastIndexOf(10);"; `delegations.js:139` "await this.scan(j)" |

NFR-2 is proven by the REQ-5, REQ-3 and REQ-12 scenarios (a damaged file, a
lost target, a read that never settles each affect only their own job).

## Assumptions and open questions

- Assumption: a fresh Claude pane started with `--session-id <sessionUuid>`
  (`runner.js:2361`) writes its transcript at the path that id gives once the
  first message arrives, so the job can pin by that id and wait for the file
  (section 2, "Fresh-pane pin"); `prepare` today throws `delegation-trace`
  when no trace file exists (`delegation-ports.js:33`). Cursor and Vibe keep
  their late pin (`delegation-ports.js:29`). Confirmed live for Claude on
  2027-01-01 ("Live checks run"); the Cursor part is still for it-0, and it-7
  offers the option only for the CLIs whose check passed.
- Assumption: the line numbers in this plan are those of commit `bf19ac7`.
- Assumption: `node-pty`'s `kill` signals the pane root's pid only
  (`node_modules/node-pty/lib/unixTerminal.js:228`, checked in the round-1
  review), and the root is the leader of the pane's process group
  (`runner.js:4079-4082` says so for the shutdown path). Confirmed live on
  2027-01-01 ("Live checks run").
- Assumption: the processes an agent CLI starts inherit `AM_LAUNCH` from the
  pane's environment. The same inheritance was checked live for `AM_RUN_ID`
  with a Claude tool shell and a `nohup` job it left (review round 3), and
  on 2027-01-01 for `AM_LAUNCH` with Claude (output files) and, for a
  foreground Vibe command only, for `AM_RUN_ID` with Vibe (vibe-cli-1's
  session log only); to
  confirm for Codex, Cursor and OpenCode in it-0 (OpenCode's AM plugin
  blanks `AM_RUN_ID` for tool shells, which is why a separate marker is used).
  A process that rewrites its title can hide its environment (seen for the
  Vibe app server, which shares the pane's session and is found that way). The
  process group alone does not hold them: a Claude tool shell runs in its own
  group and session.
- Assumption: a process group id is not reused inside the escalation time.
  Open question: is a second check needed (for example the root's start time
  from `/proc`) before the group signal?
- Assumption: the `api-http.test.mjs` harness starts a real server process
  with no port injection, so it cannot inject a launch that throws or a fake
  ready port; it-6 adds a small launch seam first, which it-7 reuses. The seam is one
  export of `runner.js`, `setTestPorts({launch, sweepLaunches, promptReady, sweepExclude, installedCli})`:
  `launch(session)` replaces the pty spawn inside `ensureRunning` and either
  throws (the launch failure of it-6) or returns a fake pane that the runner
  keeps as the session's host: it records every write, so a test reads what
  was typed and what was not, and shows the screen the test sets, so the
  readiness wait of a CLI without a detector (`runner.js:3826-3828`) and the
  typing path (`:3394-3396`) run as they do for a real pane; the hook also
  registers a stand-in CLI as installed, because the route refuses a CLI that
  is not (`index.js:1719`); `promptReady(session)` replaces the runner's read of the pane's
  screen (`runner.js:3852`), so an it-7 test decides when a pane shows an
  empty prompt or a dialog; `sweepExclude` replaces the list from `config.js`
  for a test. It is called by
  a hook module the test loads into the child server with `node --import
  <hook>` (the same module instance, so nothing in configuration or the
  environment turns it on); the it-9 delete tests use it to hold and release
  a sweep.
- Assumption: the processes of an idle CLI pane are the CLI's binary and a
  fixed set of helpers (MCP servers, language servers) that can be named per
  CLI; it-0 records them. If the set is not stable, idle stop waits (Q3).
- Assumption: a second job to a target whose first callback is still pending
  is wanted (section 2, "Lock release").

### Live checks run on 2027-01-01

Run by two other agents (throwaway CLIs in a pseudo terminal with
`AM_LAUNCH` set by hand, and read-only `/proc` listings of the running
panes; the Vibe scripts ran from inside a live Vibe pane, whose `AM_RUN_ID`
they read), at commit `bf19ac7`, Claude Code 2.1.358 and the
installed Vibe. No repository file and no AM session was touched. The scripts
are scratch files and are not part of the repository. The Claude-side output
is in AM-claude-3's scratch folder (`live/c1.out`, `c1-declined.out`,
`c5.out` to `c8*.out`, and `c4.out` one level up); the Vibe scripts are in
`/tmp/vibe-livecheck/`, but their output exists only in the session log of
vibe-cli-1, so the Vibe rows below count as confirmed only where `c4.out`
also shows them.

| Fact | Result | Plan text it bears on |
|---|---|---|
| A fresh `claude --session-id <uuid>` writes its transcript under that uuid | Confirmed: no file before the first message (checked 3 s after the empty prompt), the file `<config dir>/projects/<folder slug>/<uuid>.jsonl` 0.2 s after it | "Fresh-pane pin", F7 "Claude late pin" |
| A fresh Claude pane can show a dialog before its prompt | Confirmed: "Trust this folder?" with "No, exit" preselected in an untrusted folder; an Enter typed into it made Claude exit and the `bash` root start the fallback `claude` without the session id. AM trusts the folder before a launch (`trustWorkspaceDir`, read only) | F7 step 5 (nothing typed before `promptReady`); F5 (fallback launch ends `target-gone`) |
| A Claude tool shell and a `nohup` job it leaves carry the pane's marker | Confirmed for `AM_LAUNCH`: the tool shell has its own group and session; the job has parent 1 and keeps the marker after the CLI exited. Only the marker rule finds it | F8, marker rule |
| A Vibe tool shell and its `nohup` job | Reported in the session log only, for a foreground command: own group, the pane's session, `AM_RUN_ID` kept (`AM_LAUNCH` was not set in that pane; the same inheritance is assumed and is for it-0). Not proven for background commands: Vibe's background helper calls `os.setsid()` (`_posix_helper.py:35`, read only), so a background command leaves the pane's session and only the marker rule can find it | F8, session and marker rules |
| The Vibe app server | Confirmed in `c4.out`: child of the Vibe root, own group, the pane's session, no `AM_RUN_ID` in its rewritten environment, so the marker rule cannot find it: the descent rule finds it while the root lives (parent 4381 in `c4.out`) and the session rule after that. From the session log only: no `AM_LAUNCH` either, and an idle one exited 0.05 s after `SIGTERM`. Read only: it handles `SIGTERM` and allows itself 10 s (`TERMINATION_DEADLINE_S = 10.0`) | F8 step 3, the detached wait |
| A Vibe root and `SIGHUP` | Not proven: the check (`v5.py`) counted a process as alive while `/proc/<pid>` existed, which is also true for a zombie its parent has not collected, and a stand-in killed at once by `SIGHUP` was reported alive by the same check (`live/zombie.py`, output in `live/zombie.out`). The stop design does not depend on it: the Vibe root is in the pane's group, so the `SIGKILL` after the escalation time ends it either way | F8 step 3 |
| `node-pty`'s `kill` | Confirmed: it signals the root only; the root is the leader of its group and session (pid = pgid = sid) | F8 step 2; the `node-pty` assumption above |
| The listing, recheck and kill of F8 steps 1 to 4, as a prototype with shortened waits (`live/c6.out`; `sweepExclude`, the 100 ms check and the early settle were not in it, and a wrong start time was shown to be refused only for `SIGKILL`, because the prototype skipped that process's `SIGTERM`) | Confirmed: the session rule works after the root exited; a process with another marker or another start time is not signalled; a process started with `env -i setsid` is found by descent only and is killed only because step 3 takes the union of both lists; a restart during the sweep keeps its launch and its id | F8 steps 1 to 4 |
| it-8 tests that ignore only `SIGHUP` | Confirmed defect (review R1): such a test passes with the `SIGKILL` step removed; with processes that ignore `SIGHUP` and `SIGTERM` it fails without the step and passes with it in about 0.5 s when the detached wait is set by the test | it-8, `detachedFloorMs` |
| Signal order for a `bash -lc "<cmd> || exec <fallback>"` root | The fallback never ran in 20 of 20 runs when the root got `SIGHUP` before or in the same tick as the members' `SIGTERM`; with `SIGTERM` first it ran in 3 of 20 runs after 2 ms and in 20 of 20 after 20 ms | F8 step 2, `SIGHUP` first |
| Helpers of idle Claude and Vibe panes, shared daemons | One snapshot (`c4.out`): no helper and no shared daemon under the Claude panes; each Vibe pane has its own `vibe-app-server` (pids 4460 and 4797). So `idleHelpers` starts empty for Claude and with the `vibe-app-server` command line for Vibe; without it idle stop would never stop a Vibe pane. `sweepExclude` starts empty: the app server is private to its pane and is swept with it. That its mode is `private` is from the session log only | F8 step 1, F11 |

Not proven, still for it-0:

- Cursor: `cursor-agent` is not logged in on this machine, so the late pin of
  a fresh Cursor pane and its marker inheritance were not run.
- Codex and OpenCode are not installed on this machine; their marker
  inheritance was not run.
- Panes with MCP servers or other helpers: none ran at the time of the
  snapshot, so the helper command-line patterns are not recorded.
- A stop and resume of a Vibe pane that holds a real conversation (the
  throwaway never left its welcome screen), and the real 12 s detached wait.
- Whether a Vibe root survives `SIGHUP` (the check above was not valid;
  repeat it with the process state or `waitpid(WNOHANG)`).
- Whether a Vibe background command (its own session by `os.setsid()`)
  keeps the pane's `AM_LAUNCH`.
- The Vibe rows taken from vibe-cli-1's session log, until its output is
  saved as a file; and that Cursor is not logged in, which was seen but is in
  no file.
- Vibe ships a shared app server (read only: it moves into its own session
  and ignores `SIGHUP` and `SIGINT`); it is off here. If it is turned on, it
  needs an entry in `sweepExclude` before it-8 ships.

### Decided questions

The operator answered Q1 to Q8 on 2027-01-01: the recommended default of each
is accepted. Q9 and Q10 came from the second validation run and were decided
the same day.

| Q | Question | Decision |
|---|---|---|
| Q1 | Status of a failed launch | 503 `launch-failed` with the session `id`, through a narrow allow-list in the 5xx envelope |
| Q2 | Which outcomes release the lock | `completed` and `failed`. `blocked` and `uncertain` (`still-running-at-expiry`, `turn-not-matched`, `target-chat-changed`, `another-user-input`) keep it, because the child may still be busy or showing a question |
| Q3 | Idle stop | Ships off by default (`never`) with 6 h, 24 h and 72 h; pinned sessions and pinned groups are exempt; a pane whose launch has any process beyond its root, the CLI and its helpers is kept; only a session whose launch would resume its own conversation is stopped. it-11 still waits for the helper list of it-0 |
| Q4 | `POST /api/sessions/:id/archive` and `DELETE /api/sessions/:id` (`index.js:4125`, `:4494`) do not check the origin type | Not changed by this plan; the `spawnedBy` rule limits only the new agent route. Noted as a gap for a later plan |
| Q5 | May an agent archive a child the operator pinned | No: 409 `agent-pinned` for a pinned session or a session in a pinned group (the operator route clears the pin, `index.js:4136-4138`; the agent route does not) |
| Q6 | Does the 100 active-job limit count jobs that only wait for their callback | Yes |
| Q7 | May the parent of a finished delegation archive an agent that has no `spawnedBy` (created before this plan) | No |
| Q8 | What a stop ends (also restart, which calls it, `runner.js:3943-3947`, archive, delete and idle stop) | Every process of the launch, detached background work an agent left running included: the root gets `SIGHUP`, every other member `SIGTERM` at once, and what is still alive gets `SIGKILL` after the escalation time (members of the pane's group) or the detached wait of 12 s (all others) (section 1, finding G, "leave nothing running") |

| Q9 | Should a terminal that an open browser tab keeps connected while hidden (up to 12, `web/src/App.tsx:87`, `:991-998`) count as a viewer for idle stop | Yes (decided 2027-01-01): such an agent is not stopped when idle. The limit is stated in section 11 and in the setting's help text. Counting only visible terminals would need a new signal from the web page and is not built |
| Q10 | Should an agent that was cleared or replaced take new work at once, while its old parent still waits for the `target-gone` callback | Yes (decided 2027-01-01), as today: a job whose target is gone (a cleared Claude agent, a replaced or removed agent) releases the lock whatever its outcome, and that agent may also delegate (F4, REQ-1). A `/clear` in a Cursor or Vibe target does not change its identity and keeps the lock, as today |

Still open:

- Not part of this plan: a delete of a Codex session bound to the shared
  server may be refused by `stop()` (`runner.js:3968-3970`); not confirmed.
- Work items: not created; no GitLab MCP is configured for this repository.

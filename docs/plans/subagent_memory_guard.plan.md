---
name: Subagent and memory guard per session
overview: "Agent Manager (AM) enforces two limits on every pane, whatever its prompts say: a memory budget on the pane's whole process tree (soft limit marks and notifies, hard limit stops the heaviest child and then the pane) and a limit of 3 live subagents per session, answered by AM through a deny hook in Claude Code and Vibe and by Codex's native thread cap. The API and the UI show subagents alive, total started, and memory now and at peak. Reason: an unattended run started 12 subagents with 4 writing at once, and prompt rules cannot stop that."
todos:
  - id: it-0-approvals
    content: "Approvals: decisions in section 2 accepted on 2026-12-22; no new npm dependency"
    status: completed
  - id: it-1-probes
    content: "Read-only probes on the installed CLIs: Claude SubagentStop on kill and error, Vibe 3.2.7 spawn tool name and hook payload; results recorded in this plan"
    status: pending
  - id: it-2-guard-settings
    content: "resourceGuard settings in am-config.json with validation and defaults; per-agent override on the session record"
    status: pending
  - id: it-3-memory-sampler
    content: "Sample each pane's process-tree resident memory; current and peak; soft limit marks the pane and notifies once"
    status: pending
  - id: it-4-hard-limit
    content: "Hard limit: stop the heaviest descendant that is not the CLI, then the pane on the next sample; never signal a process outside the pane's tree"
    status: pending
  - id: it-5-spawn-counter
    content: "Per-session spawn counter and the spawn-guard endpoint: acquire, release, deny text, release on pane exit"
    status: pending
  - id: it-6-claude-hook
    content: "Claude hook script on PreToolUse (Agent|Task) and SubagentStop, installed append-only; reconcile against the subagents roster"
    status: pending
  - id: it-7-vibe-hook
    content: "Vibe pre_tool and release hooks merged into the user hooks.toml under an AM-owned name"
    status: pending
  - id: it-8-codex-cap
    content: "Codex native cap agents.max_concurrent_threads_per_session in the managed config"
    status: pending
  - id: it-9-visibility
    content: "API fields on GET /api/agents and GET /api/agents/:id; pane header shows alive, total, memory now and peak, over-budget mark"
    status: pending
  - id: it-10-docs-verify
    content: "README settings and defaults, release guide, delegation regression test, full npm run verify, manual 6-subagent run in a Claude pane and a Vibe pane"
    status: pending
isProject: false
---

# Subagent and memory guard per session

Plan written with the `feature-plan` skill (`:create`) on 2026-12-22. It is a
draft until a different agent runs `:check` and a human approves that review.

This repository is the Agent Manager itself: a plain Node.js ESM server in
`server/src/` (no TypeScript, no database, no Fastify modules) and a React
client in `web/`. The sections the skill asks for are kept; "Data model" and
"Architecture" describe files and in-memory state, not Prisma tables. The
repository has no product roadmap file and no GitLab project, so the roadmap
link and the work items (skill sections 6 and 7) are skipped.

## 1. Context

An unattended feature run in a Claude pane started 12 subagents. At the peak 4
writing subagents ran at once, each with its own test, lint and typecheck
processes, beside a background test suite. Host memory use was uncontrolled.
The operator saw "11 agents" and could not tell that it was the total started,
with 4 alive.

The project's rules say "one writing subagent at a time, at most 3 read-only".
That is prompt text: a model can ignore it and it does not cover other
projects. AM is the only place that sees every pane, so the guard belongs here.

Findings of the investigation on 2026-12-22 (nothing was changed):

- **Launch.** Every pane starts in `ensureRunning` (`server/src/runner.js:2397`)
  through `pty.spawn('bash', ['-lc', 'export AM_PANE_PID=$$; <cli command>'])`
  with `AM_ID`, `AM_RUN_ID`, `AM_CLI`, `AM_PORT` and `AM_HOST` in the
  environment. Hooks already reach AM with these
  (`scripts/am-claude-approval-hook.sh`).
- **Hooks today.** `installClaudeRepinHook` (`server/src/runner.js:1506`)
  appends AM entries to `$CLAUDE_CONFIG_DIR/settings.json` and leaves other
  entries alone. Codex has one managed hook (`codex-requirements.toml`). AM
  installs nothing for Vibe or Cursor.
- **Host.** Linux only, in a container, `docker-init` as PID 1, no systemd.
  cgroup v2 is mounted read-only, the server runs as uid 1000 with no
  capabilities, `mkdir /sys/fs/cgroup/x` fails. The container's `memory.max`
  is 6 GiB. A per-pane cgroup is not possible here.
- **Subagent parsing.** `subagentRoster` (`server/src/traces.js:3840`) lists
  Claude subagents from `subagents/agent-*.meta.json` (parent id, depth, spawn
  time, last write time) and Codex subagent rollouts. It has no alive or
  finished state. Cursor and Vibe subagents are not parsed.
- **Deny hooks (docs read 2026-12-22).**
  - Claude Code 2.1.353: `PreToolUse` with matcher `Agent` (`Task` is the old
    alias) can deny, the reason is shown to the model, and it fires inside
    subagents with `agent_id`. `SubagentStart` cannot block. `SubagentStop`
    exists. Hook failures and timeouts allow the call by default.
  - Vibe 3.2.7: `pre_tool` with `match`, deny by `{"decision":"deny","reason"}`
    on stdout. User `~/.vibe/hooks.toml` and project `.vibe/hooks.toml` both
    load; the same hook name in two files keeps the first. Non-strict hooks
    warn on failure and allow the call. Payload: `session_id`,
    `parent_session_id`, `tool_name`, `tool_call_id`, `tool_input`.
  - Codex: not installed on this host. Docs name a native setting
    `agents.max_concurrent_threads_per_session`.
  - Cursor: the installed binary does not start ("The Cursor CLI build was not
    found"), and `docs/cursor-agent.md` records that no hook fired in the
    version tested earlier.
- **Delegations.** `server/src/delegation-scan.js:40` fails a Claude job only
  on a `result` record with `is_error`; line 29 skips sidechain records and
  line 39 treats a `tool_result` as progress. A denied spawn is a tool error in
  a user record, so it should not change an outcome.

Intended outcome: a session cannot exceed the subagent limit or the memory
budget; the operator sees alive, total and memory per pane.

## 2. Agreed decisions

| Topic | Decision |
|---|---|
| Hard-limit action | Accepted 2026-12-22: stop the heaviest descendant that is not the CLI; if the tree is still over the hard limit on the next sample, stop the pane |
| Hook cannot reach AM | Accepted 2026-12-22: allow the spawn and log it |
| Default memory budget | Accepted 2026-12-22: soft 1.5 GiB, hard 2.5 GiB per pane |
| CLI scope | Accepted 2026-12-22: hooks for Claude and Vibe; Codex gets the native cap; Cursor has the memory budget only |
| Default subagent limit | 3 live subagents per session, nested ones included (from the task) |
| Deny text | `3 subagents are alive; wait for one to finish, then retry.` with the real limit in place of 3 |
| Per-pane cgroup | Not built. Named as the extension point (section 11) |
| Memory measure | Sum of `VmRSS` over the tree. It counts shared pages more than once; accepted, because the budget is a guard, not accounting |
| Sample interval | 5 s, configurable |
| Where settings live | `resourceGuard` in `am-config.json`, beside `agentPermissions`; per-agent override on the session record |
| Counter storage | In memory. After an AM restart every pane is gone (nothing outlives the server, `runner.js:3928`), so the count restarts at 0 |
| Guard disabled | `resourceGuard.enabled: false` turns off the hard limit and the deny; sampling and the API fields stay |
| New dependencies | None |

## 3. Security principles

- AM signals only processes that are descendants of a PTY it started, found by
  walking `/proc` from the PTY pid at the moment of the signal. A pid whose
  start time changed between the sample and the signal is not signalled.
- The CLI process itself is never the "heaviest child". It ends only when the
  pane is stopped.
- The spawn-guard endpoint trusts nothing in the hook payload except as data.
  The session is the `:id` in the path, and the caller must present the pane's
  current `AM_RUN_ID`; a stale or missing run id gets `allow` and a log line,
  never a count change.
- The endpoint requires `X-AM-Request: 1` like every other write.
- Hook installation is additive. AM never rewrites or removes a hook it did
  not write. A settings file that does not parse is left alone.
- No secret is added. No hook prints an environment variable.
- A guard fault (endpoint down, hook crash, sampler error) never stops a run.

## 4. Architecture

New files, each under the 300-line and 50-line-per-function limits:

```
server/src/pane-memory.js        process tree walk, RSS sum, peak, limit state
server/src/memory-enforcer.js    hard-limit decision and the signal port
server/src/spawn-guard.js        per-session counter: acquire, release, reconcile
server/src/resource-guard-config.js  normalize and validate the settings
scripts/am-spawn-guard-hook.sh   Claude hook: acquire on PreToolUse, release on SubagentStop
scripts/am-vibe-spawn-guard-hook.sh  Vibe hook: acquire on pre_tool, release after the spawn tool
```

Changed files: `server/src/runner.js` (start and stop the sampler with the
host, clear the counter on exit, install the hooks), `server/src/index.js`
(endpoint, API fields, settings route), `server/src/config.js` (defaults),
`codex-requirements.toml`, `web/src/api.ts`, the pane header component in
`web/src/components/`, `README.md`.

Ports, injected so tests need no real processes:

- `readProcessTree(rootPid)` returns `[{ pid, ppid, startTime, rssBytes, comm }]`.
  The real one reads `/proc/<pid>/stat` and `/proc/<pid>/status`; the walk
  reuses the approach of `server/src/antigravity.js:418`.
- `signalProcess(pid, signal)`; the real one is `process.kill`.
- `stopPane(sessionId)`; the real one is the existing stop path in
  `runner.js:3812`.
- `notifyOperator({ title, body })`; the real one is what `POST /api/notify`
  uses (`server/src/index.js:773`).
- `clock()`.

`pane-memory.js` exports `createPaneMemorySampler({ ports, settings })` with
`sample(session, host)` and `read(sessionId)` returning
`{ rssBytes, peakBytes, state: 'ok' | 'over-soft' | 'over-hard', sampledAt }`.

`spawn-guard.js` exports `createSpawnGuard({ settings, clock })` with
`acquire(sessionId, key)`, `release(sessionId, key)`, `reconcile(sessionId,
aliveKeys)`, `clear(sessionId)` and `read(sessionId)` returning
`{ alive, total }`.

Extension point: a second enforcement mode (`cgroup`) can replace
`memory-enforcer.js` behind the same decision input. It is out of scope.

## 5. Data model

No database. State and files:

| Where | Content | Lifetime |
|---|---|---|
| `am-config.json`, key `resourceGuard` | instance settings (section 7) | durable |
| session record, key `resourceGuard` | optional per-agent override of the same keys | durable |
| memory, per session | `rssBytes`, `peakBytes`, `state`, `sampledAt`, `softNotifiedAt`, `hardStage` | until the pane exits; peak resets on a new launch |
| memory, per session | spawn slots: a map of key to `{ acquiredAt, source }`, and `total` | until the pane exits |
| `$CLAUDE_CONFIG_DIR/settings.json` | AM hook entries, appended | durable, idempotent |
| `~/.vibe/hooks.toml` | one or two `[[hooks]]` tables whose name starts with `am-spawn-guard` | durable, idempotent |

A slot key is the CLI's own id for the spawn: Claude `tool_use_id`, Vibe
`tool_call_id`. Acquiring the same key twice counts once.

## 6. Key flows

**F1. Memory sample.**
1. Every `sampleIntervalSecs` the sampler walks each live host's tree from the
   PTY pid and sums the resident memory.
2. It stores the value and raises the peak.
3. At or above the soft limit the state is `over-soft`; the first time in a
   launch, AM sends one operator notification and logs it.
4. Below the soft limit the state returns to `ok`. A later crossing in the
   same launch does not notify again.
5. A process that vanishes during the walk is skipped. A walk that fails
   entirely keeps the last value and logs once per pane.

**F2. Hard limit.**
1. A sample at or above the hard limit sets `over-hard`, stage 1.
2. Stage 1: pick the descendant with the largest subtree memory that is not
   the CLI process and not an ancestor of it. Re-read its start time; if it
   matches, send `SIGTERM`. Log pid, command name and bytes. Notify the
   operator once.
3. Next sample: if the tree is below the hard limit, clear the stage.
4. If it is still at or above the hard limit, stage 2: stop the pane through
   the existing stop path and notify the operator.
5. If stage 1 finds no eligible descendant (the CLI itself holds the memory),
   go to stage 2 on the next sample, not at once.
6. With `enabled: false` stages 1 and 2 do nothing; the state is still
   reported.

**F3. Spawn acquire (Claude and Vibe).**
1. The CLI is about to call its spawn tool and runs the AM hook.
2. The hook posts `{ event: 'acquire', key, runId }` to the endpoint.
3. AM checks the run id, then counts live slots for the session. Nested
   spawns carry the same `AM_ID`, so they count in the same session.
4. Below the limit: AM records the slot, raises `total`, answers `allow`. The
   hook prints nothing and exits 0.
5. At the limit: AM answers `deny` with the reason text. The hook prints the
   CLI's deny JSON. The model reads the reason.
6. No answer within 3 s, a non-2xx status, or an unparseable body: the hook
   exits 0 with no output (allow) and writes one line to stderr.

**F4. Spawn release.**
1. On the CLI's subagent-finished event the hook posts `{ event: 'release',
   key, runId }`. Releasing an unknown key is a no-op.
2. Reconcile, Claude: on each memory sample AM reads the subagents roster. A
   slot whose subagent transcript has not been written for
   `staleSlotSecs` (default 900) and whose spawn tool call has a result in
   the parent transcript is released. This covers a crashed subagent and a
   missed stop event.
3. Reconcile, Vibe: a slot older than `staleSlotSecs` with no child process
   under the pane beyond the CLI is released. Assumption: it-1 confirms what
   evidence Vibe leaves; the rule is fixed there.
4. Pane exit: the host's exit handler clears every slot and the memory state.

**F5. Race: two acquires at the same time.** The endpoint handler is
synchronous between reading the count and recording the slot, so with 2 alive
and two concurrent requests exactly one is allowed.

**F6. Codex.** The managed config sets
`agents.max_concurrent_threads_per_session` to the instance limit at image
build. AM does not count Codex spawns in this version; the roster gives
`total`, and `alive` is reported as `null`.

## 7. Configuration

`resourceGuard` in `am-config.json`. No environment variable and no secret is
added.

| Key | Default | Valid |
|---|---|---|
| `enabled` | `true` | boolean |
| `maxLiveSubagents` | `3` | integer 1 to 32 |
| `memorySoftBytes` | `1610612736` (1.5 GiB) | integer, at least 268435456 |
| `memoryHardBytes` | `2684354560` (2.5 GiB) | integer, greater than `memorySoftBytes` |
| `sampleIntervalSecs` | `5` | integer 1 to 300 |
| `staleSlotSecs` | `900` | integer 60 to 86400 |

An invalid stored value keeps the last good settings and logs, as
`loadAgentPermissions` does (`server/src/config.js:257`). An invalid value in a
settings request is refused with HTTP 400. The session record may carry
`resourceGuard` with `maxLiveSubagents`, `memorySoftBytes` and
`memoryHardBytes`; missing keys fall back to the instance value.

## 8. HTTP API

| Route | Purpose | Notes |
|---|---|---|
| `POST /api/agents/:id/spawn-guard?from=<id>` | acquire or release a slot | body `{ event, key, runId }`; answer `{ decision: 'allow' | 'deny', reason?, alive, limit }`; needs `X-AM-Request: 1`; unknown session or stale run id answers `allow` with `counted: false` |
| `GET /api/agents/:id` and `GET /api/agents` | new field `resources` | `{ subagents: { alive, total, limit }, memory: { rssBytes, peakBytes, softBytes, hardBytes, state, sampledAt } }`; `alive` is `null` where AM cannot count; `memory` is `null` for a pane that is not running |
| existing settings routes | read and write `resourceGuard` | same route and validation style as `agentPermissions` (`server/src/index.js:2410`) |
| `PUT /api/agents/:id` (existing update route) | per-agent override | Assumption: the existing session update route accepts a new validated key; it-2 confirms the route |

No browser session or CSRF change: AM's API is local and uses the existing
request header rule.

## 9. Iterations

Every iteration: failing tests first, then the implementation, then its suites
from `server/` with `node ../scripts/run-suites.mjs <suite>`, and
`npm run verify` at the root before push. Each iteration is one commit set with
its own approval.

**it-0-approvals** - section 2. Completed 2026-12-22.

**it-1-probes** - Read-only, no code. In a scratch folder:
- Claude 2.1.353 with a temporary `--settings` file that logs hook payloads:
  record the `PreToolUse` payload for `Agent` (field names for the tool call
  id and `agent_id`), and whether `SubagentStop` fires for a subagent that
  finishes, one that errors, one that is interrupted, and a background one.
- Vibe 3.2.7 with a temporary user hook: record the spawn tool's name
  (`agents_spawn`, `agents.spawn` or `task`), the payload, which event fires
  when a subagent ends, and whether a subagent runs in the CLI process.
Write the results into section 1 of this plan and fix F4 step 3 and the Vibe
matcher. If Claude's `SubagentStop` does not fire on kill, the reconcile of F4
step 2 is the release for that case (already planned).

**it-2-guard-settings** - Tests first, new
`server/test/resource-guard-config.test.mjs`:
- "missing settings give the documented defaults" (REQ-11)
- "a hard limit not above the soft limit is refused" (REQ-11)
- "an unreadable settings file keeps the last good values" (REQ-11)
- "a per-agent override replaces only the keys it names" (REQ-12)
Implementation: `resource-guard-config.js`, wiring in the settings routes.

**it-3-memory-sampler** - Tests first, new `server/test/pane-memory.test.mjs`
with a fake `readProcessTree`:
- "the sample is the sum of the whole tree, grandchildren included" (REQ-1)
- "the peak keeps the highest sample of the launch" (REQ-1)
- "a tree at the soft limit marks the pane over budget and notifies once" (REQ-2)
- "a second crossing in the same launch does not notify again" (REQ-2)
- "a process that disappears during the walk is skipped" (REQ-1)
One test with the real `/proc` reader on a child the test starts itself.
Implementation: `pane-memory.js`, start and stop with the host in `runner.js`.

**it-4-hard-limit** - Tests first, new `server/test/memory-enforcer.test.mjs`:
- "over the hard limit the heaviest descendant that is not the CLI gets SIGTERM" (REQ-3)
- "the CLI process and its ancestors are never chosen" (REQ-3, REQ-5)
- "still over the limit on the next sample stops the pane" (REQ-4)
- "back under the limit clears the stage and stops nothing" (REQ-4)
- "a pid whose start time changed is not signalled" (REQ-5)
- "with the guard disabled nothing is signalled" (REQ-11)
Implementation: `memory-enforcer.js`.

**it-5-spawn-counter** - Tests first, new `server/test/spawn-guard.test.mjs`
and `server/test/spawn-guard-http.test.mjs`:
- "the 4th spawn is denied with the reason text" (REQ-6)
- "a nested spawn counts in the same session" (REQ-6)
- "a finished subagent releases its slot and the next spawn is allowed" (REQ-7)
- "the same key acquired twice counts once" (REQ-6)
- "pane exit clears every slot" (REQ-8)
- "a stale run id is allowed and not counted" (REQ-9)
- "two concurrent acquires at 2 alive allow exactly one" (REQ-6)
Implementation: `spawn-guard.js`, the endpoint, the exit hook in `runner.js`.

**it-6-claude-hook** - Tests first, new
`server/test/claude-spawn-guard-hook.test.mjs` (runs the script against a
local fixture server) and additions to the existing hook-install test:
- "a deny answer prints Claude's deny JSON with the reason" (REQ-6)
- "an allow answer prints nothing and exits 0" (REQ-6)
- "an unreachable AM allows the spawn and writes one stderr line" (REQ-9)
- "installing twice adds each entry once and keeps existing hooks" (REQ-10)
- "a slot whose subagent crashed is released by the roster reconcile" (REQ-7)
Implementation: `scripts/am-spawn-guard-hook.sh`, entries in
`installClaudeRepinHook`, the reconcile call from the sampler.

**it-7-vibe-hook** - Tests first, new
`server/test/vibe-spawn-guard-hook.test.mjs`:
- "a deny answer prints Vibe's deny JSON with the reason" (REQ-6)
- "an unreachable AM allows the spawn" (REQ-9)
- "the AM hook tables are added once and other tables are kept byte for byte" (REQ-10)
- "a hooks.toml that does not parse is left unchanged" (REQ-10)
Implementation: `scripts/am-vibe-spawn-guard-hook.sh`, a small installer that
appends the AM tables when their names are absent.

**it-8-codex-cap** - Test first, addition to the existing Codex requirements
test: "the managed config caps open subagent threads at the default limit"
(REQ-13). Implementation: one key in `codex-requirements.toml`. Assumption:
the key is accepted in the managed requirements file; if the installed Codex
rejects it there, this iteration is dropped and recorded.

**it-9-visibility** - Tests first, additions to `server/test/agent-list.test.mjs`
and a new `web/test/paneResources.test.mjs`:
- "an agent reports subagents alive and total, and memory now and at peak" (REQ-14)
- "a Cursor pane reports alive as null and still reports memory" (REQ-14)
- "the pane header shows alive of limit, total started, and memory" (REQ-15)
- "an over-budget pane shows the mark with a text label" (REQ-15)
Implementation: `resources` in the agent DTO, `web/src/api.ts`, the header.
The web change follows the `modern-web-guidance` skill.

**it-10-docs-verify** - Test first, addition to
`server/test/delegation-pipeline.test.mjs`: "a denied spawn in the child's
transcript leaves the delegation completed, not uncertain" (REQ-16). Then
`README.md` (settings, defaults, what each limit does, the fail-open rule), a
release guide in `docs/release_guides/`, `docs/development.md` for the hooks,
todo statuses here, `npm run verify`, and the manual run of section 10.

## 10. Verification summary

- Unit: settings, sampler, enforcer and counter with injected ports.
- Integration: the endpoint over HTTP; the two hook scripts against a fixture
  server; one real `/proc` read.
- Regression: delegation outcome with a denied spawn.
- Full: `npm run verify`.
- Manual: a prompt that asks for 6 parallel subagents, in a Claude pane and in
  a Vibe pane. Pass: `resources.subagents.alive` never exceeds 3 in a 1 s poll
  of `GET /api/agents/:id`, all 6 tasks finish, and the transcript shows the
  deny reason at least once. Then a pane that runs a process holding more than
  the soft limit: the pane is marked and one notification arrives.

## 11. Out of scope / future

- Per-pane cgroup with a kernel memory maximum, for deployments with a
  writable delegated cgroup tree.
- A host-wide limit: deny spawns and hold queued prompts when free memory is
  below a threshold.
- Separate limits for writing and read-only subagents.
- A Codex spawn hook and a live Codex count (no binary on this host).
- Cursor spawn hooks (the CLI does not start here and fired no hooks earlier).
- Subagent parsing for Cursor and Vibe transcripts.

## Requirements, acceptance criteria and traceability

EARS wording, one Gherkin scenario each, ISO/IEC 25010:2023 category in brackets.

- **REQ-1** The system shall sample, every `sampleIntervalSecs`, the resident
  memory of each running pane's whole process tree and keep the current value
  and the peak of the launch.
  - Scenario: *Given* a pane whose tree is a CLI of 200 MiB with a child of
    300 MiB and a grandchild of 100 MiB, *When* a sample runs, *Then* the
    current value is 600 MiB and the peak is at least 600 MiB. [Functional correctness]
- **REQ-2** WHEN a sample is at or above the soft limit, the system shall set
  the pane's memory state to `over-soft` and notify the operator once per
  launch.
  - Scenario: *Given* a soft limit of 1.5 GiB, *When* two samples in a row
    read 1.6 GiB, *Then* the state is `over-soft` and exactly one
    notification was sent. [Resource utilization]
- **REQ-3** WHEN a sample is at or above the hard limit, the system shall send
  `SIGTERM` to the descendant with the largest subtree memory that is neither
  the CLI process nor one of its ancestors.
  - Scenario: *Given* a pane over the hard limit with children of 1.8 GiB and
    0.4 GiB under the CLI, *When* the sample runs, *Then* only the 1.8 GiB
    child is signalled. [Fault tolerance]
- **REQ-4** IF the tree is still at or above the hard limit on the sample
  after REQ-3 acted, THEN the system shall stop the pane; otherwise it shall
  stop nothing more.
  - Scenario: *Given* a pane where the heaviest child was signalled, *When*
    the next sample is still over the hard limit, *Then* the pane is stopped
    and the operator is notified; *Given* the next sample is under the limit,
    *Then* the pane keeps running. [Fault tolerance]
- **REQ-5** The system shall signal only processes that descend from a PTY it
  started and whose start time matches the sample.
  - Scenario: *Given* a chosen pid whose start time differs at signal time,
    *When* the enforcer acts, *Then* no signal is sent. [Integrity]
- **REQ-6** WHEN a hook asks to start a subagent and the session already has
  `maxLiveSubagents` live subagents, nested ones included, the system shall
  answer `deny` with the reason `<n> subagents are alive; wait for one to
  finish, then retry.`; below the limit it shall answer `allow` and count the
  spawn.
  - Scenario: *Given* a session with 3 live subagents and a limit of 3,
    *When* a 4th spawn is requested, *Then* the answer is `deny` with the
    reason text and the count stays 3. [Functional correctness]
- **REQ-7** WHEN a subagent finishes, or its slot is found dead by the
  reconcile, the system shall release its slot.
  - Scenario: *Given* 3 live slots, *When* one subagent's stop event arrives,
    *Then* a new spawn is allowed; *Given* a slot whose subagent crashed and
    whose transcript is stale with a tool result in the parent, *When* the
    reconcile runs, *Then* that slot is released. [Recoverability]
- **REQ-8** WHEN a pane exits, the system shall clear every slot and the
  memory state of its session.
  - Scenario: *Given* a pane with 2 live slots, *When* its process exits,
    *Then* the session reports 0 alive. [Recoverability]
- **REQ-9** IF the hook gets no valid answer from AM within 3 seconds, or
  presents a run id that is not the pane's current one, THEN the spawn shall
  be allowed and the event logged.
  - Scenario: *Given* AM is not listening, *When* the Claude hook runs,
    *Then* it exits 0 with no decision output and one stderr line. [Fault tolerance]
- **REQ-10** The system shall add its hooks to a CLI's hook configuration
  without changing or removing any entry it did not write, and shall leave a
  file it cannot parse unchanged.
  - Scenario: *Given* a `hooks.toml` with a user hook, *When* AM installs its
    hook twice, *Then* the user hook is unchanged and the AM tables appear
    once. [Modifiability]
- **REQ-11** The system shall read `resourceGuard` settings with the defaults
  of section 7, refuse invalid values in a settings request, keep the last
  good values when the stored file is unreadable, and take no enforcing
  action while `enabled` is `false`.
  - Scenario: *Given* a request with `memoryHardBytes` below
    `memorySoftBytes`, *When* it is saved, *Then* the answer is HTTP 400 and
    the stored settings are unchanged. [Functional correctness]
- **REQ-12** WHERE a session carries its own `resourceGuard` keys, the system
  shall use them for that session and the instance values for the rest.
  - Scenario: *Given* an instance limit of 3 and a session override of 1,
    *When* that session requests a 2nd spawn, *Then* it is denied, and
    another session's 2nd spawn is allowed. [Functional appropriateness]
- **REQ-13** The Codex managed configuration shall cap concurrently open
  subagent threads per session at the default limit.
  - Scenario: *Given* the image's `codex-requirements.toml`, *When* it is
    parsed, *Then* `agents.max_concurrent_threads_per_session` is 3. [Resource utilization]
- **REQ-14** `GET /api/agents` and `GET /api/agents/:id` shall report, per
  agent, subagents alive, total started and the limit, and memory now, at
  peak, the limits and the state.
  - Scenario: *Given* a Claude pane that started 5 subagents with 2 alive,
    *When* the agent is read, *Then* `resources.subagents` is
    `{ alive: 2, total: 5, limit: 3 }` and `resources.memory.peakBytes` is at
    least `rssBytes`. [Functional completeness]
- **REQ-15** The pane header shall show subagents alive of the limit, the
  total started, memory now and at peak, and an over-budget mark that does
  not rely on colour alone.
  - Scenario: *Given* a pane with 2 of 3 alive, 5 started and state
    `over-soft`, *When* the header renders, *Then* it shows those numbers and
    a mark with a text label readable by a screen reader. [Operability; WCAG 1.4.1, 4.1.2]
- **REQ-16** A denied spawn recorded in a child's transcript shall not change
  the outcome of a `completion:"notify"` delegation.
  - Scenario: *Given* a Claude child whose transcript holds a denied spawn
    tool error and then a final answer, *When* the job is scanned, *Then* the
    outcome is `completed`. [Reliability]

Non-functional: the sampler reads `/proc` for every pane each interval; with
20 panes of 30 processes that is about 1200 small reads per 5 s, done
asynchronously so the event loop is not blocked. [Time behaviour]

| REQ | Scenario | Test file | Iteration |
|---|---|---|---|
| REQ-1 | "the current value is 600 MiB" | `server/test/pane-memory.test.mjs` | it-3 |
| REQ-2 | "exactly one notification was sent" | `server/test/pane-memory.test.mjs` | it-3 |
| REQ-3 | "only the 1.8 GiB child is signalled" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-4 | "the pane is stopped and the operator is notified" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-5 | "no signal is sent" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-6 | "the answer is `deny` with the reason text" | `server/test/spawn-guard.test.mjs`, `spawn-guard-http.test.mjs`, both hook tests | it-5, it-6, it-7 |
| REQ-7 | "a new spawn is allowed", "that slot is released" | `server/test/spawn-guard.test.mjs`, `claude-spawn-guard-hook.test.mjs` | it-5, it-6 |
| REQ-8 | "the session reports 0 alive" | `server/test/spawn-guard.test.mjs` | it-5 |
| REQ-9 | "exits 0 with no decision output" | both hook tests, `spawn-guard-http.test.mjs` | it-5, it-6, it-7 |
| REQ-10 | "the AM tables appear once" | `vibe-spawn-guard-hook.test.mjs`, the existing Claude hook-install test | it-6, it-7 |
| REQ-11 | "the answer is HTTP 400" | `server/test/resource-guard-config.test.mjs`, `memory-enforcer.test.mjs` | it-2, it-4 |
| REQ-12 | "it is denied, and another session's 2nd spawn is allowed" | `server/test/resource-guard-config.test.mjs`, `spawn-guard.test.mjs` | it-2, it-5 |
| REQ-13 | "`agents.max_concurrent_threads_per_session` is 3" | the existing Codex requirements test | it-8 |
| REQ-14 | "`{ alive: 2, total: 5, limit: 3 }`" | `server/test/agent-list.test.mjs` | it-9 |
| REQ-15 | "a mark with a text label" | `web/test/paneResources.test.mjs` | it-9 |
| REQ-16 | "the outcome is `completed`" | `server/test/delegation-pipeline.test.mjs` | it-10 |

## Assumptions and open questions

- Assumption: Claude's `PreToolUse` payload for the `Agent` tool carries a
  stable tool call id usable as the slot key, and `SubagentStop` carries
  enough to find that key (it-1 confirms; otherwise the key is `agent_id`
  joined through the roster's `toolUseId`).
- Assumption: Vibe 3.2.7's spawn tool is matched by one of `agents_spawn`,
  `agents.spawn` or `task`, and a post-tool or post-agent event marks the end
  of a subagent (it-1 confirms).
- Assumption: the Codex managed requirements file accepts the `agents` key
  (it-8; no Codex binary on this host to check).
- Assumption: the existing session update route can carry the per-agent
  override (it-2 confirms the route).
- Assumption: the name of the existing Claude hook-install test file and of
  the Codex requirements test file is looked up in it-6 and it-8; the
  traceability table names them by role until then.
- Open question: on a deployment where a process detaches from the pane's
  tree (`setsid`, double fork), its memory is not counted. Accept, or also
  match processes by `AM_RUN_ID` in their environment?
- Open question: should a pane that is `over-soft` also have new spawns
  denied? Not planned; it would join the two guards.
- Not done: roadmap link and work items; this repository has no roadmap file
  and no GitLab project.

---
name: Subagent and memory guard per session
overview: "Agent Manager (AM) guards every pane, whatever its prompts say. It samples the memory of each pane's process tree; a soft limit marks the pane and notifies; a hard limit, on agent panes only, stops the heaviest child and then the pane; a total limit across panes protects the container. A hook in Claude Code and Vibe asks AM before each subagent spawn, and AM denies it above 3 live subagents per session while the hook can reach AM. Codex gets its native thread cap at the default value. The API and the UI show subagents alive, total started, and memory now and at peak. Reason: an unattended run started 12 subagents with 4 writing at once, and prompt rules cannot stop that."
todos:
  - id: it-0-approvals
    content: "Approvals: decisions in section 2 accepted on 2026-12-22 and 2026-12-23; no new npm dependency"
    status: completed
  - id: it-1-probes
    content: "Read-only probes of the installed Claude 2.1.353 and Vibe 3.2.7 hook payloads; results in section 1. Done 2026-12-23"
    status: completed
  - id: it-2-guard-settings
    content: "resourceGuard settings: normalize, validate, defaults; kept by PUT /api/config; per-agent override route"
    status: pending
  - id: it-3-memory-sampler
    content: "Sample each pane's process-tree resident memory; current and peak; soft limit marks the pane and notifies once per launch"
    status: pending
  - id: it-4-hard-limit
    content: "Hard limit on agent panes and the total limit: SIGTERM then SIGKILL for the heaviest unprotected descendant, then stop the pane"
    status: pending
  - id: it-5-spawn-counter
    content: "Per-session spawn slots (pending, live) and the spawn-guard endpoint: acquire, start, stop, reconcile, clear on pane exit"
    status: pending
  - id: it-6-claude-hook
    content: "Claude hook script on PreToolUse (Agent|Task), SubagentStart, SubagentStop and Stop, limited to the pane's own CLI, installed append-only"
    status: pending
  - id: it-7-vibe-hook
    content: "Vibe hook script on pre_tool (agents.spawn), pre_agent and post_agent, limited to the pane's own CLI, merged into the user hooks.toml"
    status: pending
  - id: it-8-codex-cap
    content: "Codex native cap agents.max_concurrent_threads_per_session at the default limit in the managed config; dropped if Codex rejects the key"
    status: pending
  - id: it-9-visibility
    content: "API fields on GET /api/agents and GET /api/agents/:id; terminal pane header and Settings group"
    status: pending
  - id: it-10-docs-verify
    content: "README, ADR, release guide, delegation regression test, full npm run verify, manual runs in a Claude pane and a Vibe pane"
    status: pending
isProject: false
---

# Subagent and memory guard per session

Plan written with the `feature-plan` skill (`:create`) on 2026-12-22 and
revised on 2026-12-23 after `:check` round 1
(`docs/plans/reviews/subagent_memory_guard.review.md`). The decisions in
section 2 are accepted; the plan as a whole is a draft until a clean `:check`
and a human approval of that review.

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
  environment. A first launch is `exec <cli>`, so the PTY root is the CLI. A
  resumed launch is `<cont> || exec <run>` (`runner.js:2386`), so the PTY root
  is bash and the CLI is its direct child.
- **Hooks today.** `installClaudeRepinHook` (`server/src/runner.js:1506`)
  appends AM entries to `$CLAUDE_CONFIG_DIR/settings.json` and leaves other
  entries alone; it returns early when its known hooks are present
  (`runner.js:1535`). The existing hook admits only the pane's own Claude
  process (`scripts/am-claude-approval-hook.sh:16-26`). Codex has one managed
  hook (`codex-requirements.toml`, copied at image build, `Dockerfile:87`). AM
  installs nothing for Vibe or Cursor.
- **Host.** Linux only, in a container, `docker-init` as PID 1, no systemd.
  cgroup v2 is mounted read-only, the server runs as uid 1000 with no
  capabilities, `mkdir /sys/fs/cgroup/x` fails. The container's `memory.max`
  is 6 GiB. A per-pane cgroup is not possible here.
- **Subagent parsing.** `subagentRoster` (`server/src/traces.js:3840`) lists
  Claude subagents from `subagents/agent-*.meta.json` and Codex subagent
  rollouts. It has no alive or finished state, and its comment warns that a
  live subagent can be silent for 601 s (`traces.js:3835`). Cursor and Vibe
  subagents are not parsed.
- **Settings.** `PUT /api/config` rebuilds the settings from a fixed list of
  keys and replaces the whole resource (`server/src/index.js:2402-2425`).
  The only session update route is `PUT /api/sessions/:id`, which accepts a
  name only (`index.js:3979`).
- **Stop.** `stop()` signals the PTY process and escalates to `SIGKILL`
  (`runner.js:3810-3836`); it refuses a bound shared Codex task with a 409
  (`runner.js:3812`).
- **Delegations.** `server/src/delegation-scan.js:40` fails a Claude job only
  on a `result` record with `is_error`; line 29 skips sidechain records and
  line 39 treats a `tool_result` as progress.
- **Codex.** Not installed on this host. Docs name a native setting
  `agents.max_concurrent_threads_per_session`.
- **Cursor.** The installed binary does not start, and `docs/cursor-agent.md`
  records that no hook fired in the version tested earlier.

Probe results of 2026-12-23 (it-1; headless runs in a scratch folder with a
logging hook, nothing in the repository changed):

- **Claude 2.1.353.**
  - `PreToolUse` for the `Agent` tool carries `tool_use_id` and `tool_input`,
    and no `agent_id` at top level. A deny by `hookSpecificOutput` with
    `permissionDecision: "deny"` blocks the call; the model reported the
    reason.
  - `SubagentStart` fires right after an allowed `PreToolUse` and carries
    `agent_id` and `agent_type`, and no `tool_use_id`.
  - `SubagentStop` carries `agent_id`, for a foreground and for a background
    subagent.
  - A denied spawn produces `PreToolUse` only: no `SubagentStart`, no
    `PostToolUse`.
  - `PostToolUse` for `Agent` carries `tool_use_id` and
    `tool_response.agentId`; a background spawn returns at once with
    `status: "async_launched"`.
  - `Stop` (the main agent's turn ended) carries `background_tasks`, a list of
    `{ id, type: "subagent", status }` for the subagents still running, where
    `id` is the `agent_id`.
  - Not observed: `SubagentStop` for a subagent that is killed or interrupted.
    The `Stop` list covers that case (F4).
- **Vibe 3.2.7.**
  - The spawn tool is `agents.spawn`. `pre_tool` carries `tool_name`,
    `tool_call_id`, `session_id` and `parent_session_id`.
  - The child fires `pre_agent` with its own `session_id` and a
    `parent_session_id` equal to the root session, then `post_agent` with the
    same ids when its turn ends. The root's own `pre_agent` and `post_agent`
    have `parent_session_id: null`.
  - `post_tool` for `agents.spawn` fires before the child ends, so it cannot
    be the release.
  - A project `.vibe/hooks.toml` loaded with `--trust`.
  - Not observed: whether a child runs in the CLI process, and what fires when
    a child is cancelled. The design does not depend on either (F4).

Intended outcome: while the hook can reach AM, a session cannot have more live
subagents than its limit; an agent pane over its memory hard limit is cut back
or stopped; the container's memory is protected by a total; the operator sees
alive, total and memory per pane.

Known limits, stated up front:

- The subagent limit is best effort when the hook cannot reach AM (accepted
  decision). AM counts and shows those unguarded spawns.
- Claude subagents run inside the CLI process
  (`scripts/am-claude-approval-hook.sh:17`), so their own memory is the CLI's.
  The first hard-limit stage reaches tool processes (test runner, typecheck,
  language server), which were the load in the incident.
- A process that leaves the pane's process tree (`setsid`, double fork) is not
  counted and not stopped.
- The Codex cap is the default value fixed at image build. It does not follow
  the setting or the per-agent override.

## 2. Agreed decisions

| Topic | Decision |
|---|---|
| Hard-limit action | Accepted 2026-12-22: stop the heaviest descendant that is not the CLI; if the tree is still over the hard limit afterwards, stop the pane |
| Hook cannot reach AM | Accepted 2026-12-22: allow the spawn and log it |
| Default memory budget | Accepted 2026-12-22: soft 1.5 GiB, hard 2.5 GiB per pane |
| CLI scope | Accepted 2026-12-22: hooks for Claude and Vibe; Codex gets the native cap; Cursor has the memory budget only |
| Panes the hard limit acts on | Accepted 2026-12-23: agent CLIs only. A shell pane is sampled, marked and notified; AM never stops anything in it |
| Total limit | Accepted 2026-12-23: when the sum over all panes passes a total (default 4.5 GiB), AM runs the hard-limit action on the heaviest agent pane and denies new spawns until the sum is back under it |
| Default subagent limit | 3 live subagents per session, nested ones included (from the task) |
| Deny text | `<alive> subagents are alive; wait for one to finish, then retry.` with the live count |
| Deny text, total limit | `Host memory is over its limit; wait, then retry.` |
| Per-pane cgroup | Not built. Named as the extension point (section 11) |
| Memory measure | Sum of `VmRSS` over the tree. It counts shared pages more than once; accepted, because the budget is a guard, not accounting |
| Sample interval | 5 s, configurable |
| Where settings live | `resourceGuard` in `am-config.json`, beside `agentPermissions`; per-agent override on the session record |
| Counter storage | In memory. A server restart ends every local PTY (`runner.js:3928`), so the count restarts at 0. Remote agents have no local PTY and are not guarded |
| Guard disabled | `resourceGuard.enabled: false`: no signal, no pane stop, no deny. Sampling, counting and the API fields stay |
| Panes already running when the hooks are installed | Guarded from their next launch; the README says so |
| New dependencies | None |

## 3. Security principles

- AM signals only processes that are descendants of a PTY it started, found by
  walking `/proc` from the PTY pid. Immediately before each signal it reads
  the pid's start time again and sends nothing when it differs from the
  sample. A small window between that read and the signal remains; it is
  accepted.
- The PTY root and, when the root is a shell wrapper, its direct children are
  protected: stage 1 never signals them. They end only when the pane is
  stopped.
- AM never signals anything in a pane that is not an agent CLI, and never in a
  bound shared Codex task or a remote agent.
- The spawn-guard endpoint trusts nothing in the hook payload except as data.
  The session is the `:id` in the path, and the caller must present the pane's
  current `AM_RUN_ID`; a stale or missing run id gets `allow` and a log line,
  never a count change.
- The endpoint requires `X-AM-Request: 1` like every other write.
- The hook scripts act only for the pane's own CLI process: a nested CLI
  started through a shell tool inherits `AM_ID` and must not take slots.
- Hook installation is additive. AM never rewrites or removes a hook it did
  not write. A settings file that does not parse is left alone.
- No secret is added. No hook prints an environment variable.
- A guard fault (endpoint down, hook crash, sampler error, a refused stop)
  never stops a run and never throws out of a timer.

## 4. Architecture

New files, each under the 300-line and 50-line-per-function limits:

```
server/src/resource-guard-config.js  normalize, validate, merge the override
server/src/pane-memory.js            process tree walk, RSS sum, peak, limit state
server/src/memory-enforcer.js        stage decisions, protected set, signal port
server/src/spawn-guard.js            per-session slots: acquire, start, stop, reconcile
scripts/am-spawn-guard-hook.sh       Claude hook
scripts/am-vibe-spawn-guard-hook.sh  Vibe hook
```

Changed files: `server/src/runner.js` (start and stop the sampler with the
host, clear state on exit, install the hooks), `server/src/index.js`
(endpoint, override route, API fields, `resourceGuard` in `normalizeAmConfig`
and `PUT /api/config`), `codex-requirements.toml`, `web/src/api.ts`
(`AmConfig`, agent type), `web/src/components/SettingsView.tsx`,
`web/src/components/TerminalPane.tsx`, `README.md`.

Ports, injected so tests need no real processes:

- `readProcessTree(rootPid)` returns `[{ pid, ppid, startTime, rssBytes, comm }]`.
  The real one reads `/proc/<pid>/stat` and `/proc/<pid>/status`
  asynchronously; the walk reuses the approach of
  `server/src/antigravity.js:418`.
- `signalProcess(pid, signal)`; the real one is `process.kill`.
- `stopPane(sessionId)`; the real one is `stop()` in `runner.js:3810`. The
  enforcer catches what it throws and logs it.
- `notifyOperator({ title, body })`; the real one calls `sendToAll`
  (`server/src/push.js:59`) directly, not the rate-limited HTTP route. With no
  subscribed device the message is only logged.
- `clock()`.

Protected set (`memory-enforcer.js`): the PTY root pid; plus, when the root's
command name is `bash` or `sh`, every direct child of the root. This matches
both launch shapes of section 1 and the existing check
`pidIsPaneRootOrDirectChild` (`runner.js:1611`). Ancestors of a protected pid
are protected by construction.

`pane-memory.js` exports `createPaneMemorySampler({ ports, settings })` with
`sample(session, host)`, `read(sessionId)` returning
`{ rssBytes, peakBytes, state: 'ok' | 'over-soft' | 'over-hard', sampledAt }`,
and `total()` returning `{ rssBytes, state: 'ok' | 'over-total' }`. It samples
every session that has a local PTY host. A bound shared Codex task and a
remote agent have none and are skipped.

`spawn-guard.js` exports `createSpawnGuard({ settings, clock })` with
`acquire`, `start`, `stop`, `reconcile`, `clear` and `read` (section 6).

Extension point: a second enforcement mode (`cgroup`) can replace
`memory-enforcer.js` behind the same decision input. It is out of scope.

## 5. Data model

No database. State and files:

| Where | Content | Lifetime |
|---|---|---|
| `am-config.json`, key `resourceGuard` | instance settings (section 7) | durable |
| session record, key `resourceGuard` | optional per-agent override | durable |
| memory, per session | `rssBytes`, `peakBytes`, `state`, `sampledAt`, `softNotifiedAt`, `hardStage`, `signalled` | until the pane exits; all reset on a new launch |
| memory, per session | pending slots: key to `{ acquiredAt }` | until bound, expired or cleared |
| memory, per session | live slots: key to `{ startedAt, lastSeenAt }` | until stopped, reconciled or cleared |
| memory, per session | `total` (subagents started), `unguardedAllows` | until the pane exits |
| `$CLAUDE_CONFIG_DIR/settings.json` | AM hook entries, appended | durable, idempotent |
| `~/.vibe/hooks.toml` | `[[hooks]]` tables whose name starts with `am-spawn-guard` | durable, idempotent |

Slot keys, from the probes:

| CLI | Pending key (acquire) | Live key (start, stop) |
|---|---|---|
| Claude | `tool_use_id` of the `Agent` call | `agent_id` |
| Vibe | `tool_call_id` of the `agents.spawn` call | the child's `session_id` |

The pending key and the live key are different ids and no event carries both
at the start. A start therefore binds the oldest pending slot of the session
(first in, first out). The count is exact either way, because every pending
slot and every live slot counts once.

`alive` is pending slots plus live slots. `total` rises at a start, not at an
acquire, so a spawn that never ran is not counted.

## 6. Key flows

**F1. Memory sample.**
1. Every `sampleIntervalSecs` the sampler walks each local PTY host's tree
   from the PTY pid and sums the resident memory.
2. It stores the value and raises the peak.
3. At or above the soft limit the state is `over-soft`; the first time in a
   launch AM sends one operator notification and logs it. A new launch resets
   `softNotifiedAt`.
4. Below the soft limit the state returns to `ok`. A later crossing in the
   same launch does not notify again.
5. A process that vanishes during the walk is skipped. A walk that fails
   entirely keeps the last value, takes no enforcing action for that pane in
   that sample, and logs once per pane.
6. The sampler adds up all panes. At or above `memoryTotalBytes` the total
   state is `over-total`.

**F2. Hard limit (agent panes only).** A pane is a target when it runs an
agent CLI (not `shell`, `files`, `trace`, `remote`, not a bound shared Codex
task), `enabled` is true, and either its own sample is at or above its hard
limit, or the total state is `over-total` and it is the agent pane with the
largest tree.
1. Stage 1: pick the unprotected descendant with the largest subtree memory.
   Re-read its start time; if it matches, send `SIGTERM`. Log pid, command
   name and bytes. Notify the operator once per launch for stage 1.
2. If that process is still alive `killGraceSecs` (5 s) later with the same
   start time, send `SIGKILL`.
3. Next sample after the grace: if the pane is no longer a target, clear the
   stage. Nothing more is stopped.
4. If it is still a target, stage 2: record the pane's descendants, stop the
   pane through `stopPane`, and notify the operator. After the stop
   escalation (`stopEscalateMs`), any recorded descendant that is still alive
   with the same start time gets `SIGKILL`.
5. If stage 1 finds no unprotected descendant (the CLI itself holds the
   memory), nothing is signalled in that sample and stage 2 runs on the next
   sample if the pane is still a target.
6. A `stopPane` that throws is logged; the stage is cleared so the next
   sample starts again.
7. A shell pane over its hard limit reports `over-hard` and is notified once;
   nothing in it is signalled.

**F3. Spawn acquire (Claude `PreToolUse`, Vibe `pre_tool`).**
1. The hook checks that it runs in the pane's own CLI (F7), then posts
   `{ event: 'acquire', key, runId }`.
2. AM checks the run id. It first drops pending slots older than
   `pendingSlotSecs` (30 s, fixed).
3. With `enabled` false: AM records the pending slot and answers `allow`.
4. With the total state `over-total`: AM answers `deny` with the total-limit
   text and records nothing.
5. With `alive` below the session's limit: AM records the pending slot and
   answers `allow`. The hook prints nothing and exits 0.
6. Otherwise AM answers `deny` with the deny text. The hook prints the CLI's
   deny output. The model reads the reason.
7. The same pending key acquired twice counts once.
8. No answer within 3 s, a non-2xx status, or an unparseable body: the hook
   exits 0 with no output (allow), writes one line to stderr, and tries one
   `{ event: 'unguarded' }` post with a 1 s limit so AM can count it when it
   is back.

**F4. Start, stop, reconcile.**
1. Start (Claude `SubagentStart`, Vibe child `pre_agent`): the hook posts
   `{ event: 'start', key }`. AM removes the oldest pending slot, records a
   live slot under `key`, and raises `total`. With no pending slot (it
   expired while a permission prompt was open, or the acquire was unguarded)
   AM records the live slot all the same: a running subagent always counts.
   A start for a key that is already live changes nothing but `lastSeenAt`.
2. Stop (Claude `SubagentStop`, Vibe child `post_agent`): the hook posts
   `{ event: 'stop', key }`. AM removes the live slot. An unknown key is a
   no-op.
3. Never started: a pending slot with no start within `pendingSlotSecs` is
   dropped (another hook denied the call, the user refused the permission
   prompt, the agent type was invalid).
4. Reconcile, Claude: on `Stop` the hook posts `{ event: 'reconcile',
   aliveKeys }` with the ids of `background_tasks` entries of type `subagent`
   and status `running`. AM drops every live slot whose key is not in the
   list and that started more than 10 s ago. This covers a subagent that was
   killed or interrupted without a stop event.
5. Reconcile, Vibe: a child that gets another message fires `pre_agent`
   again, which renews `lastSeenAt` and re-creates a dropped slot (step 1).
   On the root's `post_agent` nothing is dropped, because a child may still
   run.
6. Last resort, both CLIs: a live slot whose `lastSeenAt` is older than
   `staleSlotSecs` (default 1800) is dropped, at most once a minute, not per
   sample. For Claude `lastSeenAt` is renewed from the roster's `lastWroteAt`
   for that `agent_id`; the lower bound of the setting (900) is above the
   longest measured silence of a live subagent (601 s).
7. Pane exit: the host's exit handler clears every slot, the counters and the
   memory state.

**F5. Race: two acquires at the same time.** The endpoint handler is
synchronous between reading the count and recording the slot, so with 2 alive
and two concurrent requests exactly one is allowed.

**F6. Codex.** `codex-requirements.toml` sets
`agents.max_concurrent_threads_per_session = 3`, the default limit, at image
build. AM does not count Codex spawns: `total` comes from the roster, `alive`
is `null`.

**F7. Hook scope.** Each hook script exits 0 at once, before any request,
unless `AM_ID`, `AM_RUN_ID`, `AM_PANE_PID` and `AM_PORT` are set, `AM_CLI`
names its own CLI, and the CLI process that runs the hook is `AM_PANE_PID` or
a direct child of it. The Claude script reuses the test of
`scripts/am-claude-approval-hook.sh:19-26` (`CLAUDE_CODE_ENTRYPOINT` is `cli`,
`CLAUDE_PID`). The Vibe script applies the same test to its parent process.
A `claude -p` or `vibe -p` that an agent starts through a shell tool, and a
CLI run outside AM, therefore take no slot.

**F8. Hook installation.** The Claude entries get their own presence check,
separate from the early return for the existing hooks. Vibe: AM appends its
tables to `~/.vibe/hooks.toml` when no table with their names exists; a file
that does not parse is left unchanged and logged. Both run at server start.

## 7. Configuration

`resourceGuard` in `am-config.json`. No environment variable and no secret is
added.

| Key | Default | Valid |
|---|---|---|
| `enabled` | `true` | boolean |
| `maxLiveSubagents` | `3` | integer 1 to 32 |
| `memorySoftBytes` | `1610612736` (1.5 GiB) | integer, at least 268435456 |
| `memoryHardBytes` | `2684354560` (2.5 GiB) | integer, greater than `memorySoftBytes` |
| `memoryTotalBytes` | `4831838208` (4.5 GiB) | integer, at least `memoryHardBytes` |
| `sampleIntervalSecs` | `5` | integer 2 to 300 |
| `staleSlotSecs` | `1800` | integer 900 to 86400 |

Fixed in code, not settings: `pendingSlotSecs` 30, `killGraceSecs` 5, hook
request limit 3 s.

`PUT /api/config` validates `resourceGuard` and answers HTTP 400 for an
invalid value. A request that omits the key keeps the stored value, so a save
from a client that does not know the key cannot reset the guard. An invalid
stored value keeps the last good settings and logs, as `loadAgentPermissions`
does (`server/src/config.js:257`).

The per-agent override holds `maxLiveSubagents`, `memorySoftBytes` and
`memoryHardBytes`; missing keys fall back to the instance value. The same
rules apply to the merged result.

## 8. HTTP API

| Route | Purpose | Notes |
|---|---|---|
| `POST /api/agents/:id/spawn-guard` | slot events from the hooks | body `{ event: 'acquire' | 'start' | 'stop' | 'reconcile' | 'unguarded', key?, aliveKeys?, runId }`; answer `{ decision: 'allow' | 'deny', reason?, alive, limit, counted }`; needs `X-AM-Request: 1` (403 `request-not-allowed` without it); unknown session or stale run id answers `allow` with `counted: false`. No `from`: the caller is the pane itself, named by `:id` and proven by `runId` |
| `PUT /api/agents/:id/resource-guard?from=<id>` | set or clear the per-agent override | body `{ maxLiveSubagents?, memorySoftBytes?, memoryHardBytes? }` or `null` to clear; 400 for an invalid value, 404 for an unknown agent; `from` is attribution for the operation log, as on other agent writes |
| `GET /api/agents/:id` and `GET /api/agents` | new field `resources` per agent | see below |
| `GET /api/agents` | new top-level field `resourceGuard` | `{ totalRssBytes, totalBytes, state: 'ok' | 'over-total' }` |
| `GET /api/config`, `PUT /api/config` | read and write `resourceGuard` | section 7 |

`resources` per agent:

```json
{
  "subagents": { "alive": 2, "total": 5, "limit": 3, "unguardedAllows": 0 },
  "memory": { "rssBytes": 0, "peakBytes": 0, "softBytes": 0, "hardBytes": 0,
              "state": "ok", "sampledAt": "<ISO UTC>" }
}
```

- `alive`: a number for Claude and Vibe panes; `null` for every other CLI.
- `total`: Claude and Vibe from the guard, Codex from the roster, `null` for
  every other CLI.
- `memory` is `null` for a session with no local PTY host.

No browser session or CSRF change: AM's API is local and uses the existing
request header rule.

## 9. Iterations

Every iteration: failing tests first, then the implementation, then its suites
from `server/` with `node ../scripts/run-suites.mjs <suite>`, and
`npm run verify` at the root before push. Each iteration is one commit set with
its own approval.

**it-0-approvals** - section 2. Completed 2026-12-23.

**it-1-probes** - Completed 2026-12-23, results in section 1. No code.

**it-2-guard-settings** - Tests first, new
`server/test/resource-guard-config.test.mjs` (unit) and
`server/test/resource-guard-api.test.mjs` (HTTP):
- "missing settings give the documented defaults" (REQ-11)
- "a hard limit not above the soft limit is refused" (REQ-11)
- "a total limit below the hard limit is refused" (REQ-11)
- "an unreadable settings file keeps the last good values" (REQ-11)
- "a per-agent override replaces only the keys it names" (REQ-12)
- "PUT /api/config with an invalid resourceGuard answers 400 and stores nothing" (REQ-11)
- "a settings save that omits resourceGuard keeps the stored value" (REQ-17)
- "a settings save round-trips resourceGuard" (REQ-17)
- "the override route stores a valid override, refuses an invalid one with 400, and null clears it" (REQ-12)
Implementation: `resource-guard-config.js`, `normalizeAmConfig` and
`PUT /api/config` in `index.js`, the override route.

**it-3-memory-sampler** - Tests first, new `server/test/pane-memory.test.mjs`
with a fake `readProcessTree`:
- "the sample is the sum of the whole tree, grandchildren included" (REQ-1)
- "the peak keeps the highest sample of the launch and resets on a new launch" (REQ-1)
- "a tree at the soft limit marks the pane over budget and notifies once" (REQ-2)
- "a second crossing in the same launch does not notify again; a new launch notifies again" (REQ-2)
- "a process that disappears during the walk is skipped" (REQ-1)
- "a walk that fails keeps the last value and reports no new state" (REQ-18)
- "a session with no local PTY host is not sampled" (REQ-1)
- "the total is the sum over all panes and turns over-total at the total limit" (REQ-19)
One test with the real `/proc` reader on a child the test starts itself.
Implementation: `pane-memory.js`, start and stop with the host in `runner.js`.

**it-4-hard-limit** - Tests first, new `server/test/memory-enforcer.test.mjs`,
with trees in both launch shapes (root is the CLI; root is bash with the CLI
as its child):
- "over the hard limit the heaviest unprotected descendant gets SIGTERM" (REQ-3)
- "the PTY root is never chosen; with a bash root its direct children are never chosen" (REQ-3, REQ-5)
- "a process still alive after the grace gets SIGKILL" (REQ-3)
- "still a target on the next sample stops the pane and notifies the operator" (REQ-4)
- "back under the limit clears the stage and stops nothing" (REQ-4)
- "with no unprotected descendant nothing is signalled and the pane is stopped on the next sample" (REQ-4)
- "descendants that survive the pane stop get SIGKILL" (REQ-4)
- "a pid whose start time changed is not signalled" (REQ-5)
- "a shell pane over the hard limit is reported and nothing is signalled" (REQ-20)
- "a stop that throws is logged and the sampler keeps running" (REQ-20)
- "over the total limit the heaviest agent pane is the target, a heavier shell pane is not" (REQ-19)
- "with the guard disabled nothing is signalled or stopped" (REQ-11)
Implementation: `memory-enforcer.js`.

**it-5-spawn-counter** - Tests first, new `server/test/spawn-guard.test.mjs`
and `server/test/spawn-guard-http.test.mjs`:
- "the 4th spawn is denied with the reason text and the live count" (REQ-6)
- "a nested spawn counts in the same session" (REQ-6)
- "the same pending key acquired twice counts once" (REQ-6)
- "two concurrent acquires at 2 alive allow exactly one" (REQ-6)
- "a session override of 1 denies its 2nd spawn while another session's 2nd is allowed" (REQ-12)
- "with the guard disabled the 4th spawn is allowed and still counted" (REQ-11)
- "a start binds the oldest pending slot and raises the total" (REQ-7)
- "a start with no pending slot still counts as alive" (REQ-7)
- "a stop releases the slot and the next spawn is allowed" (REQ-7)
- "a pending slot with no start is dropped after 30 s and was never counted in the total" (REQ-7)
- "a reconcile drops live slots that are not in the alive list" (REQ-7)
- "a live slot silent for staleSlotSecs is dropped; one seen 601 s ago is kept" (REQ-7)
- "pane exit clears every slot" (REQ-8)
- "a stale run id is allowed and not counted" (REQ-9)
- "an unguarded event raises unguardedAllows" (REQ-9)
- "over the total limit an acquire is denied with the total-limit text" (REQ-19)
- "a request without X-AM-Request is refused with 403" (REQ-21)
Implementation: `spawn-guard.js`, the endpoint, the exit hook in `runner.js`.
Time is the injected clock; no test waits on real time.

**it-6-claude-hook** - Tests first, new
`server/test/claude-spawn-guard-hook.test.mjs` (runs the script against a
local fixture server, with the probe payloads of section 1 as fixtures) and
additions to `server/test/repin.test.mjs`, which already covers
`installClaudeRepinHook`:
- "PreToolUse posts acquire with the tool_use_id; a deny answer prints Claude's deny JSON with the reason" (REQ-6)
- "an allow answer prints nothing and exits 0" (REQ-6)
- "SubagentStart posts start and SubagentStop posts stop with the agent_id" (REQ-7)
- "Stop posts reconcile with the running subagent ids of background_tasks" (REQ-7)
- "an unreachable AM allows the spawn, writes one stderr line and exits 0" (REQ-9)
- "a Claude process that is not the pane's own posts nothing" (REQ-22)
- "installing twice adds each entry once and keeps existing hooks" (REQ-10)
- "the new entries are added when the older AM hooks are already present" (REQ-10)
- "a settings.json that does not parse is left unchanged" (REQ-10)
Implementation: `scripts/am-spawn-guard-hook.sh`, entries and their own
presence check in `installClaudeRepinHook`, `lastSeenAt` from the roster.

**it-7-vibe-hook** - Tests first, new
`server/test/vibe-spawn-guard-hook.test.mjs`, with the probe payloads as
fixtures:
- "pre_tool for agents.spawn posts acquire; a deny answer prints Vibe's deny JSON with the reason" (REQ-6)
- "pre_tool for another tool posts nothing" (REQ-6)
- "a child pre_agent posts start and a child post_agent posts stop with the child session id" (REQ-7)
- "the root's own pre_agent and post_agent post nothing" (REQ-7)
- "an unreachable AM allows the spawn" (REQ-9)
- "a vibe process that is not the pane's own posts nothing" (REQ-22)
- "the AM hook tables are added once and other tables are kept byte for byte" (REQ-10)
- "a hooks.toml that does not parse is left unchanged" (REQ-10)
Implementation: `scripts/am-vibe-spawn-guard-hook.sh`, the installer. The
hook tables are non-strict, so a hook failure allows the call.

**it-8-codex-cap** - Test first, addition to `server/test/repin.test.mjs`,
which already reads `codex-requirements.toml` (line 245): "the managed config
caps open subagent threads at 3" (REQ-13). Implementation: one key in
`codex-requirements.toml`. Assumption: Codex accepts the key in the managed
requirements file. If a Codex binary is available and rejects it, this
iteration is dropped, REQ-13 is removed, and the overview and README are
corrected in the same commit.

**it-9-visibility** - Tests first, additions to
`server/test/agent-list.test.mjs` and new `web/test/paneResources.test.mjs`
and `web/test/resourceGuardSettings.test.mjs`:
- "a Claude agent reports subagents alive, total, limit and unguarded allows, and memory now and at peak" (REQ-14)
- "a Cursor pane reports alive and total as null and still reports memory" (REQ-14)
- "a session with no local PTY reports memory as null" (REQ-14)
- "the list reports the total across panes and its state" (REQ-14)
- "the pane header shows alive of limit, total started, and memory now and at peak" (REQ-15)
- "a null count is shown as 'not counted'" (REQ-15)
- "an over-budget pane shows the mark with a text label" (REQ-15)
- "the Settings group saves valid values and shows the server's error for invalid ones" (REQ-17)
Implementation: `resources` in the agent DTO, `web/src/api.ts`,
`TerminalPane.tsx`, a "Resource guard" group in `SettingsView.tsx`. The
per-agent override has no UI in this version; it is set through the API. The
web change follows the `modern-web-guidance` skill.

**it-10-docs-verify** - Test first, addition to
`server/test/delegation-pipeline.test.mjs`: "a denied spawn in the child's
transcript leaves the delegation completed, not uncertain" (REQ-16). Then:
- `README.md`: settings and defaults, what each limit does, the fail-open
  rule, the known limits of section 1, relaunch to guard a running pane.
- `docs/adr/0001-resource-guard.md`: `/proc` sampling in place of a cgroup,
  fail-open hooks, AM as the counter.
- A release guide in `docs/release_guides/`; `docs/development.md` for the
  hooks; todo statuses here.
- `npm run verify` and the manual runs of section 10.
No privacy notice: no personal data is added.

## 10. Verification summary

- Unit: settings, sampler, enforcer and slots with injected ports and clock.
- Integration: the endpoint and the settings routes over HTTP; the two hook
  scripts against a fixture server with the recorded probe payloads; one real
  `/proc` read.
- Regression: delegation outcome with a denied spawn.
- Full: `npm run verify`.
- Manual 1: a prompt that asks for 6 parallel subagents, in a Claude pane and
  in a Vibe pane. Pass: `resources.subagents.alive` never exceeds 3 in a 1 s
  poll of `GET /api/agents/:id`, all 6 tasks finish, the transcript shows the
  deny reason at least once, and `alive` is 0 at the end.
- Manual 2: in an agent pane, have the agent start a process that holds more
  than the soft limit: the pane is marked and one notification arrives.
- Manual 3: with the hard limit lowered to 600 MiB for one agent through the
  override route, have the agent start a process that holds 800 MiB: that
  process is stopped, the pane keeps running, the stage clears.
- Manual 4: the same in a shell pane: the pane is marked and nothing is
  stopped.

## 11. Out of scope / future

- Per-pane cgroup with a kernel memory maximum, for deployments with a
  writable delegated cgroup tree.
- Holding queued prompts while the total is over its limit.
- Separate limits for writing and read-only subagents.
- A Codex spawn hook, a live Codex count, and a Codex cap that follows the
  setting (no binary on this host).
- Cursor spawn hooks (the CLI does not start here and fired no hooks earlier).
- Subagent parsing for Cursor and Vibe transcripts.
- Counting processes that left the pane's tree.
- A UI for the per-agent override.
- A limit on how fast a model retries a denied spawn.

## Requirements, acceptance criteria and traceability

EARS wording, one Gherkin scenario each, ISO/IEC 25010:2023 category in brackets.

- **REQ-1** The system shall sample, every `sampleIntervalSecs`, the resident
  memory of the whole process tree of each session that has a local PTY host,
  and keep the current value and the peak of the launch.
  - Scenario: *Given* a pane whose tree is a CLI of 200 MiB with a child of
    300 MiB and a grandchild of 100 MiB, *When* a sample runs, *Then* the
    current value is 600 MiB and the peak is at least 600 MiB. [Functional correctness]
- **REQ-2** WHEN a sample is at or above the soft limit, the system shall set
  the pane's memory state to `over-soft` and notify the operator once per
  launch.
  - Scenario: *Given* a soft limit of 1.5 GiB, *When* two samples in a row
    read 1.6 GiB, *Then* the state is `over-soft` and exactly one
    notification was sent. [Resource utilization]
- **REQ-3** WHEN an agent pane is a hard-limit target, the system shall send
  `SIGTERM` to the unprotected descendant with the largest subtree memory,
  and `SIGKILL` if that process is still alive 5 seconds later.
  - Scenario: *Given* an agent pane over the hard limit with children of
    1.8 GiB and 0.4 GiB under the CLI, *When* the sample runs, *Then* only
    the 1.8 GiB child gets `SIGTERM`; *Given* it is alive 5 s later, *Then*
    it gets `SIGKILL`. [Fault tolerance]
- **REQ-4** IF an agent pane is still a hard-limit target on the sample after
  the stage 1 grace, or stage 1 found no unprotected descendant, THEN the
  system shall stop the pane, notify the operator, and kill the pane's
  recorded descendants that survive the stop; otherwise it shall stop nothing
  more.
  - Scenario: *Given* a pane whose heaviest child was signalled, *When* the
    next sample is still over the hard limit, *Then* the pane is stopped and
    the operator is notified; *Given* the next sample is under the limit,
    *Then* the pane keeps running. [Fault tolerance]
- **REQ-5** The system shall signal only descendants of a PTY it started,
  never a protected process, and only after reading that the pid's start time
  still equals the sampled one.
  - Scenario: *Given* a chosen pid whose start time differs at signal time,
    *When* the enforcer acts, *Then* no signal is sent; *Given* a bash root
    with the CLI as its child, *When* the CLI is the heaviest process, *Then*
    it is not chosen. [Integrity]
- **REQ-6** WHEN a hook asks to start a subagent, the guard is enabled, and
  the session's pending and live slots, nested ones included, have reached
  its limit, the system shall answer `deny` with the reason `<alive> subagents
  are alive; wait for one to finish, then retry.`; below the limit it shall
  answer `allow` and record a pending slot.
  - Scenario: *Given* a session with 3 live subagents and a limit of 3,
    *When* a 4th spawn is requested, *Then* the answer is `deny` with the
    reason `3 subagents are alive; wait for one to finish, then retry.` and
    the count stays 3. [Functional correctness]
- **REQ-7** The system shall turn a pending slot into a live slot when the
  subagent starts, release a live slot when the subagent stops, drop a
  pending slot that did not start within 30 seconds, drop live slots that a
  reconcile event does not list, and drop a live slot not seen for
  `staleSlotSecs`.
  - Scenario: *Given* 3 live slots, *When* one subagent's stop event arrives,
    *Then* a new spawn is allowed; *Given* a pending slot and no start for
    30 s, *Then* it is dropped and the total is unchanged; *Given* live slots
    A and B and a reconcile listing only A, *Then* B is dropped. [Recoverability]
- **REQ-8** WHEN a pane exits, the system shall clear every slot, counter and
  memory state of its session.
  - Scenario: *Given* a pane with 2 live slots, *When* its process exits,
    *Then* the session reports 0 alive. [Recoverability]
- **REQ-9** IF the hook gets no valid answer from AM within 3 seconds, or
  presents a run id that is not the pane's current one, THEN the spawn shall
  be allowed, the event logged, and, when AM receives the hook's `unguarded`
  event, counted in `unguardedAllows`.
  - Scenario: *Given* AM is not listening, *When* the Claude hook runs,
    *Then* it exits 0 with no decision output and one stderr line. [Fault tolerance]
- **REQ-10** The system shall add its hooks to a CLI's hook configuration
  without changing or removing any entry it did not write, shall add them
  also when its older hooks are already present, and shall leave a file it
  cannot parse unchanged.
  - Scenario: *Given* a `hooks.toml` with a user hook, *When* AM installs its
    hook twice, *Then* the user hook is unchanged and the AM tables appear
    once. [Modifiability]
- **REQ-11** The system shall read `resourceGuard` settings with the defaults
  of section 7, refuse invalid values with HTTP 400, keep the last good
  values when the stored file is unreadable, and, while `enabled` is `false`,
  send no signal, stop no pane and deny no spawn.
  - Scenario: *Given* a request with `memoryHardBytes` below
    `memorySoftBytes`, *When* it is saved, *Then* the answer is HTTP 400 and
    the stored settings are unchanged; *Given* `enabled` false and 3 live
    subagents, *When* a 4th spawn is requested, *Then* it is allowed. [Functional correctness]
- **REQ-12** WHERE a session carries its own `resourceGuard` keys, set
  through `PUT /api/agents/:id/resource-guard`, the system shall use them for
  that session and the instance values for the rest.
  - Scenario: *Given* an instance limit of 3 and a session override of 1,
    *When* that session requests a 2nd spawn, *Then* it is denied, and
    another session's 2nd spawn is allowed. [Functional appropriateness]
- **REQ-13** The Codex managed configuration shall cap concurrently open
  subagent threads per session at 3, the default limit.
  - Scenario: *Given* the image's `codex-requirements.toml`, *When* it is
    read, *Then* `agents.max_concurrent_threads_per_session` is 3. [Resource utilization]
- **REQ-14** `GET /api/agents` and `GET /api/agents/:id` shall report, per
  agent, subagents alive, total started, the limit and unguarded allows, and
  memory now, at peak, the limits and the state; `alive` and `total` shall be
  `null` where AM cannot count, and `memory` `null` with no local PTY host.
  `GET /api/agents` shall also report the total across panes and its state.
  - Scenario: *Given* a Claude pane that started 5 subagents with 2 alive,
    *When* the agent is read, *Then* `resources.subagents` is
    `{ alive: 2, total: 5, limit: 3, unguardedAllows: 0 }` and
    `resources.memory.peakBytes` is at least `rssBytes`; *Given* a Cursor
    pane, *Then* `alive` and `total` are `null` and `memory` is reported. [Functional completeness]
- **REQ-15** The terminal pane header shall show subagents alive of the
  limit, the total started, memory now and at peak, the text "not counted"
  for a `null` count, and an over-budget mark that does not rely on colour
  alone.
  - Scenario: *Given* a pane with 2 of 3 alive, 5 started and state
    `over-soft`, *When* the header renders, *Then* it shows those numbers and
    a mark with a text label readable by a screen reader. [Operability; WCAG 1.4.1, 4.1.2]
- **REQ-16** A denied spawn recorded in a child's transcript shall not change
  the outcome of a `completion:"notify"` delegation.
  - Scenario: *Given* a Claude child whose transcript holds a denied spawn
    tool error and then a final answer, *When* the job is scanned, *Then* the
    outcome is `completed`. [Reliability]
- **REQ-17** `PUT /api/config` shall store a valid `resourceGuard`, and shall
  keep the stored `resourceGuard` when a request omits the key; the Settings
  view shall read and save it.
  - Scenario: *Given* a stored limit of 5, *When* a settings save without a
    `resourceGuard` key succeeds, *Then* the stored limit is still 5. [Functional correctness]
- **REQ-18** IF a process tree walk fails entirely, THEN the system shall
  keep the pane's last sample, take no enforcing action for that pane in that
  sample, and log once per pane.
  - Scenario: *Given* a pane sampled at 1 GiB, *When* the next walk throws,
    *Then* the pane still reports 1 GiB and nothing is signalled. [Fault tolerance]
- **REQ-19** WHEN the sum of all panes' samples is at or above
  `memoryTotalBytes`, the system shall treat the agent pane with the largest
  tree as a hard-limit target and deny new spawns with the reason `Host
  memory is over its limit; wait, then retry.` until the sum is below it.
  - Scenario: *Given* three agent panes of 1.6 GiB, 1.5 GiB and 1.5 GiB and a
    total limit of 4.5 GiB, *When* a sample runs, *Then* the 1.6 GiB pane is
    the target and an acquire from any session is denied with the total-limit
    text. [Resource utilization]
- **REQ-20** The system shall take no enforcing action in a pane that is not
  an agent CLI, and shall log, not throw, when stopping a pane is refused.
  - Scenario: *Given* a shell pane at 3 GiB with a hard limit of 2.5 GiB,
    *When* samples run, *Then* its state is `over-hard`, one notification is
    sent and no signal is sent. [Fault tolerance]
- **REQ-21** The spawn-guard endpoint shall refuse a request without the
  `X-AM-Request: 1` header.
  - Scenario: *Given* a POST without the header, *When* it arrives, *Then*
    the answer is HTTP 403 and no slot changes. [Integrity]
- **REQ-22** The hook scripts shall send nothing to AM unless they run in the
  pane's own CLI process.
  - Scenario: *Given* a `claude -p` started by a shell tool inside a pane,
    *When* it spawns a subagent, *Then* the hook posts nothing and the pane's
    count is unchanged. [Integrity]

Non-functional: the sampler reads `/proc` for every pane each interval; with
20 panes of 30 processes that is about 1200 small reads per 5 s, done
asynchronously so the event loop is not blocked. The roster is read at most
once a minute per pane with live slots, not per sample. [Time behaviour]

| REQ | Scenario | Test file | Iteration |
|---|---|---|---|
| REQ-1 | "the current value is 600 MiB" | `server/test/pane-memory.test.mjs` | it-3 |
| REQ-2 | "exactly one notification was sent" | `server/test/pane-memory.test.mjs` | it-3 |
| REQ-3 | "only the 1.8 GiB child gets `SIGTERM`" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-4 | "the pane is stopped and the operator is notified" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-5 | "no signal is sent" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-6 | "the answer is `deny` with the reason" | `server/test/spawn-guard.test.mjs`, `spawn-guard-http.test.mjs`, `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs` | it-5, it-6, it-7 |
| REQ-7 | "a new spawn is allowed", "B is dropped" | `server/test/spawn-guard.test.mjs`, `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs` | it-5, it-6, it-7 |
| REQ-8 | "the session reports 0 alive" | `server/test/spawn-guard.test.mjs` | it-5 |
| REQ-9 | "exits 0 with no decision output" | `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs`, `spawn-guard-http.test.mjs` | it-5, it-6, it-7 |
| REQ-10 | "the AM tables appear once" | `server/test/repin.test.mjs`, `vibe-spawn-guard-hook.test.mjs` | it-6, it-7 |
| REQ-11 | "the answer is HTTP 400", "it is allowed" | `server/test/resource-guard-config.test.mjs`, `resource-guard-api.test.mjs`, `memory-enforcer.test.mjs`, `spawn-guard.test.mjs` | it-2, it-4, it-5 |
| REQ-12 | "it is denied, and another session's 2nd spawn is allowed" | `server/test/resource-guard-api.test.mjs`, `spawn-guard.test.mjs` | it-2, it-5 |
| REQ-13 | "`agents.max_concurrent_threads_per_session` is 3" | `server/test/repin.test.mjs` | it-8 |
| REQ-14 | "`{ alive: 2, total: 5, limit: 3, unguardedAllows: 0 }`" | `server/test/agent-list.test.mjs` | it-9 |
| REQ-15 | "a mark with a text label" | `web/test/paneResources.test.mjs` | it-9 |
| REQ-16 | "the outcome is `completed`" | `server/test/delegation-pipeline.test.mjs` | it-10 |
| REQ-17 | "the stored limit is still 5" | `server/test/resource-guard-api.test.mjs`, `web/test/resourceGuardSettings.test.mjs` | it-2, it-9 |
| REQ-18 | "the pane still reports 1 GiB and nothing is signalled" | `server/test/pane-memory.test.mjs` | it-3 |
| REQ-19 | "the 1.6 GiB pane is the target" | `server/test/pane-memory.test.mjs`, `memory-enforcer.test.mjs`, `spawn-guard.test.mjs` | it-3, it-4, it-5 |
| REQ-20 | "no signal is sent" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-21 | "the answer is HTTP 403" | `server/test/spawn-guard-http.test.mjs` | it-5 |
| REQ-22 | "the hook posts nothing" | `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs` | it-6, it-7 |

## Assumptions and open questions

- Assumption: the Codex managed requirements file accepts the `agents` key
  (it-8; no Codex binary on this host to check). The fallback is written in
  it-8.
- Assumption: Vibe exposes its own process id to a hook only as the hook's
  parent process; the scope test of F7 uses the parent pid. it-7's test
  "a vibe process that is not the pane's own posts nothing" proves it on the
  installed version.
- Assumption: a Vibe child that is cancelled fires no `post_agent`. Its slot
  is then dropped by the `staleSlotSecs` rule, up to 30 minutes later; until
  then the session has one slot fewer.
- Accepted limit, not an open question: a process that leaves the pane's
  tree is not counted (section 1). Matching by `AM_RUN_ID` in the process
  environment is left for later.
- Open question (does not block): should a pane that is `over-soft` also have
  new spawns denied? Not planned.
- Not done: roadmap link and work items; this repository has no roadmap file
  and no GitLab project.

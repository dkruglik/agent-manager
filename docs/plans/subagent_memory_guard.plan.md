---
name: Subagent and memory guard per session
overview: "Agent Manager (AM) guards every pane, whatever its prompts say. It samples the memory of each pane's process tree; a soft limit marks the pane and notifies; a hard limit, on agent panes only, stops the heaviest child and then the pane; a total limit across panes denies new subagents and acts on a heavy agent pane. A hook in Claude Code and Vibe asks AM before each subagent spawn, and AM denies it above 3 live subagents per session while the hook can reach AM. Codex gets its native thread cap at the default value. Built: every iteration, the Codex cap (it-8) on 2026-12-27; the Vibe hook (it-7) is built and not yet run in a live Vibe pane; see 'Build status' in the body. The API and the UI show subagents alive, total started, and memory now and at peak. Reason: an unattended run started 12 subagents with 4 writing at once, and prompt rules cannot stop that."
todos:
  - id: it-0-approvals
    content: "Approvals: decisions in section 2 accepted on 2026-12-22, 2026-12-23 and 2026-12-24; no new npm dependency"
    status: completed
  - id: it-1-probes
    content: "Read-only probes of the installed Claude 2.1.353 and Vibe 3.2.7 hook payloads; results in section 1. Done 2026-12-23 and 2026-12-24; one Vibe probe moved to it-7"
    status: completed
  - id: it-2-guard-settings
    content: "resourceGuard settings: normalize, validate, defaults; kept by PUT /api/config; per-agent override route. Built on feature/subagent-memory-guard (2026-12-23)."
    status: completed
  - id: it-3-memory-sampler
    content: "Sample each pane's process-tree resident memory; current, peak and the total across panes; soft limit marks the pane and notifies once per launch; processNames and the isAgentCli move. Built on feature/subagent-memory-guard (2026-12-23)."
    status: completed
  - id: it-4-hard-limit
    content: "Hard limit on agent panes and the total limit: SIGTERM then SIGKILL for the heaviest unprotected descendant, then stop the pane. Built on feature/subagent-memory-guard (2026-12-23)."
    status: completed
  - id: it-5-spawn-counter
    content: "Per-session spawn slots (pending, live) and the spawn-guard endpoint: acquire, start, stop, settled, seen, reconcile, sweep, clear on pane exit. Built on feature/subagent-memory-guard (2026-12-23)."
    status: completed
  - id: it-6-claude-hook
    content: "Claude hook script on PreToolUse, PostToolUse and PostToolUseFailure (matcher Agent), SubagentStart, SubagentStop and Stop, limited to the pane's own CLI, installed append-only. Built on feature/subagent-memory-guard (2026-12-23)."
    status: completed
  - id: it-7-vibe-hook
    content: "Vibe hook script on pre_tool, pre_agent and post_agent, limited to the pane's own CLI, appended to the user hooks.toml. Built 2026-12-26 from the payloads the it-1 probe recorded; tests pass. A live probe with a logging hook (2026-12-26) confirmed the hook calls, a child's session_id on its own tool calls and the hook's process chain on a first launch. Open, all for the next live Vibe session alongside manual run 1 (deployed build, relaunched Vibe pane): manual run 1 with AM's own hook; a cancelled child; a message to a finished child; where Vibe shows a hook's stderr line; a live process tree of a Vibe pane, first launch and resumed, to replace the written it-4 fixture; the long-lived helpers under an idle pane's app server, for processNames; a vibe -p from the pane's tool shell posting nothing."
    status: in_progress
  - id: it-8-codex-cap
    content: "Codex native cap in codex-managed-config.toml, installed by the image as /etc/codex/managed_config.toml (Codex's requirements file has no agents key): agents.max_concurrent_threads_per_session = 3 for multi-agent version 1 and features.multi_agent_v2.max_concurrent_threads_per_session = 4 (root included) for version 2. Built 2026-12-27 after the operator approved the image change; checked with Codex 0.180.0 in a throwaway container. Open: a Codex pane with 6 subagents, and the check again for each new Codex (release guide, Manual 5)."
    status: completed
  - id: it-9-visibility
    content: "API fields on GET /api/agents and GET /api/agents/:id; terminal pane header and Settings group. Built on feature/subagent-memory-guard (2026-12-23)."
    status: completed
  - id: it-10-docs-verify
    content: "README, ADR, release guide, delegation regression test, full npm run verify, manual runs in a Claude pane and a Vibe pane. README, ADR and release guide written on feature/subagent-memory-guard (2026-12-23); review blocker R4-C1 (a Settings save in the measure-only state stored the guard switched off) fixed 2026-12-24. Full npm run verify on 3b52658 (2026-12-28, after review round 22 and the it-8 build): 331 of 333 suites pass, the two failures also fail on main. Open: the five manual runs; manual run 1 was not yet run in a Vibe pane."
    status: in_progress
isProject: false
---

# Subagent and memory guard per session

Plan written with the `feature-plan` skill (`:create`) on 2026-12-22 and
revised on 2026-12-23 and 2026-12-24 after `:check` rounds 1 to 8 and after the
pre-push check of the built branch
(`docs/plans/reviews/subagent_memory_guard.review.md`; verdict fail at
`8d3d36c`, its findings are answered in this revision and in "Build status"). The decisions in
section 2 are accepted, except the three points marked there as the author's
reading (see "Assumptions and open questions"). The plan passed `:check` round 8
and was approved for implementation on 2026-12-23; what was built, what was
not, and where the code differs from the text below is in "Build status".

This repository is the Agent Manager itself: a plain Node.js ESM server in
`server/src/` (no TypeScript, no database, no Fastify modules) and a React
client in `web/`. The sections the skill asks for are kept; "Data model" and
"Architecture" describe files and in-memory state, not Prisma tables. The
repository has no product roadmap file and no GitLab project, so the roadmap
link and the work items (skill sections 6 and 7) are skipped.

## Memory limits removed (2026-12-28)

The operator decided on 2026-12-28 to remove every memory limit: they refused
subagents and stopped processes while memory was free. Only the subagent limit
remains. The reasons are in `docs/adr/0001-resource-guard.md`. Everything
below about memory is history; manual runs 2 to 4 no longer apply.

Manual run 1, on the deployed build of the same day: a Claude and a Vibe pane
each started 6 subagents, had at most 3 alive, got the refusal text 3 times,
finished all 6 and went back to 0. The Vibe delegation did not complete in AM;
that is fixed in the branch `hotfix/vibe-delegation-and-hook-path`.

## Build status (2026-12-27)

Branch `feature/subagent-memory-guard`. This section is the truth about what
exists; sections 1 to 11 are the design as approved, and where they differ
from the code, this section wins.

| Iteration | State |
|---|---|
| it-0, it-1 | Completed (approvals and probes) |
| it-2 to it-6, it-9 | Built and tested |
| it-7 Vibe hook | **Built 2026-12-26**. Script, installer and tests are in; a live probe with a logging hook confirmed the hook calls, the `seen` assumption and the hook's process chain on a first launch. Open, for the next live Vibe session alongside manual run 1: AM's own hook in a live Vibe pane (manual run 1); a cancelled child; a message to a finished child; stderr; a live process tree, first launch and resumed, to replace the written it-4 fixture; the idle pane's helper processes; the `vibe -p` check |
| it-8 Codex cap | **Built 2026-12-27** after the operator approved the image change: `codex-managed-config.toml` holds `[agents] max_concurrent_threads_per_session = 3` and, for multi-agent version 2, `[features.multi_agent_v2] max_concurrent_threads_per_session = 4` (root included); the Dockerfile installs it as `/etc/codex/managed_config.toml`. Codex's requirements file has no `agents` key, so the cap is in the managed config layer, which overrides user, project and command-line config (Codex source, `codex-rs/config/src/loader`). Checked with Codex 0.180.0 in a throwaway container on 2026-12-27 (Manual 5). Open: a Codex pane with 6 subagents, and the check again for each new Codex |
| it-10 | README, ADR, release guide and the regression test are written. Full `npm run verify` on `3b52658` (2026-12-28, after review round 22 and the it-8 build): 331 of 333 suites pass; `removed-gemini-cli` and `trace-images` fail, as they do on `main`. Open: the five manual runs of section 10 |

Dates, from the commit history (UTC): `:check` round 8 passed on 2026-12-23
at 14:55, the first build commit is from 2026-12-23 16:58, and it-2 to it-9
were built on 2026-12-23 before 22:00. The date "2026-12-24" in the
frontmatter (it-0, it-1), in section 1 and on the "Total limit" decision
of section 2 was written into the plan by commits of 2026-12-23 14:17 and
14:26 UTC, so it is one day ahead of the commit dates. The approvals came
before the build.

What the it-7 build and its live probe settled, and how it-8 was built,
wherever the body says otherwise:

- The Vibe hook (`scripts/am-vibe-spawn-guard-hook.sh`) and its installer
  (`server/src/vibe-spawn-guard-install.js`) are built and tested with the
  it-1 payloads and stand-in processes
  (`server/test/vibe-spawn-guard-hook.test.mjs`,
  `server/test/vibe-spawn-guard-install.test.mjs`). The installer test is a
  file of its own.
- Live probe, 2026-12-26, Vibe 3.2.7 pane, a logging hook, a prompt for two
  subagents: the root's `pre_agent` came first; each `agents.spawn` fired
  `pre_tool` with a `tool_call_id` on the root's `session_id`; each child
  fired `pre_agent` and `post_agent` with its own `session_id`
  (`child-<hex>`) and the root's as `parent_session_id`; a child's own tool
  calls carry the child's `session_id` (the `seen` event holds); every hook
  ran as `sh` under `vibe-app-server` under `vibe-rs`, the pane root, with
  `AM_ID` set. Still not observed, all for the next live Vibe session
  alongside manual run 1 (it needs this build deployed): AM's own hook with a
  denied spawn; what a cancelled child fires; what a finished child fires on
  another message; where Vibe shows a hook's stderr line; a pane's full
  process tree, first launch and resumed, which replaces the written it-4
  fixture; the long-lived helpers under an idle pane's app server, for
  `processNames`; and that a `vibe -p` from the pane's tool shell posts
  nothing.
- Added to the plan's design after review round 11: the root's `pre_agent`
  posts `hello`, and a Vibe pane reads "subagents not counted" (reason
  `hook-silent`) until a hook call of its launch arrives; the `seen` markers
  live in a private folder AM makes per launch (`AM_VIBE_SEEN_DIR`), not in a
  folder under `$TMPDIR` named by the run id; the installer writes only when
  the resulting file parses.
- Also added: a server that runs inside an Agent Manager
  pane (`AM_ID` set), with `AM_VIBE_SPAWN_GUARD=0`, or with its data folder in
  the system temp folder does not install the
  Vibe tables, so a test or dev server cannot change the operator's Vibe
  hooks. AM tables that name another script path are left alone and
  reported, and the pane then shows "subagents not counted".
- Added after review round 14, on request: the pane's `hook-not-installed`
  carries the server's reason as `detail`; only AM's three exact table names
  count as AM's; the installer keeps the file's mode and a link, and does not
  overwrite a file that changed between its read and a check just before the
  rename; marker folders of dead servers are removed at start; after a lost
  save answer the page compares the guard it sent with the stored one. Tests:
  `server/test/vibe-spawn-guard-hook.test.mjs`,
  `vibe-spawn-guard-install.test.mjs`, `spawn-guard.test.mjs`,
  `spawn-guard-http.test.mjs` (a Vibe pane through the real route),
  `web/test/guardPlaceholderSaves.test.mjs`, `paneResources.test.mjs`.
- Tried and removed after review round 18 (operator's decision, 2026-12-27):
  reading a Vibe pane as `hook-silent` again when a later turn brought no
  hook call. AM cannot see when Vibe starts a turn, and each guess gave a
  false "silent" for a working hook. A pane is counted from its hook's first
  call until it is relaunched.
- it-8: the cap is in a new `codex-managed-config.toml`, installed as
  `/etc/codex/managed_config.toml`, not in `codex-requirements.toml` as
  sections 6 and 9 first said: Codex's requirements file
  (`ConfigRequirementsToml`) has no `agents` key. Codex reads the managed
  file on Linux above every other layer. Version 1 reads
  `agents.max_concurrent_threads_per_session` (3 subagents). Version 2 reads `[features.multi_agent_v2] max_concurrent_threads_per_session`
  first, so the managed file sets it too, at 4 (root and 3 subagents). Codex
  merges a user's `multi_agent_v2 = true` or `false` with that table as its
  switch, and with no user setting version 2 stays off, so the managed table
  does not turn version 2 on or off. Checked live: a user, profile
  (`<name>.config.toml` with `--profile`) or command-line (`-c`) value of 0
  for either key is refused without the managed file and has no effect with
  it.
  `server/test/repin.test.mjs` checks the file and the Dockerfile line.
- Manual run 1 of section 10 was not yet run in a Vibe pane.

As built: where the code differs from, or adds to, the text below. Items 1 to
6 and 10 are described in `README.md` ("Limit subagents and memory per
session"); the 64 `aliveKeys` cap and item 7 are in `docs/development.md`;
items 8, 9 and 11 are recorded here only.

1. **Settings at start (section 7, REQ-11).** Until one read of the stored
   `resourceGuard` since start was good, there is no last good value. The
   guard then runs with the defaults and `enabled: false`: it measures and
   counts, and enforces nothing ("measure only"). An absent file counts as a
   good read and gives the defaults, enabled. AM reads the file again every
   30 s until one read is good. After a good read an unreadable or invalid
   file keeps the last good values, as section 7 says.
2. **Settings API (section 8, REQ-17).** `GET /api/config` and the
   `PUT /api/config` answer (also its 409 body) carry `resourceGuardProblem`
   (text or `null`) and `resourceGuardEnforcing` (boolean); the Settings group
   shows the problem. A partial `resourceGuard` in a save is completed from
   the stored value (from the last good one, or the defaults, when the stored
   one is invalid), then checked as a whole. An unknown key or `null` is
   HTTP 400. While the guard only measures and the stored value is invalid, a
   save that omits `resourceGuard`, or sends back unchanged the placeholder
   that `GET /api/config` returned (the Settings page saves the whole
   config), keeps the stored value and the problem note: nothing is derived
   from the placeholder. A save that changes a limit and still carries the
   placeholder's `enabled: false` (an edited field on the Settings form) is
   refused with HTTP 400: storing it would switch the guard off unasked. Any
   other valid body stores the guard and ends the state: one with `enabled: true`,
   `{ "enabled": false }` alone, or a partial body without `enabled`
   (completed from the defaults, so the guard is on). The keeper logs whether
   the guard is then enforcing or switched off.
3. **A pane stop that fails (F2 step 6, REQ-20).** The stage is kept, not
   cleared. `stopPane` answers `sent`, `not-running` or `kill-failed`; a
   failed or throwing stop is retried once on a later sample; after the
   second failure, or at once on the one refusal the stop has (the error
   code `codex-shared-stop-unsupported` for a bound shared Codex task; any
   other error is a failed try), the pane is given up. Per launch there is at
   most one "could not stop" notification for a failed try. The failed-try,
   the "stopped" and the give-up notification (which says until when the
   pane is left alone) are each sent unless the same kind was the last one
   for that launch, at most 8 per launch (the 8th says the rest is only in
   the server log); every sent stop is logged. There is no further action until the pane is below the limit that made
   it a target. The enforcer records the cause (`hard` or `total`) with the
   stage.
4. **Sampling (F1, REQ-18, REQ-19).** One `/proc` snapshot per round serves
   every pane (`proc-tree.js`). A sample that failed keeps the last figures
   and sets `memory.stale`; a first sample that failed gives a `memory`
   object with `null` figures and `stale: true`. After 3 failed samples in a
   row a pane leaves the total until a sample succeeds, and the list's
   `resourceGuard` total carries `stale` while any pane is stale.
   Unreadable `/proc` entries are skipped and counted, with one log line.
5. **Hook status (section 8).** A Claude pane whose hook is not installed,
   or whose host lacks `jq` or `curl` (the hook needs both), reports
   `alive: null` with `subagents.reason` `hook-not-installed` or
   `hook-tools-missing`.
6. **Counter (section 5, F4).** A pending slot holds `{ acquiredAt }` only.
   The hook still sends `parentKey` with an acquire; the counter does not
   read it, because a start without a readable sidecar is bound to the
   oldest pending slot by guess, and a guessed parent could let a reconcile
   drop a running subagent. Such a slot keeps the parent `'unknown'` and is
   never dropped by a reconcile (the safe direction). `everLive` and
   `stopped` are one map of key states (live, stopped, early-stop, ended);
   after an early stop the key ends as "ended" and a later start for it is
   ignored. Caps per session: 256 live slots, 1024 remembered keys, 64
   `aliveKeys` in one reconcile; at the live cap a start or `seen` is
   ignored. A repeated acquire for a key that is already pending answers
   `allow` again without a second slot.
7. **Hook timeouts (F8).** The Claude entries are registered with 6 s for
   `PreToolUse` (the script's own 3 s request limit plus start-up) and 3 s
   for the other five events, not 5 s. The three tool events have the
   matcher `Agent`, the name probed in Claude 2.1.353; `SubagentStart`,
   `SubagentStop` and `Stop` have no matcher.
8. **Modules (section 4).** Also new: `server/src/proc-tree.js`,
   `protected-set.js`, `spawn-guard-sync.js`, `subagent-ports.js`,
   `agent-resources.js`; `web/src/paneResources.ts`,
   `resourceGuardSettings.ts`, `components/PaneResources.tsx` (loaded as its
   own chunk, with one retry) and `components/ResourceGuardSettings.tsx`.
9. **Header (REQ-15).** The header's accessible name carries the figures,
   "not updated" and the over-budget label. Under 760 px the figures are
   hidden and the mark stays; the full text is in the accessible name and
   the tooltip.
10. **Codex total.** A Codex pane's `total` is refreshed at most every 60 s.
11. **Tests.** The suite runner binds test servers to loopback and switches
    the Claude model probe off.

Decided in the code without an owner's decision on record, for the owner to
confirm: items 1 (measure only at start), 3 (give up after a second failed
stop), 4 (three failed samples take a pane out of the total) and 6 (the 256
cap).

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
  hook (`codex-requirements.toml`, copied at image build, `Dockerfile:87`); it-8
  adds `codex-managed-config.toml` beside it. AM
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
  `agents.max_concurrent_threads_per_session`. (it-8, 2026-12-27: the cap went
  into the managed config with a second key for multi-agent version 2, and was
  checked with Codex 0.180.0 in a throwaway container; see "Build status".)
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
  - A spawn made inside a subagent fires `PreToolUse` with `agent_id` set to
    the spawning subagent's id.
  - With a foreground child running under a background subagent, the
    `background_tasks` list names the background subagent only, not its
    child. A reconcile must therefore keep the descendants of a listed
    subagent (F4).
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
  - A project `.vibe/hooks.toml` loaded with `--trust`. A user-level
    `hooks.toml` in `$VIBE_HOME` loaded with no trust step and no `--trust`.
  - A hook runs as `sh` under `vibe-app-server`, which runs under `vibe-rs`.
    The root's hooks and a child's hooks had the same `vibe-app-server`
    parent, so a child runs in the CLI's own processes. Vibe gives a hook no
    variable with its own pid.
  - Not observed in it-1: what fires when a child is cancelled, and whether a
    child's own tool calls fire `pre_tool` with the child's `session_id`. The
    Vibe sign-in expired during the it-1 probes. The it-7 live probe of
    2026-12-26 confirmed the second (see "Build status"); the first is still
    open.
- **Request pipeline.** Every POST, PUT, PATCH and DELETE under `/api/` needs
  an origin and is refused with HTTP 400 `origin-required` without `?from=`
  (`server/src/operations.js:246-252`); each such call is written to the
  operation log. The existing hook sends `?from=$AM_ID`
  (`scripts/am-claude-approval-hook.sh:46`).
- **Process names.** Read on this host on 2026-12-24: a Claude process has
  the command name (`/proc/<pid>/comm`) `claude` and the executable
  `claude.exe`; `vibe-rs` is a binary with that command name;
  `vibe-app-server` is a Python script, so its executable is the Python
  interpreter and only its command name is `vibe-app-server`. A node
  process's command name is not reliable (`runner.js:1391`); the existing
  code identifies the node launcher by comparing the real path of its
  executable with the server's own node binary (`runner.js:1396-1411`).
  `host.exactAgentPid` is set only after a hook breadcrumb was validated
  (`runner.js:1664`), not at launch. A Codex pane's root can be a `node` launcher with the
  native binary as its child, or bash, launcher, native binary
  (`runner.js:1385-1389`).

Intended outcome: while the hook can reach AM, a session cannot have more live
subagents than its limit, with the exceptions listed under "Known limits"
below; an agent pane over its memory hard limit is cut back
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
- Stage 1 picks the unprotected process with the largest subtree. That can
  be a helper of the CLI (its tool shell with a test run under it, an MCP
  server) and not only the test run itself. The CLI survives it; the tool
  call in flight fails.
- The Codex cap is the default value fixed at image build. It does not follow
  the setting or the per-agent override.
- A spawn that waits more than 60 s between its acquire and its start (an
  open permission prompt) loses its pending slot. When it starts it is
  counted without a limit check, so `alive` can pass the limit by the number
  of spawns allowed during the wait. Unattended runs have no such prompt.
- A Vibe child that ended a turn and gets another message from its parent
  runs again without an acquire. It is counted, but not checked against the
  limit, so a session can then run more children than its limit. If the
  start event of that second run is lost, the child is not counted until
  it ends.
- When a start cannot be matched to its own acquire (Claude without a
  readable sidecar; Vibe always, and Vibe has no settled event), the oldest
  pending slot is used. A pending slot that never starts can then leave one
  subagent counted twice for up to 60 s. The error is toward denying.
- The total limit denies spawns and notifies. It stops something only in an
  agent pane that is itself over its soft limit, one such pane after another
  while the total stays over its limit, so memory held by shell
  panes or by many idle panes is reported, not freed.

## 2. Agreed decisions

| Topic | Decision |
|---|---|
| Hard-limit action | Accepted 2026-12-22: stop the heaviest descendant that is not the CLI (with its own descendants); if the pane is still a target afterwards, stop the pane. A pane is a target for its own hard limit or for the total (next rows) |
| Hook cannot reach AM | Accepted 2026-12-22: allow the spawn and log it |
| Default memory budget | Accepted 2026-12-22: soft 1.5 GiB, hard 2.5 GiB per pane |
| CLI scope | Accepted 2026-12-22: hooks for Claude and Vibe; Codex gets the native cap; Cursor has the memory budget only. Built: the Claude hook, the Vibe hook and the Codex cap (2026-12-27, see "Build status") |
| Panes the hard limit acts on | Accepted 2026-12-23: agent CLIs only. A shell pane is sampled, marked and notified; AM never stops anything in it |
| Total limit | Accepted 2026-12-23, bounded 2026-12-24: the sum counts every pane. At or above the total (default 4.5 GiB, kept) AM denies new spawns and notifies (at most once in 10 minutes). It runs the hard-limit action only on an agent pane that is itself at or above its soft limit: the heaviest of those. An agent pane under its soft limit is never stopped for the total. Author's reading of the decision, for the owner to confirm at the review: (a) with a per-agent override the heaviest pane of all can be under its raised soft limit, and the heaviest pane over its own soft limit is then taken; (b) the pane taken for the total goes through both stages, so it can be stopped while under its own hard limit; (c) while the total stays over its limit, agent panes over their soft limit are taken one after another |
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
- The CLI's own processes and every process between them and the PTY root
  are protected (section 4): stage 1 never signals them. They end only when
  the pane is stopped.
- AM never signals anything in a pane that is not an agent CLI, and never in a
  bound shared Codex task or a remote agent.
- The spawn-guard endpoint trusts nothing in the hook payload except as data.
  The session is the `:id` in the path, and the caller must present the pane's
  current `AM_RUN_ID`; a stale or missing run id gets `allow` and a log line,
  never a count change.
- The endpoint requires `X-AM-Request: 1` and `?from=` like every other
  write. The hook sends `from=$AM_ID`; AM refuses a `from` that is not the
  `:id` of the path.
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
scripts/am-vibe-spawn-guard-hook.sh  Vibe hook (it-7)
```

Changed files: `server/src/runner.js` (start and stop the sampler with the
host, clear state on exit, install the hooks), `server/src/index.js`
(endpoint, override route, API fields, `resourceGuard` in `normalizeAmConfig`
and `PUT /api/config`), `server/src/api-validation.js` (the key list of
`/api/config`, line 130), `server/src/config.js` (`processNames`,
`isAgentCli`), `codex-managed-config.toml` and the Dockerfile (it-8), `web/src/api.ts`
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

Protected set (`memory-enforcer.js`), independent of the launch shape. A
process "has a CLI name" when its command name (`/proc/<pid>/comm`) equals
an entry of the CLI's `processNames`, or starts with an entry that ends in
`*`. The command name is used because it is what the CLIs on
this host can be told apart by (section 1); the name of the executable file
is not. A command name can be set by any process, which is safe here: a wrong
match only protects one more process from stage 1, it never makes AM signal
one.

1. The PTY root.
2. `host.exactAgentPid` once the runner knows it, and every process between
   it and the root. It is not known before the pane's first hook breadcrumb;
   rules 3 to 5 do not depend on it.
3. On each path down from the root, the root included, the first process
   that has a CLI name, and every process between it and the root. When the
   root itself has a CLI name (a first launch), this rule protects nothing
   beyond the root.
4. A process that has a CLI name and whose parent is protected by rule 2, 3
   or 4 (`vibe-rs` and its `vibe-app-server`).
5. Only when no process of the tree, the root included, has a CLI name and
   `exactAgentPid` is unknown: every direct child of the root. This covers a
   CLI that node starts under a thread name, and any shape not recorded
   yet. It does not apply to a pane whose root has a CLI name.

The result is the same in both launch shapes: the CLI, and bash above it
when resumed, are protected; every direct child of the CLI (its tool shell,
an MCP server, a language server, a command the tool shell replaced itself
with) can be chosen with its subtree.

`processNames` is a new optional field per CLI in `server/src/config.js`:
`claude` for Claude; `vibe-rs`, `vibe-app-server` and `vibe-background` for
Vibe (the first two read on this host, the third from Vibe's installed
`_background_worker_process.py:29`, a long-lived helper the app server
starts); `codex*` (a prefix, the same test as `runner.js:1418`, so the two cannot
disagree) and `cursor-agent` as assumptions. Open, for a later
recording (the it-7 probe recorded only the hook chain): list every process
under the app server of an idle Vibe pane and add each long-lived helper of
Vibe found there to the names. A nested CLI that an
agent starts through its tool shell is not the first on its path and its
parent is a shell, so it is not protected.

Fixtures for it-4 (`server/test/fixtures/pane-process-trees.json`):
- Claude, first launch and resumed: recorded read-only from live panes on
  this host (pid, parent, command name).
- Vibe, first launch and resumed: written from the chain the probe recorded
  (section 1: `sh` under `vibe-app-server` under `vibe-rs`, with `vibe-rs` as
  the root or under bash). Open: the it-7 probe recorded only the hook chain
  of a first launch, so the written fixture stays until a live Vibe pane,
  first launch and resumed, is recorded; a difference is fixed then.
- Codex, both shapes: written from `runner.js:1385-1389`.

The panes the enforcer acts on are those for which the existing `isAgentCli`
(`server/src/index.js:1272`, moved to `config.js` for reuse) is true and the
CLI entry has `processNames`. `fx` and any CLI without the field are sampled
and never signalled.

`pane-memory.js` exports `createPaneMemorySampler({ ports, settings })` with
`sample(session, host)`, `read(sessionId)` returning
`{ rssBytes, peakBytes, state: 'ok' | 'over-soft' | 'over-hard', sampledAt }`,
and `total()` returning `{ rssBytes, state: 'ok' | 'over-total' }`. It samples
every session that has a local PTY host. A bound shared Codex task and a
remote agent have none and are skipped.

`spawn-guard.js` exports
`createSpawnGuard({ settings, clock, isOverTotal, readSidecar, readLastWrote })`
with `acquire`, `start`, `stop`, `settled`, `seen`, `reconcile`, `sweep`,
`clear` and `read` (section 6). `isOverTotal` is the sampler's total state.
`readSidecar(session, agentId)` returns `{ toolUseId, parentAgentId }` from a
Claude subagent's `meta.json`, or `null` when the file is missing or does
not parse (a half-written sidecar must not read as "main agent"); `readLastWrote(session, agentId)` returns
its transcript's last write time or `null`. They read the files `subagentRoster` uses
(`server/src/traces.js:3846-3868`) but not through its tolerant parse, which
turns a half-written sidecar into an empty object (`traces.js:3858`).

Extension point: a second enforcement mode (`cgroup`) can replace
`memory-enforcer.js` behind the same decision input. It is out of scope.

## 5. Data model

No database. State and files:

| Where | Content | Lifetime |
|---|---|---|
| `am-config.json`, key `resourceGuard` | instance settings (section 7) | durable |
| session record, key `resourceGuard` | optional per-agent override | durable |
| memory, per session | `rssBytes`, `peakBytes`, `state`, `sampledAt`, `softNotifiedAt`, `hardStage`, `signalled` | until the pane exits; all reset on a new launch |
| memory, per session | pending slots: key to `{ acquiredAt }` (as built; see "Build status", item 6) | until bound, settled, expired or cleared |
| memory, per session | live slots: key to `{ startedAt, lastSeenAt, parentKey }` | until stopped, reconciled, swept or cleared |
| memory, per session | `total` (subagents started), `unguardedAllows`, `everLive` (every key that was live in this launch), `stopped` (the keys whose stop event AM processed) | until the pane exits |
| memory, instance | `totalNotifiedAt` (time of the last total notification) | until the server stops |
| `$CLAUDE_CONFIG_DIR/settings.json` | AM hook entries, appended | durable, idempotent |
| `~/.vibe/hooks.toml` | `[[hooks]]` tables whose name starts with `am-spawn-guard` | durable, idempotent |

Slot keys, from the probes:

| CLI | Pending key (acquire) | Live key (start, stop) |
|---|---|---|
| Claude | `tool_use_id` of the `Agent` call | `agent_id` |
| Vibe | `tool_call_id` of the `agents.spawn` call | the child's `session_id` |

`parentKey` is one of three: the live key of the subagent that made the
spawn; `null` for the main agent; or the marker `'unknown'`. The hook sends
it with the acquire (Claude: `agent_id` of the `PreToolUse`; Vibe: the
`session_id` of the `pre_tool` when it has a `parent_session_id`); as built
the counter does not store it ("Build status", item 6).

The pending key and the live key are different ids and no hook event carries
both at the start. A start binds a pending slot in this order:

1. Claude: the pending slot whose key equals the `toolUseId` in the
   subagent's `meta.json`, when that file is readable at the start.
2. Otherwise the oldest pending slot of the session.

The live slot's `parentKey` is, in this order: for Claude the
`parentAgentId` of the subagent's `meta.json` when readable
(`server/src/traces.js:3865`); otherwise `'unknown'`, because a slot bound
by rule 2 may belong to another spawn. With rule 2 a pending
slot that never starts can be bound in place of the real one; the real one
then stays pending until it is settled or expires (section 1, known limits).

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
6. The sampler adds up all panes, shell panes included. At or above
   `memoryTotalBytes` the total state is `over-total`; AM notifies the
   operator when the state turns `over-total`, at most once in 10 minutes,
   so a sum that hovers at the limit does not repeat it.

**F2. Hard limit (agent panes only).** A pane can be a target when the
enforcer acts on it (section 4: an agent CLI with `processNames`, not a bound
shared Codex task) and `enabled` is true. It is a target when either:

- its own sample is at or above its hard limit; or
- the total state is `over-total` and it has the largest tree among the
  agent panes that are at or above their own soft limit (with a per-agent
  override the largest agent pane of all may be under its raised soft limit;
  it is then passed over).

At most one pane is a target for the total at a time. A pane that is a
target for the total goes through the same stages, so stage 2 can stop it
while it is under its own hard limit, when stage 1 did not bring the sum
under the total and the pane is still at or above its soft limit. When no agent pane is
at or above its soft limit, the total stops nothing: AM only denies spawns
(F3) and has notified (F1). This bounds the total: an idle agent pane is
never stopped for memory that a shell pane or many small panes hold.
1. Stage 1: pick the unprotected descendant with the largest subtree memory.
   List it and its descendants from the sample. For each, re-read its start
   time and, if it matches, send `SIGTERM`, children before parents, so a
   worker is not left behind when its launcher exits. Log pid, command
   name and bytes. Notify the operator once per launch for stage 1.
2. Each listed process that is still alive `killGraceSecs` (5 s) later with
   the same start time gets `SIGKILL`. This step runs on its own timer, 5 s
   after the signal, not on a sample tick. When it fires it reads `enabled`
   again and sends nothing if the guard was disabled meanwhile. Samples that fall inside the
   grace update the numbers and do not evaluate the stage.
3. The stage is checked on the first sample that starts after step 2 has
   run for this pane (the enforcer runs step 2 before it reads that sample,
   never after): if the pane is no
   longer a target, clear the stage. Nothing more is stopped. With the
   largest allowed `sampleIntervalSecs` (30) a pane is over its hard limit
   for at most 60 s before stage 2.
4. If it is still a target, stage 2: record the pane's descendants, stop the
   pane through `stopPane`, and notify the operator. After the stop
   escalation (`stopEscalateMs`), any recorded descendant that is still alive
   with the same start time gets `SIGKILL`. A pane stop that has begun is
   completed even if the guard is disabled meanwhile: the pane is already
   gone, and its leftovers would otherwise stay uncounted.
5. If stage 1 finds no unprotected descendant (the CLI itself holds the
   memory), nothing is signalled in that sample and stage 2 runs on the next
   sample if the pane is still a target.
6. A `stopPane` that fails or throws is logged and the stage is kept. The
   stop is tried once more on a later sample; after a second failure, or at
   once when the stop is refused (a bound shared Codex task), the pane is
   given up: one "could not stop" notification per launch, and nothing more
   until the pane is below the limit that made it a target.
7. A shell pane over its hard limit reports `over-hard`; nothing in it is
   signalled. It gets no notification beyond the soft-limit one of F1.

**F3. Spawn acquire (Claude `PreToolUse`, Vibe `pre_tool`).**
1. The hook checks that it runs in the pane's own CLI (F7), then posts
   `{ event: 'acquire', key, parentKey, runId }`.
2. AM checks the run id. It first drops pending slots older than
   `pendingSlotSecs` (60 s, fixed). The same drop runs before every read of
   the count and in the sweep, so a quiet session does not show a dead
   pending slot.
3. With `enabled` false: AM records the pending slot and answers `allow`.
   This comes before every deny, the total one included.
4. With the total state `over-total`: AM answers `deny` with the total-limit
   text and records nothing.
5. With `alive` below the session's limit: AM records the pending slot and
   answers `allow`. The hook prints nothing and exits 0.
6. Otherwise AM answers `deny` with the deny text. The hook prints the CLI's
   deny output. The model reads the reason.
7. The same pending key acquired twice counts once.
8. No answer within 3 s, a non-2xx status, or an unparseable body: the hook
   exits 0 with no output (allow), writes one line to stderr, and tries one
   `{ event: 'unguarded', key }` post with a 1 s limit. AM raises
   `unguardedAllows` only when it holds no pending slot for that key, so an
   acquire that AM did record but answered too late is not counted twice.
   A stale run id is a different case: it is logged, answered `allow` with
   `counted: false`, and does not raise `unguardedAllows`.

**F4. Start, stop, reconcile.**
1. Start (Claude `SubagentStart`, Vibe child `pre_agent`): the hook posts
   `{ event: 'start', key }`. AM reads the sidecar first; the bind itself
   then runs synchronously, like the acquire (F5). AM binds a pending slot
   by the rules of section 5, records a live slot under `key`, and raises `total`. With no
   pending slot (it expired while a permission prompt was open, or the
   acquire was unguarded) AM records the live slot all the same, with
   `parentKey` `'unknown'` unless the sidecar gives it: a running subagent always counts, and `alive` can
   then pass the limit (section 1, known limits). A start for a key that is
   already live changes nothing but `lastSeenAt`, and `total` stays. A
   start for a key in `stopped` has two cases, told apart by `everLive`:
   - The key is in `everLive` (a Vibe child that ended a turn and got
     another message): AM records the live slot again and takes the key out
     of `stopped`. It binds no pending slot and does not raise `total`. That
     child runs again without an acquire, so without a limit check
     (section 1, known limits).
   - The key is not in `everLive` (its stop was processed before its start,
     the two hooks being separate processes): the subagent has already
     ended. AM records no live slot, removes the pending slot the start
     would have bound, adds the key to `everLive` and raises `total` once.
     The key stays in `stopped`.
2. Stop (Claude `SubagentStop`, Vibe child `post_agent`): the hook posts
   `{ event: 'stop', key }`. AM removes the live slot and adds the key to `stopped`. An unknown key
   is only added to `stopped`.
3. Settled, Claude: `PostToolUse` and `PostToolUseFailure` for the `Agent`
   tool post `{ event: 'settled', key }` with the `tool_use_id`. AM removes
   a pending slot that still has that key. A foreground spawn settles when
   it ends and a background spawn at once, so a pending slot left behind by
   a first-in-first-out binding does not wait for its expiry.
4. Never started: a pending slot with no start within `pendingSlotSecs` is
   dropped (another hook denied the call, the user refused the permission
   prompt, the agent type was invalid).
5. Reconcile, Claude: on `Stop` the hook posts `{ event: 'reconcile',
   aliveKeys }` with the ids of `background_tasks` entries of type `subagent`
   and status `running`. AM keeps a live slot when its key is in the list,
   or when following `parentKey` upward reaches a key in the list (a
   foreground child of a listed background subagent is not listed itself),
   or when it started less than 10 s ago, or when its `parentKey` is
   `'unknown'` (the sweep bounds those). It drops the others. It adds a live
   slot for every listed id it does not hold, unless the id is in `stopped`.
   That covers a lost start event and a slot that the sweep or an earlier
   reconcile dropped while its subagent still ran. The added slot gets its
   `parentKey` from the sidecar, else `'unknown'`, and raises `total` only
   when the id is new to `everLive`. An id in `stopped` is not added: the
   `Stop` payload is a snapshot, and its post can arrive after the `stop`
   of a subagent it still lists. The hook posts no reconcile at all when the payload
   has no `background_tasks` field, so a renamed field cannot empty the
   slots. This covers a subagent that was killed or
   interrupted without a stop event.
6. Seen, Vibe: the Vibe hook also runs on every `pre_tool`. For a call whose
   payload has a `parent_session_id` it posts `{ event: 'seen', key }` with
   the child's `session_id`, at most once per 5 minutes per child (a marker
   file per child in `$AM_VIBE_SEEN_DIR`, a private folder AM makes per launch). AM renews
   `lastSeenAt`. It records the live slot if it has none and the key is
   not in `stopped`; `total` rises only when the key is new to `everLive`.
   A child that gets another message fires `pre_agent` again, which is a
   start (step 1), not a seen event. On
   the root's `post_agent` nothing is dropped, because a child may still run.
7. Sweep, both CLIs, once a minute per session with live slots, started by
   the sampler's timer and not run per sample: for each live slot whose
   `lastSeenAt` is older than `staleSlotSecs` (default 1800):
   - Claude: AM reads the subagent transcript's last write time. If it is
     newer than `lastSeenAt`, AM renews `lastSeenAt` and keeps the slot. If
     the file cannot be read, the slot is kept until `lastSeenAt` is older
     than twice `staleSlotSecs`, then dropped. Otherwise it is dropped. No
     live slot therefore outlasts twice `staleSlotSecs` without a sign of
     life.
   - Vibe: the slot is dropped. A Vibe child that makes no tool call and
     gets no message for `staleSlotSecs` therefore loses its slot while it
     may still run; the lower bound of the setting is 900 s.
   The lower bound is above the longest measured silence of a live Claude
   subagent (601 s, `traces.js:3835`).
8. Pane exit: the host's exit handler clears every slot, `total`,
   `unguardedAllows` and the memory state.

**F5. Race: two acquires at the same time.** The endpoint handler is
synchronous between reading the count and recording the slot, so with 2 alive
and two concurrent requests exactly one is allowed.

**F6. Codex.** `codex-managed-config.toml`, installed as
`/etc/codex/managed_config.toml`, sets
`agents.max_concurrent_threads_per_session = 3`, the default limit (and
`features.multi_agent_v2.max_concurrent_threads_per_session = 4`, root
included, for Codex's multi-agent version 2), at image
build. AM does not count Codex spawns: `total` comes from the roster, `alive`
is `null`.

**F7. Hook scope.** Each hook script exits 0 at once, before any request,
unless `AM_ID`, `AM_RUN_ID`, `AM_PANE_PID` and `AM_PORT` are set, `AM_CLI`
names its own CLI, and the hook belongs to the pane's own CLI.

- Claude: the test of `scripts/am-claude-approval-hook.sh:19-26`
  (`CLAUDE_CODE_ENTRYPOINT` is `cli`; `CLAUDE_PID` is `AM_PANE_PID` or a
  direct child of it).
- Vibe: there is no pid variable and the hook's parent is not the CLI
  (section 1). The script reads command names through `/proc`, as section 4
  does, and accepts one fixed shape only: its parent may be one `sh` (the
  wrapper Vibe starts a hook with); the next process up must be
  `vibe-app-server`; that one's parent must be `vibe-rs`; and that `vibe-rs`
  must be `AM_PANE_PID` or a direct child of it. Anything else ends with no
  request. A `vibe -p` that an agent starts through its tool shell has its
  own `vibe-rs`, whose parent is that tool shell and not the pane root, so it
  fails the test, also when the tool shell is called `sh`: the walk stops at
  the first `vibe-rs` and never climbs past it. A child agent runs in the
  pane's own `vibe-app-server`, so its hooks pass. If a Vibe update changes
  the shape, every hook goes silent; manual run 1, or a new live
  recording, catches that: a pane launched after the update shows "not counted"
  (reason `hook-silent`); a pane that reported before it keeps its counts
  until it is relaunched.

A `claude -p` or `vibe -p` started through a shell tool, and a CLI run
outside AM, therefore take no slot.

**F8. Hook installation.** The Claude entries get their own presence check,
separate from the early return for the existing hooks. Vibe: AM first parses
`$VIBE_HOME/hooks.toml` (or `~/.vibe/hooks.toml`) with `smol-toml`, already a
dependency, only to check it and to look for its own table names. When they
are absent it appends its tables as text at the end of the file and writes
nothing else, so every existing byte is kept; when the file does not end
with a newline it writes one first; a missing file is created. A
file that does not parse is left unchanged and logged. Both run at server
start. A user-level Vibe hooks file needs no trust step (section 1). Every
Claude hook entry has a timeout: 6 s for `PreToolUse`, which waits up to 3 s
for AM, and 3 s for the other events. The Vibe `seen` marker files live in one
private folder per launch (`AM_VIBE_SEEN_DIR`); AM removes that folder when the pane exits.

**F9. Operation log.** Every hook call is a write and is recorded in the
operation log like other writes (section 1). That is about four short
records per Claude subagent (acquire, start, settled, stop) plus one per
turn end, and for Vibe at most one `seen` per child per 5 minutes on top.
Accepted; the records also give the operator a history of denied spawns.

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
| `sampleIntervalSecs` | `5` | integer 2 to 30 |
| `staleSlotSecs` | `1800` | integer 900 to 86400 |

Fixed in code, not settings: `pendingSlotSecs` 60, `killGraceSecs` 5, hook
request limits 3 s for an acquire, 1 s for the unguarded post and 2 s for
other events, sweep period 60 s, total notification period 600 s, Vibe `seen` period 300 s.

`PUT /api/config` validates `resourceGuard` and answers HTTP 400 for an
invalid value. A request that omits the key keeps the stored value, so a save
from a client that does not know the key cannot reset the guard. This is a
deliberate exception to the rule of that route ("an omitted list is an empty
one", `server/src/index.js:2422`): an empty guard would mean defaults, and a
silent return to defaults is the failure to avoid. The stored value is read
inside the same revision-guarded commit that writes the new settings
(`index.js:2426-2433`), so two saves cannot interleave. An invalid stored
value keeps the last good settings and logs. When no read since start was
good there is no last good value: the guard then only measures, and a save
never stores the placeholder it runs with ("Build status", items 1 and 2).

The per-agent override holds `maxLiveSubagents`, `memorySoftBytes` and
`memoryHardBytes`; missing keys fall back to the instance value. The merged
result must satisfy the same rules, including `memoryHardBytes` not above the
instance `memoryTotalBytes`:

- The override route refuses a body whose merged result breaks a rule, with
  HTTP 400 naming the rule. Nothing is stored.
- `PUT /api/config` is never refused because of a stored override. When a
  new instance value makes a stored override invalid, AM ignores that
  override's memory keys (only they can be broken by an instance change),
  uses the instance values for them, and logs the session id once per change.

## 8. HTTP API

| Route | Purpose | Notes |
|---|---|---|
| `POST /api/agents/:id/spawn-guard?from=<id>` | slot events from the hooks | body `{ event: 'acquire' | 'start' | 'stop' | 'settled' | 'seen' | 'reconcile' | 'unguarded', key?, parentKey?, aliveKeys?, runId }`; answer `{ decision: 'allow' | 'deny', reason?, alive, limit, counted }`; needs `X-AM-Request: 1` (403 `request-not-allowed` without it) and `from` (400 `origin-required` without it, from the existing middleware); `from` must equal `:id`, else 403; unknown session or stale run id answers `allow` with `counted: false`. Only `acquire` is a decision. For every other event `decision` is always `allow` and the hook ignores the answer: it sends with a 2 s limit and exits 0 whatever happens |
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

- `alive`: a number for Claude panes, and for Vibe panes;
  `null` for every other CLI, and with a `reason` when the pane's hook is
  not active (`hook-not-installed`, `hook-tools-missing`, Vibe: `hook-silent`).
- `total`: Claude (and Vibe) from the guard, Codex from the roster, `null` for
  every other CLI.
- `memory` is `null` for a session with no local PTY host, and for a pane
  that has not been sampled yet.

No browser session or CSRF change: AM's API is local and uses the existing
request header rule.

## 9. Iterations

Every iteration: failing tests first, then the implementation, then its suites
from `server/` with `node ../scripts/run-suites.mjs <suite>`, and
`npm run verify` at the root before push. Each iteration is one commit set with
its own approval.

**it-0-approvals** - section 2. Completed 2026-12-23 (UTC; see "Build status", Dates).

**it-1-probes** - Completed 2026-12-23 (UTC), results in section 1. No code. One
Vibe probe (a child's own tool calls, a cancelled child) could not run; it-7's
live probe of 2026-12-26 answered the first question ("Build status").

**it-2-guard-settings** - Built. Tests first, new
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
- "the override route answers 404 for an unknown agent" (REQ-12)
- "an override hard limit above the instance total, or a soft limit above the instance hard limit, is refused with 400" (REQ-12)
- "an instance change that makes a stored override invalid is accepted, and that session uses the instance values" (REQ-12)
- "two settings saves on the same base revision: the second is refused and resourceGuard is the first one's" (REQ-17)
Implementation: `resource-guard-config.js`, `normalizeAmConfig` and
`PUT /api/config` in `index.js`, the override route.

**it-3-memory-sampler** - Built. Tests first, new `server/test/pane-memory.test.mjs`
with a fake `readProcessTree`:
- "the sample is the sum of the whole tree, grandchildren included" (REQ-1)
- "the peak keeps the highest sample of the launch and resets on a new launch" (REQ-1)
- "a tree at the soft limit marks the pane over budget and notifies once" (REQ-2)
- "a second crossing in the same launch does not notify again; a new launch notifies again" (REQ-2)
- "a process that disappears during the walk is skipped" (REQ-1)
- "a walk that fails keeps the last value and reports no new state" (REQ-18)
- "a session with no local PTY host is not sampled" (REQ-1)
- "the total is the sum over all panes, shell panes included, and turns over-total at the total limit" (REQ-19)
- "crossing the total notifies once, a second crossing within 10 minutes does not notify, and one after 10 minutes does" (REQ-19)
One test with the real `/proc` reader on a child the test starts itself.
- "isAgentCli is false for shell, files and trace and true for the agent CLIs, as before the move" (REQ-20)
- "claude and vibe carry processNames; fx carries none" (REQ-20)
Implementation: `pane-memory.js`, start and stop with the host in
`runner.js`; in `server/src/config.js` the new `processNames` field and
`isAgentCli`, moved from `server/src/index.js:1272` with no behaviour change
and imported back there.

**it-4-hard-limit** - Built. First the fixtures of section 4: the Claude trees are
recorded read-only from live panes; the Vibe and Codex trees are written (no
Vibe sign-in is needed for this iteration). Tests first, new
`server/test/memory-enforcer.test.mjs`, over those fixtures:
- "over the hard limit the heaviest unprotected descendant and its descendants get SIGTERM, children first" (REQ-3)
- "a Claude pane is protected by its command name before any breadcrumb, and by exactAgentPid after" (REQ-5)
- "the Vibe app server under vibe-rs and its vibe-background helper are never chosen" (REQ-5)
- "in every recorded shape the CLI's own processes and the processes between them and the root are never chosen" (REQ-3, REQ-5)
- "a Codex native binary under a node launcher, with or without bash above it, is never chosen" (REQ-5)
- "a nested CLI under a tool shell is not protected and can be chosen" (REQ-5)
- "with no process matching the CLI's names and no exactAgentPid, every direct child of the root is protected" (REQ-5)
- "a first-launch Claude pane (the root is claude) with a heavy direct child: that child is chosen, as in the resumed shape" (REQ-3)
- "a chosen subtree that contains a nested process named like the CLI is signalled whole" (REQ-5)
- "a CLI without processNames is never a target" (REQ-20)
- "a process still alive after the grace gets SIGKILL" (REQ-3)
- "with a 2 s interval the samples inside the grace neither clear the stage nor stop the pane" (REQ-4)
- "the guard disabled inside the grace: no SIGKILL is sent" (REQ-11)
- "still a target on the next sample stops the pane and notifies the operator" (REQ-4)
- "back under the limit clears the stage and stops nothing" (REQ-4)
- "with no unprotected descendant nothing is signalled and the pane is stopped on the next sample" (REQ-4)
- "descendants that survive the pane stop get SIGKILL" (REQ-4)
- "a pid whose start time changed is not signalled" (REQ-5)
- "a shell pane over the hard limit is reported, nothing is signalled, and the hard limit adds no notification to the soft-limit one" (REQ-20)
- "a stop that throws is logged and the stage stays marked: stage 1 does not run again for that launch" (REQ-20)
- "a pane whose walk failed in this sample is not a target in this sample" (REQ-18)
- "over the total limit the heaviest agent pane is the target when it is over its soft limit; a heavier shell pane is not" (REQ-19)
- "over the total limit with every agent pane under its soft limit nothing is signalled or stopped, sample after sample" (REQ-19)
- "over the total limit only one pane is a target at a time" (REQ-19)
- "over the total limit the largest pane is under its raised soft limit: the largest pane that is over its own soft limit is the target" (REQ-19)
- "a total target still over its soft limit after stage 1, with the sum still over the total, is stopped below its own hard limit" (REQ-19)
- "with the guard disabled nothing is signalled or stopped" (REQ-11)
Implementation: `memory-enforcer.js`.

**it-5-spawn-counter** - Built. Tests first, new `server/test/spawn-guard.test.mjs`
and `server/test/spawn-guard-http.test.mjs`:
- "the 4th spawn is denied with the reason text and the live count" (REQ-6)
- "a nested spawn counts in the same session" (REQ-6)
- "the same pending key acquired twice counts once" (REQ-6)
- "two concurrent acquires at 2 alive allow exactly one" (REQ-6)
- "a session override of 1 denies its 2nd spawn while another session's 2nd is allowed" (REQ-12)
- "with the guard disabled the 4th spawn is allowed and still counted" (REQ-11)
- "a start binds the pending slot named by the sidecar's toolUseId" (REQ-7)
- "with no sidecar a start binds the oldest pending slot and raises the total" (REQ-7)
- "a never-started pending slot ahead of a real one: after the real start and its settled event the count is 1, not 2" (REQ-7)
- "a start with no pending slot still counts as alive, and alive may pass the limit" (REQ-7)
- "a start for a key that is already live changes neither alive nor total" (REQ-7)
- "a stop releases the slot and the next spawn is allowed" (REQ-7)
- "a pending slot with no start is dropped after 60 s and was never counted in the total" (REQ-7)
- "a reconcile drops live slots that are not in the alive list and adds a listed id it does not hold, with the total raised only for an id never live before" (REQ-7)
- "a reconcile that lists an id already stopped adds nothing and leaves the total" (REQ-7)
- "a slot the sweep dropped is counted again by the next reconcile that lists it, and by a seen event, without raising the total" (REQ-7)
- "a start for a stopped key that was live before records the slot again, binds no pending slot and does not raise the total" (REQ-7)
- "a stop that arrives before its start leaves no live slot, clears its pending slot and counts the subagent once in the total" (REQ-7)
- "a seen event for a stopped key records nothing" (REQ-7)
- "two starts handled at the same time bind two different pending slots" (REQ-7)
- "a slot re-created by a seen event does not raise the total a second time" (REQ-7)
- "a reconcile keeps the child of a listed subagent, a slot younger than 10 s and a slot with an unknown parent" (REQ-7)
- "a seen event renews a live slot and re-creates one that was dropped, not stopped" (REQ-7)
- "the sweep drops a Vibe slot not seen for staleSlotSecs and keeps one seen 601 s ago" (REQ-7)
- "the sweep keeps a Claude slot whose transcript was written since, and one whose transcript cannot be read, but not past twice staleSlotSecs" (REQ-7)
- "a slot bound first-in-first-out has the parent 'unknown' unless the sidecar names it, and a reconcile keeps it" (REQ-7)
- "a quiet session reports no pending slot older than 60 s" (REQ-7)
- "the sweep reads transcripts at most once a minute per session" (REQ-7)
- "pane exit clears every slot, the total and unguardedAllows" (REQ-8)
- "a stale run id is allowed, logged, not counted, and does not raise unguardedAllows" (REQ-9)
- "an unguarded event raises unguardedAllows once; one whose key is already pending does not" (REQ-9)
- "over the total limit an acquire is denied with the total-limit text" (REQ-19)
- "with the guard disabled and the total over its limit an acquire is allowed" (REQ-11, REQ-19)
- "a request without X-AM-Request is refused with 403" (REQ-21)
- "a request without from is refused with 400 and one whose from is not the agent with 403, on a server started without AM_ALLOW_MISSING_ORIGIN" (REQ-21)
Implementation: `spawn-guard.js`, the endpoint, the exit hook in `runner.js`.
Time is the injected clock; no test waits on real time.

**it-6-claude-hook** - Built. Tests first, new
`server/test/claude-spawn-guard-hook.test.mjs` (runs the script against a
local fixture server, with the probe payloads of section 1 as fixtures) and
additions to `server/test/repin.test.mjs`, which already covers
`installClaudeRepinHook`:
- "PreToolUse posts acquire with the tool_use_id; a deny answer prints Claude's deny JSON with the reason" (REQ-6)
- "an allow answer prints nothing and exits 0" (REQ-6)
- "a PreToolUse inside a subagent posts that subagent's agent_id as parentKey" (REQ-7)
- "every request carries from=$AM_ID and the X-AM-Request header" (REQ-21)
- "SubagentStart posts start and SubagentStop posts stop with the agent_id" (REQ-7)
- "PostToolUse and PostToolUseFailure for Agent post settled with the tool_use_id" (REQ-7)
- "Stop posts reconcile with the running subagent ids of background_tasks, and posts nothing when the field is absent" (REQ-7)
- "an unreachable AM allows the spawn, writes one stderr line, exits 0, and tries the unguarded post with the key" (REQ-9)
- "a Claude process that is not the pane's own posts nothing" (REQ-22)
- "installing twice adds each entry once and keeps existing hooks" (REQ-10)
- "the new entries are added when the older AM hooks are already present" (REQ-10)
- "a settings.json that does not parse is left unchanged" (REQ-10)
- "the real readSidecar returns the ids of a whole sidecar and null for a missing or half-written one" (REQ-7)
After the implementation, one denied spawn is made in a Claude pane and its
transcript lines are saved as
`server/test/fixtures/claude-denied-spawn.jsonl` for it-10.
Implementation: `scripts/am-spawn-guard-hook.sh`, entries and their own
presence check in `installClaudeRepinHook`, the real `readSidecar` and
`readLastWrote` ports.

**it-7-vibe-hook** - **Built 2026-12-26; live probe run 2026-12-26.** The probe
used a logging user-level hook in a live Vibe 3.2.7 pane. It confirmed that a
child's `pre_tool` carries the child's `session_id` (so the `seen` event
holds), the `parent_session_id` on the child's `pre_agent`, and the hook's process
chain on a first launch ("Build status"). Still open, all for the next live
Vibe session alongside manual run 1 (deployed build, relaunched Vibe pane):
what fires when a child is cancelled; what fires when a finished child gets
another message; where Vibe shows a hook's stderr line; recording the live
process tree of a Vibe pane, first launch and resumed, to replace the written
fixture of it-4; listing the long-lived helpers under an idle pane's app
server for `processNames`; and checking that a `vibe -p` started from the
pane's tool shell posts nothing (the stand-in test below covers the shape).
Tests first, new
`server/test/vibe-spawn-guard-hook.test.mjs`, with the probe payloads as
fixtures. The lines below give the behaviours as first written, not the test titles:
- "pre_tool for agents.spawn posts acquire; a deny answer prints Vibe's deny JSON with the reason" (REQ-6)
- "pre_tool for another tool by the root posts nothing" (REQ-6)
- "pre_tool by a child posts seen with the child session id, and not again within 5 minutes" (REQ-7)
- "a child pre_agent posts start and a child post_agent posts stop with the child session id" (REQ-7)
- "the root's pre_agent posts hello; its post_agent posts nothing" (REQ-7)
- "an unreachable AM allows the spawn" (REQ-9)
- "a hook whose ancestry is sh, vibe-app-server, vibe-rs under the pane root posts; the same chain under a tool shell posts nothing" (REQ-22), run with real processes: the test starts the script under stand-in processes with those names
- "a nested vibe-rs whose parent is a tool shell named sh posts nothing" (REQ-22)
That a real Vibe pane
posts at all is part of manual run 1 (section 10), not of this test list.
The installer tests are in `server/test/vibe-spawn-guard-install.test.mjs`:
- "the AM hook tables are added once and other content is kept" (REQ-10)
- "a hooks.toml that does not parse, or defines hooks in another form, is left unchanged" (REQ-10)
- "the marker folder of a launch is private and is removed when the pane exits" (REQ-8)
Both files hold more cases than this list (the marker folder, the hook's exit
status, the write path, the three refusals); the files are the record.
Implementation: `scripts/am-vibe-spawn-guard-hook.sh`, the installer. The
hook tables are non-strict, so a hook failure allows the call.

**it-8-codex-cap** - **Built 2026-12-27** (image change approved by the operator
that day). Tests first, additions to `server/test/repin.test.mjs`: "managed
config: version 1 caps subagent threads at 3", "managed config: version 2
caps threads at 4, the root and 3 subagents", "managed config: sets nothing
else", "the cap check refuses a float" (Codex reads both keys as integers, so
a float such as `3.0` fails) and "the image installs it where Codex reads
managed config" (REQ-13). `server/test/dev-preview.test.mjs`: "every
Dockerfile COPY source is either swapped in place or a full-rebuild input",
"the image copies every full-rebuild input into /app/.image-inputs, and
nothing else", the PR 11 case of "selections whose image build inputs differ
from the running image are refused with the files" and its running-image
case for `codex-managed-config.toml`.
Implementation: a new `codex-managed-config.toml`, a `COPY` to
`/etc/codex/managed_config.toml` in the Dockerfile, and the file in
`REBUILD_FILES` and `/app/.image-inputs/`. Codex's requirements file has no
`agents` key, so the cap is not in `codex-requirements.toml`. If a real Codex
refuses the file: remove `codex-managed-config.toml`, its `COPY` to
`/etc/codex/managed_config.toml` and its name in the `/app/.image-inputs/`
`COPY` of the Dockerfile, its entry in `REBUILD_FILES`
(`server/src/dev-preview.js`), the PR 11 case and fixture and the
running-image case in `server/test/dev-preview.test.mjs` and the five
managed-config checks in `server/test/repin.test.mjs` (the three key checks,
the float check and the Dockerfile `COPY` check); drop REQ-13; correct the overview, README,
ADR and release guide in the same commit.

**it-9-visibility** - Built. Tests first, additions to
`server/test/agent-list.test.mjs` and new `web/test/paneResources.test.mjs`
and `web/test/resourceGuardSettings.test.mjs`:
- "a Claude agent reports subagents alive, total, limit and unguarded allows, and memory now and at peak" (REQ-14)
- "a Cursor pane reports alive and total as null and still reports memory" (REQ-14)
- "a Codex pane reports alive as null and total from its subagent roster" (REQ-14)
- "a session with no local PTY reports memory as null, and so does a pane not sampled yet" (REQ-14)
- "the list reports the total across panes and its state" (REQ-14)
- "the pane header shows alive of limit, total started, and memory now and at peak" (REQ-15)
- "a null count is shown as 'not counted'" (REQ-15)
- "an over-budget pane shows the mark with a text label" (REQ-15)
- "the Settings group saves valid values and shows the server's error for invalid ones" (REQ-17)
Implementation: `resources` in the agent DTO, `web/src/api.ts`,
`TerminalPane.tsx`, a "Resource guard" group in `SettingsView.tsx`. The
per-agent override has no UI in this version; it is set through the API. The
web change follows the `modern-web-guidance` skill.

**it-10-docs-verify** - Documents and test written; manual runs open. A regression guard, addition to
`server/test/delegation-pipeline.test.mjs`: "a denied spawn in the child's
transcript leaves the delegation completed, not uncertain" (REQ-16). It
passes on today's code (`server/src/delegation-scan.js:29-40`) and is there
to keep it so; it has no failing run first. Its fixture is
`server/test/fixtures/claude-denied-spawn.jsonl`, saved in it-6. Then:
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
- Integration: the endpoint and the settings routes over HTTP; the hook
  scripts (Claude and Vibe) against a fixture server with the recorded probe payloads; one real
  `/proc` read.
- Regression: delegation outcome with a denied spawn.
- Full: `npm run verify`.
- Manual 1 (not run yet): a prompt that asks for 6 parallel subagents, in a
  Claude pane, and in a Vibe pane. Pass: `resources.subagents.alive` never exceeds 3 in a 1 s
  poll of `GET /api/agents/:id`, all 6 tasks finish, the transcript shows the
  deny reason at least once, and `alive` is 0 at the end. In the same live
  Vibe session, with a logging hook beside AM's: the open it-7 items (section
  9 it-7: a cancelled child, a message to a finished child, the stderr line,
  the live process tree that replaces the it-4 fixture, the idle pane's
  helpers, the `vibe -p` check).
- Manual 2 (not run yet): in an agent pane, have the agent start a process that holds more
  than the soft limit: the pane is marked and one notification arrives.
- Manual 3 (not run yet): with the soft limit lowered to 300 MiB and the hard limit to
  600 MiB for one agent through the override route, have the agent start a process that holds 800 MiB: that
  process is stopped, the pane keeps running, the stage clears.
- Manual 4 (not run yet): the same in a shell pane: the pane is marked and nothing is
  stopped.
- Manual 5 (after each image rebuild): the Codex cap check of the release
  guide. Run once on 2026-12-27 against Codex 0.180.0 in a throwaway
  container: both managed keys are read (0 refused, 3 and 4 accepted, user
  values of 0 lose, the user's version 2 switch is kept, and with no user
  setting version 2 stays off; profile and `-c` values of 0 lose too). A
  Codex pane with 6 parallel subagents is not run yet; it covers version 1,
  which is on by default, and is repeated once with
  `[features] multi_agent_v2 = true` in the user's config for version 2.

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
  `SIGTERM` to the unprotected descendant with the largest subtree memory
  and to its descendants, and `SIGKILL` to each of them still alive 5
  seconds later.
  - Scenario: *Given* an agent pane over the hard limit with children of
    1.8 GiB and 0.4 GiB under the CLI, in the first-launch or the resumed
    shape, *When* the sample runs, *Then* only
    the 1.8 GiB child and its own descendants get `SIGTERM`; *Given* it is alive 5 s later, *Then*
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
  answer `allow` and record a pending slot. The limit is checked at the
  acquire only: a subagent that starts without a pending slot is counted
  and not refused (section 1, known limits).
  - Scenario: *Given* a session with 3 live subagents and a limit of 3,
    *When* a 4th spawn is requested, *Then* the answer is `deny` with the
    reason `3 subagents are alive; wait for one to finish, then retry.` and
    the count stays 3. [Functional correctness]
- **REQ-7** The system shall keep the slots of a session by the rules of
  F4: a start turns a pending slot into a live slot; a stop releases a live
  slot; a settled event or 60 seconds without a start removes a pending
  slot; a reconcile drops the live slots it neither lists nor reaches
  through a parent (except those younger than 10 s or with an unknown
  parent) and adds the listed ids it does not hold unless they were
  stopped; the sweep drops a live slot not seen for
  `staleSlotSecs`, except a Claude slot whose transcript was written since
  or cannot be read.
  - Scenario: *Given* 3 live slots, *When* one subagent's stop event arrives,
    *Then* a new spawn is allowed; *Given* a pending slot and no start for
    60 s, *Then* it is dropped and the total is unchanged; *Given* live slots
    A, B and C where C's parent is A, and a reconcile listing only A, *Then*
    B is dropped and A and C are kept. [Recoverability]
- **REQ-8** WHEN a pane exits, the system shall clear every slot, counter and
  memory state of its session.
  - Scenario: *Given* a pane with 2 live slots, 5 started and 1 unguarded
    allow, *When* its process exits, *Then* the session reports 0 alive, 0
    started, 0 unguarded allows and no memory sample. [Recoverability]
- **REQ-9** IF the hook gets no valid answer from AM within 3 seconds, THEN
  the spawn shall be allowed and, when AM later receives the hook's
  `unguarded` event for a key it holds no pending slot for, counted once in
  `unguardedAllows`. IF a request presents a run id that is not the pane's
  current one, THEN AM shall answer `allow` with `counted: false`, log it,
  and change no count.
  - Scenario: *Given* AM is not listening, *When* the Claude hook runs,
    *Then* it exits 0 with no decision output and one stderr line; *Given* a
    request with a stale run id, *When* AM answers, *Then* the decision is
    `allow`, `counted` is false, one log line is written and
    `unguardedAllows` is unchanged. [Fault tolerance]
- **REQ-10** The system shall add its hooks to a CLI's hook configuration
  without changing or removing any entry it did not write, shall add them
  also when its older hooks are already present, and shall leave a file it
  cannot parse unchanged.
  - Scenario: *Given* a `hooks.toml` with a user hook, *When* AM installs its
    hook twice, *Then* the user hook is unchanged and the AM tables appear
    once. [Modifiability]
- **REQ-11** The system shall read `resourceGuard` settings with the defaults
  of section 7, refuse invalid values with HTTP 400, keep the last good
  values when the stored file is unreadable or invalid (with no good read
  since start it only measures: "Build status", item 1), and, while `enabled` is `false`,
  start no stage, stop no pane and deny no spawn (a pane stop that had
  already begun is completed).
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
  subagent threads per session at 3, the default limit, as integers:
  `agents.max_concurrent_threads_per_session` 3 for multi-agent version 1 and
  `features.multi_agent_v2.max_concurrent_threads_per_session` 4 (the root and
  3 subagents) for version 2.
  - Scenario: *Given* the image's `codex-managed-config.toml`, installed as
    `/etc/codex/managed_config.toml`, *When* it is read, *Then*
    `agents.max_concurrent_threads_per_session` is 3 and
    `features.multi_agent_v2.max_concurrent_threads_per_session` is 4 (the
    root and 3 subagents). [Resource utilization]
- **REQ-14** `GET /api/agents` and `GET /api/agents/:id` shall report, per
  agent, subagents alive, total started, the limit and unguarded allows, and
  memory now, at peak, the limits and the state; `alive` and `total` shall be
  `null` where AM cannot count, and `memory` `null` with no local PTY host or before the first sample.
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
- **REQ-19** WHILE the guard is enabled and the sum of all panes' samples,
  shell panes included, is at or above `memoryTotalBytes`, the system shall
  deny new spawns with the reason `Host memory is over its limit; wait, then
  retry.`, notify the operator at most once in 10 minutes, and treat as a hard-limit target only the
  agent pane with the largest tree among those at or above their own soft
  limit.
  - Scenario: *Given* three agent panes of 1.6 GiB, 1.5 GiB and 1.5 GiB, a
    soft limit of 1.5 GiB and a total limit of 4.5 GiB, *When* a sample runs,
    *Then* the 1.6 GiB pane is the only target and an acquire from any
    session is denied with the total-limit text; *Given* a shell pane of
    4 GiB and three agent panes of 0.3 GiB, *When* samples run, *Then*
    spawns are denied, one notification is sent and nothing is signalled or
    stopped. [Resource utilization]
- **REQ-20** The system shall take no enforcing action in a pane that is not
  an agent CLI, and shall log, not throw, when stopping a pane is refused.
  - Scenario: *Given* a shell pane at 3 GiB with a hard limit of 2.5 GiB,
    *When* samples run, *Then* its state is `over-hard`, the one soft-limit
    notification of REQ-2 was sent and no other, and no signal is sent. [Fault tolerance]
- **REQ-21** The spawn-guard endpoint shall refuse a request without the
  `X-AM-Request: 1` header, without `from`, or with a `from` that is not the
  agent of the path; the hook scripts shall send both.
  - Scenario: *Given* a POST without the header, *When* it arrives, *Then*
    the answer is HTTP 403 and no slot changes; *Given* a POST with the
    header and no `from` on a server with the origin rule on, *Then* the
    answer is HTTP 400 and no slot changes. [Integrity]
- **REQ-22** The hook scripts shall send nothing to AM unless they run in the
  pane's own CLI process.
  - Scenario: *Given* a `claude -p` started by a shell tool inside a pane,
    *When* it spawns a subagent, *Then* the hook posts nothing and the pane's
    count is unchanged; *Given* a `vibe -p` started by a tool shell inside a
    Vibe pane, *When* it spawns a subagent, *Then* its hook posts nothing. [Integrity]

Non-functional: the sampler reads `/proc` for every pane each interval; with
20 panes of 30 processes that is about 1200 small reads per 5 s, done
asynchronously so the event loop is not blocked. Subagent transcripts are
statted at most once a minute per pane, and only for live slots past
`staleSlotSecs`, not per sample. [Time behaviour]

| REQ | Scenario | Test file | Iteration |
|---|---|---|---|
| REQ-1 | "the current value is 600 MiB" | `server/test/pane-memory.test.mjs` | it-3 |
| REQ-2 | "exactly one notification was sent" | `server/test/pane-memory.test.mjs` | it-3 |
| REQ-3 | "only the 1.8 GiB child and its own descendants get `SIGTERM`" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-4 | "the pane is stopped and the operator is notified" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-5 | "no signal is sent" | `server/test/memory-enforcer.test.mjs` | it-4 |
| REQ-6 | "the answer is `deny` with the reason" | `server/test/spawn-guard.test.mjs`, `spawn-guard-http.test.mjs`, `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs` | it-5, it-6, it-7 |
| REQ-7 | "a new spawn is allowed", "B is dropped" | `server/test/spawn-guard.test.mjs`, `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs` | it-5, it-6, it-7 |
| REQ-8 | "the session reports 0 alive" | `server/test/spawn-guard.test.mjs`, `vibe-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-install.test.mjs` (the marker folder) | it-5, it-7 |
| REQ-9 | "exits 0 with no decision output" | `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs`, `spawn-guard-http.test.mjs` | it-5, it-6, it-7 |
| REQ-10 | "the AM tables appear once" | `server/test/repin.test.mjs`, `vibe-spawn-guard-install.test.mjs` | it-6, it-7 |
| REQ-11 | "the answer is HTTP 400", "it is allowed" | `server/test/resource-guard-config.test.mjs`, `resource-guard-api.test.mjs`, `memory-enforcer.test.mjs`, `spawn-guard.test.mjs` | it-2, it-4, it-5 |
| REQ-12 | "it is denied, and another session's 2nd spawn is allowed" | `server/test/resource-guard-api.test.mjs`, `spawn-guard.test.mjs` | it-2, it-5 |
| REQ-13 | "`agents.max_concurrent_threads_per_session` is 3 and `features.multi_agent_v2.max_concurrent_threads_per_session` is 4" | `server/test/repin.test.mjs` "managed config: version 1 caps subagent threads at 3", "managed config: version 2 caps threads at 4, the root and 3 subagents", "managed config: sets nothing else", "the cap check refuses a float", "the image installs it where Codex reads managed config"; that Codex applies it only by the live check (release guide, section 10 Manual 5) | it-8 |
| REQ-14 | "`{ alive: 2, total: 5, limit: 3, unguardedAllows: 0 }`" | `server/test/agent-list.test.mjs` | it-9 |
| REQ-15 | "a mark with a text label" | `web/test/paneResources.test.mjs` | it-9 |
| REQ-16 | "the outcome is `completed`" | `server/test/delegation-pipeline.test.mjs` | it-10 |
| REQ-17 | "the stored limit is still 5" | `server/test/resource-guard-api.test.mjs` (the Settings page's whole-config save included), `web/test/resourceGuardSettings.test.mjs` | it-2, it-9 |
| REQ-18 | "the pane still reports 1 GiB and nothing is signalled" | `server/test/pane-memory.test.mjs`, `memory-enforcer.test.mjs` | it-3, it-4 |
| REQ-19 | "the 1.6 GiB pane is the only target", "nothing is signalled or stopped" | `server/test/pane-memory.test.mjs`, `memory-enforcer.test.mjs`, `spawn-guard.test.mjs` | it-3, it-4, it-5 |
| REQ-20 | "no signal is sent" | `server/test/pane-memory.test.mjs`, `memory-enforcer.test.mjs` | it-3, it-4 |
| REQ-21 | "the answer is HTTP 403", "the answer is HTTP 400" | `server/test/spawn-guard-http.test.mjs`, `claude-spawn-guard-hook.test.mjs` | it-5, it-6 |
| REQ-22 | "the hook posts nothing" | `claude-spawn-guard-hook.test.mjs`, `vibe-spawn-guard-hook.test.mjs` | it-6, it-7 |

## Assumptions and open questions

- Confirmed 2026-12-27 with Codex 0.180.0 in a throwaway container (was an
  assumption): Codex reads both keys of `/etc/codex/managed_config.toml`, the
  managed values win over user values, and a user's version 2 switch is kept.
  Open: a Codex pane with 6 subagents, and the same check for each new Codex
  (the image installs `@latest`). The fallback is in it-8.
- Confirmed 2026-12-26 by the it-7 live probe (was an assumption): a Vibe
  child's own tool calls fire `pre_tool` with the child's `session_id`; the
  child's `pre_agent` carries the root's as `parent_session_id`.
- Assumption: a Vibe child that gets another message fires `pre_agent`
  again with the same `session_id` (Vibe's hook scope is per turn,
  `vibe/app_server/_local_client_hooks.py:402`; not probed: the it-7 probe
  of 2026-12-26 did not answer it, and it stays open for the next live Vibe session alongside manual run 1). If
  it fires nothing, the stopped-key start rule has no Vibe
  case and the known limit on messaged children is rewritten there.
- Assumption: a Vibe child that is cancelled fires no `post_agent`. Its slot
  is then dropped by the sweep, up to `staleSlotSecs` after it was last
  seen; until then the session has one slot fewer.
- Assumption: the command names in `processNames` for Cursor and Codex
  (`cursor-agent`, the prefix `codex`) are right; neither CLI runs on this host. A wrong
  name falls back to protecting every direct child of the root (section 4,
  rule 5). Two consequences of a wrong name: on a first launch the CLI's
  children are protected, so stage 1 can choose only processes below them
  and otherwise stage 2 stops the pane; in the resumed Codex shape (bash,
  node launcher, native binary) the launcher is protected and the native
  binary is not, so stage 1 could signal it. For Claude this lasts until
  the first breadcrumb. For Codex it lasts the whole launch, because the
  runner trusts a Codex breadcrumb through the same name test
  (`runner.js:1617-1618`); AM's existing Codex pinning would not work
  either in that case. The it-4 Codex fixtures use the name `codex` and so
  prove the rules, not the real name. The names for
  Claude and Vibe were read on this host.
- Assumption: a Vibe pane's root is `vibe-rs` on a first launch and bash
  with `vibe-rs` as its child when resumed, as in the probe run. The it-7
  live probe of 2026-12-26 recorded the first-launch shape (`vibe-rs` as
  the pane root); the resumed shape is not yet recorded live.
- Assumption: Claude writes a subagent's `meta.json` before `SubagentStart`
  often enough for the exact binding; when it does not, the oldest pending
  slot is used (section 5).
- Accepted limit, not an open question: a process that leaves the pane's
  tree is not counted (section 1). Matching by `AM_RUN_ID` in the process
  environment is left for later.
- For the owner to confirm at the review (section 2, "Total limit"): (a)
  with a per-agent override the heaviest pane over its own soft limit is
  taken, not the heaviest pane of all; (b) a pane taken for the total can be
  stopped while under its own hard limit; (c) while the total stays over its
  limit, agent panes over their soft limit are taken one after another.
- Open question (does not block): should a pane that is `over-soft` also have
  new spawns denied? Not planned.
- Not done: roadmap link and work items; this repository has no roadmap file
  and no GitLab project.

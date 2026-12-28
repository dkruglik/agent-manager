# ADR 0001: Resource guard

Status: accepted. Decisions taken on 2026-12-22, 2026-12-23, 2026-12-24 and 2026-12-27 (the Codex cap's image change). **Decisions 1 and 4, the memory limits, were
reversed on 2026-12-28**: see the end.

## Context

An unattended Claude run started 12 subagents, up to 4 alive at once, each
with its own test and lint processes. Host memory was not limited. The project
rule "one writing subagent at a time" is prompt text, and a model can ignore
it. AM sees every pane, so the guard belongs in AM.

The container mounts cgroup v2 read-only and has no systemd, so AM cannot
create a cgroup per pane.

## Decisions

1. **Sample `/proc` and send signals from AM, not a per-pane cgroup.** AM sums
   `VmRSS` over each pane's process tree every few seconds. At the hard limit
   it sends `SIGTERM`, then `SIGKILL`, to the heaviest non-CLI descendant, and
   stops the pane if that is not enough. A per-pane cgroup is the extension
   point if the container ever allows it.
2. **Hooks fail open.** When AM cannot be reached, the hook allows the spawn
   and tries to report it as unguarded. A broken guard must not stop agents from
   working.
3. **AM is the single counter, kept in memory.** Hooks report events and AM
   decides. A server restart ends every local pane, so the count restarts at 0
   and no file needs to be kept in step. A live slot not seen for
   `staleSlotSecs` is dropped, unless it is a
   Claude subagent whose transcript was written since (renewed) or cannot be
   read (kept until twice `staleSlotSecs`).
4. **Protection by process name.** The agent CLI and its ancestors are never
   signalled. They are found by the process names of the CLI catalog entry.
   Only Claude, Codex, Cursor and Vibe have process names. Other agent CLIs
   and shell panes are sampled and marked, never signalled or stopped.

## Consequences

- A process can pass a limit between two samples.
- `VmRSS` counts shared pages once per process, so the sum can be too high.
- An unreachable AM lets a spawn through. `unguardedAllows` rises only when
  the hook's follow-up report reaches AM; with AM down nothing is counted.
- A CLI that changes its process name can lose its protection.
- A restart loses the count; panes end at the same time.
- If the settings file cannot be read at start, or its stored guard is not valid,
  the guard only counts until valid settings are read or saved. In that
  state `GET /api/config` shows the defaults with the guard off; a save that
  sends them back unchanged, or leaves `resourceGuard` out, keeps the stored
  value, and a changed limit that still carries the placeholder's
  `enabled: false` is refused with HTTP 400, so the Settings page cannot
  store a switched-off guard by accident. Any other valid body stores a value and
  ends the state: one with `enabled: true`, `{ "enabled": false }` alone, or a
  partial body without `enabled` (completed from the defaults, so the guard
  is on). If the
  settings file cannot be read, the save is refused.
- The Vibe hook is built from recorded Vibe 3.2.7 payloads. A logging hook
  in a live Vibe 3.2.7 pane confirmed the calls and the process shape on
  2026-12-26; the hook itself has not run in a live Vibe pane. Codex is capped by Codex itself (decided 2026-12-27):
  the image installs `agents.max_concurrent_threads_per_session = 3` and, for
  Codex's multi-agent version 2, `features.multi_agent_v2.max_concurrent_threads_per_session = 4`
  (root included) in `/etc/codex/managed_config.toml`, which no user, project
  or command-line config overrides (Codex's requirements file has no such key).
  Fixed at image build. The image installs the latest Codex, so the cap must be
  checked live after each rebuild (release guide). Cursor has memory limits only, by design.

## Reversal of the memory limits (2026-12-28)

The memory limits are removed; the subagent limit stays.

- The sum of `VmRSS` counts shared pages once per process. In the container it
  read 3.8 GiB where 2.0 GiB were in use, so AM refused subagents and stopped
  processes while memory was free.
- A fixed budget per pane kept one busy pane from using what idle panes left.
- No process had been ended by the container's own memory limit.

Panes share the container's memory again, as before the guard. The cost: if it
runs out, the system chooses what to end, and that can be Agent Manager. A
later guard should compare the container's real use with its real limit
instead of adding up panes.

The slots of subagents that ended without a report are now freed by a timer of
their own (`server/src/slot-sweeper.js`); it ran inside the memory sampling.
Stored memory keys are ignored and dropped by the next settings save.

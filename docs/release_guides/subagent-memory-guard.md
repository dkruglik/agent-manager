# Release guide: subagent and memory guard per session

> The memory limits described here were removed on 2026-12-28: see
> [Memory limits removed](remove-memory-limits.md). The subagent limit stays.

Branch: `feature/subagent-memory-guard` · MR: not opened yet · Plan: `docs/plans/subagent_memory_guard.plan.md` it-2 to it-10 (it-7 not yet run in a live Vibe pane; the it-8 Codex cap needs an image rebuild) · Date: 2026-12-23, Codex cap 2026-12-27

Placeholders used below: `<AM_URL>` is the base URL of your Agent Manager (loopback, for example `http://localhost:7860`), `<AM_PORT>` is its port (exported as `AM_PORT`), `<AM_ID>` is the id of a Claude agent pane (exported as `AM_ID`), `<SHELL_ID>` is the id of a shell pane. Ids come from `GET /api/agents`.

## What changes for users

Each agent session now has a limit on live subagents and a memory budget. Both are on by default after deploy. Details: README section "Limit subagents and memory per session".

- Subagents: a Claude pane or a Vibe pane may have 3 subagents alive at once. The next spawn is denied with a text that tells the agent to wait and retry. This works through hooks that Agent Manager installs at server start: into Claude's `settings.json`, and into `hooks.toml` in the Vibe home. The Vibe hook was tested against recorded Vibe 3.2.7 payloads only; it has not run in a live Vibe pane. Codex is limited to 3 open subagent threads by Codex itself, through a setting the container image installs (`/etc/codex/managed_config.toml`); Settings do not change it. Cursor and the other CLIs have no spawn limit.
- Memory: each pane has a soft limit of 1.5 GiB (the pane is marked and you get one notification) and a hard limit of 2.5 GiB (the heaviest child process is stopped, then the pane if it is still over). Across all panes, shell panes included, the total is 4.5 GiB; at the total, new subagents are denied. Shell panes and CLIs without a process name (Antigravity, opencode, pi, Hermes, OpenClaw, fx) are measured and marked, never stopped. Codex shows only a started total.
- A pane that cannot be stopped is announced and left alone until it is back under its limit; see the README.
- Where to see it: `resources` in `GET /api/agents` and `GET /api/agents/<id>`, and the header of each pane.
- Where to change it: Settings > Resource guard, `resourceGuard` in `PUT /api/config`, and per session `PUT /api/agents/<id>/resource-guard`.

## Before deploy

1. Make sure `jq` and `curl` are on the `PATH` of the Agent Manager server process. Without them the spawn limit does not count Claude or Vibe subagents, and those panes show "subagents not counted: jq or curl is missing". Check as the user that runs the server:

```bash
command -v jq curl
```

Expected: two paths, one per tool.

2. Plan for the restart. A restart of Agent Manager ends every pane, as any restart does. Finish or park running work first.

3. At start Agent Manager merges six hook entries into Claude's `settings.json` (`$CLAUDE_CONFIG_DIR/settings.json`). It appends to the existing hook lists and does not remove anything. The entries are listed in `docs/development.md`, section "Spawn-guard hook".
4. At start Agent Manager also adds three `[[hooks]]` tables named `am-spawn-guard-*` to `hooks.toml` in the Vibe home (`$VIBE_HOME`, else `~/.vibe`). The existing content is kept and the tables follow it. Nothing is written when the file does not parse, defines `hooks` in another form than `[[hooks]]` tables, changed while the server was installing, or holds one of the three tables `am-spawn-guard-pre-tool`, `am-spawn-guard-pre-agent` and `am-spawn-guard-post-agent` but not all three with this script path (only those exact names count as Agent Manager's); the server log then says why, and Vibe panes show "subagents not counted: the spawn hook is not installed". Vibe reads its hooks when it starts: relaunch each Vibe pane after the deploy. On later starts the complete tables are found and left as they are, without a log line.

### Environment variables

Nothing to set. One optional variable is new: `AM_VIBE_SPAWN_GUARD=0` keeps the server from adding its tables to Vibe's `hooks.toml` (the test runner sets it; leave it unset in production). The server also does not add them when it runs inside an Agent Manager pane or when its data folder is in the system temp folder. `.env.example` is unchanged, and no secrets are added. The defaults are in `server/src/resource-guard-config.js` and are changed in Settings, not in the environment.

### Other requirements

No new dependency and no CI change. One Dockerfile change, approved on 2026-12-27: `codex-managed-config.toml` is copied to `/etc/codex/managed_config.toml` (and into `/app/.image-inputs/`). It takes effect only with a container image rebuild.

## Deploy

Rebuild and restart Agent Manager the way your installation normally does (container image rebuild or stop and start of the server process, from the same working directory with the same environment). The web client changed, so it must be rebuilt with the server. The Codex subagent cap is a file the image installs (`/etc/codex/managed_config.toml`), so it needs a container image rebuild; a restart of the server process alone does not install it.

### Migrations

None. There is no database. The guard keeps its counts in memory, and `resourceGuard` and the per-session override are optional fields in existing stored files; old files load unchanged. A server restart starts the subagent count at 0.

No manual data steps.

## After deploy: check the feature

Run from any shell that can reach `<AM_URL>`. Set the values once:

```bash
export AM_PORT=<AM_PORT>
export AM_ID=<AM_ID>
```

### 1. Settings show no problem note

Open Settings > Resource guard and read it. Expected: no problem note, and the guard switched on with 3, 1.5 GiB, 2.5 GiB and 4.5 GiB unless you changed them.

Same check over the API:

```bash
curl -sS -H 'X-AM-Request: 1' "http://localhost:$AM_PORT/api/config" | jq '{resourceGuardProblem, resourceGuardEnforcing}'
```

Expected: `resourceGuardProblem` is `null` and `resourceGuardEnforcing` is `true`. If a problem text shows, the stored `resourceGuard` in `am-config.json` is not valid: the guard only measures. In Settings > Resource guard tick "Guard enabled" first, then set your limits (each field is saved when you leave it). The tick stores the defaults, switched on, and they apply to running panes at the next sample; if your limits are higher than the defaults, fix the stored value by hand instead (it is read again within 30 seconds), then reload the Settings page to see the corrected values: a page opened before the correction still shows the defaults with the guard off, and leaves the guard out of its saves until a guard field is changed on it. Then check again. A changed limit with the guard still off is refused. If the text says the settings file could not be read, fix the file: every save is refused until it can be read.

### 2. The hook is active in a Claude pane

```bash
curl -sS -H 'X-AM-Request: 1' "http://localhost:$AM_PORT/api/agents/$AM_ID" | jq .resources
```

Expected: `subagents.limit` is `3`, `subagents.alive` is a number (not `null`), `memory.state` is `ok`. If `alive` is `null` with `reason` `hook-not-installed` or `hook-tools-missing`, see the README section "API fields" and `docs/development.md` ("Spawn-guard hook"); install the tool or fix the cause in the server log, then restart.

### 3. Manual run 1: a prompt for 6 parallel subagents (Claude pane)

Action: in the Claude pane `<AM_ID>`, send the prompt "start 6 subagents in parallel, each one prints its number". Safe: it only spawns subagents. While it runs, poll once a second:

```bash
while true; do curl -sS -H 'X-AM-Request: 1' "http://localhost:$AM_PORT/api/agents/$AM_ID" | jq -c '.resources.subagents'; sleep 1; done
```

Stop the loop with Ctrl-C when the agent is done. Expected: `alive` never exceeds 3, all 6 tasks finish, the transcript shows the deny text ("subagents are alive; wait for one to finish, then retry.") at least once, and `alive` is 0 at the end. Not verified in the build run.

### 4. Manual run 2: the soft limit

Action: in the agent pane, ask the agent to start a process that holds more than 1.5 GiB. Read the figures:

```bash
curl -sS -H 'X-AM-Request: 1' "http://localhost:$AM_PORT/api/agents/$AM_ID" | jq .resources.memory
```

Expected within one sample interval (5 s): `state` is `over-soft`, the pane header is marked, and one notification arrives. Not verified in the build run.

### 5. Manual run 3: the hard limit with a lowered override

Action: lower the limits for this one session to 300 MiB soft and 600 MiB hard. It changes only this session's override and is undone by the last command of this check:

```bash
curl -sS -X PUT "http://localhost:$AM_PORT/api/agents/$AM_ID/resource-guard?from=$AM_ID" -H 'X-AM-Request: 1' -H 'Content-Type: application/json' -d '{"memorySoftBytes": 314572800, "memoryHardBytes": 629145600}'
```

Ask the agent to start a process that holds 800 MiB. Expected: that process is stopped, the pane keeps running, and `resources.memory.state` returns to `ok`. Then clear the override:

```bash
curl -sS -X PUT "http://localhost:$AM_PORT/api/agents/$AM_ID/resource-guard?from=$AM_ID" -H 'X-AM-Request: 1' -H 'Content-Type: application/json' -d 'null'
```

Not verified in the build run.

### 6. Manual run 4: a shell pane is never stopped

Action: open a shell pane, hold more than 1.5 GiB in it (or lower the override as in check 5, with `<SHELL_ID>`), then read:

```bash
curl -sS -H 'X-AM-Request: 1' "http://localhost:$AM_PORT/api/agents/<SHELL_ID>" | jq .resources.memory
```

Expected: the pane is marked (`over-soft` or `over-hard`) and nothing in it is stopped. Not verified in the build run.

## Rollback

Switch the guard off: set `resourceGuard.enabled` to false in Settings > Resource guard. It takes effect at the next sample, with no restart. With it off, Agent Manager sends no signal, stops no pane and denies no spawn; it still measures and shows the fields. The Codex cap stays: it is Codex's own setting in the image, and only an image built without `codex-managed-config.toml` removes it.

Or deploy the previous build. The hook entries left in Claude's `settings.json` are harmless without the server route: the hook allows the spawn when Agent Manager does not answer. They are listed in `docs/development.md`, section "Spawn-guard hook". The three `am-spawn-guard-*` tables left in Vibe's `hooks.toml` are harmless in the same way while the script file exists. If the previous build's folder no longer holds `scripts/am-vibe-spawn-guard-hook.sh`, every Vibe tool call runs a missing command: remove the three tables by hand then. There is nothing to undo in data.

## Known limits

- TODO(operator): the Vibe spawn hook has not run in a live Vibe pane. After deploy, relaunch a Vibe pane, give it one prompt and check that its header shows "0 of 3 subagents alive" and not "subagents not counted: the spawn hook has not reported yet". If it shows "the spawn hook is not installed", the tooltip gives the server's reason. Then repeat check 3 (the six-subagent run) in that Vibe pane. A live probe with a logging hook confirmed the hook calls and that a subagent's own tool calls carry its session id. Three questions are still open and are not answered by that run: what a cancelled subagent reports, what a finished subagent reports when it gets another message, and where Vibe shows a hook's stderr line.
- TODO(operator): the Codex subagent cap (plan it-8). Codex 0.180.0 was checked on 2026-12-27 in a throwaway container (see below); a Codex pane with 6 subagents has not run. After the image rebuild, check that `cat /etc/codex/managed_config.toml` in the container shows `max_concurrent_threads_per_session = 3` under `[agents]` and `= 4` under `[features.multi_agent_v2]`, start a Codex pane, and check that it starts without a config error. Then give it a prompt for 6 parallel subagents: Codex should keep at most 3 open at once. That run covers multi-agent version 1, which is on by default; repeat it once with `[features] multi_agent_v2 = true` in the user's `config.toml` for version 2. Repeat this check after each image rebuild that brings a new Codex: the image installs `@openai/codex@latest`, and only this check proves that Codex still applies the cap. If Codex refuses the file, follow the fallback in plan it-8 (`docs/plans/subagent_memory_guard.plan.md`). The check on 2026-12-27 with Codex 0.180.0 in a throwaway container: a managed value of 0 was refused for each key ("… must be at least 1"), so Codex reads both; 3 and 4 were accepted; a user `max_threads = 0`, or a user version 2 value of 0, beside them was accepted, so the managed values took effect; a user's `multi_agent_v2 = true` or `false` was kept, and with no user setting version 2 stayed off (`codex features list`); a profile (`<name>.config.toml` with `--profile`) or command-line (`-c`) value of 0 for either key was refused without the managed file and had no effect with it.
- TODO(operator): run the manual checks above after deploy; none was run in the build run.
- If the stored `resourceGuard` in `am-config.json` is not valid when Agent Manager starts, the guard only measures until "Guard enabled" is ticked in Settings or the file is corrected. Check after deploy that Settings shows no problem note (check 1).
- Cursor panes get the memory budget but no spawn limit. Codex panes are capped at 3 open subagent threads by Codex itself, fixed at image build; Agent Manager counts only their started total, up to 60 seconds old.
- Memory is the sum of `VmRSS` over the pane's process tree; shared pages count once per process, so it is a guard value, not exact accounting.

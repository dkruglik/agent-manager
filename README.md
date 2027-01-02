---
title: Agent Manager
emoji: 🖥️
colorFrom: gray
colorTo: indigo
sdk: docker
app_port: 7860
header: mini
pinned: false
license: apache-2.0
short_description: Private cloud manager for AI coding CLI sessions
---

# Agent Manager

**Your coding agents, together in one private workspace.**

Run Claude Code, Codex, Antigravity CLI, Cursor CLI, Vibe CLI, opencode, pi, Hermes, OpenClaw and fx from
your browser. Follow several tasks side by side, read the conversation or open
the terminal, and pick up from another device while your Space stays running.

[![Open in Hugging Face Spaces](https://huggingface.co/datasets/huggingface/badges/resolve/main/open-in-hf-spaces-sm.svg)](https://huggingface.co/spaces/lvwerra/agent-manager-template)

[Get started](#get-started)
· [Development](docs/development.md)
· [Report an issue](https://github.com/huggingface/agent-manager/issues)

![Agent Manager showing Claude Code and Codex conversations side by side, with grouped sessions in the sidebar.](docs/images/agent-manager.png)

*The current interface with example conversations.*

## What you can do

- **Keep several tasks in view.** Group sessions by project, arrange them side by
  side, and use Overview to see who is working and whose reply needs your attention.
- **Read at the level you need.** Switch between the live terminal and a
  conversation reader with formatted replies, expandable tool activity, search,
  and earlier history. Reader support depends on the agent's transcript format.
- **Work with your files.** Browse workspace folders, preview and edit files,
  upload documents or screenshots, and keep a shell beside your agents.
- **Give agents shared context.** Manage reusable skills in one place and let
  agents discover, message, and wait for other sessions through the local API.
- **Keep the agents current.** Update each CLI from **Settings → General →
  Agents** without rebuilding the Space.
- **Check usage and schedule work.** See token usage, estimated costs, and
  available quota information; schedule prompts and enable device notifications.
  Available usage details vary by provider.
- **Bring another machine.** Connect an agent running on your laptop or a remote
  server to the same workspace's conversation view.

Each session has its own conversation. Sessions can share a folder when you want
them to work on the same project; groups organize the interface and do not isolate
files or credentials. Use your own provider login or API keys.

## Get started

You need a Hugging Face account and access to at least one supported coding agent.
The app runs in a Docker Space; a **private storage bucket mounted at `/data`**
keeps your files, logins, and conversation history across restarts.

1. Open the [Agent Manager template](https://huggingface.co/spaces/lvwerra/agent-manager-template)
   and choose **⋮ → Duplicate this Space**. Set visibility to **Private**.
2. In your new Space's **Settings → Storage Buckets**, create or select a
   **private** bucket, mount it at **`/data`**, and use **read-write** access.
   Do this before signing in to agents. See the
   [Hugging Face storage guide](https://huggingface.co/docs/hub/spaces-storage)
   for the mount controls.
3. Once the Space is running, open the app. The **first-run window** lists the
   agents in your image, shows which are ready, and walks you through connecting
   one — either by opening a session and following its sign-in, or by adding an
   API key as a Space secret. Reopen it from **Settings → General → Show guide**.

   For **Codex**, choose **Sign in with Device Code** in the session. Its
   ChatGPT option redirects to `localhost` on the machine the agent runs on,
   which your browser cannot reach from a Space.
4. Send your first task. Add another session to review it, or create a group to
   keep both in view. **Overview** brings you back to all your sessions.

> **Keep both the Space and its bucket private.** Agent Manager has no login of
> its own: anyone with access to the app can use its shell and logged-in agents.
> The public template is an installation page. The
> [privacy lock](docs/privacy-lock.md) helps detect an exposed instance.

Agent Manager is open source under Apache 2.0. Your agent subscriptions or API
usage, Space hardware, and storage follow their providers' billing.

<details>
<summary>Set up the Space and bucket with Python instead</summary>

Install the Hub client and sign in with an account that can create Spaces and
buckets in your namespace:

```bash
pip install -U huggingface_hub
hf auth login
```

The names come from the account you just signed in as:

```python
from huggingface_hub import HfApi, Volume

api = HfApi()
username = api.whoami()["name"]
space_id = f"{username}/agent-manager"
bucket_id = f"{username}/agent-manager-data"

api.create_bucket(bucket_id, private=True, exist_ok=True)
api.duplicate_repo(
    from_id="lvwerra/agent-manager-template",
    to_id=space_id,
    repo_type="space",
    private=True,
    space_volumes=[
        Volume(type="bucket", source=bucket_id, mount_path="/data"),
    ],
)
```

Open `https://huggingface.co/spaces/<your-username>/agent-manager` when the
build finishes, then continue from step 3 above. To attach a bucket to an existing
Space, use the same Settings controls or the
[Hub volume API](https://huggingface.co/docs/huggingface_hub/guides/manage-spaces#mount-volumes-in-your-space).

</details>

## What happens when you leave?

Closing the browser or switching devices does **not** stop your agents. They run
in the Space's backend as long as the Space stays awake.

A Space sleep, restart, or rebuild ends running processes. With the bucket
mounted, saved workspace files and checkpointed CLI state survive. Agent Manager
can restart eligible sessions and resume conversations where the CLI supports it;
it cannot preserve a running shell command through a reboot. Each restarted agent
is then told that its tool calls and background listeners were interrupted, so an
unfinished turn picks up by itself. Configure both in **Settings → General →
Restart sessions after a reboot** ([details](docs/session-revive.md)).

Without a bucket, local files and logins are temporary. For details on what is
saved, see [state checkpoints](docs/agent-state-checkpoints.md).

## Stopping, deleting and idle sessions

**Stop ends what the session started.** Stop, restart, archive and delete end
all processes of the session's launch, including background work an agent left
running, such as a server or a `nohup` job. Each is asked to exit first. What is
still alive is killed after about 8 seconds, or 12 seconds for a process that
detached from the pane.

Limits:

- Stop does nothing when the CLI has already exited. Archive and delete still
  end what it left behind. Starting the session again does not; stopping it
  afterwards does.
- Without `/proc` (macOS), stop ends only the pane, not the other processes it
  started.
- Shared Codex tasks are not stopped. They and their tools run on the shared
  server.
- A process that detached and then cleared its environment or rewrote its
  process title is not found.
- If Agent Manager exits during those seconds, the kill is not sent. A later
  archive or delete of the session tries again.

**Delete waits.** A delete returns once those processes have ended. The session
shows **Deleting…** meanwhile. This takes up to about 12 seconds. Delete also
removes the saved terminal history. While a process of the session could not be
ended, the delete is refused (`session-sweep-pending`); archive is refused the
same way while a process that survived an earlier stop still runs. The session is
then stopped, but not archived or deleted. The server log's `[sweep]` line names
the process or the cause; try again in some seconds. If repeating does not help,
the operator ends the named process on the host (agents never do that
themselves).

**A launch that fails says so.** If a CLI cannot be started, you get an error
instead of a session that silently does nothing. The session stays, stopped,
and the task is not run later. Retry it or delete it. A CLI that starts and
exits at once is not reported this way; its pane shows as stopped.

**Stop idle agents.** Set **Settings → General → Stop idle agents**, or
`idleStop.after` in `am-config.json`, to `never` (default), `6h`, `24h` or
`72h`. An agent that has been waiting with nothing to do for that long is
stopped, not archived. Its next prompt resumes the conversation. An agent keeps
running while it:

- is working or waiting for an answer;
- has a delegation or queued prompt open, or a live subagent;
- is pinned, or its group is;
- is open in a browser tab, even a hidden one;
- has unsent text on its input line;
- has a process besides the CLI and its known helpers. A running MCP server
  usually counts, so such an agent is not stopped.

Stopping also ends a timer or wake-up that the CLI keeps inside itself, so it
never fires.

Only a Claude, Cursor, Vibe or local Codex session whose conversation can be
resumed is stopped. Shells and other CLIs are never stopped this way.

**Agents can retire their own helpers.** An agent may archive an agent that it
spawned, and may spawn a Claude agent and receive its result back. See
[Delegation and sender identity](docs/agent-delegation-workflow.md).

## Limit subagents per session

The resource guard limits how many subagents a session runs at once. It is on
by default. It does not limit memory: panes share what the container has.

### Settings

Set them under **Settings → General → Resource guard**, or as `resourceGuard` in
`am-config.json`.

| Setting | Default | Valid values |
| --- | --- | --- |
| `enabled` | `true` | `true` or `false` |
| `maxLiveSubagents` | `3` | integer, 1 to 32 |
| `staleSlotSecs` | `1800` | integer, 900 to 86400 |

`PUT /api/config` answers HTTP 400 for an invalid value, for a `resourceGuard`
key it does not know and for `null`. A request without the `resourceGuard` key
keeps the stored value; when the stored value is not valid and Agent Manager
holds good settings from before, it stores those last good values. A partial
`resourceGuard` body is completed from the stored values and then checked. When
the stored values are not valid, it is completed from the last good values, or
from the defaults with the guard on. The keys of the removed memory limits
(`memorySoftBytes`, `memoryHardBytes`, `memoryTotalBytes`,
`sampleIntervalSecs`) are ignored, and the next save drops them from the file.
With `enabled: false` AM denies no spawn; it still counts, and the API fields
stay. A change saved through Settings or `PUT /api/config` applies to running
panes at the next spawn. A hand edit of `am-config.json` applies when Agent Manager
next reads the file: at start, when Settings is opened, when another setting
is saved, or, while the guard only counts, by the retry every 30 seconds.

**Settings problem.** If the settings file cannot be read, or its stored
`resourceGuard` is not valid, `GET /api/config` and the `PUT /api/config`
answer return the text in `resourceGuardProblem` (otherwise `null`) and
`resourceGuardEnforcing`. At start the guard has no good settings and only
counts: no spawn limit (Codex's own cap, an image
setting, still applies). On a running instance that
had good settings, it keeps enforcing them. The Settings group shows the
problem with "The guard is not enforcing." or, when it
enforces, "The guard keeps its last good settings until this is fixed." The
state ends when valid settings are read or saved. While the guard only
counts, Agent Manager retries the read every 30 seconds. When it keeps its
last good settings there is no timed retry: the file is read again when
Settings is opened or a setting is saved. While the guard only counts, a
save that leaves `resourceGuard` out, or sends back unchanged the values
`GET /api/config` returned, keeps the stored value: it does not store a guard
that is switched off. How to repair an invalid stored value is under
"Known limits" below. If the file cannot be read, fix the file: every save is
refused until it can be read.

### Subagent limit

Each session may have `maxLiveSubagents` subagents alive at once, nested ones
included. When the limit is reached, the next spawn is denied with:

```
<n> subagents are alive; wait for one to finish, then retry.
```

Claude's and Vibe's subagents are counted and denied. Codex limits its own
subagents (see below) and reports only a started total. Cursor and the other
CLIs report the subagent values as not counted.

The hook fails open. If AM does not answer within 3 seconds, or answers with
an error, the spawn is allowed. The hook then tries to report it, and
`unguardedAllows` (below) rises only when that report reaches AM. With AM
down nothing is counted. AM keeps the count in memory. A server restart ends
every local pane, so the count starts at 0 again. A live slot not seen for
`staleSlotSecs` is dropped, unless it is a Claude subagent whose transcript was
written since (the slot is renewed) or whose transcript cannot be read (the
slot is kept until twice `staleSlotSecs`). A session holds at most 256 live
slots. With the guard enabled, every spawn at that cap is denied with the
normal deny text. With the guard off spawns are allowed and nothing is
recorded.

### Per-agent override

One agent can have its own `maxLiveSubagents`. An invalid value answers HTTP
400 and stores nothing. A `null` body clears the override.

```bash
curl -X PUT "http://127.0.0.1:$AM_PORT/api/agents/$ID/resource-guard?from=$ID" \
  -H 'X-AM-Request: 1' -H 'Content-Type: application/json' \
  -d '{"maxLiveSubagents": 5}'
```

### API fields

`GET /api/agents` and `GET /api/agents/:id` return `resources` for each agent:

```json
{
  "subagents": { "alive": 2, "total": 5, "limit": 3, "unguardedAllows": 0 }
}
```

`alive` is `null` for CLIs
whose subagents AM does not count, and for a Claude or Vibe pane whose hook
is not active: `reason` is `hook-not-installed` (the install failed at start, or the server
did not install; `detail` then holds the server's reason when it has one),
`hook-tools-missing` (`jq` or `curl` is not on the server's `PATH`) or, for
Vibe, `hook-silent` (the hook has not called AM in this launch). The header
then reads "subagents not counted: the spawn hook is not installed",
"… jq or curl is missing" or "… the spawn hook has not reported yet"; its
tooltip adds the server's reason for a hook that is not installed.
The pane header shows these figures, and "not updated" when the last read
failed; a CLI with no figures and no `reason` shows nothing.
The Codex started total can be up to 60 seconds old.

### What each CLI gets

| CLI | Subagent limit |
| --- | --- |
| Claude, Vibe | counted and limited, through a hook |
| Codex | limited by Codex itself to 3 open subagent threads (image setting); the started total is shown |
| Cursor and every other CLI | no |

### Known limits

- Nothing in Agent Manager limits memory. When the container reaches its own
  memory limit, the system may end any process in it, Agent Manager included.
- The hook is installed once, when Agent Manager starts. If it could not be
  installed (see the server log), Claude panes (and likewise Vibe panes,
  for the Vibe hook) show "subagents not counted:
  the spawn hook is not installed" until the cause is fixed and Agent Manager
  is restarted. The install creates Claude's config directory and
  `settings.json` when they do not exist.
- If `jq` or `curl` is missing on the server's `PATH`, Claude and Vibe panes show
  "subagents not counted: jq or curl is missing". Install the tool and relaunch
  the pane. The check runs at each pane launch, with a 60 second cache. It uses
  the server's `PATH`; a login profile that changes `PATH` inside the pane is
  not seen.
- If the stored `resourceGuard` is not valid when Agent Manager starts, the
  Settings page shows the default values with the guard switched off, not the
  stored ones. Each field is saved when you leave it. A save of another
  setting keeps the stored value and the problem note. A changed limit with
  the guard still off is refused with HTTP 400, because storing it would
  switch the guard off unasked. To end the state, tick "Guard enabled" first,
  then set your limits. The tick stores the defaults, switched on, and they
  apply to running panes at the next spawn: if your limit is higher than
  the default, correct `resourceGuard` in `am-config.json` by hand instead. The file is read again within 30
  seconds. Then reload the Settings page to see the corrected values. A page
  opened before the correction still shows the defaults with the guard off;
  it leaves the guard out of its saves, "Keep mine" included, until you
  change a guard field on it. To store the guard switched off, send
  `{ "resourceGuard": { "enabled": false } }` to `PUT /api/config`, or tick
  "Guard enabled", wait for "saved", then untick it.
- The Codex cap is Codex's own setting, in `/etc/codex/managed_config.toml`,
  which the image installs from `codex-managed-config.toml`:
  `agents.max_concurrent_threads_per_session = 3`, and for Codex's
  multi-agent version 2 `features.multi_agent_v2.max_concurrent_threads_per_session = 4`
  (that count includes the root thread). No user, project, profile or
  command-line config overrides this file. It is fixed at image build: the subagent limit
  in Settings and the per-agent override do not change it, and Agent Manager
  shows no live count for Codex (`alive` is null). A server started outside
  the image gets no Codex cap. The image installs the latest Codex, and only
  the live check in the release guide proves that Codex still applies the
  cap; repeat it after a rebuild that brings a new Codex.
- The Vibe hook is added to `hooks.toml` in the Vibe home folder when Agent
  Manager starts: the three tables `am-spawn-guard-pre-tool`,
  `am-spawn-guard-pre-agent` and `am-spawn-guard-post-agent`, appended after
  whatever the file holds. The file is replaced in one step, with its mode
  kept; a link stays a link (a link to a missing file is followed one level).
  Vibe reads its hooks when it starts, so a Vibe pane that was already running
  is limited only after it is relaunched. Nothing is written when the file
  does not parse, when it defines `hooks` in another form than `[[hooks]]`
  tables, when it changed while the server was installing, or when it already
  holds one of the three tables but not all three, or with another script path
  (for example from a second Agent Manager that shares the Vibe home). Vibe
  panes then show "subagents not counted: the spawn hook is not installed";
  the reason is in the pane's tooltip and in the server log. To let the server
  install again, remove the three tables by hand and restart it. The server
  does not install when `AM_VIBE_SPAWN_GUARD=0` is set, when it runs inside an
  Agent Manager pane, or when its data folder is in the system temp folder
  (unless the Vibe home and its `hooks.toml`, links followed, are in the temp
  folder too, as in a test).
- A Vibe pane shows "subagents not counted: the spawn hook has not reported
  yet" until its hook has called Agent Manager, which it does at the start
  of each turn. If the text stays after a prompt, the hook is not running:
  relaunch the pane, and see the process-shape limit below. Once the hook has
  called in a launch, the pane is counted until it is relaunched: Agent
  Manager cannot see when Vibe starts a turn, so a hook that stops working
  later in a launch keeps showing its last counts until the relaunch.
- The Vibe hook was built from recorded Vibe 3.2.7 hook calls. A logging
  hook in a live Vibe 3.2.7 pane confirmed those calls and the process
  shape; the hook itself, and a denied spawn, have not yet run in a live
  Vibe pane.
- A Vibe subagent that makes no tool call and gets no message for
  `staleSlotSecs` loses its slot while it may still run.
- The Vibe hook accepts one process shape (the hook under `vibe-app-server`
  under `vibe-rs`). If a Vibe update changes it, Vibe subagents are no longer
  counted: a pane launched after the update shows "subagents not counted:
  the spawn hook has not reported yet"; a pane that reported before the
  update keeps its last counts until it is relaunched.

See also [ADR 0001](docs/adr/0001-resource-guard.md) and the
[spawn-guard hook](docs/development.md#spawn-guard-hook).

## Go further

| Task | Guide |
| --- | --- |
| Manage shared skills | [Managed skills](docs/managed-skills.md) |
| Run prompts on a schedule | [Scheduled prompts](docs/cron-jobs.md) |
| Connect an agent on another machine | [Remote agents](docs/remote-agents.md) |
| Run Cursor's agent | [Cursor CLI](docs/cursor-agent.md) |
| Run Mistral Vibe | [Vibe CLI](docs/vibe-agent.md) |
| Set permission rules for every agent of a CLI | [Agent permissions](docs/agent-permissions.md) |
| Answer agents from Slack | [Messengers](docs/messengers.md) |
| Upload files and follow file links | [Uploads](docs/workspace-file-uploads.md) · [File previews](docs/file-links.md) |
| Inspect session operations | [API log](docs/api-audit-log.md) |
| Run the source or deploy a development Space | [Development guide](docs/development.md) |
| See which commit this build came from | [Build version](docs/build-version.md) |

**Message board settings.** `AM_PERSONAL_BOARD=0` runs without the personal
message board. A server started from inside an agent pane (`AM_ID` is set) also
runs without it, unless `AM_BOARD_DATA` names a folder for its live data. A
second server next to a live board needs four things of its own:
`AM_BOARD_DATA`, a free `AM_BOARD_PORT` (default 8787), a free `PORT` (default
7860) and its own `DATA_DIR`.

Shared Codex sessions are a work in progress: a draft
[proposal](docs/proposals/codex-shared-sessions.md) describes the intended
Agent Manager, TUI and Codex Remote workflow, with an experimental
[read-only preview](docs/codex-shared-preview.md) and an isolated
[binding pilot](docs/codex-shared-bindings.md). Shared creation and automatic
migration are **not** enabled by default, and none of this changes how you sign
in to Codex today.

Contributions and bug reports are welcome on
[GitHub](https://github.com/huggingface/agent-manager). Include your agent type,
browser, and steps to reproduce when reporting a problem. For a security issue,
see [SECURITY.md](SECURITY.md).

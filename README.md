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

## Limit subagents and memory per session

The resource guard keeps one agent pane from using up the host. It does two
things: it limits how many subagents a session runs at once, and it limits the
memory a pane uses. It is on by default.

### Settings

Set them under **Settings → General → Resource guard**, or as `resourceGuard` in
`am-config.json`.

| Setting | Default | Valid values |
| --- | --- | --- |
| `enabled` | `true` | `true` or `false` |
| `maxLiveSubagents` | `3` | integer, 1 to 32 |
| `memorySoftBytes` | `1610612736` (1.5 GiB) | integer, at least `268435456` |
| `memoryHardBytes` | `2684354560` (2.5 GiB) | integer, greater than `memorySoftBytes` |
| `memoryTotalBytes` | `4831838208` (4.5 GiB) | integer, at least `memoryHardBytes` |
| `sampleIntervalSecs` | `5` | integer, 2 to 30 |
| `staleSlotSecs` | `1800` | integer, 900 to 86400 |

`PUT /api/config` answers HTTP 400 for an invalid value, for a `resourceGuard`
key it does not know and for `null`. A request without the `resourceGuard` key
keeps the stored value; when the stored value is not valid and Agent Manager
holds good settings from before, it stores those last good values. A partial
`resourceGuard` body is completed from the stored values and then checked. When
the stored values are not valid, it is completed from the last good values, or
from the defaults with the guard on. With `enabled: false` AM sends no
signal, stops no pane and denies no spawn. It still measures, counts and
notifies, and the API fields stay. A pane stop already under way is completed.
A change saved through Settings or `PUT /api/config` applies to running panes
at the next sample. A hand edit of `am-config.json` applies when Agent Manager
next reads the file: at start, when Settings is opened, when another setting
is saved, or, while the guard only measures, by the retry every 30 seconds.

**Settings problem.** If the settings file cannot be read, or its stored
`resourceGuard` is not valid, `GET /api/config` and the `PUT /api/config`
answer return the text in `resourceGuardProblem` (otherwise `null`) and
`resourceGuardEnforcing`. At start the guard has no good settings and only
measures: no cut-back, no stop and no spawn limit (Codex's own cap, an image
setting, still applies). On a running instance that
had good settings, it keeps enforcing them. The Settings group shows the
problem with "The guard is not enforcing." or, when it
enforces, "The guard keeps its last good settings until this is fixed." The
state ends when valid settings are read or saved. While the guard only
measures, Agent Manager retries the read every 30 seconds. When it keeps its
last good settings there is no timed retry: the file is read again when
Settings is opened or a setting is saved. While the guard only measures, a
save that leaves `resourceGuard` out, or sends back unchanged the values
`GET /api/config` returned, keeps the stored value: it does not store a guard
that is switched off. How to repair an invalid stored value is under
"Known limits" below. If the file cannot be read, fix the file: every save is
refused until it can be read.

### Memory limits

AM samples each pane every `sampleIntervalSecs`. Memory is the sum of `VmRSS`
over the pane's process tree. Shared pages count once per process, so the
number is a guard value, not exact accounting.

- **Soft limit.** The pane is marked and you get one notification.
- **Hard limit.** Stage 1: AM sends `SIGTERM` to the heaviest process of the
  pane that is not the agent CLI, with its children, and `SIGKILL` after 5
  seconds. If the pane is still over the limit afterwards, stage 2 stops the
  pane. AM tries the stop twice, then gives up on that pane; a stop that is
  refused outright (a Codex pane on the shared server) ends in a give-up at
  once. A failed stop try gives one "could not stop" notification per pane
  launch; later failed tries in that launch are only logged, and so is a
  failed try after a give-up. When AM gives up on a pane, that is a
  notification of its own with the same title, "Memory guard could not stop
  <pane>"; its text says until when the pane is left alone. A "stopped", a
  failed-try and a give-up notification are each sent unless the same kind
  was the last one for that launch (a give-up with another exit condition
  counts as a new kind), so the last one tells what happened last; every
  sent stop is logged. A launch gets at most 8 of them. The 8th says that
  the pane may still be running over its limit and that the rest is only in
  the server log. A pane given up at its own hard
  limit is guarded again once it is below that limit and is not the pane
  chosen for the
  total limit; if it is that pane at that moment, it stays given up until it
  is below its own soft limit. A pane given up through the total limit is
  guarded again once it is below its own soft limit. While given up, the pane is not chosen for
  the total limit.
- **Failed samples.** A pane whose memory sample failed 3 times in a row leaves
  the total until it samples again, and is never the target for the total
  limit while its figures are stale.
- **Total limit.** When all panes together reach `memoryTotalBytes`, AM denies
  new subagents and notifies you, at most once in 10 minutes. It also acts on
  one agent pane: the heaviest one that is at or above its own soft limit. That
  pane goes through both stages, so it can be stopped while under its own hard
  limit. An agent pane under its soft limit is never stopped for the total.

Memory limits are enforced only for Claude, Codex, Cursor and Vibe, the CLIs
with process names. Antigravity, opencode, pi, Hermes, OpenClaw, fx and shell
panes are sampled, marked, notified and counted in the total. AM never
signals or stops anything in them. Remote agents have no local process and
are not guarded.

### Subagent limit

Each session may have `maxLiveSubagents` subagents alive at once, nested ones
included. When the limit is reached, the next spawn is denied with:

```
<n> subagents are alive; wait for one to finish, then retry.
```

Claude's and Vibe's subagents are counted and denied. Codex limits its own
subagents (see below) and reports only a started total. Cursor and the other
CLIs report the subagent values as not counted.

While the total memory limit is reached, a spawn is denied with:

```
Host memory is over its limit; wait, then retry.
```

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

One agent can have its own `maxLiveSubagents`, `memorySoftBytes` and
`memoryHardBytes`. Keys you leave out use the instance values. The merged
result must pass the same rules, or the route answers HTTP 400 and stores
nothing. A `null` body clears the override. If you later change the instance
values so that an override's memory keys no longer fit, AM ignores those keys
and logs it.

```bash
curl -X PUT "http://127.0.0.1:$AM_PORT/api/agents/$ID/resource-guard?from=$ID" \
  -H 'X-AM-Request: 1' -H 'Content-Type: application/json' \
  -d '{"maxLiveSubagents": 5, "memorySoftBytes": 2147483648}'
```

### API fields

`GET /api/agents` and `GET /api/agents/:id` return `resources` for each agent:

```json
{
  "subagents": { "alive": 2, "total": 5, "limit": 3, "unguardedAllows": 0 },
  "memory": { "rssBytes": 0, "peakBytes": 0, "softBytes": 0, "hardBytes": 0,
              "state": "ok", "sampledAt": "2026-01-01T00:00:00.000Z",
              "stale": false }
}
```

`state` is `ok`, `over-soft` or `over-hard`. `memory` is `null` when the pane
is not running or was never sampled. After a first sample that failed it is an
object with `rssBytes`, `peakBytes`, `state` and `sampledAt` set to `null` and
`stale: true`. `alive` is `null` for CLIs
whose subagents AM does not count, and for a Claude or Vibe pane whose hook
is not active: `reason` is `hook-not-installed` (the install failed at start, or the server
did not install; `detail` then holds the server's reason when it has one),
`hook-tools-missing` (`jq` or `curl` is not on the server's `PATH`) or, for
Vibe, `hook-silent` (the hook has not called AM in this launch). The header
then reads "subagents not counted: the spawn hook is not installed",
"… jq or curl is missing" or "… the spawn hook has not reported yet"; its
tooltip adds the server's reason for a hook that is not installed. `GET /api/agents` also returns
a top-level `resourceGuard` with `totalRssBytes`, `totalBytes`, `state` (`ok` or
`over-total`) and `stale`. `stale` is `true` as soon as any pane's last
sample failed, or when panes run and none has a sample. The web shows no
total, so it shows no mark for it. The Settings group shows the editable
settings. The pane header shows that pane's values. The total across panes is
in `GET /api/agents` only.
`memory.stale` is always present. It is `true` when the last memory sample of
the pane failed, so the figures are old; the header then shows "not updated".
The Codex started total can be up to 60 seconds old.

### What each CLI gets

| CLI | Memory limits | Subagent limit |
| --- | --- | --- |
| Claude | yes | counted and limited, through a hook |
| Vibe | yes | counted and limited, through a hook |
| Codex | yes | limited by Codex itself to 3 open subagent threads (image setting); the started total is shown |
| Cursor | yes | no, by design |
| Antigravity, opencode, pi, Hermes, OpenClaw, fx | sampled, marked, notified; never stopped | no |
| Shell | sampled, marked, notified; never stopped | no |

### Known limits

- After a sample AM checks the pane's stale subagent slots (for Claude
  against the subagents' transcript times). If that check takes longer than
  one sample interval, the pane's limits are not enforced while it runs: you
  get one "Memory guard is not enforcing <pane>" notification per pane
  launch, and the log repeats the state every minute. AM stops waiting for
  the check after 5 minutes and enforces the limits again; a check that
  hangs every time repeats this cycle.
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
  not seen. Memory is guarded either way.
- There is no per-pane cgroup. AM samples `/proc` and sends signals itself, so
  a process can grow past a limit between two samples.
- AM protects the agent CLI and its ancestors by process name. A CLI that
  changes its process name may lose that protection.
- If the stored `resourceGuard` is not valid when Agent Manager starts, the
  Settings page shows the default values with the guard switched off, not the
  stored ones. Each field is saved when you leave it. A save of another
  setting keeps the stored value and the problem note. A changed limit with
  the guard still off is refused with HTTP 400, because storing it would
  switch the guard off unasked. To end the state, tick "Guard enabled" first,
  then set your limits. The tick stores the defaults, switched on, and they
  apply to running panes at the next sample: if your limits are higher than
  the defaults, correct `resourceGuard` in `am-config.json` by hand instead,
  so that no pane is stopped in between. The file is read again within 30
  seconds. Then reload the Settings page to see the corrected values. A page
  opened before the correction still shows the defaults with the guard off;
  it leaves the guard out of its saves, "Keep mine" included, until you
  change a guard field on it. To store the guard switched off, send
  `{ "resourceGuard": { "enabled": false } }` to `PUT /api/config`, or tick
  "Guard enabled", wait for "saved", then untick it.
- On a host that hides `/proc` entries from the server's user, the memory of a
  hidden process and everything it starts (for example `sudo`) is not
  counted, and nothing marks the pane.
- The Codex cap is Codex's own setting `agents.max_concurrent_threads_per_session = 3`
  in `/etc/codex/managed_config.toml`, which the image installs from
  `codex-managed-config.toml`; no user, project or command-line config overrides it. It is
  fixed at image build: the subagent limit in Settings and the per-agent
  override do not change it, and Agent Manager shows no live count for Codex
  (`alive` is null). A server started outside the image gets no Codex cap.
  The image installs the latest Codex, and only the live check in the release
  guide proves that Codex still applies the cap; repeat it after a rebuild
  that brings a new Codex. In Codex's multi-agent version 2, a user or project
  config that sets `[features.multi_agent_v2] max_concurrent_threads_per_session`
  takes precedence over this key.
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

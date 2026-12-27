# Development and deployment

The [README](../README.md) covers installing a private instance and using the
app. This guide covers the source checkout, runtime configuration, and test
Spaces.

## Run the source locally

Use Git with Git LFS, **Node.js 24.16 or later** (the same major as the Docker
image), Python, and a C/C++ toolchain for the native terminal dependencies.
Claude Code needs Node 22+ and OpenClaw refuses to install below 24.16, so an
older Node fails partway through installing the CLIs rather than up front.

```bash
git clone https://github.com/huggingface/agent-manager.git
cd agent-manager
```

The Dockerfile installs the coding CLIs for a Space; `npm ci` does not. A shell
session works without any of them, but for a real local deployment install them
explicitly:

```bash
./scripts/install-local-clis.sh

# Or only the ones you want, for this run:
./scripts/install-local-clis.sh opencode codex
```

That installs into `${NPM_CONFIG_PREFIX:-$HOME/.local}`. With no arguments and
no allowlist, the script installs the historical set: Claude, Codex, opencode,
pi and OpenClaw. Claude and Codex are required when they are selected
and a failure stops the run; opencode, pi and OpenClaw are
best-effort, exactly as in the container image. Anything that does not install
is listed at the end and shown as unavailable in the app. Put that prefix's
`bin` on the server's `PATH` and restart — availability is read once at
startup. With no CLIs installed the app's first-run window shows this same
command to copy, and points back here.

To install the same subset every time, including in the image, list ids in
[`am-install-clis`](../am-install-clis) at the repo root, or set
`AM_INSTALL_CLIS`. Both are read by the local script and by the Docker build.
Comments and blank lines in the file are ignored. An empty or all-comment file,
and an unset or empty variable, keep the historical set, so an existing
checkout or Space does not change what it installs.

```bash
# Claude Code and Cursor only. Codex, Hermes, OpenClaw, fx, Antigravity,
# pi and opencode are not installed.
AM_INSTALL_CLIS=claude,cursor ./scripts/install-local-clis.sh
```

The same ids, one per uncommented line in `am-install-clis`, are what a Space
build sees. A Space variable named `AM_INSTALL_CLIS` is injected when
the container starts, which is too late to skip a Dockerfile `RUN`, so commit
the file or pass `--build-arg AM_INSTALL_CLIS=claude,cursor` and rebuild.
Command-line ids replace the allowlist for that one local run. When the
variable is set and not empty it replaces the file.

Cursor, Hermes, fx and Antigravity (`agy`, also accepted as an id) are not in
the historical local set. They are the prebuilt and vendor-script installs the
image already performs, and naming them opts in. Those prebuilt binaries are
linux/x64, as in the image. Cursor takes the newest build `cursor.com/install`
names: a failed lookup or download leaves it unavailable, and a tarball that
does not unpack or run fails the run. `agy` and
`cursor-agent` are accepted aliases of `antigravity` and `cursor`.

`./scripts/install-local-clis.sh --plan` prints what this run would install
and does not download anything. `sh scripts/cli-allowlist.sh plan docker`
prints the image's selection. The build's **IMAGE CLI INVENTORY** marks a CLI
the allowlist left out as `SKIPPED`.

Start the backend from the repository root:

```bash
cd server
npm ci
npm run dev
```

In a second terminal, also starting from the repository root:

```bash
cd web
npm ci
npm run dev
```

Open **http://localhost:5173**. Vite proxies `/api` and `/ws` to the backend on
port `7860`. For different ports, set `PORT` on the backend and `AM_API_PORT`
on Vite; `AM_DEV_PORT` changes the frontend port.

The backend defaults to `server/data` when launched from `server/`. A local
source checkout uses your installed CLIs and their local credentials. Keep it on
a trusted machine/network: it has no application login, and the Hugging Face
privacy checks apply only when running as a Space.

## Build and check

From `web/`, `npm run build` typechecks and builds the frontend. From the
repository root, `npm test` runs every server and web suite plus the typecheck
in parallel: about 2 minutes on a quiet 8-core machine, 5–6 minutes on a
loaded one. `npm test` in `server/` or `web/` runs one package. Browser tests
also need Playwright's matching Chromium (`npx playwright install chromium`
from `web/`). [Testing](testing.md) covers running one suite, the manual and
live suites, and writing a suite that is safe to run in parallel.

The repository is also a Docker Space: the `Dockerfile` builds the frontend and
runs the backend. It installs coding CLIs, with optional installations marked
unavailable in the app if they fail. Which agent CLIs are installed is decided
by `am-install-clis` and `AM_INSTALL_CLIS` (see above); unset, the image still
installs the full set. The build's **IMAGE CLI INVENTORY** lists which binaries
and versions actually installed.

No CLI version is pinned in the image. The npm CLIs install `@latest`, and the
two native binaries, Antigravity CLI (`agy`) and fx, install whatever their
vendor's "latest" pointer names at build time (Google's installer manifest,
`releases.fx.sh/latest.txt`), each checked against the vendor's published
checksum. Those two steps start with an `ADD` of that pointer, so Docker
re-runs them only when a new release is out. To upgrade `agy` or fx, rebuild:
**Update CLIs** in Settings, a factory reboot or any deploy does it, with no
Dockerfile edit. A failed tarball download or checksum leaves the binary out
(shown unavailable); an unreachable pointer URL fails the build, since `ADD`
has no optional form.

## Spawn-guard hook

`scripts/am-spawn-guard-hook.sh` is the Claude hook of the
[resource guard](../README.md#limit-subagents-and-memory-per-session). On
`PreToolUse` for `Agent` it asks AM for a slot over
`POST /api/agents/:id/spawn-guard` and prints Claude's deny JSON when the
session is at its limit. `PostToolUse`, `PostToolUseFailure`, `SubagentStart`,
`SubagentStop` and `Stop` only report, so AM can count live subagents.

**Install.** `installClaudeRepinHook` in `server/src/runner.js` merges the six
entries into `$CLAUDE_CONFIG_DIR/settings.json` at start. It appends to the
existing hook lists, skips an entry whose command already names the script, and
leaves the file alone if it cannot be read or `hooks` is not an object. It
creates the directory and `settings.json` when they do not exist, and does
nothing when `CLAUDE_CONFIG_DIR` is unset. If the install failed (see the server
log), Claude panes show "subagents not counted: the spawn hook is not
installed" until the cause is fixed and Agent Manager is restarted. If `jq` or
`curl` is missing on the server's `PATH`, they show "subagents not counted: jq
or curl is missing" instead; install the tool and relaunch the pane (checked at
each launch, 60 second cache; a `PATH` changed by a login profile in the pane is
not seen).

`scripts/am-vibe-spawn-guard-hook.sh` is the Vibe hook. On `pre_tool` for
`agents.spawn` it asks for a slot and prints Vibe's deny JSON
(`{"decision":"deny","reason":…}`). A child's `pre_agent` and `post_agent`
report its start and end. A child's own `pre_tool` reports it as seen; after a
report that reached AM the next one waits 5 minutes (marker files in
`$AM_VIBE_SEEN_DIR`, a private folder AM makes per pane launch and removes
when the pane exits; the folder's name carries the server's pid, and a server
start removes the folders of servers that no longer run). The root's
`pre_agent` posts `hello`: until a call of the launch arrives, the pane shows
"subagents not counted: the spawn hook has not reported yet". The same text
returns when a turn began more than 60 s after the last call and 60 s have
passed since (`SILENT_AFTER_MS` in `server/src/spawn-guard.js`; the turn time
is the later of the transcript's last prompt time and the moment AM last typed a
prompt into the pane; a Vibe journal has no prompt times, so for Vibe it is
the second. Keys typed straight into the pane's terminal are not read for this:
an answer to Vibe's question, a slash command or a paste cannot be told from
a prompt there, and a false turn would show a working hook as silent). The timeouts are those of the Claude script (3 s for the
acquire, 2 s otherwise; registered 6 s and 3 s), and it fails open the same way. Vibe gives a hook no pid of the CLI, so the script accepts
one shape of ancestors: at most one `sh`, then `vibe-app-server`, then
`vibe-rs`, which must be the pane root or its direct child.

**Install.** `installVibeSpawnGuardHook` (`server/src/runner.js`, the work is in
`server/src/vibe-spawn-guard-install.js`)
appends three `[[hooks]]` tables named `am-spawn-guard-*` to `hooks.toml` in
the Vibe home (`$VIBE_HOME`, else `~/.vibe`) at start. The existing text is
kept and the tables follow it. The new text is written to a temp file beside
the target (`hooks.toml.am-tmp-<pid>-<random>`, the target's mode, synced) and
renamed over it; a link is followed, also one whose target does not exist yet
(one level: in a chain of links to nothing, the link it points to is replaced).
It writes nothing when the file does not parse, when `hooks` is defined in
another form than `[[hooks]]` tables (such a file cannot take them; add the
tables by hand), when the file changed between the read and a check just
before the rename (an edit in the moment between that check and the rename is
still lost), or
when it holds one of AM's three table names but not all three with this
script path. Only those three exact names count as AM's. Three complete
tables are left as they are, without a log line. Each skip is logged, and
its reason is the `detail` of the pane's `hook-not-installed`. Temp files
older than 10 minutes are removed by the next install that tries to write the
file;
a folder that cannot be listed is logged and the install goes on. A server whose
data folder is in the temp folder installs only when its Vibe home and that
home's `hooks.toml`, links followed, are in the temp folder too.

The server does not install in three cases, so that a test or dev server
cannot change the operator's Vibe hooks: `AM_VIBE_SPAWN_GUARD=0` (the test
runner sets it for every suite), a server inside an Agent Manager pane
(`AM_ID` is set), and a data folder in the system temp folder. The third
does not apply when the Vibe home and its `hooks.toml`, links followed, are in
the temp folder too: such a home is a test's own.

**Vibe gates.** The Vibe script exits 0 with empty stdout unless `AM_ID`,
`AM_RUN_ID`, `AM_PANE_PID` and `AM_PORT` pass the same checks, `AM_CLI` is
`vibe`, `jq` and `curl` exist, and the hook runs under `vibe-app-server` under
a `vibe-rs` that is the pane's process or its direct child.

**Gates of the Claude script.** The script exits 0 with empty stdout unless all of these hold:
`AM_ID` and `AM_RUN_ID` are set and contain only letters, digits, `_` and `-`;
`AM_PANE_PID` and `AM_PORT` are numbers; `AM_CLI` is `claude`; `jq` and `curl`
exist; `CLAUDE_CODE_ENTRYPOINT` is `cli`; and `CLAUDE_PID` is the pane's
process or its direct child. The last two keep a nested `claude` started by a
tool from taking slots. `AM_HOST` defaults to `127.0.0.1`. The script writes
one stderr line, and still exits 0, when `jq` or `curl` is missing, when
`/proc/$CLAUDE_PID/stat` cannot be read, and when a `PreToolUse` for `Agent` has
no `tool_use_id`. It also writes one line when a subagent start or stop has
no `agent_id`, and when `jq` cannot build the request body.

**Fail open (Claude entries).** The `PreToolUse`, `PostToolUse` and `PostToolUseFailure`
entries are registered with the matcher `Agent`; `SubagentStart`,
`SubagentStop` and `Stop` have no matcher. The timeout is 6 s for
`PreToolUse` and 3 s for the other events. No answer within
the script's own limit (3 s for an acquire, 2 s for other events) or a non-200 status on an acquire allows the spawn. The script writes
one stderr line with the curl exit code and the HTTP status, and sends one
`unguarded` event. AM counts it only if that event reaches AM; with AM down
nothing is counted. A 200 answer with an unreadable body allows the spawn with
one stderr line and one `unguarded` event.

**Limits.** A `Stop` reports the running subagents (`aliveKeys`), at most 64.
With more, AM answers HTTP 400 and the reconcile is dropped.

**Test.**

```bash
cd server && node ../scripts/run-suites.mjs claude-spawn-guard-hook
```

## Architecture

```
browser
  ├── React reader ── HTTP /api/trace/:id ── saved conversation records
  └── xterm.js ── WebSocket /ws?session=<id>
        └── Node backend (Express + ws)
              └── node-pty + libghostty-vt ── coding CLI or shell
```

Each agent is a PTY held by the backend, with a **libghostty-vt** terminal fed
from its output. That grid is the authoritative screen, so reopening a pane is a
canonical serialization of its retained history and styled screen rather than a
truncated PTY byte replay, and agent state is read from the grid instead of
shelling out per session. Several browsers can watch the same session, but one
explicit controller owns input and PTY dimensions; interacting with a watcher
claims control. This prevents background tabs and small phones from resizing a
desktop session, and prevents several browser emulators from all answering the
same terminal query.

A resize is a controller request. The backend coalesces window-drag bursts,
allows Ghostty to perform normal reflow, then tells every viewer the confirmed
geometry before more PTY output arrives. Full history serialization is reserved
for attach/reconnect. Browser zoom is presentation-only: it changes cell size
and pans locally without resizing the PTY. Sessions survive browser disconnects
but not a backend restart or Space sleep/rebuild; with storage the working
directory and CLI state persist, so a reopened session resumes its own
conversation. Claude
sessions are pinned to a per-session conversation id at creation; Codex sessions
are pinned right after first launch (the id is captured from the rollout file
Codex creates) — so agents sharing a folder never resume each other's
conversations.

A restart ends running processes; it does not checkpoint arbitrary commands.
The server snapshots which sessions are alive — and which have a command or background job actually running
in them — and on the next boot starts the ones that were still yours: those you
prompted inside the configured window, plus any that had work in flight. Their
scrollback comes back from the terminal history checkpoint, so a reopened pane
reads as you left it. Settings → General → *Restart sessions after a reboot*
sets the window (1 / 3 / 7 days, or off).

### Deprecated CLIs

A CLI can be marked `deprecated` in `server/src/config.js`. It stays in the
catalog, and `GET /api/clis` reports `deprecated: true`, a `replacement` id and a
`deprecationNote`. The UI keys off those fields: the CLI is hidden from every
new-session picker, and each existing session shows the note in its pane and a
tag on its sidebar row and Overview card. Creating a new session with it through
`POST /api/sessions`, spawn (`POST /api/agents`) or a cron is refused with
`code: 'cli-deprecated'`. Existing sessions open, restart, revive, resume and
take prompts as before.

When a deprecated CLI is removed in the following release (as Gemini CLI was,
replaced by Antigravity CLI), any historical session records remaining in
`sessions.json` are still listed safely as stopped, skipped on boot revival,
and refused cleanly (`cli-unavailable`) if launched or prompted so they can be
inspected, archived, or deleted.

## Configuration

| Var | Default | Purpose |
|---|---|---|
| `AM_INSTALL_CLIS` | (empty) | Comma- or space-separated agent CLI ids to install (`claude,cursor`). Empty keeps the historical default set. When non-empty, overrides the `am-install-clis` file. Read by `scripts/install-local-clis.sh` and, as a Docker build arg, by the image. A runtime Space variable of this name does not remove CLIs already in the image |
| `PORT` | `7860` | HTTP + WS port (HF `app_port`) |
| `DATA_DIR` | see purpose | Data root; `/data` in Docker, `./data` from the backend working directory otherwise |
| `AM_SCROLLBACK_BYTES` | `67108864` | Maximum Ghostty scrollback memory per session |
| `AM_RESIZE_SETTLE_MS` | `120` | Quiet period before a resize is applied to the PTY |
| `AM_CPU_HINTS` | auto | Under a CPU quota (fewer usable than visible CPUs), sessions get `PYTEST_XDIST_AUTO_NUM_WORKERS`, `PYTHON_CPU_COUNT` and `OMP_NUM_THREADS` set to the usable count unless already set. `0`/`off` disables; an integer from 1 to 2147483647 forces that count. Shared Codex sessions run tools in the separate Codex daemon, which does not inherit this, so set those variables in the daemon's environment |
| `BIND_HOST` | `127.0.0.1` | HTTP + WS bind address (`0.0.0.0` in the container image) |
| `AM_FRAME_ANCESTORS` | — | Extra origins allowed to embed the app in a frame (comma-separated exact origins) |
| `ANTHROPIC_API_KEY` | — | Claude Code / opencode / Hermes (Space **secret**) |
| `OPENAI_API_KEY` / `CODEX_API_KEY` | — | Codex (Space secret) |
| `GEMINI_API_KEY` | — | Antigravity CLI / pi (Space secret) |
| `AI_GATEWAY_API_KEY` | — | fx (Space secret) |
| `CURSOR_API_KEY` | — | Cursor CLI (Space secret); a sign-in made in the pane also works |
| `MISTRAL_API_KEY` | — | Vibe CLI (`mistral-vibe`); a `~/.vibe/.env` holding it also counts as configured (Space secret) |
| `HF_TOKEN` | — | Hub operations and mounted-bucket discovery; access requirements depend on the operation |
| `SLACK_BOT_TOKEN` | — | Slack bot token (`xoxb-…`) for [messengers](messengers.md) (secret) |
| `SLACK_APP_TOKEN` | — | Slack app-level token (`xapp-…`, `connections:write`) for Socket Mode (secret) |
| `CLAUDE_CONFIG_DIR` | — | Claude Code's config directory. When set, the server merges its lifecycle and [approval hooks](messengers.md#claude-code-approvals) into `$CLAUDE_CONFIG_DIR/settings.json` at start; when unset it installs nothing (Claude itself then uses `~/.claude`). The container image sets it to `$AM_LOCAL/agent-state/claude` |
| `MESSENGER_FINISHED_DELAY_MS` | `8000` | How long a [finished card](messengers.md) waits while the session stays in `waiting`, so a reply being read in the web UI is not announced. Integer 0–600000, else startup fails |
| `AM_PUBLIC_URL` | — | Browser-facing base URL; messenger cards link to `<url>/#session=<id>`. Must be http(s) or startup fails |

The backend binds `127.0.0.1` by default because Agent Manager has no login of
its own. If you set `BIND_HOST` to another interface, put an authenticated
reverse proxy in front of it — never expose the backend to an untrusted network.
For a non-Space deployment also set `AM_ALLOWED_ORIGINS` to the exact
browser-facing origin (for example `https://agents.example.com`); that
request-admission allowlist is not a substitute for proxy authentication.
Only the app itself (and, in a Space, huggingface.co) may frame it; to embed it
in another site on purpose, list that site in `AM_FRAME_ANCESTORS` (see
[browser request protection](browser-request-protection.md#framing)).
Internal clients use `AM_HOST` and send `X-AM-Request: 1`, as the generated
environment skill does.

Logging in interactively inside a terminal works too — the Docker entrypoint stores active
CLI state on local disk and checkpoints it under `/data/state`. With the bucket
mounted, completed checkpoints survive restarts. A plain source checkout does
not run that entrypoint or configure that storage automatically.

## Deploy a branch to a development Space

Test a branch on real Space infrastructure — the bucket mount and HF's edge —
without touching production:

```bash
# Set HF_TOKEN to a token with write access to your namespace.
bash scripts/deploy-dev-space.sh am-dev-2 feat/my-branch
```

Idempotent, so re-run it to redeploy. It creates the Space **private** and gives
it **its own bucket** (`<name>-data`) mounted at `/data`, force-pushes the branch
as the Space's `main` (Spaces only build `main`), names the dashboard card and
stamps the commit for Settings ([build version](build-version.md)), then waits
for the build and checks `/api/health` answers JSON.

Four things it handles that catch people out by hand:

- **Its own bucket, never prod's.** Mounting production's bucket into a dev Space
  gives it prod's sessions, workspaces *and* logged-in CLI credentials, and lets
  a test run write to them. A dev instance gets a fresh bucket, so it starts
  empty and its own logins stay its own.
- **Private, always.** The app has no separate authentication behind HF's edge, so a public
  instance is a shell for whoever finds it. It does lock itself when public
  (see [the privacy lock](privacy-lock.md)), but the right answer is not to publish it at all.
- **LFS objects go up first.** Git hooks cannot run from a workspace on the
  bucket (object storage holds no exec bit), so the `git lfs` pre-push hook never
  fires and a plain `git push` sends an LFS *pointer* with no object behind it —
  which the Hub rejects, confusingly, as "an LFS pointer pointed to a file that
  does not exist". The script pushes objects explicitly first.
- **The dashboard card is renamed on the Space only.** Every instance builds from
  this same README, so they all show up as "Agent Manager" — useless when you
  have three. After pushing, the script rewrites the front-matter *in the Space
  repo* to `<name> (dev)` 🚧 with the branch and sha in the description. The
  repo's own README is untouched, so production is never renamed. `README.md` is
  not `COPY`'d by the `Dockerfile`, so that commit rebuilds no layers.

To throw one away: delete the Space **and** its bucket (the bucket is a separate
repo and outlives the Space otherwise).

```python
from huggingface_hub import HfApi, delete_bucket
HfApi().delete_repo("you/am-dev-2", repo_type="space")
delete_bucket("you/am-dev-2-data")   # buckets are not a repo_type — own function
```

pi stores its sessions in `PI_CODING_AGENT_DIR`; Agent Manager checkpoints that tree and pins each pane with `--session-id`. See [pi trace format](trace-schemas/pi.md) for current limitations.

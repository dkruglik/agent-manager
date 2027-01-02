# Release guide: agent lifecycle hardening

Branch: `feature/agent-lifecycle-hardening` · MR: not opened yet · Plan: `docs/plans/agent_lifecycle_hardening.plan.md` it-1 to it-12 · Date: 2027-01-01

Placeholders used below: `<AM_URL>` is the base URL of your Agent Manager (loopback, for example `http://localhost:7860`), `<DATA_DIR>` is the Agent Manager data directory (`DATA_DIR` in its environment; default `data/` under the server working directory), `<TEST_AGENT_ID>` is the id of an idle Claude test agent, `<CHILD_ID>` is the id that check 2 returns, `<JOB_ID>` is a delegation job id, `<PARENT_ID>` is the id of that job's parent. Agent ids come from `GET /api/agents`.

## What changes for users

- Stop, restart, archive and delete now end every process of the session, including background work an agent left running.
- Delete returns only after those processes ended, up to about 12 seconds. The session shows "Deleting…" meanwhile. The saved terminal history is removed with it. While a process of the session could not be ended, the delete is refused (`409 session-sweep-pending`). Archive is refused the same way while a process that survived an earlier stop still runs. The session is then stopped, but not archived or deleted; the server log's `[sweep]` line names the process or the cause; try again in some seconds. If repeating does not help, the operator ends the named process on the host (agents never do that themselves).
- Stop does nothing when the CLI has already exited (archive and delete still end what it left). Starting the session again does not end what an earlier launch left; stopping it afterwards does. Shared Codex tasks are not stopped.
- On a host without `/proc` (macOS), stop ends only the pane, not the other processes it started.
- A CLI that cannot be started gives an error (`503 launch-failed`) instead of a session that silently does nothing. The task is not run later.
- Agents can spawn a Claude agent and receive its result back, and can archive the agents they spawned.
- A finished child can take new work before its parent has read the result. A deleted, archived or cleared child now ends its job with a `target-gone` callback instead of silence.
- A new setting, Settings → General → "Stop idle agents" (`never`, 6 h, 24 h, 72 h). It is `never` by default, so nothing is stopped until you choose a time. An agent with unsent text on its input line is kept. Stopping also ends a timer or wake-up that the CLI keeps inside itself, so it never fires.

Details: README section "Stopping, deleting and idle sessions" and `docs/agent-delegation-workflow.md`.

## Before deploy

1. Finish or park running agent work. The restart ends every pane, as any restart does.
2. If you keep long-running background work inside an agent pane (a server, a `nohup` job), move it out of Agent Manager. After this release, stopping that session ends it.
3. Optional: count the delegation journal files, to compare after the first start:

```bash
ls "<DATA_DIR>/delegations"/*.json | wc -l
```

Expected: a number. "No such file" means there are no jobs.

### Environment variables

No variable is new, `.env.example` is unchanged, and no secrets are added. Two message board variables behave differently:

- `AM_PERSONAL_BOARD`: `0` still switches the personal board off. Now it is also off, even with `1`, when the server's environment has `AM_ID` (it was started from inside an agent pane) and no `AM_BOARD_DATA`. The log then says `[boards] personal board is off`.
- `AM_BOARD_DATA` (the folder of the board's live data): set, it keeps the board on for such a server. It is no longer passed on to panes. A second server next to a live board also needs a free `AM_BOARD_PORT` (default 8787), a free `PORT` (default 7860) and its own `DATA_DIR`, besides its own `AM_BOARD_DATA`.

`AM_LAUNCH` is a variable Agent Manager sets inside panes; do not set it yourself. `AM_STOP_ESCALATE_MS` (default 8 s) and `AM_INPUT_READY_TIMEOUT_MS` (default 30 s) existed before; the second one now also limits the wait of a spawn with a callback.

### Other requirements

No new dependency, no Dockerfile change, no CI change. The web client changed, so it must be rebuilt.

## Deploy

Rebuild and restart Agent Manager the way your installation normally does (container image rebuild, or rebuild the web client and stop and start the server process from the same working directory with the same environment). Reload open browser tabs.

### Migrations

None. There is no database and no data conversion. Existing files load unchanged. New optional fields: `spawnedBy` and `lastRunIds` in `sessions.json`; `targetGone`, `spawned` and `promptGated` in delegation journals; `idleStop` in `am-config.json`. A new folder, `<DATA_DIR>/delegations/spawn/`, holds spawn reservations.

At the first start:

- Every delegation journal and spawn reservation is read. A damaged file is left in place and skipped; other jobs load. Before this release one damaged journal switched delegation off.
- Temporary files (`*.tmp`) older than 60 seconds in those folders are removed.
- Sessions created before this release have no `spawnedBy`: no agent can archive them.
- Their earlier launches have no recorded id: background processes already left behind by them are not ended.

No manual data steps.

## After deploy: check the feature

Run from any shell that can reach `<AM_URL>`. Set the values once:

```bash
export AM_URL=<AM_URL>
export TEST_AGENT_ID=<TEST_AGENT_ID>
```

### 1. The journals loaded

Search the server log (however your installation keeps it) for lines starting with `[delegations]`.

Expected: `[delegations] loaded <n> jobs (0 quarantined) in <ms> ms`.

- `[delegations] quarantined <file>: <code>` or `quarantined spawn/<file>: <code>` names a damaged file. Codes: `invalid-json`, `invalid-journal`, `invalid-shape`, `invalid-reservation`, or a read error such as `eacces`. The file stays and its id cannot be reused. Reading a job whose job file is damaged answers `409 delegation-quarantined`. A damaged spawn reservation without a job answers `404 not-found` on a read, and a repeat of the spawn answers `409 delegation-conflict`. Keep a copy, then fix or move it and restart.
- `[delegations] unavailable` means delegation is off. Fix the cause it names (usually the folder cannot be read) and restart.
- A load time above 500 ms is worth reporting.

### 2. A spawn with a callback

Action: this creates one Claude agent with a harmless task and costs one short model turn. The result is typed into the test agent `<TEST_AGENT_ID>` when it rests.

Set the request id, once only. It must be lowercase. Running this again makes a new id, and the request below would then create a second agent:

```bash
export RID=$(node -p 'require("crypto").randomUUID()')
```

Send the request. Pasting it again with the same `RID` resumes the same agent:

```bash
curl -sS --fail-with-body --max-time 100 -X POST "$AM_URL/api/agents?cli=claude&name=release-check&from=$TEST_AGENT_ID" -H 'X-AM-Request: 1' -H 'Content-Type: application/json' -d "{\"requestId\":\"$RID\",\"prompt\":\"release check: reply with the word done\",\"completion\":\"notify\"}"
```

Expected: `201` with an `id`, `"completionSubscribed":true` and a `delegation`. After the child answers:

```bash
curl -sS -H 'X-AM-Request: 1' "$AM_URL/api/delegations/$RID?from=$TEST_AGENT_ID"
```

Expected: `"outcome":"completed"`, then `delivery.state` `delivered`, and the result text appears in `<TEST_AGENT_ID>`'s pane. `409 input-not-ready` means the new pane shows a dialog; clear it and run the same command again with the same `RID`.

### 3. Archive the child

Action: archives only the agent check 2 created. Set `CHILD_ID` to the `id` from check 2.

```bash
export CHILD_ID=<CHILD_ID>
curl -sS --fail-with-body -X POST -H 'X-AM-Request: 1' "$AM_URL/api/agents/$CHILD_ID/archive?from=$TEST_AGENT_ID"
```

Expected: `{"ok":true,...,"archived":true}`. `409 agent-busy` means the child is still working; `409 delegation-active` means the callback has not landed yet. In both cases wait and repeat. `409 session-sweep-pending` means a process could not be ended: the child is stopped but not archived; the server log's `[sweep]` line names the process or the cause; run the command again in some seconds. If repeating does not help, the operator ends the named process on the host (agents never do that themselves).

### 4. Delete the archived child

Action: deletes only the test agent, for good.

```bash
curl -sS --fail-with-body -X DELETE -H 'X-AM-Request: 1' "$AM_URL/api/sessions/$CHILD_ID?from=$TEST_AGENT_ID"
```

Expected: `{"ok":true}` within about 12 seconds. `409 session-sweep-pending` means a process could not be ended yet: the session is stopped but not deleted; the server log's `[sweep]` line names the process or the cause; run the command again in some seconds. If repeating does not help, the operator ends the named process on the host (agents never do that themselves).

### 5. Idle stop is off

Open Settings → General. Expected: "Stop idle agents" shows `never`.

### Manual live checks from the plan: not done yet

None of these was run on a live instance. Run each with test agents only.

1. Spawn a Claude agent with `completion:"notify"` and receive the callback (check 2).
2. Delegate to a child, keep the parent busy, and after the child finished delegate to it again. Expected: the second request is accepted, and both callbacks arrive one after the other.
3. During a child's task, archive it with the operator's archive button. Expected: the parent gets a callback with `target-gone`. The agent archive route refuses a working child with `agent-busy`, so use the button.
4. In a Claude pane, have the agent start `nohup sleep 600 &` with its shell tool, then stop the pane. Expected: that process is gone (check with `ps` for its pid).
5. With idle stop at 6 h (a run of about 7 hours): a pane whose agent runs a `sleep` from its shell tool is kept; a resting one is stopped, and its next prompt resumes the conversation. Then set the setting back.
6. Delete a session and confirm its history file is gone.
7. Put one damaged test file into `<DATA_DIR>/delegations`, restart, and confirm delegation works and the log names the file. Action: this adds a file with an unused id; the last command removes it.

```bash
printf '{' > "<DATA_DIR>/delegations/00000000-0000-4000-8000-000000000000.json"
```

Expected after the restart: `[delegations] quarantined 00000000-0000-4000-8000-000000000000.json: invalid-json`. Then:

```bash
rm "<DATA_DIR>/delegations/00000000-0000-4000-8000-000000000000.json"
```

### Background-process checks

None beyond checks 4 and 5 of the live checks above.

### SQL checks

None. There is no database.

### Grafana

None. There is no Grafana in this project.

## Rollback

To switch off only idle stop, set "Stop idle agents" to `never`. The other changes have no switch; redeploy the previous build.

Do these first:

1. Let delegation jobs finish, or cancel them. List the jobs that are not final (`jq` stops at a damaged file, which step 2 moves, so run step 2 first if it does):

```bash
jq -r 'select(.state | IN("dispatch-pending","dispatching","dispatch-uncertain","watching","ready","notifying")) | [.id, .parentId, .state, (.targetGone // false), (.spawned // false), (.promptGated // false)] | @tsv' "<DATA_DIR>"/delegations/*.json
```

Expected: one line per open job, or nothing. Cancel each (`<JOB_ID>` is the first column, `<PARENT_ID>` the second):

```bash
curl -sS -X POST -H 'X-AM-Request: 1' "<AM_URL>/api/delegations/<JOB_ID>/cancel?from=<PARENT_ID>"
```

Action: a cancelled job sends no callback; read the child's answer in its pane. A job whose parent is gone cannot be cancelled and needs no action.

2. Move damaged journal files out of `<DATA_DIR>/delegations`. The previous build switches all delegation off when one file cannot be read or parsed. The log lines of check 1 name them.

What the previous build (`bf19ac7`) does with the new data, from reading its code; none of it was run:

- `sessions.json`: `spawnedBy` and `lastRunIds` are kept in the file. The previous build does not hide `lastRunIds`, so it appears in API answers.
- `am-config.json`: `idleStop` is ignored, and the first settings save in the previous build removes it.
- `delegations/spawn/`: ignored. A repeat of a spawn request with `completion` is refused (`400`), and agents have no archive route.
- Delegation journals: they load. A job left open with `targetGone` turns `stale` with no callback. A job left open with `spawned` or `promptGated` loses the prompt gate, or ends `uncertain` because the previous build cannot read a pane with no transcript. Step 1 avoids all three.
- Stop no longer ends background processes.

No data needs deleting.

## Known limits

- The manual live checks above were not run.
- After AM was down past a job's expiry, the last look reads at most 4 MiB of unread transcript (Claude and Codex targets). With more, the job can still end `uncertain` although the child finished: read the child.
- In Codex, an unsent draft that ends in a blank line can read as empty, so a prompt can be typed into it or idle stop can end the pane (left open on purpose).
- Idle stop was tested with simulated panes, not with real CLIs (live check 5). A stop shows in the server log as `[idle-stop] stopped <id> after <time> idle`.
- A Codex pane started through the npm launcher is never stopped for idleness: Codex's own program counts as another process.
- A Claude or Vibe pane without Agent Manager's spawn hook is never stopped for idleness, because its subagents cannot be counted.
- The spawn with a callback is Claude only. The Cursor live check was not run; Codex and OpenCode are not installed on the build machine.
- The helper process list for idle stop was recorded from one snapshot with no MCP servers running. A pane with helpers that are not listed is kept, never stopped.
- A process that detached from its pane and then cleared its environment or rewrote its process title is not found by stop.
- Processes of shared Codex tasks run on the shared server and are not ended.
- If Agent Manager exits during the up to 12 seconds a stop waits, the kill is not sent. A later archive or delete of the session tries again. Starting the session again does not end what an earlier launch left; stopping it afterwards does.
- Without `/proc`, stop ends only the pane.
- A process that survives its kill and does not carry `AM_LAUNCH` is remembered for the next stop only until Agent Manager restarts.
- A running MCP server usually counts as another process, so its agent is not stopped for idleness.
- Idle stop ends a timer or wake-up that the CLI keeps inside itself.
- A prompt with a `requestId` to an agent that never started, whose CLI then fails to launch, is reported `delivered`, and the text runs at the next start.

# Release guide: agent delegation stability and CLI parity

Branch: `feature/agent-delegation-stability-impl` · MR: not opened yet · Plan: `docs/plans/agent_delegation_stability.plan.md` it-1 to it-6 · Date: 2026-12-08

Placeholders used below: `<AM_URL>` is the base URL of your Agent Manager (loopback, for example `http://localhost:7860`), `<DATA_DIR>` is the Agent Manager data directory (`DATA_DIR` in its environment; default `data/` under the server working directory), `<AM_ID>` is the id of an agent session, `<TARGET_ID>` is the id of another agent, `<REQUEST_ID>` is a UUID you generate with `uuidgen`.

## What changes for users

Agents that hand work to other agents lose fewer prompts. A prompt sent with a `requestId` is journaled before it is typed, retried while the target is busy, and reported through `GET /api/outbox/:id`. A notify delegation that failed before any byte was typed is retried instead of stuck. Notify delegations also work for CLIs without a transcript reader: they complete when the pane has been quiet for 120 s, labeled as an inference. `GET /api/agents/:id` now reports `busyLine`, and a new `input-line` route clears unsent text from a pane. Nothing is switched on by a flag; this applies as soon as Agent Manager restarts.

## Before deploy

1. Make sure no unattended pipeline depends on a notify delegation finishing during the restart. Running delegations are restored from the journal, but a dispatch that was mid-typing is never replayed and ends `uncertain`.
2. Run the checks on the branch:

```bash
npm run verify
```

### Environment variables

| Variable | Value for production | Where | Required | Notes |
|---|---|---|---|---|
| `AM_STOP_ESCALATE_MS` | unset | server environment | no (default `8000`) | Wait in ms before `stop()` escalates to SIGKILL for shells that survive SIGHUP. Read in `server/src/runner.js`. Not a secret. |

No other variable is new or changed. `.env.example` is unchanged. No secrets are added.

### Other requirements

None.

## Deploy

Restart Agent Manager the way your installation normally does (stop the server process, start it again from the same working directory with the same environment). No build step beyond the usual one is added; the web changes are lint and test cleanups only.

### Migrations

None. There is no database. New on-disk state: the outbox journal, one JSON file per queued prompt, in:

```text
<DATA_DIR>/agent-outbox/
```

The directory is created with mode 0700 on first start. File names are `<uuid>.json`. Terminal rows are pruned 24 h after they end. The existing delegations journal is unchanged in location; its rows gain dispatch states (`dispatch-pending`) that older builds do not know.

No manual data steps.

## After deploy: check the feature

Run from any shell that can reach `<AM_URL>`.

### 1. The server started and the outbox journal opened

```bash
ls -ld "<DATA_DIR>/agent-outbox"
curl -s "<AM_URL>/api/agents" | head -c 300
```

Expected: the directory exists with mode `drwx------`, and the agents call returns JSON. If requestId prompts answer `503 outbox-unavailable`, the journal could not be opened: check the permissions of `<DATA_DIR>` and the server log, then restart.

### 2. A queued prompt is journaled and idempotent

Action (types one short line into the target, so use an idle test agent):

```bash
RID=$(uuidgen)
curl -s -X POST "<AM_URL>/api/agents/<TARGET_ID>/prompt?from=<AM_ID>" -H 'content-type: application/json' -d "{\"text\":\"release check, ignore\",\"requestId\":\"$RID\"}"
curl -s "<AM_URL>/api/outbox/$RID?from=<AM_ID>"
```

Expected: the first call answers `200` with a `delivery.state` of `pending`, `sending` or `delivered`; the second shows the row. Repeating the first call returns the same row and types nothing. A different `text` under the same id is `409 delegation-conflict`.

### 3. Cancel a pending row

Only a `pending` row can be cancelled; use it while a target is busy:

```bash
curl -s -X POST "<AM_URL>/api/outbox/<REQUEST_ID>/cancel?from=<AM_ID>"
```

Expected: `cancelled`, or `409 outbox-busy` while an attempt is in flight.

### 4. busyLine and the input-line route

```bash
curl -s "<AM_URL>/api/agents/<TARGET_ID>" | grep -o '"busyLine":[^}]*}\?'
```

Expected: `"busyLine":null` for an idle pane, or `{"code":"input-line-busy","length":N}` when unsent text sits there (length only, never the text).

Action (clears the unsent line of the target; safe because it only sends Ctrl+U and verifies the result):

```bash
curl -s -X POST "<AM_URL>/api/agents/<TARGET_ID>/input-line?from=<AM_ID>" -H 'content-type: application/json' -d '{"action":"clear"}'
```

Allowed for the operator or the parent of an active delegation (otherwise `403`). Expected: a 200 answer once the line is verified empty. `409 input-line-unreadable` means nothing was written; `409 input-line-not-cleared` means the line still holds text after 3 writes. On Vibe panes the empty composer was recorded from a live pane, but Ctrl+U on a typed Vibe line is not live-verified: `input-line-not-cleared` there means Ctrl+U did not empty it (see Known limits).

### 5. Notify delegation completes for a CLI without a reader

Start a delegation with `completion:"notify"` to a short task, following `docs/agent-delegation-workflow.md` ("Delegate with a durable completion reply"). Expected: the job leaves `dispatching` quickly; a state-tier job completes after 120 s of pane quiet and the callback says the result is inferred.

### Background-process checks

Restore after restart: with a delegation or queued prompt in flight, restart Agent Manager, then read the job.

```bash
curl -s "<AM_URL>/api/delegations/<REQUEST_ID>?from=<AM_ID>"
curl -s "<AM_URL>/api/outbox/<REQUEST_ID>?from=<AM_ID>"
```

Expected: the job is restored. A restored `dispatching` job is not replayed (it ends `uncertain` or is matched from the transcript); a restored `sending` outbox row becomes `submitted`. Neither is typed twice.

### SQL checks

None. There is no database.

### Grafana

None. There is no Grafana in this project.

## Rollback

1. Revert the branch and restart Agent Manager.
2. Remove the new journal directory (queued prompts and their ids are lost; sent prompts cannot be recalled anyway):

```bash
rm -r "<DATA_DIR>/agent-outbox"
```

Action: this deletes only the outbox journal. The delegations journal is left in place; older builds may not recognize rows in `dispatch-pending`, so end such jobs first (cancel them) before reverting.

No database migration needs undoing.

## Known limits

- Vibe `clear` was checked live on a Vibe 3.2.1 pane: an unsent line was typed, `clear` answered 200 `cleared:true`, and the line and `busyLine` were empty. The typed-line grids in the unit tests are still synthesized from the recorded empty screen, apart from one typed line read off a live pane. The route verifies after writing and answers `409 input-line-not-cleared` if a line is not empty.
- A `requestId` is idempotent for about 25 h (1 h TTL plus 24 h pruning).
- The state tier is an inference from screen quiet, not an exact transcript match.
- Plan items it-2 and it-6 are still `in_progress` in the plan front matter.

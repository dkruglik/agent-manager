# Release guide: delegation reliability fixes

Branch: `feature/delegation-reliability-fixes` · MR: not opened yet · Plan: `docs/plans/delegation_reliability_fixes.plan.md` it-1 to it-6, it-8 (it-7 not built) · Date: 2026-12-19

Placeholders used below: `<AM_URL>` is the base URL of your Agent Manager (loopback, for example `http://localhost:7860`), `<DATA_DIR>` is the Agent Manager data directory (`DATA_DIR` in its environment; default `data/` under the server working directory), `<AM_ID>` is the id of an agent session (exported as `AM_ID`), `<TARGET_ID>` is the id of another agent, `<REQUEST_ID>` is the id of a delegation job, `<DELEGATION_ID>` is a job id you read from the API.

## What changes for users

Delegations that used to hang or get lost now finish or fail loudly. In production, 223 jobs between 2026-12-03 and 2026-12-19 gave 57% completed and delivered and 27% never matched (44 Claude jobs with a hex paste id, 18 Vibe jobs, 17 with the marker in a Vibe journal, with no pin); one job made 74 callback attempts. After this release:

- Delegations to a Vibe target complete, because the job keeps its Vibe pin.
- A prompt not seen in a Claude, Vibe or shared-Codex child's transcript within 5 minutes of the confirmed dispatch ends `uncertain` with reason `turn-not-matched`, and the callback is sent. Cursor targets are exempt.
- A notify prompt to a working target is queued (202, state `dispatch-pending`, reason `delegation-busy`) instead of answering 409. It is typed when the target rests.
- Renaming a session, or `/clear` on a parent pane, no longer makes a job stale.
- Failed callbacks retry after 5 s, 15 s, then every 60 s.
- Terminal jobs and receipts older than 30 days are deleted (hourly prune).
- A hung state, observe or prepare call (10 s timeout) no longer freezes all jobs; create answers `503 prepare-timeout` when the target cannot be inspected in time.
- A queued prompt survives a transient failure of the re-pin (it retries with backoff). A re-pin that hits a decision error (stale identity, unsupported pair, no trace) ends the job `uncertain` / `dispatch-not-confirmed` at once, with the error code as the reason. A re-pin that keeps failing for another reason ends the same way after 60 attempts (about an hour of backoff). The parent gets its callback in both cases.
- A state-tier job (for example a local Codex pane) left `dispatch-uncertain` resolves after 5 minutes instead of 24 h.

Local Codex panes are unchanged: they stay on the state tier. Plan iteration it-7 (a Codex pane reader) was dropped (see Known limits). Nothing is switched on by a flag; this applies as soon as Agent Manager restarts.

Evidence for the 5-minute deadline: for Vibe, the 4 production jobs with a readable journal timestamp show the prompt 0.5, 0.5, 0.6 and 2.7 s after create (the other 14 cannot be timed: Vibe compacts its early journal records). That is a small sample; the outcome is final, so a Vibe prompt that appears later than 5 minutes is reported `turn-not-matched` and not re-reported. Check 2 below confirms Vibe on the live system. On 133 matched Claude jobs the prompt appeared in the transcript p50 0.39 s and p99 1.4 s after create. One outlier at 352 s retried dispatch 8 times and was confirmed at 352 s. The deadline counts from the confirmed dispatch, so it does not affect that job.

## Before deploy

1. Confirm the branch contains the hex paste-id fix from `origin/main` (commit `494450d`). It was cut from `origin/main`, so it does:

```bash
git merge-base --is-ancestor 494450d HEAD && echo "hex paste-id fix present"
```

Expected: `hex paste-id fix present`.

2. Make sure no unattended pipeline depends on a notify delegation finishing during the restart. Running jobs reload from the journal, but a job found `dispatching` is never replayed.

### Environment variables

None. No variable is new or changed, `.env.example` is unchanged, and no secrets are added. The new values are constants in code, not configurable:

| Constant | Value | File |
|---|---|---|
| `MATCH_DEADLINE_MS` | 5 min | `server/src/delegation-dispatch.js` |
| `JOB_RETENTION_MS` | 30 days | `server/src/delegation-prune.js` |
| `PRUNE_EVERY_MS` | 1 hour | `server/src/delegation-prune.js` |
| `STATE_TIMEOUT_MS` | 10 s | `server/src/port-timeout.js` |
| Callback retry backoff | 5 s, 15 s, then 60 s | `server/src/delegation-dispatch.js` |

### Other requirements

None.

## Deploy

Restart Agent Manager the way your installation normally does (stop the server process, start it again from the same working directory with the same environment). No build step, Docker or CI change is part of this branch. In-flight delegation jobs reload from `<DATA_DIR>/delegations/*.json`.

### Migrations

None. There is no database and no data migration. Journals under `<DATA_DIR>/delegations/` gain optional fields (`dispatchedAt`, `confirmedAt`, `callbackRetryAt`, `senderName`). Old journals load unchanged.

No manual data steps.

## After deploy: check the feature

Run from any shell that can reach `<AM_URL>`. Set the two values once:

```bash
export AM_URL=<AM_URL>
export AM_ID=<AM_ID>
```

### 1. The server started and the journal opened

Search the server log (however your installation keeps it) for this line:

```text
[delegations] journal unavailable
```

Expected: no such line since the restart. If it appears, it names the bad journal file and its error code; fix or move that file and restart. Then check the API answers:

```bash
curl -s "$AM_URL/api/agents" | head -c 300
```

Expected: JSON. A `503 delegation-unavailable` on delegation routes means the journal did not open.

### 2. A Vibe delegation completes and the callback is delivered

Action (types one short prompt into the target, so use an idle Vibe test agent; follow `docs/agent-delegation-workflow.md`, "Delegate with a durable completion reply"):

```bash
RID=$(uuidgen)
curl -s -X POST "$AM_URL/api/agents/<TARGET_ID>/prompt?from=$AM_ID" -H 'content-type: application/json' -d "{\"text\":\"release check: reply with the word done\",\"requestId\":\"$RID\",\"completion\":\"notify\"}"
curl -s "$AM_URL/api/delegations/$RID?from=$AM_ID"
```

Expected: the job reaches `completed` and its `delivery` shows the callback delivered. Before this release such a job stayed unmatched.

### 3. A prompt to a working target is queued, then typed

Action (start a long task in an idle test agent first so it is working, then send):

```bash
RID=$(uuidgen)
curl -s -i -X POST "$AM_URL/api/agents/<TARGET_ID>/prompt?from=$AM_ID" -H 'content-type: application/json' -d "{\"text\":\"release check: queued prompt\",\"requestId\":\"$RID\",\"completion\":\"notify\"}"
curl -s "$AM_URL/api/delegations/$RID?from=$AM_ID"
```

Expected: HTTP 202, state `dispatch-pending`, reason `delegation-busy`, nothing typed yet. After the target rests, read the job again: the prompt is typed and the state moves on. To abandon the test, cancel it:

```bash
curl -s -X POST "$AM_URL/api/delegations/$RID/cancel?from=$AM_ID"
```

### 4. An unmatched job ends after 5 minutes

No safe way exists to create a job whose prompt never reaches the transcript, so this check is covered by the unit test `a watching Claude job unmatched after 5 minutes resolves uncertain turn-not-matched and its callback is sent; at 4 min 59 s it is still watching` (`server/test/delegations.test.mjs`) and is not run live.

### 5. The journal stays bounded

Run any time, and again after 30 days of use:

```bash
ls "<DATA_DIR>/delegations" | wc -l
```

Expected: a count that stays bounded. Terminal jobs and receipts are removed 30 days after their last update, checked hourly.

### Background-process checks

Restore after restart: with a delegation in flight, restart Agent Manager, then read the job.

```bash
curl -s "$AM_URL/api/delegations/<DELEGATION_ID>?from=$AM_ID"
```

Expected: the job is restored. A job found `dispatching` is not replayed (it ends `uncertain` or is matched from the transcript). Nothing is typed twice.

### SQL checks

None. There is no database.

### Grafana

None. There is no Grafana in this project.

## Rollback

1. Cancel every queued job first. A job queued as `dispatch-pending` with `expectedHash: null` would be retyped by an old server's redispatch without a pin:

```bash
curl -s -X POST "$AM_URL/api/delegations/<DELEGATION_ID>/cancel?from=$AM_ID"
```

Action: this only cancels a job that has typed nothing, so it is safe. There is no list route. Find queued jobs by their state in the files in `<DATA_DIR>/delegations` and repeat for each `dispatch-pending` job:

```bash
grep -l '"state":"dispatch-pending"' "<DATA_DIR>"/delegations/*.json
```

2. Redeploy the previous version and restart Agent Manager. Old servers ignore the new optional journal fields. No data needs undoing, and nothing in `<DATA_DIR>` has to be deleted.

## Known limits

- TODO(operator): a human code review is still required before merge. The delegated review by an Agent Manager peer produced no result (the deployed server still has the Vibe-pin bug this release fixes, so no callback was possible); a review by review-suite agents ran on the branch and its confirmed findings were fixed.
- Plan iteration it-7 (local Codex reader) was dropped: recording its fixture needs a live Codex account, which the operator does not have. Local Codex panes keep the state tier.
- One timing test (`opencode-compaction-perf`) failed once under full-suite load and passed on rerun.
- Check 4 is not run live; the unit test named there covers it.

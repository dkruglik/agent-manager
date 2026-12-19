---
name: Delegation reliability fixes
overview: "Fix the defects that the 2026-12-19 analysis of 223 production delegation jobs found: Vibe-target jobs can never complete (a dropped field), an unmatched job waits silently for up to 24 h, one hung call freezes every job, callbacks retry every 5 s without backoff, and jobs are never pruned. Also three follow-ups the operator added: an identity compare that survives a rename or a parent /clear, a busy target that is queued instead of refused, and exact completion for a local Codex pane. No new dependency, no new environment variable."
todos:
  - id: it-0-approvals
    content: "Approvals: decisions in section 2 accepted on 2026-12-19; no new npm dependency; branch from origin/main"
    status: completed
  - id: it-1-vibe-pin
    content: "Store the Vibe pin on the job; a scan with no pin fails loudly; one test runs prepare, create and scan together for Claude, Cursor and Vibe"
    status: completed
  - id: it-2-deadlines
    content: "5-minute match deadline for Claude, Vibe or shared Codex targets (transcript tier); unconfirmed jobs resolve after 5 minutes (every non-Cursor target); no silent 24 h expiry except for a Cursor job, which keeps the 24 h rule (a lost Cursor job still holds its target for 24 h; shortening it is an open question for a later plan)"
    status: completed
  - id: it-3-tick
    content: "Timeout on the state and observe ports, callback retry backoff, audit ring kept, unchanged transcripts not re-read, marker search backoff"
    status: completed
  - id: it-4-prune
    content: "Delete terminal jobs and their receipts after 30 days; a corrupt journal file is named in the boot log"
    status: completed
  - id: it-5-identity
    content: "Identity compare ignores the session name and a pane parent's conversation id; the dispatched text uses the stored sender name"
    status: completed
  - id: it-6-queue-busy
    content: "A working target queues the job as dispatch-pending; every re-dispatch pins the trace again first"
    status: completed
  - id: it-7-codex-reader
    content: "Local Codex pane with a rollout file uses the transcript tier, gated on a recorded live fixture. DROPPED 2026-12-19: no Codex account to record the fixture; a local Codex pane stays on the state tier."
    status: cancelled
  - id: it-8-docs-verify
    content: "Workflow doc, delegation skill, embedded skill text, release guide, full npm run verify"
    status: in_progress
isProject: false
---

# Delegation reliability fixes

Plan written with the `feature-plan` skill (`:create`) on 2026-12-19. It is a
draft until a different agent runs `:check` and a human approves that review.

This repository is the Agent Manager itself: a plain Node.js ESM server in
`server/src`, tests in `server/test/*.test.mjs`, verify command `npm run verify`
at the root (`scripts/verify.mjs`). There is no TypeScript, database or product
roadmap file, so there is no roadmap to link and no GitLab work items (no GitLab
MCP is configured). The previous plan in this area is
`docs/plans/agent_delegation_stability.plan.md`; its decisions stand unless a
row in section 2 says otherwise.

## 1. Context

The delegation journal in `/data/delegations` held 223 jobs created between
2026-12-03 and 2026-12-19. Their final states:

| Result | Jobs | Share |
|---|---|---|
| Completed and callback delivered | 127 | 57% |
| Never matched the child's transcript | 61 | 27% |
| Completed, cancelled before any callback attempt | 18 | 8% |
| Delivered as `uncertain` or `blocked` | 10 | 4% |
| Other (stale, dispatch or notification uncertain) | 7 | 3% |

When a job worked it was quick: 39 s median to an outcome, 0 s median from
outcome to callback. The losses have these causes:

1. **Vibe targets never complete.** `makePrepare` returns the Vibe pin
   (`server/src/delegation-ports.js:38`, "`vibe:vibe ? {...checkpoint,session:vibe,chat:vibe} : undefined`"),
   but `create` builds the job with `cursor:prepared.cursor` only
   (`server/src/delegations.js:85`). `scanVibe` then returns without a word
   (`server/src/delegation-scan.js:150`, "`if(!v || !v.session)return;`"). All 18
   Vibe-target jobs (17 with the marker in a Vibe journal) ended with no outcome. The tests did not see it because they
   build the job by hand with a `vibe` field (`server/test/vibe-delegation.test.mjs:114`).
2. **Claude hex paste ids.** 44 Claude jobs never matched because the
   normalizer accepted only numeric `<pasted_content id>` values. Commit
   494450d on `origin/main` fixed it on 2026-12-15 and the failures stopped.
   It is listed here because it shows the next cause.
3. **An unmatched job is silent.** A transcript-tier job whose turn is never
   matched stays `watching` until its 24 h expiry, blocks its target with
   `delegation-busy`, and then ends `expired` with no callback. Parents waited
   a median of 14 minutes (p90 69 minutes) before cancelling by hand.
4. **One hung call freezes every job.** The tick is serial behind a `busy`
   flag (`delegations.js:100`) and awaits `this.state(...)` with no timeout. For
   a shared Codex session that is a socket call (`codex-input.js:50-55`).
5. **Callbacks retry every 5 s with no backoff.** One job made 74 attempts.
   Every attempt adds an audit event, because `attempts` is part of the
   audit comparison (`delegations.js:43`), so the 100-entry ring is flushed
   in about 8 minutes.
6. **Jobs are never pruned.** At 10000 files `create` refuses for good
   (`delegations.js:74`, "`this.jobs.size>=10000`"). 138 receipts sit in
   `/data/delegations/notify` as well.
7. **Identity is too strict.** The identity string holds the session name
   and conversation id (`codex-input.js:222`, "`{id, sessionUuid:session.sessionUuid, name:session.name, cli:session.cli,`"),
   so a rename, or a `/clear` on a parent pane, marks every job stale.
8. **A working target is refused.** `prepare` throws 409 `delegation-busy`
   (`delegation-ports.js:19-20`) and the parent has to poll and retry by hand,
   while a busy input line is already queued and retried.
9. **A local Codex pane can only end `uncertain`.** It is in the state tier
   (`delegation-capabilities.js:8`, "`const TRANSCRIPT_CLIS=new Set(['claude','cursor','vibe']);`")
   although `consumeEvidence` already reads the Codex rollout format.

Intended outcome: every accepted job ends with an outcome and a callback (or a
readable `callback-undelivered`), no single stuck call stops the others, and
the journal stays bounded.

## 2. Agreed decisions

Confirmed with the operator on 2026-12-19, plus defaults chosen here.

| Topic | Decision |
|---|---|
| Unmatched turn (operator) | After `MATCH_DEADLINE_MS = 300000` the job resolves `uncertain` with reason `turn-not-matched`, the callback is sent, and the target is free. No marker-only match, no second callback. |
| Deadline scope | Claude, Vibe or shared Codex target (transcript tier). A local Codex pane is state tier until it-7 (DROPPED, not built). **Not Cursor:** Cursor writes nothing until the turn ends (`docs/agent-delegation-workflow.md:53-55`, "Cursor does not write an in-progress turn"), so a long Cursor turn is indistinguishable from a lost one. |
| Deadline clock | A new job field `confirmedAt`, set when a dispatch attempt succeeds, in both tiers. A job restored without it uses `createdAt`. |
| Unconfirmed jobs | The unconfirmed-job rule (`dispatch-uncertain`, or `dispatching` with no holder, 5 minutes after the last dispatch attempt) applies to every non-Cursor target, state tier included; the watching-unmatched rule applies to the transcript tier only (a state-tier watching job is judged by its state observation). The clock is `dispatchedAt` (set at the start of each dispatch attempt), falling back to `updatedAt` for older journals. The job resolves `uncertain` / `dispatch-not-confirmed` then, not at the 24 h expiry. Two cases differ for the state tier: a restored `dispatching` job (no holder after a restart) resolves at once (`resolveRestored` in `delegation-dispatch.js`), while a state-tier `dispatch-uncertain` job resolves 5 minutes after its last dispatch attempt. A transcript-tier restored `dispatching` job is observed and resolves at the 5-minute mark if unmatched. Cursor is exempt from both rules and keeps the 24 h rule (a lost Cursor job still holds its target for 24 h; shortening it is an open question for a later plan). |
| Expiry with no outcome | A confirmed job of either tier (any target, Cursor included) that reaches `expiresAt` with no outcome resolves `uncertain` / `still-running-at-expiry` and gets its callback. The silent `expired` remains only for a job whose callback window ran out. |
| Retention (operator) | Terminal jobs and their receipt files are deleted 30 days after `updatedAt`. A `requestId` is idempotent for that long. |
| Port timeout | `STATE_TIMEOUT_MS = 10000` on `state`, `observe` and `prepare`, applied inside the `Delegations` and `AgentOutbox` constructors (option `portTimeoutMs`), not in `index.js`. A timeout skips that job for the tick; it never sets an outcome. A create whose `prepare` times out answers 503 `prepare-timeout`. `dispatch` and the callback `notify` are deliberately not wrapped: typing is not idempotent and a timeout would not stop the effect. |
| Callback backoff | A callback attempt that fails before typing sets `callbackRetryAt` with the existing `backoffMs` (5 s, 15 s, 60 s cap, `delegation-dispatch.js:11,30`). The 24 h callback window is unchanged. |
| Audit ring | A new audit event is added only when `state`, `outcome` or `reason` changes. A changed `attempts` count updates the last event in place. A `notifying` event after `ready` is dropped, so the audit shows attempts only (the paste in flight is not shown). |
| Extra scope (operator) | Lenient identity, queue a busy target (it-5, it-6). The local Codex reader (it-7) was in this plan and is DROPPED: no Codex account to record its fixture. |
| Lenient identity | The compare ignores `name` for everyone. It ignores `sessionUuid` for a pane parent whose CLI is `claude`, `cursor` or `vibe`, and (as today) for a `cursor` or `vibe` target. A Claude target's `sessionUuid`, and a shared Codex `threadId` and `binding`, stay strict. |
| Queue a busy target | A target that is not resting at create time gives 202 with state `dispatch-pending`, reason `delegation-busy`. Refusals that are decisions stay 409: an incompatible active job, the limits, self-delegation, an id conflict, an unsupported pair. A queued job skips the pin check at create: the `delegation-trace` 409 is not raised for it; it surfaces when the target rests (see Re-pin). |
| Re-pin | Every re-dispatch calls `prepare` again first, so the trace pin and the expected hash are taken just before the text is typed. A re-pin failure with a decision error (stale, unsupported, trace, `codex-*`) ends the job (`stale`, or `dispatch-uncertain` with that code). Any other re-pin failure keeps the prompt, counts an attempt and retries with the usual backoff up to the maximum attempts. Nothing is typed in any of these cases. |
| Local Codex | A non-shared Codex pane is a transcript-tier target only when its session has a `codexRollout` file that exists at prepare time (`traces.js:1986-1987`); otherwise it stays in the state tier. Gated on a recorded live fixture (it-7, DROPPED, not built). |
| Branch | `feature/delegation-reliability-fixes`, cut from `origin/main` (which has 494450d). The current local branch is merged (PR #25) and 10 commits behind. |
| Dependencies | None. |

**Assumptions and open questions**

- Assumption: Claude and Vibe write the user record at submit time, so 5
  minutes without a match means the turn did not start. Supported by the
  sample below, not by a large Vibe set. Recorded evidence (it-2): Claude, 133
  matched jobs, the prompt is in the transcript p50 0.39 s and p99 1.4 s after
  create. Vibe: 4 jobs with a readable timestamp, 0.5, 0.5, 0.6 and 2.7 s after
  create (the other 14 Vibe jobs cannot be timed because Vibe compacts its
  early journal records; the 18 production Vibe jobs (17 with the marker in a Vibe journal) failed on the dropped
  pin). The Vibe sample is small. The outcome is write-once: a prompt that
  appears later than 5 minutes is reported `turn-not-matched` and a later match
  is not reported again. The release guide has a post-deploy Vibe check.
- Assumption: a callback pasted into a parent after its `/clear` is useful.
  The text is self-contained (`delegations.js:19`, "Read GET /api/delegations/"),
  but the new conversation has no memory of the delegation.
- Assumption: a job queued for a target that needs input waits like one queued
  for a working target, up to the 24 h expiry.
- Assumption: jobs created before this change have no `confirmedAt`; using
  `createdAt` for them is acceptable.
- Open question: should a queued job have a shorter wait limit than 24 h?
- Open question: should a Cursor job get a longer match deadline (for example
  2 h) instead of none? Cursor keeps the 24 h rule: a lost Cursor job still
  holds its target for 24 h, and shortening it is left to a later plan.

**Review of 2026-12-19 fixes** (`docs/plans/reviews/delegation_reliability_fixes.review.md`)

- Fixed in code: F1 (the timeout also wraps `prepare`; `dispatch` and `notify`
  stay unwrapped on purpose), F2 (the unconfirmed-job rule covers the state
  tier), F6 (re-pin failures: decision errors end the job, others retry), and
  the F4 tests (Vibe and shared Codex deadline tests exist).
- Fixed in this plan: F3, F4, F5 (wording), F7, F8, F9, F10, F12, F14, F15.
- Status notes: it-7 is DROPPED and not built (it needed a recorded live Codex pane
  rollout, a real model call; the operator has no Codex account, 2026-12-19). it-8 is
  open until the human code review and the plan re-check after the review fixes.
- Accepted limits: F11 (the unchanged-file skip compares `dev`, `ino`, `size`
  and `mtimeMs`, so a same-size rewrite inside one mtime tick can be skipped),
  F13 (a hung job still costs up to 10 s inside the serial tick; no per-target circuit breaker, because a hung target is rare and the breaker would add state to the tick), F21 (a shared-Codex rename between prepare and send, a window of milliseconds; fixing it needs a change inside `codex-input.js`). F18 was fixed: the tick's read-only lookups `locate`, `findTurn`, `cursorChat` and `vibeChat` are bounded by `portTimeoutMs` (`Delegations.bounded`, code `port-timeout`). A timeout there counts as 'nothing found' and sets no outcome; `locate` and `cursorChat` are not rate-limited by `dueFind`, so a hung port costs up to one timeout per job per tick (part of the accepted F13 cost). This extends REQ-6.

## 3. Security principles

1. Only harness records complete a job. `turn-not-matched` and
   `dispatch-not-confirmed` are `uncertain`, never `completed`; nothing in this
   plan matches a turn by its marker alone.
2. A callback is still pasted at most once. Backoff changes when an attempt
   starts, not the receipt rule (`delegation-delivery.js:119-140`).
3. Nothing is typed twice. A queued job (it-6) is typed by the existing
   re-dispatch path, which saves `dispatching` before the first byte
   (`attemptDispatch` in `delegation-dispatch.js`) and never replays a restored `dispatching` job.
4. Lenient identity never retargets. The session id, the CLI, the target pane
   and a shared Codex thread and binding are still compared; only the display
   name and a pane parent's conversation id are ignored.
5. Pruning removes only uuid-named files of terminal jobs, and a receipt only
   together with its job, so a receipt that guards a possible paste is never
   deleted while its job can still be retried.
6. A port timeout fails closed: the job is skipped, no state is written and
   nothing is typed.
7. No new secret, environment variable or HTTP route. The job journal already
   holds prompt text only while a job is `dispatch-pending`; a queued job uses
   the same field under the same rule (`delegations.js:38`).

## 4. Architecture

All under `server/src`, plain ESM. The 300-line gate
(`server/test/delegation-module-size.test.mjs:10`) applies to every
`delegation*.js`; `delegations.js` has 209 lines today (`wc -l`), so new logic
goes into the smaller modules.

```
server/src/
  delegations.js            # + vibe on the job, confirmedAt, dispatchedAt, callbackRetryAt gate, withTimeout on state/observe/prepare, audit rule; tick calls the helpers below
  delegation-dispatch.js    # + matchDeadline(), unconfirmed 5-minute resolution, expiry outcome for both tiers, queued create, re-prepare before re-dispatch
  delegation-delivery.js    # callback text, one line for turn-not-matched; receipt and paste rules
  delegation-scan.js        # scanVibe throws without a pin; unchanged-file skip
  delegation-identity.js    # NEW: sameIdentity(role, stored, now, cliHint), used by Delegations.valid and the outbox
  delegation-prune.js       # NEW: hourly prune of terminal jobs and their receipts
  delegation-capabilities.js# codex pane with a rollout file -> transcript (it-7, DROPPED, not built: the operator has no Codex account to record the live fixture)
  delegation-ports.js       # prepare: busy flag instead of a throw, senderName; codex pane trace
  delegation-text.js        # codex pane normalizer, per the recorded fixture (it-7, DROPPED, not built: the operator has no Codex account to record the live fixture)
  port-timeout.js           # NEW: withTimeout(fn, ms, code)
  agent-outbox.js           # uses sameIdentity; wraps its state port (portTimeoutMs)
  index.js                  # dispatch uses job.senderName, boot log names the bad file (no port wrapping here)
```

- **Ports.** `withTimeout(fn, ms, code)` returns a function that rejects with
  an error carrying `code` (`state-timeout`, `observe-timeout`,
  `prepare-timeout`) when `fn` has not settled. The `Delegations` and
  `AgentOutbox` constructors wrap `state`, `observe` and `prepare` themselves
  (option `portTimeoutMs`, default 10 s); `index.js` does not wrap the ports.
  `dispatch` and the callback `notify` are not wrapped: typing is not
  idempotent and a timeout would not stop the effect. The code is logged once
  per job through the existing `logOnce`.
- **Extension point.** Unchanged: the reader registry in
  `delegation-capabilities.js`. it-7 is the first reader added through it
  with a per-session condition.
- **Function size.** `tick()` is not grown: the deadline, the callback gate and
  the prune are calls into `delegation-dispatch.js` and `delegation-prune.js`.

## 5. Data model

JSON journals under `DATA_DIR`, no database.

| Store | Change |
|---|---|
| `DATA_DIR/delegations/<id>.json` | New optional fields: `vibe` (`{file,dev,ino,offset,session,chat}`), `dispatchedAt` (ms, set at the start of each dispatch attempt; the unconfirmed clock), `confirmedAt` (ms, set when a dispatch attempt succeeds; the match-deadline clock), `callbackRetryAt` (ms, removed when the callback lands or the job ends), `senderName` (the name typed in the attribution line). `dispatchPayload` is also present for a job queued at create. Version stays 1; every new field is optional, so existing files load unchanged. |
| `DATA_DIR/delegations/notify/<callbackId>.json` | Deleted together with its job by the prune. |
| `DATA_DIR/agent-outbox/<id>.json` | No field change; identity is compared with the shared `sameIdentity`. |

New reasons: `turn-not-matched` (outcome `uncertain`), `prepare-timeout` (503
on create), `state-timeout` (log only). `still-running-at-expiry` and `dispatch-not-confirmed` gain the
transcript tier.

## 6. Key flows

**F1 - Vibe job from prepare to outcome.** `create` copies `prepared.vibe` to
the job. The tick's existing branch (`delegations.js:118-119`) finds
`j.vibe.session`, locates the journal when the session is fresh, and
`scanVibe` reads it. A Vibe job with no `vibe.session` (a pane with no pinned
session) makes `scanVibe` throw `delegation-trace-changed`; `scanFailed`
records `uncertain` and the callback follows.

**F2 - match deadline.** Each tick, after the scan: if the job is `watching`,
has no outcome, `evidence.matched` is not true, the target CLI is not
`cursor`, the target is transcript tier, and `now - (confirmedAt ?? createdAt) >= MATCH_DEADLINE_MS`, then
`setOutcome(uncertain, turn-not-matched)` (which opens the 24 h callback
window, `delegation-dispatch.js:33-37`). The check also runs when the
transcript file has not been located yet, before the `continue` at
`delegations.js:128`. A match that arrives in the same tick wins: the scan
runs first. Race: a cancel during the awaited scan wins (the existing terminal
re-check).

**F3 - unconfirmed job.** A job in `dispatch-uncertain`, or in `dispatching`
with no `creating` slot, non-Cursor target (state tier included), no match,
and `now - (dispatchedAt ?? updatedAt) >= MATCH_DEADLINE_MS` resolves through the existing
`resolveUnconfirmed`. A transcript-tier job that is matched before that moves
to `watching` as today (`delegations.js:150`).

**F4 - expiry.** `expireJob` gives a confirmed job with no outcome the outcome
`still-running-at-expiry` in either tier and returns false so the callback
path runs. A job that already has an outcome and passes its callback window
ends `expired` / `callback-undelivered`, unchanged.

**F5 - a hung port.** `state()`, `observe()` or `prepare()` does not settle
within 10 s: the wrapped port (wrapped in the store constructor) rejects with
`state-timeout`, `observe-timeout` or `prepare-timeout`, the tick's per-job
`catch` skips the job, the loop continues with the next job, and `busy` is
released at the end of the pass. The next tick tries again. A create whose
`prepare` times out answers 503 `prepare-timeout` and holds no slot. Known
limit (F13): a hung job still costs up to 10 s inside the serial tick.

**F6 - callback backoff.** `paste` ends in `ready` (failed before typing):
`callbackRetryAt = now + backoffMs(n)`, `n` being the attempts since the last
success. The tick skips the callback while `now < callbackRetryAt`. A typed or
uncertain result is terminal as today. Attempts are updated in place on the
last audit entry; a `notifying` event is not added after `ready`.

**F7 - cheap ticks.** `scanCursor` and `scanVibe` keep `{dev, ino, size, mtimeMs}`
of the last read in memory and return at once when the file is unchanged. The
marker search (`dueFind`) runs every 5 s for the first minute of a job and
every 60 s after it.

**F8 - prune.** At most once an hour the tick deletes every terminal job whose
`updatedAt` is older than 30 days: receipt file first, then the job file,
then the map entry. A failed delete is retried in the next pass. The outbox's
`claimedElsewhere` probe then no longer sees the id, which is the documented
30-day idempotency horizon.

**F9 - identity.** `sameIdentity(role, stored, now, cliHint)` parses both strings,
drops `name`, drops `sessionUuid` when the rule in section 2 says so, and
compares the rest. An unparseable value falls back to string equality. The
dispatch port types `[message from ${job.senderName}:]`, the name `prepare`
hashed, so a rename between create and a retry cannot break the match.

**F10 - busy target.** `prepare` returns `{busy:true}` instead of throwing when
the target is not resting. `create` then saves the job as `dispatch-pending`
with `dispatchPayload`, reason `delegation-busy` and `dispatchRetryAt`, makes
no attempt, and answers 202. The existing `redispatch`
(`delegation-dispatch.js:116-124`) waits for a resting target, calls `prepare`
again (pin, expected hash, sender name), then `attemptDispatch`. If the second
`prepare` says busy, the job stays pending and no attempt is counted. If it
throws a decision error (stale, unsupported, trace, `codex-*`), the job ends
(`stale`, or `dispatch-uncertain` with that code) and the prompt is dropped. Any
other failure (timeout, fs, socket) keeps the prompt, counts an attempt and
retries with the usual backoff up to the maximum attempts. Nothing is typed in
any of these cases. A queued job skips the pin check at create, so the
`delegation-trace` 409 is not raised for it; it surfaces when the target rests.

**F11 - local Codex pane (it-7, DROPPED, not built: the operator has no Codex account to record the live fixture).** `targetTier` answers `transcript` for a Codex pane
whose session has an existing `codexRollout`. `prepare` checkpoints that file;
the existing append-only scan and the Codex branch of `consumeEvidence` read
it. A pane with no rollout yet stays in the state tier.

## 7. Configuration

No new environment variable. Code constants: `MATCH_DEADLINE_MS` 300000,
`STATE_TIMEOUT_MS` 10000 (`portTimeoutMs` option), `JOB_RETENTION_MS` 2592000000, `PRUNE_EVERY_MS`
3600000, marker search 5000 then 60000 after the first minute.

## 8. HTTP API

No new route.

| Route | Change |
|---|---|
| `POST /api/agents/:id/prompt` with `completion:"notify"` | A target that is working or needs input answers 202 with `delegation.state:"dispatch-pending"`, `reason:"delegation-busy"` instead of 409. Other 409s unchanged. |
| `GET /api/delegations/:id` | New reason value `turn-not-matched`; `still-running-at-expiry` and `dispatch-not-confirmed` can appear for transcript-tier jobs; a job older than 30 days after it ended is 404. |

## 9. Iterations

Every iteration: failing tests first, then the implementation, then its suites
from `server/` with `node ../scripts/run-suites.mjs <suite>`, and
`npm run verify` at the root before push. Each iteration is one commit set with
its own approval.

**it-0-approvals** - section 2. Completed 2026-12-19.

**it-1-vibe-pin** - Tests first, new `server/test/delegation-pipeline.test.mjs`,
which uses the real `makePrepare`, the real `Delegations` and the real
`scanEvidence` over temporary transcript files:
- "a Vibe target's job keeps the pin that prepare returned and completes from its journal" (REQ-1)
- "a Claude and a Cursor target complete through the same path" (REQ-1)
- "a Vibe job with no pinned session ends uncertain with a trace reason instead of watching" (REQ-2)
Implementation: `Delegations.create` stores `vibe`; `scanVibe` throws when the
pin is missing. Suites: `delegation-pipeline`, `vibe-delegation`, `delegations`,
`delegation-module-size`.

**it-2-deadlines** - First, a read-only check of the production journal,
recorded in the release guide: Claude, 133 matched jobs, prompt in the
transcript p50 0.39 s and p99 1.4 s after create; Vibe, 4 jobs with a readable
timestamp, 0.5, 0.5, 0.6 and 2.7 s after create (14 other Vibe jobs cannot be
timed, Vibe compacts its early journal records; the 18 production Vibe jobs (17 with the marker in a
Vibe journal) failed on the dropped pin). The Vibe sample is small, the outcome is
write-once, and the release guide has a post-deploy Vibe check. Cursor keeps
the 24 h rule: a lost Cursor job still holds its target for 24 h (open
question for a later plan). Tests first, in
`delegations.test.mjs` with the fake clock:
- "a watching Claude job unmatched after 5 minutes resolves uncertain turn-not-matched and its callback is sent; at 4 min 59 s it is still watching" (REQ-3)
- "a Cursor job is not resolved by the deadline" (REQ-3)
- "a match found in the same tick as the deadline wins" (REQ-3)
- "a dispatch-uncertain job and a restored dispatching job, unmatched for 5 minutes, resolve dispatch-not-confirmed with a callback; a Cursor one does not" (REQ-4)
- "a state-tier job left dispatch-uncertain resolves dispatch-not-confirmed 5 minutes after its last dispatch attempt, not at 24 h" and "a state-tier watching job is not resolved by the match deadline" (REQ-4)
- "a watching Vibe-target job ... resolves uncertain turn-not-matched" and "a watching shared-Codex-target job ... resolves uncertain turn-not-matched" (REQ-3)
- "a confirmed transcript-tier job at its 24 h expiry gets still-running-at-expiry and a callback" (REQ-5)
Implementation in `delegation-dispatch.js`; `confirmedAt` set in
`attemptDispatch`; the callback text gains one line for `turn-not-matched`
in `delegation-delivery.js`. Suites: `delegations`, `delegation-state-tier`,
`delegation-delivery`, `delegation-module-size`.

**it-3-tick** - Tests first (`delegations.test.mjs`, `agent-outbox.test.mjs`,
new `port-timeout.test.mjs`):
- "a state port that never settles skips its job after the timeout and the other jobs in the same tick are processed" (REQ-6)
- "the outbox tick does the same" (REQ-6)
- "a callback that fails before typing is retried after 5 s, 15 s, then every 60 s, and still lands when the parent frees up" (REQ-7)
- "20 failed callback attempts add one audit event" (REQ-7)
- "a prepare that does not settle in time fails create with prepare-timeout and holds no slot" (REQ-6)
- "an unchanged Cursor or Vibe transcript is not read again; a changed one is" (REQ-8)
- "the marker search runs every 5 s in a job's first minute and every 60 s after" (REQ-8)
Implementation: `port-timeout.js`, wiring in the `Delegations` and
`AgentOutbox` constructors (not `index.js`), `callbackRetryAt` and the audit
rule in `delegations.js`, the skip in `delegation-scan.js`.

**it-4-prune** - Tests first (`delegation-prune.test.mjs`):
- "a terminal job 30 days after its last update is deleted with its receipt; one a day younger and every non-terminal job stay" (REQ-9)
- "a pruned id can be used for new work, and the 10000 cap frees up" (REQ-9)
- "a corrupt job file is named, with its error code, in the boot log line" (REQ-10)
Implementation: `delegation-prune.js`, one call from the tick, `journalErrorLine` in
`delegation-prune.js` builds the boot line that `index.js` logs.

**it-5-identity** - Tests first (new `delegation-identity.test.mjs`,
additions to `delegations.test.mjs` and `agent-outbox.test.mjs`):
- "renaming the parent or the target does not stale a job or a queued prompt" (REQ-11)
- "a new conversation id on a Claude, Cursor or Vibe parent pane does not stale its jobs" (REQ-11)
- "a new conversation id on a Claude target, a different pane, a changed CLI or a changed shared Codex thread still does" (REQ-11)
- "after a rename, a re-dispatch types the name that was hashed" (REQ-12)
Implementation: `delegation-identity.js`; `Delegations.valid`,
`Delegations.sameTarget` and the outbox `same` call it; `prepare` returns
`senderName`; the dispatch port uses it. This closes the follow-up in the
previous plan's section 11 (R9-4).

**it-6-queue-busy** - Tests first (`delegations.test.mjs`, `delegation-ports.test.mjs`;
the 202 answer is tested through `Delegations.create`, there is no separate HTTP test file):
- "a notify POST to a working target answers 202 dispatch-pending and types nothing" (REQ-13)
- "when the target rests the job is pinned again and typed once" (REQ-13, REQ-14)
- "a re-dispatch after a Vibe /clear watches the new session" (REQ-14)
- "an incompatible active job, the limits, self-delegation and an unsupported pair still answer 409" (REQ-13)
- "a queued job that reaches its expiry resolves dispatch-not-confirmed and never types" (REQ-13)
- "a re-dispatch whose prepare throws delegation-stale ends the job stale", "... fails with a transient error keeps the prompt, counts an attempt and retries after a backoff" (REQ-14)
Implementation: `makePrepare` busy result, queued create and re-prepare in
`delegation-dispatch.js`. The existing assertion that a busy target is refused
is **rewritten on purpose** to the new rule and named in the commit.

**it-7-codex-reader** (it-7, DROPPED, not built: the operator has no Codex account to record the live fixture) - Gate first: type a bracketed-paste delegation prompt
into a live local Codex pane and record the rollout records it produces into
`server/test/fixtures/codex-pane-delegation.jsonl`. If the typed text cannot
be matched exactly, this iteration is dropped and section 11 says so. Tests
first (`delegation-capabilities.test.mjs`, `delegation-pipeline.test.mjs`):
- "a Codex pane with an existing rollout is a transcript-tier target; one without stays in the state tier" (REQ-15)
- "the recorded fixture matches, completes on task_complete and fails on turn_aborted" (REQ-15)
Implementation (not built): `delegation-capabilities.js`, `delegation-ports.js`,
`delegation-text.js`. the `delegation-capabilities.test.mjs` cases that list
`codex` among state-tier panes are **rewritten on purpose**.

**it-8-docs-verify** - `docs/agent-delegation-workflow.md` (deadline and its
Cursor exception, the queued busy target, 30-day horizon, identity rule; the
Codex pane tier paragraph only when it-7 ships), the copy of the skill text embedded in `server/src/index.js`
(around lines 2600-2770, the tracked source), the local skill file
`.cursor/skills/agent-manager-delegation/SKILL.md` followed by
`node scripts/sync-ai-rules.mjs --write` (both `.cursor` and `.claude` are
gitignored here, `.gitignore:17,20`, so that file is not in the diff), README if a
command changed, a release guide in `docs/release_guides/`, then
`npm run verify` and the manual checks of section 10. No ADR is planned: the
decisions are in section 2 and in `docs/agent-delegation-workflow.md`.

## 10. Verification summary

- Unit and integration: the suites named per iteration, all through
  `scripts/run-suites.mjs`; `delegation-pipeline` is the new test that joins
  prepare, create and scan, the gap that hid cause 1.
- Fixtures: `server/test/fixtures/vibe-journal.jsonl` (existing),
  `codex-pane-delegation.jsonl` (new, (it-7, DROPPED, not built: the operator has no Codex account to record the live fixture)). No live model call in the suite.
- Manual, after deploy: a Claude parent delegates to a Vibe pane and gets a
  `completed` callback; a delegation to a working Claude pane answers 202 and
  is typed when the pane rests; the journal query used on 2026-12-19 is run
  again after one week and the never-matched share is reported.
- Full: `npm run verify` on the final commit.

## 11. Out of scope / future

- Marker-only matching and a late second callback (rejected in section 2).
- A match deadline for Cursor targets (open question). Cursor keeps the 24 h
  rule: a lost Cursor job still holds its target for 24 h; shortening it is an
  open question for a later plan.
- it-7, the local Codex pane reader: DROPPED, not built. It needs a recorded
  live Codex pane rollout, which needs a real model call and explicit operator
  authorization. Until then a local Codex pane stays in the state tier, the
  Codex pane tier paragraph is not written, and REQ-15 is not met.
- Nested delegation (a target that delegates further).
- Promoting gemini, hermes, openclaw and opencode in the state tier.
- Moving transcript reads off the event loop; the unchanged-file skip is the
  only performance change here.
- A quarantine for a corrupt delegation job file (the boot log names it; the
  operator removes it).

## Requirements, acceptance criteria and traceability

EARS wording, one Gherkin scenario each, ISO/IEC 25010:2023 category in brackets.

- **REQ-1** The system shall store the transcript pin that `prepare` returns,
  for every transcript-tier CLI, on the job it creates.
  - Scenario: *Given* a Vibe target with a pinned session, *When* a notify job
    is created and the child's journal records the turn and its `stop`,
    *Then* the job's outcome is `completed`. [Functional correctness]
- **REQ-2** IF a transcript-tier job has no usable pin, THEN the system shall
  give it the outcome `uncertain` with a trace reason.
  - Scenario: *Given* a Vibe job with no `vibe.session`, *When* the tick runs,
    *Then* the outcome is `uncertain` and the reason starts with
    `trace-unavailable-or-changed`. [Reliability]
- **REQ-3** WHEN a confirmed job for a Claude, Vibe or shared Codex target
  (transcript tier; a local Codex pane is state tier until it-7) has not
  matched its turn 5 minutes after `confirmedAt`, the system shall resolve it
  `uncertain` / `turn-not-matched` and deliver the callback; it shall not
  apply this rule to a Cursor target.
  - Scenario: *Given* a watching Claude job whose transcript never shows the
    prompt, *When* 300 s pass, *Then* the outcome is `uncertain`, the reason
    `turn-not-matched`, and the parent receives the callback; *Given* the
    same for a Cursor target, *Then* the job is still `watching`. [Reliability]
- **REQ-4** WHEN an unconfirmed job (`dispatch-uncertain`, or `dispatching`
  with no holder) for a non-Cursor target, state tier included, is 5 minutes
  past its last dispatch attempt (`dispatchedAt`, else `updatedAt`) and
  unmatched, the system shall resolve it `uncertain` / `dispatch-not-confirmed`
  and deliver the callback. A restored `dispatching` state-tier job is the
  exception: it resolves at once, because no reader can confirm it. The watching-unmatched rule of REQ-3 applies to the
  transcript tier only (a state-tier watching job is judged by its state
  observation). Cursor is exempt from both.
  - Scenario: *Given* a job left `dispatch-uncertain`, *When* 300 s pass with
    no match, *Then* its outcome is `uncertain` / `dispatch-not-confirmed`
    and nothing is typed. [Reliability]
- **REQ-5** WHEN a confirmed job of either tier (any target, Cursor included)
  reaches `expiresAt` without an
  outcome, the system shall set `uncertain` / `still-running-at-expiry` and
  deliver the callback.
  - Scenario: *Given* a watching Cursor job 24 h old, *When* the tick runs,
    *Then* the outcome is set and the callback is attempted. [Reliability]
- **REQ-6** IF a `state`, `observe` or `prepare` call does not settle within
  10 s, THEN the system shall skip that job or row for the tick and process
  the others; a create whose `prepare` times out answers 503
  `prepare-timeout`. The timeout is applied inside the `Delegations` and
  `AgentOutbox` constructors (`portTimeoutMs`); `dispatch` and the callback
  `notify` are deliberately not wrapped, because typing is non-idempotent and a
  timeout would not stop the effect. Known limit: a hung job still costs up to
  10 s inside the serial tick.
  - Scenario: *Given* two jobs, the first with a state call that never
    settles, *When* one tick runs, *Then* the second job is processed and the
    next tick starts normally. [Fault tolerance]
- **REQ-7** The system shall retry an untyped callback failure with backoff of
  5 s, 15 s and then 60 s, and shall add an audit event only when state,
  outcome or reason changes.
  - Scenario: *Given* a parent with a busy input line for 10 minutes, *When*
    the callback is retried, *Then* the callback is attempted 12 times in 10
    minutes (5 s, 15 s, then every 60 s); a test asserts between 10 and 13.
    Attempts are updated in place on the last audit entry (no `notifying` event
    is added after `ready`), and the callback lands once the line is free.
    [Resource utilization]
- **REQ-8** The system shall not re-read a Cursor or Vibe transcript that is
  unchanged since its last scan, and shall search for a job's marker at most
  every 60 s after the job's first minute.
  - Scenario: *Given* a watching Cursor job and an unchanged transcript,
    *When* three ticks run, *Then* the file is read once. [Time behaviour]
- **REQ-9** The system shall delete a terminal job and its receipt 30 days
  after the job's last update.
  - Scenario: *Given* a delivered job last updated 30 days and 1 hour ago,
    *When* the prune runs, *Then* its job file and receipt are gone and its
    id is accepted for new work. [Capacity]
- **REQ-10** IF a delegation journal file cannot be loaded, THEN the system
  shall log its file name and error code.
  - Scenario: *Given* one job file with invalid JSON, *When* the server
    starts, *Then* the log line names that file. [Analysability]
- **REQ-11** The system shall treat a session as the same parent or target
  when only its name, or a pane parent's conversation id, has changed.
  - Scenario: *Given* a watching job, *When* the parent is renamed and its
    Claude pane is cleared, *Then* the job is not `stale` and its callback is
    delivered; *Given* the target becomes a different pane, *Then* the job
    is `stale`. [Reliability]
- **REQ-12** The system shall type, on every dispatch attempt, the sender name
  that the expected hash was computed with.
  - Scenario: *Given* a `dispatch-pending` job, *When* the parent is renamed
    and the job is re-dispatched, *Then* the turn is matched. [Functional correctness]
- **REQ-13** WHEN a notify job is created for a target that is not resting,
  the system shall accept it as `dispatch-pending` and type it once the
  target rests. A queued job skips the pin check at create: the
  `delegation-trace` 409 is not raised for it; it surfaces when the target
  rests.
  - Scenario: *Given* a working Claude target, *When* a parent POSTs a notify
    prompt, *Then* the answer is 202 with state `dispatch-pending` and no
    byte is typed; *When* the target becomes `waiting`, *Then* the prompt is
    typed once and the job is `watching`. [Operability]
- **REQ-14** The system shall take the transcript pin and the expected hash
  again immediately before every re-dispatch. A re-pin failure with a decision
  error (stale, unsupported, trace, `codex-*`) ends the job (`stale`, or
  `dispatch-uncertain` with that code); any other re-pin failure keeps the
  prompt, counts an attempt and retries with the usual backoff up to the
  maximum attempts. Nothing is typed in any of these cases.
  - Scenario: *Given* a queued job for a Vibe pane, *When* the pane is cleared
    before the job is typed, *Then* the job watches the new session's
    journal. [Functional correctness]
- **REQ-15** WHERE a local Codex pane has an existing rollout file, the system
  shall decide completion from that rollout. The Codex pane tier paragraph in
  `docs/agent-delegation-workflow.md` is written only when it-7 ships
  (it-7, DROPPED, not built).
  - Scenario: *Given* a Codex pane with a rollout and the recorded fixture,
    *When* `task_complete` follows the matched prompt, *Then* the outcome is
    `completed` with confidence `transcript`. [Functional correctness]
- **REQ-16** The delegation documentation and skill shall describe the
  deadline, the queued busy target, the 30-day horizon and the identity rule
  (four topics).
  - Scenario: *Given* the merged branch, *When* a reader opens
    `docs/agent-delegation-workflow.md`, *Then* each of those four topics has
    a paragraph and `node scripts/sync-ai-rules.mjs --check` passes. [Maintainability]

| REQ | Scenario | Test file and exact test title | Iteration | Grounding (function or constant in `server/src`) |
|---|---|---|---|---|
| 1 | Vibe job completes | `server/test/delegation-pipeline.test.mjs`: "a Vibe target's job keeps the pin that prepare returned and completes from the child's journal"; "a Claude target and a Cursor target complete through the same prepare, create, scan path" | it-1 | `Delegations.create` in `delegations.js`: "`...(prepared.vibe?{vibe:prepared.vibe}:{})`" |
| 2 | no pin is uncertain | `delegation-pipeline.test.mjs`: "a Vibe job with no pinned session ends uncertain with a trace reason instead of watching" | it-1 | `scanVibe` in `delegation-scan.js`: "`if(!v || !v.session)throw fail('delegation-trace-changed',`" |
| 3 | match deadline | `server/test/delegations.test.mjs`: "a watching Claude job unmatched after 5 minutes resolves uncertain turn-not-matched and its callback is sent; at 4 min 59 s it is still watching"; "a Cursor job is not resolved by the match deadline"; "a match found in the same tick as the deadline wins"; "a watching Vibe-target job unmatched 5 minutes after the confirmed dispatch resolves uncertain turn-not-matched and sends the callback"; "a watching shared-Codex-target job (cli codex, no state tier) unmatched 5 minutes resolves uncertain turn-not-matched" | it-2 | `matchDeadline` in `delegation-dispatch.js`: "`d.now()-(j.confirmedAt ?? j.createdAt)>=MATCH_DEADLINE_MS`" |
| 4 | unconfirmed resolves | `delegations.test.mjs`: "a dispatch-uncertain job and a restored dispatching job, unmatched for 5 minutes, resolve dispatch-not-confirmed with a callback; a Cursor one does not"; "a state-tier job left dispatch-uncertain resolves dispatch-not-confirmed 5 minutes after its last dispatch attempt, not at 24 h"; "a state-tier watching job is not resolved by the match deadline"; "a restored dispatching job resolves at once, a restored dispatch-uncertain job waits for expiresAt" | it-2 | `resolveUnconfirmed` and `resolveRestored` in `delegation-dispatch.js`: "`setOutcome(d,j,'uncertain','dispatch-not-confirmed');`" |
| 5 | expiry outcome | `delegations.test.mjs`: "a confirmed transcript-tier job at its 24 h expiry gets still-running-at-expiry and a callback"; "a job with an unscanned answer at its 24 h expiry sends exactly one callback with still-running-at-expiry" | it-2 | `expireJob` in `delegation-dispatch.js`: "`setOutcome(d,j,'uncertain','still-running-at-expiry')`" |
| 6 | hung port | `delegations.test.mjs`: "a state port that never settles skips its job after the timeout and the other jobs in the same tick are processed; the next tick runs normally"; "a hung observe port skips its job for one tick and the other jobs still progress"; "a prepare that does not settle in time fails create with prepare-timeout and holds no slot"; `agent-outbox.test.mjs`: "the outbox tick skips a row whose state call never settles and attempts the next row"; `port-timeout.test.mjs`: "withTimeout rejects with the code when the call never settles, passes results and errors through, clears its timer and swallows a late rejection" | it-3 | `withTimeout` in `port-timeout.js`, applied in the `Delegations` constructor: "`prepare=withTimeout(prepare,portTimeoutMs,'prepare-timeout')`" |
| 7 | callback backoff | `delegations.test.mjs`: "a callback that fails before typing is retried after 5 s, 15 s, then every 60 s, and still lands when the parent frees up"; "20 failed callback attempts add one audit event"; "a parent that is busy for 10 minutes gets between 10 and 13 callback attempts" | it-3 | `Delegations.paste` in `delegations.js`: "`j.callbackRetryAt=this.now()+backoffMs(deliveryOf(j).attempts)`"; `backoffMs` in `delegation-dispatch.js` |
| 8 | cheap ticks | `server/test/delegation-scan-skip.test.mjs`: "an unchanged Cursor transcript is not read again; a changed one is"; "an unchanged Vibe journal is not read again; a changed or rotated one is"; `delegations.test.mjs`: "the marker search runs every 5 s in a job's first minute and every 60 s after" | it-3 | `Delegations.dueFind` with `FIND_EARLY_MS`, `FIND_LATE_MS` in `delegations.js`; the unchanged-file check and `remember` in `delegation-scan.js` |
| 9 | prune | `server/test/delegation-prune.test.mjs`: "a terminal job 30 days after its last update is deleted with its receipt; one a day younger and every non-terminal job stay"; "a pruned id can be used for new work, and the 10000 cap frees up" | it-4 | `pruneJobs` and `JOB_RETENTION_MS` in `delegation-prune.js` |
| 10 | boot log | `delegation-prune.test.mjs`: "a corrupt job file is named, with its error code, in the load error and the boot log line" | it-4 | `journalErrorLine` in `delegation-prune.js`: "`journal unavailable`", called from `index.js` |
| 11 | lenient identity | `server/test/delegation-identity.test.mjs`: "renaming a pane does not change its identity, for a parent or a target"; "a new conversation id does not change a claude, cursor or vibe parent"; "a new conversation id changes a claude target but not a cursor or vibe target"; `delegations.test.mjs`: "renaming the parent or the target does not stale a watching job"; `agent-outbox.test.mjs`: "renaming the parent or the target does not stale a queued prompt; a Claude parent's new conversation id does not either; a different pane still does" | it-5 | `sameIdentity` in `delegation-identity.js`, called by `Delegations.valid` and `AgentOutbox` |
| 12 | stored sender name | `delegation-ports.test.mjs`: "prepare returns the sender name it hashed, and the dispatch text uses the name stored on the job, not the parent's current name"; `delegations.test.mjs`: "create stores the prepared sender name on the job" | it-5 | `dispatchText` in `delegation-ports.js`: "`job.senderName??parentName`" |
| 13 | queued busy target | `delegations.test.mjs`: "a notify create for a working target is queued dispatch-pending with reason delegation-busy and types nothing"; "an incompatible active job, the limits, self-delegation and an unsupported pair still answer 409 even when the target is working"; `delegation-ports.test.mjs`: "prepare returns busy without touching the trace when the target is working; an unsupported pair still throws delegation-unsupported" | it-6 | `makePrepare` in `delegation-ports.js`: "`return {busy:true,`"; the queued job in `Delegations.create` |
| 14 | re-pin | `delegations.test.mjs`: "when the target rests the job is pinned again and typed once"; "a re-dispatch after the Vibe pane was cleared watches the new session"; "a re-dispatch whose prepare throws delegation-stale ends the job stale"; "a re-dispatch whose prepare fails with a transient error keeps the prompt, counts an attempt and retries after a backoff" | it-6 | `redispatch` and `isDecision` in `delegation-dispatch.js` |
| 15 | Codex pane | not built (it-7, DROPPED). `delegation-capabilities.test.mjs`: "the tier of a target: claude, cursor, vibe and shared Codex read transcripts; other promptable panes read state" still holds | it-7 | `TRANSCRIPT_CLIS` in `delegation-capabilities.js`: "`new Set(['claude','cursor','vibe'])`" |
| 16 | docs | manual + parity `--check` | it-8 | `docs/agent-delegation-workflow.md`, section "Dispatch states and callback window" |

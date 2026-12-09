# Review — docs/plans/agent_delegation_stability.plan.md (:check feature/agent-delegation-stability-impl)

Verdict: fail

Two blockers are open: the plan still promises `clear` on Vibe panes (REQ-2, REQ-3, Context, §10), and the skill update REQ-23 requires is not delivered by the branch. Everything else conforms (22 of 25 REQs Match).

Read-only run. The only file written is this review. The plan, code, tests and config were not edited, staged or committed. This replaces the earlier pre-implementation review (revision 11), which had no branch conformance.

Method: one requirements evaluator (spec ↔ code, with test runs) and three independent skeptics (sonnet, default-to-reject, none saw another's output): S1 structure and consistency, S2 assumptions against the code, S3 sequencing and races. A finding is confirmed only when at least two skeptics raise it.

## Confirmed findings (>=2/3)

### C-1 (major, 3/3) The Vibe `clear` gap leaves other plan statements false
- Evidence: `server/src/runner.js:3141-3142` (`CLEAR_UNVERIFIED = new Set(['vibe'])`), `runner.js:3207` (`clearInput` throws `input-line-unreadable` for every Vibe pane), `server/test/input-line-clear.test.mjs:322-326`, `docs/agent-delegation-workflow.md:202`.
- Plan quotes: REQ-2 scenario (l.975) "*And* the same holds for a recorded Vibe composer, the pane class of the incident."; it-2 Vibe gate (l.747) "before merge Context, REQ-2 and the docs are amended to say `clear` does not cover Vibe"; Assumption Z-4 (l.297) "Vibe's composer can be read positively".
- Raised by S1-14, S2-2, S3-1 and S3-2. The docs are amended, the plan is not. Also false or unreachable as written: the §10 manual end-to-end (l.886-891, the R1 scenario is a Vibe pair), the it-2 "unblock the wedge class" wording, and Context.
- Consequence for the pipeline: a vibe→vibe notify at a wedged Vibe pane burns 60 `dispatch-pending` retries and ends `dispatch-uncertain`, and nothing in the API can clear the line. The plan does not say whether it-3 and it-4 proceed when the Vibe gate fails.
- Needed: amend Context, REQ-2, REQ-3, Z-4, the it-2 bullet and §10, and record the decision for it-3/it-4. Or record a Vibe composer and make `clear` work on it.

### C-2 (minor, 2/3) Trace citations have rotted
- Evidence: S1-7 and S2-4. `delegations.js` went from about 400 to 204 lines in it-1, so plan citations such as `delegations.js:294`, `:296-299`, `:317`, `:358`, `:368` no longer point at the cited logic. `sameTarget` is at `delegations.js:59-65`, `create` at `:67-78`, expiry in `delegation-dispatch.js`, the capability enumeration in `delegation-capabilities.js`. `runner.js` has drifted too (`clearPaneInput` 3016, send chain 3163-3167, `lineVerdict` 3036, `unsubmittedInput` 3144, `stateScreen` 3099) and so has `index.js` (prompt-route `requestId` 1406, `sender-mismatch` 1404/1409, `busyLine` 1256).
- The behaviours cited still hold. The traces are no longer navigable.

## Unconfirmed (1/3, FYI)

Raised by one skeptic only. Several are worth a human look, and where the evaluator also noticed the same thing it is noted.
- S2-1 (major, 0.8, reproduced with a script): `composerReading` reads text after the cursor as `empty` (`runner.js:2938-2939`, `2757-2780`, `3070-3085`). A located box with `> hello world` and the cursor at column 2 reads `empty`, so `clearInput` can answer 200 `cleared:false` without writing, or disarm the guard with text still present. The plan (l.434) admits a cursor-left case may not clear but presents the table as positive-evidence.
- S3-3 (major, 0.75): `agent-outbox.js:115` cancels an already-answered row when the lock aborts an attempt, which contradicts decision W-10 ("typed after unlock, on purpose"). No test covers an answered row.
- S3-4 (major, 0.6): a concurrent duplicate POST marks the row `answered` while the first attempt is `sending` (`agent-outbox.js:77-78`). If that attempt then fails untyped, the row ends `failed` and the id is burned for about 25 h.
- S1-1 (major, 0.85): the plan never mentions the 50-lines-per-function limit, and the 300-line gate covers only `delegation*.js`, not `agent-outbox*.js`, `index.js` or `runner.js`.
- S1-2 (major, 0.8): REQ-4 is traced to it-2 but its outbox-parent half needs it-3, and its "shall refuse" text conflicts with its scenario ("attribution, not a control").
- S1-3 (major, 0.8): it-6 edits the generated mirror `.vibe/skills/...` instead of the canonical `.cursor/skills/...`. The evaluator's REQ-23 PARTIAL is the same root: the skill update is gitignored (`.gitignore:28`) and not in the branch diff.
- S1-4 (0.75) and S1-5 (0.7): REQ-16 says "any kind" but it-4 refuses state-tier targets until it-5, and REQ-15's state-tier outcome cannot exist in it-3.
- S1-6 (0.8): the REQ-20 trace names `delegation-scan.test.mjs`, which does not exist (the evaluator confirms), and the REQ-23 quote does not resolve.
- S1-8 (0.8): the traceability table and the REQ-24 and REQ-17 traces disagree on iteration.
- S2-3 (0.85): the plan says `agentInfo().age` is null until the pane sees input, but it is always a number (`runner.js:252-264`). Only `stateObservation` returns null.
- S2-6 (0.5): an outbox row skipped by `loadRows` keeps its file on disk but frees its `requestId` (`agent-outbox-store.js:29-31`). The branch re-review also raised it.
- Minor: S1-9 stale row number (l.439), S1-10 stale revision header and out-of-order changelog, S1-11 §10 coverage index disagrees with the REQ tags, S1-12 REQ-21 broader than its scenario, S1-13 bundled "shall" clauses, S1-15 ambiguous "R1" label, S2-5 `sender-mismatch` covers only `?from=`, S2-7 a failed row-file removal turns an untyped failure into `submitted`, S3-5 the direct-queue POST path is missing from the flows, S3-6 the 5-minute `sending` deadline counts send-chain wait, S3-7 one hung `state()` stalls the outbox tick.

## REQ conformance table

Evaluator verdicts, mapped per skill: PASS to Match, PARTIAL to Partial, FAIL to Missing, NOT_VERIFIABLE to open gap. Summary: 22 Match, 3 Partial, 0 Missing, 0 NOT_VERIFIABLE.

Tests were run by the evaluator from `server/` as `node test/<name>.test.mjs`. All exited 0: delegation-module-size 2/2, input-line-clear, input-line-composer, agent-outbox 36/36, agent-outbox-http, delegation-capabilities 6/6, delegation-delivery 18/18, delegation-ports 11/11, delegation-state-tier 29/29, delegations 53/53, vibe-delegation 11/11, log-once 5/5. The full `npm test` and `npm run verify` were not run.

| REQ | criterion | evaluator | mapped | evidence | test result |
|---|---|---|---|---|---|
| 1 | `busyLine` on detail GET only, no composer text | PASS | Match | input-line-clear: detail route reports code and length, list route never carries it | ok |
| 2 | Audited `clear`, including a recorded Vibe composer | PARTIAL | Partial | `input-line-clear.test.mjs:324` asserts `clearSupported('vibe') === false`; plan still requires Vibe (l.747, 970-975) | ok (Vibe clause unmet) |
| 3 | Positive reading; 409 unreadable / not-cleared / pane-view | PARTIAL | Partial | composer table and clear tests ok; recorded Vibe composer cases absent | ok (Vibe cases absent) |
| 4 | Route refuses non-parent callers; attribution audited | PASS | Match | `index.js:1264-1272`; input-line-clear 403/200 cases | ok |
| 5 | `clear` serialises on the send chain | PASS | Match | input-line-clear: clear writes after the delivery's final Enter | ok |
| 6 | Journal before first attempt | PASS | Match | agent-outbox.test | 36/36 |
| 7 | Allowlisted untyped failure queues; others remove or `failed` | PASS | Match | agent-outbox.test, agent-outbox-http.test | ok |
| 8 | Retry skips locked/non-resting, backs off, marks stale | PASS | Match | agent-outbox.test | ok |
| 9 | typed/sending rows read `submitted`; lock abort cancels | PASS | Match | agent-outbox.test; `docs/privacy-lock.md` | ok |
| 10 | Idempotent by `requestId`, shared id namespace | PASS | Match | agent-outbox.test, delegations.test | ok |
| 11 | uuid-only `requestId` incl. header | PASS | Match | `index.js:1406-1407` | ok |
| 12 | Caps 100/10000, 1 h expiry, 24 h prune | PASS | Match | agent-outbox.test | ok |
| 13 | Read and cancel by parent; 5 min `sending` timeout | PASS | Match | agent-outbox.test, agent-outbox-http.test | ok |
| 14 | Mutating calls audited, GETs not | PASS | Match | agent-outbox-http.test | ok |
| 15 | Notify `dispatch-pending` retry; never replay a restored `dispatching` | PASS | Match | delegations.test incl. `lost ack`; delegation-ports.test | 53/53, 11/11 |
| 16 | Capability matrix | PASS | Match | delegation-capabilities.test | 6/6 |
| 17 | Receipt by link-commit; hung paste isolated | PASS | Match | delegation-delivery.test | 18/18 |
| 18 | `notification-uncertain` never re-pasted | PASS | Match | delegation-delivery.test | ok |
| 19 | Delegation modules under 300 lines, enforced | PASS | Match | delegation-module-size.test; largest `delegation-scan.js` 226 lines | 2/2 |
| 20 | State-tier completion rule | PASS | Match | delegation-state-tier.test (decider and edge outcomes) | 29/29 |
| 21 | Confidence tier on every outcome | PASS | Match | delegation-state-tier | ok |
| 22 | Transcript-tier matching unchanged | PASS | Match | vibe-delegation.test | 11/11 |
| 23 | Docs and skill describe the matrix, outbox, input-line, tiers, trust wording | PARTIAL | Partial | docs/agent-delegation-workflow.md covers all of it; the skill `.vibe/skills/agent-manager-delegation/SKILL.md` is gitignored (`.gitignore:28`) and not in the branch diff; `sync-ai-rules --check` reports no drift | n/a |
| 24 | 24 h callback window, `callback-undelivered` | PASS | Match | delegation-state-tier | ok |
| 25 | Outbox boots independently, 503 `outbox-unavailable` | PASS | Match | agent-outbox-http.test | ok |

Extra (in the diff, specified by no REQ): `server/src/log-once.js` and its test (fix commit 1c292b7); `runner.js` `stop()` SIGKILL escalation and its tests; the `traces.js` fresh-throttle change; the whole `web/` ESLint change (about 40 files); root `package.json`, `scripts/verify.mjs` and its test; two unrelated plan files; `docs/release_guides/*`; small edits to unrelated server tests; `delegation-ports.js` and `agent-outbox-tick.js` as new modules.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, derived only from the plan text. This feature has no UI. What the operator and agents see is JSON and terminal text.

1. Agent detail response (REQ-1). A wedged pane shows `busyLine: { code: "input-line-busy", length: <n> }` and never the unsent text. A clear line shows no `busyLine`. The list response never carries it.
2. Clear call (REQ-2 to REQ-5). The operator or the parent of an active delegation or busy-line queued prompt sends `action: "clear"` to the target's input-line route. Success is 200 with `cleared`. Refusals are 400 (wrong action), 403 (not an allowed caller), and 409 `input-line-unreadable`, `input-line-not-cleared` or `input-not-ready`. On a Vibe pane the answer is always 409 `input-line-unreadable` (see C-1).
3. Prompt with a `requestId` (REQ-6 to REQ-13). The caller gets 200 with a delivery state (`delivered`, `pending`, or `failed`) and can poll the row. Reusing the id returns the same row for about 25 h. A busy line makes the row `pending` with reason `input-line-busy`, which the tick retries.
4. Notify callback text (REQ-20, REQ-21). A state-tier completion says it was inferred from the pane state, with a confidence tier. A transcript-tier completion carries the transcript confidence.

## Assumptions · Open questions · Blockers

Assumptions:
- Assumption: the three unconfirmed S3 findings (S3-3, S3-4, S2-1) describe real current behaviour. They were read or reproduced by one skeptic and are not quorum-confirmed.
- Assumption: the evaluator's test runs reflect the branch HEAD. It ran on the working tree after the fix commit 1c292b7.

Open questions:
- Do it-3 and it-4 proceed when the Vibe gate fails, given that a vibe→vibe pair has no remediation until `clear` works there?
- Should an answered outbox row survive a lock abort, as W-10 says, or be cancelled, as the code does (S3-3)?
- Is the gitignored skill file (REQ-23) accepted as local-only, or must it move into the canonical `.cursor/skills` source?

Blockers:
1. C-1 / REQ-2 / REQ-3: amend Context, REQ-2, REQ-3, Z-4, the it-2 bullet and §10 for Vibe, or deliver a recorded Vibe composer and a working Vibe `clear`.
2. REQ-23: put the skill update into a tracked source (the canonical `.cursor/skills`, then regenerate), or have a human accept it as local-only.

Note: draft requiring expert validation. The plan is consumable by `am-feature-impl` only after a human approves this review.

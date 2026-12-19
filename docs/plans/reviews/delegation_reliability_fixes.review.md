# Review — docs/plans/delegation_reliability_fixes.plan.md (:check, branch feature/delegation-reliability-fixes, run 3 on HEAD 0d7d079)

Verdict: pass (one accepted gap: REQ-15 / it-7, dropped by the operator)

Reason: no Blocker, Critical, Important or Major finding is confirmed at 2-of-3. One Minor finding (F22) is confirmed. REQ-15 is Missing (accepted): the operator dropped it-7 on 2026-12-19 because there is no Codex account to record the fixture, and the plan marks it `cancelled` and says so in sections 2 and 11. It is not a defect. This review did not run the full `node scripts/verify.mjs`.

Method: structural lint, consistency and falsification by three independent sonnet skeptics (default-to-reject, no shared output; one each on plan lint, code falsification, tests and docs); spec to code by `review-suite:requirements-evaluator`; validation aids from the plan text only. Quorum 2-of-3, clustered by topic. Suites run one at a time from `server/`: delegations (99 pass, 0 fail), delegation-pipeline, delegation-ports, delegation-prune, delegation-scan-skip, delegation-identity, port-timeout, agent-outbox, delegation-delivery, delegation-state-tier, vibe-delegation: all exit 0. `node scripts/sync-ai-rules.mjs --check` passes.

## Previous findings: status

| Prev | Status | Evidence |
|---|---|---|
| F1 ports unwrapped | fixed | `delegations.js` wraps state, observe, prepare; 503 `prepare-timeout`; `agent-outbox.js`; dispatch and notify unwrapped on purpose |
| F2 state-tier unconfirmed | fixed | `delegation-dispatch.js` `matchDeadline`; state-tier tests pass |
| F3 REQ-16 / it-7 dangling | fixed | REQ-16 lists four topics; it-7 is `cancelled` and annotated in s4, s6, s9, s10, s11 |
| F4 Codex term, deadline tests | fixed | Vibe and shared-Codex deadline tests pass |
| F5 Vibe 5-minute evidence | accepted limit | plan s2 assumption, release guide, post-deploy Vibe check |
| F6 queued-job failure modes | fixed | `repinFailed`; 13 tests of 9f77403 assert real behavior (skeptic 3) |
| F7 traceability test files | fixed | every title in the table exists in the cited file (skeptic 1 and 3) |
| F8 REQ-7 13 vs 12 | mostly fixed | titled test asserts `>=10 && <=13` (`delegations.test.mjs:967`); a weaker duplicate (`:679`, `<=13` only) remains (Minor, 1/3) |
| F9 clock divergence | fixed | `dispatchedAt ?? updatedAt` in plan and code |
| F10 signature drift | fixed | `sameIdentity`, `portTimeoutMs` match |
| F11 scan-skip signature | accepted limit | plan s2 |
| F12 audit `notifying` | fixed (documented) | plan s2 "Audit ring" |
| F13 hung-port serial cost | accepted limit | plan s2, F5 flow, REQ-6 |
| F14 Cursor 24 h block | accepted limit | plan s2, s11 |
| F15 it-8 status / ADR / artifacts | fixed | it-8 `in_progress`, "No ADR is planned", mandated artifacts present |
| F16 traceability grounding stale | fixed for the table | grounding column resolves by symbol and quote; stale `file:line` remain in s1/s6 (Unconfirmed U1) |
| F17 loose 13 bound | mostly fixed | see F8 |
| F18 untimed lookups | fixed in code (9057f08) | `Delegations.bounded` wraps locate, findTurn, cursorChat, vibeChat; tests fail without it; plan description gap is F22 |
| F19 release-guide TODO stale | fixed | line 166 now states the actual position (peer review produced no result; human review still required) |
| F20 plan state hygiene | partly open | s2 "Extra scope" row still says it-7 is "in this plan" without a DROPPED note; draft header (Unconfirmed U1) |
| F21 shared-Codex rename hash | accepted limit | plan s2 |

Earlier unconfirmed items: flaky marker-search test not reproduced (delegations 99/99; the test uses fake time, exact counts); restored state-tier `dispatching` timing now consistent across plan s2, REQ-4 and docs.

## Confirmed findings (>=2/3)

| id | severity | votes | evidence | summary |
|---|---|---|---|---|
| F22 bounded-lookups-underspecified | Minor | 3/3 (different angles) | `server/src/delegations.js:68,129,134,143` `bounded()`; plan REQ-6, s2 "Port timeout", s4 Ports, F5 name only state, observe, prepare; s5 "New reasons" omits the `port-timeout` code; `docs/agent-delegation-workflow.md:176-177` and release guide line 17 say only "state, observe or prepare" | The F18 fix is described by one sentence in the s2 review notes only. REQ-6, flow F5, s5, the traceability row and both docs do not cover the bounded lookups or the `port-timeout` code. Related: `locate` and `cursorChat` have no `dueFind` gate, so a never-settling port gets a new abandoned call each tick, bounded by job count; `vibeChat` is wrapped but only `cursorChat` is hung in a test. The 10 s per hung lookup adds to the accepted F13 serial cost (about 20-30 s per tick for a job hanging on several lookups). No wrong outcome results: a timeout makes the lookup null, never sets an outcome, and the late rejection is swallowed. |

## Unconfirmed (1/3, FYI)

- U1 (skeptic 1, Minor): stale `file:line` citations in plan s1/s4/s6 (for example `redispatch` is at `delegation-dispatch.js:130`, not `:116-124`; `delegations.js` is 211 lines, not 209); iteration-list test titles in s9 are paraphrases of the real titles (the table titles are exact); the plan header still says draft; the s2 "Extra scope" row lacks a DROPPED note for it-7; REQ-8 has one scenario for two clauses.
- U2 (skeptic 3, Minor): release guide line 18 says a re-pin that "exhausts its attempts" ends the job at once with the error code as reason; the test asserts reason `prepare-failed` after the 60-attempt cap (retry with backoff, not at once). `docs/agent-delegation-workflow.md:84-96` is accurate.
- U3 (skeptic 3, Info): the embedded skill text in `server/src/index.js` (~2645-2657) omits the 5-minute rule for `dispatch-uncertain` and the restored state-tier job; REQ-16's four topics are present.
- U4 (skeptic 2, Minor): journals written before the deploy resolve on the first tick if older than 5 minutes (`confirmedAt ?? createdAt`, `dispatchedAt ?? updatedAt`); the release guide should say so.
- U5 (skeptic 2, Minor): `repinFailed` sends any 409 and every `codex-*` code to `resolveUnconfirmed`, except `delegation-stale`; the plan lists stale, unsupported, trace and `codex-*`. Only differs when prepare and identity disagree.
- U6 (skeptic 2, Minor): a busy target is not counted as a re-pin attempt, so a target that stays busy waits to the 24 h expiry (matches the plan, which names it as an open question).

Severity calibration (quorum): F22 Minor/Minor/Minor (skeptic 1 rated Major for the doc gap; calibrated Minor because the plan names F18 as fixed and the code is bounded).

## REQ conformance table

Evaluator: `review-suite:requirements-evaluator`, branch vs origin/main. Result: 15 PASS, 1 FAIL (REQ-15, accepted). Skeptic 3 and the evaluator both ran the mapped suites.

| REQ | Criterion | Evaluator verdict | Mapped | Evidence | Test result |
|---|---|---|---|---|---|
| REQ-1 | Store the pin `prepare` returns | PASS | Match | `server/src/delegations.js` `create` | delegation-pipeline pass |
| REQ-2 | No pin gives `uncertain` with a trace reason | PASS | Match | `delegation-scan.js` `scanVibe` | delegation-pipeline pass |
| REQ-3 | 5-minute match deadline, Cursor exempt | PASS | Match | `delegation-dispatch.js` `matchDeadline` | delegations pass |
| REQ-4 | Unconfirmed jobs resolve `dispatch-not-confirmed` | PASS | Match | `matchDeadline`, `resolveRestored`; `observeStateTier` | delegations, delegation-state-tier pass |
| REQ-5 | Expiry gives `still-running-at-expiry` plus callback | PASS | Match | `expireJob` | delegations pass |
| REQ-6 | 10 s timeout on state, observe, prepare | PASS | Match (bounded lookups are Extra, see F22) | `port-timeout.js`, `delegations.js`, `agent-outbox.js` | delegations, agent-outbox, port-timeout pass |
| REQ-7 | Callback backoff; audit only on change | PASS | Match | `delegations.js` `callbackRetryAt`, `delegation-delivery.js` | delegations, delegation-delivery pass |
| REQ-8 | Skip unchanged transcripts; marker search 60 s | PASS | Match | `delegation-scan.js`, `Delegations.dueFind` | delegation-scan-skip, delegations pass |
| REQ-9 | Prune after 30 days | PASS | Match | `delegation-prune.js` `pruneJobs` | delegation-prune pass |
| REQ-10 | Corrupt journal file named | PASS | Match | `journalErrorLine`, `startupErrorLine` (`index.js:580`) | delegation-prune pass |
| REQ-11 | Lenient identity | PASS | Match | `delegation-identity.js` | delegation-identity, delegations, agent-outbox pass |
| REQ-12 | Type the stored sender name | PASS | Match (shared Codex rename is accepted limit F21) | `delegation-ports.js` `dispatchText` | delegation-ports, delegations pass |
| REQ-13 | Busy target queued, 202 | PASS | Match | `makePrepare` busy result, queued `create` | delegations, delegation-ports pass |
| REQ-14 | Re-pin before every re-dispatch | PASS | Match | `repin`, `repinFailed`, `isDecision` | delegations pass |
| REQ-15 | Local Codex pane reader | FAIL | Missing (accepted: it-7 dropped by the operator, no Codex account) | `delegation-capabilities.js:8` unchanged; plan frontmatter, s2, s11 | no fixture |
| REQ-16 | Docs describe four topics | PASS | Match | `docs/agent-delegation-workflow.md` (deadline, queue, 30 days, identity); embedded skill in `index.js` | `sync-ai-rules --check` pass |

Extra (in the diff, specified by no REQ): bounded lookups with the `port-timeout` code (F18, 9057f08); logging of late port rejections and re-pin failures; `startupErrorLine` for any startup failure; `repin` copies `cli` and `tier` and replaces `vibe` on re-dispatch; `NOT_MATCHED` callback line; hourly prune cadence; help-text rewrite in `index.js`; release guide and README entry.

Open gaps (not Match): REQ-15 Missing (accepted). No NOT_VERIFIABLE.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aids derived only from the plan text; not a committed design.

1. Parent view of a queued job (REQ-13): POST answers 202 with `delegation.state: "dispatch-pending"`, `reason: "delegation-busy"`; later `GET /api/delegations/:id` shows `watching` once typed.
2. Callback text for an unmatched turn (REQ-3): one extra line saying the child's transcript never showed the prompt; outcome `uncertain`.
3. Job lifetime: create, confirmed dispatch, 5-minute match deadline, callback; Cursor keeps 24 h; terminal plus 30 days is deleted, `GET` answers 404 and the `requestId` is reusable.
4. After a parent `/clear` (REQ-11) the callback lands in a conversation with no memory of the delegation; stakeholder to confirm this is useful.
5. Boot log for a corrupt journal file: file name and error code only.

## Assumptions · Open questions · Blockers

Assumptions (plan): Claude and Vibe write the user record at submit time (Vibe sample is 4 jobs; outcome write-once); a callback pasted after a parent `/clear` is useful; a queued job for a needs-input target waits like one for a working target; pre-change jobs use `createdAt` (see U4).

Open questions: shorter wait limit than 24 h for a queued job; a longer match deadline for Cursor (F14); roadmap and GitLab work items not checked (the plan states none exist).

Blockers: none. Known, accepted gap: REQ-15 / it-7. Suggested Minor plan fixes before human approval: describe the bounded lookups in REQ-6, F5, s5 and both docs (F22); refresh stale citations and the it-7 note in the s2 "Extra scope" row (U1); fix release guide line 18 (U2); note the upgrade behavior for old journals (U4). A human code review is still required before merge.

Note: draft requiring expert validation.

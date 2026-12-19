# Review — docs/plans/delegation_reliability_fixes.plan.md (:check, branch feature/delegation-reliability-fixes, re-run on HEAD e7eb2af)

Verdict: pass (with one known gap: it-7 / REQ-15 BLOCKED, not built)

Reason: no Critical, Important or Major finding is confirmed at 2-of-3. The previous Major findings (F2, F3, F5) and Important findings (F1, F4, F6) are fixed or accepted limits. The remaining confirmed findings are Minor plan-hygiene items. REQ-15 is Missing by design: it needs an operator-authorized live Codex run, and the plan says so (section 2, section 11, frontmatter it-7). The caller reports the full `node scripts/verify.mjs` passed on e7eb2af; this review did not re-run it.

Method: A1-A6 structural lint, consistency and falsification by three independent skeptic subagents (sonnet, default-to-reject, no shared output); A4 spec-to-code by `review-suite:requirements-evaluator`; B validation aids derived from the plan text only. Quorum 2-of-3 by topic (the skeptics report different ids, so findings are clustered by topic). Suites run (from `server/`, `node test/<name>.test.mjs`): delegations 84, delegation-pipeline 3, delegation-ports 14, delegation-prune 5, delegation-scan-skip 4, delegation-identity 7, port-timeout 1, agent-outbox 43, delegation-delivery 18, delegation-state-tier 29, delegation-module-size 2, vibe-delegation 11, delegation-capabilities 6: all fail 0 (one skeptic saw a flaky run, see Unconfirmed). `node scripts/sync-ai-rules.mjs --check` passes.

## Previous findings: status

| Prev | Status | Evidence |
|---|---|---|
| F1 prepare/dispatch ports unwrapped | fixed (limit: dispatch/notify unwrapped on purpose; locate/findTurn untimed, see F18) | `server/src/delegations.js:29,34` wraps state, observe, prepare with `portTimeoutMs`; `delegations.js:~85` maps to 503 `prepare-timeout`; `agent-outbox.js:24`; tests delegations "a prepare that does not settle..." |
| F2 state-tier unconfirmed | fixed | `server/src/delegation-dispatch.js:62-66`; tests `server/test/delegations.test.mjs:801,811` |
| F3 REQ-16 Codex topic / it-7 dangling | fixed | REQ-16 now lists four topics; plan s4, s10, s11 and REQ-15 mark it-7 BLOCKED; `docs/agent-delegation-workflow.md:67,93,154,171` |
| F4 Codex term, missing deadline tests | fixed | plan s2 "shared Codex"; tests `delegations.test.mjs:816,823` (Vibe, shared Codex) |
| F5 Vibe 5-minute evidence | accepted limit | plan s2 assumption and `docs/release_guides/delegation-reliability-fixes.md:23` record 4 Vibe samples (0.5-2.7 s), write-once outcome, post-deploy Vibe check |
| F6 queued-job failure modes | fixed | `delegation-dispatch.js:121-154` `repinFailed` (decision error ends job, transient retries, cap 60); tests `delegations.test.mjs:849,857,864`; trace-409 skip documented in REQ-13 |
| F7 traceability test files | fixed for file names; new drift of quotes (F16) | table names `delegation-scan-skip`, `delegation-prune`; all named files exist |
| F8 REQ-7 13 vs 12 | still open (Minor, F17) | REQ-7 says "at most 13 ... gives 12"; test `delegations.test.mjs:679` asserts `<=13` only |
| F9 clock divergence | fixed | `delegation-dispatch.js:62-67` `(dispatchedAt ?? updatedAt)`; `dispatchedAt` in plan s2, s5, F3 |
| F10 signature drift | fixed | `server/src/delegation-identity.js:11` `sameIdentity(role,stored,now,cliHint)` matches plan; `portTimeoutMs` in s2/s4/REQ-6 |
| F11 scan-skip weak signature | accepted limit | plan s2; `delegation-scan.js` compares dev, ino, size, mtimeMs |
| F12 audit `notifying` hidden | fixed (documented) | `server/src/delegation-delivery.js:40-45`; plan s2 "Audit ring" |
| F13 hung-port serial cost | accepted limit | plan s2, F5 flow, REQ-6 "Known limit" |
| F14 Cursor 24 h block | accepted limit | plan s2, s11, it-2 todo; open question for a later plan |
| F15 it-8 status / ADR / mandated artifacts | partly fixed | it-8 is `in_progress` and says "No ADR is planned"; release guide TODO is stale (F19) |

## Confirmed findings (>=2/3)

| id | severity | votes | evidence | summary |
|---|---|---|---|---|
| F16 traceability-grounding-stale | Minor | 2/3 (and a third skeptic noted the same on line numbers) | plan traceability rows 1,2,3,4,5,6,7,8,9,10,12,13,14,16: quotes such as `delegations.js:85` "cursor:prepared.cursor,evidence:{}", `delegation-dispatch.js:51` "if(!j.evidence.outcome && stateTier(j))", `delegations.js:13` "const FIND_MS=5000;", `index.js:579`, `index.js:573` no longer exist or moved (now `delegations.js:106,158`, `delegation-prune.js:24-45`, `delegation-ports.js:~46`); only rows 11 and 15 resolve. Section 1 and section 6 flows carry the same stale line numbers. | The grounding column quotes the pre-fix code, so the "direct quote" traceability gate does not resolve on HEAD. Test file names do resolve. Also about 14 quoted test titles differ from the real titles (for example `delegation-pipeline.test.mjs:71` "...from the child's journal"). |
| F17 req7-13-vs-12 (reopens F8) | Minor | 2/3 | plan REQ-7 "at most 13 attempts ... (gives 12)"; `server/test/delegations.test.mjs:679` `<=13` | Loose bound that a zero-attempt implementation also passes; REQ-7 bundles backoff and audit rule. Real behavior covered at `:654`, `:666`. |
| F18 residual-untimed-awaits | Minor | 2/3 | `server/src/delegations.js:~131-141` `locate`/`findTurn`/`scan` awaited in the serial tick with no timeout; `server/src/delegation-ports.js` dispatch/notify raw | The plan's "no single stuck call stops the others" holds for state, observe and prepare only. Skeptics disagree whether a hang there freezes the tick (one says wrapped in try/catch, which does not bound a never-settling promise). |
| F19 release-guide-todo-stale | Minor | 2/3 | `docs/release_guides/delegation-reliability-fixes.md:172` "TODO(operator): the pre-push `:check` ... not completed (the delegated review timed out)" | A review document exists and two check rounds have run; the TODO text is stale. After-deploy check 4 ("for example a stopped Claude target, if the API accepts it") is not copy-pasteable. The human-review-before-merge item stays valid. |
| F20 plan-state-hygiene | Minor | 2/3 | frontmatter it-7/it-8 `content` has status prose glued in ("... BLOCKED: not built; ...", "... Open: code review ..."); plan s4 "`delegations.js` has 168 counted lines" (now 177 by the size gate, 209 lines in file); s4 tree omits `delegation-delivery.js`; plan header still says draft | Stale or glued status text; no behavior impact. |
| F21 shared-codex-rename-hash (was unconfirmed 1/3 before) | Minor | 3/3 (severity: two Minor, one Major; calibrated Minor) | `server/src/delegation-ports.js:64` `dispatchText` returns the bare payload for a shared target; `server/src/codex-input.js:235-237` rebuilds `[message from <current name>:]` at send time; hash from prepare-time name (`delegation-ports.js:~34-46`); `server/test/delegation-ports.test.mjs:112` locks the bare payload | Plan REQ-12/F9 promise "the name prepare hashed", true for pane targets only. A rename between re-pin and typing of a shared Codex target ends a false `turn-not-matched` after 5 minutes. Window is milliseconds since re-pin precedes typing; no test covers it. Delta: Major (spec promise broken for shared Codex) vs Minor (window). |

Severity calibration (quorum): F21 Minor/Minor/Major -> Minor.

## Unconfirmed (1/3, FYI)

- req4-state-tier-dispatching-immediate (Minor 0.8): `delegation-dispatch.js:72-73` resolves a restored state-tier `dispatching` job at once, but plan s2, REQ-4 and `docs/agent-delegation-workflow.md:157-160` say it resolves 5 minutes after `dispatchedAt`. Test title `delegations.test.mjs:443` "a restored dispatch-uncertain job waits for expiresAt" is stale against the new rule (`delegation-state-tier.test.mjs:180` has the same wording). Worth fixing in the plan and docs.
- req5-vs-s2-contradiction (Minor 0.8): REQ-5 and F4 say "either tier, Cursor included"; s2 "Expiry with no outcome" still says "transcript-tier"; code `delegation-dispatch.js:52` condition is `state==='watching'`; frontmatter it-2 todo says "except for a Cursor job", but Cursor gets the callback at 24 h.
- req12-no-e2e-test (Important 0.7, one skeptic): the plan title "after a rename, a re-dispatch types the name that was hashed" does not exist verbatim in `server/test/`; the evaluator reports the rename tests pass under other titles (`delegations.test.mjs:727,745`, `delegation-ports.test.mjs:103`).
- flaky-marker-search-test (Minor 0.8): `server/test/delegations.test.mjs:695` `assert.equal(found,4,...)` failed with 5 !== 4 in 2 of 13 runs, other runs 84/84. Could fail the verify gate at random; cause not traced.
- state-tier-uncertain-final-at-5min (Minor 0.5): a state-tier job whose dispatch threw after possibly typing now gets a final write-once `uncertain` at 5 minutes (before: 24 h); callback text and release guide should say so.
- repin-retry-heavy-prepare-pileup (Minor 0.4): a timed-out `prepare` is abandoned, not cancelled; retries can pile up, a permanently slow prepare blocks the target about 1 hour (60 attempts).
- repin-decision-class-wider-than-plan (Minor 0.5): `delegation-dispatch.js:142` treats any 409 as a decision error; plan lists only stale, unsupported, trace, `codex-*`.
- vibe-job-count-17-vs-18 (Minor 0.7): plan s2/it-2 and release guide line 23 say 4 timed + "other 14" = 18 while stating 17 Vibe jobs.
- iso25010-mixed-granularity (Minor 0.6), cursor-unconfirmed-exempt-rationale (Minor 0.5; same family as accepted F14), no-adr (Minor 0.5; the plan states none is planned).

## REQ conformance table

Evaluator: `review-suite:requirements-evaluator`, branch vs origin/main. Result: 14 PASS, 1 FAIL (REQ-15, known), 1 PARTIAL (REQ-16, manual part).

| REQ | Criterion | Evaluator verdict | Mapped | Evidence | Test result |
|---|---|---|---|---|---|
| REQ-1 | Store the pin `prepare` returns | PASS | Match | `server/src/delegations.js:85` | delegation-pipeline pass |
| REQ-2 | No usable pin -> `uncertain` with trace reason | PASS | Match | `server/src/delegation-scan.js` scanVibe | delegation-pipeline pass |
| REQ-3 | 5 min after `confirmedAt` -> `turn-not-matched` + callback; not Cursor | PASS | Match | `server/src/delegation-dispatch.js:62-65` | delegations: Claude, Vibe, shared Codex, 4:59, Cursor, same-tick: pass |
| REQ-4 | Unconfirmed unmatched non-Cursor job -> `dispatch-not-confirmed` | PASS (was Partial; fixed in 6a9a570) | Match (wording gap, see unconfirmed) | `delegation-dispatch.js:38-42,62-66` | `delegations.test.mjs:801,811` pass |
| REQ-5 | Confirmed job at `expiresAt` -> `still-running-at-expiry` + callback | PASS | Match | `delegation-dispatch.js:51-53` | delegations expiry test pass |
| REQ-6 | state/observe/prepare timeout 10 s, skip job | PASS (was Partial; fixed in ef08ae3) | Match | `delegations.js:29,34,~85`, `agent-outbox.js:24`, `server/src/port-timeout.js` | delegations, agent-outbox, port-timeout pass |
| REQ-7 | Callback backoff; audit only on change | PASS | Match (F17 loose bound) | `delegations.js:43`, `delegation-delivery.js:41-45` | delegations, delegation-delivery pass |
| REQ-8 | No re-read of unchanged transcript; marker search 60 s | PASS | Match | `delegation-scan.js`, `delegations.js:17` | delegation-scan-skip 4 pass |
| REQ-9 | Prune 30 days | PASS | Match | `server/src/delegation-prune.js`, `delegations.js:108` | delegation-prune 5 pass |
| REQ-10 | Corrupt journal file named | PASS | Match | `delegations.js:38-39`, `delegation-prune.js:24-45` | delegation-prune pass |
| REQ-11 | Lenient identity | PASS | Match | `server/src/delegation-identity.js` | delegation-identity 7 pass |
| REQ-12 | Type the hashed sender name | PASS | Match for pane targets; shared Codex gap (F21) | `delegation-ports.js:64` | delegations/ports rename tests pass |
| REQ-13 | Busy target queued as `dispatch-pending` | PASS | Match | `delegation-dispatch.js:114` | delegations, delegation-ports pass |
| REQ-14 | Re-pin before every re-dispatch | PASS (was Partial; fixed in ef08ae3) | Match | `delegation-dispatch.js:129-165` | delegations re-pin tests pass |
| REQ-15 | Local Codex pane reader | FAIL | Missing (known gap, BLOCKED, not a surprise) | `delegation-capabilities.js:8` still `['claude','cursor','vibe']`; plan frontmatter it-7, s2, s11 | no fixture; needs operator-authorized live Codex run |
| REQ-16 | Docs describe four topics | PARTIAL (manual part not opened by evaluator) | Partial -> topics located: deadline `:154`, queue `:93,:186,:224`, retention `:171`, identity `:67` of `docs/agent-delegation-workflow.md`; embedded skill `server/src/index.js:2644-2656` (skeptic-confirmed) | `sync-ai-rules --check` pass | effectively Match |

Extra (in the diff, specified by no REQ): hourly prune cadence and 10000-job cap freeing (`delegation-prune.js`, `delegations.js:74`); `turn-not-matched` callback line (`delegation-delivery.js:67`); help-text rewrite in `index.js` ~2645-2651; release guide and README entry; review document.

Open gaps (not Match): REQ-15 Missing (known, BLOCKED). No NOT_VERIFIABLE.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aids, derived only from the plan text; not a committed design.

1. Parent view of a queued job (REQ-13): POST returns 202 with `delegation.state: "dispatch-pending"`, `reason: "delegation-busy"`; later `GET /api/delegations/:id` shows `watching` once typed. A second prompt to the same busy target is still refused (queue depth one).
2. Callback text for an unmatched turn (REQ-3): one extra line telling the parent the child's transcript never showed the prompt, outcome `uncertain`. Wording to be confirmed (the code adds a `NOT_MATCHED` line).
3. Job lifetime timeline: create -> confirmed dispatch -> 5 min match deadline -> callback; Cursor: 24 h; terminal + 30 days -> deleted -> `GET` answers 404 and the `requestId` is reusable.
4. After a parent `/clear` (REQ-11) the callback lands in a conversation with no memory of the delegation. Stakeholder to confirm this is useful.
5. Boot log line for a corrupt journal file: names file and error code only.

## Assumptions · Open questions · Blockers

Assumptions (plan, still open): Claude and Vibe write the user record at submit time (Vibe sample is 4 jobs; outcome write-once); a callback pasted after a parent `/clear` is useful; a job queued for a needs-input target waits like one for a working target; pre-change jobs use `createdAt`.

Open questions: shorter wait limit than 24 h for a queued job; a longer match deadline for Cursor instead of none (F14); roadmap and GitLab work items not checked (the plan states none exist).

Blockers: none new. Known gap: it-7 / REQ-15 BLOCKED (needs a recorded live Codex rollout and explicit operator authorization). Suggested plan fixes before human approval (all Minor): refresh the traceability quotes (F16), align REQ-4/s2/docs on restored `dispatching` state-tier timing and REQ-5/s2 on "either tier", fix the release-guide TODO (F19), and decide whether the shared-Codex name path (F21) and the flaky marker-search test need a fix.

Note: draft requiring expert validation.

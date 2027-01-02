# Review — docs/plans/agent_lifecycle_hardening.plan.md (:check)

Verdict: fail

Reason: no REQ is violated outright and no Blocker or Critical finding is confirmed, but one Important finding is (R1, idle stop never stops a Codex pane from the npm install, against REQ-9), several REQs are only partly met, and the live checks with real CLIs were not run. R1 fails safe and is named in the release guide; an operator may accept it as a documented limit.

Checked: branch `feature/agent-lifecycle-hardening` at `c669f85`, base `origin/main`. The plan was validated before the build (earlier review below), so this round is A4, spec to code; A1 to A3 were not repeated. Method: one independent requirements evaluator, three independent sonnet skeptics (default-to-reject, no shared output), and the main checker's own reading and probes. Paths are under `server/src/` unless they start with another folder.

Test results: 24 server suites run on `c669f85` by the checker, one at a time, all exit 0 (delegations, delegation-journal, -spawn, -ports, -delivery, -state-tier, -scan-skip, -module-size, -target-gone-http, -late-pin-http, stop-escalation, delete-cleanup, history-store, agent-retire, agent-archive-http, idle-stop, idle-stop-http, launch-failure, spawn-callback-http, codex-input, api-errors, resume-decision, audit-instructions, api-boundary). Web suites and the rest of the full verify come from the log of `b27b054` (only small changes since): 2 of 349 failed, trace-images and removed-gemini-cli, known on main too.

Not applicable: roadmap file, GitLab work items, database.

REQ-2 and REQ-9 (partial in an earlier evaluation): the gaps that `3b3e7c4` and `5192e1e` were written for are closed and tested. Both stay PARTIAL for other reasons.

## Confirmed findings (>=2/3, or 1/3 and verified by the main checker where stated)

### Blocker, Critical

None.

### Important

- **R1 Codex from the npm install is never stopped for idleness** (3/3; severity Important 2, Minor 1). REQ-9. Evidence: `idle-stop.js:32` (`isCliProcess` needs a `bash` or `sh -lc` root), `runner.js:1441-1447` ("the npm launcher replaces the pane root and starts Codex's native binary as its direct child"), `Dockerfile:78-82` (Codex is installed with `npm install -g`). The native child counts as another process. Quote (REQ-9): "its launch's processes are only its root, the CLI and helpers, THEN the system shall stop it". Named in `docs/release_guides/agent-lifecycle-hardening.md:202`. Read from the code; Codex was not run.

### Minor

- **R2 target archived during a tick** (3/3; one vote Important). REQ-3. `delegations.js:183-188`: after the identity check, the state read answers `stopped` and the matched job gets `failed` / `process-stopped-without-result`; the callback goes out in the same pass, so `target-gone` is never set. Same pattern in the state tier (`delegation-dispatch.js:82-90`). Reproduced with fake ports. Fix direction: check the target's identity again before applying an outcome read from its state.
- **R3 expiry is judged before the identity** (3/3). REQ-3. `delegations.js` `tick` runs `expireJob` before `targetValid`: a job past expiry with a gone target ends `still-running-at-expiry` or `dispatch-not-confirmed`, not `target-gone`. Needs downtime past expiry, or both in one pass. Reproduced.
- **R4 a per-id entry survives the delete** (3/3). REQ-7: "the in-memory entries keyed by its id". `index.js:1192-1197`, `inputTouched` is set and never deleted. F9 step 4 does not list it, and no test covers it.
- **R5 idle stop ignores an incomplete process listing** (2/2 asked; severity Important 1, Minor 1; also the evaluator and the checker). REQ-9 and plan section 3 ("Idle stop never stops a pane that ... runs a background process"). `idle-stop.js:43` reads only `{members,keepGroup}`, not `unsure` (`proc-launch.js:142`). Reproduced: `unsure: true` and the verdict still allows the stop. The trigger (an unusual `/proc` read error) is rare.
- **R6 a changed field is not written when the state port fails** (2/2 asked). REQ-4. `delegations.js:183-197`: a rejected `state()` skips the save, so `evidence.matched` stays in memory until a later good tick. Reproduced.
- **R7 a restored target keeps the lock exemption** (2/3: found by one skeptic, reproduced by another). REQ-1: "whose target, still holding its identity, is the new parent". `targetGone` is never cleared (`delegation-dispatch.js:122-135`): after archive, one tick and unarchive, the agent may delegate although its old parent is still owed the callback.
- **R8 a shared view of a legacy Codex session is not swept** (2/2 asked; also the evaluator). REQ-6. `index.js:4377` returns before `sweepLeftovers`; with a binding, delete is refused by `stop()` before any sweep (that refusal predates the branch). Narrow.
- **R9 logic added to index.js** (3/3). NFR-4: `stackFrames`, `firstPromptFailed`, the refusal branch of `markDeliveryFailed`. The NFR-4 test covers only the module size half.
- **R10 behaviour no REQ asks for, some against the plan** (3/3). Every 5xx body carries `errorId` where it carried `requestId` (`api-errors.js`). Archive and delete can answer 409 `session-sweep-pending`, while plan section 8 says DELETE answers as before and F9 step "the record is removed anyway". Documented in `docs/api-errors.md`; the plan is not updated.
- **R11 a REQ-6 clause has no test** (1/3; verified by mutation). "shall not signal a process ... for which no rule that found it still holds". With `stillMember` (`proc-launch.js:163`) changed to accept any process with the same start time and owner, `stop-escalation.test.mjs` still passes (run on a scratch copy). The behaviour itself is in the code.
- **R12 server shutdown does not sweep** (2/3). `stopAll` (`runner.js`) only hangs up the pane roots. F8 does not list it as a caller; the ids stay recorded for a later archive or delete.

## Unconfirmed (1/3, FYI)

- A hung transcript read holds a pool thread; with as many hung reads as pool threads, healthy jobs are not scanned (evaluator probe; recorded as open in the plan's it-2/it-3 notes). Each hung read also delays the jobs after it by the timeout on every tick, as F3 describes.
- A first prompt of a cron whose launch fails is now cleared instead of kept for the next open (`index.js:1134`; verified: main kept it). The cron records the failure.
- Vibe journal rotations are written at once, so NFR-1 could be exceeded by 100 rotating Vibe jobs (recorded as open in the plan).
- Test gaps: the lost-target isolation has single-job tests only; no test loses the target in `dispatch-uncertain`; no write-rate or restart test for Vibe or Cursor jobs.
- Rejected as a REQ breach: a pane with an MCP server, or a Claude or Vibe pane without the spawn hook, is kept by idle stop. This is the fail-safe direction and is documented. The helper list that it-0 was to record before it-11 was never recorded beyond Vibe (a process deviation).

## REQ conformance table

Evaluator verdict, then the verdict after the skeptics. Match = PASS, Partial = PARTIAL.

| REQ | Criterion | Evaluator | Final | Mapped | Evidence | Test result |
|---|---|---|---|---|---|---|
| REQ-1 | Lock release | PASS | PARTIAL | Partial | `delegations.js:29-31`, `precheck`; R7 | delegations pass: "a gone target takes new work...", "an agent owed a callback is not a target..." |
| REQ-2 | Spawn with callback; a repeat creates nothing | PARTIAL | PARTIAL | Partial | `delegation-ports.js:116-200`, `index.js:1793`; no live run with a real Claude pane; Claude only, as the plan gates Cursor on its live check | delegation-spawn 31/31; spawn-callback-http pass: "the same requestId for another model or CLI is a conflict and returns no session" |
| REQ-3 | Lost target gives `uncertain` / `target-gone` on any path | PARTIAL | PARTIAL | Partial | `delegation-dispatch.js:122`; R2, R3 | delegations, delegation-target-gone-http, delegation-state-tier, codex-input pass |
| REQ-4 | Progress written at most every 30 s, other changes in the same tick | PARTIAL | PARTIAL | Partial | `delegation-journal.js:76`; R6 | delegation-journal 45/45: "a transcript that only grows is written once per 30 s..." |
| REQ-5 | Damaged journal quarantined | PASS | PASS | Match | `delegation-journal.js:42-70` | delegation-journal: "a file that cannot be read is quarantined" and the three sibling cases, pass |
| REQ-6 | Stop, archive and delete end the launch set | PARTIAL | PARTIAL | Partial | `runner.js:4050-4072`, `:4164`; R8, R11, R12; markers of CLIs other than Claude not checked live | stop-escalation pass: "a descendant that traps SIGHUP and SIGTERM is gone after the escalation time..." |
| REQ-7 | Delete blocks relaunch, removes history and per-id entries | PARTIAL | PARTIAL | Partial | `runner.js:4432` (`withDeletion`); R4 | delete-cleanup and history-store pass: "during the delete a prompt, a restore, a rename, a pin and a second delete are refused" |
| REQ-8 | A launch that throws answers 503 `launch-failed` with the id | PASS | PASS | Match | `index.js:4132`, `api-errors.js:44` | launch-failure pass: "a claude launch that throws answers 503 with the id..." |
| REQ-9 | Idle stop | PARTIAL | PARTIAL | Partial | `idle-stop.js`; R1, R5; no stop and resume of a real CLI | idle-stop 37/37; idle-stop-http pass: "the next prompt starts a pane that idle stop ended, on its own conversation" |
| REQ-10 | An agent archives its child | PASS | PASS | Match | `agent-retire.js`, `index.js:1903` | agent-retire 11/11; agent-archive-http pass: "only the spawner, speaking for itself, may archive" |
| REQ-11 | Boot log and `.tmp` cleanup | PASS | PASS | Match | `delegation-journal.js:57-70` | delegation-journal: "the boot line names the jobs loaded...", "a .tmp file older than 60 s is removed..." |
| REQ-12 | Async, bounded reads; a hung read affects only its job | PARTIAL | PASS (with limit) | Match | `delegation-scan-io.js`, `scanBounded`; holds for one hung read; pool exhaustion under Unconfirmed | delegation-scan-skip, delegations pass: "a state port that never settles...", "cancellation during target observation or scan stays terminal across restart" |
| NFR-1 | At most 100 writes per 30 s for 100 jobs | PASS | PASS | Match | `delegation-journal.js`; Claude jobs only | "100 watched jobs whose transcripts grow on every tick write at most 100 files per 30 s", pass |
| NFR-2 | One damaged file, hung read or lost target stays isolated | PASS | PASS | Match | REQ-5 and REQ-12 tests | pass; lost target only tested with one job |
| NFR-3 | Restart after a skipped write reaches the same outcome | PASS | PASS | Match | `delegation-journal.js` | "a store rebuilt after a skipped write reaches the same outcome...", pass |
| NFR-4 | Delegation modules under 300 lines; only wiring and handlers in `index.js` | PARTIAL | PARTIAL | Partial | R9 | delegation-module-size pass |
| NFR-5 | New mutating routes audited and origin-checked | PASS | PASS | Match | `index.js:1903` | agent-archive-http: "the call is audited with its sender and target", pass |
| NFR-6 | Old journals, records and settings load unchanged | PASS | PASS | Match | `delegation-journal.js:28-40` | "an old journal without the optional fields loads unchanged", pass |

### Extra (in the diff, no REQ specifies it)

- `errorId` in place of `requestId` in 5xx bodies, and a log line for every 5xx.
- 409 `session-sweep-pending` on archive and delete.
- A failed first prompt after a 201 sets `deliveryError` on the session.
- Idle stop blockers beyond F11: recent input, a held or unreadable input line, a missing spawn hook.
- Shift or Ctrl+Enter and a line feed now count as a draft, not a submit.
- Every late-pinned Claude delegation waits for an empty prompt, not only spawned ones.
- New job reasons and `launchCode`; 409 `delegation-quarantined`.
- Personal board changes: off when `AM_ID` is set without `AM_BOARD_DATA`, which panes no longer inherit.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, drawn from the plan text, not from the running system.

```
spawn with completion "notify"
  refused (model, folder, limit, parent cannot get a callback) -> no session
  201  -> session + delegation; the task is typed only into an empty prompt
  same request again -> same session, nothing new

delete of an agent
  [Delete] -> "Deleting..." (Delete and Restore disabled) -> gone
```

## Assumptions · Open questions · Blockers

### Assumptions

- The test logs of `b27b054` still hold for the suites not run again.
- The claim in `runner.js:1441-1447` about the npm Codex launcher is right.

### Open questions

- Accept R1 as a documented limit, or recognise the npm launcher layer in idle stop?
- Should the plan be updated for `errorId` and `session-sweep-pending`, or the behaviour changed?

### Blockers

None in the code. Open before the feature counts as verified (plan it-0 and it-12 are still `in_progress`): the live checks with real CLIs, which nobody ran here: a spawn with callback on a real Claude pane, Cursor's late pin, marker inheritance for Codex, Cursor, OpenCode and Vibe background commands, helper processes of idle panes, and a real stop and resume by idle stop.

Note: draft requiring expert validation.

---

## Earlier review of the plan (before the build)

# Review — docs/plans/agent_lifecycle_hardening.plan.md (:check, recheck of J1, J2 and K1-K8)

Verdict: pass

Reason: no Blocker, Critical or Important finding is confirmed. J1 and J2 are resolved, and K1-K8 are fixed in substance. Seven Minor findings remain; each is a wording correction or one test. All three skeptics call the plan good enough to build.

Method: plan against the code at `bf19ac7`. Three independent sonnet skeptics (default-to-reject, no shared output) each rechecked J1, J2 and K1-K8, looked for defects the changes introduced, and made a lighter pass over the rest: one from the plan's flows, one from the iteration order and the tests, one from the code's lifecycle with overlapping actions and restarts. The main agent did the structural checks and verified the votes in the plan and the code. Everything was checked by reading: no repository test, server, agent CLI or new script was run. A4 was skipped (the plan is not built).

What this verdict covers: the plan as a document, read against the code. It does not prove what it-0 must still check live.

Code paths are relative to `server/` unless they start with `web/`, `docs/` or `scripts/`. "Plan N" is a plan line. Votes are out of 3 skeptics.

## Previous findings: status

| Id | Status | Plan | Code and note |
|---|---|---|---|
| J1 scenario could not pass | resolved | 806-811, 829-830, 1153-1165 | `src/delegations.js:78`. C to B, and separately B to D, are accepted; B to A is refused |
| J2 it-4 tests needed it-5 code | resolved | 18, 21, 800-834, 1405 | `src/delegations.js:119`. it-4 uses only a fixture field. The missing test is at 826-828 |
| K1 old rule left in three places | resolved | 114, 392-394, 883-885, 1062-1066 | `src/delegations.js:75-78`. Two other places still have it: L3 |
| K2 section 5 contradicts itself | resolved | 209-211, 740 | One todo still names only Q1 to Q8: L7 |
| K3 web test with files | resolved | 864-870 | `web/src/App.tsx:1096-1112` |
| K4 two more settings | resolved | 731-735 | `src/runner.js:115`, `:134-135` |
| K5 REQ-6 descent exception | resolved | 1094-1096 | Agrees with F8 (557-558) |
| K6 group kill and the AM server | resolved | 521-524 | Not tested yet: L2 |
| K7 release after a running delivery | resolved in F4 | 272-274 | `src/delegations.js:118-119`. The test made from it is wrong: L1 |
| K8 test lines | resolved | 841-846 | `test/delegations.test.mjs:393`, `:398` |

## Confirmed findings (>=2/3, or 1/3 and verified by the main agent where stated)

### Blocker, Critical, Important

None.

### Minor

- **L1 test for a running delivery** (3/3): it-5 says that a job in `notifying` whose target is cleared "gets the field only after that delivery ends" (plan 833-834). After a successful delivery the job is `delivered`, a final state the tick never looks at again (`src/delegations.js:112`, `:196`), so it never gets the field. The lock is still right, because a final job blocks nothing. Say: a delivery that fails before typing leaves the job `ready`, and the next tick sets the field; a successful delivery releases the lock by itself.
- **L2 group kill not tested** (2/3): F8 skips the group `SIGKILL` when an excluded process, the AM server or one of its ancestors is in the pane's group (plan 521-524). The it-8 tests check only that such a process gets no signal (939-942), not that it sits in the group. A build that still kills the group would pass. Put the stand-in in the group, assert that no group signal is sent, and name how the test passes in its pid; `setTestPorts` and `sweepLaunches` have no option for that today. One skeptic notes that a pane root leads its own session, so this case should be rare.
- **L3 old rule in section 11 and one scenario** (1/3; verified): section 11 says chained delegation stays refused "while A's job to B is not terminal" (plan 1032-1033). The REQ-2 scenario refuses a spawn by any agent that "is the target of an open job" (1321-1324). Both leave out the cleared agent, which F4 and REQ-1 allow. Add "without `targetGone`".
- **L4 REQ-3 lacks the last scan** (1/3; verified): REQ-3 always sets `uncertain` with `target-gone` (plan 1073-1078). F5 and it-5 first read the transcript once more and keep an answer found there (291-295, 824). Add "unless one last scan of its pinned transcript gives an outcome".
- **L5 REQ-6 lacks the excluded processes** (1/3; verified): REQ-6 sends `SIGTERM` to "every other process of its launch" (plan 1086-1089). F8 leaves out processes matched by `sweepExclude`, their descendants, and the AM server with its ancestors (518-530). Add that exception.
- **L6 REQ-1 and the next tick** (1/3; verified): REQ-1 accepts a new job as soon as the target's identity has changed (plan 1059-1062). F4 does so only after a tick has saved `targetGone` (263-274). Add "once the tick has recorded it".
- **L7 small leftovers** (3/3 for the first, 1/3 for the others; verified):
  - The it-0 todo still says only "Q1 to Q8 were decided" (plan 6).
  - The REQ-3 row leaves out `api-http.test.mjs` (1407), although it-5 uses it (835-838).
  - That it-5 test comes before the launch seam of it-6. It can be built by writing a journal file before the server starts, as `test/input-line-clear.test.mjs:357-369` does, with a parent that is not resting. Say so.

## What was tried without finding a defect

- `targetGone` with a job that is being typed or is unconfirmed, a cancel, an expired callback window, a parent that changes later, and a second job while the first callback is still owed.
- A server restart between saving the outcome and saving `targetGone`: the next tick sets the field.
- Iteration order from it-0 to it-12: each step's tests can pass with only the earlier steps built. The product is consistent after it-4, because nothing sets the field yet.
- Existing tests: no further test was found that would break without being named.

## Unconfirmed or accepted (FYI)

No new ones. Carried over, unchanged and not voted on again: the old parent may still clear the input line of a cleared agent until its callback is delivered (kept on purpose, plan 283-284); a retry by prompt whose launch fails again stores the prompt again; W1 (the reservation key should use the values the caller sent); W2 (the test for hidden launch ids leaves out rename and unpin); X1 (a second identical spawn may answer with an error although the job exists); X2 (the it-6 test for cron and adopt may prove nothing).

## Structural checks

- A1: all sections present; 12 REQ ids, each with at least one scenario (45 in total, one new for REQ-1) and one traceability row. The scenario counts in the table are right.
- A2: the mismatches are L3 to L7, all in wording.
- A3: 19 of 19 traceability quotes match the code at the stated lines.
- A4: skipped, the plan is not built.
- A5: ADR, README, release guide, delegation docs and API text are in it-12. No personal data and no new dependency.
- A6: 13 todos match 13 iterations. The repository has no roadmap file and no GitLab project for this work.
- Live-check section: not compared with the output files again in this round.

## REQ conformance table

n/a (the plan is not built).

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, drawn from the plan text, not from a running system.

May another agent delegate to B while its old parent A still waits for a callback:

```
A's job to B                       B still the same agent    B cleared (Claude) or replaced
completed or failed                yes                       yes
blocked, or uncertain              no                        yes, from the next tick
no outcome yet                     no                        yes, from the next tick
```

May B itself delegate while A still waits:

```
B still the same agent             no
B cleared (Claude) or replaced     yes, to a third agent; not to A
```

## Assumptions · Open questions · Blockers

### Assumptions

Left to it-0, as the plan lists them: Cursor's late pin, marker inheritance for Codex, Cursor, OpenCode and Vibe background commands, panes with MCP servers, whether Vibe survives `SIGHUP`, a stop and resume of a real Vibe conversation, and the real 12-second wait.

### Open questions for the operator

None. Q1 to Q10 are decided and were not reopened; no decided answer was found not to work.

### Blockers

None.

Note: draft requiring expert validation.

Request: 6f8afe2d-f80d-4274-aa9d-0f43ca606940

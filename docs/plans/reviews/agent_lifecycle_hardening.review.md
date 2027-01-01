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

# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: pass

Pre-push recheck, on branch `feature/subagent-memory-guard` at `0e77dee`, compared
with `main` (merge base `8444176`), by an agent that did not write the plan.

Since the last check (at `1bd7d59`), commit `0e77dee` changed only the plan
(markdown). No code changed since `d588891` except the fixture note in
`1bd7d59`. The full verify on `d588891` passed 331 of 333 suites;
`removed-gemini-cli` and `trace-images` fail on `main` too.

How the check ran:
- The REQ conformance of the check at `d588891` still applies: 21 Match and
  1 Missing (`REQ-13`). The evaluator was not run again.
- Three independent skeptics (S1, S2, S3) checked the edit and the whole plan,
  without seeing each other's output. A finding is confirmed at 2 of 3.
- The main agent checked every confirmed finding against the plan.
- Not run: Vibe, a server started by hand, `npm run verify`, and any test.

Why the verdict is pass:

1. Both findings of the last check are resolved (3/3):
   - N1: every it-7 open list now names the same seven items and the same
     owner.
   - N2: the probe is now said to have confirmed the hook's process chain on
     a first launch.
2. No confirmed finding of severity Blocker, Critical, Important or Major is
   left.
   - S3 rated the section 4 wording (m1 below) Major. S1 and S2 rated it
     Minor, so it is calibrated Minor.
   - Five confirmed Minor findings remain, all plan or release-guide wording.

A pass of this check is not approval to push. The plan and its implementation
may go to `am-feature-impl` for a push only after a human approves this
review, including the decision on the known items at the end.

Notes, not findings: there is no roadmap file and no GitLab project by design;
no capacity table is needed (the feature fetches from no external host); and
no privacy notice is needed (no personal data is added).

## Recheck of the last check's findings

| id | finding | state | evidence (plan at `0e77dee`) |
|---|---|---|---|
| N1 | it-7 open lists omitted the new open items; no owner; two lists in section 9 it-7 | resolved, 3/3 | The seven items are AM's own hook (manual run 1), a cancelled child, a message to a finished child, the stderr line, the live process tree (first launch and resumed, replacing the it-4 fixture), the idle pane's helpers for `processNames`, and `vibe -p`. They are named with one owner, "the next live Vibe session alongside manual run 1", in: the frontmatter it-7 todo (L27); the "Build status" row (L70); the "Build status" bullet (L98-105); section 9 it-7, now one list (L1035-1046; the second list is gone); section 10 manual 1, which names the six probe items "In the same live Vibe session" (L1120-1124); and the finished-child assumption (L1359-1362) |
| N2 | "the process shape" claimed too much | resolved, 3/3 | L27, L70 and L1038-1039: "the hook's process chain on a first launch". It agrees with L96-97 and L1382-1385 |

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

No Blocker, Critical, Important or Major finding.

### Minor

**m1 `section4-owner-drift`** — 3/3 (S1 Minor, S2 Minor, S3 Major),
confidence high; checked by the main agent. Section 4 names the same two items
as the merged list, but with an owner of its own.
- **L501-502:** "Open, for a later recording (the it-7 probe recorded only
  the hook chain): list every process under the app server of an idle Vibe
  pane …".
- **L513-515:** "the written fixture stays until a live Vibe pane, first
  launch and resumed, is recorded".
- S3 also counts **L785-786** ("manual run 1, or a new live recording,
  catches that") and **L1385** ("the resumed shape is not yet recorded
  live"). S1 and S2 read L785-786 as being about a later Vibe update, not the
  open it-7 items.

This is wording drift, not a contradiction. Fix: point these lines to section
9 it-7, "the next live Vibe session alongside manual run 1".

**m2 `cancelled-child-assumption-unowned`** — 2/3 (S1, S2), confidence
medium; checked by the main agent.
- The assumption at L1365-1367, "a Vibe child that is cancelled fires no
  `post_agent`", does not say that it is open or when it is checked.
- Its sibling at L1359-1362 does.
- Section 1 L321-323 says "the first is still open" with no owner.

**m3 `owner-is-an-event`** — 2/3 (S1, S3), confidence medium.
- "The next live Vibe session alongside manual run 1" is one event that
  closes all seven items, and section 10 manual 1 defines that event.
- But it names no one who runs it. The release guide marks it
  `TODO(operator)` (`docs/release_guides/subagent-memory-guard.md:133`); the
  plan does not name the operator.

**m4 `long-lines`** — 3/3 (S1, S2, S3), confidence high. The edit left lines
far longer than their neighbours, or awkwardly wrapped:
- L1362 is 111 characters, against about 75 around it;
- L1037 is long;
- L1047 holds only "Tests first, new";
- L1055 holds only "That a real Vibe pane".

The frontmatter L27 (822 characters) and the table row L70 grew with the
seven-item lists. They are long like the other frontmatter lines.

**m5 `release-guide-open-list`** — 3/3 (S1, S2, S3), confidence high;
outside the plan.
- `docs/release_guides/subagent-memory-guard.md:133` gives the open Vibe
  work in less detail than the plan's seven items: the live tree, the idle
  helpers and `vibe -p` are not named.
- README.md has no list of open probe questions, so it needs no change.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| m1 | Minor | Minor | Major | Minor | majority; the merged lists, which the plan treats as authoritative, are complete and agree |
| m2 | Minor | Minor | not checked | Minor | |
| m3 | Minor | not raised | Minor | Minor | |
| m4 | Minor | Minor | Minor | Minor | formatting only |
| m5 | Minor | Minor | Minor | Minor | outside the plan |

## Unconfirmed (1/3, FYI)

- `it-10-todo-manual-run-1` (S3, Minor). The it-10 todo (L36) and its "Build
  status" row (L72) say "the four manual runs" are open. They do not say that
  manual run 1 now also carries the six it-7 probe items.
- `resumed-shape-assumption-unowned` (S2, low). L1385 names no owner. It is
  part of m1 in S3's reading.

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

No production code changed since `d588891`, so the evaluator's verdicts from
the check at that commit stand.

| REQ | Verdict | Mapped |
|---|---|---|
| REQ-1 to REQ-12 | PASS | Match |
| REQ-13 (Codex cap) | FAIL | Missing. Known open item: it-8 needs an image change that has not been approved |
| REQ-14 to REQ-22 | PASS | Match |

The Vibe halves of `REQ-6`, `REQ-7`, `REQ-9`, `REQ-10` and `REQ-22` pass on
tests with recorded payloads and stand-in processes. Manual run 1 is their
first live check.

The evaluator's test runs at `d588891` (0 failures):

| Area | Files (tests passed) |
|---|---|
| Server | `pane-memory` (22), `memory-enforcer` (27), `spawn-guard` (39), `spawn-guard-http` (14), `claude-spawn-guard-hook` (13), `vibe-spawn-guard-hook` (26), `vibe-spawn-guard-install` (34), `repin`, `resource-guard-config` (19), `resource-guard-api` (31), `agent-list`, `delegation-pipeline` (5) |
| Web | `paneResources` (14), `resourceGuardSettings` (6), `guardPlaceholderSaves` (18) |

Extra behaviour is unchanged and is recorded in "Build status":
- the Vibe installer's refusals and skips;
- `hello` and `hook-silent` until the first call of a launch;
- the per-launch marker folders;
- the placeholder save rules;
- the stop retry and give-up;
- `stale` memory;
- the counter caps.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, not a committed design. Its only source is the plan
text, whose user-facing sections did not change since the last check.

**1. Pane header (REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 0.9 GiB · peak 1.2 GiB
```

**2. Over the soft limit (REQ-2, REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 1.6 GiB · peak 1.7 GiB   [! Over budget]
```

**3. A Vibe pane before its hook's first call in this launch**

```
[ Vibe agent ]   Subagents not counted: the spawn hook has not reported yet   Memory 0.5 GiB · peak 0.5 GiB
```

After the first call the pane is counted until it is relaunched.

**4. A pane whose hook is not installed**

```
[ Agent name ]   Subagents not counted: the spawn hook is not installed   (tooltip: the server's reason)
```

**5. Settings, measure-only state (REQ-17)**

```
Resource guard   [ ] Enabled
! The stored resource guard settings are not valid; the guard only measures.
Live subagents per agent [ 3 ]  ...   (saving an edited limit with Enabled off is refused)
```

**6. What the model reads on a denied spawn**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

Grounding gaps:
- The labels are not in the plan. Only the deny texts, "not counted" and the
  reasons are.
- The total across panes, `unguardedAllows` and the per-agent override have no
  place in the UI.

## Assumptions · Open questions · Blockers

**Assumptions, and their state after this check**

| Assumption | State |
|---|---|
| A Vibe child's own tool calls carry its `session_id`, and its `pre_agent` names the root as parent | Confirmed 2026-12-26 |
| A Vibe pane's root shape | Hook chain of a first launch recorded. The full tree, first launch and resumed, is open for the next live Vibe session |
| The long-lived Vibe helpers in `processNames` are complete | Open for the next live Vibe session |
| A `vibe -p` from the pane's tool shell posts nothing | Covered by a stand-in test; open live for the next live Vibe session |
| A finished child that gets another message fires `pre_agent` again | Open for the next live Vibe session |
| A cancelled child fires no `post_agent` | Open; the assumption text does not say when it is checked (m2) |
| Where Vibe shows a hook's stderr line | Open for the next live Vibe session |
| The Codex requirements file accepts the `agents` key | Not verified; it-8 is not built |
| The command names for Cursor and Codex | Not verified on this host |
| Claude writes `meta.json` before `SubagentStart` often enough | Not verified; fallback built |

**Open questions**

For the owner:
- Confirm what "Build status" marks as decided in the code: measure-only at
  start, give-up after a second failed stop, three failed samples take a pane
  out of the total, and the 256 cap.
- Confirm the "Total limit" points (a) to (c) of section 2.
- Who runs the next live Vibe session that closes manual run 1 and the six
  it-7 probe items (m3)?

From the plan, not blocking: should an `over-soft` pane also have new spawns
denied?

**Blockers**

None from this check. The Minor findings m1 to m5 may be fixed in passing.

**Known items that need a person.** These are not findings of this check;
the owner decides whether to push without them:
- `REQ-13`, the Codex cap (it-8). It needs an image change that has not been
  approved.
- The four manual runs of it-10 in a deployed Agent Manager. Manual run 1 now
  also carries the six open it-7 probe items in the same live Vibe session.

The plan and its implementation may go to `am-feature-impl` for a push once a
human approves this review, including the decision on the known items.

Approved by the operator on 2026-12-27. The known items (REQ-13 and the four
manual runs) stay open; this approval does not decide them.

Note: draft requiring expert validation.

Request: 4fb9a28e-e787-478a-8be8-ff9b2f47eabf

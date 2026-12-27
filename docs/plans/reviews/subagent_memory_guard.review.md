# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Pre-push recheck, on branch `feature/subagent-memory-guard` at `8556cde`, compared
with `main` (merge base `8444176`), by an agent that did not write the plan.

Since the last check (at `d588891`) only the plan changed, in commit `8556cde`
(markdown only, 54 lines). The code is the same as `d588891`, where the full
verify passed 331 of 333 suites; `removed-gemini-cli` and `trace-images` fail
on `main` too.

How the check ran:
- The REQ conformance of the last check still applies, because no code
  changed: 21 Match and 1 Missing (`REQ-13`). The evaluator was not run again.
- Three independent skeptics (S1, S2, S3) checked the plan edit and the whole
  plan, without seeing each other's output. A finding is confirmed at 2 of 3.
- The main agent checked every confirmed finding against the plan and the code.
- Not run: Vibe, a server started by hand, `npm run verify`, and any test.

Why the verdict is fail:

1. The last check's M1 is only partly resolved. The commit fixed every place
   the last review named. Three more passages, which the last review did not
   list, still describe the it-7 live recording as a step that will happen;
   they are confirmed by all three skeptics. Two Minor leftovers of the same
   kind are confirmed 2 of 3.
2. The last check's M2 and m1 are resolved.

The fix is plan text only, through `:create`; no code change is needed.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The
  roadmap link and the work items do not apply and were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Recheck of the last check's findings

| id | finding | state | evidence |
|---|---|---|---|
| M1 | it-7 probe wording stale | **partly resolved** | Fixed: the frontmatter it-7 todo (L27); section 1 (L314-318, "Not observed in it-1 … The it-7 live probe of 2026-12-26 confirmed the second"); section 9 it-1 (L888-890) and it-7 (L1028-1034, no `vibe --setup` precondition and no "drop `seen`" fallback any more); the Assumptions on a child's own tool calls (L1341-1343, now "Confirmed 2026-12-26") and on the root shape (L1367-1369, first launch recorded, resumed not yet); the heading at L82. Not fixed: M1a, M1b and M1c below, plus the Minor items m2 and m3 |
| M2 | verify record stale | resolved | Frontmatter it-10 (L36) and "Build status" (L72): "Full `npm run verify` on `d588891` (2026-12-27, after review round 19): 331 of 333 suites pass". No `0ed06ea` or "328 of 330" is left. 3/3 |
| m1 | "Build status" date | resolved | L60: "## Build status (2026-12-27)", matching the decision of 2026-12-27 at L123. 3/3 |

The changed lines are accurate (3/3).
- "The `parent_session_id` on the child's `pre_agent`" (L1030-1031, L1342-1343)
  matches "Build status" L93-95, and the hook reads that field
  (`scripts/am-vibe-spawn-guard-hook.sh:61-62`).
- The first-launch shape claim (L1368) matches L96-97 ("under `vibe-rs`, the
  pane root").

The edit added no contradiction of its own.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Major (the rest of M1)

**M1a `probe-step-still-promised`** — 3/3 (S1 Major, S2 Major, S3 Major),
confidence high; checked by the main agent.
- Quote, section 9 it-7, L1045-1048: "Also in the probe step: the live
  process tree of a Vibe pane, first launch and resumed, replaces the written
  fixture of it-4, and a `vibe -p` started from the pane's tool shell is
  checked to post nothing."
- The paragraph follows the edited L1028, which says the live probe was run
  on 2026-12-26.
- None of the three things it describes happened or is recorded:
  - The resumed shape is "not yet recorded live" (L1368-1369).
  - The fixture was not replaced: `server/test/fixtures/pane-process-trees.json:2`
    still says "vibe-* is replaced by a live recording in it-7", and the file
    was last changed in it-4.
  - "Build status" (L98-100) and the it-7 open list do not mention a
    `vibe -p` check.

**M1b `fixture-replacement-promised`** — 3/3 (S2 Major, S3 Major, S1 Minor),
confidence high; checked by the main agent.
- Quote, section 4, L505-508: "Vibe, first launch and resumed: written from
  the chain the probe recorded … it-7 records a live Vibe pane after the
  sign-in and replaces the written fixture; a difference is fixed there."
- The probe ran without a sign-in blocker. The fixture is still the written
  one (`pane-process-trees.json:2`), and the plan does not say the
  replacement is still open.

**M1c `messaged-child-assumption-owner`** — 3/3 (S1 Major, S2 Major, S3
Minor), confidence high; checked by the main agent.
- Quote, Assumptions, L1344-1348: "a Vibe child that gets another message
  fires `pre_agent` again … not probed). it-7's probe checks it; if it fires
  nothing, the stopped-key start rule has no Vibe case …".
- The it-7 probe has run and did not answer this question. "Build status"
  (L98-99) and section 9 it-7 (L1032-1034, "Still open, for a later probe")
  list it as open. The sibling assumption at L1341 was rewritten; this one was
  not.

### Minor

**m2 `idle-pane-recording-promised`** — 2/3 (S1, S3), confidence high.
- Quote, section 4, L496-498: "it-7's live recording lists every process under
  the app server of an idle Vibe pane, and each long-lived helper of Vibe
  found there is added to the names."
- The probe recorded the hook chain only (`sh`, `vibe-app-server`, `vibe-rs`;
  L96-97), not an idle pane's process list. The step is open, and the text
  does not say so.

**m3 `recording-catches-update`** — 2/3 (S1, S3), confidence medium.
- Quote, L778-779: "If a Vibe update changes the shape, every hook goes
  silent; manual run 1 and the it-7 live recording catch that".
- The it-7 recording was a one-time observation on 2026-12-26 and cannot catch
  a later update; only manual run 1 (or a new recording) can.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| M1a | Major | Major | Major | Major | unanimous |
| M1b | Minor | Major | Major | Major | majority; a promised test fixture change that did not happen |
| M1c | Major | Major | Minor | Major | majority; same kind of leftover as the one fixed at L1341 |
| m2 | Minor | not raised | Minor | Minor | |
| m3 | Minor | not raised | Minor | Minor | |

## Unconfirmed (1/3, FYI)

- `it-1-todo-moved` (S2, Minor). The frontmatter it-1 (L9) says "one Vibe probe
  moved to it-7". This is historically true, but it now reads as pending.
- `first-launch-claim-weak` (S2, Minor, low). The S2 claim: the plan does not
  say whether the probe pane was a first launch. S1 and S3 found the claim
  supported by L96-97 ("under `vibe-rs`, the pane root").
- `fixture-note-in-code` (S1 and S3 note it as evidence, not as a finding).
  `server/test/fixtures/pane-process-trees.json:2` carries the same stale
  promise as M1a and M1b. It is a test fixture comment, outside the plan.

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

No code changed since `d588891`, so the evaluator's verdicts from the last
check stand. They were made on that commit, with the test runs listed there.

| REQ | Verdict | Mapped |
|---|---|---|
| REQ-1 to REQ-12 | PASS | Match |
| REQ-13 (Codex cap) | FAIL | Missing. Known open item: it-8 needs an image change that has not been approved |
| REQ-14 to REQ-22 | PASS | Match |

The Vibe halves of `REQ-6`, `REQ-7`, `REQ-9`, `REQ-10` and `REQ-22` pass on
tests with recorded payloads and stand-in processes. Manual run 1 is their
first live check.

The evaluator's test results (all at `d588891`, 0 failures):

| Area | Files (tests passed) |
|---|---|
| Server | `pane-memory` (22), `memory-enforcer` (27), `spawn-guard` (39), `spawn-guard-http` (14), `claude-spawn-guard-hook` (13), `vibe-spawn-guard-hook` (26), `vibe-spawn-guard-install` (34), `repin`, `resource-guard-config` (19), `resource-guard-api` (31), `agent-list`, `delegation-pipeline` (5) |
| Web | `paneResources` (14), `resourceGuardSettings` (6), `guardPlaceholderSaves` (18) |

Extra behaviour is unchanged from the last check and is recorded in the plan's
"Build status" section:
- the Vibe installer's refusals and skips;
- `hello` and `hook-silent` until the first call of a launch;
- the per-launch marker folders;
- the placeholder save rules of the measure-only state;
- the stop retry and give-up;
- `stale` memory;
- the counter caps.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, not a committed design. Its only source is the plan
text. The plan's user-facing sections did not change since the last check.

**1. Pane header, normal state (REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 0.9 GiB · peak 1.2 GiB
```

**2. Over the soft limit (REQ-2, REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 1.6 GiB · peak 1.7 GiB   [! Over budget]
```

**3. A Vibe pane before its hook's first call in this launch ("Build status")**

```
[ Vibe agent ]   Subagents not counted: the spawn hook has not reported yet   Memory 0.5 GiB · peak 0.5 GiB
```

After the first call the pane is counted (mockup 1) until it is relaunched.

**4. A pane whose hook is not installed (section 8, "Build status")**

```
[ Agent name ]   Subagents not counted: the spawn hook is not installed   (tooltip: the server's reason)
```

**5. Settings, measure-only state (section 7, REQ-17)**

```
Resource guard   [ ] Enabled
! The stored resource guard settings are not valid; the guard only measures.
Live subagents per agent [ 3 ]  ...   (saving an edited limit with Enabled off is refused)
```

**6. What the model reads on a denied spawn (section 2)**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

Grounding gaps:
- The labels in 1 to 5 are not in the plan. Only the deny texts, "not counted"
  and the reasons are.
- The total across panes, `unguardedAllows` and the per-agent override have no
  place in the UI.

## Assumptions · Open questions · Blockers

**Assumptions, and their state after this check**

| Assumption | State |
|---|---|
| A Vibe child's own tool calls carry its `session_id`, and its `pre_agent` names the root as parent | Confirmed 2026-12-26 (plan L1341-1343) |
| A Vibe pane's root shape | First launch recorded; resumed not yet recorded live (L1367-1369) |
| A finished child that gets another message fires `pre_agent` again | Open; the plan text still names the it-7 probe as the check (M1c) |
| A cancelled child fires no `post_agent` | Open |
| Where Vibe shows a hook's stderr line | Open |
| The Codex requirements file accepts the `agents` key | Not verified; it-8 is not built |
| The command names for Cursor and Codex | Not verified on this host |
| Claude writes `meta.json` before `SubagentStart` often enough | Not verified; fallback built |

**Open questions**

These need the owner:
- Confirm the items "Build status" marks as decided in the code: measure-only
  at start, give-up after a second failed stop, three failed samples take a
  pane out of the total, and the 256 cap.
- Confirm the "Total limit" points (a) to (c) of section 2.

Also open:
- From the plan (does not block): should an `over-soft` pane also have new
  spawns denied?
- Whether the live process tree of a resumed Vibe pane and an idle pane's
  helper processes will still be recorded, and by whom (M1a, M1b, m2).

**Blockers**

1. **The rest of M1: M1a, M1b and M1c.** The plan must say these steps are
   open, or drop them:
   - the live process tree that replaces the it-4 fixture (L505-508,
     L1045-1048);
   - the `vibe -p` check (L1045-1048);
   - the messaged-child question (L1344-1348).

   Fix through `:create`, plan text only. The fixture's own note
   (`pane-process-trees.json:2`) can be corrected in the same change if a code
   commit is allowed. While at it, fix m2 (L496-498) and m3 (L778-779).

**Known items that need a person.** These are not findings of this check;
the owner decides whether to push without them:
- `REQ-13`, the Codex cap (it-8). It needs an image change that has not been
  approved.
- The four manual runs of it-10 in a deployed Agent Manager. They include
  manual run 1 with AM's own hook in a live Vibe pane.

The plan and its implementation may go to `am-feature-impl` for a push only
after the blocker is fixed, a `:check` passes, and a human approves the review,
including the decision on the known items.

Note: draft requiring expert validation.

Request: 9ecee9e0-2a3f-408a-9177-e179fff50841

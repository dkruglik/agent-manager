# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Pre-push recheck, on branch `feature/subagent-memory-guard` at `1bd7d59`, compared
with `main` (merge base `8444176`), by an agent that did not write the plan.

Since the last check (at `8556cde`), commit `1bd7d59` changed the plan (28
lines) and only the `_note` text of `server/test/fixtures/pane-process-trees.json`.
No other code changed since `d588891`, where the full verify passed 331 of 333
suites; `removed-gemini-cli` and `trace-images` fail on `main` too.

How the check ran:
- The REQ conformance of the check at `d588891` still applies: 21 Match and
  1 Missing (`REQ-13`). The evaluator was not run again.
- Three independent skeptics (S1, S2, S3) checked the edit and the whole plan,
  without seeing each other's output. A finding is confirmed at 2 of 3.
- The main agent noticed the gap behind N1 when reading the diff and asked all
  three skeptics to check the open lists. The quorum on N1 is therefore not
  fully independent. It rests on the plan lines quoted below, which the main
  agent checked.
- Not run: Vibe, a server started by hand, `npm run verify`, and any test. The
  fixture JSON was parsed and is valid.

Why the verdict is fail:

1. All five findings of the last check are resolved: M1a, M1b and M1c (the
   rest of M1), m2 and m3.
2. The edit marked three it-7 steps as open in the body, but the lists that
   say what is open for it-7 still name only three probe questions and manual
   run 1 (N1, Major, 3/3). This is the same kind of gap as M1, the other way
   round.

The fix is plan text only, through `:create`; no code change is needed.

Notes, not findings: there is no roadmap file and no GitLab project by design;
no capacity table is needed (the feature fetches from no external host); and
no privacy notice is needed (no personal data is added).

## Recheck of the last check's findings

| id | finding | state | evidence (plan at `1bd7d59`) |
|---|---|---|---|
| M1a | probe step still promised | resolved, 3/3 | L1047-1050: "Not done in the 2026-12-26 probe, and open: recording the live process tree of a Vibe pane, first launch and resumed, to replace the written fixture of it-4, and checking that a `vibe -p` started from the pane's tool shell posts nothing (the stand-in test above covers the shape)." |
| M1b | fixture replacement promised | resolved, 3/3 | L508-510: "Open: the it-7 probe recorded only the hook chain of a first launch, so the written fixture stays until a live Vibe pane, first launch and resumed, is recorded". The fixture `_note` (`pane-process-trees.json:2`) agrees, and the JSON parses |
| M1c | messaged-child assumption named the it-7 probe | resolved, 3/3 | L1349-1351: "not probed: the it-7 probe of 2026-12-26 did not answer it, and it stays open for a later probe" |
| m2 | idle-pane recording promised | resolved, 3/3 | L496-499: "Open, for a later recording (the it-7 probe recorded only the hook chain): list every process under the app server of an idle Vibe pane …" |
| m3 | it-7 recording catches an update | resolved, 3/3 | L780: "manual run 1, or a new live recording, catches that" |

No other text in the plan claims the it-7 probe did or will do something it
did not (3/3; whole-plan search for it-7, probe, recording and live). L316-318,
L891-892, L1344-1346 and L1371-1373 agree with "Build status".

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Major

**N1 `open-lists-omit-new-open-items`** — 3/3 (S1 Major, S2 Major, S3
Major), confidence high; checked by the main agent.

The edit names three open it-7 steps in the body:
- a live recording of a Vibe pane, first launch and resumed, to replace the
  written it-4 fixture (L508-510, L1047-1050);
- the idle pane's long-lived helper processes, for `processNames` (L496-499);
- the `vibe -p` check (L1047-1050).

Every place that lists what is open for it-7 names only the three probe
questions and manual run 1:
- **Frontmatter it-7, L27:** "Open: three probe questions (a cancelled child,
  a message to a finished child, where Vibe shows a hook's stderr line) and
  manual run 1 …".
- **"Build status" row, L70:** "Open: AM's own hook in a live Vibe pane
  (manual run 1), and three probe questions (cancelled child, message to a
  finished child, stderr)".
- **"Build status" bullet, L98-100:** "Still not observed: what a cancelled
  child fires, what a finished child fires on another message, where Vibe
  shows a hook's stderr line, and AM's own hook with a denied spawn".
- **Section 9 it-7, L1034-1036:** "Still open, for a later probe: …" lists
  the three questions. Thirteen lines later, L1047 opens a second, different
  list in the same entry.

These items also have no owner:
- Section 10 (the manual runs) does not assign them.
- The Assumptions carry the resumed shape (L1371-1373), but not the helper
  names or the `vibe -p` check.

The plan's own rule (L62-64) makes "Build status" the truth. A reader of
"Build status" or the frontmatter therefore takes the fixture and the helper
names as settled.

Fix through `:create`:
- Add the three items to L27, L70 and L98-100, and merge the two lists of the
  it-7 entry (L1034-1036 and L1047-1050).
- Name who does them: a later probe or recording, or a manual run.

### Minor

**N2 `process-shape-wording`** — 2/3 (S3 Major, S2 Minor), confidence
medium.
- The plan says the probe confirmed "the process shape":
  - L27: "confirmed the hook calls, a child's session_id on its own tool
    calls and the process shape";
  - L70: "confirmed the hook calls, the `seen` assumption and the process
    shape";
  - L1033-1034: "and the process shape ("Build status")".
- What the probe recorded is the hook's ancestor chain on a first launch
  (L96-97: "every hook ran as `sh` under `vibe-app-server` under `vibe-rs`,
  the pane root"), which is the shape the hook checks.
- The edit now calls a pane's full process tree, resumed shape included, open
  (L508-510). "Process shape" can be read as both.
- Fix: write "the hook's process chain on a first launch".

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| N1 | Major (plus two Minor parts: the two lists in one entry, no owner) | Major | Major (plus Minor: "three probe questions") | Major | "Build status" is the plan's stated truth, and its open list is incomplete |
| N2 | not raised | Minor | Major | Minor | defensible in context (L96-97 describes the chain); a wording fix |

## Unconfirmed (1/3, FYI)

- `conditional-recording-wording` (S1, Minor, low). L780, "manual run 1, or a
  new live recording, catches that", implies a recording that nothing
  schedules. It goes away once N1 names an owner.

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

No production code changed since `d588891`. The only code-side change is the
fixture's `_note` string, which the tests do not read as data; the author
reports that the four memory-enforcer suites that load the file pass. The
evaluator's verdicts from the check at `d588891` therefore stand.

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
| A Vibe child's own tool calls carry its `session_id`, and its `pre_agent` names the root as parent | Confirmed 2026-12-26 (L1344-1346) |
| A Vibe pane's root shape | Hook chain of a first launch recorded; the resumed shape and the full tree are not (L508-510, L1371-1373) |
| The long-lived Vibe helpers in `processNames` are complete | Open: an idle pane's process list is not recorded (L496-499) |
| A `vibe -p` from the pane's tool shell posts nothing | Covered by a stand-in test; not checked live (L1047-1050) |
| A finished child that gets another message fires `pre_agent` again | Open (L1346-1351) |
| A cancelled child fires no `post_agent` | Open |
| Where Vibe shows a hook's stderr line | Open |
| The Codex requirements file accepts the `agents` key | Not verified; it-8 is not built |
| The command names for Cursor and Codex | Not verified on this host |
| Claude writes `meta.json` before `SubagentStart` often enough | Not verified; fallback built |

**Open questions**

- For the owner, confirm what "Build status" marks as decided in the code:
  - measure-only at start;
  - give-up after a second failed stop;
  - three failed samples take a pane out of the total;
  - the 256 cap.
- For the owner: confirm the "Total limit" points (a) to (c) of section 2.
- Who records a live Vibe pane (first launch, resumed and idle) and checks
  `vibe -p`, and when? (N1)
- From the plan, does not block: should an `over-soft` pane also have new
  spawns denied?

**Blockers**

1. **N1: the it-7 open lists are incomplete.** In the plan, through `:create`:
   - Add the live recording (first launch and resumed, replaces the it-4
     fixture), the idle pane's helper processes and the `vibe -p` check to
     the frontmatter it-7 todo (L27), the "Build status" row (L70) and bullet
     (L98-100).
   - Merge the two open lists of section 9 it-7 (L1034-1036 and L1047-1050).
   - Name who does them.
   - Fix N2's wording in the same edit.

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

Request: 8ac1c37b-f691-4b39-ae63-a8410f2931c9

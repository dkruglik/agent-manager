# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Round 5, checked on 2026-12-24 on branch `feature/subagent-memory-guard` at
`4aa60af`, by an agent that did not write the plan. No branch argument was given,
so spec ↔ code conformance (A4) was skipped. Three new independent skeptics (S1,
S2, S3) read the plan and the code without seeing each other's output or the
earlier reviews; a finding is confirmed at 2 of 3. The main agent re-checked the
Important and Major findings against the plan text and Vibe's installed files.
Vibe was not run (its sign-in has expired).

No skeptic found a Blocker or a Critical. The plan fails on **three** confirmed
findings: one Important and two Major. All three are corrections to the plan
text; none needs a decision of the owner or a new probe.

Round 4 is closed. I1 of round 4 (rule 5 of the protected set) is fixed: all
three skeptics worked rules 1 to 5 through the Claude and Vibe trees and got the
same result for a first launch and a resumed launch (the CLI and bash above it
protected, every direct child of the CLI choosable). m1, m2, m3, m5, m6 and the
REQ-20 row of round 4 are addressed. Manual run 3 is now valid against section 7.

Structure (A1, A5, A6) is sound: all 11 sections are present, `REQ-1` to `REQ-22`
are unique, each has a Gherkin scenario, every quoted scenario fragment of the
traceability table exists in its REQ, every test file of the table is listed in
the named iteration, every iteration test names a REQ, the frontmatter todos match
the iteration headings one to one, the numbers agree across sections (60 s, 5 s,
3/1/2 s, 60 s sweep, 600 s, 300 s, 10 s, the 2 to 30 s interval), and the last
iteration covers the README, an ADR, the release guide, full verification and the
manual runs.

**Items the author kept, as asked:**

- The Gherkin part of m4: **accepted as a remark.** 3/3 confirm that the tested
  branches have named tests. S2 lists a few branches with neither a scenario nor
  a test; they are m3 below.
- `vibe-shared-app-server`: **accepted.** 3/3. The mode is experimental
  (`VIBE_EXPERIMENTAL_SHARED_APP_SERVER`, `vibe/cli/launcher.py:52`) and off on
  this host; manual run 1 and the it-7 live recording catch a silent hook. S2
  suggests one sentence in F7 that names the mode.
- `flow-lost-stop-claude`: **accepted.** 3/3: the next reconcile or the sweep
  bounds it. S2 notes it is not written among the known limits; a remark.
- `seq-it6-fixture-needs-running-hook` and `vibe-hook-zero-sh`: **accepted as
  Minor remarks.** 3/3.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Important

**I1 `flow-reconcile-readds-stopped-slot`** — 3/3 (S1 Major, S2 Important, S3 Important), confidence medium
- Quote, plan L514-516: "It drops the others, and it adds a live slot, counted in `total`, for every listed id it does not hold (a lost start event)."
- Quote, plan L513-514: "or when its `parentKey` is `'unknown'` (the sweep bounds those)."
- Quote, plan L524-525, for `seen` only: "`total` rises only when that key was never live in this launch."
- Evidence: plan-internal. The `Stop` payload is a snapshot (L124-126), and the `SubagentStop` hook and the `Stop` hook are separate processes whose posts can arrive in either order. The plan does not say which `parentKey` an added slot gets.
- What breaks:
  - A background subagent ends at a turn end. AM processes its `stop`. A reconcile built from the snapshot that still lists it arrives next and adds the slot again.
  - The added slot has no stated parent. With `'unknown'`, every later reconcile keeps it, so only the sweep removes it: after `staleSlotSecs` (default 1800 s), or twice that when the transcript cannot be read.
  - Until then the session has one slot fewer. The race can recur at any turn end where a background subagent finishes at that moment, so an unattended run can lose all three slots this way.
  - `total` counts that subagent twice; the "never live in this launch" rule is written for `seen` only.
  - No test covers it: the it-5 test at L765 covers the plain add.
- Direction for the fix (the author decides): let a reconcile add only an id that was never live in this launch, apply the same `total` rule as for `seen`, state the parent of an added slot, and add an it-5 test "a reconcile that lists an id already stopped adds nothing".

### Major

**M1 `consist-decision-row-total-stale`** — 2/3 (S2 Major, S3 Minor), confidence high
- Quote, plan L214 (section 2, "Total limit"): "At or above the total (default 4.5 GiB, kept) AM denies new spawns and notifies once. It runs the hard-limit action only on the heaviest agent pane, and only if that pane is itself at or above its soft limit."
- Quote, plan L427-430 (F2): "the total state is `over-total` and it has the largest tree among the agent panes that are at or above their own soft limit (with a per-agent override the largest agent pane of all may be under its raised soft limit; it is then passed over)."
- Evidence: plan-internal. F1 step 6 says the notification is "at most once in 10 minutes"; the row says "notifies once". The row at L209 ("if the tree is still over the hard limit afterwards, stop the pane") does not mention that a total target can be stopped below its own hard limit (F2, L432-435).
- What breaks: section 2 is the table of accepted decisions, and it now states a different target rule from the one F2, REQ-19 and the it-4 test (L745) specify. With a per-agent override the two rules choose different panes. Either the row is stale, or the flow changed a decision the owner accepted on 2026-12-24. The plan must say which, in the row.

**M2 `enforcer-vibe-helper-unprotected`** — 2/3 (S1 Major, S3 Major), confidence medium
- Quote, plan L319: "`claude` for Claude, `vibe-rs` and `vibe-app-server` for Vibe (both read on this host)".
- Evidence, read in Vibe's installed files by S1, S3 and the main agent: `vibe/app_server/_background_worker_process.py:29` (`PROCESS_TITLE = "vibe-background"`, set with `setproctitle` at lines 124-126); `vibe/app_server/_background_worker.py:313-318` starts it with `subprocess.Popen` as a child of the app server. S3 also names `_keep_awake.py:176` and `_shared_restart.py:120`.
- What breaks: `vibe-background` is a long-lived process of Vibe itself, a child of a protected process, with a command name that is not in `processNames`. Rules 3 and 4 do not cover it and rule 5 is off (a CLI name exists in the tree), so stage 1 can choose it. Section 3 promises that "the CLI's own processes ... are protected". Not verified here: whether the worker runs in an ordinary pane and how much memory it holds (Vibe could not be run). Adding the name to `processNames`, or naming it in the it-7 live recording as a process to classify, is enough.

### Minor

**m1 `enforcer-stage-check-timing-unstated`** — 2/3 (S1 Minor, S3 Minor), confidence medium. Quote L446-448: "The stage is checked on the first sample that starts after step 2 has run for this pane (the enforcer runs step 2 before it reads that sample, never after)". With an interval of 2 s the samples at 2 s and 4 s after the signal fall inside the grace. The text does not say they are not evaluated for the stage, nor whether step 2 runs on its own timer (5 s, as REQ-3 says) or on a sample tick. No it-4 test has a sample inside the grace.

**m2 `port-read-sidecar-not-a-thin-read`** — 2/3 (S1 Minor, S2 Minor), confidence high. Quote L350-352: "or `null` when the file is missing or does not parse ... Both are thin reads of the files `subagentRoster` already uses". Evidence: `server/src/traces.js:3860-3865` turns a half-written sidecar into an empty object, which reads as "main agent". The real port must not reuse that read, and no test covers the real `readSidecar` (the it-5 tests fake the port; it-6 builds the real one).

**m3 `trace-branches-without-test`** — 2/3 (S2 Minor twice, S1 as a wording gap), confidence high. Quote L1050: "notify the operator" (REQ-19) against F1 step 6 ("at most once in 10 minutes"): the REQ gives no period, and no test covers a crossing after more than 10 minutes. Quote L662: "and for a pane that has not been sampled yet": REQ-14 and the it-9 tests cover the no-PTY case only. Also without a test: the removal of the Vibe marker folder at pane exit.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| I1 | Major | Important | Important | Important | the error is toward denying, but it can take all three slots of an unattended run for 30 minutes |
| M1 | — | Major | Minor | Major | the table of accepted decisions contradicts the flow and the tests |
| M2 | Major | — | Major | Major | the process exists in the installed Vibe; its weight in a normal pane is not known |

## Unconfirmed (1/3, FYI)

- `enforcer-codex-resumed-wrong-name` (S3, Important). Quote L1122-1123: "A wrong name falls back to protecting every direct child of the root". In the resumed Codex shape (bash, node launcher, native binary; `server/src/runner.js:1385-1389`), with a wrong name and no breadcrumb yet, rule 5 protects the node launcher and the native binary is an unprotected grandchild. The main agent confirms the reading of the rules. The risk depends on the name being wrong, and the existing code already relies on that name (`server/src/runner.js:1418`, `identity.comm.startsWith('codex')`). A test for this shape with an unmatched name, or a rule 5 that also protects the children of a launcher, would close it.
- `flow-total-stops-over-soft-panes-in-turn` (S3, Important). With a shell pane holding the excess and several agent panes at their soft limit, the total stops them one after another. This is the bounded decision of 2026-12-24 (stated at L432-435, tested at L746); S3 points out that the known limits do not say "in turn".
- `flow-start-bind-not-atomic` (S3, Major, confidence low). F5 guarantees a synchronous handler for the acquire. A `start` reads the sidecar first (an asynchronous file read); the plan does not say the bind runs synchronously after the read, so two concurrent starts could bind the same oldest pending slot.
- `enforcer-rule5-wrong-name-first-launch` (S2, Minor). "It does not apply to a pane whose root is the CLI" (L311) cannot be evaluated when the name is wrong; rule 5 then protects the CLI's children and stage 1 finds nothing. Safe, but against L313-316.
- `data-model-missing-state` (S2, Minor). Section 5 has no record of the keys that were ever live in a launch, and no place for the time of the last total notification; the sampler's signature (L338) has no handle on the spawn guard although F4 step 7 starts the sweep from the sampler's timer.
- `flow-vibe-pending-no-settled` (S3, Minor). Vibe has no `settled` event, so the first-in-first-out limit (L198-200) lasts the full 60 s for Vibe; the limit names Claude only.
- `limits-lost-stop-not-written` (S2, Minor). A lost Claude `stop` is bounded by the reconcile and the sweep but is not among the known limits.

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

Not run: no branch argument was given.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, not a committed design. Sole source: the plan text (sections 1, 2, 6, 7, 8 and REQ-2, REQ-6, REQ-14, REQ-15, REQ-17, REQ-19, REQ-20).

**1. Terminal pane header, normal state (REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 0.9 GiB · peak 1.2 GiB
```

**2. Terminal pane header, over the soft limit (REQ-2, REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 1.6 GiB · peak 1.7 GiB   [! Over budget]
```

The mark carries the text "Over budget" for screen readers and does not rely on colour.

**3. Terminal pane header, a CLI that AM cannot count (REQ-15)**

```
[ Cursor agent ]   Subagents not counted   Memory 0.4 GiB · peak 0.6 GiB
```

**4. Terminal pane header, before the first sample (section 8: `memory` is `null`)**

```
[ Agent name ]   Subagents 0 of 3 · 0 started   Memory —
```

**5. Shell pane over its hard limit (REQ-20)**

```
[ Shell ]   Memory 3.0 GiB · peak 3.0 GiB   [! Over budget]      (nothing is stopped)
```

**6. Settings, a "Resource guard" group (section 7, REQ-17)**

```
Resource guard              [x] Enabled
Live subagents per agent    [ 3 ]        (1 to 32)
Memory, soft limit          [ 1.5 ] GiB  (marks the pane and notifies once per launch)
Memory, hard limit          [ 2.5 ] GiB  (agent panes: stops the heaviest child, then the pane)
Memory, total for all panes [ 4.5 ] GiB  (denies new subagents and notifies; acts only on an agent pane over its soft limit)
Sample every                [ 5 ] s      (2 to 30)
Release a silent slot after [ 1800 ] s   (900 to 86400)
```

An invalid value shows the server's error on save.

**7. What the model reads on a denied spawn (section 2)**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

**8. Operator notifications (F1, F2)**

```
Soft limit:  "<agent>: memory 1.6 GiB is over the 1.5 GiB budget."
Stage 1:     "<agent>: over 2.5 GiB. Stopped <command> and its children (pid <n>, 1.8 GiB)."
Stage 2:     "<agent>: still over 2.5 GiB. The pane was stopped."
Total:       "All panes: 4.6 GiB is over the 4.5 GiB total. New subagents are denied."   (at most once in 10 minutes)
```

**9. API answer (section 8)**

```json
"resources": {
  "subagents": { "alive": 2, "total": 5, "limit": 3, "unguardedAllows": 0 },
  "memory": { "rssBytes": 966367641, "peakBytes": 1288490188,
              "softBytes": 1610612736, "hardBytes": 2684354560,
              "state": "ok", "sampledAt": "<ISO UTC>" }
},
"resourceGuard": { "totalRssBytes": 2147483648, "totalBytes": 4831838208, "state": "ok" }
```

Grounding gaps in these artifacts (the plan does not say; the stakeholder should decide):

- The notification wording in 8 and the labels in 1 to 6 are not in the plan; only the two deny texts in 7 and the text "not counted" are. How the header shows a `null` memory (4) is not in the plan either.
- The plan gives no place in the UI for the total across panes (`resourceGuard` on `GET /api/agents`) or for `unguardedAllows`; both are API fields only.
- The per-agent override has no UI in this version.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan, with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host. The fallback is written in it-8.
- A Vibe child's own tool calls fire `pre_tool` with the child's `session_id` and a `parent_session_id`: not probed (sign-in expired). it-7 probes it first and names the fallback.
- A cancelled Vibe child fires no `post_agent`: not probed, same reason.
- The command names for Cursor and Codex in `processNames` are right: not verified. For Codex the existing code relies on the same name (`server/src/runner.js:1418`).
- A Vibe pane's root is `vibe-rs` on a first launch and bash with `vibe-rs` as its child when resumed: supported by Vibe's installed launcher; it-7 records it live.
- Claude writes a subagent's `meta.json` before `SubagentStart` often enough: not verified; the fallback is written.
- Not listed in the plan, and needed: `vibe-rs` and `vibe-app-server` are the only long-lived processes of Vibe itself in a pane (M2 shows a third, `vibe-background`).

**Open questions**

- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- For the author, possibly for the owner: M1. Is the target of the total "the heaviest agent pane, if it is over its soft limit" (section 2, accepted 2026-12-24) or "the largest among the agent panes over their soft limit" (F2)? If the second is a change of the accepted decision, the owner confirms it.
- Work items not checked: no GitLab project (by design).

**Blockers**

1. I1: a reconcile can add again a subagent whose stop AM has already processed; the slot is then held until the sweep and `total` counts it twice. Let a reconcile add only ids never live in this launch, state the parent of an added slot, and add the test.
2. M1: the "Total limit" row of section 2 states a different target rule and a different notification rule from F1, F2, REQ-19 and the tests. Bring the row and the flow into line, and say whether the accepted decision changed.
3. M2: `vibe-background`, a long-lived helper of Vibe, is not protected from stage 1. Add it to `processNames` or make the it-7 live recording classify every process under the app server.

The Minor findings m1 to m3 do not block.

Note: draft requiring expert validation.

Request: 0ab9be40-cd9b-4f5e-8595-d16a3f5ee868

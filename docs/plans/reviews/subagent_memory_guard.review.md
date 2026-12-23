# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Round 7, checked on 2026-12-24 on branch `feature/subagent-memory-guard` at
`8edb1d2`, by an agent that did not write the plan. No branch argument was given,
so spec ↔ code conformance (A4) was skipped. Three new independent skeptics (S1,
S2, S3) read the plan and the code without seeing each other's output or the
earlier reviews; a finding is confirmed at 2 of 3. The main agent re-checked the
Major finding against the plan text and the Codex finding against
`server/src/runner.js`. Vibe was not run (its sign-in has expired); its installed
files were read.

No skeptic found a Blocker or a Critical. The plan fails, narrowly, on **one**
confirmed finding of severity Major. It comes from the `stopped` set added in
round 6 and is a correction of two sentences plus one test. Everything else
confirmed is Minor.

Round 6 is closed. I1 (the node-launcher clause) is removed and no text or test
still depends on it; I2 and M1 (stopped keys, a dropped slot) are fixed: the
`stopped` set is in the data model, a reconcile and a `seen` event add a key they
do not hold unless it was stopped, and the tests are listed; m1 to m3 are
addressed.

Structure (A1, A5, A6) is sound: all 11 sections are present, `REQ-1` to `REQ-22`
are unique, each has a Gherkin scenario, every quoted scenario fragment of the
traceability table exists in its REQ, every test file of the table is listed in
the named iteration, every iteration test names a REQ, the frontmatter todos match
the iteration headings one to one, the numbers agree across sections, and the last
iteration covers the README, an ADR, the release guide, full verification and the
manual runs. The three points for the owner read the same in the header, the
"Total limit" row, F2, REQ-19 and the assumptions list.

**Items the author kept, as asked:**

- `flow-reconcile-before-start-double-count`: **accepted, not a finding.** 3/3.
  Toward denying, at most 60 s, and narrower than stated: a background spawn has
  settled before the main agent's `Stop`, and Vibe has no reconcile. S2 notes
  that the first-in-first-out known limit covers the effect, not this cause.
- `vibe-helper-names-no-test`: **accepted.** 3/3. A name the it-7 recording adds
  comes with the replaced fixture, and the it-4 test "in every recorded shape ...
  never chosen" runs over that fixture.
- `req20-shell-notification-untested`: **confirmed, Minor**, by all three. It is
  m2 below.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Major

**M1 `flow-stop-before-start`** — 3/3 (S1 Major, S2 Minor, S3 Important), confidence medium
- Quote, plan L512-516 (F4 step 1): "A start for a key in `stopped` (a Vibe child that ended a turn and got another message) records the live slot again and takes the key out of `stopped`; `total` is not raised, because the key is already in `everLive`."
- Quote, plan L518-520 (F4 step 2): "AM removes the live slot and adds the key to `stopped`. An unknown key is only added to `stopped`."
- Evidence: plan-internal. The start hook and the stop hook are separate processes; the start post has a 2 s limit and the start handler reads the sidecar first, so a stop can be processed before the start of the same subagent (a subagent that ends at once, a slow start post).
- What breaks:
  - The stop puts the unknown key into `stopped`. The late start then takes the stopped-key branch, which is written for a Vibe child that runs again but is not limited to Vibe keys.
  - A subagent that has already ended gets a live slot. With a known parent the next reconcile drops it; with an unreadable sidecar the parent is `'unknown'`, every reconcile keeps it, and only the sweep removes it after 1800 s to 3600 s. One of the three slots is held meanwhile.
  - The reason given for `total` is false in this order: the key was never live, so it is not in `everLive`, and a subagent that ran is not counted in `total`.
  - No it-5 test has a stop that arrives before its start.
- Likelihood: low for Claude (the start hook normally ends before the subagent runs), not probed. The text defect stands in any case.
- Direction for the fix: a start for a key in `stopped` that was never live (not in `everLive`) records no slot and raises `total` once; or limit the stopped-key branch to Vibe keys. Add the test "a stop that arrives before its start leaves no live slot".

### Minor

**m1 `enforcer-stage2-kill-ignores-disable`** — 3/3, confidence medium. Quote L469-470: "After the stop escalation (`stopEscalateMs`), any recorded descendant that is still alive ... gets `SIGKILL`." The stage 1 timer reads `enabled` again (L458-459); this one does not, and REQ-11 says no signal is sent while the guard is disabled. Either read `enabled` here too or state that a pane stop already under way is completed.

**m2 `req20-shell-notification`** — 3/3, confidence high. Quote L1100-1102 (REQ-20 scenario): "one notification is sent". The it-4 shell test (L768) checks "is reported and nothing is signalled" and no test checks the notification. S3 adds that a shell pane at 3 GiB crosses the soft limit (F1 step 3) and the hard limit (F2 step 7), which gives two notifications by the rules, not one.

**m3 `assume-codex-wrong-name`** — 3/3 on the same paragraph (S1 Minor, S2 Minor, S3 Important), confidence medium. Quote L1162-1167: "Two consequences of a wrong name, both before the pane's first breadcrumb only: on a first launch the CLI's children are protected, so stage 1 finds nothing and stage 2 stops the pane; ... The existing code already relies on the name `codex` (`runner.js:1418`)."
- `server/src/runner.js:1418` is a prefix test, `identity.comm.startsWith('codex')`; the plan's `processNames` reads as an exact match and does not say which it is (S1).
- "before the pane's first breadcrumb only" does not hold when the real name does not start with `codex`: `runner.js:1617-1618` trusts a Codex breadcrumb only through that same name test, and `runner.js:1664` sets `exactAgentPid` only after it, so the window is then the whole launch (S3; checked by the main agent).
- "stage 1 finds nothing" is too strong: rule 5 protects only the direct children of the root, so a process below them can still be chosen (S2).
- Direction: match Codex by prefix as the runner does, so that the two name tests cannot disagree, and correct the two sentences. See the severity delta.

**m4 `flow-vibe-rerun-unprobed`** — 2/3 (S3 Minor, S1 as a remark), confidence medium. Quote L551-552: "A child that gets another message fires `pre_agent` again, which is a start (step 1), not a seen event." The probes in section 1 show one `pre_agent` per child; the behaviour is stated as a fact, is not in the assumptions list and is not in it-7's probe. S1 found support in Vibe's installed files (the hook scope is per turn, `vibe/app_server/_local_client_hooks.py:402`). The start-for-stopped rule and the new known limit rest on it.

**m5 `flow-lost-restart-uncounted`** — 2/3 (S1 Minor, S3 Minor), confidence medium. Quote L550-551: "It records the live slot if it has none and the key is not in `stopped`". When the start post of a Vibe child that runs again is lost, the key stays in `stopped`, its `seen` events record nothing, and the running child is not counted until it ends. Toward allowing; not among the known limits.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| M1 | Major | Minor | Important | Major | the text contradicts itself and a dead slot can be held up to an hour; the order is unlikely for Claude |
| m3 | Minor | Minor | Important | Minor | the plan states the risk as an assumption; it needs a Codex binary whose name does not start with `codex`, and then AM's existing Codex pinning does not work either; the paragraph's wording is wrong in three places |

## Unconfirmed (1/3, FYI)

- `flow-stopped-start-bind` (S3, Important). F4 step 1 says "AM binds a pending slot by the rules of section 5" before the sentence on stopped keys, and does not say whether a start for a stopped key binds. If it does, a Vibe child that runs again takes the pending slot of a new child (Vibe always binds the oldest), and `alive` is one too low until that child starts. One sentence ("a start for a stopped key binds nothing") and a test with a pending slot present would close it. Worth doing together with M1.
- `doc-intended-outcome-unqualified` (S2, Minor). Quote L174-175: "a session cannot have more live subagents than its limit"; manual run 1 passes when "`alive` never exceeds 3". The known limits and REQ-6 state exceptions; these two places do not.
- `test-codex-fixture-name` (S1, Minor). The it-4 Codex fixtures are written from a code comment that gives no command name for the native binary, so "a Codex native binary under a node launcher ... is never chosen" proves nothing about the real name.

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

**4. Terminal pane header, before the first sample (REQ-14: `memory` is `null`)**

```
[ Agent name ]   Subagents 0 of 3 · 0 started   Memory —
```

**5. Terminal pane header, a Vibe session over its limit (section 1, known limits)**

```
[ Vibe agent ]   Subagents 4 of 3 · 6 started   Memory 1.1 GiB · peak 1.3 GiB
```

A finished child that gets another message runs again without a limit check, so the count can pass the limit.

**6. Shell pane over its hard limit (REQ-20)**

```
[ Shell ]   Memory 3.0 GiB · peak 3.0 GiB   [! Over budget]      (nothing is stopped)
```

**7. Settings, a "Resource guard" group (section 7, REQ-17)**

```
Resource guard              [x] Enabled
Live subagents per agent    [ 3 ]        (1 to 32)
Memory, soft limit          [ 1.5 ] GiB  (marks the pane and notifies once per launch)
Memory, hard limit          [ 2.5 ] GiB  (agent panes: stops the heaviest child, then the pane)
Memory, total for all panes [ 4.5 ] GiB  (denies new subagents and notifies; acts only on agent panes over their soft limit)
Sample every                [ 5 ] s      (2 to 30)
Release a silent slot after [ 1800 ] s   (900 to 86400)
```

An invalid value shows the server's error on save.

**8. What the model reads on a denied spawn (section 2)**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

**9. Operator notifications (F1, F2)**

```
Soft limit:  "<agent>: memory 1.6 GiB is over the 1.5 GiB budget."
Stage 1:     "<agent>: over 2.5 GiB. Stopped <command> and its children (pid <n>, 1.8 GiB)."
Stage 2:     "<agent>: still over 2.5 GiB. The pane was stopped."
Total:       "All panes: 4.6 GiB is over the 4.5 GiB total. New subagents are denied."   (at most once in 10 minutes)
```

**10. For the owner: the three points of the "Total limit" row (section 2)**

```
Total over 4.5 GiB. Agent panes:  A 2.0 GiB (soft raised to 2.2)   B 1.7 GiB (soft 1.5)   C 1.6 GiB (soft 1.5)
(a) A is the heaviest but under its own soft limit: B is taken, not A.
(b) B: its heaviest child is stopped; if the total is still over and B is still over 1.5 GiB,
    B is stopped although it is under its hard limit of 2.5 GiB.
(c) If the total is still over after that, C is taken next.
```

**11. API answer (section 8)**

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

- The notification wording in 9 and the labels in 1 to 7 are not in the plan; only the two deny texts in 8 and the text "not counted" are. How the header shows a `null` memory (4) or a count over the limit (5) is not in the plan.
- Whether a shell pane over both limits gets one notification or two (m2).
- The plan gives no place in the UI for the total across panes or for `unguardedAllows`; both are API fields only.
- The per-agent override has no UI in this version.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan, with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host. The fallback is written in it-8.
- A Vibe child's own tool calls fire `pre_tool` with the child's `session_id` and a `parent_session_id`: not probed (sign-in expired). it-7 probes it first and names the fallback.
- A cancelled Vibe child fires no `post_agent`: not probed, same reason.
- A Vibe child that gets another message fires `pre_agent` again with the same `session_id`: not in the plan's list, not probed; supported by Vibe's installed hook code (m4).
- The command names for Cursor and Codex in `processNames` are right: not verified. The consequences of a wrong Codex name are written, with the corrections of m3 outstanding.
- `vibe-background` is a child of the app server with that process title: verified in Vibe's installed files.
- Claude writes a subagent's `meta.json` before `SubagentStart` often enough: not verified; the fallback is written.
- Claude's `SubagentStart` post is processed before the `SubagentStop` post of the same subagent: not in the plan, not probed; M1 is the case where it does not hold.

**Open questions**

- For the owner, from the "Total limit" row of section 2: confirm the author's reading in points (a), (b) and (c); mockup 10 shows them. This belongs to the human review of this document.
- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- Work items not checked: no GitLab project (by design).

**Blockers**

1. M1: a stop that is processed before its own start leaves the key in `stopped`, and the late start then records a live slot for a subagent that has ended, without counting it in `total`. Define the start for a key that is in `stopped` but was never live (no slot, `total` raised once), or limit the stopped-key branch to Vibe, and add the test. The unconfirmed `flow-stopped-start-bind` touches the same sentence and is best settled in the same edit.

The Minor findings m1 to m5 do not block.

Note: draft requiring expert validation.

Request: 33646020-03c7-4b66-878e-fdc73c5701e3

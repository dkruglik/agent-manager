# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Round 6, checked on 2026-12-24 on branch `feature/subagent-memory-guard` at
`96f15cf`, by an agent that did not write the plan. No branch argument was given,
so spec ↔ code conformance (A4) was skipped. Three new independent skeptics (S1,
S2, S3) read the plan and the code without seeing each other's output or the
earlier reviews; a finding is confirmed at 2 of 3. The main agent re-checked the
Important and Major findings against the plan text and `server/src/runner.js`.
Vibe was not run (its sign-in has expired); its installed files were read.

No skeptic found a Blocker or a Critical. The plan fails on **three** confirmed
findings: two Important and one Major. All three come from text added in round 5
and are corrections to the plan text. I2 and M1 have one cause (the plan has no
record of stopped keys) and one fix.

Round 5 is closed. I1 of round 5 (a reconcile adds a stopped subagent again) is
fixed for that case; M1 (the decision rows) is fixed: the rows, F1, F2, REQ-3,
REQ-4, REQ-19 and the tests now agree; M2 (`vibe-background`) is fixed: the
process title and its parent were verified in Vibe's installed files, and rule 4
protects it. m1 to m3 of round 5 are addressed.

Structure (A1, A5, A6) is sound: all 11 sections are present, `REQ-1` to `REQ-22`
are unique, each has a Gherkin scenario, every quoted scenario fragment of the
traceability table exists in its REQ, every test file of the table is listed in
the named iteration, every iteration test names a REQ, the frontmatter todos match
the iteration headings one to one, the numbers agree across sections, and the last
iteration covers the README, an ADR, the release guide, full verification and the
manual runs.

**Items the author kept, as asked:**

- `enforcer-rule5-wrong-name-first-launch`: **accepted.** 3/3 confirm the safe
  direction: no wrong process is signalled; the pane is stopped by stage 2. It
  affects only Codex and Cursor, whose names are assumptions. Two skeptics ask for
  a correction of one sentence; it is m1 below.
- `limits-lost-stop-not-written`: **accepted.** 3/3: bounded by the reconcile and
  the sweep, toward denying. A line under "Known limits" would help; a remark.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Important

**I1 `enforcer-rule5-launcher-needs-exe`** — 3/3 (S1 Important, S2 Major, S3 Important), confidence high
- Quote, plan L311-313: "and the children of a direct child that is the node launcher the runner already recognises (`runner.js:1396-1411`), so a resumed Codex with an unmatched name keeps its native binary."
- Quote, plan L280: "`readProcessTree(rootPid)` returns `[{ pid, ppid, startTime, rssBytes, comm }]`."
- Evidence: `server/src/runner.js:1396-1411`. The runner recognises the launcher by its executable: `isNodeProcess = (pid, readExe) => readExe(pid) === nodeExecutable()`. The comment above it rejects the command name on purpose ("`/proc/<pid>/comm` is a label the process writes for itself"). Both functions are private to the module; the only caller is the breadcrumb check at `runner.js:1421`.
- What breaks: the enforcer decides from the records of `readProcessTree`, and those have no executable path. The launcher clause of rule 5 cannot be computed from the ports the plan declares, and the it-4 test "a resumed Codex shape with an unmatched name: launcher and native binary are protected" has nothing to fake. An implementer must either match the name `MainThread`, which the runner rejected, or add a field the plan does not have.
- Direction for the fix: add `exe` (or a flag such as `isNodeLauncher`) to the `readProcessTree` record, say that the reader fills it with the runner's check, and let the it-4 fixtures carry it.

**I2 `flow-restarted-key-undefined`** — 3/3 (S1 Major, S2 Major, S3 Important), confidence high
- Quote, plan L542-545: "It records the live slot if it has none and the key was never stopped in this launch; `total` rises only when the key is new to `everLive`. A child that gets another message fires `pre_agent` again, with the same effect."
- Quote, plan L505: "records a live slot under `key`, and raises `total`."
- Quote, plan L379: "`everLive` (the set of live keys seen in this launch)".
- Quote, it-5 test L791: "a seen event renews a live slot and re-creates a dropped one".
- Evidence: plan-internal.
- What breaks:
  - Section 5 has no record of stopped keys. `everLive` cannot tell a key that was stopped from a key that was dropped by the sweep or a reconcile, and the `seen` rule needs exactly that difference (a dropped key is re-created, a stopped one is not).
  - A Vibe child ends a turn (`post_agent`, the slot is released) and the parent sends it another message (`pre_agent` again). The plan says "with the same effect" and does not say which rule applies. Under the start rule the slot is recorded again and `total` rises a second time for one child. Under the `seen` rule nothing is recorded, and a running child is not counted.
  - Under the start rule the child runs again with no acquire, so with no limit check (S3): three live children plus three finished ones that get a message give six running against a limit of 3. Section 1 does not state this.
  - No test covers a start for a stopped key.
- Direction for the fix: add a `stopped` set to section 5; say what a start for a stopped key does (record the slot, `total` not raised again) and state the missing limit check for a child that is messaged again as a known limit, or deny it some other way; add the it-5 test.

### Major

**M1 `flow-dropped-slot-never-recounted`** — 2/3 (S1 Important, S3 Major), confidence medium
- Quote, plan L528-533: "It adds a live slot only for a listed id that was never live in this launch (a lost start event) ... A listed id that was live before and has been stopped is not added again".
- Evidence: plan-internal. The rule is argued for stopped ids, but "never live in this launch" also excludes an id that the sweep or an earlier reconcile dropped while the subagent was still running.
- What breaks: a Claude subagent that is silent longer than `staleSlotSecs` (default 1800 s; one long tool call, or twice that when its transcript cannot be read) is dropped by the sweep. The next `Stop` payload lists it as running. It is in `everLive`, so it is not added, and it stays uncounted until it ends: the session can run more subagents than the limit, without a sign. Before round 5 a reconcile would have counted it again. The plan states neither the case nor a test.
- Direction for the fix: the same `stopped` set as in I2. A reconcile adds a listed id unless it was stopped; `total` rises only when the id is new to `everLive`.

### Minor

**m1 `enforcer-rule5-root-sentence`** — 2/3 (S1 Minor, S2 as a wording gap), confidence high. Quote L316: "It does not apply to a pane whose root is the CLI." With a wrong name the enforcer cannot know that the root is the CLI; rule 5 then does apply, protects the CLI's children, and the pane is stopped by stage 2 without a stage 1. The sentence should say "whose root has a CLI name", and the assumption at L1146-1149 should name that consequence.

**m2 `enforcer-grace-timer-on-disable`** — 2/3 (S1 Minor, S3 Minor), confidence medium. Quote L456-457: "This step runs on its own timer, 5 s after the signal". The plan does not say whether the timer is cancelled when `enabled` turns false inside the grace; REQ-11 says no signal is sent while the guard is disabled. A pane exit or a relaunch inside the grace is safe (the start time is read again). No test covers the cancellation.

**m3 `doc-owner-confirmation-not-listed`** — 2/3 (S1 Minor, S2 Minor), confidence high. Quote L216: "Author's reading of the decision, for the owner to confirm at the review: (a) ... (b) ... (c)". The request stands in a table cell only: the "Assumptions and open questions" list does not carry it, and L45-46 still says "The decisions in section 2 are accepted".

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| I1 | Important | Major | Important | Important | a rule and its test cannot be built from the declared port; the effect is limited to a Codex pane with an unmatched name before its first breadcrumb |
| I2 | Major | Major | Important | Important | two rules give different results for the same event, and one of them lets a session pass the limit |
| M1 | Important | — | Major | Major | toward allowing, but it needs a subagent silent for 30 minutes or more |

## Unconfirmed (1/3, FYI)

- `req7-text-thin` (S2, Minor). REQ-7's text ("a reconcile drops the live slots it neither lists nor reaches through a parent", L990-991) does not mention the add rule or the two exceptions (younger than 10 s, unknown parent); all three are tested under REQ-7.
- `req20-shell-notification-untested` (S2, Minor). The REQ-20 scenario says "one notification is sent"; the it-4 shell test checks only that nothing is signalled, and section 5 has no notified-once state for the hard limit.
- `flow-reconcile-before-start-double-count` (S3, Minor, confidence low). When a reconcile adds a new background subagent before its `start` arrives, the start "changes nothing but `lastSeenAt`" and its pending slot stays until `settled` or 60 s; the subagent is counted twice meanwhile, toward denying.
- `vibe-helper-names-no-test` (S1, Minor). The names that it-7's live recording adds have no test in it-7. `vibe-background` runs Vibe's own jobs (worktree cleanup, a storage scan, an index); its memory can never be chosen, so a Vibe pane that is heavy there goes to stage 2. Not among the known limits.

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
Memory, total for all panes [ 4.5 ] GiB  (denies new subagents and notifies; acts only on agent panes over their soft limit)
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

**9. For the owner: the three points of the "Total limit" row (section 2)**

```
Total over 4.5 GiB. Agent panes:  A 2.0 GiB (soft raised to 2.2)   B 1.7 GiB (soft 1.5)   C 1.6 GiB (soft 1.5)
(a) A is the heaviest but under its own soft limit: B is taken, not A.
(b) B: its heaviest child is stopped; if the total is still over and B is still over 1.5 GiB,
    B is stopped although it is under its hard limit of 2.5 GiB.
(c) If the total is still over after that, C is taken next.
```

**10. API answer (section 8)**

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
- The plan gives no place in the UI for the total across panes or for `unguardedAllows`; both are API fields only.
- The per-agent override has no UI in this version.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan, with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host. The fallback is written in it-8.
- A Vibe child's own tool calls fire `pre_tool` with the child's `session_id` and a `parent_session_id`: not probed (sign-in expired). it-7 probes it first and names the fallback.
- A cancelled Vibe child fires no `post_agent`: not probed, same reason.
- A Vibe child that gets another message fires `pre_agent` again with the same `session_id`: taken from the plan, not probed; I2 depends on it.
- The command names for Cursor and Codex in `processNames` are right: not verified. A wrong name leads to a pane stop without stage 1 (m1).
- `vibe-background` is a child of the app server with that process title: **verified in Vibe's installed files**. Whether other long-lived helpers run in an ordinary pane: left to it-7's live recording.
- Claude writes a subagent's `meta.json` before `SubagentStart` often enough: not verified; the fallback is written.

**Open questions**

- For the owner, from the "Total limit" row of section 2: confirm the author's reading in points (a), (b) and (c); mockup 9 shows them. Until then the row is not fully accepted (m3).
- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- Work items not checked: no GitLab project (by design).

**Blockers**

1. I1: rule 5's node-launcher clause needs the executable path, which `readProcessTree` does not return. Add the field (or a flag) to the port and to the it-4 fixtures.
2. I2: the plan has no record of stopped keys, and a start for a stopped key (a Vibe child that gets another message) is undefined: counted twice in `total` under one rule, not counted at all under the other, and never checked against the limit. Add a `stopped` set, define the start for a stopped key, state the limit, add the test.
3. M1: a slot dropped by the sweep or a reconcile while its subagent still runs is never counted again, because the reconcile adds only ids "never live in this launch". Let the reconcile add a listed id unless it was stopped.

The Minor findings m1 to m3 do not block. The owner's confirmation of points (a) to (c) belongs to the human review of this document.

Note: draft requiring expert validation.

Request: 16495b95-9261-4e2c-8a03-599b7583c46c

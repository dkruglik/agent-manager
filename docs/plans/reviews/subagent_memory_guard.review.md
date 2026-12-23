# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: pass

Round 8, checked on 2026-12-24 on branch `feature/subagent-memory-guard` at
`9058839`, by an agent that did not write the plan. No branch argument was given,
so spec ↔ code conformance (A4) was skipped. Three new independent skeptics (S1,
S2, S3) read the plan and the code without seeing each other's output or the
earlier reviews; a finding is confirmed at 2 of 3. Vibe was not run (its sign-in
has expired); its installed files were read.

None of the three skeptics found a Blocker, Critical, Important or Major finding.
Five Minor findings are confirmed; each is one sentence or one test. No blocker is
open.

Round 7 is closed. M1 (a stop processed before its own start) is fixed: a start
for a key in `stopped` has two cases told apart by `everLive`, each with an it-5
test, and S1 walked every order of stop, start, settled and reconcile without
finding one where the text gives no answer or two answers. The bind question is
settled in the same text. m1 to m5 of round 7 are addressed: a pane stop that has
begun is completed, a shell pane gets the soft-limit notification only, Codex is
matched by prefix with the same test as `server/src/runner.js:1418`, the Vibe
re-run is an assumption with a probe step, and a lost restart is a known limit.

Structure (A1, A5, A6) is sound: all 11 sections are present, `REQ-1` to `REQ-22`
are unique, each is worded in EARS style and has a Gherkin scenario, every quoted
scenario fragment of the traceability table exists in its REQ, every test file of
the table is listed in the named iteration, every iteration test names a REQ, the
frontmatter todos match the iteration headings one to one, the numbers agree
across sections, and the last iteration covers the README, an ADR, the release
guide, full verification and the manual runs. The code citations checked this
round hold (`runner.js:1385-1425`, `:1617-1618`, `:1664`, `:2386`, `:3830`;
`traces.js:3846-3868`; `index.js:1272`; `scripts/am-claude-approval-hook.sh:16-26`).

**Item the author kept, as asked:**

- `test-codex-fixture-name`: **accepted, not a finding.** 3/3. The plan says the
  fixtures prove the rules and not the real name, and states the consequence of a
  wrong name. S3 found a name the repository already treats as real:
  `server/test/repin.test.mjs:200` has a native Codex process named `codex-x64`.
  Using it in one it-4 fixture is part of m5 below.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

No finding of severity Blocker, Critical, Important or Major.

### Minor

**m1 `consist-guard-disabled-row`** — 2/3 (S1, S2), confidence high. Quote L232 (section 2): "`resourceGuard.enabled: false`: no signal, no pane stop, no deny." F2 step 4 (L475-477) and REQ-11 now say "A pane stop that has begun is completed even if the guard is disabled meanwhile", which includes a `SIGKILL` of the recorded descendants. The decision row lacks that exception, and no it-4 test covers it (the two disabled tests cover the grace and a guard disabled from the start).

**m2 `limit-fifo-direction`** — 2/3 (S1, S3), confidence medium. Quote L528-529: "removes the pending slot the start would have bound". Without a readable sidecar that is the oldest pending slot, which can belong to another spawn; that spawn is then uncounted until its own start arrives, and one more acquire can pass meanwhile. The first-in-first-out known limit says "The error is toward denying" (L207-208); for this case it is toward allowing, for a short time.

**m3 `notify-while-disabled`** — 2/3 (S2, S3), confidence medium. REQ-19 begins "WHILE the guard is enabled"; F1 step 6 (L436-437: "AM notifies the operator when the state turns `over-total`") and the "Guard disabled" row ("Sampling, counting and the API fields stay") do not say whether the total notification, or the soft-limit one of F1 step 3, is sent while `enabled` is false. No test covers it.

**m4 `flow-soft-notification-on-jump`** — 2/3 (S1, S3), confidence low. Quote L427: "At or above the soft limit the state is `over-soft`; the first time in a launch AM sends one operator notification". F1 step 3 names the states `ok` and `over-soft` only. A pane that goes from under the soft limit straight to over the hard limit is `over-hard` and never literally `over-soft`; the REQ-20 scenario expects the soft-limit notification there. One clause ("`over-hard` counts as at or above the soft limit") and a test of the jump close it.

**m5 `test-codex-prefix`** — 2/3 (S1, S3), confidence high. Quote L301-302: "or starts with an entry that ends in `*`". No test exercises the prefix form: the it-3 test covers which CLIs carry `processNames`, and the it-4 Codex fixtures use the exact name `codex`, so an exact-match implementation would pass every test. One it-4 fixture with the name `codex-x64` (`server/test/repin.test.mjs:200`) and an unrelated name that must not match would prove it.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| m1 to m5 | Minor | Minor | Minor | Minor | unanimous where raised |

## Unconfirmed (1/3, FYI)

- `flow-start-for-dropped-key` (S2, Minor). F4 step 1 gives cases for a key that is live and for a key in `stopped`. A key that is in `everLive`, not live and not in `stopped` (a Vibe child the sweep dropped, or one cancelled without `post_agent`, that then gets a message) falls under the general rule: it binds the oldest pending slot and raises `total` a second time. One sentence would align it with the reconcile and `seen` rules ("`total` rises only when the key is new to `everLive`").
- `flow-duplicate-start-after-late-start` (S3, Minor). After a stop processed before its start, the first start puts the key in `everLive` and leaves it in `stopped`; a second start for the same key would then take the "live before" case and record a slot for a subagent that has ended. Duplicate start events are not known to occur.
- `flow-settled-before-start` (S3, Minor, confidence low). The `settled` and the `start` of a background spawn come from separate hook processes; if `settled` is first, `alive` is one too low until the start is recorded.
- `ops-unparseable-settings-silent` (S3, Minor). A `settings.json` or `hooks.toml` that does not parse leaves the panes of that CLI without hooks; only a log line says so, and the API still shows `alive: 0` of 3. `unguardedAllows` covers only an unreachable AM.
- `flow-exit-clears-sets` (S2, Minor, confidence low). F4 step 8, REQ-8 and its test name the slots, `total` and `unguardedAllows` but not `everLive` and `stopped`; section 5 says both live "until the pane exits".
- `enforcer-nested-cli-exec` (S3, Minor, confidence low). "A nested CLI that an agent starts through its tool shell ... is not protected" (L336-337) does not hold when the tool shell replaced itself with that CLI: its parent is then the protected CLI and rule 4 protects it. Safe direction.
- `assume-wrong-name-codex-first-launch` (S1, Minor, confidence low). "on a first launch the CLI's children are protected" (L1183-1185) is true for Claude and Vibe; for Codex the root of a first launch is the node launcher, so only the native binary is protected and stage 1 works as usual.
- `flow-enforcer-sample-set` (S3, Minor, confidence low). The plan does not say whether the total target is chosen from one consistent set of samples per tick.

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
[ Shell ]   Memory 3.0 GiB · peak 3.0 GiB   [! Over budget]      (nothing is stopped; one notification, the soft-limit one)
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
- Whether notifications are sent while the guard is disabled (m3).
- The plan gives no place in the UI for the total across panes or for `unguardedAllows`; both are API fields only.
- The per-agent override has no UI in this version.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan, with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host. The fallback is written in it-8.
- A Vibe child's own tool calls fire `pre_tool` with the child's `session_id` and a `parent_session_id`: not probed (sign-in expired). it-7 probes it first and names the fallback.
- A cancelled Vibe child fires no `post_agent`: not probed, same reason.
- A Vibe child that gets another message fires `pre_agent` again with the same `session_id`: not probed; supported by Vibe's installed hook code; it-7 probes it and the plan says what changes if nothing fires.
- The command names for Cursor (`cursor-agent`) and Codex (the prefix `codex`) are right: not verified on this host. The Codex prefix is the test the runner already uses, and the repository's own test uses the name `codex-x64`. The consequences of a wrong name are written.
- `vibe-background` is a child of the app server with that process title: verified in Vibe's installed files.
- Claude writes a subagent's `meta.json` before `SubagentStart` often enough: not verified; the fallback is written.

**Open questions**

- For the owner, from the "Total limit" row of section 2: confirm the author's reading in points (a), (b) and (c); mockup 10 shows them. The plan marks them as not yet accepted; this is the one decision left for the human review of this document.
- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- Work items not checked: no GitLab project (by design).

**Blockers**

None. The Minor findings m1 to m5 and the unconfirmed remarks may be taken into the plan at the author's choice; none of them blocks.

The plan becomes consumable by `am-feature-impl` only after a human approves this review, including the owner's answer on points (a) to (c).

Note: draft requiring expert validation.

Request: dffa62d9-7bca-4578-86f1-4ea79166aa8b

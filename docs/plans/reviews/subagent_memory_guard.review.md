# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Round 2, checked on 2026-12-23 on branch `feature/subagent-memory-guard` at
`ed34a29`, by an agent that did not write the plan. No branch argument was given,
so spec ↔ code conformance (A4) was skipped. Three new independent skeptics (S1,
S2, S3) read the plan and the code without seeing each other's output or the
round-1 review; a finding is confirmed at 2 of 3. The main agent re-read the cited
code for every Critical and Important finding and for the one blocker that a
single skeptic raised.

Round 1 is closed: every confirmed finding of round 1 (C1-C3, I1-I13, M1, m1-m5,
m7) is addressed in the plan text, and every `file:line` the plan now cites points
at the code it names. Structure (A1, A5, A6) is sound: all 11 sections are
present, `REQ-1` to `REQ-22` are unique, each has a Gherkin scenario and a
traceability row whose test file an iteration lists, every iteration test names a
REQ, the frontmatter todos match the iteration headings one to one, and the last
iteration covers the README, an ADR, the release guide, full verification and the
manual runs.

The plan fails on the parts that are new in this revision: the total limit, the
endpoint's place in the existing request pipeline, the Vibe hook scope, and the
slot rules.

**m6 (round 1, kept by the author): overturned, no longer a finding.** S1 and S2
accept the author's reason, S3 raised nothing. The header (L43-47) now separates
the accepted decisions of section 2 from the plan as a whole, which "is a draft
until a clean `:check` and a human approval".

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added (the plan says so, L601).

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

Severity is the main agent's calibration; the skeptics' own ratings are in brackets.

### Critical

**C1 `flow-total-limit-cascade`** — 3/3 (S1 Critical, S2 Critical, S3 Critical), confidence high
- Quote, plan L169: "when the sum over all panes passes a total (default 4.5 GiB), AM runs the hard-limit action on the heaviest agent pane and denies new spawns until the sum is back under it"; L304: "The sampler adds up all panes."; L168: "A shell pane is sampled, marked and notified; AM never stops anything in it"
- Evidence: plan-internal (L304-311, L319-322). S3 measured this host: 11 idle `claude` processes hold 122-258 MB each, about 2.2 GB in sum, half of the default before any subagent or test run.
- What breaks: the sum counts shell panes, but only an agent pane can be the target. When a shell pane holds the excess, stage 1 and then stage 2 run on the heaviest agent pane, the sum stays over the total, the next agent pane becomes the target, and so on until every agent pane is stopped. Every spawn in every session is denied meanwhile. Nothing bounds this: no minimum pane size, no rule for "stopping this pane cannot bring the sum under the total", no test. REQ-19 and the it-4 test cover only the case where agent panes hold the memory.

**C2 `flow-vibe-hook-scope-parent`** — 2/3 (S1 Major, S3 Critical), confidence high
- Quote, plan L393: "The Vibe script applies the same test to its parent process."; L139-140: "Not observed: whether a child runs in the CLI process ... The design does not depend on either"; L821-822: "it-7's test ... proves it on the installed version."
- Evidence: the installed Vibe 3.2.7 starts a hook with `asyncio.create_subprocess_shell(..., start_new_session=True)` (`/opt/vibe/mistral-vibe/lib/python*/site-packages/vibe/app_server/_hook_process.py:275-282`; the main agent confirmed both lines). The Claude test works because Claude exports `CLAUDE_PID` (`scripts/am-claude-approval-hook.sh:19-26`); Vibe has no such variable.
- What breaks: the hook's parent can be the `sh -c` wrapper and not Vibe, so the test "parent is `AM_PANE_PID` or its direct child" can fail for every real hook. Each hook then exits 0 in silence and a Vibe pane spawns freely while showing 0 alive. The design also does depend on where a Vibe child runs: a child in its own process would be filtered out, so no start and no stop would arrive. The it-7 tests run the script against fixtures and cannot prove what the parent of a real hook is.

### Important

**I1 `enforcer-protected-set-launch-shapes`** — 2/3 (S1 Critical, S3 Important), confidence high
- Quote, plan L241-244: "the PTY root pid; plus, when the root's command name is `bash` or `sh`, every direct child of the root. This matches both launch shapes of section 1 and the existing check `pidIsPaneRootOrDirectChild` (`runner.js:1611`)."
- Evidence: `server/src/runner.js:1378-1383`. The existing check accepts the root and any direct child, whatever the root is called. `runner.js:1385-1389` documents a third shape: "Usually the npm launcher replaces the pane root and starts Codex's native binary as its direct child." With the bash fallback the native Codex is a grandchild.
- What breaks: in a Codex pane the root is a `node` launcher, so under the plan's rule the native Codex binary is an unprotected descendant and stage 1 can send it `SIGTERM`. The principle "stage 1 never signals them" (L190) is then false for one of the CLIs the hard limit covers. S3 adds that `cursor-agent` is a shell wrapper whose real CLI may be a grandchild.

**I2 `flow-vibe-live-slot-goes-stale`** — 3/3 (S1 Important, S2 Important, S3 Major), confidence high
- Quote, plan L371-374: "a live slot whose `lastSeenAt` is older than `staleSlotSecs` (default 1800) is dropped ... For Claude `lastSeenAt` is renewed from the roster's `lastWroteAt`"; L367-368: "a child that gets another message fires `pre_agent` again, which renews `lastSeenAt`"
- Evidence: `server/src/traces.js:3846-3848` (the roster answers `supported: false` for Vibe), plan L90-91.
- What breaks: a Vibe child that works longer than `staleSlotSecs` in one turn gets no renewal and loses its slot while it runs. Its later `post_agent` is a no-op. On the long unattended runs the plan exists for, a Vibe session can exceed the limit. The assumptions list (L823-825) names the stale rule only for a cancelled child.

**I3 `flow-pending-expiry-overshoot`** — 3/3 (S1 Major, S2 Important, S3 Important), confidence high
- Quote, plan L352-354: "With no pending slot (it expired while a permission prompt was open, or the acquire was unguarded) AM records the live slot all the same"; L284-285: "The count is exact either way"
- Evidence: plan-internal (L334-335, L417: `pendingSlotSecs` is 30, fixed).
- What breaks: a permission prompt open for more than 30 s drops its pending slot, further acquires are allowed, and the waiting subagent is then added with no limit check. `alive` passes the limit by the number of spawns allowed during the wait. REQ-6, the intended outcome (L142-143) and "exact either way" say the opposite, and the overshoot is not in "Known limits".

**I4 `assume-vibe-user-hooks-unprobed`** — 2/3 (S1 Important, S2 Important), confidence medium
- Quote, plan L138: "A project `.vibe/hooks.toml` loaded with `--trust`."; L399: "Vibe: AM appends its tables to `~/.vibe/hooks.toml`"
- Evidence: S1 found no `hooks.toml` in `~/.vibe` on this host; the only hooks file is the project one in this repository. The probes of section 1 used a project file.
- What breaks: it-7 and the Vibe half of REQ-6, REQ-7 and REQ-10 rest on a user-level file being loaded without a trust step. No probe and no listed test shows that. If it is not loaded, the Vibe guard does nothing.

### Major

**M1 `flow-claude-reconcile-nested-foreground`** — 2/3 (S2 Minor, S3 Important), confidence medium
- Quote, plan L364-366: "AM drops every live slot whose key is not in the list and that started more than 10 s ago."
- Evidence: plan-internal. The probe (L124-126) records `background_tasks` as "the subagents still running" for the main agent's `Stop`; it has no case of a foreground child under a background subagent.
- What breaks: if `background_tasks` lists only the background subagent, the reconcile drops its running foreground child and the count falls below the real number. Not verifiable from the repository; it needs one more probe.

**M2 `flow-fifo-binding-drift`** — 2/3 (S2 Important, S3 Important as part of its pending finding), confidence medium
- Quote, plan L283-285: "A start therefore binds the oldest pending slot of the session (first in, first out). The count is exact either way, because every pending slot and every live slot counts once."
- Evidence: plan-internal (L359-361). S1 notes the roster carries `toolUseId` (`server/src/traces.js:3864`), which would bind a Claude start to its own acquire exactly.
- What breaks: a pending slot that never starts (another hook denied the call, the prompt was refused) sits ahead of a real one. The next real start binds the dead slot, and the real pending slot stays for up to 30 s, so one subagent counts twice and a legitimate spawn can be denied. No test has a never-started slot ahead of a started one.

**M3 `trace-untested-new-rules`** — 2/3 (S1 Important and Major, S2 Important), confidence high
- Quote, plan L551: "Implementation: `scripts/am-spawn-guard-hook.sh`, entries and their own presence check in `installClaudeRepinHook`, `lastSeenAt` from the roster."
- Evidence: plan-internal, the test lists at L469-600. No test for: the roster renewal of `lastSeenAt`, its "at most once a minute" rule (L372, L786) and a roster that cannot be read yet (`traces.js:3846`); the 10 s rule of the reconcile (L365; the test at L526 has no slot younger than 10 s that must be kept); a start for a key that is already live (L355); the Vibe re-creation of a dropped slot (L367-368); the hook's `unguarded` post (L345-347; the it-6 test at L545 asserts the exit code only); the stage being cleared after a refused stop (L326-327); a Codex `total` from the roster (L451); 404 for an unknown agent on the override route (L435).
- What breaks: these rules decide when a live slot is dropped, and they can ship wrong while the traceability table is green. The plan also does not say what triggers the roster read.

**M4 `cfg-override-merged-validation`** — 2/3 (S1 Major, S2 Minor), confidence high
- Quote, plan L427-428: "missing keys fall back to the instance value. The same rules apply to the merged result."; L413: "`memoryTotalBytes` | ... | integer, at least `memoryHardBytes`"
- Evidence: plan-internal. The it-2 tests (L476, L480) build no merged result that breaks a rule.
- What breaks: an override hard limit above the instance total, or an override soft limit above the instance hard limit, has no stated outcome. Nor has a later `PUT /api/config` that makes a stored override invalid.

### Minor

**m1 `cfg-config-put-omit-vs-whole-resource`** — 2/3 (S1 Minor, S3 Major), confidence high. Quote L421-422: "A request that omits the key keeps the stored value, so a save from a client that does not know the key cannot reset the guard." Evidence: `server/src/index.js:2422` ("Whole-resource like everything else here: an omitted list is an empty one") and the `?base=` revision guard at `index.js:2426-2433`; `server/src/api-validation.js:130` lists the keys of `/api/config` and is not in "Changed files". The exception is a second rule beside the existing one, and the plan does not say that reading the stored value must happen inside the guarded commit.

**m2 `cfg-sample-interval-vs-grace`** — 2/3 (S2 Minor, S3 Minor), confidence medium. Quote L414: "`sampleIntervalSecs` | `5` | integer 2 to 300" against L317: "Next sample after the grace". Evidence: `server/src/runner.js:3904` (`DEFAULT_STOP_ALL_TIMEOUT_MS = 8000`). At 300 s a pane stays over its hard limit for up to five minutes before stage 2; the upper bound defeats the guard and no REQ bounds the time.

**m3 `req-9-unguarded-and-stale-run-id`** — 2/3 (S1 Minor, S2 Major), confidence medium. Quote L698-701: "or presents a run id that is not the pane's current one, THEN the spawn shall be allowed, the event logged, and, when AM receives the hook's `unguarded` event, counted in `unguardedAllows`" against L434: "stale run id answers `allow` with `counted: false`". The scenario covers the unreachable branch only, no test asserts the log line, and an `unguarded` event has no key, so a timed-out acquire that AM did record is counted twice.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| C2 | Major | — | Critical | Critical | S3 read the installed Vibe code; the failure disables the Vibe guard in silence |
| I1 | Critical | — | Important | Important | affects Codex and wrapper-launched CLIs, not Claude or Vibe |
| I3 | Major | Important | Important | Important | contradicts REQ-6 as worded |
| M1 | — | Minor | Important | Major | unverified either way; one probe settles it |
| M2 | — | Important | Important | Major | bounded by 30 s per event |
| m1 | Minor | — | Major | Minor | the web client sends the whole object, so only other clients meet the rule |

## Unconfirmed (1/3, FYI)

- `api-origin-required` (S3, Blocker). **Verified in the code by the main agent and listed under Blockers.** Quote L434: "No `from`: the caller is the pane itself, named by `:id` and proven by `runId`". Evidence: `server/src/operations.js:246-252` answers HTTP 400 `origin-required` to every POST, PUT, PATCH and DELETE under `/api/` without an origin; the middleware is mounted for the whole app at `server/src/index.js:433`; `AM_ALLOW_MISSING_ORIGIN` is the test-only way around it (`index.js:442`); the existing hook sends `?from=$AM_ID` (`scripts/am-claude-approval-hook.sh:46`). As planned, every hook call is refused, the hook reads a non-2xx as "unreachable" (L344-345) and allows, and the guard never counts or denies. A test server with the opt-out set would still pass. Each hook call also becomes an operation-log record written with `appendFileSync` (`operations.js:205`), four or more per subagent, which the plan does not weigh.
- `arch-spawn-guard-total-input` (S1, Important). `createSpawnGuard({ settings, clock })` (L254) gets no access to the sampler's total state, yet F3 step 4 and the it-5 test at L531 deny on it.
- `req-19-vs-disabled` (S2, Major). F3 puts `enabled: false` (step 3) before the total check (step 4); REQ-19 is unconditional and REQ-11 says no deny while disabled. No test has both.
- `req-18-enforcer-half-untested` (S1, Major). "take no enforcing action for that pane in that sample" (L757) is tested in the sampler (L491) and not in the enforcer.
- `req-8-partial` (S2, Major). REQ-8 clears "every slot, counter and memory state"; the test and scenario check `alive` only.
- `req-compound-wording` (S2, Major). REQ-4, REQ-7, REQ-11 and REQ-14 each hold three to five behaviours under one scenario.
- `assume-codex-key` (S2, Important). The Codex key is unchecked in a requirements file. The plan carries it as an assumption with a written fallback (L570-573).
- `install-vibe-toml-write` (S3, Major). "other tables are kept byte for byte" (L562) needs an append as text after a parse check; `smol-toml` is already a dependency (`server/package.json:29`) but a parse-and-write round trip does not keep bytes. The plan does not say which it means.
- `scope-agent-cli-predicate` (S1, Minor; also seen by the main agent). F2 lists the panes that are not agents (L307-309). `server/src/index.js:1272` already has `isAgentCli`, and `server/src/config.js:473` defines `fx`, which is not an agent and would be a hard-limit target.
- `req-16-cannot-fail-first` (S2, Minor). The REQ-16 test passes on today's code (`server/src/delegation-scan.js:29-40`), so it cannot show a failing run first. The plan should call it a regression guard.
- `enforcer-helper-processes` (S3, part of its protected-set finding). The CLI's own helpers (the persistent tool shell, MCP servers) are unprotected direct children and can be the stage 1 target.

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

Not run: no branch argument was given.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, not a committed design. Sole source: the plan text (sections 2, 6, 7, 8 and REQ-2, REQ-6, REQ-14, REQ-15, REQ-17, REQ-19, REQ-20).

**1. Terminal pane header, normal state (REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 0.9 GiB · peak 1.2 GiB
```

**2. Terminal pane header, over the soft limit (REQ-2, REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 1.6 GiB · peak 1.7 GiB   [! Over budget]
```

The mark carries the text "Over budget" for screen readers and does not rely on colour.

**3. Terminal pane header, a CLI that AM cannot count (REQ-15, L450-452)**

```
[ Cursor agent ]   Subagents not counted   Memory 0.4 GiB · peak 0.6 GiB
```

**4. Shell pane over its hard limit (REQ-20)**

```
[ Shell ]   Memory 3.0 GiB · peak 3.0 GiB   [! Over budget]      (nothing is stopped)
```

**5. Settings, a "Resource guard" group (section 7, REQ-17)**

```
Resource guard              [x] Enabled
Live subagents per agent    [ 3 ]        (1 to 32)
Memory, soft limit          [ 1.5 ] GiB  (marks the pane and notifies once per launch)
Memory, hard limit          [ 2.5 ] GiB  (agent panes: stops the heaviest child, then the pane)
Memory, total for all panes [ 4.5 ] GiB  (acts on the heaviest agent pane, denies new subagents)
Sample every                [ 5 ] s      (2 to 300)
Release a silent slot after [ 1800 ] s   (900 to 86400)
```

An invalid value shows the server's error on save.

**6. What the model reads on a denied spawn (L171-172)**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

**7. Operator notifications (F1, F2)**

```
Soft limit:  "<agent>: memory 1.6 GiB is over the 1.5 GiB budget."
Stage 1:     "<agent>: over 2.5 GiB. Stopped <command> (pid <n>, 1.8 GiB)."
Stage 2:     "<agent>: still over 2.5 GiB. The pane was stopped."
Total:       "All panes: 4.6 GiB is over the 4.5 GiB total. Acting on <agent>."
```

**8. API answer (L440-453, L437)**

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

- The notification wording in 7 and the labels in 1 to 5 are not in the plan; only the two deny texts in 6 and the text "not counted" are.
- The plan gives no place in the UI for the total across panes (`resourceGuard` on `GET /api/agents`) or for `unguardedAllows`; both are API fields only.
- The per-agent override has no UI in this version (L587-588).

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan (L816-828), with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host. The fallback is written in it-8.
- "Vibe exposes its own process id to a hook only as the hook's parent process": **doubtful**; the installed Vibe starts hooks through a shell in a new session. See C2.
- A cancelled Vibe child fires no `post_agent` and is dropped by the stale rule: not verified. The same rule also drops a live long-running child. See I2.
- Not listed in the plan, and needed: the user-level `~/.vibe/hooks.toml` is loaded without a trust step (I4); Claude's `background_tasks` lists a foreground child of a background subagent (M1).

**Open questions**

- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- New, for the owner: when shell panes hold the excess over the total, what should AM do: act on no pane and only notify, count agent panes only in the total, or keep the planned action with a bound? (C1)
- New, for the owner: is the default total of 4.5 GiB right, given that about 11 idle Claude panes already sum to 2.2 GB on this host? (C1)
- Work items not checked: no GitLab project (by design).

**Blockers**

1. `api-origin-required` (1/3, verified by the main agent): the spawn-guard endpoint is planned without `from`; the server refuses such a write with HTTP 400, the hook allows on a non-2xx, and the guard never acts. Send `?from=$AM_ID` as the existing hook does, or state and test an exemption, and add a test that runs without `AM_ALLOW_MISSING_ORIGIN`.
2. C1: the total limit can stop every agent pane in turn and deny every spawn while a shell pane holds the memory. Needs an owner decision and a bound.
3. C2 and I4: the Vibe hook scope test and the user-level hooks file are unproven on the installed Vibe. Probe both and write the scope rule from the result.
4. I1: the protected set does not cover the Codex launcher shape; use the existing checks (`pidIsPaneRootOrDirectChild`, `codexProcessPidTrusted`) or name every launch shape.
5. I2: a long-running Vibe child loses its slot while alive.
6. I3: an expired pending slot lets `alive` pass the limit; either re-check at start or state it as a known limit and correct REQ-6 and L284-285.
7. M1, M2, M3, M4: one more Claude probe (nested foreground child at `Stop`), the FIFO binding drift, the untested slot rules, and the merged-override validation.

Note: draft requiring expert validation.

Request: 89908589-a832-4b38-a290-931dbd4e9d2d

# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Checked on 2026-12-22 on branch `feature/subagent-memory-guard` at `2ee047a`, by an
agent that did not write the plan. No branch argument was given, so spec ↔ code
conformance (A4) was skipped. Three independent skeptics (S1, S2, S3) read the plan
and the code without seeing each other's output; a finding is confirmed at 2 of 3.
The main agent re-read the cited code for every confirmed finding of severity
Critical or Important.

Structure (A1, A5, A6) is sound: all 11 sections are present, `REQ-1` to `REQ-16`
are unique, each has a Gherkin scenario, the frontmatter todos match the iteration
headings one to one, and every `file:line` the plan cites points at the code it
names. The plan fails on design holes that the repository can already show, listed
below.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

Severity is the main agent's calibration; the skeptics' own ratings are in brackets.

### Critical

**C1 `api-override-route-missing`** — 3/3 (S1 Blocker, S2 Blocker, S3 Critical), confidence high
- Quote, plan L289: "`PUT /api/agents/:id` (existing update route) | per-agent override | Assumption: the existing session update route accepts a new validated key; it-2 confirms the route"
- Evidence: `server/src/index.js:3980-3985`. The only update route is `PUT /api/sessions/:id`; it reads `name` only and answers 400 "bad name" without it. `/api/agents/:id` has a GET (`index.js:1394`) and no PUT.
- What breaks: REQ-12 and it-2 have no route to store the override. The assumption is false today, so the plan must name the route and its validation, not leave it to it-2.

**C2 `api-config-put-drops-resourceguard`** — 2/3 (S1 Critical, S3 Critical), confidence high
- Quote, plan L288: "existing settings routes | read and write `resourceGuard` | same route and validation style as `agentPermissions`"
- Evidence: `server/src/index.js:2402-2425`. `PUT /api/config` rebuilds the settings from a fixed list of keys (`artifacts`, `jobs`, `archive`, `revive`, `agentPermissions`) and replaces the whole resource.
- What breaks: until `resourceGuard` is in that list and in the web settings client, any ordinary Settings save deletes it and the guard returns to defaults. No test covers "an unrelated settings save keeps `resourceGuard`".

**C3 `flow-reconcile-releases-live-subagent`** — 3/3 (S1 Critical, S2 Critical, S3 Major), confidence medium
- Quote, plan L244-246: "A slot whose subagent transcript has not been written for `staleSlotSecs` (default 900) and whose spawn tool call has a result in the parent transcript is released."
- Evidence: `server/src/traces.js:3835-3838`: "measured gaps between consecutive records inside a LIVE sub-agent run to 601s (p99 112s), so "silent means dead" is wrong several times an hour."
- What breaks: a background subagent gets its tool result at once, so the second condition is true from the start, and a live subagent that is silent for 900 s loses its slot. A 4th subagent then starts. The valid range allows `staleSlotSecs` of 60, far below the measured 601 s gap.

### Important

**I1 `flow-release-key-unknown`** — 3/3 (S1 Important, S2 Critical, S3 Critical), confidence medium
- Quote, plan L198-199: "A slot key is the CLI's own id for the spawn: Claude `tool_use_id`"; L543-544: "otherwise the key is `agent_id` joined through the roster's `toolUseId`"
- Evidence: `server/src/traces.js:3864` (`toolUseId` comes from the `meta.json` sidecar, written after the spawn). `spawn-guard.js` as designed (L177-180) has no `agent_id` mapping.
- What breaks: if `SubagentStop` does not carry the acquire key, every release is "an unknown key ... a no-op" (L242) and each slot is held for `staleSlotSecs`. After 3 spawns the session is denied for 15 minutes. The fallback join has no design and no test.

**I2 `flow-slot-leak-on-failed-spawn`** — 2/3 (S2 Critical, S3 Critical), confidence medium
- Quote, plan L233-234: "Below the limit: AM records the slot, raises `total`, answers `allow`."
- Evidence: plan-internal. F4 (L241-251) releases on the subagent-finished event, on reconcile, or on pane exit only.
- What breaks: a spawn that AM allowed but that never started (another hook denied it, the user refused the permission prompt, the agent type was invalid) produces no stop event. Its slot is held for `staleSlotSecs`, and `total` counts a subagent that never ran.

**I3 `consist-fail-open-vs-cannot-exceed`** — 2/3 (S1 Important, S2 Critical), confidence high
- Quote, plan L104-105: "a session cannot exceed the subagent limit or the memory budget"; L112: "allow the spawn and log it"
- Evidence: plan-internal, also L140 ("A guard fault ... never stops a run") and L237-238.
- What breaks: the accepted fail-open rule makes the subagent limit best effort, while the overview and the context promise a hard limit. Nothing shows the operator that a spawn was allowed because the guard was unreachable: the API fields and the header have no such count.

**I4 `consist-pane-budget-vs-container`** — 3/3 (S1 Important, S2 Important, S3 Major), confidence high
- Quote, plan L113: "soft 1.5 GiB, hard 2.5 GiB per pane"; L78-79: "The container's `memory.max` is 6 GiB."
- Evidence: plan-internal; S3 read `/sys/fs/cgroup/memory.max` = 6442450944.
- What breaks: three panes at 2.4 GiB each are under their own limit and over the container's. The kernel then kills a process of its choice, possibly the server. The host-wide limit is out of scope (L412), so the incident in section 1 is only partly covered, and the plan does not say so.

**I5 `flow-sigterm-no-escalation`** — 3/3 (S1 Important, S2 Important, S3 Critical), confidence high
- Quote, plan L217-218: "Re-read its start time; if it matches, send `SIGTERM`."
- Evidence: `server/src/runner.js:3821-3836`. The pane stop path has a SIGKILL escalation (`escalateStop`); stage 1 has none.
- What breaks: a child that ignores SIGTERM costs the whole pane 5 s later. Related, 1/3 (S3) but confirmed in the code by the main agent: `stop()` signals the PTY process only (`runner.js:3822`, `3834`), so a detached descendant survives stage 2 and keeps its memory.

**I6 `assume-cli-process-undefined`** — 2/3 (S1 Important, S3 Major), confidence high
- Quote, plan L216-217: "pick the descendant with the largest subtree memory that is not the CLI process and not an ancestor of it"
- Evidence: `server/src/runner.js:2386-2388`. A first launch is `exec <cli>` (the PTY pid is the CLI); a resumed launch is `<cont> || exec <run>` (the PTY pid is bash and the CLI is its child).
- What breaks: the plan never says how the enforcer finds the CLI process in the two shapes. REQ-3 and F2 step 5 depend on it, and a test with a fake tree passes whatever the real launch looks like.

**I7 `flow-stop-path-refuses-shared-codex`** — 2/3 (S1 Critical, S3 Major), confidence high
- Quote, plan L167-168: "`stopPane(sessionId)`; the real one is the existing stop path in `runner.js:3812`."
- Evidence: `server/src/runner.js:3812-3814`. `stop()` throws a 409 `codex-shared-stop-unsupported` for a bound shared Codex task.
- What breaks: stage 2 throws inside the sampler timer for those panes, and their memory is not under the PTY. The plan does not say whether the sampler skips them or how the enforcer handles the refusal.

**I8 `flow-hook-process-scope`** — 2/3 (S1 Important, S3 Major), confidence high
- Quote, plan L151: "scripts/am-spawn-guard-hook.sh   Claude hook: acquire on PreToolUse, release on SubagentStop"
- Evidence: `scripts/am-claude-approval-hook.sh:16-21`. The existing hook admits only the pane's own Claude process: "the guard filters other claude processes that inherit the global config".
- What breaks: the hook sits in the shared `settings.json` and every descendant inherits `AM_ID` and `AM_RUN_ID`. A `claude -p` that the agent starts through Bash takes slots of the pane, and its stop may never arrive. The Vibe hook in `~/.vibe/hooks.toml` has the same gap for a `vibe` run outside AM.

**I9 `req-disabled-deny-unspecified`** — 2/3 (S1 Important, S2 Blocker), confidence high
- Quote, plan L122: "`resourceGuard.enabled: false` turns off the hard limit and the deny"; L339: "with the guard disabled nothing is signalled"
- Evidence: plan-internal. F3 (L228-238) and REQ-6 (L452-456) never mention `enabled`; no it-5 test covers it.
- What breaks: the deny half of the switch has no flow step, no scenario and no test. REQ-6 says "shall answer `deny`" with no condition.

**I10 `req-12-deny-untested`** — 2/3 (S1 Important, S2 Blocker), confidence high
- Quote, plan L533: "REQ-12 | ... | `server/test/resource-guard-config.test.mjs`, `spawn-guard.test.mjs` | it-2, it-5"
- Evidence: plan-internal. The it-5 test list (L344-350) has no test with a per-session limit; the it-2 test (L320) covers the key merge only.
- What breaks: the REQ-12 scenario ("it is denied, and another session's 2nd spawn is allowed") is proven by no listed test.

**I11 `seq-probes-after-design`** — 3/3 (S1 Minor, S2 Major, S3 Major), confidence high
- Quote, plan L311-312: "Write the results into section 1 of this plan and fix F4 step 3 and the Vibe matcher."
- Evidence: plan-internal, L541-547. `claude --version` is 2.1.353 and `vibe --version` is 3.2.7 on this host, so the probes can run now.
- What breaks: the slot key, the release path and the Vibe matcher are approved before the facts they rest on are known, and it-1 then changes the plan after the human approval with no new check.

**I12 `flow-vibe-release-unspecified`** — 3/3 (S1 Important, S2 Major, S3 Major), confidence medium
- Quote, plan L248-250: "Reconcile, Vibe: a slot older than `staleSlotSecs` with no child process under the pane beyond the CLI is released. Assumption: it-1 confirms what evidence Vibe leaves"
- Evidence: plan-internal. The it-7 tests (L366-369) cover deny, fail-open and install; none covers a release. The it-6 list (L356-360) has no test that the Claude hook posts `release` on `SubagentStop` either.
- What breaks: a hook that never releases passes every listed test. If a Vibe subagent runs inside the CLI process, "no child process" is always true and the reconcile releases live slots.

**I13 `flow-codex-cap-static`** — 3/3 (S1 Critical, S2 Minor, S3 Major), confidence high
- Quote, plan L257-259: "The managed config sets `agents.max_concurrent_threads_per_session` to the instance limit at image build."
- Evidence: `Dockerfile:87` copies the static `codex-requirements.toml`; the file holds `[features]` and `[hooks]` only. `maxLiveSubagents` is a runtime setting (L270).
- What breaks: an operator's limit and the per-agent override never reach Codex; it stays at 3. REQ-13 says "the default limit", F6 says "the instance limit". The key is unchecked in a requirements file, it-8 may be dropped (L376-377), and REQ-13 and the overview still promise the cap.

### Major

**M1 `req-coverage-gaps`** — 2/3 (S1 Important, S2 Major), confidence high
- Quote, plan L223-224: "If stage 1 finds no eligible descendant (the CLI itself holds the memory), go to stage 2 on the next sample, not at once."
- Evidence: plan-internal. No REQ and no test for: F2 step 5 (above); F1 step 5 (a walk that fails entirely, L211-212); the `X-AM-Request: 1` rule on the new endpoint (L136); the settings route answering HTTP 400 (the it-2 tests at L317-320 are unit level); an unparseable Claude `settings.json` (REQ-10 has this test for Vibe only, L369); the "operator is notified" half of REQ-4.

### Minor

**m1 `req-5-absolute-toctou`** — 2/3 (S1, S2), confidence medium. Quote L448-449: "shall signal only processes that descend from a PTY it started and whose start time matches the sample". The check and `process.kill` are two calls; the window is small but REQ-5 states an absolute. Evidence: plan-internal, L166.

**m2 `req-deny-text-n`** — 2/3 (S1, S2), confidence medium. Quote L116: "with the real limit in place of 3" against REQ-6 L454: "`<n> subagents are alive`". The limit and the live count differ after an override is lowered. Evidence: plan-internal.

**m3 `req-alive-null-and-total`** — 2/3 (S1, S2), confidence medium. Quote L287: "`alive` is `null` where AM cannot count". `total` for Cursor is not defined (L82-83: "Cursor and Vibe subagents are not parsed"), the REQ-14 scenario covers Claude only, and the header (REQ-15) has no rendering for `null`. Evidence: plan-internal, L382-383.

**m4 `assume-notify-port`** — 2/3 (S1, S2; S3 noted it as a fact), confidence medium. Quote L169-170: "the real one is what `POST /api/notify` uses (`server/src/index.js:773`)". Evidence: `server/src/index.js:773-790`. The route is an inline handler with a limit of 6 per minute; the sender is `sendToAll`. The plan does not say which the port uses, or what happens with no subscribed device.

**m5 `trace-test-names-unresolved`** — 2/3 (S1, S2), confidence high. Quote L552-554: "the name of the existing Claude hook-install test file and of the Codex requirements test file is looked up in it-6 and it-8". Evidence: `server/test/repin.test.mjs:245` reads `codex-requirements.toml` and the same file covers `installClaudeRepinHook`; `web/src/components/` has no pane header component by that name (`TerminalPane.tsx`, `TracePane.tsx`, `Overview.tsx`). The rows for REQ-10 and REQ-13 do not resolve to a path.

**m6 `consist-it0-completed-on-draft`** — 2/3 (S1, S2), confidence high. Quote L7: "status: completed" against L43-44: "It is a draft until a different agent runs `:check` and a human approves that review." Evidence: plan-internal.

**m7 `artifact-final-iteration`** — main agent, structural check A5. Quote L390-393: "`README.md` ... a release guide in `docs/release_guides/`, `docs/development.md` for the hooks, todo statuses here, `npm run verify`, and the manual run of section 10." The last iteration names no ADR and gives no reason for leaving it out (fail-open, `/proc` sampling in place of a cgroup). The manual run (L402-406) tests the soft limit and not the hard limit.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| C1 | Blocker | Blocker | Critical | Critical | the plan marked it as an assumption; the fix is a route decision, not a redesign |
| I1 | Important | Critical | Critical | Important | depends on a probe result that is not known yet |
| I7 | Critical | — | Major | Important | affects shared Codex panes only |
| I9 | Important | Blocker | — | Important | a missing flow step and test, not a contradiction in behaviour |
| I10 | Important | Blocker | — | Important | a missing test |
| I13 | Critical | Minor | Major | Important | the plan already lets it-8 be dropped |

## Unconfirmed (1/3, FYI)

- `scope-shell-panes` (S1, Critical). "enforces two limits on every pane" (L3) includes shell panes: `server/src/config.js:329` defines `shell` as an ordinary CLI. A long build in a shell pane would lose its heaviest child and then the pane. The main agent confirmed the code fact; see the open questions.
- `rt-claude-subagents-in-process` (S3, Blocker). `scripts/am-claude-approval-hook.sh:17-18` says "In-process background subagents share CLAUDE_PID". Subagent memory is then the CLI's own, so stage 1 can reach only tool processes (test runner, language server, MCP server) and often goes straight to stopping the pane.
- `rt-hook-install-idempotence` (S3, Major). `installClaudeRepinHook` returns early when its known hooks are present (`runner.js:1530-1536`); the new entries need their own check. Panes already running at install time have no guard until relaunch.
- `perf-roster-per-sample` (S1, Important). F4 step 2 reads the roster "on each memory sample"; with `sampleIntervalSecs` of 1 that is one directory walk per pane per second on a bucket-backed data folder.
- `api-counted-field` (S2, Important). "`allow` with `counted: false`" (L286) is not in the declared answer shape.
- `api-from-param` (S2, Major). `?from=<id>` in the route (L286) is never explained.
- `state-soft-notified-reset` (S2, Important). The data model (L193) says the peak resets on a new launch and says nothing for `softNotifiedAt`.
- `rt-deny-retry-loop` (S3, Minor). The deny text says "then retry"; nothing limits a model that retries at once.
- `rt-3s-latency` (S3, Minor). A busy server makes every spawn wait up to 3 s and then allows it.
- `consist-restart-claim-scope` (S3, Major). "After an AM restart every pane is gone" (L121) holds for local PTYs (`runner.js:3928`); S1 verified it against `docs/session-revive.md`. Remote agents never have a local PTY.

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

Not run: no branch argument was given.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, not a committed design. Sole source: the plan text (sections 2, 6, 7, 8 and REQ-2, REQ-6, REQ-14, REQ-15).

**1. Pane header, normal state (REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 0.9 GiB · peak 1.2 GiB
```

**2. Pane header, over the soft limit (REQ-2, REQ-15)**

```
[ Agent name ]   Subagents 2 of 3 · 5 started   Memory 1.6 GiB · peak 1.7 GiB   [! Over budget]
```

The mark carries the text "Over budget" for screen readers and does not rely on colour.

**3. Pane header, a CLI that AM cannot count (L287)**

```
[ Cursor agent ]   Subagents — · — started   Memory 0.4 GiB · peak 0.6 GiB
```

**4. Settings, a "Resource guard" group (section 7)**

```
Resource guard            [x] Enabled
Live subagents per agent  [ 3 ]        (1 to 32)
Memory, soft limit        [ 1.5 ] GiB  (marks the pane and notifies once)
Memory, hard limit        [ 2.5 ] GiB  (stops the heaviest child, then the pane)
Sample every              [ 5 ] s
Release a silent slot after [ 900 ] s
```

A hard limit not above the soft limit is refused with an error on save.

**5. What the model reads on a denied spawn (L116)**

```
3 subagents are alive; wait for one to finish, then retry.
```

**6. Operator notifications (F1, F2)**

```
Soft limit:  "<agent>: memory 1.6 GiB is over the 1.5 GiB budget."
Stage 1:     "<agent>: over 2.5 GiB. Stopped <command> (pid <n>, 1.8 GiB)."
Stage 2:     "<agent>: still over 2.5 GiB. The pane was stopped."
```

**7. API answer (L287)**

```json
"resources": {
  "subagents": { "alive": 2, "total": 5, "limit": 3 },
  "memory": { "rssBytes": 966367641, "peakBytes": 1288490188,
              "softBytes": 1610612736, "hardBytes": 2684354560,
              "state": "ok", "sampledAt": "<time>" }
}
```

Grounding gaps in these artifacts (the plan does not say; the stakeholder should decide):

- The notification wording in 6 and the labels in 1 to 4 are not in the plan; only the deny text in 5 is.
- The plan does not say how a `null` count is shown (3), or that the settings have a UI at all (4): section 8 names the route only.
- The plan does not say where the per-agent override is edited.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan (L541-554), with their state after this check**

- Claude's `PreToolUse` carries a stable tool call id and `SubagentStop` carries the same key: not verified; see I1 and I11.
- Vibe's spawn tool name and its end-of-subagent event: not verified; see I12.
- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host; see I13.
- The existing session update route can carry the override: **false**; see C1.
- The existing test file names are looked up later: resolved here for the server (`server/test/repin.test.mjs`); see m5.

**Open questions**

- From the plan: a process that detaches from the pane's tree is not counted. Accept, or match by `AM_RUN_ID`?
- From the plan: should an `over-soft` pane also have new spawns denied?
- New: does the memory hard limit apply to shell panes and other panes that are not agent CLIs, or to agent CLIs only? (`scope-shell-panes`)
- New: if Claude subagents run inside the CLI process, is "stop the heaviest child" still the wanted first stage, given that it can only reach tool processes? (`rt-claude-subagents-in-process`)
- New: is a hard limit of 2.5 GiB per pane wanted with a 6 GiB container and no host-wide limit, or should the plan include a simple total? (I4)
- Work items not checked: no GitLab project (by design).

**Blockers**

1. C1: the per-agent override has no route; the plan names one that does not exist.
2. C2: `PUT /api/config` drops `resourceGuard` on any settings save.
3. C3: the Claude reconcile releases the slot of a live subagent.
4. I1, I11, I12: the slot key, the release event and the Vibe matcher are unknown. Run the it-1 probes before the plan is approved and write the release design from their results.
5. I2: a spawn that AM allowed but that never started holds its slot for `staleSlotSecs`.
6. I5, I6, I7: stage 1 has no escalation, "the CLI process" is not defined for the two launch shapes, and stage 2 throws for shared Codex panes.
7. I8: the hooks do not limit themselves to the pane's own CLI process.
8. I9, I10, M1: `enabled: false` for the deny, the REQ-12 deny scenario, and six behaviours have no test.
9. I3, I4, I13: the plan promises more than it delivers (a hard subagent limit, a memory guard for the host, a Codex cap that follows the setting). Correct the wording or the design.
10. Decisions for the human: the three new open questions above.

Note: draft requiring expert validation.

Request: 721d820d-ed50-4f32-bf1e-7b964f228d2d

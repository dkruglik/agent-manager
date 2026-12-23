# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Round 4, checked on 2026-12-24 on branch `feature/subagent-memory-guard` at
`186a096`, by an agent that did not write the plan. No branch argument was given,
so spec ↔ code conformance (A4) was skipped. Three new independent skeptics (S1,
S2, S3) read the plan and the code without seeing each other's output or the
earlier reviews; a finding is confirmed at 2 of 3. The main agent re-checked the
one Important finding against the plan text and the live process tree. Vibe was
not run (its sign-in has expired); its installed files were read.

The plan fails on **one** confirmed finding of severity Important. Everything
else confirmed is Minor.

Round 3 is closed. The five confirmed round-3 findings (I1, I2, M1, M2, m1) are
addressed, and the skeptics verified the new facts on this host and in Vibe's
installed files:

- Every Claude pane root has the command name `claude` (`ps`, `/proc/<pid>/comm`).
- `/usr/local/bin/vibe` is a Python launcher that replaces itself with `vibe-rs`
  (`vibe/cli/launcher.py:98`, `os.execvpe`), so `vibe-rs` is the pane root on a
  first launch and a direct child of bash when resumed, as the plan assumes.
- `vibe-app-server` sets that process title (`vibe/app_server/stdio.py:219`); it
  is 15 characters, the limit of a command name.
- A Vibe hook is started through `/bin/sh -c` with an `sh` left as its parent
  (S3 measured this with dash on this host), which is the shape F7 accepts.
- The hook time limits fit: 3 s for the acquire plus 1 s for the `unguarded`
  post, and 2 s for the other events, all under the 5 s entry timeout
  (`server/src/runner.js:1540`).

Structure (A1, A5, A6) is sound: all 11 sections are present, `REQ-1` to `REQ-22`
are unique, each has a Gherkin scenario and a traceability row whose test files
the named iterations list, every iteration test names a REQ, the frontmatter
todos match the iteration headings one to one, and the last iteration covers the
README, an ADR, the release guide, full verification and the manual runs.

**Items the author kept, as asked:**

- `flow-total-deny-no-recovery`: **accepted, not a finding.** 3/3. It is a stated
  known limit (L201-203) and the owner's decision of 2026-12-24 (L214).
- `ops-log-sync-append`: **accepted, not a finding.** 3/3. One synchronous append
  per hook call (`server/src/operations.js:205`), the same kind as the existing
  write traffic; F9 accepts the records. The data folder on this host is ext4.
- The five minor remarks: **confirmed as real and Minor** by all three skeptics;
  they are m1 to m5 below. S3 alone rates one of them (m5) Major.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Important

**I1 `enforcer-rule5-first-launch-vs-resumed`** — 3/3 (S1 Important, S2 Important twice, S3 Important), confidence high
- Quote, plan L306-308: "5. If rules 2 to 4 protect nothing beyond the root, every direct child of the root. This covers a CLI that node starts under a thread name, and any shape not recorded yet."
- Quote, REQ-3 scenario: "*Given* an agent pane over the hard limit with children of 1.8 GiB and 0.4 GiB under the CLI, *When* the sample runs, *Then* only the 1.8 GiB child and its own descendants get `SIGTERM`".
- Quote, known limits L188-189: "Stage 1 picks the unprotected process with the largest subtree. That can be a helper of the CLI (its tool shell with a test run under it, an MCP server)".
- Evidence: `server/src/runner.js:2386-2388` (a first launch is `exec <cli>`, a resumed one keeps bash as the root). On this host `ps -eo pid,ppid,comm --forest` shows each Claude pane as `claude` directly under the server, with its tool shells (`bash`) as direct children. `server/src/runner.js:1664`: after a breadcrumb `exactAgentPid` is that same root.
- What happens:
  - First launch. The root is the CLI. Rules 2 to 4 protect nothing beyond it, so rule 5 fires and protects every direct child of the CLI: its tool shell, an MCP server, a language server. Stage 1 can choose only processes below those.
  - Resumed launch. The root is bash and the CLI is its child. Rule 3 protects the CLI, rule 5 does not fire, and the CLI's direct children can be chosen with their whole subtree.
- What breaks:
  - The same pane gets a different hard-limit action depending on how it was launched. A heavy MCP or language server is stopped on a resumed pane; on a first launch it cannot be chosen, stage 1 finds nothing, and the whole pane is stopped on the next sample (F2 step 5).
  - A tool call that runs as a direct child of the CLI (a shell that replaces itself with the command) is unreachable on a first launch, with the same result.
  - The REQ-3 scenario holds for the resumed shape only, and the known limit at L188-189 holds for the resumed shape only. Section 2 ("stop the heaviest descendant that is not the CLI") describes neither exactly.
  - Rule 5 is written for "any shape not recorded yet", but it fires in the most common recorded shape.
  - No it-4 test shows it: the only rule-5 test is "with no process matching the CLI's names, every direct child of the root is protected" (L708).
- Direction for the fix (the author decides): let rule 5 apply only when no process on any path has a CLI name and `exactAgentPid` is unknown, so that a root that is itself the CLI protects nothing beyond itself; then state the one behaviour in section 1 and add an it-4 test for the first-launch Claude shape with a heavy direct child.

### Minor

**m1 `notify-total-flapping`** — 3/3, confidence high. Quote L409-410, F1 step 6: "the first time since it was last `ok`, AM notifies the operator once". A sum that hovers at the total notifies on every crossing; the soft limit avoids that with once per launch.

**m2 `cfg-override-limit-key-branch`** — 3/3, confidence high. Quote: "AM ignores that override's memory keys or its limit key (whichever broke)". `maxLiveSubagents` is valid from 1 to 32 whatever the instance values are, so no instance change can break it.

**m3 `doc-roster-wording`** — 3/3, confidence high. Quote, non-functional paragraph: "The roster is read at most once a minute per pane with live slots". F4 step 7 reads single transcripts through `readLastWrote`, not the roster.

**m4 `req-gherkin-gaps`** — 3/3, confidence high. Some tested branches have no scenario of their own (the sweep, the settled event, the kill of descendants that survive a pane stop). Every one has a named test. The REQ-20 traceability row also omits `pane-memory.test.mjs`, where it-3 lists two REQ-20 tests (L692-693).

**m5 `enforcer-kill-vs-sample-order`** — 3/3 (S1 Minor, S2 Minor, S3 Major), confidence medium. Quote L434: "First sample at least `killGraceSecs` after the signal". With the default interval of 5 s and the grace of 5 s, that sample can run in the same tick as the `SIGKILL`. If it runs first, a process that ignored `SIGTERM` is still counted and stage 2 stops the pane just before the kill would have freed the memory. The plan does not order the two.

**m6 `flow-total-second-heaviest-untested`** — 2/3 (S2 Minor, S3 Minor), confidence medium. Quote L417-418: "the total state is `over-total`, it is the agent pane with the largest tree, and its own sample is at or above its soft limit". With a per-agent override the largest agent pane can be under its own raised soft limit while a smaller one is over its soft limit; then nothing is stopped. That contradicts the sentence at L423-424 ("When no agent pane is at or above its soft limit, the total stops nothing") read the other way round, and no test covers the case.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| I1 | Important | Important | Important | Important | unanimous |
| m5 | Minor | Minor | Major | Minor | stage 2 is the planned outcome for a pane still over its limit; the loss is one grace period, and only for a process that ignores `SIGTERM` |

## Unconfirmed (1/3, FYI)

The first two are worth a line in the plan although they did not reach the quorum; the main agent finds both consistent with the plan text.

- `manual-3-override-refused` (S2, Major). Quote L865-866: "with the hard limit lowered to 600 MiB for one agent through the override route". The merged result must keep the hard limit above the soft limit, and the soft limit falls back to the instance value of 1.5 GiB, so the route answers 400 ("The override route refuses a body whose merged result breaks a rule", L612). Manual run 3 must set `memorySoftBytes` too. Verified against the plan text by the main agent; a one-line correction.
- `flow-lost-start-not-recovered` (S3, Important). Only the `start` event adds a live slot. The hook sends it "with a 2 s limit and exits 0 whatever happens" (section 8). If that post is lost, a background spawn's `settled` removes the pending slot at once and the running subagent is never counted; the reconcile "drops the others" and adds nothing, although the `Stop` payload names the running subagents. Letting the reconcile add listed ids it does not know would close it.
- `flow-reconcile-missing-list` (S2, Major). A `Stop` payload without `background_tasks` (a renamed field after a Claude update) reads as an empty list and drops every live slot older than 10 s at each turn end. The plan does not say the hook skips the post when the field is absent.
- `flow-seen-recreate-total` (S2, Major). "records the live slot if it has none" (F4 step 6): whether a slot re-created by `seen`, or by a second `pre_agent`, raises `total` again is not stated, and `alive` can pass the limit on this path too.
- `flow-sidecar-half-written-parent` (S2, Minor). `server/src/traces.js:3860-3865` reads a half-written sidecar as `parentAgentId: null`, which is the "main agent" state and not `'unknown'`. `readSidecar` must not reuse that tolerant read.
- `enforcer-chosen-subtree-with-cli-name` (S1, Minor). No it-4 test has a chosen subtree that contains a process named like the CLI (the plan says it is unprotected, L312-314).
- `vibe-hook-zero-sh` (S1, Minor). "its parent may be one `sh`": the it-7 test covers the chain with `sh` only. S3 measured that dash keeps the `sh` on this host, so the tested shape is the real one.
- `vibe-shared-app-server` (S3, Minor). Vibe has an experimental shared app server (`vibe/cli/launcher.py:41-47`), off on this host. With it on, every Vibe hook fails the ancestry test in silence; the plan names manual run 1 as the only check.
- `seq-it6-fixture-needs-running-hook` (S1, Minor). The fixture `claude-denied-spawn.jsonl` (L776-778) needs a server running the it-5 and it-6 code and a relaunched pane; the step is not written as a precondition.
- `flow-lost-stop-claude` (S3, Minor). A lost `stop` for a Claude child with a listed parent holds its slot until the sweep; stated for Vibe only.
- `todo-it3-text` (S2, Minor). The it-3 todo does not mention the total state, `processNames` or the `isAgentCli` move that it-3 now owns.
- `cfg-hook-limits-unlisted` (S2, Minor). Section 7 "Fixed in code" lists the 3 s limit and not the 1 s and 2 s ones.
- `api-memory-before-first-sample` (S2, Minor). `resources.memory` for a pane that has a host but no sample yet is not defined.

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
Memory, total for all panes [ 4.5 ] GiB  (denies new subagents and notifies; acts only on an agent pane over its soft limit)
Sample every                [ 5 ] s      (2 to 30)
Release a silent slot after [ 1800 ] s   (900 to 86400)
```

An invalid value shows the server's error on save.

**6. What the model reads on a denied spawn (section 2)**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

**7. Operator notifications (F1, F2)**

```
Soft limit:  "<agent>: memory 1.6 GiB is over the 1.5 GiB budget."
Stage 1:     "<agent>: over 2.5 GiB. Stopped <command> and its children (pid <n>, 1.8 GiB)."
Stage 2:     "<agent>: still over 2.5 GiB. The pane was stopped."
Total:       "All panes: 4.6 GiB is over the 4.5 GiB total. New subagents are denied."
```

**8. API answer (section 8)**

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
- The per-agent override has no UI in this version.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan, with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host. The fallback is written in it-8.
- A Vibe child's own tool calls fire `pre_tool` with the child's `session_id` and a `parent_session_id`: not probed (sign-in expired). it-7 probes it first and names the fallback.
- A cancelled Vibe child fires no `post_agent`: not probed, same reason.
- The command names for Cursor and Codex in `processNames` are right: not verified; a wrong name falls back to rule 5. The names for Claude and Vibe: **verified on this host**.
- A Vibe pane's root is `vibe-rs` on a first launch and bash with `vibe-rs` as its child when resumed: **supported by Vibe's installed launcher** (`os.execvpe`); it-7 records it live.
- Claude writes a subagent's `meta.json` before `SubagentStart` often enough: not verified; the fallback (oldest pending slot, parent `'unknown'`) is written.

**Open questions**

- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- Work items not checked: no GitLab project (by design).

**Blockers**

1. I1: rule 5 of the protected set fires on every first launch, so a first launch and a resumed launch of the same pane protect different processes; the REQ-3 scenario and one known limit hold for the resumed shape only, and no test covers the first-launch shape. Make the two shapes behave the same (or state the difference as intended), correct the REQ-3 scenario and the known limit to match, and add the it-4 test.

No decision of the owner is open. The Minor findings m1 to m6 do not block.

Note: draft requiring expert validation.

Request: 47016950-c39d-4852-be50-15a9be8a912e

# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Round 3, checked on 2026-12-24 on branch `feature/subagent-memory-guard` at
`eb56917`, by an agent that did not write the plan. No branch argument was given,
so spec ↔ code conformance (A4) was skipped. Three new independent skeptics (S1,
S2, S3) read the plan and the code without seeing each other's output or the
earlier reviews; a finding is confirmed at 2 of 3. The main agent re-checked the
confirmed Important findings on this host and in the code. Vibe was not run (its
sign-in has expired); its installed files were read.

Round 2 is closed. Every confirmed round-2 finding (C1, C2, I1-I4, M1-M4, m1-m3)
and the blocker `api-origin-required` are addressed in the plan text, and every
`file:line` the plan cites points at the code it names. Structure (A1, A5, A6) is
sound: all 11 sections are present, `REQ-1` to `REQ-22` are unique, each has a
Gherkin scenario and a traceability row whose test files the named iterations
list, every iteration test names a REQ, the frontmatter todos match the iteration
headings one to one, and the last iteration covers the README, an ADR, the release
guide, full verification and the manual runs.

What is left is narrow: five confirmed findings, none Critical. Two are Important.
Both concern the protected set of the hard limit, which this revision rewrote.

**Items the author kept, as asked:**

1. Pending-expiry overshoot as a stated known limit (round-2 I3): **accepted, no
   longer a finding.** 3/3 confirm. The limit is stated (L187-190), REQ-6 says the
   limit is "checked at the acquire only" (L868-870), a test pins it (L686), and
   the reason holds: `SubagentStart` fires after an allowed `PreToolUse` and cannot
   refuse (L115-116).
2. The Vibe probe that could not run: **accepted as an assumption with a written
   fallback** (L727-735, L1026-1031). 2/3 confirm, S2 and S3 with one reservation
   each. The reservation that reached the quorum is I2 below: it-4 depends on the
   same sign-in and says nothing about it.
3. Compound requirement wording outside REQ-7, REQ-9 and REQ-19: **accepted, not
   a finding.** 3/3: every branch of every compound REQ has a named test in its
   iteration; some branches have no Gherkin scenario of their own, which stays a
   remark (see `req-gherkin-gaps` under Unconfirmed).

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added (the plan says so, L789).

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

Severity is the main agent's calibration; the skeptics' own ratings are in brackets.

### Important

**I1 `enforcer-protected-set-exe-names`** — 2/3 (S1 Critical twice, S3 Critical and Important), confidence high
- Quote, plan L288-290: "the first process whose executable name (`/proc/<pid>/exe`, as `runner.js:1391` does, not the command name) is in the CLI's `processNames`"; L294-295: "`processNames` is a new optional field per CLI in `server/src/config.js` (`claude`, `codex`, `vibe-rs` and `vibe-app-server`, `cursor-agent`, and so on)"; L291-292: "A process with such a name whose parent is protected by rule 2 or 3 (`vibe-rs` and its `vibe-app-server`)."
- Evidence, read on this host by S1, S3 and the main agent:
  - Every running Claude pane has the executable `/data/home/.local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe`. The name is `claude.exe`; only the command name is `claude`.
  - `/opt/vibe/mistral-vibe/bin/vibe-app-server` starts with `#!/opt/vibe/mistral-vibe/bin/python`. It is a Python script, so its `/proc/<pid>/exe` is the Python interpreter. Only `vibe-rs` is a binary of its own (`/opt/vibe/mistral-vibe/lib/python3.14/site-packages/vibe/_bin/vibe-rs`).
  - `server/src/runner.js:1396-1411` compares the real path of the executable with the server's own node binary. It does not compare a name, so "as `runner.js:1391` does" is not what the plan's rule does.
  - `server/src/runner.js:1664` sets `host.exactAgentPid` only after a hook breadcrumb was validated, not at launch.
- What breaks:
  - Vibe: rule 3 protects `vibe-rs`, so the fallback for an unknown shape does not apply. Rule 4 cannot match the app server by executable name, so the app server is unprotected. It holds the agent loop and its tool shells, so it is the largest subtree, and stage 1 sends it `SIGTERM`. That is the CLI's own process, against section 3 (L227-228) and REQ-5.
  - Claude: rule 3 never matches. Before the first breadcrumb, rule 2 does not apply either. In the resumed shape (bash root, Claude as its child) the fallback then protects Claude but not its helpers, which is the intended result reached by accident. The plan presents rule 2 as generally available and does not state the window.
  - Cursor and Codex are launched through node or a shell wrapper; an executable-name match is doubtful there too. The plan lists those two names as an assumption (L1032-1034), not the Claude and Vibe ones.
- The it-4 fixtures would expose this, but the rule is wrong against facts that can be read today, and the Vibe fixture cannot be recorded yet (I2).

**I2 `seq-it4-vibe-fixture-before-sign-in`** — 3/3 (S1 Important, S2 Important, S3 Major), confidence high
- Quote, plan L648-650: "First record, read-only, the process tree of a live Claude pane and a live Vibe pane in the first-launch and the resumed shape"; L727-728: "**it-7-vibe-hook** - Precondition: the operator has signed Vibe in again (`vibe --setup`)."
- Evidence: plan-internal, also L152-153 ("the Vibe sign-in on this host expired on 2026-12-23").
- What breaks: it-4 comes before it-7 and needs a live Vibe pane. It names no precondition and no fallback fixture, as it does for Codex ("the two Codex shapes are written from `runner.js:1385-1389`"). The Vibe part of the test at L655 and rule 4 rest on that fixture, so it-4 cannot be finished as written.

### Major

**M1 `seq-config-fields-unowned`** — 2/3 (S1 Important, S2 Important), confidence high
- Quote, plan L264-265: "`server/src/config.js` (`processNames`, `isAgentCli`)"; L673: "Implementation: `memory-enforcer.js`."
- Evidence: `server/src/index.js:1272` (`isAgentCli` is a private constant there today); `processNames` exists nowhere in `server/src`. No iteration lists `config.js` in its implementation (L631-632, L646, L673).
- What breaks: the it-4 tests "a CLI without processNames is never a target" (L659) and the it-3 sampler need a field and a move that no iteration owns.

**M2 `flow-vibe-walk-name-basis`** — 2/3 (S1 Important, S3 Important), confidence medium
- Quote, plan L507-510: "The script walks up from its own process through `/proc`, over `sh`, `vibe-app-server` and `vibe-rs` only, to the topmost process of that run. ... A walk that meets another name first, or more than 6 steps, ends with no request."
- Evidence: the facts of I1. By executable name the app server is the Python interpreter; by command name it is `vibe-app-server`. Section 4 forbids the command name ("not the command name", L289) and F7 does not say which it uses.
- What breaks: the two halves of the design use different ways to name a process and the plan states neither choice. With the executable name the walk never sees `vibe-app-server` and every Vibe hook exits in silence. With the command name, a tool shell that Vibe starts as `sh` is passed over, so a nested `vibe -p` could reach the pane's own chain and take slots (REQ-22). The second case is not verifiable until Vibe is signed in; it belongs in the it-7 probe.

### Minor

**m1 `seq-it10-fixture-from-own-manual-run`** — 2/3 (S1 Important, S2 Minor), confidence high. Quote L780-781: "Its fixture is the transcript of a real denied spawn from manual run 1." against L788: "`npm run verify` and the manual runs of section 10." The fixture comes from a manual run of the same iteration, after the test that needs it. A denied spawn from a Claude pane is available from it-6 on. The same pattern is at L745, where a manual check stands in a "Tests first" list.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| I1 | Critical, Critical, Important | — | Critical, Important | Important | the it-4 fixture tests would fail and force the fix before any signal is sent in production |
| M1 | Important | Important | — | Major | one line per iteration fixes it |
| M2 | Important | — | Important | Major | one half is certain, the other needs the it-7 probe |
| m1 | Important | Minor | — | Minor | a regression guard; the fixture can come from it-6 |

## Unconfirmed (1/3, FYI)

Two of these are worth the author's attention although they did not reach the quorum; the main agent finds both consistent with the plan text.

- `enforcer-signal-one-pid-reparent` (S2, Important). "Stage 1: pick the unprotected descendant with the largest subtree memory ... send `SIGTERM`" (L398-399) signals one pid. When that pid is a tool shell or a test launcher, its workers are re-parented to PID 1 and leave the sampled tree. The pane then reads under the limit and the stage clears (L403-404) while the memory is still held and counted nowhere. The plan does not say whether the signal goes to the subtree.
- `flow-slot-kept-forever` (S3, Important). The reconcile keeps a slot "when its `parentKey` is unknown" (L466-467) and the sweep keeps a Claude slot when "the file cannot be read" (L481). A slot that started with no pending slot and whose transcript cannot be read is kept until the pane exits; three of them stop all spawns in that session. No bound is stated.
- `flow-parentkey-null-vs-unknown` (S2, Important). `null` means "the main agent" (L350) and "unknown" is a separate state (L447) with no stated representation. A first-in-first-out binding can give a nested subagent the main agent's `null`, and the next reconcile drops it. `server/src/traces.js:3860-3862` also exposes `parentAgentId`, which the plan does not read.
- `flow-total-target-stopped-under-hard` (S2, Major). Under the total, the heaviest agent pane over its soft limit stays "a target" after stage 1 if other panes hold the memory, so stage 2 stops it below its own hard limit, and the next pane over its soft limit follows. This reads as the accepted decision of 2026-12-24 (L207), but REQ-19 and the it-4 tests (L669-671) do not show that outcome.
- `flow-total-deny-no-recovery` (S3, Major). Over the total, every acquire in every session is denied until the operator closes panes. Stated as a known limit (L194-196). On this host 13 Claude panes sum to about 2.2 GiB of `VmRSS`, so the default is not reached today.
- `flow-vibe-fallback-limit-not-written` (S2, Important). If the it-7 probe fails, "the `seen` event is dropped" (L733) and every long Vibe child loses its slot after `staleSlotSecs`. The known limit that this produces is promised "in the same commit" (L734-735), not written now.
- `api-non-acquire-answer` (S2, Major). The answer shape (L578) is given for all seven events; what `decision` means for `start`, `stop`, `settled`, `seen` and `reconcile`, and what a hook does when one of them gets no answer, is not stated.
- `flow-pending-expiry-trigger` (S2, Major). Pending slots are expired "first" at the next acquire (L422-423); nothing expires them in a quiet session, so `alive` in the API can show a dead pending slot for longer than 60 s.
- `api-validation-new-routes` (S1, Major). `server/src/api-validation.js` is changed for `/api/config` only; how it treats the two new routes is not checked in the plan.
- `ops-log-sync-append` (S3, Minor). Each hook call is one `appendFileSync` to the operation log (`server/src/operations.js:205`), which has no rotation. F9 accepts the count of records and does not mention the synchronous write.
- `hook-timeouts-unspecified` (S3, Minor). The six Claude hook entries have no stated `timeout`; the existing entry sets one (`server/src/runner.js:1540`).
- `install-vibe-append-newline` (S3, Minor). Appending text to a `hooks.toml` that lacks a final newline joins the new table header to the last line.
- `vibe-marker-files` (S3, Minor). The `seen` marker files under `$TMPDIR` (L472-473) are never removed.
- `notify-total-flapping` (S2, Minor). The total notifies "the first time since it was last `ok`" (L383-384); a sum that hovers at the limit notifies on every crossing.
- `cfg-override-limit-key-branch` (S2, Minor). "ignores that override's memory keys or its limit key (whichever broke)" (L571-572): no instance change can break the limit key.
- `doc-roster-wording` (S2, Minor). "The roster is read at most once a minute" (L993-994) against F4 step 7, which reads single transcripts.
- `todo-text-behind` (S2, Minor). The it-5 todo (L21) lists "acquire, start, stop, reconcile"; the overview says the total "protects the container" while L194-196 says it reports and denies.
- `req-gherkin-gaps` (S2, Minor). The REQ-22 scenario is Claude only; some tested branches of REQ-4, REQ-7, REQ-11 and REQ-14 have no scenario of their own.
- `enforcer-kill-vs-sample-order` (S2, Minor). With a 5 s interval the first sample after the grace can run in the same tick as the `SIGKILL`.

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

**3. Terminal pane header, a CLI that AM cannot count (REQ-15, L594-596)**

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

**6. What the model reads on a denied spawn (L209-210)**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

**7. Operator notifications (F1, F2)**

```
Soft limit:  "<agent>: memory 1.6 GiB is over the 1.5 GiB budget."
Stage 1:     "<agent>: over 2.5 GiB. Stopped <command> (pid <n>, 1.8 GiB)."
Stage 2:     "<agent>: still over 2.5 GiB. The pane was stopped."
Total:       "All panes: 4.6 GiB is over the 4.5 GiB total. New subagents are denied."
```

**8. API answer (L584-597, L581)**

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
- The per-agent override has no UI in this version (L773).

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan (L1023-1040), with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified, no Codex binary on this host. The fallback is written in it-8.
- A Vibe child's own tool calls fire `pre_tool` with the child's `session_id` and a `parent_session_id`: not probed (sign-in expired). it-7 probes it first and names the fallback.
- A cancelled Vibe child fires no `post_agent`: not probed, same reason.
- The executable names in `processNames` for Cursor and Codex are right: not verified. **The names for Claude and Vibe, which the plan does not list as an assumption, are wrong on this host** (I1).
- Claude writes a subagent's `meta.json` before `SubagentStart` often enough: not verified; the fallback (oldest pending slot) is written.

**Open questions**

- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- For the author: should stage 1 signal the chosen process only, or its whole subtree? (`enforcer-signal-one-pid-reparent`, unconfirmed)
- Work items not checked: no GitLab project (by design).

**Blockers**

1. I1: the protected set matches executable names that do not exist on this host (`claude` is `claude.exe`; `vibe-app-server` is a Python script). As written, stage 1 can signal the Vibe app server. State the matching rule that works (for example the real path or the command name, with the reason it is safe here) and say what protects the CLI before the first breadcrumb.
2. I2: it-4 needs a live Vibe pane while Vibe is signed out. Give it the same precondition as it-7, or a written fixture, or move the Vibe shapes to it-7.
3. M1: name the iteration that adds `processNames` and moves `isAgentCli` to `config.js`.
4. M2: say whether the Vibe ancestry walk uses the command name or the executable, consistently with section 4, and add the nested `vibe -p` under an `sh` tool shell to the it-7 probe.

No decision of the owner is open.

Note: draft requiring expert validation.

Request: d4788363-6348-4c77-91f9-88bcb808f962

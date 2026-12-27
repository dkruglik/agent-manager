# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Pre-push check, on branch `feature/subagent-memory-guard` at `d588891`, compared
with `main` (merge base `8444176`, 105 commits, 74 files), by an agent that did
not write the plan. The last check ran at `8d3d36c`; since then 61 commits
built the Vibe hook (it-7), fixed blocker B1 and went through code review
rounds 4 to 19. The plan text changed by 243 lines added and 68 removed.

How the check ran:
- A structural read (A1, A5, A6).
- One requirements evaluator (A4). It gave a verdict for each of `REQ-1` to
  `REQ-22` and ran 15 test files.
- Three independent skeptics (S1, S2, S3). Each read the plan against the
  built code without seeing the others' output; a finding is confirmed at
  2 of 3. The main agent checked every confirmed finding against the plan
  and the code.

Not run: Vibe, a server started by hand and `npm run verify`. The verify ran on
`d588891` outside this check: 331 of 333 suites passed, and `removed-gemini-cli`
and `trace-images` fail on `main` too.

Why the verdict is fail:

1. Two confirmed Major findings, both stale plan text, not code:
   - The plan still describes the it-7 live probe as not run and its fallback
     as pending, in four places outside "Build status" (M1).
   - The only full-verify record is from `0ed06ea`, about 60 commits before
     the commit to be pushed (M2).

   Both are fixed by editing the plan through `:create`. No code change is
   needed.
2. Two known items still need a person, and the owner decides whether to push
   without them. They are not new findings:
   - `REQ-13`, the Codex cap (it-8). It needs an image change that has not
     been approved.
   - The four manual runs of it-10, including manual run 1 with AM's own hook
     in a live Vibe pane.

What holds:
- The code matches the plan's "Build status" wherever it was checked.
- 21 of the 22 requirements pass on tests the evaluator ran (264 tests, 0
  failures). The Vibe halves of `REQ-6`, `REQ-7`, `REQ-9`, `REQ-10` and
  `REQ-22`, Partial at `8d3d36c`, now pass. Those tests use the recorded it-1
  payloads and stand-in processes, not a live Vibe.
- The findings of the last check are answered, except two: M1 there
  reappears in a smaller form (M1 here), and m3 there is partly answered
  (M2 here).
- The operator's decision to remove the rule that read a Vibe pane as
  hook-silent again is carried out in the code and recorded in the plan. A
  Vibe pane is counted from its hook's first call until it is relaunched.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The
  roadmap link and the work items do not apply and were not checked.
- No capacity table is needed: the feature fetches from no external host.
- No privacy notice is needed: no personal data is added.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Major

**M1 `it7-probe-wording-stale`** — 3/3 (S1 Major, S3 Major, S2 Minor),
confidence high; checked by the main agent.

"Build status" (plan L70, L91-100) says the live probe of 2026-12-26 is done.
It confirmed:
- that a child's own tool calls carry the child's `session_id`, so the `seen`
  event holds;
- the process shape;
- that `AM_ID` is set.

Only three questions are open: a cancelled child, a message to a finished
child, and where Vibe shows a hook's stderr line. The hook posts `seen` as
built (`scripts/am-vibe-spawn-guard-hook.sh:97-100`). The plan says otherwise
in these places:

- **Frontmatter it-7, L26-28:** "Open: the live probe (a child's own tool
  calls, a cancelled child, a second message) and manual run 1 in a Vibe
  pane".
- **Section 1, L314-318:** "Not observed: … whether a child's own tool calls
  fire `pre_tool` with the child's `session_id`. The second probe could not
  run … it-7 starts with that probe".
- **Section 9 it-7, L1028-1029:** "Built 2026-12-26; the live probe is open.
  Precondition for the probe: the operator has signed Vibe in again
  (`vibe --setup`). First, read-only, the probe that could not run in it-1".
  It then gives the fallback "If a child's tool calls do not identify the
  child, the `seen` event is dropped". Section 9 it-1 (L889-891) also still
  says this probe "could not run and opens it-7".
- **Assumptions, L1344-1346:** "a Vibe child's own tool calls fire `pre_tool`
  with the child's `session_id` … (not probed; it-7 probes it first and names
  the fallback)". Also L1370-1371, "it-7 records it from a live pane" (the
  root shape), which the probe has recorded.
- **"Build status" itself, L82:** the heading "Consequences of it-7 being
  unprobed" sits over the bullets that report the probe.

A reader who stops before "Build status", or reads only the frontmatter,
takes a settled assumption as open and a fallback as possible. The release
guide (L133) and the README agree with "Build status". The other open
assumptions (a cancelled child, a second message, L1347-1357) are correctly
still open.

Fix through `:create`: mark the `seen` assumption and the root-shape
assumption as confirmed on 2026-12-26. Reduce the open probe to the three
questions in the frontmatter, section 1, section 9 (it-1 and it-7) and the
Assumptions. Rename the L82 heading.

**M2 `verify-record-stale`** — 3/3 (S1 Major, S3 Major, S2 Minor; the
structural read found the same), confidence high; checked by the main agent.
- **Frontmatter it-10, L36:** "Full npm run verify on 0ed06ea: 328 of 330
  suites pass".
- **"Build status", L72:** "Full `npm run verify` on `0ed06ea` (2026-12-25):
  328 of 330 suites pass".

The branch is at `d588891`, after the Vibe build and review rounds 10 to 19.
The full verify there gave 331 of 333, with the same two failures as `main`,
and the plan does not record it (grep for "331" finds nothing). The
definition of done (`.claude/rules/00-governance.md`, "Verify parts") requires
the full suite on the final commit before push. The code is fine; only the
record is out of date.

Fix: record the run on `d588891` (or on the final commit) in the frontmatter
and in "Build status".

### Minor

**m1 `build-status-date`** — 2/3 (S1, S3), confidence high. The heading at
L60 reads "## Build status (2026-12-26)". The section holds the operator's
decision of 2026-12-27 (L123, "Tried and removed after review round 18
(operator's decision, 2026-12-27)").

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| M1 | Major | Minor (the L82 heading only) | Major | Major | four places in the body contradict "Build status" on a settled assumption and a fallback |
| M2 | Major | Minor | Major | Major | the pre-push gate's own evidence is stale; the fix is one line in two places |
| m1 | Minor | not raised | Minor (as part of M2) | Minor | a date in a heading |

## Unconfirmed (1/3, FYI)

Each item below was raised by one source only. Where the main agent checked
it, the note says what was found.

**From S1**
- `test-list-stop-retry` (Major by S1).
  - Plan L953 quotes the test "a stop that throws is logged and the stage
    stays marked: stage 1 does not run again for that launch".
  - That test exists under that name (`server/test/memory-enforcer.test.mjs:316`),
    and S3 found F2 step 6 consistent with the code.
  - Only "for that launch" is loose: a pane that was given up and then
    recovered is guarded again (`memory-enforcer-lifecycle.test.mjs:159`).
- `give-up-trigger-wording` (Minor).
  - "Build status" item 3 says the pane is given up "after the second
    failure".
  - The code also gives up when the second stop was sent and the pane did not
    end (`server/src/memory-enforcer.js:238`, the text "stopping the pane did
    not end it").
- `total-stale-extra-case` (Minor). The list total also carries `stale` when
  panes exist and none has ever been sampled (`server/src/agent-resources.js:118`).
  Item 4 does not say so.
- `header-width-wording` (Minor).
  - Item 9 says "Under 760 px".
  - The rule is a container query on the pane header (`web/src/styles.css:1122`),
    not the viewport, and there are further steps at 520 px and 260 px.

**From S2**
- `readme-each-turn` (Minor).
  - `README.md:394-395` says "which it does at the start of each turn", and
    `server/src/agent-resources.js:69-70` says "Vibe calls at the start of a
    turn".
  - Both are true of the hook but could read as the removed rule. This is
    outside the plan.
- `restart-keeps-counts` (Minor). Disproved by the main agent: a server
  restart ends every local pane (`README.md:261-262`), so no Vibe pane
  outlives the guard's in-memory state.

**From S3**
- `api-table-omits-hello` (Minor).
  - The section 8 table (L852) lists the events without `hello`.
  - The route accepts `hello` (`server/src/api-validation.js:140`), and the
    guard handles it (`server/src/spawn-guard.js:196-197`).
- `hook-silent-spec-absent-from-body` (Minor). Sections 6 and 8 name
  `hook-silent` but define it only through "Build status" (L101-106,
  L123-127).
- `detail-field-missing-from-api-section` (Minor). `subagents.detail`
  (`server/src/agent-resources.js:82-84`) is in "Build status" (L113-114) only,
  not in the section 8 JSON.
- `section-3-additive-wording` (Minor, low).
  - Section 3 says "AM never rewrites or removes a hook it did not write".
  - The Vibe installer replaces `hooks.toml` through a temp file and a rename
    (`server/src/vibe-spawn-guard-install.js:42-56`). It keeps the bytes, the
    mode and a link.
- `sweep-undercount-note` (note). F4 step 7 states the limit on a quiet Vibe
  child. With the re-silence rule removed, nothing flags it. This is
  consistent with the operator's decision.

**From the structural read and the evaluator**
- The traceability row for `REQ-8` (L1323) names
  `vibe-spawn-guard-hook.test.mjs`, which holds no pane-exit scenario. The
  exit cases are in `spawn-guard.test.mjs`, the relaunch test in
  `spawn-guard-http.test.mjs`, and `vibe-spawn-guard-install.test.mjs`.
- The quoted scenario phrases for `REQ-1` ("600 MiB") and `REQ-19` ("the 1.6
  GiB pane is the only target") are scenario text, not test titles. The tests
  hold the behaviour with other figures.
- `REQ-6`, Vibe half: no single test denies a Vibe spawn end to end through
  the real route. The hook with a stub AM and the route accepting the Vibe
  bodies are tested separately.
- it-10 does not name the roadmap's absence. The Assumptions section does
  (L1388).

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

21 Match · 0 Partial · 1 Missing · 0 not verifiable · Extra listed below.
Line numbers are for the files at `d588891`.

| REQ | Criterion | Evaluator | Mapped | Evidence | Test result |
|---|---|---|---|---|---|
| REQ-1 | Sample the whole tree; current and peak per launch | PASS | Match | `server/src/pane-memory.js:95-96` | `pane-memory.test.mjs` 22 of 22 |
| REQ-2 | Over soft: `over-soft`, one notice per launch | PASS | Match | `pane-memory.js:55-56` | `pane-memory.test.mjs`, pass |
| REQ-3 | SIGTERM the heaviest unprotected subtree, SIGKILL after 5 s | PASS | Match | `server/src/memory-enforcer.js:15`, `:128-138`, `:107`; `server/src/protected-set.js:52` | `memory-enforcer.test.mjs` 27 of 27 |
| REQ-4 | Stage 2 stops the pane and notifies | PASS | Match | `memory-enforcer.js:183-190`, `:153-160` | `memory-enforcer.test.mjs`, pass |
| REQ-5 | Only own descendants, never protected, start time re-read | PASS | Match | `memory-enforcer.js:68-70`; `protected-set.js:25` | `memory-enforcer.test.mjs`, pass |
| REQ-6 | Deny at the limit with the exact text; allow and a pending slot below it | PASS | Match | `server/src/spawn-guard.js:18`, `:68-80`; `scripts/am-vibe-spawn-guard-hook.sh:115-125` | `spawn-guard.test.mjs` 39; `spawn-guard-http.test.mjs` 14; `claude-spawn-guard-hook.test.mjs` 13; `vibe-spawn-guard-hook.test.mjs` 26; all pass |
| REQ-7 | Slot rules of F4 | PASS | Match | `spawn-guard.js:15`, `:83-103`, `:145-168`; `server/src/spawn-guard-sync.js:5`, `:46` | `spawn-guard.test.mjs`; `vibe-spawn-guard-hook.test.mjs` (start, stop, `seen`); pass |
| REQ-8 | Pane exit clears slots, counters and memory | PASS | Match | `server/src/runner.js:2803-2805`, `:2668` | `spawn-guard.test.mjs`; `spawn-guard-http.test.mjs` (relaunch: hook-silent until the new launch calls, old run id ignored); `vibe-spawn-guard-install.test.mjs` (marker folder) |
| REQ-9 | Fail open after 3 s, `unguarded` once; stale run id: allow, `counted: false`, logged | PASS | Match | `spawn-guard.js:139-142`, `:189-194`; `am-vibe-spawn-guard-hook.sh:116-119` | Claude and Vibe hook tests, `spawn-guard.test.mjs`, `spawn-guard-http.test.mjs`; pass |
| REQ-10 | Hooks added without touching others; idempotent; unparseable file left alone | PASS | Match | `server/src/vibe-spawn-guard-install.js:68-110`; Claude install in `runner.js` | `vibe-spawn-guard-install.test.mjs` 34; `repin.test.mjs` PASS lines |
| REQ-11 | Defaults; 400 for invalid; keep last good; disabled does nothing | PASS | Match | `server/src/resource-guard-config.js:4`, `:66`, `:98`; `server/src/index.js:2490`, `:2515-2539` | `resource-guard-config.test.mjs` 19; `resource-guard-api.test.mjs` 31; pass |
| REQ-12 | Per-session override | PASS | Match | `index.js:4100-4108`; `resource-guard-config.js:159` | `spawn-guard.test.mjs`; `resource-guard-api.test.mjs`; pass |
| REQ-13 | Codex cap of 3 threads | FAIL | Missing | `codex-requirements.toml` unchanged, no `agents` key | None. Known open item: it-8 needs an image change that was not approved |
| REQ-14 | API fields on the list and on one agent | PASS | Match | `server/src/agent-resources.js:61-110`, `:114`; `index.js:1406` | `agent-list.test.mjs` PASS checks; `resource-guard-api.test.mjs` real routes |
| REQ-15 | Header texts; mark not by colour alone | PASS | Match | `web/src/paneResources.ts:38-43`; `web/src/components/PaneResources.tsx:27` | `web/test/paneResources.test.mjs` 14 (includes the accessible name) |
| REQ-16 | A denied spawn does not change a notify delegation | PASS | Match | fixtures `claude-denied-spawn.jsonl`, `vibe-denied-spawn.jsonl` | `delegation-pipeline.test.mjs` 5 |
| REQ-17 | `PUT /api/config` stores and keeps the guard; Settings reads and saves it | PASS | Match | `index.js:2515-2539`; `web/src/components/ResourceGuardSettings.tsx`; `web/src/lib/settingsSaves.ts` | `resource-guard-api.test.mjs`; `resourceGuardSettings.test.mjs` 6; `guardPlaceholderSaves.test.mjs` 18 |
| REQ-18 | A failed walk keeps the last sample, no action, one log line | PASS | Match | `pane-memory.js:63` | `pane-memory.test.mjs`; `memory-enforcer.test.mjs`; pass |
| REQ-19 | Total limit: deny, one notice per 10 minutes, one target | PASS | Match | `pane-memory.js:12`, `:38-49`; `memory-enforcer.js:84`; `spawn-guard.js:17`, `:76` | `memory-enforcer.test.mjs`; `pane-memory.test.mjs`; `spawn-guard.test.mjs`; pass |
| REQ-20 | No action in a non-agent pane; a refused stop is logged | PASS | Match | `memory-enforcer.js:32`, `:143-190` | `memory-enforcer.test.mjs`, pass |
| REQ-21 | Refuse without the header, without `from`, or with a foreign `from` | PASS | Match | `index.js:4114-4116`; `am-spawn-guard-hook.sh:47-50`; `am-vibe-spawn-guard-hook.sh:67-70` | `spawn-guard-http.test.mjs`; both hook tests; pass |
| REQ-22 | Hooks post nothing outside the pane's own CLI | PASS | Match | `am-spawn-guard-hook.sh:27-33`; `am-vibe-spawn-guard-hook.sh:47-51` | Claude and Vibe hook tests with stand-in processes; pass. Live Vibe: manual run 1 |

Tests run by the evaluator, one file at a time, all with 0 failures:

| Area | Files (tests passed) |
|---|---|
| Server | `pane-memory` (22), `memory-enforcer` (27), `spawn-guard` (39), `spawn-guard-http` (14), `claude-spawn-guard-hook` (13), `vibe-spawn-guard-hook` (26), `vibe-spawn-guard-install` (34), `repin`, `resource-guard-config` (19), `resource-guard-api` (31), `agent-list`, `delegation-pipeline` (5) |
| Web | `paneResources` (14), `resourceGuardSettings` (6), `guardPlaceholderSaves` (18) |

The skeptics ran no tests.

**Extra (behaviour in the diff that no REQ specifies).** Each item is recorded
in "Build status".

Added since `8d3d36c`:
1. The installer's refusals (`AM_VIBE_SPAWN_GUARD=0`, a server inside a pane,
   a data folder in the temp folder) and its skips:
   - AM tables that name another script, partial table sets, and `hooks`
     that is not an array of tables;
   - it keeps the file's mode and a link, and checks just before the rename;
   - a skip reaches the pane as `hook-not-installed` with `detail`.

   Code: `vibe-spawn-guard-install.js:68-130`, `runner.js:1662-1671`.
2. `hello` and `hook-silent`: until a call of the current launch, a Vibe pane
   reads "not counted". After that it is counted until relaunch.
   - Code: `spawn-guard.js:23`, `:180`, `:195-197`; `agent-resources.js:70-75`.
   - The operator's decision. The removed re-silence rule leaves nothing in
     the code.
3. A private marker folder per launch for `seen`:
   - it is removed on exit;
   - the folders of dead servers are swept at start;
   - `seen` is posted at most once per 5 minutes.

   Code: `vibe-spawn-guard-install.js:133-165`; `runner.js:2634`, `:2665`,
   `:2668`; `am-vibe-spawn-guard-hook.sh:87-93`.
4. The placeholder save rules of the measure-only state (echo kept, ambiguous
   edit refused with 400), on the server and in the client store
   (`index.js:2375-2392`; `web/src/lib/settingsSaves.ts`). This is B1's fix.

From earlier, unchanged: the measure-only state with its 30 s re-read; the
stop outcomes with retry, give-up and the notice cap; `stale` memory, and a
pane that leaves the total after 3 failed samples; `hook-tools-missing`; the
256, 1024 and 64 caps; the 60 s Codex total cache; loopback test servers.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, not a committed design. Its only source is the plan
text: sections 2, 6, 7, 8, "Build status", REQ-2, REQ-6, REQ-14, REQ-15,
REQ-17 and REQ-19.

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

After the first call the pane shows mockup 1, until it is relaunched. A hook
that stops working later in the launch keeps showing its last counts.

**4. A Claude or Vibe pane whose hook is not installed (section 8, "Build status" items 5 and 2)**

```
[ Agent name ]   Subagents not counted: the spawn hook is not installed   (tooltip: the server's reason)
```

**5. Settings, the "Resource guard" group, measure-only state (section 7, REQ-17)**

```
Resource guard   [ ] Enabled
! The stored resource guard settings are not valid; the guard only measures. (problem note)
Live subagents per agent [ 3 ]  ...   (saving an edited limit with Enabled off is refused)
```

**6. What the model reads on a denied spawn (section 2)**

```
3 subagents are alive; wait for one to finish, then retry.
Host memory is over its limit; wait, then retry.
```

Grounding gaps (the plan does not say; the stakeholder should decide):
- The labels in 1 to 5 are not in the plan. Only the deny texts in 6, "not
  counted" and the reasons are.
- The plan gives no place in the UI for the total across panes or for
  `unguardedAllows`. Both are API fields only.
- The per-agent override has no UI in this version.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan, and their state after this check**

| Assumption | State |
|---|---|
| A Vibe child's own tool calls carry the child's `session_id` | Confirmed by the live probe of 2026-12-26 ("Build status" L91-98). The plan's Assumptions section has not caught up (M1) |
| A Vibe pane's root shape | Recorded by the same probe (M1) |
| A cancelled Vibe child fires no `post_agent` | Not probed; open |
| A finished child that gets another message fires `pre_agent` again | Not probed; open |
| Where Vibe shows a hook's stderr line | Not observed; open |
| The Codex requirements file accepts the `agents` key | Not verified; it-8 is not built |
| The command names for Cursor and Codex | Not verified on this host |
| Claude writes `meta.json` before `SubagentStart` often enough | Not verified; the oldest-pending fallback is built |

**Open questions**

- For the owner, confirm the items "Build status" marks as decided in the code
  (L215-218): measure-only at start, give-up after a second failed stop, three
  failed samples take a pane out of the total, and the 256 cap.
- For the owner: confirm the "Total limit" points (a) to (c) of section 2.
- From the plan (does not block): should an `over-soft` pane also have new
  spawns denied?
- Work items: not applicable; there is no GitLab project, by design.

**Blockers**

1. **M1, the plan body on the it-7 probe.** Edit the plan through `:create`;
   no code change is needed.
2. **M2, the full-verify record.** Record the run on `d588891`, or on the
   final commit.

**Known items that need a person.** These are not findings of this check;
the owner decides whether to push without them:
- `REQ-13`, the Codex cap (it-8). It needs an image change that has not been
  approved.
- The four manual runs of it-10 in a deployed Agent Manager. They include
  manual run 1 with AM's own hook in a live Vibe pane, which is also the
  first live check of the Vibe halves of `REQ-6`, `REQ-9` and `REQ-22`.

After blockers 1 and 2 are fixed, a `:check` re-run should pass on the plan
text. The plan and its implementation may go to `am-feature-impl` for a push
only after a human approves this review, including the decision on the known
items above.

Note: draft requiring expert validation.

Request: c073996c-69f2-4975-bad8-5bcfd446d407

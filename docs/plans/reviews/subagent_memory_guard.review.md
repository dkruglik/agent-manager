# Review — docs/plans/subagent_memory_guard.plan.md (:check)

Verdict: fail

Pre-push check, on branch `feature/subagent-memory-guard` at `8d3d36c`, compared
with `origin/main` (merge base `8444176`, 44 commits, 60 files), by an agent that
did not write the plan. Spec ↔ code conformance (A4) was run: one requirements
evaluator gave a verdict for each of `REQ-1` to `REQ-22` and ran the tests. Three
independent skeptics (S1, S2, S3) read the plan against the built code without
seeing each other's output or any earlier review; a finding is confirmed at 2 of 3.
Vibe was not run and no server was started by hand.

Why the verdict is fail:

1. One blocker is open and touches two requirements: in the measure-only state a
   save from the Settings page stores the guard switched off (`REQ-17`, and the
   state itself against `REQ-11`). It is recorded, documented as a known limit,
   and deliberately not fixed; it needs the owner's decision.
2. `REQ-13` is not built, and the Vibe half of `REQ-6`, `REQ-7`, `REQ-9`, `REQ-10`
   and `REQ-22` is not built. This is as expected (it-7 and it-8 are blocked), but
   shipping without them is a scope decision nobody has recorded.
3. The plan body is out of date as a specification in three places that matter
   (confirmed Major findings M1 to M3): it still describes the Vibe hook and the
   Codex cap as delivered, and the built enforcer and settings keeper behave
   differently from the plan text.
4. The four manual runs of it-10 were not run.

Nothing in this check is a new defect in the code. Every suite the evaluator ran
passed. Conformance: 13 Match, 8 Partial, 1 Missing, 17 Extra.

Tests run by the evaluator, one named suite at a time, all exit 0. Server:
`pane-memory.test` (22 of 22), `pane-memory-loop` (11), `proc-tree` (11),
`memory-enforcer.test` (27), `memory-enforcer-exits` (16), `memory-enforcer-giveup`
(5), `memory-enforcer-lifecycle` (16), `spawn-guard.test` (35), `spawn-guard-slots`
(9), `spawn-guard-http` (7), `spawn-guard-install` (4),
`claude-spawn-guard-hook.test` (13), `claude-spawn-guard-hook-env` (5),
`claude-probe-guard` (2), `resource-guard-config` (13), `resource-guard-api` (24),
`agent-list`, `delegation-pipeline` (4), `repin.test`, `messengers-claude-hook`,
`local-install`. Web: `paneResources` (11), `resourceGuardSettings.test` (6),
`resourceGuardSettings.browser` (4), `lazyPanels` (16), `saveRaces`. Not run: the
whole suite, `npm run verify`. The skeptics ran nothing; their findings come from
reading.

Notes, not findings:

- This repository has no roadmap file and no GitLab project by design. The roadmap
  link and the work items do not apply and were not checked.
- No capacity table is needed: the feature fetches from no external host (3/3).
- No privacy notice is needed: no personal data is added; the hook sends ids, keys
  and counts only (3/3).
- The plan text changed since the last check (round 8, `9058839`) only in the
  frontmatter `todos`. The five Minor findings of that round (m1 to m5 there) were
  about plan wording; the plan text they quote is unchanged, and they were not
  rechecked against the code in this round.

## Confirmed findings (>=2/3) — id, severity, evidence file:line, quote

### Blocker (recorded earlier, not found in this round)

**B1 `settings-save-measure-only` (code review R4-C1)** — stated truthfully by 3/3;
evaluator: `REQ-17` Partial. With no good read of the stored `resourceGuard` since
start (the stored value is invalid), `GET /api/config` returns the keeper's
placeholder, the defaults with `enabled: false`. The Settings page saves the whole
config, so the keep-as-is branch (`server/src/index.js:2503`, which needs the key
to be absent) is skipped and `:2507-2510` store the placeholder: the guard is
persisted switched off and the problem note clears. Plan L655-660 names a silent
reset as "the failure to avoid". Established from the code path and the documents,
not from a run in this check; no test asserts it. Where it is stated: plan
frontmatter L36 ("review blocker R4-C1 (a Settings save in the measure-only state
stores the guard switched off)"), README "Known limits", the ADR, the release
guide L135. Where it is not stated: the plan body (sections 1, 7 and the
assumptions are silent).

### Major

**M1 `plan-body-stale-it7-it8`** — 3/3 (S1 Major, S2 Major, S3 Major), confidence
high. Only the frontmatter says it-7 and it-8 are blocked. The body still reads as
if both were delivered:

- L3 (overview): "A hook in Claude Code and Vibe asks AM before each subagent
  spawn ... Codex gets its native thread cap".
- Section 2: "hooks for Claude and Vibe; Codex gets the native cap".
- Section 4 lists `scripts/am-vibe-spawn-guard-hook.sh` as a new file and
  `codex-requirements.toml` as changed. Neither exists or changed
  (`grep am-vibe-spawn` finds only the plan; no `max_concurrent` key anywhere
  outside `docs/plans`).
- L699 (section 8): "`alive`: a number for Claude and Vibe panes". The code gives
  a Vibe pane `null` (`server/src/agent-resources.js:14-17`).
- L936 (section 10, manual run 1): "in a Vibe pane", which cannot pass while it-7
  is not built; the release guide makes that run Claude-only, and the plan does
  not record the change.
- The section 9 headings and bodies of it-2 to it-10 carry no built, blocked or
  open marker, and L47 still says "the plan as a whole is a draft until a clean
  `:check`".

The README table "What each CLI gets" (Vibe: "not yet"), the ADR (L50) and the
release guide (TODO for the operator) state the truth. A reader of the plan body
takes Vibe limiting and the Codex cap as shipped.

**M2 `plan-spec-stale-stop-that-throws`** — 2/3 (S2 Major, S3 Major; the evaluator
notes the same under `REQ-20`), confidence high. Quote L481: "A `stopPane` that
throws is logged; the stage is cleared so the next sample starts again." The code
keeps the stage, retries the stop once, then moves the pane to a given-up phase
that it leaves only below the limit that made it a target; a 409 gives up at once
(`server/src/memory-enforcer.js:22-23`, `:152-158`, `:179-185`, `:203-206`). The
it-4 test title in the plan ("the stage is cleared") became "the stage stays
marked: stage 1 does not run again for that launch"
(`server/test/memory-enforcer.test.mjs:316`). The plan mentions none of: the
phases, the recorded cause, the "could not stop" notice once per launch, the stop
outcomes `sent`, `not-running`, `kill-failed`. The README ("Hard limit") documents
them; the ADR does not.

**M3 `plan-spec-stale-measure-only`** — 3/3 (S2 Major; S1 and S3 Minor, as part of
their list of unplanned behaviour; evaluator: `REQ-11` Partial), confidence high.
Quote L664: "keeps the last good settings and logs, as `loadAgentPermissions`
does". When no read since start was good, there is no last good value: the keeper
runs with the defaults and `enabled: false`, so nothing is enforced
(`server/src/resource-guard-config.js:98-100`), where `loadAgentPermissions` falls
back to plain defaults (`server/src/config.js:267`). Also built and absent from
the plan: `resourceGuardProblem` and `resourceGuardEnforcing` on GET and PUT
`/api/config` (`server/src/index.js:2456-2457`, `:2529`, `:2540`), a 30 s retry of
the read (`:2383-2386`), a partial `resourceGuard` completed from the stored value
(`:2507`), HTTP 400 for unknown keys and for `null`. The README ("Settings
problem") and the ADR document the state. B1 comes from this state.

### Minor

**m1 `trace-vibe-and-codex-tests-missing`** — 3/3 (S1 Minor, S2 Minor, S3 Major),
confidence high. The traceability table names
`server/test/vibe-spawn-guard-hook.test.mjs` for `REQ-6`, `REQ-7`, `REQ-8`,
`REQ-9`, `REQ-10` and `REQ-22`; the file does not exist. It names
`server/test/repin.test.mjs` for `REQ-13`; that file holds no Codex-cap test.
Expected from the blocked iterations, but the table does not say so. Every other
named file exists and holds its scenario.

**m2 `status-glued-sentences`** — 3/3, confidence high. Frontmatter L12-36: the
status sentence is appended to `content` with no punctuation ("per-agent override
route Built on feature/...", "the isAgentCli move Built on", "hooks.toml Blocked
2026-12-23", "a Vibe pane README, ADR and release guide written"). The original
content and the status cannot be told apart.

**m3 `status-it10-open-part`** — 3/3, confidence medium. L36 says the four manual
runs and B1 are open. The it-10 content also lists "full npm run verify" as work
without saying it was run, and manual run 1 has a Vibe half that cannot be run
(see M1). Section 9 (it-10) and section 10 list the runs as plain checks with no
"open" mark.

**m4 `plan-silent-behaviour`** — 3/3, confidence high. Behaviour the code has and
the plan never mentions, besides M2 and M3. In brackets: where it is documented.

- `memory.stale`, a `stale` flag on the list total, and a memory object with null
  figures after a failed first sample (README).
- A pane whose sample failed 3 times in a row leaves the total
  (`server/src/pane-memory.js:13`, `:37`, `:68-71`; README). `REQ-19` says "the
  sum of all panes' samples".
- `subagents.reason` with `hook-not-installed` and `hook-tools-missing`; the hook
  needs `jq` and `curl`, which F7 does not list (README Known limits).
- Caps on the counter: 256 live slots and 1024 remembered keys per session
  (`server/src/spawn-guard-sync.js:11-12`), 64 `aliveKeys`. At the live cap a
  start or `seen` is ignored, where F4 says "a running subagent always counts"
  (README for the 256; `docs/development.md` for the 64).
- One `/proc` snapshot per round, sliced per pane, in new modules the plan's
  section 4 does not list (`proc-tree.js`, `protected-set.js`,
  `spawn-guard-sync.js`, `subagent-ports.js`, `agent-resources.js`).
- A Codex total refreshed at most every 60 s (README).
- A lazy-loaded header chunk with one retry (no document).

**m5 `code-differs-hook-timeout`** — 2/3 (S2, S3), confidence high; checked by the
main agent. Quote L627: "AM hook entry has a timeout of 5 s". The code registers
6 s for `PreToolUse` and 3 s for the other five events
(`server/src/runner.js:1600-1603`); the comment above them explains the choice,
and `server/test/spawn-guard-install.test.mjs` pins the 6 s. The script's own
limits (3 s, 2 s, 1 s) match the plan.

**m6 `code-drops-pending-parentkey`** — 2/3 (S1 Major, S2 Minor), confidence high.
Quote, section 5: a pending slot stores `{ acquiredAt, parentKey }`, and a live
slot takes "the pending slot's `parentKey` when rule 1 bound it". The code stores
only `acquiredAt`; a start takes the parent from the sidecar or `unknown`
(`server/src/spawn-guard.js:89`, `:130`). The hook still sends `parentKey` on the
acquire and it is ignored. Effect: a nested subagent bound without a readable
sidecar is kept as `unknown` by a reconcile, so it is kept longer than the plan
says. Safe direction (toward counting).

**m7 `status-value-blocked`** — 2/3 (S1, S2; S3 says two plans use it), confidence
high; checked by the main agent: `status: blocked` appears in this plan only. The
other plans in `docs/plans/` use `pending`, `in_progress`, `completed` and
`cancelled`.

**m8 `status-dates-order`** — 2/3 (S2 Major, S3 Minor), confidence medium. The
frontmatter says it-2 to it-9 were built on 2026-12-23, and it-0 and it-1 were
completed on 2026-12-24: the build is dated before its approvals and probes. When
the skeptics read it, the host clock was still 2026-12-23 (UTC), so the later
date was ahead of the clock; that part no longer holds.

### Severity delta

| Finding | S1 | S2 | S3 | Calibrated | Reason |
|---|---|---|---|---|---|
| M1 | Major | Major | Major | Major | unanimous |
| M2 | not raised | Major | Major | Major | the plan contradicts built and tested behaviour |
| M3 | Minor | Major | Minor | Major | it is the origin of B1 and makes `REQ-11` Partial |
| m1 | Minor | Minor | Major | Minor | expected from the blocked iterations; only the table is silent |
| m6 | Major | Minor | not raised | Minor | no wrong allow; the slot is kept longer |
| m8 | not raised | Major | Minor | Minor | a dating matter in the frontmatter |
| m2 to m5, m7 | Minor | Minor | Minor | Minor | unanimous where raised |

## Unconfirmed (1/3, FYI)

- `code-differs-key-states` (S1, Major by S1). The plan models `everLive` and
  `stopped` as two sets; the code uses one map of states (live, stopped,
  early-stop, ended; `server/src/spawn-guard-sync.js:18-21`). Mostly equivalent;
  after an early stop the key ends as "ended", so a later start is ignored, where
  the plan keeps it in `stopped`.
- `code-differs-acquire-existing-pending` (S1, Minor). A repeated acquire for a
  key that is already pending answers `allow` before the checks for a disabled
  guard, the total and the limit.
- `code-differs-agent-task-matcher` (S2, Minor). The frontmatter (L24) says
  "(Agent|Task)"; the body and the code (`server/src/runner.js:1600`) use the
  matcher `Agent` only. If a Claude build names its spawn tool `Task`, nothing
  asks AM. The probe covered Claude 2.1.353.
- `known-limit-absent-file` (S1, Minor). The README and the ADR say B1 applies "if
  the stored resourceGuard is not valid when AM starts"; a code comment in
  `server/src/resource-guard-config.js` says the placeholder also applies when the
  file is absent.
- `adr-accepted-date` (S2, Minor). The ADR says "accepted, 2026-12-22"; the plan
  says the decisions were accepted on three dates.
- `plan-round-count` (S3, Minor). The plan's header says "rounds 1 to 7"; eight
  check rounds were run before this one.

## REQ conformance table (only with branch) — REQ | criterion | evaluator verdict PASS/FAIL/PARTIAL/NOT_VERIFIABLE | mapped Match/Partial/Missing/Extra | evidence | test result

13 Match · 8 Partial · 1 Missing · 0 not verifiable · 17 Extra. Line numbers are
for the files at `8d3d36c`.

| REQ | Criterion | Evaluator | Mapped | Evidence | Test result |
|---|---|---|---|---|---|
| REQ-1 | Sample the whole tree every interval; current and peak per launch | PASS | Match | `server/src/pane-memory.js:95-96`, `:79-82`; `server/src/proc-tree.js:66-99`; `server/src/runner.js:274-291` | `server/test/pane-memory.test.mjs:33`, `:42`, `:155`; 22 of 22 pass |
| REQ-2 | At or above soft: `over-soft`, one notification per launch | PASS | Match | `pane-memory.js:56-59` | `pane-memory.test.mjs:56`, `:68`; pass |
| REQ-3 | SIGTERM to the heaviest unprotected subtree, SIGKILL 5 s later | PASS | Match | `server/src/protected-set.js:52-79`; `server/src/memory-enforcer.js:109-120`, `:15`, `:85-94` | `server/test/memory-enforcer.test.mjs:96`, `:178`, `:204`; 27 of 27; lifecycle 16 of 16 |
| REQ-4 | Still a target after the grace, or no victim: stop the pane, notify, kill survivors | PASS | Match | `memory-enforcer.js:160-174`, `:134-144`, `:114-116`, `:208` | `memory-enforcer.test.mjs:238`, `:252`, `:269`, `:281`; pass |
| REQ-5 | Only PTY descendants, never a protected process, start time re-read | PASS | Match | `memory-enforcer.js:50-54`, `:110-112`; `protected-set.js:25-46` | `memory-enforcer.test.mjs:296`, `:106` to `:166`; pass |
| REQ-6 | At the limit `deny` with the exact text; below it `allow` and a pending slot | PARTIAL | Partial | `server/src/spawn-guard.js:18`, `:72-77`; `server/src/index.js:4089-4095`; `scripts/am-spawn-guard-hook.sh:67-69`, `:95-104`. Vibe half not built | `server/test/spawn-guard.test.mjs:33`; `spawn-guard-http.test.mjs:122`; `claude-spawn-guard-hook.test.mjs:60`, `:69`; 35, 7 and 13 pass. No Vibe test file |
| REQ-7 | Slot rules of F4 | PARTIAL | Partial | `spawn-guard.js:81-103`, `:113-121`, `:15`, `:34-37`, `:153-167`; `server/src/spawn-guard-sync.js:5`, `:44-83`. Nothing sends `seen` or Vibe start and stop | `spawn-guard.test.mjs:129`, `:137`, `:145`, `:226`, `:248`, `:256`; hook `:97`, `:108`, `:119`; pass |
| REQ-8 | Pane exit clears slots, counters and memory state | PASS | Match | `runner.js:2767-2769`; `spawn-guard.js:179`; `pane-memory.js:116` | `spawn-guard.test.mjs:301`; `pane-memory-loop.test.mjs` (11 of 11); pass. No single test drives a real pane exit and reads the API |
| REQ-9 | No answer in 3 s: allow, counted once; stale run id: allow, `counted: false`, logged | PARTIAL | Partial | `am-spawn-guard-hook.sh:87-92`; `spawn-guard.js:135-141`, `:184-187`. Vibe half not built | `claude-spawn-guard-hook.test.mjs:135`; `claude-spawn-guard-hook-env.test.mjs:117`; `spawn-guard.test.mjs:309`, `:321`; `spawn-guard-http.test.mjs:105`; pass |
| REQ-10 | Hooks added without touching others; unparseable file left unchanged | PARTIAL | Partial | `runner.js:1600-1603`, `:1660-1670`, `:1683-1684`, `:1708-1710`. The REQ's own scenario (`hooks.toml`) is the Vibe one and is not built | `server/test/repin.test.mjs` (Claude install checks); pass |
| REQ-11 | Defaults; 400 for invalid; keep last good; disabled does nothing | PARTIAL | Partial | `server/src/resource-guard-config.js:4-12`, `:21-30`, `:98-139`; `index.js:2473-2474`, `:2507-2509`; `memory-enforcer.js:192-195`; `spawn-guard.js:73-77`. Gap: with no good read since start the guard runs with `enabled: false`, not the section 7 defaults (M3) | `resource-guard-config.test.mjs:12` to `:33`; `resource-guard-api.test.mjs:94`, `:241`, `:255`; `memory-enforcer.test.mjs:229`, `:281`, `:415`; `spawn-guard.test.mjs:76`, `:336`; 13 and 24 pass |
| REQ-12 | Per-session override | PASS | Match | `index.js:4075-4085`; `resource-guard-config.js:142-165`; `runner.js:223-232` | `spawn-guard.test.mjs:69`; `resource-guard-api.test.mjs:148` to `:195`; pass |
| REQ-13 | Codex cap of 3 threads | FAIL | Missing | None: `codex-requirements.toml` is unchanged | None. Not built (iteration blocked) |
| REQ-14 | API fields on the list and on one agent | PASS | Match | `server/src/agent-resources.js:58-87`, `:101-106`; `index.js:1396`, `:1403`, `:1427` | `server/test/agent-list.test.mjs:103` and the checks after it; real routes `resource-guard-api.test.mjs:209`; pass |
| REQ-15 | Pane header texts and an over-budget mark not by colour alone | PARTIAL | Partial | `web/src/paneResources.ts:33-48`; `web/src/components/PaneResources.tsx:25-32`. Not shown: the wrapper's `aria-label` (`PaneResources.tsx:27`) leaves the mark's label out, and no test checks the accessible name; under 760 px the numbers are hidden (`web/src/styles.css:1122-1124`) | `web/test/paneResources.test.mjs:25`, `:33`, `:41` (the text function only); 11 of 11; `lazyPanels` 16 ok |
| REQ-16 | A denied spawn does not change a notify delegation's outcome | PASS | Match | Fixture `server/test/fixtures/claude-denied-spawn.jsonl` | `server/test/delegation-pipeline.test.mjs:112`; 4 of 4 |
| REQ-17 | `PUT /api/config` stores and keeps the guard; the Settings view reads and saves it | PARTIAL | Partial | `index.js:2500-2512`; `web/src/components/ResourceGuardSettings.tsx:18-88`. Gap: B1 | `resource-guard-api.test.mjs:113`, `:125`, `:135`; `web/test/resourceGuardSettings.test.mjs:27`; browser test 4 ok; pass |
| REQ-18 | A failed walk keeps the last sample, no action, one log line | PASS | Match | `pane-memory.js:63-72`, `:84-90`; `memory-enforcer.js:196` | `pane-memory.test.mjs:93`; `memory-enforcer.test.mjs:331`; pass |
| REQ-19 | Total limit: deny, notify at most once in 10 minutes, one target | PASS | Match | `pane-memory.js:12`, `:40-53`; `spawn-guard.js:17`, `:74`; `memory-enforcer.js:65-77` | `pane-memory.test.mjs:121`, `:134`; `memory-enforcer.test.mjs:349` to `:399`; `spawn-guard.test.mjs:329`; pass. The tests use other figures than the scenario |
| REQ-20 | No action in a non-agent pane; a refused stop is logged | PASS | Match | `memory-enforcer.js:27-30`, `:189`, `:170-173`, `:216` | `memory-enforcer.test.mjs:304`, `:193`, `:316`; `pane-memory.test.mjs:171`, `:176`; pass |
| REQ-21 | Refuse without the header, without `from`, or with a foreign `from` | PASS | Match | `index.js:4090-4092`; `am-spawn-guard-hook.sh:48-50` | `spawn-guard-http.test.mjs:89`, `:96`; `claude-spawn-guard-hook.test.mjs:84`; pass |
| REQ-22 | Hooks post nothing outside the pane's own CLI | PARTIAL | Partial | `am-spawn-guard-hook.sh:19-34`. Vibe half not built | `claude-spawn-guard-hook.test.mjs:164`; `claude-spawn-guard-hook-env.test.mjs:60`, `:79` (a real grandchild process); pass |

**Why each Partial is partial**

- `REQ-6`, `REQ-7`, `REQ-9`, `REQ-10`, `REQ-22`: the server and the Claude half
  hold and are tested; the Vibe half is not built (it-7 blocked). For `REQ-10`
  the REQ's own scenario is the Vibe one.
- `REQ-11`: both scenario steps pass. The clause "read `resourceGuard` settings
  with the defaults of section 7" is not met when no read since start was good
  (M3).
- `REQ-15`: the texts and the text mark hold. The clause "a mark with a text
  label readable by a screen reader" is not demonstrated, and in a narrow header
  the numbers are not shown.
- `REQ-17`: the two server clauses and the scenario pass. The clause "the
  Settings view shall read and save it" fails in the measure-only state (B1).

**Extra (behaviour in the diff that no REQ specifies)**

1. The enforcer's given-up phase, one stop retry, a 409 gives up at once (`memory-enforcer.js:22-23`, `:152-158`, `:179-185`). Contradicts F2 step 6 (M2).
2. The measure-only state and the 30 s read retry (`resource-guard-config.js:84-100`; `index.js:2383-2386`).
3. `resourceGuardProblem` and `resourceGuardEnforcing` on GET and PUT `/api/config`, and the Settings note (`index.js:2456-2457`, `:2529`, `:2540`; `ResourceGuardSettings.tsx:47-52`).
4. Hook status reasons `hook-not-installed` and `hook-tools-missing`, with a 60 s cached tool check (`runner.js:317-325`, `:1647-1650`; `agent-resources.js:62-67`).
5. `stale` on a pane's memory and on the list total; null figures after a failed first sample; "not updated" in the header (`agent-resources.js:74-85`, `:105`; `paneResources.ts:42-44`).
6. A pane leaves the total after 3 failed samples (`pane-memory.js:13`, `:37`, `:68-71`).
7. Caps on the counter: 256 live slots, 1024 remembered keys, 64 `aliveKeys` (`spawn-guard-sync.js:11-12`; `spawn-guard.js:56-61`, `:76`).
8. A partial `resourceGuard` in `PUT /api/config` is completed from the stored value (`index.js:2507`).
9. A lazy-loaded header chunk with one retry (`web/src/components/TerminalPane.tsx:40-57`).
10. Loopback bind forced in the suite runner and the web fixture helper (`scripts/run-suites.mjs:143`).
11. A Claude probe guard test and `AM_CLAUDE_MODEL_PROBE: '0'` in the suite environment (`server/test/claude-probe-guard.test.mjs`).
12. Hook timeouts of 6 s and 3 s where F8 says 5 s (`runner.js:1600-1603`; m5).
13. `stop()` returns `sent`, `not-running` or `kill-failed` (`runner.js`, about `:3969-3990`).
14. Unreadable `/proc` entries are skipped and counted, with one log line (`proc-tree.js:49-59`; `runner.js:266-272`).
15. Further cases where the hook switches itself off, each with one stderr line (`am-spawn-guard-hook.sh:35-37`, `:68`, `:74`, `:84`). Partly covered by F7.
16. A pane's tick is skipped while its sweep outlasts one interval; an extra round for a pane launched during a round (`pane-memory.js:164-187`, `:243-251`).
17. A loose JSON parser on the override route so `null` clears it (`index.js:298-300`). Implied by section 8.

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, not a committed design. Sole source: the plan text (sections
1, 2, 6, 7, 8 and REQ-2, REQ-6, REQ-14, REQ-15, REQ-17, REQ-19, REQ-20). Where the
built UI differs, the gap list at the end says so.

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
[ Shell ]   Memory 3.0 GiB · peak 3.0 GiB   [! Over budget]      (nothing is stopped; one notification, the soft-limit one)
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

**8. For the owner: the three points of the "Total limit" row (section 2)**

```
Total over 4.5 GiB. Agent panes:  A 2.0 GiB (soft raised to 2.2)   B 1.7 GiB (soft 1.5)   C 1.6 GiB (soft 1.5)
(a) A is the heaviest but under its own soft limit: B is taken, not A.
(b) B: its heaviest child is stopped; if the total is still over and B is still over 1.5 GiB,
    B is stopped although it is under its hard limit of 2.5 GiB.
(c) If the total is still over after that, C is taken next.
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

- The labels in 1 to 6 are not in the plan; only the two deny texts in 7 and the text "not counted" are.
- A Vibe pane, as built, shows "not counted" (mockup 3), not a count: the plan's section 8 says otherwise (M1).
- The built header and API have states the plan does not describe: "not updated" for a stale sample, a hook that is not installed or lacks its tools, a settings problem note in the Settings group, and null figures after a failed first sample (m4, M3).
- The plan gives no place in the UI for the total across panes or for `unguardedAllows`; both are API fields only.
- The per-agent override has no UI in this version.

## Assumptions · Open questions · Blockers

**Assumptions carried from the plan, with their state after this check**

- The Codex requirements file accepts the `agents` key: not verified; it-8 is blocked and not built.
- The three Vibe assumptions (a child's own tool calls fire `pre_tool` with a `parent_session_id`; a cancelled child fires no `post_agent`; a child that gets another message fires `pre_agent` again): not probed; it-7 is blocked and not built.
- The command names for Cursor (`cursor-agent`) and Codex (the prefix `codex`): not verified on this host; the consequences of a wrong name are written in the plan.
- Claude writes a subagent's `meta.json` before `SubagentStart` often enough: not verified; the fallback is built, without the pending slot's parent key (m6).
- Claude names its spawn tool `Agent`: probed for 2.1.353 only (unconfirmed finding above).

**Open questions**

- For the owner, from the "Total limit" row of section 2: confirm points (a), (b) and (c); mockup 8 shows them. The plan still marks them as not accepted, and the code is built to the author's reading.
- From the plan (does not block): should an `over-soft` pane also have new spawns denied?
- Decided in the code without an owner's decision on record (3/3 skeptics): with unreadable or invalid settings at start the guard is off and only measures; a stop that fails twice is given up and the pane is left alone; three failed samples take a pane out of the total; at most 256 live slots per session.
- Work items: not applicable, no GitLab project (by design).

**Blockers**

1. **B1, the Settings save in the measure-only state** (`REQ-17` Partial, `REQ-11` Partial). Open on purpose; documented as a known limit. The owner decides whether the branch may be pushed with it.
2. **Scope not built: `REQ-13` Missing, and the Vibe half of `REQ-6`, `REQ-7`, `REQ-9`, `REQ-10`, `REQ-22`.** it-7 needs a signed-in Vibe on the host; it-8 needs an image change that was not approved. The owner decides whether to ship without them. No verdict is "not verifiable".
3. **The plan body does not match what was built (M1, M2, M3).** Fixes go back through `:create`: mark it-7 and it-8 as not built in the body, the traceability table and manual run 1; rewrite F2 step 6 for the retry and the give-up; add the measure-only state, its two API fields and B1 to section 7.
4. **The four manual runs of it-10 were not run** (release guide L134).

Smaller open points, not blockers: `REQ-15` has no test of the mark's accessible name; the Minor findings m1 to m8; the unconfirmed remarks.

The plan and its implementation are consumable by `am-feature-impl` for a push only after a human approves this review, including the decisions in blockers 1 and 2 and the owner's answer on points (a) to (c).

Note: draft requiring expert validation.

Request: c5777996-4d4f-4a43-8244-15f01ae6d785

# Review: docs/plans/subagent_memory_guard.plan.md (:check)

Branch `feature/subagent-memory-guard` at `3b52658`, compared with main. Pre-push check after it-8 (REQ-13, the Codex cap) was built.

The last check was at `0e77dee` (pass). The operator approved it on 2026-12-27; that approval is recorded in commit `e4979a5`.

Verdict: pass

## How the check ran

- **A1, A5, A6 (structural read, haiku).** Sections, REQ ids, Gherkin scenarios, the traceability table, the final iteration and the todos.
- **A4 (requirements evaluator).** Every REQ, with each mapped test file run on its own.
- **C (adversarial quorum).** Three independent skeptics (sonnet) with the same brief. Each was told to default to reject, and none saw another's output.
- **Coordinator.** Checked each confirmed finding against the plan and the code.
- **Not run:** `npm run verify`, containers, Codex, Vibe, an Agent Manager server.

### Scope note from A4

Local `main` (`cdf11b4`) is 38 commits behind `origin/main` (`8444176`).

`git diff $(git merge-base main 3b52658)` shows 255 files. That count includes the upstream merge `11a051c` and "vibe 3.2.7", which are already on `origin/main`.

The feature-only diff, `origin/main...3b52658`, is 79 files. Conformance was judged on that diff.

## Confirmed findings (2 or more of 3)

None is a Blocker or Major. All are Minor wording or completeness gaps.

| id | severity | votes | evidence | quote | issue |
|---|---|---|---|---|---|
| m1 `fallback-check-count` | Minor | 3/3 | plan:1100-1101; server/test/repin.test.mjs:266-271 | "the two checks in `server/test/repin.test.mjs`" | The repin file has five managed-config checks: the three key checks, the float check (:269) and the Dockerfile COPY check (:271). A person following the it-8 fallback would leave failing checks behind. |
| m2 `it8-test-list-incomplete` | Minor | 3/3 | plan:1085-1091 and the REQ-13 traceability row (plan:1378); repin.test.mjs:269; dev-preview.test.mjs:95, :391, :410-414 | it-8 names four repin checks and "fails while a Dockerfile COPY is missing from `REBUILD_FILES`" | Two lists leave tests out. The it-8 list and the traceability row both omit "the cap check refuses a float", the test that enforces integer values; the plan never states that rule. The it-8 list also omits the dev-preview tests that its own fallback (plan:1099-1100) names: the PR 11 case, and the running-image case. |
| m3 `req13-statement-vs-scenario` | Minor | 2/3 (S1, S3; the A1 read agrees) | plan:1287-1293 | "shall cap concurrently open subagent threads per session at 3, the default limit" | The requirement sentence gives only the version 1 value. The scenario also requires `features.multi_agent_v2.max_concurrent_threads_per_session` to be 4, and only the scenario's "(the root and 3 subagents)" reconciles the two. Fix: state both values in the requirement, for example "at most 3 subagents (version 2: 4 threads, the root included)". |
| m4 `section1-codex-stale` | Minor | 2/3 (S1, S3; S2 judged it a host fact) | plan:284-285 | "**Codex.** Not installed on this host. Docs name a native setting `agents.max_concurrent_threads_per_session`." | This is the 2026-12-23 investigation note, with no pointer to what it-8 found: the version 2 key, and the 0.180.0 live check. The rule "Build status wins" covers it, so the impact is low. Fix: add "(see Build status, it-8)". |

## Unconfirmed (1 of 3, for information)

- **`verify-status-stale`** (S2; the A5 read agrees). plan:36 and :72 cite the full verify on `d588891`, which came before it-8, and their "Open:" lists name only the manual runs.
  - The owed clean full verify on the final commit is a known item (see below), but the plan does not record it.
  - S3 judged it the known item, not a finding.
- **it-8 `completed` with an open item** (A6 read). Frontmatter :29-31 says `completed`, and Build status :71 lists "Open: a Codex pane with 6 subagents".
  - All three skeptics found this consistent, because the open item belongs to Manual 5 (it-10).
- **The overview's "native thread cap at the default value"** (A6 read, plan:3) does not name the managed values 3 and 4.

## REQ conformance table (A4, branch `3b52658`)

Summary: 22 PASS, 0 FAIL, 0 PARTIAL, 0 NOT_VERIFIABLE, so every REQ maps to Match.

All tests were run one file at a time on `3b52658`:

| Area | Suite | Result |
|---|---|---|
| Settings | resource-guard-config | 19 of 19 |
| Settings | resource-guard-api | 31 of 31 |
| Memory | pane-memory | 22 of 22 |
| Memory | memory-enforcer | 27 of 27 |
| Spawn guard | spawn-guard | 39 of 39 |
| Spawn guard | spawn-guard-http | 14 of 14 |
| Spawn guard | claude-spawn-guard-hook | 13 of 13 |
| Vibe | vibe-spawn-guard-hook | 26 of 26 |
| Vibe | vibe-spawn-guard-install | 34 of 34 |
| Codex and image | repin | 112 passed, 0 failed |
| Codex and image | dev-preview | 30 of 30 |
| API | agent-list | 83 passed, 0 failed |
| Delegation | delegation-pipeline | 5 of 5 |
| Web | paneResources | 14 of 14 |
| Web | resourceGuardSettings | 6 of 6 |

| REQ | criterion (short) | evaluator | mapped | evidence |
|---|---|---|---|---|
| REQ-1 | Whole-tree memory per interval, current value and peak | PASS | Match | pane-memory.js:29, :96, :139; pane-memory tests |
| REQ-2 | Soft limit: `over-soft`, notify once per launch | PASS | Match | pane-memory.js:56, :59; "a tree at the soft limit … notifies once" |
| REQ-3 | SIGTERM to the heaviest unprotected subtree, SIGKILL after 5 s | PASS | Match | memory-enforcer.js:15, :107, :130-138 |
| REQ-4 | Still a target: stop the pane, notify, kill survivors | PASS | Match | memory-enforcer.js:160, :189, :225 |
| REQ-5 | Only descendants; protected processes never; start time checked | PASS | Match | memory-enforcer.js:69-70, :130 |
| REQ-6 | Deny text at the limit; below it, allow with a pending slot | PASS | Match | spawn-guard.js:18, :77; scripts/am-spawn-guard-hook.sh:47-50 |
| REQ-7 | Slot rules of F4 | PASS | Match | spawn-guard.js:15, :28; spawn-guard-sync.js |
| REQ-8 | Pane exit clears all state | PASS | Match | runner.js:2803-2805 |
| REQ-9 | Fail open after 3 s; unguarded counted once; stale run id | PASS | Match | am-spawn-guard-hook.sh:87; spawn-guard.js:141, :193 |
| REQ-10 | Hook install keeps foreign entries, survives older hooks, leaves a corrupt file alone | PASS | Match | vibe-spawn-guard-install.js:68; runner.js:1601; repin and vibe-install tests |
| REQ-11 | Defaults; 400 on invalid; keep last good; disabled means no action | PASS | Match | resource-guard-config.js:4, :66, :98; index.js:2361-2401, :2490 |
| REQ-12 | Per-session override route | PASS | Match | index.js:4100; resource-guard-config.js:146, :159 |
| REQ-13 | Managed config: version 1 at 3, version 2 at 4 | PASS | Match | codex-managed-config.toml; Dockerfile:90, :380; dev-preview.js:55; the repin "managed config: …" checks; dev-preview PR 11 and running-image cases |
| REQ-14 | API fields, with nulls where Agent Manager cannot count | PASS | Match | agent-resources.js; index.js:1406; agent-list "resources on the agent DTO (REQ-14)" |
| REQ-15 | Header figures, "not counted", text-labelled mark | PASS | Match | web/src/paneResources.ts:35-64; paneResources tests |
| REQ-16 | A denied spawn keeps a delegation `completed` | PASS | Match | delegation-pipeline test :112, :129 |
| REQ-17 | PUT /api/config stores and keeps resourceGuard; Settings saves it | PASS | Match | index.js:2515-2539; resourceGuardSettings test |
| REQ-18 | A failed walk keeps the last sample and takes no action | PASS | Match | pane-memory.js:87, :243 |
| REQ-19 | Total over its limit: deny, notify at most once per 10 minutes, one target | PASS | Match | spawn-guard.js:17, :76; pane-memory.js:12, :49; memory-enforcer.js:81 |
| REQ-20 | Nothing enforced in non-agent panes; a refused stop is logged | PASS | Match | memory-enforcer.js:11, :32, :189 |
| REQ-21 | X-AM-Request and `from` are required | PASS | Match | index.js:284, :4114-4117; spawn-guard-http tests |
| REQ-22 | Hooks post only from the pane's own CLI process | PASS | Match | am-spawn-guard-hook.sh:25-33; am-vibe-spawn-guard-hook.sh:29-37 |

Three PASS verdicts rest partly on live checks:

- **REQ-13.** The tests prove the file contents and the image wiring. That Codex applies the caps rests on the 2026-12-27 live check with Codex 0.180.0 (plan, Manual 5; release guide). The 6-subagent Codex pane has not been run.
- **REQ-22.** The tests use stand-in processes. A real `claude -p` or `vibe -p` from a tool shell is part of Manual 1.
- **REQ-6 and REQ-7 in a live pane.** This is Manual 1, not yet run.

### Extra: behaviour in the diff that no REQ specifies

Each item is described in the plan's sections 6 to 8 or in its Build status notes.

- **Hook-status reasons on `alive: null`.** `hook-not-installed`, `hook-tools-missing`, `hook-silent` (agent-resources.js; paneResources.ts:38-40).
- **A pane left out of the total** after 3 failed samples (pane-memory.js:13).
- **The "Memory guard is not enforcing" notice** (pane-memory.js:223).
- **No new keys past MAX_LIVE while the guard is off** (spawn-guard.js:57-59).
- **`resourceGuardProblem` and `resourceGuardEnforcing`**, the placeholder refusal, and the 30-second retry of the stored settings (index.js:2375-2401, :2473-2474, :2554-2565).
- **Settings-save key-order comparison and the "not updated" header state** (web/src/lib/settingsSaves.ts).
- **Spawn-guard body validation** (api-validation.js:137-153).
- **The suite environment** sets `AM_VIBE_SPAWN_GUARD=0` and `BIND_HOST=127.0.0.1` (scripts/run-suites.mjs:143).

## Validation artifacts (mockups) for stakeholder sign-off

Draft validation aid, built only from the plan text. It is not a committed design.

- **Codex pane header** (REQ-14, REQ-15, F6): `subagents not counted · 5 started · 1.2 GiB now, 1.4 GiB peak`.
  - There is no "x of 3" for Codex: `alive` is null, and Codex itself stops the 4th open subagent thread.
- **Settings > Resource guard** (REQ-11, REQ-17). The subagent limit field changes Claude and Vibe panes only. The Codex cap is fixed at 3 when the image is built.
- **Operator check after the image rebuild** (Manual 5, release guide):
  1. `cat /etc/codex/managed_config.toml` shows `[agents] max_concurrent_threads_per_session = 3` and `[features.multi_agent_v2] max_concurrent_threads_per_session = 4`.
  2. A Codex pane starts without a config error.
  3. A prompt for 6 parallel subagents keeps at most 3 open.
  4. Repeat once with `[features] multi_agent_v2 = true` in the user config.

## Assumptions · Open questions · Blockers

**Blockers:** none.

**Known items that need a person** (from the request; not findings):

- **The five manual runs in a deployed Agent Manager** (plan section 10).
  - Manual 1 carries the six open it-7 probe items, in the same live Vibe session.
  - Manual 5 includes a Codex pane with 6 subagents after the image rebuild, and its repeat with version 2 on.
  - Manual 5 is to be repeated after each rebuild that brings a new Codex.
- **A clean full `npm run verify` on the final commit.** On `3b52658` every failed suite passed when rerun alone, except `removed-gemini-cli` and `trace-images`, which fail on `main` too.
  - The plan still records only the run on `d588891` (unconfirmed `verify-status-stale` above).
  - Under the project rule (00-governance, "Verify parts" 3) a clean full verify on the final commit is owed before the push.

**Assumptions taken in this check:**

- The Codex behaviour recorded in the plan and the release guide is taken as given: the managed layer is above user, profile, project and `-c`; version 2 stays off with no user setting; the 0.180.0 results. Codex could not be run here.
- The feature scope is `origin/main...3b52658`. The stale local `main` (see the scope note) does not change any verdict.

**Open questions:**

- Should it-8 stay `completed` while its live pane check sits in Manual 5 (it-10)? All skeptics found it consistent; the A6 read flagged it.
- Work items were not checked: there is no roadmap file in `docs/plans/`, and the plan says so.

This review gates the push only once a person approves it, including the decision on the known items.

Note: draft requiring expert validation.

Request: 9490d39d-64ca-4ab0-88f9-12bd213b91be

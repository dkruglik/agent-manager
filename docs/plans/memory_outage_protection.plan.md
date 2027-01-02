---
name: Memory outage protection
overview: "The kernel killed the Agent Manager server for memory three times between 2026-12-31 and 2027-01-02, twice on 2027-01-02 alone, and each kill took every agent down with it. This plan makes the server the last process the kernel picks (every pane is launched with a raised kill priority), lets idle stop act after 1 or 2 hours instead of 6 at the earliest, and adds the numbers needed to find out why the server itself grows past 1 GB. It does not add a memory cap, change boot revive, or limit test runs; those are noted as later work."
todos:
  - id: it-0-approvals
    content: "Approvals: the decisions in section 2 marked default; the environment variable AM_PANE_OOM_SCORE_ADJ; the route GET /api/diagnostics/memory; no new npm dependency; the branch to build on"
    status: pending
  - id: it-1-idle-stop-short-times
    content: "Idle stop accepts 1h and 2h besides 6h, 24h and 72h; the default stays never"
    status: pending
  - id: it-2-pane-kill-priority
    content: "On Linux every pane is launched with oom_score_adj 500 (AM_PANE_OOM_SCORE_ADJ), inherited by everything it starts; the server and its own helpers keep 0"
    status: pending
  - id: it-3-memory-numbers
    content: "GET /api/diagnostics/memory, a memory sample line every 5 minutes and on each 256 MB step, and one log line when the kernel kills a process in the container"
    status: pending
  - id: it-4-measure
    content: "Run on the live deployment: turn idle stop on at 2h, confirm pane kill priority, record where the server's memory is, and decide the follow-up"
    status: pending
  - id: it-5-heap-snapshot
    content: "Only if it-4 shows the V8 heap is more than half of the server's memory: an operator-only heap snapshot written to local disk"
    status: pending
  - id: it-6-docs-verify
    content: "README, ADR 0003, full verify, manual end-to-end check"
    status: pending
isProject: false
---

# Memory outage protection

Draft. Not reviewed by `:check` and not approved. No code was changed to write it.

## 1. Context

### What happened

The lifecycle ledger (`/data/state/lifecycle/<boot id>/04-teardown.json`, written by `entrypoint.sh`)
records how each boot ended. The container limit is 6 GiB (`memory.max` 6442450944).

| Boot started (UTC) | Ended (UTC) | App exit | Limit hits (`max`) | `oom_kill` |
|---|---|---|---|---|
| 2026-12-28 14:07 | 2026-12-31 20:40 | 137 (killed) | 304,128 | 3 |
| 2027-01-01 07:48 | 2027-01-02 10:37 | 0 (stop signal) | 43,404,793 | 2 |
| 2027-01-02 10:38 | 2027-01-02 14:17 | 137 (killed) | 297,859 | 2 |
| 2027-01-02 14:17 | 2027-01-02 15:50 | 137 (killed) | 44,830 | 1 |

In the last row the kernel made one kill and it was the server. Exit 137 with no signal seen by the
entrypoint is a kill the entrypoint did not send.

### Why the server is picked

Measured on 2027-01-02 in the running container:

- The server and every pane have `oom_score_adj` 0 (`/proc/<pid>/oom_score_adj`).
- `/proc/<pid>/oom_score`: server 696 (resident 394 MB), two Claude panes 678 and 676. When no test
  run is active the server is the largest single process, so it has the highest score.
- The server's peak resident size in one 2.4-hour boot was 1,123 MB (`VmHWM`), with a further
  505 MB in swap at the time of reading.
- 18 Claude panes held 2.3 GB resident plus about 1 GB of swap; two concurrent test runs of another
  project held about 2.5 GB.

### What was tried

On 2027-01-02 four idle agents were stopped by hand through `POST /api/agents/:id/stop` and two were
woken by a prompt. Every process exited, both woken agents resumed their conversation, and the four
together had held 449 MB (resident plus swap). So stopping idle panes is safe and frees memory, but
idle stop's shortest time today is 6 hours (`server/src/idle-stop.js:12`), longer than the last two
boots lasted.

### Intended outcome

1. A memory kill takes a pane or a test run, not the server.
2. Idle panes can be stopped after 1 or 2 hours.
3. The operator can see where the server's own memory is, and a kernel kill leaves a log line.

### Noted, not in this plan

- A memory cap or memory-aware admission of new launches (postponed by the operator on 2027-01-01).
- A cap on running panes, spawn depth, or per-parent spawns (postponed the same day).
- Reviving fewer panes at boot (`server/src/runstate.js`).
- One test run at a time across workspaces (a change in the other project, not in this repository).
- Raising the container's memory limit (a host setting).

## 2. Agreed decisions

Every row is a default chosen while writing; none was confirmed by the operator yet. They are
approved in it-0.

| # | Topic | Decision | Status |
|---|---|---|---|
| D1 | Idle stop times | Add `1h` and `2h`. Keep `6h`, `24h`, `72h`. | default |
| D2 | Idle stop default | Stays `never`. The operator turns it on per deployment (it-4 sets `2h` on this one). | default |
| D3 | Idle clock across a restart | Unchanged: it starts at the pane's launch (`server/src/runner.js:2738`, `host.lastInputAt = host.startedAt`). | default |
| D4 | Kill priority value | `500` for every pane, set by `AM_PANE_OOM_SCORE_ADJ` (integer 0 to 1000; 0 turns it off). | default |
| D5 | Which processes get it | Every pane the runner launches, all CLIs and shells, and everything they start. Not the server, not msgboard, not the model probes, not the shared Codex daemon. | default |
| D6 | How it is set | In the launch command, before the CLI starts: `echo <n> > /proc/$$/oom_score_adj`. No write from the server after the spawn, so nothing is started before the value is in place. | default |
| D7 | Platforms | Linux only. Elsewhere the launch command is unchanged. | default |
| D8 | Memory numbers route | `GET /api/diagnostics/memory`, numbers only, readable like `GET /api/info`. | default |
| D9 | Memory sample file | `state/diagnostics/memory.jsonl` under the data directory, at most 2,000 lines. On the bucket, because a killed server loses local files. | default |
| D10 | Heap snapshot | Built only if it-4 shows the V8 heap is more than half of the server's resident size. | default |
| D11 | Dependencies | No new npm dependency. | default |

## 3. Security principles

- The kill priority is not a security boundary. A pane process may lower its own value back to 0
  (checked on 2027-01-02: a child of a raised shell wrote 0 and read 0; writing -100 left it at 0).
  Nothing relies on an agent being unable to do that.
- The server never lowers its own value and never needs a privilege for this: raising a value is
  allowed to an unprivileged process.
- The memory numbers carry no secret, no prompt text, no file content, no environment value and no
  path outside the data directory. Session ids and names are not included; counts only.
- A heap snapshot (it-5) contains everything the server has in memory, including tokens. It is
  written only to the local directory (`AM_LOCAL`), mode 0600, never to the bucket, and no route
  serves it. At most 2 are kept.
- `AM_PANE_OOM_SCORE_ADJ` is a plain setting, not a secret.
- The value written into the launch command is an integer the server parsed and range-checked; no
  text from a session, a request or a file reaches that command.

## 4. Architecture

Plain Node.js ES modules in `server/src`, tests in `server/test/*.test.mjs` (`node:test`). No
database.

| File | Change |
|---|---|
| `server/src/idle-stop.js` | Two more entries in the `AFTER` map (line 12). |
| `server/src/api-validation.js` | The allowed list at line 134 gains `1h`, `2h`. |
| `web/src/api.ts`, `web/src/components/IdleStopSetting.tsx` | `IdleStopAfter` and its labels gain `1h`, `2h`. |
| `server/src/oom-priority.js` (new) | `paneOomScoreAdj(env)` parses the setting; `oomPrefix(value, platform)` returns the shell text or `''`. Pure, no I/O. |
| `server/src/runner.js` | Line 2639: the prefix is put in front of `commandFor(session)`. |
| `server/src/memory-numbers.js` (new) | `readCgroupMemory(root)`, `memoryNumbers(ports)`, `createMemorySampler(...)`. Every read is guarded. |
| `server/src/index.js` | The route, and starting the sampler beside the idle stop timer (line 638). |
| `server/src/heap-snapshot.js` (new, it-5 only) | The headroom check and the write. |

Reused as they are:

- `stop()` and the launch sweep that idle stop already calls (`server/src/idle-stop.js:93`).
- The cgroup root override `AM_LIFECYCLE_CGROUP_ROOT` that `entrypoint.sh` already honours, so tests
  point the reader at a fixture folder.
- The watchdog heartbeat (`server/src/watchdog-worker.js:48`), which already logs the resident size
  every 30 seconds to the container log. The sampler adds what that line cannot show: the heap
  split and the counts.
- `createJsonStore` is not used for the sample file; it is an append-only line file.

Extension point: `memoryNumbers(ports)` takes one function per holder (`sessions`, `panes`, `jobs`,
`outboxRows`, `sockets`). A later memory cap reads the same object.

## 5. Data model

No database. One new file.

| File | Content | Limits |
|---|---|---|
| `<DATA_DIR>/state/diagnostics/memory.jsonl` | One JSON object per line: `at` (UTC ISO time), `rss`, `heapUsed`, `heapTotal`, `external`, `arrayBuffers`, `cgroupCurrent`, `cgroupMax`, `swapCurrent`, `oomKill`, `panes`, `sessions`, `jobs`, `why` (`interval`, `step` or `oom-kill`). All sizes in bytes. | At most 2,000 lines. When a write would pass that, the file is first cut to its newest 1,000 lines, then the new line is appended. Mode 0600. |

`am-config.json` keeps its shape; `idleStop.after` gains two allowed values.

## 6. Key flows

### F1. A pane is launched (it-2)

1. At boot the server reads `AM_PANE_OOM_SCORE_ADJ` once. Unset reads as 500. A value that is not an
   integer from 0 to 1000 reads as 500 and logs one line:
   `[oom-priority] AM_PANE_OOM_SCORE_ADJ is not an integer from 0 to 1000; using 500`.
2. `start()` builds the launch command. On Linux with a value above 0 it is
   `export AM_PANE_PID=$$; echo 500 > /proc/$$/oom_score_adj 2>/dev/null; <CLI command>`.
   On another platform, or with the value 0, it is the command as it is today.
3. `bash -lc` runs the text. The write happens in the pane's root shell before the CLI starts, so the
   CLI and everything it starts later inherit the value.
4. If the write fails (no `/proc`, a read-only `/proc`), the error is discarded and the CLI starts
   with the inherited value. The launch never fails for this.

What the kernel then does, under memory pressure: it picks the process with the highest score.
Checked on 2027-01-02: a shell with nothing in it and the value 500 has `oom_score` 1000, above the
server's 696. Among processes with the same raised value the largest goes first, which is usually a
test run.

Not covered: a process that a pane hands to another parent outside the pane tree keeps the value it
inherited, which is what is wanted.

### F2. Idle stop with a short time (it-1)

1. The operator sets **Settings, General, Stop idle agents** to `1h` or `2h`, or writes
   `idleStop.after` in `am-config.json`.
2. The 5-minute pass in `server/src/idle-stop.js` reads the setting and uses 1 or 2 hours as the
   limit. Every other condition is unchanged: the pane waits for a prompt, nobody views it, nothing
   is typed, it is not pinned, it has no open delegation, queued prompt or live subagent, only the
   CLI and its known helpers run under it, and its conversation can be resumed.
3. A value the server does not know still reads as `never`; the API still answers 400 for it.

Limit of this flow, stated so nobody expects more: the idle clock starts at the pane's launch. After
a restart every revived pane counts from zero again.

### F3. Memory numbers (it-3)

1. `GET /api/diagnostics/memory` answers with three groups:
   - `process`: `rss`, `heapTotal`, `heapUsed`, `external`, `arrayBuffers` from
     `process.memoryUsage()`, and `heapSpaces` from `v8.getHeapSpaceStatistics()`.
   - `container`: `current`, `max`, `swapCurrent`, `swapMax`, the `memory.events` counters, and the
     `some` and `full` `avg60` figures of `memory.pressure`. A file that is missing reads as `null`.
   - `holders`: the number of sessions, running panes, delegation jobs, outbox rows and open
     WebSocket connections, and `scrollbackLimitBytes` (the configured limit per pane).
2. A timer takes a sample every 5 minutes. It also takes one when the resident size has crossed a
   256 MB step since the last sample, checked every 30 seconds, and when `oom_kill` has risen.
3. Each sample is appended to the sample file (section 5).
4. When `oom_kill` has risen since the last check, the server logs once per rise:
   `[memory] the kernel killed <n> process(es) in this container for memory (total <m>)`.
   The first check after boot records the counter and logs nothing.
5. Any failure to read a number or write the file is caught. It is logged once per error code and
   the timer goes on. Nothing in this flow can fail a request, a launch or a stop.

### F4. Measurement on the live deployment (it-4)

1. Deploy it-1 to it-3. Set idle stop to `2h`.
2. Confirm on a running pane that its root process and one tool process show `oom_score_adj` 500 and
   that the server shows 0.
3. After 2 and after 12 hours read `GET /api/diagnostics/memory` and the sample file.
4. Record in this plan: the share of resident size that is V8 heap, external memory and the rest;
   how resident size moves with the number of running panes; the figures before and after a set of
   panes is stopped.
5. Test one suspect: each pane's terminal keeps up to 64 MiB of scrollback
   (`server/src/runner.js:175`, `DEFAULT_SCROLLBACK_BYTES`). Restart once with
   `AM_SCROLLBACK_BYTES` at 8 MiB and compare the server's resident size at the same pane count.
6. Decide: lower the scrollback default, build it-5, or close the question.

### F5. Heap snapshot (it-5, conditional)

1. `POST /api/diagnostics/heap-snapshot`, operator origin only.
2. The server refuses with `409 memory-headroom` when the container's free room
   (`memory.max` minus `memory.current`) is below twice the heap in use, because writing a snapshot
   needs about that much.
3. Otherwise it writes `<AM_LOCAL>/diagnostics/heap-<UTC time>.heapsnapshot`, mode 0600, removes all
   but the newest 2, and answers with the file name and size. The server does not answer other
   requests while it writes; the watchdog logs the stall.

## 7. Configuration

| Name | Default | Secret | Meaning |
|---|---|---|---|
| `AM_PANE_OOM_SCORE_ADJ` | `500` | no | Kill priority of every pane, 0 to 1000. 0 leaves panes as they are. |
| `idleStop.after` in `am-config.json` | `never` | no | Gains `1h` and `2h`. |

Read in one place (`server/src/oom-priority.js`, called from the runner's module setup), not at each
launch. Documented in the README's environment table.

## 8. HTTP API

| Route | Who | Notes |
|---|---|---|
| `GET /api/diagnostics/memory` | Same as `GET /api/info` | Numbers only. No body. Not rate limited: it reads a few small files. |
| `POST /api/diagnostics/heap-snapshot` (it-5) | Operator origin (`requireReaderOperator`, `server/src/index.js:661`), header `X-AM-Request: 1` | `409 memory-headroom` when there is not enough room. |
| `PUT` of the config (existing) | unchanged | `idleStop.after` accepts `1h`, `2h`; any other unknown value is still 400. |

## 9. Iterations

Each iteration: write the named tests first and see them fail, implement, run the affected tests,
then `npm run verify` before the commit. One iteration, one reviewable change.

### it-0. Approvals

- The decisions D1 to D11.
- The new environment variable and the new route.
- The branch: Assumption: a new branch `feature/memory-outage-protection` from `main`, not the
  current `feature/agent-lifecycle-hardening`.

### it-1. Idle stop accepts 1h and 2h

Tests first:

- `server/test/idle-stop.test.mjs`: a pane quiet for 61 minutes is stopped with `after: '1h'` and
  kept with `after: '2h'` (reason `recent-screen`); `normalizeIdleStop({after:'3h'})` gives `never`.
- `server/test/idle-stop-http.test.mjs`: a config save with `1h` and with `2h` is stored and read
  back; `3h` answers 400.
- Web: the setting lists `1 h` and `2 h` (beside the existing test of `IdleStopSetting`, if there is
  one; otherwise a new small one).

Then the changes of section 4, rows 1 to 3, and the README sentence at line 180.

### it-2. Pane kill priority

Tests first:

- `server/test/oom-priority.test.mjs` (new): unset gives 500; `0` gives 0; `1000` gives 1000;
  `abc`, `-1`, `1001`, `5.5` give 500 and one log line; `oomPrefix(500,'linux')` is exactly
  `echo 500 > /proc/$$/oom_score_adj 2>/dev/null; `; `oomPrefix(0,'linux')` and
  `oomPrefix(500,'darwin')` are `''`.
- `server/test/pane-oom-priority.test.mjs` (new, skipped when not on Linux): a shell pane started
  through a test server reports 500 for its root process and for a child it starts; the server
  process reports its own starting value unchanged. With `AM_PANE_OOM_SCORE_ADJ=0` the pane reports
  the server's value.
- The existing idle stop and stop-escalation tests stay green: the pane's root is still
  `bash -lc`, which `isCliProcess` relies on (`server/src/idle-stop.js:26`).

Then `server/src/oom-priority.js` and the one-line change in `server/src/runner.js:2639`.

### it-3. Memory numbers

Tests first, in `server/test/memory-numbers.test.mjs` (new), with a fixture folder as cgroup root:

- the three groups are returned with the fixture's values; a missing file reads as `null`;
- the answer has no key other than the documented ones (guards against a leak of names or paths);
- a rise of `oom_kill` from 2 to 3 logs one line and a second check logs nothing; the first check
  logs nothing;
- the sampler writes one line per interval with an injected timer and clock, writes a `step` line
  when the resident size crosses 256 MB, and rewrites the file to 1,000 lines when line 2,001 would
  be written;
- a sample file that cannot be written logs once and the next tick still runs.

And one test in `server/test/api-http.test.mjs` or beside it: the route answers 200 with the three
groups.

Then `server/src/memory-numbers.js`, the route and the timer start.

### it-4. Measure

No code. The steps of F4. The results go into a new section "Measurements" of this plan, and the
decision of F4 step 6 into section 2.

### it-5. Heap snapshot (only if D10's condition holds)

Tests first, in `server/test/heap-snapshot.test.mjs` (new): refused with too little room; refused
without the operator origin; with room, one file of mode 0600 in the local directory and the third
snapshot removes the oldest. The writer is injected, so the test writes a small stand-in file.

### it-6. Docs and verification

- README: the idle stop times, `AM_PANE_OOM_SCORE_ADJ`, the diagnostics route and the sample file.
- `docs/adr/0003-pane-kill-priority.md`: why panes are raised instead of the server lowered, and why
  the value is set in the launch command.
- `npm run verify`, full.
- Manual end-to-end check: F4 steps 1 to 3.
- This plan's todo statuses.

## 10. Verification summary

| Level | What |
|---|---|
| Unit | `oom-priority.test.mjs`, `idle-stop.test.mjs`, `memory-numbers.test.mjs`, `heap-snapshot.test.mjs` |
| Integration | `pane-oom-priority.test.mjs` (real pane, Linux), `idle-stop-http.test.mjs`, the route test |
| Manual | F4 on the live deployment |
| Not testable here | That the kernel really kills a pane before the server. A test cannot cause a container memory kill without taking the test run down. The evidence is the `oom_score` reading (1000 against 696) and, after deploy, the next ledger entry with `oom_kill` above 0 and app exit not 137. |

## 11. Out of scope / future

- Memory cap and memory-aware admission; pane, depth and spawn caps (both postponed by the operator).
- Boot revive of fewer panes; stopping idle panes when memory pressure is high.
- One test run at a time across workspaces.
- A kill priority per kind of process (for example higher for test runs than for the CLI).
- The model probes (`server/src/claude-models.js:110`, `server/src/model-catalog.js:55`) and the
  shared Codex daemon keep the server's value.
- Carrying the idle clock across a restart.

## Requirements, acceptance criteria and traceability

### Functional requirements

- REQ-1: WHEN `idleStop.after` is `1h` or `2h` THEN the system shall stop a pane that meets every
  idle stop condition once it has been quiet for that time.
- REQ-2: WHEN a config save carries an `idleStop.after` other than `never`, `1h`, `2h`, `6h`, `24h`
  or `72h` THEN the system shall answer 400 and keep the stored value.
- REQ-3: WHEN the system launches a pane on Linux and the kill priority setting is above 0 THEN the
  pane's root process and every process it starts shall have that value as `oom_score_adj`.
- REQ-4: The system shall leave the `oom_score_adj` of the server process unchanged.
- REQ-5: WHEN `AM_PANE_OOM_SCORE_ADJ` is 0 THEN the system shall launch panes with the launch
  command unchanged.
- REQ-6: IF `AM_PANE_OOM_SCORE_ADJ` is set and is not an integer from 0 to 1000 THEN the system
  shall use 500 and log one line at boot.
- REQ-7: WHILE the system runs on a platform other than Linux, the system shall launch panes with
  the launch command unchanged.
- REQ-8: IF the write of the kill priority fails THEN the system shall still start the CLI.
- REQ-9: WHEN `GET /api/diagnostics/memory` is called THEN the system shall answer with the process,
  container and holders numbers of F3, with `null` for a number it cannot read.
- REQ-10: The system shall append one memory sample every 5 minutes, and one when the server's
  resident size has crossed a 256 MB step since the last sample.
- REQ-11: WHEN the container's `oom_kill` counter has risen since the last check THEN the system
  shall log one line with the rise and the total, and append a sample.
- REQ-12: The system shall keep the sample file at no more than 2,000 lines.
- REQ-13: IF a memory number cannot be read or a sample cannot be written THEN the system shall log
  the error once per error code and continue.
- REQ-14 (it-5): WHEN the operator requests a heap snapshot and the container's free room is at
  least twice the heap in use THEN the system shall write one snapshot file of mode 0600 to the
  local directory and keep at most 2.
- REQ-15 (it-5): IF the free room is below twice the heap in use THEN the system shall answer
  `409 memory-headroom` and write nothing.

### Non-functional requirements (ISO/IEC 25010:2023)

- NFR-1, Reliability (fault tolerance): no failure in the kill priority write, the memory reads or
  the sample writes changes the result of a launch, a stop or a request.
- NFR-2, Performance efficiency (resource use): one sample reads at most 6 small files and takes no
  terminal snapshot; the 30-second check reads `process.memoryUsage()` and one file.
- NFR-3, Security (confidentiality): the diagnostics answer and the sample file hold numbers only; a
  heap snapshot is never on the bucket and never served.
- NFR-4, Maintainability (modularity): the two new modules stay under 300 code lines and 50 per
  function; `server/src/runner.js` grows by no more than 3 lines.
- NFR-5, Compatibility (co-existence): a deployment that sets nothing behaves as before except for
  the raised pane value on Linux; `AM_PANE_OOM_SCORE_ADJ=0` restores today's behaviour exactly.
- NFR-6, Interaction capability (operability): the settings page shows the two new times with the
  existing control; no new UI.

### Acceptance scenarios

```gherkin
Feature: Idle stop with short times

  Scenario: REQ-1 a pane quiet for over an hour is stopped at 1h
    Given idleStop.after is "1h"
    And a waiting Claude pane with no viewer, no delegation and no other process
    And its screen and input have been quiet for 61 minutes
    When the idle stop pass runs
    Then the pane is stopped

  Scenario: REQ-1 the same pane is kept at 2h
    Given idleStop.after is "2h"
    And a waiting Claude pane quiet for 61 minutes
    When the idle stop pass runs
    Then the pane is kept with the reason "recent-screen"

  Scenario: REQ-2 an unknown time is refused
    Given idleStop.after is "2h"
    When a config save carries idleStop.after "3h"
    Then the answer is 400
    And idleStop.after is still "2h"

Feature: Pane kill priority

  Scenario: REQ-3 a pane and its child are raised
    Given the server runs on Linux with AM_PANE_OOM_SCORE_ADJ unset
    When a shell pane is launched and starts a child process
    Then the pane's root process has oom_score_adj 500
    And the child process has oom_score_adj 500

  Scenario: REQ-4 the server keeps its value
    Given the server started with oom_score_adj 0
    When three panes have been launched
    Then the server process has oom_score_adj 0

  Scenario: REQ-5 zero turns it off
    Given AM_PANE_OOM_SCORE_ADJ is "0"
    When a pane is launched
    Then the launch command has no write to oom_score_adj

  Scenario: REQ-6 a bad value falls back
    Given AM_PANE_OOM_SCORE_ADJ is "abc"
    When the server boots
    Then the pane value is 500
    And one line naming AM_PANE_OOM_SCORE_ADJ is logged

  Scenario: REQ-7 another platform is untouched
    Given the platform is "darwin"
    When the launch command is built with the value 500
    Then it has no write to oom_score_adj

  Scenario: REQ-8 a failed write does not stop the launch
    Given /proc/$$/oom_score_adj cannot be written
    When a pane is launched
    Then the CLI starts

Feature: Memory numbers

  Scenario: REQ-9 the route answers with the three groups
    Given a cgroup folder with memory.current 4000000000 and no memory.pressure file
    When GET /api/diagnostics/memory is called
    Then container.current is 4000000000
    And container.pressure is null
    And process.rss and holders.panes are numbers

  Scenario: REQ-10 a sample every 5 minutes and on a step
    Given the sampler runs with an injected clock
    When 5 minutes pass
    Then one line with why "interval" is appended
    When the resident size rises from 300 MB to 600 MB within 30 seconds
    Then one line with why "step" is appended

  Scenario: REQ-11 a kernel kill is logged once
    Given the first check read oom_kill 2
    When the next check reads oom_kill 3
    Then one line "the kernel killed 1 process(es)" is logged
    And a sample with why "oom-kill" is appended
    When the check after that reads oom_kill 3
    Then nothing more is logged

  Scenario: REQ-12 the sample file is capped
    Given the sample file has 2000 lines
    When one more sample is written
    Then the file has 1001 lines and the last one is the new sample

  Scenario: REQ-13 a write failure is not fatal
    Given the sample file cannot be written
    When two samples are taken
    Then one error line is logged
    And the second sample was still attempted

Feature: Heap snapshot (it-5)

  Scenario: REQ-14 a snapshot with enough room
    Given free room of 3 GB and 400 MB of heap in use
    When the operator posts to /api/diagnostics/heap-snapshot
    Then one file of mode 0600 is in the local diagnostics folder
    And at most 2 snapshot files exist

  Scenario: REQ-15 refused without room
    Given free room of 500 MB and 400 MB of heap in use
    When the operator posts to /api/diagnostics/heap-snapshot
    Then the answer is 409 with the code "memory-headroom"
    And no file is written
```

### Traceability

| REQ | Scenario | Test file (new unless noted) | Iteration |
|---|---|---|---|
| REQ-1 | "a pane quiet for over an hour is stopped at 1h", "the same pane is kept at 2h" | `server/test/idle-stop.test.mjs` (existing) | it-1 |
| REQ-2 | "an unknown time is refused" | `server/test/idle-stop-http.test.mjs` (existing) | it-1 |
| REQ-3 | "a pane and its child are raised" | `server/test/pane-oom-priority.test.mjs` | it-2 |
| REQ-4 | "the server keeps its value" | `server/test/pane-oom-priority.test.mjs` | it-2 |
| REQ-5 | "zero turns it off" | `server/test/oom-priority.test.mjs` | it-2 |
| REQ-6 | "a bad value falls back" | `server/test/oom-priority.test.mjs` | it-2 |
| REQ-7 | "another platform is untouched" | `server/test/oom-priority.test.mjs` | it-2 |
| REQ-8 | "a failed write does not stop the launch" | `server/test/oom-priority.test.mjs` (the prefix discards the error and ends with `;`) | it-2 |
| REQ-9 | "the route answers with the three groups" | `server/test/memory-numbers.test.mjs`, route test | it-3 |
| REQ-10 | "a sample every 5 minutes and on a step" | `server/test/memory-numbers.test.mjs` | it-3 |
| REQ-11 | "a kernel kill is logged once" | `server/test/memory-numbers.test.mjs` | it-3 |
| REQ-12 | "the sample file is capped" | `server/test/memory-numbers.test.mjs` | it-3 |
| REQ-13 | "a write failure is not fatal" | `server/test/memory-numbers.test.mjs` | it-3 |
| REQ-14 | "a snapshot with enough room" | `server/test/heap-snapshot.test.mjs` | it-5 |
| REQ-15 | "refused without room" | `server/test/heap-snapshot.test.mjs` | it-5 |

Code anchors the requirements rest on:

- `server/src/idle-stop.js:12`: `const AFTER=new Map([['6h',6*HOUR],['24h',24*HOUR],['72h',72*HOUR]]);`
- `server/src/api-validation.js:134`: `oneOf(b.idleStop.after, 'after', ['never', '6h', '24h', '72h']);`
- `server/src/runner.js:2639`: ``const full = `export AM_PANE_PID=$$; ${commandFor(session)}`;``
- `server/src/runner.js:2676`: `pty.spawn('bash', ['-lc', full], {`
- `server/src/index.js:638`: `stopIdleTimer = createIdleStop({`

## Assumptions and open questions

Assumptions:

- Assumption: the kernel's choice follows `/proc/<pid>/oom_score`. Read on 2027-01-02: 1000 for an
  empty shell with the value 500, 696 for the server. No memory kill was caused to prove it.
- Assumption: a test server can launch a real shell pane in `server/test` (as the stop-escalation
  tests do), so REQ-3 and REQ-4 can be tested with a real process.
- Assumption: the numbers a memory cap would need are the ones F3 returns; no cap is designed here.
- Assumption: the terminal library gives no cheap figure for the scrollback a pane really holds, so
  F3 reports the configured limit only.
- Assumption: this repository has no roadmap plan file and no GitLab project for this work, as for
  the lifecycle plan; no roadmap link and no work items were made.
- Assumption: the branch is a new `feature/memory-outage-protection` from `main`.

Open questions:

- Q1 (D4): is 500 the right value, or should panes be at 1000 so that even a small pane is picked
  before a server that has grown large? At 500 a server above roughly half the container's memory
  and swap limit would again outrank a small pane.
- Q2 (D8): may agents read `GET /api/diagnostics/memory`, or the operator only?
- Q3 (D9): is a small file on the bucket every 5 minutes acceptable, given the bucket is slow?
- Q4 (D3): should the idle clock survive a restart? Not planned; it decides how much idle stop
  frees on a deployment that restarts often.
- Q5: which branch, and does this ship before or after the lifecycle hardening branch merges?

Not proven:

- Why the server reached 1,123 MB. The 64 MiB scrollback limit per pane is a suspect, not a finding.
- Who sent the stop signal on 2027-01-02 10:37. The host and Docker logs were not readable.
- That idle stop at `2h` frees enough to matter on this deployment: four idle panes held 449 MB.

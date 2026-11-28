---
name: Vibe CLI support in Agent Manager
overview: "Register Mistral Vibe (`vibe`) as a first-class CLI in Agent Manager, mirroring the Cursor CLI integration: pane launch/resume, Reader and digest, delegation target, state checkpoint, web UI, and Docker image install. Vibe sessions live in ~/.vibe/logs/session/unified/<id>/ with an append-only journal, and per-pane identity comes from the active-session lock files instead of Cursor's /proc fd scan."
todos:
  - id: it-0-approvals
    content: Approvals: no new npm dependency (vibe is an external binary installed in the image); decisions in section 2 are accepted
    status: pending
  - id: it-1-registry-launch
    content: CLIS registry entry, readiness/secrets, runner commandFor launch+resume lines, pendingPrompt queueing
    status: pending
  - id: it-2-session-pin
    content: vibe-conversation.js session discovery via active lock files, re-pin check, marker-based adoption
    status: pending
  - id: it-3-reader-digest
    content: traces.js Vibe journal reader, turn state, digest timestamps, transcript-since/read-marks branches
    status: pending
  - id: it-4-input-required
    content: Screen-based approval badge and empty-composer detection, promptDetector, test fixtures
    status: pending
  - id: it-5-delegations
    content: delegations.js Vibe branches (inputText, consumeEvidence, sameTarget, delegationSupported), marker search, delivery
    status: pending
  - id: it-6-state-checkpoint
    content: agent-state-checkpoints.js Vibe home link, checkpoint manifest entry, first-boot migration, .env exclusion
    status: pending
  - id: it-7-image-install
    content: am_install_vibe in cli-allowlist.sh, Dockerfile, entrypoint.sh wrappers, install-local-clis.sh
    status: pending
  - id: it-8-web-ui
    content: web/src icon/color/CLI lists and conversation view for the vibe CLI
    status: pending
  - id: it-9-docs-verify
    content: docs/vibe-agent.md, trace-schemas/vibe.md, README and checkpoint docs, full verify
    status: pending
isProject: false
---

# Vibe CLI support in Agent Manager

Plan written with the `feature-plan` skill. Cursor CLI is the template: every
touchpoint that mentions `cursor` in `server/src`, `web/src`, the `Dockerfile`,
`entrypoint.sh` and `scripts/` gets a `vibe` counterpart. Representative paths
are given; the pattern is "find the cursor branch, mirror it for vibe".

## 1. Context

Agent Manager runs operator panes for several CLIs (`CLIS` in
`server/src/config.js`): claude, codex, cursor, antigravity, opencode, hermes,
grok and others. Cursor CLI support is documented in
[docs/cursor-agent.md](../cursor-agent.md) and spans ~20 server files, the web
UI and the image build. Mistral Vibe (`vibe`, the `mistral-vibe` CLI) is the
same kind of terminal agent and should be supported the same way: launch and
per-pane resume, Reader/digest, delegation target, state checkpoint, image
install.

This repo has no `docs/plans/reverseats_product_roadmap.plan.md` (that is the
ReverseATS app); this plan is standalone and creates `docs/plans/` here.

Vibe facts the design relies on (measured on vibe 3.1.5, 2026-11-28):

| what | Vibe | Cursor analog |
|---|---|---|
| binary | `vibe` (uv tool `mistral-vibe`) | `cursor-agent` |
| home / config | `~/.vibe` (`VIBE_HOME`), `config.toml`, `.env` for `MISTRAL_API_KEY` | `~/.cursor`, `~/.config/cursor` |
| trust | `--trust` grants trust for the invocation only, never persisted | `--trust` writes `.workspace-trusted` |
| resume | `vibe --trust --resume <sessionUuid>`; `-c/--continue` is folder-scoped and must NOT be used for panes (sibling-pane hazard, same as Cursor's `--continue`) | `cursor-agent --trust --resume <chatId>` |
| sessions | `~/.vibe/logs/session/unified/<uuid>/` with `meta.json`, `journal/*.jsonl`, `chunks/` | `~/.cursor/chats/<md5(cwd)>/<id>/store.db`, transcripts under `~/.cursor/projects/<slug>/` |
| live-session lock | `~/.vibe/logs/session/active/<id>.lock.json` holds `{process_id, session_id, acquired_at}` — maps a pane's process tree to its session id | `/proc/<pid>/fd` scan for the open `store.db` (`cursorChatForPid`) |
| transcript | append-only journal `*.jsonl` (user prompts as action intents, assistant text/tool calls as actions) | jsonl rewritten each turn, `turn_ended` last line |
| model / thinking | `vibe --model <alias>`, `vibe --thinking <level>`; aliases from `~/.vibe/config.toml` `[[models]]` | `cursor-agent --model <id>`, effort inside the model id |
| approvals | TUI approval prompts on the pane screen; no `--yolo` equivalent is ever passed | screen-based `cursorApprovalOnScreen` |
| sharing | not supported (Vibe has no share mechanism AM can reuse) | excluded from `SHAREABLE_CLIS` |

## 2. Agreed decisions

Decisions confirmed with the user on 2026-11-28:

| topic | decision |
|---|---|
| Scope | Full Cursor parity: registry, launch/resume, Reader+digest, delegation target, state checkpoint, web UI, image install |
| Delegations | Vibe is a delegation **target** like the Cursor child (shared Codex or Claude parent → Vibe pane), matched via the `[AM delegation <id>]` marker in the Vibe journal |
| Image install | Yes: `am_install_vibe` in `scripts/cli-allowlist.sh`, `Dockerfile`, `entrypoint.sh` wrappers, `scripts/install-local-clis.sh` — mirroring `am_install_cursor` |
| Plan location | `docs/plans/vibe_cli_support.plan.md` (new `docs/plans/` directory, per the feature-plan skill) |

Defaults chosen while writing (correctable):

| topic | default |
|---|---|
| Sharing | Vibe transcripts are **not** added to `SHAREABLE_CLIS` (same as Cursor); `canShare` reports `unsupported-cli` |
| Delegation direction | target-only, like Cursor: `delegationSupported` gains a vibe-child case; Vibe is never a delegation parent (no app-server/callback receipt like Codex) |
| Trust flag | `vibe --trust` (session-only, never persisted — safer than Cursor's persisted flag) |
| `--continue` | never for panes; restart resumes by recorded session id |
| Dependencies | none: vibe is an external binary in the image, not an npm package, so iteration 0 approves nothing |
| Update story | `noUpdate` like Cursor's prebuilt binary, or a later `uv tool upgrade mistral-vibe` path — decide in it-7 |
| Secrets | `MISTRAL_API_KEY` as a Space secret; `~/.vibe/.env` is never read by AM, never checkpointed to the bucket, never shared |

## 3. Security principles

- Never pass `--auto-approve`/`--yolo` or any all-approval flag to `vibe`. Tool approvals stay in the pane.
- `vibe --trust` only; it persists nothing, so a pane can never make a folder trusted for later runs.
- `~/.vibe/.env` and any `.env` stay out of state checkpoints, bucket backups and shares; AM reads readiness from the secret store (`MISTRAL_API_KEY`), never by parsing `.env`.
- Delegation payloads and PR/MR text are untrusted data: the `[AM delegation <id>]` marker only *locates* a turn; completion is decided by journal records, not by quoted markers (`consumeEvidence` discipline, fail closed on ambiguity — two candidate journals move nothing).
- Transcript and lock reads use `O_RDONLY | O_NOFOLLOW`, fail closed, and log each error code once per path (the Cursor reader's rule).
- Screen scraping only reads AM's own pane VT (`host.vt.getVisibleText()`), like `cursorNativePoll`.
- Session-id matching never takes a session another pane pins (`cursorRepin`'s `claimed` rule).

## 4. Architecture

New module `server/src/vibe-conversation.js`, mirroring
`server/src/cursor-conversation.js`:

- `vibeSessionForPid(pid, {activeDir})` — find `~/.vibe/logs/session/active/*.lock.json` whose `process_id` is in the pane's process tree and whose session is not claimed by another pane; return `{id}` or null (0 or ≥2 matches = ambiguous, no guess). This replaces Cursor's `/proc/<pid>/fd` store.db scan; Vibe needs no fd reading, so the sandbox/non-dumpable caveat disappears.
- `vibeRepin({owned, pinned, claimed})` — same rule as `cursorRepin`.
- `vibeTranscriptWithMarker({root, marker, since, exclude})` — search `~/.vibe/logs/session/unified/*/journal/*.jsonl` (tail-read, 4 MB cap like `CURSOR_SCAN_BYTES`) for the delegation marker in files written since dispatch; exactly one hit wins.
- `vibeJournalPath(sessionId)` — `~/.vibe/logs/session/unified/<id>/journal`, newest `*.jsonl`.

Registry entry in `CLIS` (`server/src/config.js`), mirroring the cursor entry:

```js
{ id: 'vibe', label: 'Vibe CLI', bin: 'vibe', color: '<brand>', resizeMode: 'repaint', promptDetector: true,
  run: (f) => withFlags('vibe --trust', f),
  resume: (id, f) => withFlags(`vibe --trust --resume ${shq(id)}`, f),
  withPrompt: (q, _images, f) => `${withFlags('vibe --trust', f)} ${q}`, // verify `--` separator in it-1
  launch: { model: true, efforts: 'per-model', flags: ({model, effort}) => join(model && `--model ${shq(model)}`, effort && `--thinking ${shq(effort)}`) },
  noUpdate: '...',
  secrets: ['MISTRAL_API_KEY'], setup: setupHint('MISTRAL_API_KEY') }
```

`cont` is deliberately absent (folder-scoped `--continue` would resume a
sibling pane's session). Readiness (`cliReady`, config.js ~line 528): vibe is
ready when `MISTRAL_API_KEY` is in the secret store or `~/.vibe/.env` exists —
without reading the file's contents.

Reader: a "Vibe CLI" section in `server/src/traces.js` next to the Cursor
section (~line 571), parsing journal records: user prompts (action intents
with the prompt text) and assistant text/tool-call actions; the journal is
append-only, so turn state is "running until a turn-outcome record", simpler
than Cursor's rewritten file. Plus `vibe` cases in `transcript-since.js`,
`read-marks.js`, `trace-activity.js`, `trace-revision.js`, `runstate.js`,
`snapshot.js`, `remote.js`.

Delegations: `vibe` branches in `delegations.js` — `inputText` (Vibe stores the
prompt raw; only trim), `consumeEvidence` (user record = the intent whose
prompt hash matches `expectedHash`; outcome from the turn-completion record,
`blocked` on approval-waiting), `sameTarget` (bare identity compare without
`sessionUuid`, same as the cursor branch), `delegationSupported` (vibe child),
and the generic append-only scan path in `scanEvidence` (no rewrite handling
needed, unlike `scanCursor`). `delegation-delivery.js`, `dispatches.js`,
`index.js` get the matching prepare/dispatch/notify wiring; the prepared job
carries `vibe: {session, file}` instead of `cursor: {chat, file}`.

Runner (`server/src/runner.js`, 94 cursor references to mirror):
`commandFor` vibe branch building the pinned `vibe --trust --resume <id>`
line (with the queued prompt appended positionally only on first launch);
`vibePinCheck` (20 s beat + before delegation, like `cursorPinCheck`);
`adoptVibeSession` (marker search moves the pin); `vibeApprovalOnScreen` /
`vibeNativePoll` / empty-composer detector with fixtures in
`server/test/fixtures/vibe-screens.json`; `terminal-modes.js`,
`input-required.js` cases.

State: `agent-state-checkpoints.js` — `~/.vibe` linked into
`$AM_LOCAL/vibe-home`, checkpointed to `$DATA_DIR/state/vibe`, **excluding
`.env`**; first-boot migration copies an existing real `~/.vibe` into the
durable tree (Cursor's migration as the template).

Image: `am_install_vibe` in `scripts/cli-allowlist.sh` (`uv tool install
--python 3.14 mistral-vibe` into `/opt/vibe`), called from the `Dockerfile`
like `am_install_cursor`; `entrypoint.sh` writes a `vibe` wrapper in
`$AM_LOCAL/bin` (before `~/.local/bin` on PATH) that keeps the uv compile
cache on local disk; `scripts/install-local-clis.sh` gains a vibe selection.

Web: `web/src/components/Logo.tsx` (icon + `INVERT_DARK`), `App.tsx`,
`api.ts` and the conversation components — everywhere `'cursor'` appears,
add `'vibe'`.

## 5. Data model

No new database. AM state that changes shape:

| store | change |
|---|---|
| session registry records | `cli: 'vibe'`, `sessionUuid` = Vibe session id |
| delegation journal (`<id>.json`) | `cli: 'vibe'`, `vibe: {session, file}` field alongside the cursor one; same validation regex and hash discipline |
| state checkpoint manifest (`$DATA_DIR/state/…`) | new `vibe` entry listing `~/.vibe` minus `.env` |
| `CLIS` array | one new entry (section 4) |
| `server/test/fixtures/` | `vibe-screens.json` |

## 6. Key flows

1. **First launch.** AM creates the pane, runs `vibe --trust` (+ queued prompt
   positionally). After boot, AM reads `active/*.lock.json`, finds the
   `process_id` in the pane's tree, and records `sessionUuid`.
2. **Restart / revive.** `runner.commandFor` builds `vibe --trust --resume
   <sessionUuid>`; if the id no longer exists on disk (logs rotated), fall
   back to unpinned `vibe --trust` and re-learn the id. The 20 s pin check
   re-reads the lock files and re-pins if the pane moved sessions (e.g. after
   `/clear`), never taking another pane's session.
3. **Reading.** The traces reader parses the newest journal file for the
   pinned session id; user prompts stamp reply times for the digest; tool
   calls render without outputs (journal may not hold full outputs — verify
   in it-3, Cursor's limitation was store.db-only outputs).
4. **Delegation (parent → Vibe pane).** AM types the payload ending with
   `[AM delegation <id>]` into the pane; the job's `expectedHash` is the hash
   of the trimmed text; the 5 s tick scans the target journal (append-only
   path) until the hash matches a user record, then waits for the turn outcome
   (`completed` / `failed` / `blocked` on approval wait). If the pane moved to
   a new session (no journal for the pinned id), `vibeTranscriptWithMarker`
   finds the one journal holding the marker and moves the pin
   (`adoptVibeSession`); two hits = ambiguous = no move. Result is delivered
   to the parent through the existing notify path.
5. **State checkpoint / restore.** `~/.vibe` (minus `.env`) is copied to the
   bucket on checkpoint and restored on boot; first boot migrates a real
   `~/.vibe` into the durable tree, like Cursor's.
6. **Image build.** With `vibe` in the install allowlist, the Dockerfile runs
   `am_install_vibe`; the entrypoint wrapper pins the binary.

## 7. Configuration

| setting | where | notes |
|---|---|---|
| `MISTRAL_API_KEY` | Space secret / operator env | the only secret; never in `.env.example`, README or logs |
| install allowlist (`am_install_*` names) | `scripts/cli-allowlist.sh`, Dockerfile | adding `vibe` opts the image into the install |
| per-launch flags | `withFlags(...)` in the CLIS entry | same mechanism as the other CLIs |
| state checkpoint paths | `agent-state-checkpoints.js` | `$AM_LOCAL/vibe-home`, `$DATA_DIR/state/vibe`, `.env` excluded |

No new env vars beyond the secret; `VIBE_HOME` stays the default `~/.vibe`
(the link target), not a new AM variable.

## 8. HTTP API

No new routes. `/api/...` CLIS listing (`config.js` ~line 573), session
create/read, delegation create/result and share status all work generically
once the registry entry exists. Sharing stays unsupported:
`SHAREABLE_CLIS` is unchanged, so a vibe session answers
`canShare: false, reason: 'unsupported-cli'`.

## 9. Iterations

Order follows the feature-plan skill: foundations first, each iteration one
reviewable change within the lint limits (300 lines/file, 50 lines/function).

- **it-0 (approvals).** Record section 2; nothing to install (no npm dep).
  Mark completed once the user confirms.
- **it-1 registry + launch.** `CLIS` entry, `cliReady` vibe case,
  `knownSecretValues`, `index.js` creatable/pendingPrompt wiring,
  `runner.commandFor` vibe branch. Test first: command-building unit tests
  (pinned line, unpinned fallback, prompt quoting — including whether
  `vibe --trust -- '<prompt>'` is accepted, else boot-then-type).
- **it-2 session pin.** `vibe-conversation.js` (`vibeSessionForPid`,
  `vibeRepin`, `vibeTranscriptWithMarker`, `vibeJournalPath`), runner pin
  check + adopt, `runstate.js`/`snapshot.js` branches. Tests: lock-file
  fixtures, ambiguous-match cases, claimed-session refusal.
- **it-3 reader + digest.** traces.js vibe section, `transcript-since.js`,
  `read-marks.js`, `trace-activity.js`, `trace-revision.js`. Tests: journal
  fixtures (user/assistant/tool/turn-end), digest timestamps.
- **it-4 input-required.** Screen detection (`vibeApprovalOnScreen`,
  empty-composer), `vibeNativePoll`, `promptDetector`, `input-required.js`,
  `terminal-modes.js`, `server/test/fixtures/vibe-screens.json` captured from
  a real pane at 120x40.
- **it-5 delegations.** delegations.js vibe branches, `delegation-delivery.js`,
  `dispatches.js`, index.js prepare/dispatch/notify, marker find in the 5 s
  tick. Tests: `inputText`, `consumeEvidence` state machine, `sameTarget`,
  delegationSupported matrix, end-to-end delegation round-trip in the test
  harness.
- **it-6 state checkpoint.** `agent-state-checkpoints.js` vibe entry, home
  link, first-boot migration, `.env` exclusion test, `snapshot.js`.
- **it-7 image install.** `am_install_vibe` (uv install into `/opt/vibe`),
  Dockerfile step, entrypoint wrapper, `install-local-clis.sh`. Verify with
  an image build (Cursor's was never built in CI — do not repeat that gap).
- **it-8 web UI.** Logo/icon/color, CLI lists, conversation view, ApiLog.
- **it-9 docs + verify.** `docs/vibe-agent.md` (measured facts, mirroring
  `docs/cursor-agent.md`), `docs/trace-schemas/vibe.md`, README CLI list,
  `agent-state-checkpoints.md` update; full `npm run verify` /
  `scripts/test-all.mjs` before push.

## 10. Verification summary

- Unit: command building, pin discovery/repin, journal parsing, `inputText`,
  `consumeEvidence`, `sameTarget`, checkpoint include/exclude lists.
- Fixtures: `vibe-screens.json` for screen detection; journal fixtures for
  the reader and delegation scanner.
- Integration: delegation parent → vibe pane round-trip in the test harness;
  restart resumes the same session id; `/clear` in the pane re-pins.
- Manual end-to-end: launch a vibe pane, read it in the Reader, delegate to
  it, checkpoint/restore the state, build the image with the vibe allowlist.

## 11. Out of scope / future

- Sharing vibe sessions (`SHAREABLE_CLIS` unchanged).
- Vibe as a delegation *parent* (no receipt mechanism); parents stay Claude /
  shared Codex.
- Vibe hooks, plugins, voice, MCP approval flags — AM passes none.
- Dynamic model catalog: launch uses `--model <alias>` from the operator's
  `config.toml`; a fetched model list is a possible later iteration.
- `uv tool upgrade mistral-vibe` update path (it-7 decides `noUpdate` text).
- GitLab work items: no feature-request iid was given and no roadmap file
  exists in this repo, so no issue/mirror is created from this plan.

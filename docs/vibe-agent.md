# Vibe CLI as an agent

**Status:** in place (server integration, state checkpoint, image install), 2026-11-28.
Plan: [plans/vibe_cli_support.plan.md](plans/vibe_cli_support.plan.md).

Mistral Vibe (`vibe`, the `mistral-vibe` uv tool) is registered as the `vibe`
CLI in `server/src/config.js`. Everything below was measured on **vibe 3.1.5**
running in this repository's own session directory (`~/.vibe`), on 2026-11-28.

## Launch and resume

```
vibe --trust                                # first launch (unpinned)
vibe --trust --resume <sessionUuid> [--model '<alias>'] [--thinking '<level>'] [-- '<queued first prompt>']
```

- `--trust` grants folder trust **for this invocation only** and persists
  nothing (unlike Cursor's `--trust`, which writes `.workspace-trusted`), so a
  pane can never mark a folder trusted for later runs. `--auto-approve` /
  `--yolo` are never passed.
- **Never `-c` / `--continue`:** it is folder-scoped and would resume a sibling
  pane's session (same hazard as Cursor's `--continue`), so the registry entry
  has no `cont`. A restart resumes the pane's own session by id, existence-
  checked in JS (`runner.commandFor`): if `~/.vibe/logs/session/unified/<id>`
  is gone (logs rotated/purged), the pane starts fresh instead of erroring.
- The positional prompt rides behind `--`, so a prompt reading `--yolo` or
  `--version` reaches the model as text, not as a flag.
- **Pin:** the pane's `sessionUuid` is learned from
  `~/.vibe/logs/session/active/<id>.lock.json`, which holds
  `{process_id, session_id}`; `vibeSessionForPid` matches a lock whose
  `process_id` is in the pane's process tree (walked over `/proc/<pid>/stat`).
  Zero or several matches is ambiguous — no guess. The check runs every 20 s
  and before a delegation (`scheduleVibeCapture`), follows `/clear` and `/new`,
  and never takes a session another pane pins. Unlike Cursor there is no
  `/proc/<pid>/fd` read, so a non-dumpable process is not a problem.
- **Sign-in / readiness:** `MISTRAL_API_KEY` (a Space secret) or a non-empty
  `~/.vibe/.env`. AM checks the file's presence only, never its contents.

## Model and effort

`vibe --model <alias>` and `vibe --thinking <level>` are launch flags
(`launch: { model: true, efforts: 'per-model' }`). Vibe has no `vibe models`
list command, so the model list comes from Vibe's own catalog cache
(`~/.vibe/model_catalog_cache.json`, refreshed by the CLI from the Mistral
API): `parseVibeCatalog` in `model-catalog.js` maps each model's
`parameters.reasoning` levels to its per-model effort choices.

## Where Vibe keeps things

| what | path |
|---|---|
| home / config | `~/.vibe` (`VIBE_HOME`): `config.toml`, `.env` (the API key — never read, checkpointed or shared), `trusted_folders.toml` |
| sessions | `~/.vibe/logs/session/unified/<uuid>/` — `meta.json`, `journal/*.jsonl`, `chunks/*.json` |
| live-session lock | `~/.vibe/logs/session/active/<id>.lock.json` (`{process_id, session_id}`) |

## Journal (the transcript AM reads)

`~/.vibe/logs/session/unified/<id>/journal/*.jsonl` is an **append-only**
record stream; files rotate within the session dir (the newest is followed).
Record types seen on 3.1.5: `core_input` (a user turn:
`payload.input = {type:'user_message', turn_id, content:[{type:'text',…,_meta:{vibe_client_message_id}}]}`),
`action_intent`, `action_result` (one model step:
`payload.result.result = {finish_reason, parts:[{content:[text | tool_call]}]}`),
`projection_delta`, `command_reserved`, `receipt_succeeded`.

- Records carry `sequence` but no timestamp; prompt times for the digest come
  from the session's `chunks/*.json` entries (`createdAt`, keyed by
  `vibe_client_message_id`).
- **Turn state:** the turn is running while the last record is a `core_input`,
  or the last `action_result` has `finish_reason: 'tool_call'`; `'stop'` ends
  the turn. Any other finish reason fails the turn (`harness-<reason>`).
- **Reader/digest:** `parseVibe` in `traces.js`; the trace panel normalizer is
  `normalizeVibe`; harness sniffing keys on the `core_input`/`action_result`/
  `projection_delta` record types (checked before Codex's bare-`payload`
  rule, since Vibe records carry `payload` too).
- **Not shareable:** like Cursor, Vibe is not in `SHAREABLE_CLIS`.

## Delegations

A delegated message ends with `[AM delegation <id>]`; the job's
`expectedHash` is the SHA-256 of the trimmed prompt (`inputText` for `vibe` is
the identity — the journal stores the prompt verbatim). `scanVibe` re-reads a
consistent tail of the session's newest journal with fresh evidence on every
5 s tick (rotation-safe, fail-closed like `scanCursor`). If the pane moved to a
new session, `vibeTranscriptWithMarker` finds the one journal holding the
marker and `adoptVibeSession` moves the pin; two hits are ambiguous and move
nothing. `delegationSupported`: a shared Codex parent or a Claude parent can
target a Vibe pane, like the Cursor child; Vibe is never a parent.

## Image and state

- **Install.** `am_install_vibe` in `scripts/cli-allowlist.sh` runs
  `uv tool install --python 3.14 --tool-dir /opt/vibe mistral-vibe`, links
  `/opt/vibe/bin/vibe` into the bin dir and verifies `--version`. The
  `Dockerfile` calls it like `am_install_cursor` (an allowlist that omits
  `vibe` skips it; a uv lookup/download failure is best-effort, but a package
  that installs and does not link or run `--version` fails the build), and
  `scripts/install-local-clis.sh` installs it
  locally. `entrypoint.sh` writes a `vibe` wrapper in `$AM_LOCAL/bin` (ahead of
  `~/.local/bin` on PATH) that keeps uv's cache on local disk.
- **State.** `~/.vibe` is linked to `$AM_LOCAL/vibe-home` and checkpointed to
  `$DATA_DIR/state/vibe` by `scripts/agent-state.sh` (adapter `vibe`), with
  `.env` excluded on checkpoint, restore, prune and `migrate-vibe`, so the API
  key never reaches the bucket. First boot migrates a real `~/.vibe` into the
  durable tree, kept as `*.pre-agent-state`.

## Not done yet

- **Web UI parity.** No `logos/vibe.png` in the web app, no `vibe` entry in
  `INVERT_DARK` (`web/src/components/Logo.tsx`), so vibe panes request
  `/logos/vibe.png` and fall back to `shell.png` (plan it-8, still pending).
- **Screen-based input-required.** No captured Vibe screens exist yet, so the
  entry has no `promptDetector`/`confirmSubmit` and no native screen poll;
  automatic input to a booting pane is skipped (the sender says so) instead of
  guessed. Capture `server/test/fixtures/vibe-screens.json` from a real pane to
  add it, like `cursor-screens.json`.
- **Not checked:** an image build and first boot (Docker was not available
  here), whether `vibe login`/browser sign-in completes from a Space (the setup
  text therefore recommends the key), and the `--` separator on a resumed
  session with a queued prompt (`vibe --trust --resume <id> -- '<prompt>'`).

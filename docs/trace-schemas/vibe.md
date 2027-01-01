# Vibe CLI

Version checked: `vibe --version` → `vibe 3.1.5`, observed through the live
session journal under `~/.vibe/logs/session/unified/<id>/journal/` on
2026-11-28. See [../vibe-agent.md](../vibe-agent.md) for the AM integration.

## On-disk shape

| what | path |
|---|---|
| session | `~/.vibe/logs/session/unified/<uuid>/` (`meta.json`, `journal/*.jsonl`, `chunks/*.json`) |
| live lock | `~/.vibe/logs/session/active/<id>.lock.json` = `{process_id, session_id, acquired_at}` |
| config / secrets | `~/.vibe/config.toml`, `~/.vibe/.env` (never read by AM) |

## Journal records (append-only jsonl, rotates within the session dir)

Every record: `{type, payload, sequence, record_sha256, previous_record_sha256, recovery_journal_record_version}`.
No per-record timestamp; prompt times come from `chunks/*.json` (`createdAt`,
entry `id` = the `vibe_client_message_id` a `core_input` references).

| type | meaning |
|---|---|
| `core_input` | a user turn: `payload.input = {type:'user_message', turn_id, mode, content:[{type:'text', text, _meta:{vibe_client_message_id}}]}` |
| `action_intent` | a model step was requested: `payload = {action_id, kind, request, …}` |
| `action_result` | that step's result: `payload.result.result = {finish_reason, parts:[{content:[{type:'text',text} \| {type:'tool_call', name, input}]}]}` |
| `projection_delta` | UI projection (not conversation) |
| `command_reserved`, `receipt_succeeded` | internal |

`finish_reason`: `'tool_call'` = the turn is still working; `'stop'` = the
turn ended; anything else = the turn failed.

### Vibe 3.2.9 (observed 2026-12-30)

The readers accept these shapes and the ones above:
(Vibe 3.2.10 keeps these record shapes: its journal code was compared with 3.2.9 on
2027-01-01. No live 3.2.10 session has been read yet.)

- `core_input`: the turn is `payload.input.command = {type:'user_message', …}`.
  Hook, tool and model results are `core_input` records too, with another
  `command.type`.
- `action_result`: also written for hooks and tools, without `finish_reason` and
  `parts`; those are not model steps.
- `parts[]`: `{type:'text', text}`, `{type:'tool_call', id, name, arguments_json}`
  (a JSON string) and `{type:'reasoning', content}`, which is never an answer.
- `callback_registered`: `payload = {callback_id, kind:'approval', routing:{createdAt, …}}`,
  a permission request on screen. `callback_resolved` with the same `callback_id`
  answers it. A delegation whose request is open for 60 s ends `blocked`
  (`input-required`); later results of that turn are not sent.

## Reader mapping (server/src/traces.js)

- harness sniff: `core_input` / `action_result` / `projection_delta` records
  sniff as `vibe` (checked before Codex's bare-`payload` rule).
- digest (`parseVibe`): `core_input` → prompt (+turn, untimed — journal
  records carry no timestamp and the worker parser gets file text only);
  each `action_result` part → assistant text / tool call. `running` = last
  record is a `core_input` or the last `action_result` is still `tool_call`.
  The trace panel (`normalizeVibe`) additionally resolves prompt times from
  `chunks/*.json` (`createdAt`, keyed by `vibe_client_message_id`).
- trace panel (`normalizeVibe`): same records → `{role, blocks[]}`; activity
  `working`/`waiting` from the last record.
- delegations (`delegations.js`): user match = `core_input` whose trimmed text
  hashes to the job's `expectedHash`; completion = `action_result` with
  `finish_reason:'stop'` (answer accumulated across parts) and
  `'harness-<reason>'` failures. `scanVibe` re-reads a 4 MB tail of the newest
  journal with fresh evidence each tick; rotation is followed by file name.
  When the journal has no outcome, `vibeCheckpointTurn` reads the checkpoint below.

## Checkpoint (Vibe 3.2.9, observed 2026-12-28)

Vibe starts a new journal every few records, keeps the last two, and leaves an
empty one at the end of a turn, so a turn's prompt and end can be pruned before
a 5 s scan sees them. The checkpoint keeps both:

| file | used fields |
|---|---|
| `CURRENT` | `generation` |
| `generations/<generation>/projection-state.json` | `snapshot.latestTurn = {id, inputEntryId, status}`; status `in_progress`, `completed`, `failed` or `interrupted` |
| `generations/<generation>/manifest.json` | `projection_state.chunks`: names of `chunks/<sha256>.json`, one of which holds the user entry with id `inputEntryId` |
| `generations/<generation>/checkpoint.json` | `turn = {turn_id, outcome:{type, output:[{type:'text', text}]}}`, the final answer |

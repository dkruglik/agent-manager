# Slack integration analysis — AgentManager

**Question asked:** how should Slack integrate with Agent Manager so that (a) an
agent notifies Slack when it finishes a job or needs user action, (b) Slack can
send actions back and add new tasks, and (c) anything already read or acted on
inside Agent Manager does not produce a Slack notification? Analysis covers
alignment with that idea, stability, performance, re-use of the current
solution, and fit with the AgentManager concept.

## Verdict

The current solution (`server/src/messengers/`, adapter in
`server/src/messengers/adapters/slack.js`, contract in `docs/messengers.md`,
~3.8k lines + ~25 test suites) already implements the requested two-way
integration end to end. There is nothing to rebuild: the right move is to
re-use this subsystem as-is, extend it only through its documented seams
(adapter interface, binding `events`, card kinds), and treat the gaps listed
at the end as follow-ups.

## Requirement → existing mechanism

| Requirement | Where it lives | How it works |
| --- | --- | --- |
| Agent → Slack: job finished | `messengers/finished.js` (`checkFinished`), `finished-digest.js` | When a session settles into `waiting` for `MESSENGER_FINISHED_DELAY_MS` (default 8 s, validated in `config.js`), a top-level `finished` card with the latest assistant text (clipped to 2800 chars, credential-filtered) is posted once per output version. Opt-in `transcript` event mirrors every assistant message into the agent's bot thread instead (`outbound.js`) and suppresses `finished` for that binding. |
| Agent → Slack: user action required | `bridge.js` `checkInput`/`postInput`, `messengers/hook-decisions.js`, `messengers/claude-approvals.js` | `input-required` cards, on by default per binding. Shared Codex gets typed questions/options; Claude Code permission prompts and `AskUserQuestion` get Approve/Deny buttons via a blocking hook (`POST /api/messengers/claude-hook`, 120 s decision window, opt-in per binding); other CLIs get a kind-only card linking to the terminal. |
| Slack → agent: provide action | `messengers/replies.js` (`ReplyRouter`) | Button press on a card → typed answer (`host.answer` → Codex app-server, or the waiting Claude hook). Reply in an open question card's thread answers it. |
| Slack → agent: add a new task | `messengers/threads.js` routing + `messengers/outbox.js` | Free text routes in order: card thread → bot thread → `name:`/`@name` prefix → the channel's single agent. The prompt is persisted as an outbox row (fsync + dir fsync) **before** Slack is acked, then drained with an idempotent request id (RFC-9562 v8 UUID of `adapter:channel:ts`) and a classified outcome (`delivery-outcome.js`: delivered / pending / submitted — submitted is never replayed). |
| Read in Agent Manager → no Slack notification | `read-marks.js` + `finished.js` | Read marks are server-side (`DATA_DIR/read-marks.json`, acknowledged by the web UI, monotonic per transcript generation). `finishedDigest` computes `read: covers(mark, latest)`; `checkFinished` skips the post, marks the output announced, and logs `skipped-read`. First look at a session is a baseline, so binding a channel never replays old answers. |
| Action performed in Agent Manager → no Slack notification / no stale card | `bridge.js` `checkInput`, `hook-decisions.js` `settle` | Every tick, cards whose dialog is no longer open are closed in Slack with "Answered or dismissed outside this chat."; a late button press gets "This request is already closed."; when one channel answers a hook card, the other channels' cards close. |

So the dedup rule you asked for exists in both directions and is persisted
across restarts (`messengers.json` outbound records, `settledIds`/`deliveredIds`/
`submittedIds` caps of 500).

## Fit with the AgentManager concept

- **Clean seam:** the bridge talks to AgentManager only through the `host`
  interface (`server/src/index.js:4236-4284`: sessions, groups, privacy lock,
  digest, open requests, typed answer, classified deliver, ready-after-revive)
  and to Slack only through the adapter interface (`docs/messengers.md`,
  "Adding a messenger"). Adding Telegram later does not touch agent logic.
- **Slack is the human channel, not the agent bus.** Agent-to-agent delegation
  stays on the local AM API (`POST /api/agents/:id/prompt` with
  `completion:"notify"`, `/api/delegations/:id`) — the `agent-manager-delegation`
  skill states this explicitly ("Slack is not a separate orchestration API for
  agent-to-agent work"). A person in Slack addresses one agent by name; that
  agent can then delegate onward through AM. A finished delegation lands as an
  attributed result in the parent's transcript, which in turn triggers the
  parent's `finished` card if its binding is connected — so "job finished"
  notifications compose with the delegation model without Slack knowing about it.
- **Bindings, not global:** a channel is bound to a session or a group
  (`POST /api/messengers/bindings`), with per-binding events
  (`input-required`, `finished`, opt-in `transcript`), allowed user IDs and
  opt-in approvals. Settings UI: `web/src/components/MessengersSection.tsx`.
- **Privacy lock respected:** a real lock stops all cards and deliveries;
  startup `checking` holds cards but lets the transcript mirror run. Lock
  state reaches the bridge only via `lockState`/`onLock`/`lockScope`.
- **Config:** typed config in `config.js` (`MESSENGERS`: `SLACK_BOT_TOKEN`,
  `SLACK_APP_TOKEN` from env, `MESSENGER_FINISHED_DELAY_MS` validated,
  `AM_PUBLIC_URL` for card links). Secrets never in `messengers.json`.

## Stability

- **Socket Mode** (server dials out): no public URL/port needed — works on a
  VPS, laptop, or private Space. Ping every 30 s, silent-after-120 s detection,
  reconnect back-off; Slack's hourly `disconnect` refresh is not treated as a
  real reconnect.
- **Backfill on real reconnects** from persisted watermarks (`backfill.js`):
  5 pages × 200, 1-hour cutoff with one ephemeral notice per affected user,
  idempotent against `deliveredIds`/`settledIds` so nothing is delivered twice.
- **Persist-then-ack:** an inbound chat message becomes a durable outbox row
  before Slack is acked; a failed write leaves the event unacked for Slack
  redelivery. Crash during a send is covered by the pre-claimed delivered id —
  the row is deleted on restart instead of re-sent (`already-delivered`).
- **Failure isolation:** per-binding back-off 5 s → 5 min (`bridge.noteOutcome`)
  with public error text only in Settings; Slack 429 honoured (≤5 s waited and
  retried twice, longer fails the call and skips just that binding); one hung
  session does not block others (one send per agent at a time, others proceed).
- **State safety:** corrupt `messengers.json` is moved aside, never
  overwritten; malformed entries dropped on load; fsync-before-rename writes;
  24 h row expiry (+1 h grace for in-flight sends); clean `stop()` settles
  waiting hooks and drains in-flight work.
- **Security:** allowed-users per binding (channel membership is not enough),
  approvals opt-in, credential filter (`audit-credentials.js`) on every outbound
  text before clipping/splitting, invisible Unicode shown as `\uXXXX` on
  approval cards, message text never logged, tokens only in env.

## Performance

- One tick per 2 s, overlap-guarded (`ticking` flag); per binding+session
  digest reads throttled to 5 s; `finished` looks stop 60 s after the settle
  window, so an **idle session costs one stat** (trace revision check); the
  `transcript` mirror is unbounded in time but equally cheap when idle
  (memoized parse by mtime/size, LRU caches: 64 sessions, 1000 tail versions).
- Hard caps everywhere: 5 transcript messages and 12 Slack calls per tick per
  session, 20 thread roots, 50 delivered ts, 500 request ids, stored texts cut
  at 2 KB, finished card clipped at 2800 chars, long messages split across
  blocks instead of dropped.
- Outbound drain sends one prompt at a time per agent in `ts` order; a held row
  blocks only its own agent's later rows.
- Rate-limit aware: a tick never sleeps long; a long `Retry-After` skips only
  the affected binding.

## Re-use plan (what to keep, what not to build)

1. Keep the adapter interface and `SlackAdapter`; any new chat service is a new
   file in `server/src/messengers/adapters/` registered in `ADAPTERS` — no
   changes to agent logic.
2. Keep the bridge/outbox/read-marks/lock wiring exactly as is; new
   notification kinds are new entries in a binding's `events` and new card
   builders in `cards.js`.
3. Do **not** build a second Slack client, a second notification path, or a
   Slack-based agent-to-agent bus (the AM API already owns that; see the
   delegation skill).
4. Do not duplicate the read-mark dedup: reuse `read-marks.js` for any future
   "don't notify what was already seen" rule.
5. Web Push (`server/src/push.js`) is a separate, agent-initiated device-push
   channel; leave it as is — Slack cards and push are complementary, not
   overlapping.

## Gaps and risks (as documented in `docs/messengers.md`)

- `input-required` cards are intentionally **not** suppressed by read marks —
  a still-open dialog is an action requirement even if output was read. Read
  marks track output, not dialogs. If the intent is "don't post a card for a
  dialog that was already answered in AM", that is already handled by card
  closing on the next tick, not by suppression at post time.
- Backfill has no per-thread watermark for replies inside bot threads, so
  replies that arrive during downtime in those threads are not fetched (known
  gap).
- `transcript` mirror sends full agent output (file contents, command output)
  to anyone in the channel — keep it opt-in and warn (already done).
- Gemini/OpenCode cards are kind-only (no typed answers from chat yet);
  Hermes/OpenClaw have no dialog signal.
- Agent Manager has no login of its own: anyone who can reach the API can
  change bindings. Slack does not widen that boundary.
- Transcript restart detection has a known limit: Claude compaction inside the
  same JSONL is not detected as a restart for the sender preamble.

## Recommendation

Adopt the existing messenger subsystem as the Slack integration; expose it to
users as "connect a channel in Settings → Messengers". For the two-way
notification requirement, no new code is needed: `finished` + `input-required`
cards cover agent → Slack, card buttons/threads/`name:` messages cover
Slack → agent, and `skipped-read` + card-closing cover the "already handled in
Agent Manager" dedup. Any follow-up work should go through the adapter/event
seams above, with tests in `server/test/messengers-*.test.mjs` (fake adapter,
no real Slack).

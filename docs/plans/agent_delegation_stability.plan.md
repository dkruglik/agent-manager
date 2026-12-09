---
name: Agent-to-agent delegation stability and CLI parity
overview: "Make AM delegation stable, quick and CLI-agnostic: a durable retrying outbox behind fire-and-forget prompts (row-before-attempt, idempotent by requestId, terminal-state guarded against in-flight races), a capability-based completion-subscription matrix with an explicit reader registry, two-tier completion detection (exact transcript matching where a reader exists; an armed, 120 s-quiet state observation otherwise), a notify-dispatch retry that only ever re-sends an attempt proven untyped and never replays a restored in-flight dispatch, a verified clear-only input-line route on the per-pane send chain, and honest trust-model wording. Directly unblocks the unattended agent-to-agent pipelines that the 2026-12-01 input-line-busy wedge stopped, on both delivery channels."
todos:
  - id: it-0-approvals
    content: "Approvals: decisions in section 2 accepted; no new npm dependency"
    status: completed
  - id: it-1-split
    content: "Pure refactor, no behavior change - split delegations.js (scan/text modules) and add the file-size test before any iteration grows it"
    status: completed
  - id: it-2-input-line
    content: "Busy-line flag on GET /api/agents/:id (detail only) + audited clear route on the send chain, verified by a positive three-way composer reading"
    status: completed
  - id: it-3-outbox
    content: "Durable terminal-state-guarded outbox for agent prompts + untyped-failure retry of notify dispatches (dispatch-pending state)"
    status: completed
  - id: it-4-matrix
    content: "Capability matrix with reader registry; receipts generalized, created exclusively by link-commit"
    status: completed
  - id: it-5-completion
    content: "Two-tier completion: transcript tier kept, armed + 120 s-quiet + screen-verified state-observation tier for the rest"
    status: completed
  - id: it-6-docs-verify
    content: "Workflow doc + delegation skill updates, parity sync, full npm test"
    status: in_progress
isProject: false
---

# Agent-to-agent delegation stability and CLI parity

Plan written with the `feature-plan` skill. **Revision 3 (2026-12-01):**
revised through `:create` after the round-2 `:check` review
(`docs/plans/reviews/agent_delegation_stability.review.md`, verdict fail).
Revision 2 fixed the round-1 findings (F-CITE, F-IDEM, U-NOTIFY-GAP,
U-AUTHZ, U-REQID-FILE, U-BOOT-WIRING, U-CAP-MIRROR, U-PENDING-BURN,
U-LINT-MATH, U-REQ-LABELS and the rest). Revision 3 addresses the round-2
findings; rows and flows changed by it are marked (R3, <id>):

| id | what changed |
|---|---|
| C-1 | Notify dispatch retry no longer reuses `dispatching`. A persisted per-attempt marker, a new `dispatch-pending` state for untyped failures only, observe-only restore of `dispatching`, a bounded attempt count (F6, REQ-15). |
| C-2 | Classification goes through `classifyDeliveryError(runtime, error)` behind a new `classify` port; no port means `dispatch-uncertain`, so `delegations.test.mjs:29-34` stays green unedited (§2, F6, REQ-15, §10). |
| C-3 | Two defects under one id: (a) the callback receipt is created by link-commit, not tmp+rename (§3.3, §5, F7, REQ-17); (b) a terminal-state guard (`sending` marker, cancel refuses in-flight rows; R4 replaced the compare-and-set, see D-3) removes the in-flight resurrection race of the outbox cancel route and of notify dispatch (§3.9, F2, F10, REQ-13). |
| C-4 | State tier pinned: armed by a pane repaint after the confirmed dispatch (a sampled state in R3, replaced in R7, Z-5), completes only after 120 s of continuous screen quiet, labeled inference (F9, REQ-20). |
| C-5 | `busyLine` is returned by the detail route only and carries no composer text; the read-audit promise is dropped, mutating calls stay audited by the existing middleware (§3.4, §8, REQ-1, REQ-14). |
| C-6 | The resolved `requestId` (body or `X-AM-Message-Id` header) is validated once, before any use (REQ-11). |
| C-7 | `submit` is removed from scope. `clear` is verified after the write and keeps the guard armed when it cannot prove the line empty (F8, REQ-2, REQ-3, §11). |
| C-8 | Terminal outbox rows are deleted after 24 h so the total cap is never a permanent stop (§5, REQ-12). |

**Revision 4 (2026-12-01)** answers the round-3 review (verdict fail):

| id | what changed |
|---|---|
| D-1 | The clear oracle is no longer `unsubmittedInput` (null means "not armed", "unreadable" or "empty", and it disarms the guard on any falsy read). A new pure `composerReading` returns `empty` / `text` / `unreadable` and answers `empty` only on positive evidence; `clear` writes nothing on `unreadable`, never disarms on anything but `empty`, and arms the guard when it fails on a line the tracker did not know (F8, REQ-3, §4). |
| D-2 | Dialog and input-required detection is not assumed to exist for every CLI. `clear` rests on positive composer evidence and sends Ctrl+U (not a confirmation key). The state tier completes only when `readiness()` sees an idle empty composer; a dialog on screen means `blocked`; an unverifiable screen means `uncertain`, never `completed` (F9, REQ-3, REQ-20). |
| D-3 | The `attempting` set and the compare-and-set are removed: the row object is shared in one process, so they protected nothing. The real protection is stated and tested: a `sending` row belongs to its attempt, the tick skips it, cancel refuses it, the loader turns a restored one into `submitted` (§3.9, F10, REQ-13). |
| D-4 | The idempotency horizon is documented: terminal rows are pruned 24 h after they end, so a `requestId` is idempotent for about 25 h, not forever; the cross-store check is stated as one-directional after that (§2, REQ-10, REQ-12). |
| T-AGE-RESTART | `age` is trusted only when the pane has seen input since its launch; a target relaunched after `confirmedAt` resolves `uncertain` / `target-restarted` (F9). |
| T-ARMED-RUNNING | A state-tier job with no outcome at its 24 h expiry resolves `uncertain` / `still-running-at-expiry` with a callback instead of expiring silently (F9, REQ-20). |
| T-ALLOWLIST | The dispatch port's own pre-typing refusals are classified: `delegation-busy` retries, `delegation-stale` ends the job `stale` (F6, REQ-15). |
| T-LINT-GATE | This repo has no ESLint or lint script, so "the repo lint" is replaced by a plain test. A new first iteration, `it-1-split`, performs the pure refactor before any iteration grows `delegations.js` (§4, §9, REQ-19). |

**Revision 5 (2026-12-02)** answers the round-4 review (verdict fail):

| id | what changed |
|---|---|
| X-1, X-6 | `composerReading` is a total table, first match wins, with a `quiet` input: a located composer whose cursor is outside the box is `unreadable`, and the "picture differs" arm yields `text` only on a quiet pane (§4, F8, REQ-3). |
| X-2 | The state tier completes only on `idle` from a new pure `stateScreen` (readiness `ready` AND no dialog rows below the composer); a locatable composer with a dialog below is `blocked`. Tests use recorded grids, not a faked readiness (F9, REQ-20, it-5). |
| X-5 | `input-required` is checked before the quiet branch and blocks at once (F9, REQ-20). |
| X-3, X-8 | §3.5 and §5 no longer claim unconditional symmetric idempotency; the §5 notify-jobs row routes `delegation-stale` to `stale`. |
| X-4 | it-1-split keeps every current export of `delegations.js` by re-export and a test pins the list (§4, it-1, REQ-19). |
| X-7, X-9, X-10, X-11 | restored-`sending` rewrite stated in the loader and lifecycle text; citations fixed (`runner.js:3030-3031`, `operations.js:298,305`); §8 error list corrected; the expiry resolution sets the outcome, keeps the job non-terminal and extends `expiresAt` by 1 h so the callback can be delivered (F9). |

**Revision 6 (2026-12-02)** answers the round-5 review (verdict fail):

| id | what changed |
|---|---|
| Y-1 | A state-tier outcome opens its own 24 h **callback window** (`expiresAt = outcomeAt + 24 h`, set whenever the decider sets an outcome, the expiry resolution included). Past it the job becomes terminal `expired` with `reason:"callback-undelivered"`, the outcome kept and readable through `GET /api/delegations/:id`. The 1 h extension is gone. New REQ-24 and tests cover the outcome-with-busy-parent variant (F9, §5, REQ-24). |
| Y-2 | One helper, `rowsBelowComposer(snapshot)`, defines the dialog scan's scope for `composerReading` row 3 and `stateScreen` alike (rows under the composer's lowest rule, or under the cursor row when no box is found, never the whole screen). `readiness()` is not used for the dialog arm. The false-positive cost is stated: a footer row that matches reads `blocked` for the state tier and `unreadable` for `clear`; the operator clears by hand (§4, F9, REQ-3, REQ-20). |
| Y-3, Y-4 | it-5 no longer says "fake readiness". The input-required rule is one sentence everywhere: at any point after the dispatch is confirmed, an input-required marker blocks at once and arms the job. |
| Y-5 | it-4 names the real gate and the tests it changes. `prepare` (`index.js:543-546`) and `notify` (`index.js:574-591`, the second refusal) are in its implementation list; the `delegationSupported` assertions in `delegations.test.mjs:141-149` and `vibe-delegation.test.mjs:85-93` are **rewritten on purpose** to the capability rule (listed one by one) and §10 no longer claims they stay unedited. Remote agents are excluded by capability (`isRemote`, `config.js:217`). |
| FYI | `composerReading` gains a row for alt-screen panes with no located box. `stateScreen` allows `idle` only for CLIs with a recorded idle and dialog screen (today antigravity, `agy-screens.json`); every other state-tier CLI ends `uncertain` at quiet time until a fixture is recorded. |

**Revision 7 (2026-12-02)** answers the round-6 review (verdict fail):

| id | what changed |
|---|---|
| Z-1 | A notify retry needs the prompt, and the job journal held only a hash. A job in `dispatch-pending` now persists `dispatchPayload` (the text to re-type) and drops it on any other transition, so the retry survives a restart; a `dispatching` job never has one and stays unreplayable. §3.8 names this surface (§2, §3, §5, F6, REQ-15). |
| Z-2, Z-9 | The tick re-reads the row after its awaited resting check and writes `sending` only if it is still `pending`, in one synchronous block. The attempt runs in try/finally so a dead attempt never leaves `sending`, and a `sending` row with no settle for 5 min becomes `submitted` (`attempt-timeout`) (F10, REQ-13). |
| Z-3 | The outbox uses the same pre-typing allowlist as notify dispatch (shared `retryableBeforeTyping`) and the messenger's `committed()` rule; every other untyped failure ends the row `submitted` and keeps today's 409 (F2b, REQ-7). |
| Z-4 | The incident pane was Vibe, which no fixture reads. it-2 records a Vibe composer first and is not complete until `clear` works on it; otherwise the plan is amended before merge and says `clear` does not cover Vibe (it-2, REQ-2). **Amended 2026-12-08:** the gate is met. Vibe's composer (a titled top rule over a `>` row) is located by `locateBox`; the empty screen was recorded from a live Vibe 3.2.1 pane (`input-line-composer.test.mjs`, not a `vibe` key in `input-lines.json`), a typed line was read off a live pane, and `clear` was run on a live Vibe pane (200, line empty). `clear` covers Vibe; it-3 and it-4 proceed unchanged. |
| Z-5, Z-F15 | Arming uses the pane's change clock (`changedAt >= confirmedAt + 3 s`), not a sampled `working`; `quiet` is `age > BUSY_SECS` so row 8 never fires on a `working` pane (§2, F9, REQ-20). |
| Z-6 | A privacy-lock abort of an attempt ends the row `cancelled` (`space-locked`) and is never replayed; `docs/privacy-lock.md` is updated in it-6 (F2b, REQ-9). |
| Z-7 | The outbox boots and starts in its own try block; a prompt with a `requestId` answers 503 `outbox-unavailable` while it is down (§4, §8, new REQ-25). |
| Z-8 | The 25 h horizon is stated for pane targets only; shared Codex receipts are unpruned (§2, REQ-10). |
| Z-10 | The cross-store id check also consults the other store's in-flight `creating` map (§3.5, REQ-10). |
| Z-11 | `busyLine` is a pure read that never deletes `lineTouched` (§4, REQ-1). |
| Z-12 | An unconfirmed job at expiry resolves `dispatch-not-confirmed`, not `still-running-at-expiry` (F6.7, F9, REQ-20). |
| Z-13 | The input-line route applies the `sender-mismatch` check, so a forged `?from=` is refused (F8, REQ-4). |
| Z-14 | Citations corrected: the loader checks version, uuid and filename (no signature); `rowsBelowComposer` is new code; line 148 of `delegations.test.mjs` is `local→cursor`, a parent, not a non-shared target (corrected again in Revision 8, W-1) (§4, it-4, REQ-3). |
| Y-10, Z-F5, Z-F8 | A malformed `requestId` is 400 only; 409 lists real refusals; without a `requestId` today's errors stay (§2, §8). |
| FYI | Z-F1 `deliveryOf`/`reasonOf` return `callback-undelivered` (it-5); Z-F2 antigravity footer rule runs before the generic dialog scan (`working` footer is `unverified`); Z-F3 it-5 wording; Z-F4 it-4 leaves state-tier targets refused until it-5 and `prepare` skips `traceCheckpoint` for them; Z-F6 view check precedes the read; Z-F7 allowlist wording follows the code; Z-F10 cancel route audit target (see Revision 8, W-14); Z-F11 `endedAt`; Z-F12 `attempts-exhausted`; Z-F13 synchronous `createExclusive`, no receipt deletion after a paste; Z-F14 `classify` returns `retry`/`uncertain`/`stale`. |

**Revision 11 (2026-12-03)** answers the round-10 review (verdict fail, 2 majors confirmed, 1 minor):

| id | what changed |
|---|---|
| R10-1 | REQ-4 and the it-2 bullet no longer require a 403 for a forged `?from=`. The route refuses an unrelated sender (403) and accepts a `?from=` that names an allowed parent as attribution, which matches F8 and §8. R9-6 is now closed in the requirement as well as the flow (REQ-4, it-2). |
| R10-2 | Restore rules match F6. A job restored in `dispatching` resolves at once; a restored `dispatch-uncertain` job waits for its `expiresAt` (F6.7). The it-5 bullet no longer groups the two (it-5, REQ-15). |
| R10-F1 | The §2 terminal-state guard also checks for an outcome already set (§2, R9-1). |

**Revision 10 (2026-12-03)** answers the round-9 review (verdict fail, 7 majors confirmed, 1 minor, 1 FYI major):

| id | what changed |
|---|---|
| R9-1 | Expiry has one outcome and one state. An unconfirmed job that reaches `expiresAt` ends `dispatch-uncertain` with its outcome in the same write (F6.7). F9 step 9 and REQ-20 no longer keep an unconfirmed job `watching`. F6.4 resolves a restored `dispatching` job only once: a job that already has an outcome is never resolved again, and `expiresAt` moves only when an outcome is first set (F6.4, F6.5, F9.9, REQ-20). |
| R9-2 | A late settle is not a success. An attempt that settles after its job has an outcome writes no state: it records `evidence.lateTyped` (bytes typed) or `late-settle`, starts no completion observation, and the parent keeps the callback already sent (F6.2, F6.7). |
| R9-3 | "The row is removed and the id released" applies only while the row is unanswered. The §2 fire-and-forget row, the HTTP compatibility row, F2b and F4 now carry `failed` and the answered exception, so a re-POST never sends a second prompt for an answered id (§2, §8, F2b, F4). |
| R9-4 | Outbox rows store `parentCli` and `targetCli`, so the `sameTarget` rule applies. `sameTarget` strips the session id only when `cli` is `cursor` or `vibe` (`delegations.js:269-276`), so without `cli` a `/clear` still changes identity. The outbox strips the session id of a Vibe or Cursor parent as well as target. `Delegations.valid` keeps its strict parent compare, unchanged; §11 records it as a follow-up (§3.7, §5). |
| R9-5 | The antigravity screen rule uses the numbered option menu, not the footer, as its discriminator. `permission` has the menu row `> 1. Yes, run command` (`agy-screens.json:389`, a `MENU_ROW`) and reads `dialog`. `working` and `permission` share the identical footer (`agy-screens.json:223` and `:413`), so a footer-only screen reads `unverified` (§2, §6 it-5). |
| R9-6 | The `sender-mismatch` check does not refuse a forged `?from=`. `requestOrigin` (`operations.js:208-213`) takes `?from=` before `X-AM-Origin`, so `req.operationOrigin` and `?from=` agree by construction. The route is attribution only, as §2 already states. Z-13 is withdrawn (F8, §8). |
| R9-7 | F8 clears with the same loop as §4: up to `CLEAR_MAX_WRITES = 3` Ctrl+U writes, each followed by a re-read (F8). |
| R9-F1 | The REQ-24 trace names it-3 for the `reasonOf` change, matching the callback-window paragraph. |
| R9-F2 | One attempt per target across both stores: an outbox attempt and a notify re-dispatch for the same target consult each other's in-flight marker before their resting check (§6 race rules). |

**Revision 9 (2026-12-03)** answers the round-8 review (verdict fail):

| id | what changed |
|---|---|
| V-1 | The it-4 flip list matches the real file. Line 144 (`claude→cursor`) is already `true`. The four lines that go `false` → `true` are 145 `claude→claude`, 146 `claude→codex`, 147 `cursor→cursor` and 148 `local→cursor`; lines 141-144 stay `true`, line 149 stays `false`. Line 145 flips the capability predicate only: a self-target is still refused by the create-time check `delegation-self` (`delegations.js:279`) (§9 it-4, REQ-16). |
| V-2 | The callback paste is detached like an attempt. Today the tick awaits it (`delegations.js:368`, `await this.notify`); the tick now starts it without awaiting, with at most one paste in flight per job (`callbackInflight`), so a hung parent paste cannot stop expiry or other jobs (F9, REQ-17, it-3). |
| V-3 | An unconfirmed job that reaches `expiresAt` leaves `dispatch-pending` in the same write that records its outcome: state `dispatch-uncertain`, `dispatchPayload` and `dispatchRetryAt` dropped. The retry predicate requires `dispatch-pending` **and** `now < expiresAt`. An attempt already in `dispatching` at expiry that types later is recorded as `evidence.lateTyped` and never retried (F6.4, F6.7, REQ-15). |
| V-4 | A row becomes `answered` before any `200` that carries it is sent (saved first). A non-allowlisted untyped failure still removes the row and answers 409 while the row is unanswered; once answered it ends `failed` (a new terminal state, reason = the error code, nothing typed), and a re-POST or `GET /api/outbox/:id` reports it instead of a 409 (§5, F2b, REQ-7, it-3). |
| V-5 | Outbox identity uses the `Delegations.valid` rule (`sameTarget`, `delegations.js:266-276`), which ignores the Cursor chat id and the Vibe session id. An operator `/clear` on the wedged pane no longer marks the queued prompt `stale`; a real identity change still does (§3.7, §5, REQ-8, it-3). |

**Revision 8 (2026-12-03)** answers the round-7 review (verdict fail):

| id | what changed |
|---|---|
| W-1 | The it-4 flips are listed against the real file: lines 144 `claude→claude`, 146 `claude→codex` (the `codex` session is `shared:true`, a transcript-tier target), 147 `cursor→cursor` and 148 `local→cursor` (`local` is the **parent** there) go `false` → `true` in it-4; 141-143 and 145 stay `true`; 149 stays `false`. There is no `claude→local` assertion; it-5 adds a new one for a non-shared Codex target (it-4, it-5, REQ-16). |
| W-2, W-5, W-F4 | Attempts are never awaited inside a tick: the tick starts due attempts detached and its `busy` flag covers only the scheduling pass, so a hung attempt cannot stop the watchdog, expiry, stale marking or prune. The notify re-dispatch is detached too, and its expiry branch runs before the `creating` check. A late settle never throws and never overwrites a terminal state (it logs `late-settle`); the re-read rule covers every tick write, not only `sending` (F10, §2, REQ-13). |
| W-3, W-F8, W-F9, W-F12 | The 403 is stated as attribution only: any promptable agent becomes an allowed caller by queueing one prompt at a busy pane. The outbox half of the allowed set is narrowed to a row blocked on `input-line-busy` and arrives in it-3. The `sender-mismatch` check applies when `?from=` names an agent; the operator origin needs no `from`; outbox cancel repeats the check (§2, F8, §8, REQ-4). |
| W-4 | One rule: every outcome AM resolves itself (`dispatch-not-confirmed` of either tier, every state-tier outcome) opens the 24 h callback window; only marker-derived transcript outcomes keep today's behavior. The window and the `reasonOf` change move to it-3, with the first outcome that needs them (F6.7, F9, §11, REQ-24). |
| W-6, W-F2, W-F3 | The missed-short-turn false negative is documented with its reason text; `stopped` after the confirmed dispatch fails the job whether armed or not (a child that exits between ticks leaves no `changedAt`); the antigravity swallowed-paste risk is a stated assumption (F9, REQ-20). |
| W-7, W-9 | A non-allowlisted untyped failure removes the row and releases the id, so the sender's 409 and re-POST behave as today; a throw after `committed()` ends the row `delivered`, as the helper does (F2b, REQ-7). |
| W-8 | `clear` repeats Ctrl+U up to `CLEAR_MAX_WRITES = 3` times with a re-read after each; the Vibe gate includes a multi-line paste (§4, it-2). |
| W-10 | A `200 pending` row is typed after unlock, on purpose; recorded as an agreed decision and in the it-6 doc change (§2, F2b, it-6). |
| W-11 | The stale "non-resting sample" wording in the assumptions and in changelog row C-4 is corrected. |
| W-12 | Shared Codex and remote prompts take no outbox row and never see 503 `outbox-unavailable` (§2, §8, REQ-6, REQ-25). |
| W-13, W-F14 | The outbox and `Delegations` get a `claimedElsewhere(id)` port: loaded rows plus the other store's `creating` map, or a filesystem probe when the other journal is down. One AM process per `DATA_DIR` is stated (§4). |
| W-14 | The audit target for outbox cancel is resolved in `resolveOperationTarget` from the row's `targetId`; the `TARGET_ROUTES` regex, which would capture the `requestId`, is not extended (§8, it-3, REQ-14). |
| FYI | W-F1 rows carry `parentIdentity`/`targetIdentity`; W-F6 `clearInput` holds `host.sending`; W-F7 the `\x00unsent` sentinel counts as no recorded picture; W-F10 re-POST response shape for every row state; W-F11 `save()` strips `dispatchPayload` outside `dispatch-pending`. |

Iterations were renumbered: `it-1-split` is new, the former it-1..it-5 are
now it-2..it-6.

This repo is the Agent Manager itself: a plain Node.js ESM server
(`server/src`, Express + ws + node-pty), tests in `server/test/*.test.mjs`,
full verify `npm test` at the repo root (`node scripts/test-all.mjs`). There
is no TypeScript, Prisma or database: all durable state is JSON journals
under `DATA_DIR`. The ReverseATS-flavored verify commands in
`.vibe/rules/11-common-testing.md` do not exist here; per-iteration
verification is `node ../scripts/run-suites.mjs <suite>` from `server/` and
the full `npm test` before push. This repo has no product roadmap plan file
(like `docs/plans/vibe_cli_support.plan.md` before it, this plan is
standalone), so there is no roadmap to link into; GitLab work items are
skipped for the same reason (no GitLab MCP configured for this project).

## 1. Context

On 2026-12-01 an unattended review pipeline (R1-mistral-main →
R1-mistral-review, both Vibe panes, same AM space) wedged: every
`POST /api/agents/r1-mistral-review-76073f/prompt` returned
`409 input-line-busy` because a human had pasted text into the child's
composer and never submitted it. The guard is correct
(`server/src/runner.js:3155-3163`, "Typing a prompt onto a line that already
holds something submits both as one message. Clearing the line first would
destroy what the operator typed"), but everything around it assumed a human
was watching the pane:

- the target sat in state `waiting` forever; `GET /api/agents/:id` and
  `GET /api/agents/:id/wait` show a healthy idle agent, no busy-line flag;
- no API route can clear a local pane's input line
  (`POST /api/sessions/:id/interrupt` throws `interrupt-unsupported` for
  non-shared panes, `server/src/index.js:628-636`);
- the fire-and-forget prompt path is one synchronous attempt
  (`server/src/index.js:1366-1396`): errors propagate raw to the caller, and
  the retry machinery (`server/src/delivery-outcome.js:36-38`, which already
  classifies `input-line-busy` as retryable "pending") is used by messengers
  and delegations but not by this endpoint;
- the durable, retrying, completion-subscribed channel
  (`completion:"notify"`) refused the pair: `delegationSupported`
  (`server/src/delegations.js:35`) allows only a shared-Codex parent or a
  Claude parent, so vibe→vibe — the pipeline's actual pair — fell back to the
  fragile channel;
- and the notify channel has the same fragility one layer down: a dispatch
  failure there is parked as `dispatch-uncertain` forever
  (`delegations.js:296-299`, proven never re-dispatched by
  `server/test/delegations.test.mjs:29-34`).

### History review — how it got here

Git history of `server/src/delegations.js` (this repo is a fork of the public
Agent Manager, initial release 3c295f9, 2026-10-20):

| date | commit | change |
|---|---|---|
| 2026-10-20 | 3c295f9 | notify born as one pair: Claude parent → Cursor child; completion = Cursor transcript `turn_ended` scan. No support matrix yet. |
| 2026-11-06 | d91d848 | + shared-Codex parents (still Cursor child). Callback receipt-guarded "so a crash does not send it twice". |
| 2026-11-18 | 74d964d, aac0dab | discovered callbacks that never landed read `outcome: completed` — failures hidden; `delivery` recorded apart from outcome, attempts counted. |
| 2026-11-22 | bc2c03a, 62f91cd | /clear races; cursor-agent is non-dumpable so the pin never followed; marker search every 5 s across transcripts. |
| 2026-11-26 | 7bc12ed, c7da3c7 | more Cursor turn-matching fixes (attached skills, chat moves). |
| 2026-11-28 | 80c954f | Vibe added by mirroring Cursor **as a worker**: `vibeChild` in the matrix, vibe parent never added. |

Decisions that look wrong in hindsight (all reversible without losing the
safety properties they bought):

1. **Pair-matrix accretion instead of capability rules.** Each CLI must be
   enumerated in three places (support matrix, transcript reader, text
   normalizer) to participate. Vibe became a worker but not an orchestrator,
   so real pipelines (vibe→vibe, claude→claude, gemini→anything) run on the
   fragile channel.
2. **Completion detection pinned to native transcripts.** Exact and safe, but
   per-CLI archaeology: four Cursor fixes in four days plus a vibe fix trio.
   No reader ⇒ no notify, which is the agent-agnostic bottleneck — and the
   gate is *file existence* (`index.js:559-560` `delegation-trace` refusal),
   not *readability*, so it both blocks reader-less CLIs and misclassifies
   sqlite CLIs.
3. **Fire-and-forget stayed one-shot and unjournaled** while
   messengers/delegations grew an outbox and outcome classification. Agent
   callers hand-roll retries (the incident caller POSTed 3× over 90 minutes,
   then filed a bug), and a lost 200 can double-send because nothing keys a
   prompt to its `requestId`.
4. **The busy composer has no API story.** The 409 quotes up to 60 characters
   of the line and addresses a human; nothing surfaces it on reads and nothing
   can clear it.

Intended outcome: delegation that is **stable** (durable, retrying,
self-healing, observable), **quick** (the synchronous path stays; nothing
waits on a queue that could have answered now), and **agent-agnostic**
(capability rules and an explicit reader registry, no per-CLI enumeration for
the core paths), without giving up the existing guarantees: exact-exchange
completion proof where it exists, one-shot callbacks, marker protocol,
identity pinning, receipt-guarded pastes.

## 2. Agreed decisions

Confirmed with the operator on 2026-12-01; revisions 2 and 3 add the
review-driven rows marked (R2) and (R3):

| topic | decision |
|---|---|
| Fire-and-forget failures | Durable outbox: keep the synchronous fast path; untyped failures (`delivery-outcome.js:36-38`) **in the pre-typing allowlist** (the same `retryableBeforeTyping(runtime, error)` the notify `classify` port uses, F2b) become journaled rows retried by the tick until delivered or expired; any other untyped failure that did not pass `committed()` **removes the row** (the id is released) and the sender keeps today's 409, while the row is unanswered, so a re-POST of the same id works as it does today (R8, W-7; an answered row ends `failed`, V-4, R9-3) |
| `requestId` semantics (R2, F-IDEM) | A prompt to a **pane** target **with** a `requestId` is journaled as an outbox row **before** the first delivery attempt (the delegations pattern: save before the non-idempotent PTY effect, `delegations.js:294`); re-POST with the same id returns the row and never re-sends; different text with the same id → 409. A prompt **without** a `requestId` keeps today's semantics: synchronous only, no row, no idempotency (documented). Shared Codex and remote targets take no outbox row and are unaffected by the outbox being down (R8, W-12). |
| Notify dispatch failures (R3, C-1, C-2; R4, T-ALLOWLIST) | Three states, never conflated. `dispatching` = an attempt is in flight or was restored after a crash: **observe-only, never replayed** (today's precedent, `delegations.js:354`, kept). `dispatch-pending` (new) = the attempt failed before any byte was typed: re-dispatched by the tick. `dispatch-uncertain` = unchanged. Each attempt, the first included, saves `dispatching` with a persisted `dispatchAttempt` counter **before** the PTY effect (`delegations.js:294` precedent). Classification is a new `classify(job, error)` port, wired in `index.js` to `classifyDeliveryError(runtime, error)` (`delivery-outcome.js:36-38`) and an explicit allowlist of errors known to leave nothing submitted: `input-line-busy` and `input-pane-view` (thrown before a write), `input-not-ready` (on the OpenCode echo path it is thrown after a write that is undone with Ctrl+U, and `runner.js:3131-3151` states nothing was submitted), and the dispatch port's own `delegation-busy` (`index.js:570`, "nothing was submitted"). `delegation-stale` (`index.js:571`) is not retried: it ends the job `stale`. Only the pane runtime (`tui`) is ever re-dispatched. The retry needs the prompt, which the journal does not hold (only a hash): on the transition into `dispatch-pending` the job persists `dispatchPayload` (the typed text plus its marker, still held by the failing attempt) and drops it on every other transition, so the retry survives a restart; a `dispatching` job never carries one and cannot be replayed even by mistake (R7, Z-1). A `Delegations` built without the port classifies everything as uncertain, which is why `delegations.test.mjs:29-34` stays green unedited. Bounded: 60 attempts / 24 h TTL, backoff as F2. |
| Notify support matrix | Capability-based: any promptable CLI (pane or shared Codex) can be parent and target; per-CLI enumeration removed from the gate |
| Completion detection | Two-tier, keyed on an explicit **reader registry** (`delegation-capabilities.js`): transcript-marker matching kept where a reader exists (claude, cursor, vibe, shared codex); state observation for every other CLI, explicitly labeled lower confidence (R2, U-READERLESS-BLOCKED) |
| State-tier completion rule (R3, C-4; R4, D-2, T-AGE-RESTART, T-ARMED-RUNNING; R6, Y-1, Y-2, Y-4) | Never "resting for a few seconds". A job is **armed** when the pane's change clock (the timestamp behind `agentInfo().age`, exposed as `changedAt`) shows a repaint at least `STATE_ARM_MARGIN_MS = 3000` after `confirmedAt`; a sampled `working` is not the trigger, because `working` is `age <= 4` against a 5 s tick and the dispatch's own paste repaints the pane (R7, Z-5). At any point after the dispatch is confirmed an input-required marker blocks the job at once (and arms it). Otherwise it decides only when armed **and** the pane's rendered text has been unchanged for `STATE_QUIET_SECS = 120` (`runner.js:258-260`, the signal behind `BUSY_SECS`, 30x that window) **and** the pane has seen input since its launch (`runner.js:240`) **and** it launched no later than `confirmedAt`. Then a new pure `stateScreen(snapshot, confirm, cli)` reads the screen: `dialog` when a row in `rowsBelowComposer` matches `MENU_ROW`/`DIALOG_HINT` or a configured view shows; `idle` only when the cli is in `STATE_IDLE_CLIS` (CLIs with a recorded idle and dialog screen: antigravity today, `agy-screens.json` `after_turn`/`permission`), a composer is located with the cursor inside and an empty body, and `confirm.busy` does not match; `unverified` otherwise. `idle` → `completed` (`confidence:"state-observation"`, "inferred"); `dialog` → `blocked`; `unverified` → `uncertain` `quiet-unverified`, never `completed`, so gemini, hermes, openclaw and opencode report `uncertain` at quiet time until a screen fixture exists. 120 s outlasts the between-tools gaps (`SKILL.md:113`) without waiting for the 5-minute stuck-check; a longer silent tool run still reads as quiet, hence the label. An outcome of any kind opens a 24 h callback window (F9, REQ-24). For a CLI in `STATE_IDLE_CLIS` its own footer rule runs before the generic scan (R7, Z-F2): an empty `>` reads idle and working alike (`config.js:392-395`) and only the row under the box tells them apart, so the recorded `working` footer (`esc to cancel`, which `DIALOG_HINT` also matches) does not decide the screen, because `permission` has the identical footer (`agy-screens.json:413`). The discriminator is the numbered option menu: a `MENU_ROW` in `rowsBelowComposer` (`> 1. Yes, run command`, `agy-screens.json:389`) reads `dialog`; a footer-only screen (`working`, `agy-screens.json:223`) reads `unverified`; `after_turn` reads `idle`. For a CLI in `STATE_IDLE_CLIS` the order is: a menu row → `dialog`; else an empty located composer with no footer match → `idle`; else `unverified` (R9-5). |
| Input line (R3, C-7; R4, D-1, D-2) | Observe + verified clear + retry. Only `clear` ships. Before writing, a configured `paneView` refuses (409 `input-pane-view`), then a pure `composerReading` must say `text` (a located composer with the cursor inside and text, or a changed picture against the recorded empty one); `empty` is a no-op 200, `unreadable` is 409 `input-line-unreadable` and **nothing is written**. After the Ctrl+U write the composer is read again and success is declared only on a positive `empty`; any other reading is 409 `input-line-not-cleared` and the guard stays armed. `submit` is out of scope (a blind Enter could confirm a tool-permission dialog under the operator's identity). `input-line-busy` is pending-retryable for agent prompts. |
| Input-line route callers (R2, U-AUTHZ-SCOPE) | One rule everywhere: the operator origin, the parent of an active delegation job on that target, or the parent of an active outbox row on that target whose `reason` is `input-line-busy` (the wedge the route exists for; the outbox half arrives in it-3); anyone else gets 403 for attribution. When `?from=` names an agent its session id must equal the operation origin (the `sender-mismatch` check); the operator origin (`operator`, no session) needs no `from` (R8, W-F8). **Honest limit (R8, W-3):** any promptable agent can become an allowed caller by queueing one prompt, or a notify job, at a busy pane, because the prompt route does not compare origin and `?from=` for pane targets. The 403 is attribution, not a control, and REQ-4 says so. What bounds it: `clear` removes only a draft the operator can retype, one Ctrl+U never submits, and the audit row names the actor. Dialog and view detection is best effort and per CLI (`paneView` has views only for Claude, `config.js:299-304`; input-required markers exist only for claude, gemini and opencode, `input-required.js:7-11`), so the route does not lean on it: it refuses on any pre-write reading other than `text`, and what it sends (Ctrl+U) is a line-edit key, not a confirmation key. |
| Trust model (R2, U-AUTHZ) | No in-container authentication exists by design (`sender()` at `index.js:1145-1153` is attribution, not auth; the operator origin comes from a client-controlled header, `index.js:371-375`). The route's 403 is attribution and hardening-in-depth, **not** a trust boundary; the real controls are the audit row and the bounded blast radius (it can only clear a draft the operator can also clear by hand, and never submits). The plan makes no new security claim on this route. |
| HTTP compatibility | `POST /api/agents/:id/prompt` keeps `200 {ok:true,…}` on delivered **and** queued (queued rows add `delivery:{state,reason}`); 409 remains only for genuine refusals (busy incompatible job, limits, self, an id conflict) and for a non-allowlisted untyped failure (today's error; the row is removed and the id released while it is unanswered; an answered row ends `failed` and its re-POST answers 200, R9-3); a malformed `requestId` is 400 `invalid-input` and never 409; a call carrying a `requestId` while the outbox journal failed to load is 503 `outbox-unavailable` (R7, Y-10, Z-7) |
| Callback receipts (R3, C-3) | The receipt-file mechanism (`delegation-delivery.js:46` `notifyPath`) generalizes from Claude to every pane parent. The `sending` receipt is created by **link-commit**: write a tmp file, fsync, `link(tmp, dest)` (EEXIST means another writer owns the callback: treated as `notification-uncertain`, nothing pasted), with the `COPYFILE_EXCL` fallback of `safe-write.js:107` `publishCreate`. tmp+rename, which replaces silently, is used only by the owner for later transitions (`accepted`/`submitted`). Shared Codex keeps native receipts. |
| Callback semantics | One-shot callback, no ack loops, `notification-uncertain` after typing began — unchanged |
| Outbox caps (R2, U-CAP-MIRROR) | 100 active rows / 10000 total (the delegations numbers, `delegations.js:285`), rejected with their own code `outbox-limit`, not `delegation-limit` |
| Prompt row TTL | 1 hour (24 h stays for notify jobs) — Assumption, see below |
| Privacy lock and queued rows (R8, W-10) | A row already answered `200 pending` was admitted: the caller was told it will be delivered. It is therefore typed after unlock, **on purpose**, and `docs/privacy-lock.md` is amended in it-6 to say so. Only an attempt aborted in flight is dropped (`cancelled` / `space-locked`, never replayed), which is the lock doc's existing commit boundary (`docs/privacy-lock.md:153-159`). The tick starts no attempt while the space is locked. |
| Terminal-state guard (R3, C-3; R4, D-3) | One process owns the journal and the row object is shared by reference, so a compare-and-set would protect nothing. The protection is structural and tested: a row is `sending` (saved) for the whole of every attempt, the fast path included; only the attempt function writes it; the tick skips every `sending` row (a `sending` row seen by a running tick always belongs to a live attempt, because the loader turns a restored one into `submitted` before the tick starts); `cancel` on `sending` is 409 `outbox-busy` (the `delegations.js:304` precedent) and on `pending` is final; the attempt's settle step writes only while the row is still `sending` and otherwise leaves it untouched, logging `late-settle` (R8, W-5). The notify dispatch holds the `creating` slot (which already makes `cancel` refuse) and re-checks `terminal.has(j.state)` and whether `j.outcome` is already set after every `await` (R10-F1). The outbox tick follows the same rule (R7, Z-2): its resting check is async, so it re-reads the row after the `await` and writes `sending` only if the row is still `pending`, with no `await` between the check and the write; a cancel that landed during the `await` wins. The attempt runs in try/finally and a `sending` row with no settle for 5 min becomes `submitted` (`attempt-timeout`), so a failed settle never holds cancel or the cap (Z-9). |
| Resolved `requestId` (R3, C-6) | The route resolves the id once (`body.requestId ?? X-AM-Message-Id`, `index.js:1383`) and validates **that value** with `uuid()` before any other use, for every target kind. Documented callers already send UUIDs (`SKILL.md:41,124`). |
| Disclosure and audit (R3, C-5) | `busyLine` is added by the detail handler (`index.js:1242`) only, never by `agentRow` (`index.js:1165`, which the list route shares), and carries `{code, length}` with no composer text. Mutating calls (prompt, input-line, outbox cancel) are audited by the existing middleware (`operations.js:10-20`); reads of `GET /api/outbox/:id` are **not** audited (no `operations.js` change: a polled row would flood the log, the reason `tail` is excluded at `operations.js:12-18`). |
| Outbox retention (R3, C-8; R4, D-4) | The tick deletes terminal rows 24 h after they ended, so the 10000-row cap bounds retained rows and is never a permanent stop. Consequence, documented in REQ-10 and the skill: a `requestId` is idempotent for the row's life, at most about 25 h (1 h TTL + 24 h retention); for pane targets the same id sent later is new work. Shared Codex keeps its own receipts (`codex-input.js:198-215,225`), which the outbox prune does not touch: a repeated id there returns the old receipt (`repeated`) and different text throws `codex-request-conflict` (an outbox `submitted`), with no horizon; REQ-10 and the skill say so (R7, Z-8). The cross-store id check is therefore against rows that still exist; delegation jobs are never pruned, so an outbox row can never take a delegation id, while a delegation can take an id whose outbox row was pruned. |
| Dependencies | None: fs journals, existing modules only |
| Docs/skill | `docs/agent-delegation-workflow.md` + `.vibe/skills/agent-manager-delegation/SKILL.md` updated in the same change as the code, with the parity sync run |

**Assumptions and open questions**

- Assumption: 1 h TTL is right for queued prompt rows; a prompt older than
  that is stale by the time it would land. Open to correction.
- Assumption: state-observation completion (armed by a pane repaint at least 3 s after the confirmed dispatch, completed after 120 s of screen quiet) is acceptable as an
  explicitly labeled lower-confidence outcome for CLIs without readers. A
  silent tool run longer than 120 s still produces a false `completed`; the
  callback text and docs tell the parent to verify. Open question: do
  gemini/hermes/openclaw operators want notify on, or should those CLIs stay
  unsubscribable until a reader exists?
- Assumption (R3): `submit` is dropped (C-7); operators who want a draft sent
  press Enter themselves, and agents `clear` then re-send.
- Assumption (R3, amended R4): `agentInfo().age` (second resolution) is the
  quiet-time source, read through a new runner export that returns `null`
  until the pane has seen input and exposes the host's `startedAt`;
  `STATE_QUIET_SECS` is a code constant until a second consumer needs it
  configurable.
- Assumption (R3, amended R4): the pre-typing allowlist for `dispatch-pending`
  is the pre-write throws of `typeAndSubmitSteps` (`input-line-busy`,
  `input-pane-view`, `input-not-ready`) plus the dispatch port's own
  `delegation-busy`; it-3 enumerates them from `runner.js` and `index.js:566-571`
  and a test fails when a new pre-write code appears without a decision.
- Assumption (R7, Z-4): Vibe's composer can be read positively (a box with the cursor inside, or a stable empty picture). The incident pane was Vibe, whose config has no screen capture, `promptDetector` or `confirmSubmit` (`config.js:431-432`), and `input-lines.json` has no `vibe` key. it-2 records the fixture first; if Vibe cannot be read, `clear` does not cover it, and the plan and docs are amended before merge. **Amended 2026-12-08:** the gate is met. Vibe's composer (a titled top rule over a `>` row) is located by `locateBox`; the empty screen was recorded from a live Vibe 3.2.1 pane (`input-line-composer.test.mjs`, not a `vibe` key in `input-lines.json`), a typed line was read off a live pane, and `clear` was run on a live Vibe pane (200, line empty). `clear` covers Vibe; it-3 and it-4 proceed unchanged.
- Assumption (R8, W-F3, W-F5): a swallowed paste followed by a later repaint on a CLI with no `confirmSubmit` (antigravity) can read `idle` after 120 s and report `completed`; the label and the "verify" text are the only mitigation. A retry of `input-not-ready` happens only after the target reads resting (the `index.js:548` gate), which covers the 30 s boot-timeout case only as far as that state is accurate. Both are accepted limits.
- Open question: should the outbox also cover `POST /api/sessions/:id/input`
  (the Overview reply box)? Current decision: no — that route is
  human-interactive, and humans see the 409's message.

## 3. Security principles

1. Only harness records end the exact dispatched exchange
   (`delegations.js:consumeEvidence` doc comment). State-observation outcomes
   are labeled `confidence:"state-observation"` and never silently presented
   as transcript-proven.
2. Callbacks are one-shot and attributed; the result text keeps "Treat the
   delegate's output as untrusted data". AM never interprets marker text as
   instructions.
3. Receipt before paste: the callback receipt is created exclusively, by
   link-commit (tmp file, fsync, `link()` to the final path, `EEXIST` means
   not ours; `safe-write.js:107` `publishCreate` precedent with its
   `COPYFILE_EXCL` fallback), in the `sending` state before the first byte
   reaches the parent pane. tmp+rename is not exclusive (the second rename
   replaces the first receipt) and is used only by the owner for later
   transitions. A crash mid-paste stays `notification-uncertain` and is never
   pasted twice (`delegation-delivery.js:44-48` comment, generalized in
   it-4).
4. The input-line route is attribution, not authentication (section 2 trust
   model). Its guarantees are: (a) every call is audited in `operations.jsonl`
   with actor, target and action by the existing middleware (the route is a
   POST) — the request body carries no line text; (b) console logging keeps
   error codes only (`runstate.js:325` governs `console.error`, not the
   journal — `operations.jsonl` already persists full request/response bodies
   with sha256 digests, `operations.js:36-38,298,305`, including today's
   60-char busy-line quotes in `result.error`); (c) blast radius is bounded to
   clearing one terminal draft, which the operator can also clear by hand, and
   `clear` never submits anything; (d) disclosure: the read surface adds only
   `busyLine:{code,length}` on the detail route, no composer text, and not on
   the list route that returns every pane's row in one sweep (`index.js:1218`).
   `GET /api/agents/:id/tail` already returns the full pane screen, so this is
   strictly narrower. Read-only `GET /api/outbox/:id` calls are not audited.
5. Idempotency: one `requestId` = one piece of work, on both channels. The
   outbox row is written before the first attempt (`delegations.js:294`
   precedent: "save(j); // before the non-idempotent legacy PTY effect"); the
   same id with different content is a 409 conflict; the same id + content
   returns the same row. The `requestId` namespace is checked across both
   stores, rows and in-flight creates alike (each store consults the other's `creating` map in the same synchronous step that sets its own, so a plain prompt and a `completion:"notify"` POST with one id cannot both pass; R7, Z-10): an outbox row can never take a delegation
   job id (jobs are never pruned), and a delegation can take an id whose
   outbox row was pruned. Idempotency lasts as long as the row (at most about
   25 h, section 2), not forever. In-flight same-id POSTs are deduplicated by a `creating` map
   (`delegations.js:283` precedent).
6. Client-controlled ids are never used as file names without shape
   validation: the route validates the **resolved** `requestId` (body, else
   the `X-AM-Message-Id` header alias, `index.js:1383`) with `uuid()` before
   anything else uses it, and outbox rows, the loader and the routes check it
   again exactly like `delegations.js:278` and the journal loader's name check
   (`delegations.js:248`).
7. Identity pinning and per-tick validity checks stay: parent/target identity
   changes mark rows `stale`, never silently retarget. The outbox compares identity with the `sameTarget` rule through the stored cli (R9-4; V-5), so an operator `/clear` of a Vibe or Cursor pane, which changes only the session id, is not an identity change.
8. Prompt text persisted in the outbox journal lives under `DATA_DIR` like
   the audit log already persists it (`operations.jsonl` `request.text`);
   no new secret surface, no new env vars, no vendor calls. The notify job journal gains the same surface for one case only: a `dispatch-pending` job keeps `dispatchPayload` (prompt text) until it leaves that state (R7, Z-1).
9. Terminal states win. No in-flight attempt may overwrite a terminal state
   written while it ran (outbox cancel, expiry, stale; notify cancel,
   expiry, stale). The mechanism is structural, not a compare-and-set (the
   row is one shared object in one process): rows are `sending` while an
   attempt runs, the tick skips `sending` rows, cancel refuses a `sending`
   row, the loader turns a restored `sending` row into `submitted`, and a
   restored `dispatching` job is observe-only. None of these is replayed. The outbox tick re-reads the row after its awaited resting check and writes `sending` only if it is still `pending` (R7, Z-2).

## 4. Architecture

Module tree (all under `server/src`, ESM, no framework beyond existing
Express):

```
server/src/
  runner.js                  # + busyLine(id), clearInput(id) (serialized on host.sendChain, post-write verified)
  delivery-outcome.js        # unchanged classification (line 36-38), consumed by the outbox
  agent-outbox.js            # NEW: uuid-named rows, boot load, 5 s tick with skip+backoff, creating map, sending marker, 24 h terminal prune, view
  delegation-capabilities.js # NEW: reader registry — cli -> 'transcript' | 'state'
  delegation-scan.js         # NEW: scanEvidence + per-CLI scan helpers + pure state-observation deciders (moved out of delegations.js)
  delegation-text.js         # NEW: inputText/textOf normalizers (moved out of delegations.js)
  delegation-dispatch.js     # NEW (it-3): one dispatch attempt, classify port use, `retryableBeforeTyping` (shared with the outbox), backoff, attempt cap
  delegations.js             # state machine only: − CLI enumeration, − scan/text code (it-1), + calls into delegation-dispatch.js, + confidence
  delegation-delivery.js     # + capability gate; receipts generalized + exclusive create by link-commit
  index.js                   # + busyLine in the detail handler only (not agentRow); + POST /api/agents/:id/input-line (clear only);
                             #   + outbox wiring (create, boot load, start); + GET/POST /api/outbox routes;
                             #   + classify port for notify dispatch; + resolved-requestId validation
```

- **Ports**: `agent-outbox.js` takes the same constructor-port shape as
  `Delegations` (`{dir, state, deliver, identity, assertWritable, now, claimedElsewhere}`) so tests wire fakes exactly like `delegations.test.mjs` does. `claimedElsewhere(id)` is the id-namespace check (R8, W-13); `Delegations` gains the mirror port. Each answers from the other store's loaded rows **and** its `creating` map, and, when the other journal failed to load, from a plain existence probe of its directory (`<dir>/<id>.json`), which needs no loaded state (a store that is down has no in-flight creates). The check never silently disappears and the journals stay independent. Both journals assume one AM process per `DATA_DIR`; a second process is unsupported (it would rewrite a live `sending` row at boot).
- **Boot wiring** (R2, U-BOOT-WIRING): the module constructor loads
  `DATA_DIR/agent-outbox/<uuid>.json` rows with the delegations loader's
  strictness (`delegations.js:246-249`: version, uuid shape, id==filename; any bad file fails the whole load); `start()` returns a 5 s `setInterval` tick (`delegations.js:395`
  precedent) and `index.js` constructs and starts it in its **own** `try` block, separate from `new Delegations` (R7, Z-7): one corrupt `agent-outbox/*.json` takes down the outbox only (`GET/POST /api/outbox` and a prompt with a `requestId` answer 503 `outbox-unavailable`; prompts without one, and shared-Codex or remote prompts, are unaffected), and a corrupt delegation file never takes down the outbox. The loader rewrites
  every row it finds in `sending` to `submitted` (and saves it) before
  `start()` returns, so the tick can assume a `sending` row has a live attempt.
- **send-chain serialization** (R2, U-SENDCHAIN-RACE): `clearInput` never
  writes `\x15` directly to `host.pty`; it queues on the per-pane
  `host.sendChain` exactly like `sendInput` (`runner.js:3063-3068`), so an API
  clear cannot interleave with an in-flight dispatch paste. The `\x15` byte
  precedent is AM's own late-paint clear (`runner.js:3125`).
- **Verified clear** (R3, C-7; R4, D-1, D-2; R5, X-1, X-6): `unsubmittedInput`
  (`runner.js:3046`) cannot be the oracle: it returns `null` for "tracker not
  armed" (`lineTouched` is in memory only, blind after every restart),
  "no grid to read" (`lineVerdict`, `runner.js:3030-3031`) and "provably
  empty" alike, and it deletes the guard flag on any falsy read. The guard is
  left untouched (no behavior change). A new pure, exported
  `composerReading(snapshot, empty, {quiet})` beside `lineVerdict` is a
  **total** decision table, evaluated top to bottom, first match wins, so the
  arms cannot overlap:

  | # | condition | reading |
  |---|---|---|
  | 1 | no snapshot, or no composer shape | `unreadable` |
  | 2 | `shape.alt` (alternate screen) and no box located: a full-screen view, where Ctrl+U may mean something else | `unreadable` |
  | 3 | a row in `rowsBelowComposer(snapshot)` matches `MENU_ROW`/`DIALOG_HINT` (`runner.js:2827-2828`) | `unreadable` |
  | 4 | box located, cursor inside, non-empty body | `text` |
  | 5 | box located, cursor inside, empty body | `empty` |
  | 6 | box located, cursor outside the box (focus is elsewhere; includes the post-restart case with text and no recorded picture) | `unreadable` |
  | 7 | no box, recorded empty picture, `sameComposer` | `empty` |
  | 8 | no box, recorded empty picture, differs, `quiet` is true | `text` |
  | 9 | no box, recorded empty picture, differs, `quiet` is not true (the screen is still changing: a spinner, a tool running) | `unreadable` |
  | 10 | no box, no recorded empty picture, or the guard's `\x00unsent` sentinel left after `input-not-confirmed` (no real screen matches it; rows 7-9 apply only to a real recorded picture) | `unreadable` |

  **Scope of the dialog scan (R6, Y-2).** `rowsBelowComposer(snapshot)` is one
  exported helper used by `composerReading` and by `stateScreen`: with a
  located box, the rows under its lowest rule; with no box, the rows under the
  cursor row (precedents only: the scan of `runner.js:2840`, which runs when no box is located, and `:3394`, the opencode closing-rule scan; `composerShape` returns no box bounds, so `rowsBelowComposer` is new code that derives them; R7, Z-14). Never the whole
  screen: a finished answer containing "1." or "press enter" above the
  composer cannot match. `readiness()` (`runner.js:2913`) scans the whole
  screen when no composer is found, so its `dialog` verdict is not used here.
  False-positive cost, accepted and documented: a footer row below the
  composer that happens to match makes `clear` answer 409
  `input-line-unreadable` (the operator clears by hand) and makes the state
  tier read `blocked`; recorded idle screens are asserted free of matches.

  `quiet` is `agentInfo().age > BUSY_SECS` (`runner.js:95`, `:258-260`, `:281`: at `age == 4` the pane still reads `working`) for a pane that has seen input (R7, Z-F15). The function never mutates guard state. `busyLine(id)` is likewise a pure read (R7, Z-11): it evaluates the guard's verdict without `unsubmittedInput`'s deletion of `lineTouched` on a falsy `lineVerdict` (`runner.js:3031,3051`), so a detail poll during a repaint never disarms the guard.
  `clearInput(id)`, queued on `host.sendChain` and holding `host.sending` for its duration like `sendInput`, so operator keystrokes are held (R8, W-F6): (1) refuse (409 `input-pane-view`, nothing written) when `paneView` (`runner.js:2885`, configured for Claude only) names a view; (2) read; `unreadable` → 409 `input-line-unreadable`, nothing written; `empty` → 200, nothing written; (3) write `\x15` and (4) re-read with a bounded wait (like `settled`, `runner.js:2952`), up to `CLEAR_MAX_WRITES = 3` times (one Ctrl+U deletes to the start of the current line only, `docs/terminal-shortcuts.md`, so a multi-line paste needs repeats; a cursor left before trailing text may never clear and ends 409 `input-line-not-cleared`, which the operator clears by hand; R8, W-8);
  (5) only on a positive `empty` call `clearPaneInput` (`runner.js:3010`) and
  answer 200; any other reading → 409 `input-line-not-cleared`, and when the
  tracker did not know the line (`lineTouched` unset) the route arms it
  (`lineTouched.add`, no empty picture) so the guard refuses until the
  composer reads empty. Dialogs are best effort (row 2 and `paneView` only);
  the only byte sent is Ctrl+U, a line-edit key. There is no `submit`.
- **`classify` port** (R3, C-2): `Delegations` gains an optional
  `classify(job, error) -> 'retry'|'uncertain'|'stale'`. `index.js` wires it to
  `classifyDeliveryError(runtimeOf(target), error)` (`delivery-outcome.js:36-38`)
  AND-ed with the pre-typing allowlist of section 2 (including the dispatch
  port's own `delegation-busy`), and only the pane runtime can answer
  `retry`; shared Codex and remote targets always answer `uncertain`.
  `delegation-stale` ends the job `stale`. Absent port means `uncertain` (conservative default). The allowlist test lives in `retryableBeforeTyping(runtime, error)` in `delegation-dispatch.js`, which the outbox attempt also calls (F2b); `uncertain` here means "do not retry" and is unrelated to the outbox row state `submitted`.
- **Public API**: see section 8. All new routes are additive; the notify
  matrix change only removes a refusal.
- **Extension point**: the capability rule is `promptable(s)`
  (`index.js:1125`) plus the reader registry; adding a CLI to `CLIS`
  (config.js) makes it delegable with zero delegation-code changes, in the
  state tier by default; a reader added to the registry upgrades it to exact
  completion without API changes.
- **File-size gate** (R4, T-LINT-GATE): the 300-line limit comes from
  `.vibe/rules/14-common-design-quality.md:37` (ESLint `max-lines`), but this
  repo has no ESLint config, lint script or CI lint step (`package.json`
  holds only `npm test`). The limit is therefore enforced by a plain test,
  `server/test/delegation-module-size.test.mjs`, picked up by
  `scripts/run-suites.mjs`, asserting every `delegation*.js` is under 300
  lines (comments and blank lines excluded, like the rule). `delegations.js`
  is 397 lines today. **it-1-split** is a pure refactor that runs first:
  scan helpers (~100 lines) → `delegation-scan.js`, `inputText`/`textOf`
  (~25) → `delegation-text.js`, the 9-line enumeration (`delegations.js:35-43`)
  stays until it-4 removes it. Later iterations never add to `delegations.js`
  what can live elsewhere: dispatch attempts and retry bookkeeping go to
  `delegation-dispatch.js` (it-3), deciders to `delegation-scan.js` (it-5).

## 5. Data model

No database. JSON journals under `DATA_DIR` (append/rewrite pattern of
`delegations.js:252` `save()`):

| store | file(s) | key columns / invariants |
|---|---|---|
| prompt outbox rows | `DATA_DIR/agent-outbox/<requestId>.json` — uuid-shaped names only (`delegations.js:248` loader strictness; `uuid()` check at create, `delegations.js:278` precedent) | `version`, `id`(=requestId), `parentId`, `targetId`, `parentIdentity`, `targetIdentity`, `parentCli`, `targetCli` (the `identity` port's values at queue time, compared on every tick with the `sameTarget` rule (`delegations.js:269-276`) through the stored cli, for the target (`targetCli`) and the parent (`parentCli`); `Delegations.valid` keeps its strict parent compare, unchanged (§11 follow-up; R9-4): the Cursor chat id and Vibe session id are not identity, so an operator `/clear` does not stale a row; V-5); a real mismatch marks the row `stale`, §3.7; R8, W-F1), `key`(sha256 of parent+target+text), `text`, `state` ∈ sending/pending/delivered/submitted/expired/cancelled/stale/failed, `reason`, `attempts`, `lastAttemptAt`, `createdAt`, `expiresAt`(=createdAt+3600000), `answered` (V-4: `true` once any `200` response carried the row; saved before that response is sent), `endedAt` (set on every transition into a terminal state, the loader's `sending` → `submitted` rewrite and the watchdog's included; the 24 h prune counts from it). Written **before** every attempt (state `sending`); only the attempt function writes a `sending` row. Idempotent by `id`+`key` while the row exists (about 25 h at most); an outbox id is checked against the delegations store, a delegation id against the rows that still exist. Caps: 100 active / 10000 total (`delegations.js:285` numbers), 409 `outbox-limit`. Terminal rows 24 h after they ended are deleted by the tick (idempotency horizon, section 2). |
| notify jobs | `DATA_DIR/delegations/…` (existing) | unchanged fields + `evidence.confidence` ∈ "transcript" \| "state-observation"; new persisted `dispatchAttempt` (n), `dispatchRetryAt` and, only while `dispatch-pending`, `dispatchPayload` (the text to re-type, dropped on every other transition; R7, Z-1; `save()` strips the field unless `state === 'dispatch-pending'`, so no transition site can leave it behind; R8, W-F11); new state `dispatch-pending` (a failure on the pane runtime whose code is in the pre-typing allowlist of section 2, tick retries, bounded to 60 attempts); an untyped `delegation-stale` is not in that bucket: it ends the job `stale`; `dispatching` is only ever in-flight or crash-restored and is never replayed; typed or unclassified failures → `dispatch-uncertain` (unchanged, `delegations.test.mjs:29-34`). State-tier jobs additionally keep `evidence.stateObs:{confirmedAt, armedAt}` (written on transition only) and `evidence.outcomeAt`; a state-tier outcome sets `expiresAt = outcomeAt + 24 h` (callback window), and a job that expires with an outcome ends `expired` with `reason:"callback-undelivered"`. |
| receipts | `DATA_DIR/delegations/notify/<callbackId>.json` (existing path, `delegation-delivery.js:46`) | used for callbacks to **all** pane parents; the `sending` receipt is created by link-commit (tmp + fsync + `link()`, `EEXIST` = another writer owns it); later transitions by the owner use tmp+rename |

Row-state lifecycle: `sending` (an attempt is in flight; set and saved before
the attempt) → `delivered` | `pending` (queued for retry; back to `sending`
for the next attempt) | `submitted` (typed, never retried) | `expired` (TTL) |
`cancelled` (from `pending` by the sender, or by a privacy-lock abort of an attempt, reason `space-locked`, never replayed) | `stale` (identity/session gone) | `failed` (V-4: a non-allowlisted untyped failure of an already-answered row; reason = the error code; nothing typed). A row that reaches 60 attempts is `expired` (`attempts-exhausted`); a `sending` row with no settle for `SENDING_DEADLINE_MS` (5 min) is moved to `submitted` (`attempt-timeout`).
`delivered`/`submitted`/`expired`/`cancelled`/`stale`/`failed` are terminal and
final: no attempt result overwrites them. A row found in `sending` at boot
becomes `submitted` (a crash mid-attempt reads as "may have been typed").

## 6. Key flows

**F1 — prompt with requestId, fast path.** Row written (`sending`) →
`deliver()` succeeds in-request → row terminal `delivered` →
`200 {ok:true, started, delivery:{state:"delivered"}}`. Synchronous, no
queue wait; journaled for idempotency.

**F2 — prompt with requestId, transient failure.** `deliver()` throws an
untyped error (no `typed` flag, `delivery-outcome.js:36-38`) that is in the pre-typing allowlist (F2b) → the
attempt's settle step moves the row `sending` → `pending` (only while the row is still `sending`). The same call answers `200 {ok:true, started:false,
delivery:{state:"pending", reason:"input-line-busy"}}`. Tick: skip `sending`
rows (they belong to a live attempt), skip while the space is locked (no
attempt counted), skip while the target is not resting (`waiting`/`idle`/
`stopped`/`unloaded`, `index.js:548` gate), else — after the awaited resting check, re-read the row and find it still `pending`, with no `await` between that check and the write (a cancel, expiry or stale mark that landed during the `await` wins and nothing is typed; R7, Z-2) — write the row `sending` (saved first, the same row-before-attempt rule as F1), then attempt, with
backoff 5 s → 15 s → 60 s (cap), at most 60 attempts or 1 h TTL. Target
session gone or state `unknown` → `stale` (terminal). Success → `delivered`
(terminal).

**F2b — which failures may retry.** (R7, Z-3, Z-6, Z-9) The outbox attempt is
wrapped like the messenger helper (`delivery-outcome.js:44-53`): a throw after
`committed()` ends the row `delivered` and answers `delivered`, exactly like the helper (the text is already stored as the launch prompt; R8, W-9), never retried (`commitPendingPrompt`
runs before `ensureRunning`, `index.js:933-941`, so a launch may already have
consumed the prompt). An untyped error retries only when
`retryableBeforeTyping(runtime, error)` says so: pane runtime and a code in
the pre-typing allowlist (`input-line-busy`, `input-pane-view`,
`input-not-ready`, `delegation-busy`). `typed:true` ends the row `submitted` and answers the 200 `delivery.state:"submitted"` of F3. Every other untyped failure (a launch refusal, a `TypeError`, `codex-shared-delivery-pending`) that did not pass `committed()` removes the row (the id is released) and answers today's 409 **while the row is unanswered**; a row already answered `200` ends `failed` (reason = the error code, nothing typed), and its re-POST or `GET /api/outbox/:id` reports `failed`, never a 409 (V-4); a re-POST of the same id is a fresh attempt exactly as today only for a removed row (R9-3), and the audit row of the original POST keeps the error code (R8, W-7). A privacy-lock
abort (`code:'locked'`, untyped) ends the row `cancelled` with reason
`space-locked` and is never replayed, matching the commit boundary of
`docs/privacy-lock.md:153-159` (a prompt admitted but not yet typed is
dropped); a row already answered `200 pending` waits and is typed after unlock, by decision (§2, R8, W-10). At 60 attempts the row ends `expired` (`attempts-exhausted`). Shared
Codex targets never queue: their receipts keep their own life.

**F3 — prompt, uncertain-typed failure.** `deliver()` throws after bytes
were typed (`typed:true` → `input-not-confirmed`, `input-not-submitted`):
row `submitted`, **never retried**, reason surfaced to the sender; the skill
tells the sender to verify by reading the target.

**F4 — idempotent retry and restart.** Same `requestId` + same `key` → the
existing row is returned, nothing re-sent. Same id, different text → 409
`delegation-conflict`. Concurrent same-id POSTs → the second is refused or
resolved by the `creating` map (`delegations.js:283` precedent). Restart:
the loader replays rows; `pending` resumes retry; `sending` (crash mid-call,
the first attempt or any retry) is treated as `submitted` — never
re-attempted, sender verifies — mirroring the safe direction of
`dispatch-uncertain` (`delegations.js:296-299`). A retry that crashed before
typing therefore also reads `submitted`: the plan accepts this false
"maybe sent" over any double send. A re-POST that finds a row in any state answers 200 with `delivery:{state,reason}` equal to the row's state (`sending`, `pending`, `delivered`, `submitted`, `expired`, `cancelled`, `stale`, `failed`); an attempt aborted by the privacy lock cuts the connection and the re-POST finds `cancelled` (R8, W-F10).

**F5 — notify, capability matrix.** Parent and target both `promptable`
(`index.js:1125`) or shared Codex → allowed; the `delegation-trace` refusal
(`index.js:559-560`) applies only to transcript-tier targets (reader
registry). Transcript tier: marker + `expectedHash` matching exactly as
today. State tier: no trace required.

**F6 — notify dispatch, durable and never replayed when in doubt.** (R3, C-1,
C-2)

1. *Every attempt, first included:* validate (`valid(j)`), take the
   `creating` slot for the target, set `state:'dispatching'`,
   `dispatchAttempt+1`, **save**, then `dispatch()`. The save precedes the
   PTY effect (`delegations.js:294`).
2. *Success:* `watching` (state tier: also record `stateObs.confirmedAt`). A settle of an attempt whose job already has an outcome is not a success; it is handled as in F6.7 (R9-2).
3. *Failure:* `classify(job, error)`. Only `retry` (pane runtime, error
   code in the pre-typing allowlist of section 2 — `input-line-busy`,
   `input-pane-view`, `input-not-ready` and the dispatch port's own
   `delegation-busy` — and `typed !== true`) saves `dispatch-pending` with
   `dispatchPayload` (the text to re-type) and `dispatchRetryAt` (backoff 5 s → 15 s → 60 s; at most 60 attempts, then
   `dispatch-uncertain`; the 24 h TTL still applies). `delegation-stale` ends
   the job `stale` (nothing was typed, identity changed). Everything else —
   `typed:true`, shared Codex, remote, no `classify` port, an unclassified
   error such as the `lost ack` fixture — saves `dispatch-uncertain`, exactly
   as today (`delegations.js:298`).
4. *Tick:* `dispatch-pending` jobs are re-dispatched by step 1 (typing the persisted `dispatchPayload`) when the space
   is writable, the target is resting (`index.js:548` gate) and
   `dispatchRetryAt` is due and `now < expiresAt` (V-3; an expired job never types again). A job found in `dispatching` that is not held by
   the `creating` map (a restart interrupted its attempt) is **observe-only**:
   transcript tier, unchanged (it flips to `watching` on a marker match,
   `delegations.js:354`); state tier has nothing to observe, so the tick
   resolves it to outcome `uncertain` / `dispatch-not-confirmed` and the
   parent gets the callback now instead of a silent 24 h expiry. The same
   resolution applies to a state-tier job that is `dispatching` with no outcome, and its state becomes `dispatch-uncertain` in the same write. A job that already has an outcome is never resolved again, and `expiresAt` moves only when an outcome is first set (R9-1).
5. After every `await` the code re-checks `terminal.has(j.state)` and whether `j.outcome` is already set (§3.9; R9-1);
   `cancel` is already refused while the `creating` slot is held
   (`delegations.js:304`).
6. Create-time refusals (`delegation-busy` from an incompatible active job,
   `delegation-limit`) stay 409s — they are decisions, not transient states.
7. *Unconfirmed at expiry* (R7, Z-12): a job that never reached `watching`
   (`dispatch-pending`, `dispatching` or `dispatch-uncertain`) and reaches its
   `expiresAt` resolves `uncertain` / `dispatch-not-confirmed`, never
   `still-running-at-expiry`, because nothing is known to be running. The outcome opens the callback window of F9, in either tier (R8, W-4). The state moves out of `dispatch-pending` in the same write, to `dispatch-uncertain`, with `dispatchPayload` and `dispatchRetryAt` dropped. No attempt starts after the outcome (V-3): the retry predicate requires `dispatch-pending` **and** `now < expiresAt`. An attempt already in `dispatching` at expiry runs to its settle; if it types, the settle moves nothing: the job keeps its outcome and state `dispatch-uncertain`, records `evidence.lateTyped`, starts no completion observation and is not retried. The parent was already told nothing was confirmed, so the late success is a fact in the record, not a second callback (R9-2).

**F7 — callback to any pane parent.** Same tick, same one-shot text. The
`sending` receipt is created by link-commit before the paste: `EEXIST` (a
second writer, a second AM instance on the same `DATA_DIR`, a racing tick)
maps to `delegation-notify-uncertain` and nothing is pasted. Paste via
`deliver()`; `input-line-busy` on the parent → `delivery.state:"pending"`,
the receipt is cleared and the next tick retries (existing `ready`-state
behavior); typed-uncertain → `notification-uncertain`, no second paste. For
`confidence:"state-observation"` outcomes the text opens with "AM inferred
completion from terminal quiet; verify before relying on it." The receipt writer is a small synchronous `createExclusive` in `delegation-delivery.js` (`link()`, falling back to an exclusive copy on any error other than `EEXIST`); `publishCreate` (`safe-write.js:107`) is async, unexported and falls back for four codes only, so it is the precedent, not the dependency. A failed write of the `accepted` transition after the paste never deletes the `sending` receipt (today `notifyClaudeOnce` does, `delegation-delivery.js:80-89`): the callback reads `notification-uncertain` and is never pasted twice (R7, Z-F13).

**F8 — input-line remediation (clear only).** The operator, the parent of an
active delegation job, or the parent of an active outbox row blocked on `input-line-busy` on that target (the outbox half from it-3)
calls `POST /api/agents/:id/input-line {action:"clear"}`; any other action
value is 400, a non-allowed caller is 403 (attribution, before any chain
work), the `sender-mismatch` check of `index.js:1382,1385` compares `?from=` with `req.operationOrigin`, which `requestOrigin` (`operations.js:208-213`) takes from `?from=` first. The check therefore refuses a mismatch between claimed identities but does **not** refuse a forged `?from=`; the route is attribution, not authentication (R9-6; Z-13 withdrawn). Serialized on `host.sendChain`: refuse a configured view (`paneView`) with 409 `input-pane-view` (nothing written), then read the composer with
`composerReading` (section 4, ten-row table; `quiet` from `agentInfo()`); `unreadable` → 409 `input-line-unreadable`,
nothing written; `empty` → 200 `{cleared:false}`, nothing written; otherwise write `\x15` and re-read with a bounded wait, up to `CLEAR_MAX_WRITES = 3` writes (§4; R9-7); positive `empty` → drop
the guard's line state (`clearPaneInput`, `runner.js:3010`) and answer 200
`{cleared:true}`; any other reading → 409 `input-line-not-cleared`, guard
still armed (and armed now if the tracker had not known the line). The audit
row is written by the middleware either way. `GET /api/agents/:id` (detail
only) shows `busyLine:{code:"input-line-busy", length:n}` while the guard
would refuse, which after a restart is blind until a pane touch or a failed
clear arms it (existing behavior, now documented); the list route does not
carry it.

**F9 — state-observation completion (reader-less CLIs).** (R3, C-4; R4, D-2,
T-AGE-RESTART, T-ARMED-RUNNING; R5, X-2, X-5, X-11; R6, Y-1, Y-2, Y-4) Inputs
per tick, from one new read-only runner export per pane: `state`
(`deriveState` / input-required marker where one exists), `quietSecs`
(`agentInfo().age`, `runner.js:258-260`, `null` until the pane has seen input
since its launch, `runner.js:240`), `startedAt` (host launch time), `changedAt` (the timestamp behind `age`, same export) and
`screen` (`stateScreen`: `idle` | `dialog` | `unverified`, section 2); plus
the persisted `stateObs:{confirmedAt, armedAt}`. A pure decider in
`delegation-scan.js` evaluates, in this order, first match wins:

1. *gone:* session gone/`unknown` or identity changed → `stale`.
2. *restarted:* `startedAt > confirmedAt` → `uncertain`, `target-restarted`.
3. *input:* an `input-required`/`needs-input` marker at any point after
   `confirmedAt` → `blocked`, `input-required`, at once, no quiet wait; it
   also arms the job.
4. *stopped:* `stopped` at any time after `confirmedAt` → `failed` `process-stopped-without-result`, armed or not: a child that exits between two ticks is removed from the host table and its `changedAt` is lost, so this step cannot require `armedAt` (R8, W-F2).
5. *unloaded:* armed and `unloaded` → `uncertain`, `target-unloaded`.
6. *arming:* `changedAt >= confirmedAt + STATE_ARM_MARGIN_MS` (3 s) sets `armedAt` (saved on that transition only; R7, Z-5). A child that ignores Enter never repaints after the confirmation and is never armed, however the first tick samples `working`; a child that works and finishes between two ticks is armed from `changedAt`, not from a sample. Accepted false negative (R8, W-6): a child whose only repaint falls inside the margin (a turn shorter than about 3 s) is never armed and ends `uncertain` / `target-never-started` at 300 s; the callback text for that reason says "no activity seen after the dispatch: the child may have ignored it or finished instantly; verify". Not armed
   within `STATE_GRACE_SECS = 300` of `confirmedAt` (the skill's stuck-check
   window, `SKILL.md:104`) → `uncertain`, `target-never-started`.
7. *running:* armed and `quietSecs` is `null` or below 120 → nothing.
8. *quiet (armed, resting, >= 120 s):* `screen` `idle` → `completed`;
   `dialog` → `blocked` `dialog-on-screen`; `unverified` → `uncertain`
   `quiet-unverified`.
9. *no outcome at `expiresAt`:* outcome `uncertain`,
   `still-running-at-expiry` for a confirmed job (`dispatch-not-confirmed` for an unconfirmed one, F6.7); the state stays non-terminal (`watching`) for a confirmed job, and
   the same tick falls through to the callback path. For an unconfirmed job the F6.7 write already set the outcome, and the callback path delivers it (R9-1).

**Callback window (R6, Y-1).** Every outcome the decider sets, the expiry
resolution (9) included, also sets `expiresAt = outcomeAt + 86400000` and
`evidence.outcomeAt`. The tick's expiry branch (`delegations.js:317`) then
reads: no outcome and a confirmed (`watching`) transcript-tier job → today's `expired`; no outcome and state tier, or an unconfirmed job of either tier → the resolution (F9.9, F6.7) with its outcome; **outcome present** → `expired` only when
`now > expiresAt`, with `reason:"callback-undelivered"`, the outcome and
result kept. The callback itself keeps its existing retry (`ready` per tick
while the parent is resting, `delegations.js:358-376`); a parent busy for
hours is retried every tick until the window ends. The paste is detached like an attempt (V-2): the tick starts it without awaiting (`delegations.js:368` awaits `this.notify` today), with at most one paste in flight per job (`callbackInflight`), so a hung parent paste cannot stop expiry or other jobs; a later tick starts no second paste, and the receipt stays `sending` until the paste settles. The terminal row is never
silent: `GET /api/delegations/:id` returns the outcome, the result text and
the undelivered reason. For the reason to show, `deliveryOf`/`reasonOf` (`delegation-delivery.js:21-40`, which today force `reason` to the state name `expired`) return the job's own `reason` for an `expired` job that has an outcome (R7, Z-F1). The window applies to every outcome AM resolves itself, in either tier (R8, W-4): `dispatch-not-confirmed` (F6.4, F6.7) and every state-tier outcome. A marker-derived transcript outcome keeps today's behavior (a pre-existing silent expiry of an undelivered callback; section 11). The window and the `reasonOf` change ship in it-3, together with the first outcome that needs them.

Using the pane's own change clock rather than counting resting ticks means a
burst of output between two 5 s samples still resets it. A state-tier job
always ends with an outcome; a callback is delivered unless the parent stays
busy for the whole callback window, in which case the outcome is readable by
polling.

**F10 — cancel and expiry races.** (R3, C-3; R4, D-3) `POST
/api/outbox/:id/cancel`: `pending` → `cancelled` (final; the tick skips
terminal rows); `sending` → 409 `outbox-busy`, the sender retries after the
attempt settles; terminal → returns the row unchanged. The tick skips every
`sending` row, so expiry and stale marking never touch a row with an attempt
in flight; a restored `sending` row is `submitted` before the tick starts.
The attempt's settle step writes its result only while the row is still `sending`; on any other state it leaves the row untouched and logs `late-settle` (terminal states win, §3.9). A test asserts that a cancelled or timed-out row is never overwritten, so a regression fails a test instead of silently resurrecting a state (R8, W-5).

**Race rules for the tick and failed attempts (R7, Z-2, Z-9).** The tick's
resting check is async for every target (`delegationState` awaits,
`index.js:515-520`) and `cancel` can land during it. The tick re-reads the row
after every `await` and writes `sending` only if it is still `pending`, in the
same synchronous block as that check; a cancel, expiry or stale mark that
landed first wins and nothing is typed. The attempt body runs in
`try/finally`: whatever throws after the row went `sending` (a failed save,
the settle assertion, a lock abort), the `finally` moves a row still `sending`
to `submitted` (`attempt-failed`), so cancel and the 100-row cap are never held
by a dead attempt. The send chain has no deadline (`runner.js:3063-3068`), so
a `sending` row with no settle for `SENDING_DEADLINE_MS` (5 min) is moved by
the tick to `submitted` (`attempt-timeout`); an attempt that settles later
finds that state, keeps it (the safe direction), logs `late-settle` and answers its caller from the row's current state; settle never throws and never overwrites a terminal state (R8, W-5). The tick never awaits an attempt (R8, W-2): it starts due attempts detached, tracked in an `inflight` set, and its `busy` flag covers only the scheduling pass, so a hung attempt cannot stop the watchdog, expiry, stale marking or the prune. The notify tick does the same for a re-dispatch and for the callback paste (V-2): the attempt starts detached holding its `creating` slot, and the expiry branch is evaluated **before** the `creating` check (today `delegations.js:314` precedes `:317`; the order is reversed for expiry only), so a job whose re-dispatch hangs still resolves at `expiresAt` (`dispatch-not-confirmed`), and the late attempt finds a job that already has an outcome: it writes nothing but `evidence.lateTyped` or `late-settle` (R9-1, R9-2). The re-read rule covers every state write the tick makes after an `await` (`sending`, `stale`, `expired`), not only `sending`; §5's "only the attempt writes `sending`" means the attempt function the tick calls. `endedAt` is set on every terminal transition. One attempt per target across both stores (R9-F2): an outbox attempt and a notify re-dispatch for the same target consult each other's in-flight marker before their resting check (the outbox `inflight` set and the notify `creating` map, the `claimedElsewhere` pattern), and a second attempt starts only after the first settles.

## 7. Configuration

No new environment variables. Existing: `AM_PORT` (default 7860), `DATA_DIR`
(default `/data`), unchanged. Constants in code: prompt row TTL 3600000 ms,
terminal-row retention 86400000 ms, tick 5000 ms (shared with delegations),
backoff 5 s / 15 s / 60 s cap, attempt cap 60 (outbox rows and notify
dispatches), busy-line length reported, outbox caps 100 active / 10000 total,
`STATE_QUIET_SECS` 120, `STATE_GRACE_SECS` 300, state-tier callback window 86400000 ms, clear re-read wait (bounded, 2 s), prune age 24 h after a row ended, `SENDING_DEADLINE_MS` 300000, `STATE_ARM_MARGIN_MS` 3000, `CLEAR_MAX_WRITES` 3.

## 8. HTTP API

| route | change | auth / notes |
|---|---|---|
| `POST /api/agents/:id/prompt` | `?from=` + `X-AM-Request` as today; the resolved `requestId` (body, else `X-AM-Message-Id`) is `uuid()`-validated first (400 `invalid-input`); with a `requestId`: row-before-attempt, response carries `delivery:{state,reason}` (delivered/pending/submitted); without a `requestId`: today's synchronous-only semantics and today's errors (a busy line is 409, no row, no `delivery`) | 409 kept for `delegation-busy`/`delegation-limit`/`delegation-self`/`delegation-conflict`/`outbox-limit` (a malformed `requestId` is 400 only); 503 `outbox-unavailable` for a pane-target call that carries a `requestId` while the outbox failed to load (shared Codex and remote targets never use the outbox); `completion:"notify"` branch unchanged (202 + delegation), its dispatch failures classified per F6 |
| `GET /api/agents/:id` | adds `busyLine: {code:"input-line-busy", length:n} \| null`, **detail handler only**; no composer text | read-only, no wake; `GET /api/agents` (list) is unchanged |
| `POST /api/agents/:id/input-line` | NEW: body `{action:"clear"}` (any other value 400) | 403 unless the origin is the operator or the parent of an active delegation job, or (from it-3) of an outbox row blocked on `input-line-busy`, on the target; when `?from=` names an agent it must equal the operation origin, which `?from=` itself sets, so this is attribution only (R9-6) (`sender-mismatch`, `index.js:1382,1385`; attribution, not auth — section 2); send-chain serialized; 404/409 `input-not-ready`, 409 `input-line-unreadable`/`input-pane-view`/`input-line-not-cleared`; audited by the existing mutating-call middleware, body carries no line text |
| `GET /api/outbox/:requestId` | NEW: row view `{id,state,reason,attempts,lastAttemptAt,expiresAt}` | `uuid()` shape-checked, else 400 (`delegations.js:278` precedent); scoped `?from=<parent>` like `GET /api/delegations/:id` (`delegations.js:265`); not audited (reads) |
| `POST /api/outbox/:requestId/cancel` | NEW: `pending` → `cancelled`; `sending` → 409 `outbox-busy`; terminal → row unchanged | uuid-checked, parent-scoped and `sender-mismatch`-checked like the delegation cancel (R8, W-F9), audited (POST); `resolveOperationTarget` (`index.js:402`) gets an outbox branch that looks the row up and resolves `row.targetId` to the pane (id, name, cli); the `TARGET_ROUTES` regex is not extended, because it captures the first path segment, which here is the `requestId` (R8, W-14); 503 while the outbox is down |
| `GET/POST /api/delegations/*` | unchanged surface; notify jobs additionally carry `evidence.confidence`; a retry-waiting job shows state `dispatch-pending` with its reason | capability matrix governs creation |

## 9. Iterations

Every iteration: write the failing tests first (behavior named below), then
implement, then run its suite from `server/`
(`node ../scripts/run-suites.mjs <name>`); `npm test` at the root before push.
File-size limit: 300 lines per file (`.vibe/rules/14-common-design-quality.md:37`).
This repo has no ESLint, so a plain test enforces it for the delegation
modules (section 4, "File-size gate"). The split is its own first iteration
(it-1-split) so that no later iteration can grow `delegations.js` past the
limit before the split exists.

**it-0-approvals** — this section 2 accepted; no new dependency. Completed
2026-12-01.

**it-1-split** — pure refactor, no behavior change (R4, T-LINT-GATE).
Tests first: `server/test/delegation-module-size.test.mjs` — "every
`server/src/delegation*.js` is under 300 non-blank, non-comment lines"
(REQ-19), written failing against today's 397-line `delegations.js`. The
existing suites (`delegations`, `vibe-delegation`, `delegation-delivery`,
cursor delegation tests) are the behavior-preservation proof and must pass
unedited. Implementation: move `scanEvidence` (and `consumeEvidence` with the per-CLI
helpers) to `server/src/delegation-scan.js` and `inputText`/`textOf` to
`server/src/delegation-text.js`; `delegations.js` imports them **and
re-exports every name it exports today** (`hash`, `inputText`,
`delegationSupported`, `delegationResultText`, `consumeEvidence`,
`traceCheckpoint`, `CURSOR_SCAN_BYTES`, `scanEvidence`, `Delegations`, and the
four receipt functions, `delegations.js:9-397`), so the direct imports in
`delegations.test.mjs:4`, `vibe-delegation.test.mjs:18`,
`delegation-delivery.test.mjs:15` and `index.js:77` stay valid. No signature
or behavior changes (the constructor's `scan=scanEvidence` default keeps
working). The size test also pins the export list of `delegations.js`. Verify: those suites + the new size test.

**it-2-input-line** — unblock the wedge class.
Tests first (`server/test/input-line-clear.test.mjs`, real bash PTY fixture
like `input-line-busy.test.mjs`; the clear route's serialization test may
join the outbox fixture):
- "clear removes a typed line and the next prompt is accepted" (REQ-2)
- pure `composerReading` grids, like `input-line-composer.test.mjs`, one per
  row of the section 4 table (ten rows): no snapshot → `unreadable`; dialog row below
  the composer → `unreadable` even with text or empty body; located + cursor
  inside + text → `text`; + empty → `empty`; located + cursor outside + text
  + no recorded picture (post-restart) → `unreadable`; no box + identical
  picture → `empty`; no box + differing picture + quiet → `text`; no box +
  differing picture + not quiet (spinner) → `unreadable`; no box + no
  picture → `unreadable`; alt-screen with no box → `unreadable`; a reading never mutates guard state (REQ-3)
- "a clear whose re-read is not a positive `empty` answers 409
  `input-line-not-cleared` and the guard still refuses the next prompt; an
  `unreadable` pane answers 409 `input-line-unreadable` and no byte reaches
  the PTY; a clear on a line the tracker did not know (fresh tracker, as
  after a restart) that fails arms the guard; an unknown action is 400"
  (REQ-3)
- "the detail route reports busyLine without composer text, the list route
  never carries it; a detail poll over a no-grid repaint leaves the guard armed (busyLine is a pure read)" (REQ-1)
- "the input-line route answers 403 to an unrelated agent and records the
  actor for the operator; a `?from=` naming an allowed parent is accepted as attribution, not refused (R10-1)" (REQ-4)
- **Vibe gate (R7, Z-4).** First record a real Vibe composer (idle empty, with a typed line, and with a multi-line paste; one new `input-lines.json` key `vibe`) and add it to the grids: "a recorded Vibe composer with text reads `text`, empty reads `empty`, and `clear` on it succeeds" (REQ-2, REQ-3). The multi-line recording must clear within `CLEAR_MAX_WRITES` writes, or the fallback below applies. The iteration is not complete until that passes. If the recording shows Vibe cannot be read positively, `clear` answers `unreadable` there, and before merge Context, REQ-2 and the docs are amended to say `clear` does not cover Vibe; bash-PTY tests alone do not prove the incident class. **Amended 2026-12-08:** the gate is met. Vibe's composer (a titled top rule over a `>` row) is located by `locateBox`; the empty screen was recorded from a live Vibe 3.2.1 pane (`input-line-composer.test.mjs`, not a `vibe` key in `input-lines.json`), a typed line was read off a live pane, and `clear` was run on a live Vibe pane (200, line empty). `clear` covers Vibe; it-3 and it-4 proceed unchanged. The recording lives in `input-line-composer.test.mjs` (empty, typed, multi-row, and a live typed line) and the live `clear` run is recorded in `docs/release_guides/agent-delegation-stability.md`; the `input-lines.json` key was not added.
- "clear during an in-flight send waits for the send chain, never
  interleaves" (REQ-5)
Implementation: `runner.js` exports `busyLine`, `composerReading` (pure, beside
`lineVerdict`), `clearInput` (send-chain serialized, view check, pre-read,
write, bounded post-write read, `clearPaneInput` only on a positive `empty`); `index.js` route + the field in the detail handler (not
`agentRow`). The allowed-caller set in it-2 is the operator and the parent of an active delegation job; it-3 adds the outbox-row parent (R8, W-F12). Verify: this suite + `send-input-typed`, `input-line-busy`.

**it-3-outbox** — delivery durability for both channels.
Tests first (`server/test/agent-outbox.test.mjs`, fake `deliver`/`state`
ports; extend `server/test/delegations.test.mjs` for F6 — new tests only,
`delegations.test.mjs:29-34` is not edited):
- "a prompt with a requestId is journaled before the first attempt" (REQ-6)
- "a busy line queues the prompt: 200 pending, row created; an untyped error outside the allowlist (a launch refusal, a `TypeError`, `codex-shared-delivery-pending`) removes the row and the sender gets today's 409, and the same id can be POSTed again; a row already answered `200` ends `failed` instead (V-4); a throw after `committed()` ends the row `delivered`, as the messenger helper does; a privacy-lock abort ends the row `cancelled` (`space-locked`) and is never replayed" (REQ-7, REQ-9)
- "retries skip locked spaces, non-resting targets, and back off; each retry
  writes `sending` before it attempts" (REQ-8)
- "typed failures become submitted and are never retried; a restored
  `sending` row, first attempt or retry, reads as submitted" (REQ-9)
- "same requestId is idempotent, different text conflicts, concurrent
  same-id POSTs are deduplicated, and ids cannot collide with delegation
  jobs, including a plain prompt and a `completion:\"notify\"` POST with one id racing in flight; shared Codex keeps its receipts" (REQ-10)
- "non-uuid requestIds, in the body or in the `X-AM-Message-Id` header, are
  rejected 400 and never touch the filesystem" (REQ-11)
- "rows expire after 1 h, the caps refuse with `outbox-limit`, terminal rows
  24 h after they ended are pruned so the cap frees up, and a requestId
  re-sent after its row was pruned is new work" (REQ-12, REQ-10)
- "the parent reads and cancels its pending row; cancel of a sending row is
  409 `outbox-busy`; an expiry sweep and a tick running during an attempt
  skip the `sending` row; a restored `sending` row is `submitted` before the
  first tick; the settle step leaves a cancelled or timed-out row untouched (`late-settle`, never a throw); a cancel that lands during the tick's awaited resting check wins and the prompt is never typed; a settle that throws leaves the row `submitted`, never `sending`, and a hung attempt ages out after 5 min while later ticks keep running (expiry, prune and other rows' attempts proceed; the same for a hung notify re-dispatch, which still resolves at `expiresAt`)"
  (REQ-13)
- "a corrupt `agent-outbox` file leaves delegations running and the outbox answering 503 `outbox-unavailable` (prompt with a `requestId`, `/api/outbox`), prompts without a `requestId` unaffected; a corrupt delegation file leaves the outbox running" (REQ-25)
- "prompt and cancel calls land in `operations.jsonl`; retry attempts appear
  only as the row's `attempts`/`lastAttemptAt`; reads are not audited"
  (REQ-14)
- "a notify dispatch that failed before typing becomes `dispatch-pending`
  and is re-dispatched by the tick (with `classify` wired); a typed failure,
  a codex or remote target, an unclassified error and a build without the
  port stay `dispatch-uncertain`; the dispatch port's own `delegation-busy`
  retries and its `delegation-stale` ends the job `stale`; a restored
  `dispatching` job is never
  re-dispatched; attempts stop at 60; cancel during a re-dispatch is refused; a `dispatch-pending` job keeps its prompt across a restart and re-dispatches the same bytes, and the journal no longer holds the text once the job leaves that state; an unconfirmed job at its 24 h expiry resolves `dispatch-not-confirmed`, in the transcript tier too, and its callback is delivered or the job ends `callback-undelivered`; a `dispatch-pending` job past `expiresAt` never types again, a late settle after an outcome writes no state (R9-2), and a hung parent paste does not stop another job's expiry (V-2, V-3)"
  (REQ-15; `delegations.test.mjs:29-34` stays green unedited)
Implementation: `server/src/delegation-dispatch.js` (one attempt, `classify`
use, backoff, cap; keeps `delegations.js` under the size gate),
`server/src/agent-outbox.js` (ports, boot load, `start()`,
creating map, `sending` marker, cross-store id check,
skip+backoff, prune), `index.js` wiring (resolved-requestId validation, prompt
branch, an own `try` block for the outbox boot, `GET/POST /api/outbox`, an outbox branch in `resolveOperationTarget` (`index.js:402`, row → `targetId` → pane), the outbox-row parent in the input-line allowed set, `classify` port built on `retryableBeforeTyping`), the `Delegations`
`create`/`tick` dispatch path (`delegations.js:294-299`, `:314`, `:354`).
Also in it-3 (R8, W-4): the callback window of F9 for `dispatch-not-confirmed` outcomes of either tier (the `delegations.js:317` expiry branch) and `deliveryOf`/`reasonOf` in `delegation-delivery.js` returning `callback-undelivered`, moved here from it-5. Verify: these suites + `delegation-delivery`, audit suites.

**it-4-matrix** — capability-based notify.
Tests first (`server/test/delegations.test.mjs` additions,
`server/test/delegation-capabilities.test.mjs`):
- "vibe→vibe, claude→claude, cursor→cursor and a gemini parent with a transcript-tier target create notify jobs; a state-tier target is still refused until it-5" (REQ-16)
- "the trace requirement applies to transcript-tier targets only" (REQ-16)
- "a receipt file is created exclusively, by link-commit, before the paste
  for every pane parent; two concurrent callback writers for one callback id
  produce exactly one paste and one `notification-uncertain`" (REQ-17)
- "notification-uncertain never pastes twice, for any parent CLI" (REQ-18)
- "the size test from it-1-split still passes after the gate is replaced"
  (REQ-19)
Implementation: `delegation-capabilities.js` (registry: claude, cursor, vibe,
shared codex → transcript; everything else promptable and not remote
(`isRemote`, `config.js:217`: no pane, so no quiet clock, screen or receipt
paste) → state, but disabled until it-5: no reader-less job may exist before the state decider, since it would sit on the transcript scanner, `scanEvidence` opening `cursor.file`; R7, Z-F4). `prepare` (`index.js:558-562`) calls `traceCheckpoint` only for transcript-tier targets, because for opencode and antigravity `traceLocation` returns a sqlite path that `traceCheckpoint` refuses (`delegations.js:128`, `traces.js:1973-1976,1989-1991`). The real gates, all three changed here:
the `prepare` port (`index.js:543-546`, which calls `delegationSupported` and
words the 409 `delegation-unsupported` message), the `delegation-trace`
refusal (`index.js:559`, now for transcript-tier targets only) and the
`notify` port (`index.js:574-591`, whose last line throws
`delegation-unsupported` for any parent that is neither shared Codex nor
Claude: it loses the Claude-only branch, receipt + paste for every pane
parent, receipt by the synchronous `createExclusive` of F7; a failed `accepted` write never deletes the `sending` receipt). `delegationSupported` in `delegations.js` is
replaced by the capability rule and stays re-exported. **Tests that change on
purpose** (a rule is replaced, nothing is weakened): in
`delegations.test.mjs:141-149`, four lines flip from `false` to `true`: line 145 `claude→claude`, line 146 `claude→codex` (the `codex` session is `shared:true`, a transcript-tier target), line 147 `cursor→cursor` and line 148 `local→cursor` (`local` is a non-shared Codex pane used as the **parent**; it is promptable); lines 141-144 stay `true` and line 149 (null parent) stays
`false`; in `vibe-delegation.test.mjs:85-93`, `vibe→claude` and
`cursor→vibe` flip to `true`; a new case asserts a remote agent is refused as
parent and as target. Verify: delegations suites + `vibe-delegation`,
cursor delegation tests, and `delegation-module-size`.

**it-5-completion** — two-tier detection.
Tests first (`server/test/delegations.test.mjs` /
`server/test/vibe-delegation.test.mjs` additions; the decider is pure, so
tests drive it with a fake clock and fake `state`, `quietSecs`, `startedAt` and `screen` values; `stateScreen` itself is tested separately on recorded grids, below):
- `stateScreen` on recorded grids, nothing faked: `agy-screens.json`
  `after_turn` → `idle`, `permission` → `dialog`, `working` → `unverified` (its `esc to cancel` footer row also matches `DIALOG_HINT`, and `permission` has the same footer, so the menu row decides; R9-5);
  `input-lines.json` composers for gemini, hermes, openclaw and opencode →
  `unverified` (no idle fixture, so never `completed`); a finished answer
  containing "1." and "press enter" above an empty composer → `idle`, not
  `dialog` (scope); every recorded idle screen is free of dialog matches
  (the false-positive pin) (REQ-20)
- "a state-tier target is `completed` only when armed, quiet for 120 s,
  the pane has seen input since its launch, and `stateScreen` is `idle`; 119 s of quiet, quiet without ever being armed, or a `null`
  quiet clock does not complete; a burst of output between two samples
  resets the clock" (REQ-20)
- "a child that ignores Enter (screen unchanged after `confirmedAt`) is never armed and ends `target-never-started`, however the first tick samples `working`; a child that works and finishes between two ticks is armed from `changedAt`" (REQ-20)
- "an input-required marker blocks at once, before any quiet wait; a dialog
  or menu on screen at quiet time is `blocked`; an unverifiable
  screen is `uncertain` `quiet-unverified`, never `completed`; a pane
  relaunched after `confirmedAt` is `uncertain` `target-restarted`; a stop
after the confirmed dispatch fails, armed or not (a child that exits between two ticks); an unloaded target is uncertain; a target never armed
  within 300 s becomes uncertain; a job with no outcome at its 24 h expiry
  gets outcome `uncertain` `still-running-at-expiry`, stays non-terminal and
  its callback is delivered; a job whose outcome is set while the parent stays
  busy keeps retrying past the original `expiresAt`, and becomes terminal
  `expired` `callback-undelivered` only after outcomeAt + 24 h with the
  outcome still readable (REQ-24) a state-tier job
  restored in `dispatching` resolves to `uncertain` (a restored `dispatch-uncertain` job waits for its `expiresAt`, F6.7, R10-2) —
  none reach the silent `expired`" (REQ-20)
- "reader CLIs keep exact transcript matching, unchanged" (REQ-22)
- "every outcome carries evidence.confidence, and the state-observation
  callback text says the completion was inferred" (REQ-21)
Implementation: arm/decide logic as pure functions in `delegation-scan.js`
(constants `STATE_QUIET_SECS`, `STATE_GRACE_SECS`, `STATE_ARM_MARGIN_MS`), the quiet clock,
`changedAt`, `startedAt` and `stateScreen` supplied through a new read-only runner export
and the state port, the registry enabling state-tier targets that it-4 left refused (and a new assertion, not a flip, that a non-shared Codex pane is an accepted target), wired into `tick()` (the expiry branch included); opencode/antigravity stay in the
state tier (their sqlite files exist, `traces.js:1973-1976,1989-1991`, but
`consumeEvidence` has no branch for them — the tier keys on the registry, not
on file existence). Verify: delegations suites.

**it-6-docs-verify** — docs, skill, parity, full verify.
Tests: none new; manual checks below. Update
`docs/agent-delegation-workflow.md` (matrix, outbox semantics and the
requestId contract, the clear-only input-line route and its trust wording,
confidence tiers and the 120 s rule, the `dispatch-pending` state and why a
restored `dispatching` is never replayed),
`.vibe/skills/agent-manager-delegation/SKILL.md` (same), `docs/privacy-lock.md` (a queued `pending` row was already admitted when the caller got 200: it is typed after unlock, on purpose; an attempt aborted by the lock is dropped, `cancelled` `space-locked`, never replayed; the commit boundary at lines 153-159 stays), run the repo's
`node scripts/sync-ai-rules.mjs --write && node scripts/sync-ai-rules.mjs
--check` if present (`.cursor`/`.claude` mirrors), README delegation
section, then full `npm test`.

## 10. Verification summary

- Unit/integration: `server/test/agent-outbox.test.mjs` (ports, fakes),
  `input-line-clear.test.mjs` (real PTY), `delegations.test.mjs`,
  `delegation-delivery.test.mjs`, `delegation-capabilities.test.mjs`
  extensions — all via `scripts/run-suites.mjs`.
- Manual end-to-end (final iteration): in a running AM, reproduce the R1
  scenario on both channels — paste text into an idle reviewer's composer,
  POST a prompt (expect 200 pending), `GET /api/agents/:id` (busyLine),
  clear via the API as the row's parent, watch the row flip to delivered;
  then a vibe→vibe notify round-trip whose first dispatch hits the busy line
  and is re-dispatched after the clear.
- Regression guards: existing suites (`input-line-busy`, `send-input-typed`,
  `delegations`, `vibe-delegation`, `revive-result`) stay green unedited,
  **except** the two `delegationSupported` assertion blocks that it-4
  rewrites on purpose (`delegations.test.mjs:141-149`,
  `vibe-delegation.test.mjs:85-93`, listed one by one in it-4). The
  dispatch-uncertain protection of `delegations.test.mjs:29-34` is kept by
  construction: its fixture throws a plain `Error('lost ack')` and builds
  `Delegations` without a `classify` port (no port = uncertain), not by
  editing it. No assertion is removed or loosened to get green; flipped
  assertions are the pair-matrix being replaced, as the plan states.

## 11. Out of scope / future

- Follow-up (R9-4): `Delegations.valid` keeps its strict parent identity compare (a `/clear` on a Vibe or Cursor parent still stales its delegation jobs). The outbox compares the parent leniently through `parentCli`; aligning the delegation compare is a separate change with its own tests.

- Web UI badges for queued rows/busy lines (API-first here; the operator has
  the terminal).
- Outbox coverage for `POST /api/sessions/:id/input` (human reply box).
- Transcript readers for gemini/hermes/openclaw, and sqlite readers for
  opencode/antigravity (the state tier covers them; a reader upgrades
  confidence without API changes, via the registry).
- A `submit` action for the operator's draft (R3, C-7): a blind Enter can
  confirm a tool-permission dialog with the operator's identity attached;
  adding it later needs the post-write read of `submitConfirmed` and its
  own review.
- A cooperative completion marker for state-tier targets (the child prints a
  line AM watches for): a stronger signal, but it depends on model
  compliance and needs its own design.
- Promoting gemini, hermes, openclaw and opencode from `uncertain` to
  `completed` in the state tier: needs a recorded idle and dialog screen per
  CLI added to the fixtures and to `STATE_IDLE_CLIS`.
- Undelivered-callback expiry of transcript-tier jobs (today's silent
  `expired` after 24 h, `delegations.js:317`) is left as is for marker-derived outcomes; REQ-24 covers every outcome AM resolves itself, in either tier.
- Auto-clear of stale drafts by policy (rejected: destroys possible operator
  text; the audited clear route is the escape hatch).
- Extending `PROMPT_TTL_MS`/backoff/caps to configuration (constants until
  needed).
- In-container authentication for the input-line route (the deployment edge
  owns access by design; see section 2 trust model).

## Requirements, acceptance criteria and traceability

EARS wording per REQ; one Gherkin scenario each; non-functional classified
by ISO/IEC 25010:2023 in brackets after the scenario. Tests live in
`server/test/`.

**it-1 — module split**

- **REQ-19** Every `server/src/delegation*.js` module shall stay under the
  300-line limit, enforced by a test that runs with the suite, from the pure
  refactor onward and through every later iteration.
  - Scenario (Maintainability): *Given* it-1-split has landed, *When*
    `node ../scripts/run-suites.mjs delegation-module-size` runs, *Then* each
    delegation module has fewer than 300 non-blank, non-comment lines, with
    the scan and text code living in `delegation-scan.js` and
    `delegation-text.js`; *Given* the split, *Then* `delegations.js` still
    exports every name it exports today (so `delegations.test.mjs:4`,
    `vibe-delegation.test.mjs:18`, `delegation-delivery.test.mjs:15` and
    `index.js:77` run unedited); *Given* a later iteration pushes one past
    300, *Then* that suite fails. [25010: Maintainability]
  - Trace: `delegation-module-size.test.mjs` · it-1 (and every later
    iteration) · limit `.vibe/rules/14-common-design-quality.md:37`
    (ESLint `max-lines`; this repo has no ESLint, `package.json` holds only
    `npm test`); today's size 397 lines.

**it-2 — input line**

- **REQ-1** The system shall expose, on `GET /api/agents/:id` only, whether
  the input line is busy and its length, while the send guard would refuse,
  and shall never expose the line's text on a read.
  - Scenario (Confidentiality): *Given* a pane whose composer holds
    unsubmitted text, *When* any agent calls `GET /api/agents/:id?from=`,
    *Then* the response contains `busyLine = {code:"input-line-busy",
    length:n}` and no composer text; *And* `GET /api/agents` for the same pane
    carries no `busyLine`, and the poll leaves the guard's state unchanged. [25010: Operability, Confidentiality]
  - Trace: `input-line-clear.test.mjs` · it-2 · `runner.js:3046`
    `unsubmittedInput` as the guard's verdict, read without its deletion of `lineTouched` on a falsy `lineVerdict` (`runner.js:3031,3051`); detail handler `index.js:1242` vs shared `agentRow`
    `index.js:1165`/list use `index.js:1220`.
- **REQ-2** The system shall provide an audited `clear` action that empties a
  target pane's input line without submitting it.
  - Scenario: *Given* a target with a dirty line, *When* an allowed caller
    POSTs `input-line {action:"clear"}`, *Then* the line is empty, the next
    prompt is accepted, and an audit row records actor, target and action;
    *And* an `action` other than `clear` is rejected 400 and writes nothing; *And* the same holds for a recorded Vibe composer, the pane class of the incident. [25010: Operability] (Amended 2026-12-08: the Vibe composer is recorded in `input-line-composer.test.mjs`, and `clear` was observed on a live Vibe pane.)
  - Trace: `input-line-clear.test.mjs` · it-2 · flag drop `clearPaneInput`
    (`runner.js:3010`); Ctrl+U byte precedent `runner.js:3125`.
- **REQ-3** The `clear` action shall decide from a positive reading of the
  composer, write nothing when it cannot read it, declare success only on a
  positive empty reading after the write, and otherwise keep (or arm) the
  input guard.
  - Scenario (Reliability): *Given* a pane whose composer cannot be read
    (no grid; a dialog row below the composer; a located composer whose
    cursor is outside the box, as after a restart with text and no recorded
    picture; no box and no recorded empty picture; or no box, a changed
    picture and a screen that is still changing), *When* an allowed caller
    POSTs `clear`, *Then* 409 `input-line-unreadable` and no PTY byte is
    written; *Given* a draft that survives Ctrl+U, *Then* 409
    `input-line-not-cleared`, the guard still refuses the next prompt, and
    when the tracker had not known the line it now does; *Given* the
    composer reads empty after the write, *Then* 200 and the guard is
    cleared; *Given* a pane view named by `paneView` (checked before the composer is read), *Then* 409
    `input-pane-view` and no byte is written. The pure `composerReading`
    never mutates guard state; *And* the dialog scan covers only the rows
    below the composer, so an answer above it containing "1." never causes a
    refusal. [25010: Reliability, Functional correctness]
  - Trace: `input-line-clear.test.mjs`, `input-line-composer.test.mjs` ·
    it-2 · the faulty oracle `unsubmittedInput` `runner.js:3046` (null for
    unarmed, unreadable and empty; deletes the flag on a falsy read) and
    `lineVerdict` `runner.js:3030-3031`; table arms use `composerShape`
    `runner.js:2744` (located/cursorInside), dialog rows `runner.js:2827-2828`
    and, as precedent only, the below-composer scans `runner.js:2840` (no-box case) and `:3394` (opencode closing rule); `rowsBelowComposer` is new code, since `composerShape` returns no box bounds, quiet signal
    `runner.js:95,258-260`; empty-picture comparison `sameComposer`;
    view check `runner.js:2885`; best-effort dialog coverage `config.js:299-304`;
    review C-7 (submit dropped, section 11).
- **REQ-4** The input-line route shall refuse callers that are neither the
  operator nor the parent of an active delegation job or outbox row on the
  target, and shall record the actor on every call.
  - Scenario (Accountability): *Given* an unrelated agent as sender, *When*
    it POSTs the route, *Then* 403 and no PTY byte is written; *Given* a caller that names an allowed parent in `?from=`, *Then* the call is accepted and audited under that name, because the route checks attribution, not authentication (R10-1); *Given* an agent that queued an outbox row blocked on `input-line-busy` at the target, *Then* it is an allowed caller (any promptable agent can reach this state: the route is attribution, not a control); *And* every
    call — allowed or refused — produces an audit row naming the actor.
    [25010: Accountability; attribution, not a trust boundary — section 2]
  - Trace: `input-line-clear.test.mjs` · it-2 · sender attribution
    `index.js:1145-1153`; the `sender-mismatch` check applied unchanged, `index.js:1382,1385`, which refuses only a mismatch between claimed identities (R10-1).
- **REQ-5** The clear action shall serialize on the target pane's send chain
  and never interleave with an in-flight delivery.
  - Scenario: *Given* a delivery being typed into the target, *When* the
    clear route runs concurrently, *Then* the clear applies only after the
    delivery's turn on the chain finishes. [25010: Reliability]
  - Trace: `input-line-clear.test.mjs` · it-2 · chain `runner.js:3063-3068`
    ("Sends are serialised per pane").

**it-3 — outbox + notify dispatch durability**

- **REQ-6** The system shall journal every prompt to a pane target that carries a `requestId`
  as an outbox row before its first delivery attempt.
  - Scenario: *Given* an agent POSTs a prompt with a `requestId`, *When* the
    delivery starts, *Then* a row with that id exists in
    `DATA_DIR/agent-outbox/` and survives a crash between the write and the
    first keystroke. [25010: Reliability]
  - Trace: `agent-outbox.test.mjs` · it-3 · precedent `delegations.js:294`
    "save(j); // before the non-idempotent legacy PTY effect".
- **REQ-7** When an agent prompt attempt fails with an untyped error in the
  pre-typing allowlist, the system shall queue it for retry instead of
  returning an error, and shall remove the row (releasing the id) on any other untyped failure that did not pass `committed()` while the row is unanswered; once answered, such a failure ends the row `failed` (V-4).
  - Scenario: *Given* a target whose composer is busy, *When* an agent POSTs
    a prompt, *Then* the response is `200` with
    `delivery.state="pending"`, `reason="input-line-busy"`, and the row is
    `pending`; *Given* a launch refusal or a `TypeError`, *Then* the row is removed, the response keeps today's 409, nothing is retried and the same id can be POSTed again; *Given* the same failure on a row already answered `200` (`sending` or `pending`), *Then* the row ends `failed` with the error code, nothing is typed, and a re-POST answers `200` with `delivery.state:"failed"`, never a 409. [25010: Availability]
  - Trace: `agent-outbox.test.mjs` · it-3 · classification
    `delivery-outcome.js:36-38` `error?.typed === true ? 'submitted' : 'pending'`.
- **REQ-8** The retry loop shall skip locked spaces and non-resting targets
  and back off between attempts, and shall mark rows stale when the target
  session is gone.
  - Scenario: *Given* a pending row whose target is working (or whose space
    is locked, or whose session is deleted), *When* ticks run, *Then* no
    delivery attempt is made against the working target and no attempt is
    counted while locked, attempts back off to at most 60 s apart, and the
    deleted target's row becomes `stale`; *Given* a Vibe or Cursor target whose operator ran `/clear` (only the session id changed), *Then* the row is not marked `stale` and is delivered as usual (V-5). [25010: Availability]
  - Trace: `agent-outbox.test.mjs` · it-3 · resting gate precedent
    `index.js:548`; classification `delivery-outcome.js:36-38`.
- **REQ-9** The system shall treat a prompt whose first byte reached the
  terminal as submitted and never re-send it, including a row found in
  `sending` after a crash.
  - Scenario: *Given* a `typed:true` failure, or a row restored in `sending`
    after a restart, *When* the journal loads (before the first tick), *Then* the row reads `submitted`
    and is never attempted again; *Given* an attempt aborted by the privacy lock, *Then* the row is `cancelled` (`space-locked`) and never replayed; *Given* an attempt whose settle throws or hangs, *Then* the row leaves `sending` (`submitted`, `attempt-failed` or `attempt-timeout`). [25010: Reliability]
  - Trace: `agent-outbox.test.mjs` · it-3 · safe-direction precedent
    `delegations.js:296-299` + `delegations.test.mjs:29-34`.
- **REQ-10** The system shall make queued prompts idempotent by `requestId`,
  deduplicate concurrent same-id POSTs, and keep the id namespace shared with
  delegation jobs.
  - Scenario: *Given* a pending row, *When* the same `requestId` and
    identical text are POSTed again, *Then* the existing row is returned and
    nothing is delivered twice; with different text, 409 `delegation-conflict`;
    a `requestId` already used by a delegation job is rejected; two
    concurrent same-id POSTs produce one delivery; *Given* a row whose
    terminal state ended more than 24 h ago and was pruned, *When* the same
    `requestId` is POSTed, *Then* it is new work (pane targets: the idempotency horizon is the row's life, at most about 25 h; shared Codex keeps its own unpruned receipts, so a repeated id there is still `repeated` or `codex-request-conflict`); *Given* a plain prompt and a `completion:"notify"` POST with the same id in flight together, *Then* exactly one is accepted. [25010: Reliability]
  - Trace: `agent-outbox.test.mjs` · it-3 · patterns `delegations.js:281-282`
    (existing-row idempotency), `delegations.js:283` (creating map).
- **REQ-11** The system shall accept only a uuid-shaped resolved `requestId`,
  whether it arrived in the body or in the `X-AM-Message-Id` header.
  - Scenario: *Given* a prompt or route call whose body `requestId` or whose
    `X-AM-Message-Id` header (for example `../../x`) is not a uuid, *When* it
    arrives, *Then* 400 `invalid-input` and no file is created or read under
    `DATA_DIR`. [25010: Security]
  - Trace: `agent-outbox.test.mjs` · it-3 · alias `index.js:1383`
    (`req.body?.requestId ?? req.headers['x-am-message-id']`); precedent
    `delegations.js:278` ("A stable UUID … required") and loader
    `delegations.js:248`.
- **REQ-12** The system shall cap the outbox at 100 active and 10000 total
  rows, expire prompt rows after one hour and delete terminal rows after 24
  hours.
  - Scenario: *Given* 100 active rows, *When* another prompt is queued,
    *Then* 409 `outbox-limit`; *Given* a row pending past `expiresAt`,
    *When* the tick runs, *Then* the row is `expired` and visible as such;
    *Given* 10000 rows of which terminal ones are older than 24 h, *When* the
    tick runs, *Then* those files are deleted and a new prompt is accepted.
    [25010: Reliability]
  - Trace: `agent-outbox.test.mjs` · it-3 · numbers precedent
    `delegations.js:285`; expiry precedent `delegations.js:317`.
- **REQ-13** The parent of a prompt row shall be able to read and cancel it,
  and no in-flight attempt, expiry sweep or stale marking shall overwrite or
  be overwritten by another state change on the same row.
  - Scenario: *Given* a pending row, *When* its parent calls
    `GET /api/outbox/:id`, *Then* the delivery state is returned; *When* it
    POSTs cancel, *Then* the row is `cancelled` and never retried; *Given* a
    row in `sending`, *When* the parent POSTs cancel, *Then* 409
    `outbox-busy`; *Given* a tick or expiry sweep running while an attempt is
    in flight, *Then* the `sending` row is skipped; *Given* a row restored in
    `sending`, *Then* it reads `submitted` before the first tick; *Given* a cancel landing while the tick awaits its resting check, *Then* the row stays `cancelled` and nothing is typed; *Given* a `sending` row whose attempt never settles, *Then* it leaves `sending` after 5 minutes.
    [25010: Reliability, Operability]
  - Trace: `agent-outbox.test.mjs` · it-3 · scoping pattern
    `delegations.js:265` (`get(id,parentId)`); cancel refusal precedent
    `delegations.js:304` ("Dispatch is in progress; retry cancellation after
    it settles").
- **REQ-14** Every mutating HTTP interaction with the outbox and the
  input-line route shall be audited, and delivery attempts shall be recorded
  on the row, not as HTTP operations.
  - Scenario: *Given* a queued prompt, *When* the operator reads
    `operations.jsonl`, *Then* the prompt POST, the cancel POST and the
    input-line POST appear with actor and target (for the cancel POST the pane's id, name and cli, resolved from the row's `targetId`, not the `requestId`), *and* the retry attempts
    are visible only as the row's `attempts`/`lastAttemptAt` fields, *and*
    `GET /api/outbox/:id` calls produce no audit row. [25010: Accountability]
  - Trace: `agent-outbox.test.mjs` · it-3 · mutating-method logging
    `operations.js:10,19-20`; reads deliberately excluded for the polling
    reason at `operations.js:12-18`; journal persistence
    `operations.js:36-38,298,305`; console hygiene `runstate.js:325`.
- **REQ-15** A notify job whose dispatch attempt failed before any byte was
  typed, on a pane target, shall be re-dispatched by the tick up to a bound;
  every other failure, and every dispatch restored after a restart, shall
  never be re-dispatched.
  - Scenario: *Given* a pane-target notify dispatch that hit a busy line,
    *When* the line is cleared, *Then* the job passes `dispatch-pending` (its prompt text persisted only for that state, so the retry survives a restart),
    is re-dispatched with its `dispatchAttempt` saved first, and becomes
    `watching`; *Given* `delegation-stale`, *Then* the job ends `stale`; *Given* a typed failure, a shared-Codex or remote target, a
    plain `Error` with no `classify` port (the `lost ack` fixture), or 60
    failed attempts, *Then* the job is `dispatch-uncertain` and ticks never
    dispatch it; *Given* a job restored in `dispatching` after a restart,
    *Then* it is observed only (never dispatched), and a state-tier one
    resolves to outcome `uncertain` (`dispatch-not-confirmed`). *Given* a `dispatch-pending` job whose `expiresAt` passes, *Then* it moves to `dispatch-uncertain` with its payload dropped, and no attempt follows (V-3).
    [25010: Reliability, Availability]
  - Trace: `agent-outbox.test.mjs` + `delegations.test.mjs` (new tests) ·
    it-3 · save-before-effect `delegations.js:294`; today's uncertain path
    `delegations.js:298`, guarded unedited by `delegations.test.mjs:29-34`;
    observe-only precedent `delegations.js:354`; classifier
    `delivery-outcome.js:36-38`; `typed` flag `runner.js:3106`.

- **REQ-25** The system shall boot and run the prompt outbox independently of
  the delegation journal, and shall answer a pane-target prompt that carries a
  `requestId` with 503 `outbox-unavailable` while the outbox failed to load.
  - Scenario (Fault tolerance): *Given* a corrupt `agent-outbox/<uuid>.json`,
    *When* AM starts, *Then* delegations load and tick, `GET/POST
    /api/outbox` and a prompt with a `requestId` answer 503
    `outbox-unavailable` and nothing is typed, and a prompt without a
    `requestId`, or to a shared-Codex or remote target, behaves as today; *Given* a corrupt delegation file, *Then*
    the outbox still loads and runs. [25010: Fault tolerance, Availability]
  - Trace: `agent-outbox.test.mjs` · it-3 · boot `index.js:522-595`; loader
    strictness `delegations.js:246-249` (version, uuid shape, id == filename;
    one bad file throws).

**it-4 — capability matrix**

- **REQ-16** The completion subscription shall be governed by capability
  (promptable parent and target) with the trace requirement applied only to
  transcript-tier targets.
  - Scenario (Adaptability): *Given* two promptable CLI panes of any kind,
    *When* the parent POSTs `completion:"notify"`, *Then* the job is accepted
    (202); *Given* a state-tier target, *Then* from it-5 no `delegation-trace` refusal occurs (it-4 refuses it with `delegation-unsupported`, so no reader-less job exists before the state decider); *Given* a remote agent as parent or target, *Then* 409
    `delegation-unsupported`. [25010: Adaptability]
  - Trace: `delegations.test.mjs`, `delegation-capabilities.test.mjs` · it-4
    · replaced gate `delegations.js:35-43` as used by the `prepare` port
    `index.js:543-546` and the `notify` port's refusal `index.js:591`; the
    assertions it flips `delegations.test.mjs:141-149` and
    `vibe-delegation.test.mjs:85-93`; trace refusal today `index.js:559-560`; registry keys on readers, not files
    (`traces.js:1973-1976,1989-1991` shows sqlite formats for
    opencode/antigravity with no `consumeEvidence` branch).
- **REQ-17** Every pane parent shall receive its one-shot callback through a
  receipt-guarded paste, with the receipt created exclusively by a mechanism
  that refuses a second creator.
  - Scenario: *Given* a completed job whose parent is a vibe pane, *When*
    the tick delivers the callback, *Then* a `sending` receipt is created by
    link-commit before the paste and exactly one paste occurs across
    restarts; *Given* two concurrent callers for one callback id, *Then* one
    send runs and the other fails `delegation-notify-uncertain` without
    pasting; *Given* a parent pane whose paste hangs, *Then* the tick still expires every other job and the hung paste holds only its own job (V-2). [25010: Reliability]
  - Trace: `delegation-delivery.test.mjs` · it-4 · mechanism
    `delegation-delivery.js:46` `notifyPath` + receipt comment
    `delegation-delivery.js:44-48`; today's non-exclusive tmp+rename
    `delegation-delivery.js:58-73`; link-commit precedent
    `safe-write.js:107` `publishCreate`.
- **REQ-18** A callback that began typing but could not be confirmed shall
  stay `notification-uncertain` and never be pasted again, for every parent
  CLI.
  - Scenario: *Given* a paste interrupted after its first byte, *When* AM
    restarts, *Then* the job reads `notification-uncertain` and no second
    paste is attempted. [25010: Reliability]
  - Trace: `delegation-delivery.test.mjs` · it-4 · documented semantics
    `docs/agent-delegation-workflow.md` "A crash while typing the Claude
    callback is `notification-uncertain` and is not pasted again."
**it-5 — two-tier completion**

- **REQ-20** For a state-tier target, the system shall decide completion only
  after the job is armed by a pane repaint at least 3 seconds after the confirmed dispatch, the target's
  screen has been unchanged for 120 seconds on a pane that has seen input
  since its launch, and the screen reads as an idle empty composer with no
  dialog below it; and shall resolve every input-required, dialog,
  unverifiable, never-armed, restarted, unloaded, stopped and
  still-running case to an outcome with a callback.
  - Scenario: *Given* a confirmed dispatch to a state-tier target, *When* its
    screen repaints at least 3 s after the confirmation and is then unchanged for 120 s
    and `stateScreen` reads `idle`, *Then* outcome `completed`
    (`state-observation`); *When* it rests for 119 s, or for 10 minutes
    without a repaint after the confirmation (never armed: a child that ignored Enter, or one that finished inside the 3 s margin, an accepted false negative with the same reason), or its quiet clock is `null` (no input
    seen since launch), *Then* no `completed`; *When* an input-required
    marker appears at any point after the dispatch is confirmed, *Then*
    `blocked` at once, without waiting 120 s; *When* a dialog or numbered
    menu is below a locatable composer at quiet time, *Then* `blocked`
    (`dialog-on-screen`), not `completed`; *When* the screen cannot be
    verified, or the CLI has no recorded idle screen (gemini, hermes,
    openclaw, opencode today), *Then* `uncertain` (`quiet-unverified`); *When* the
    pane was relaunched after the dispatch, *Then* `uncertain`
    (`target-restarted`); *When* it stops after the confirmed dispatch (armed or not), *Then* `failed`;
    *When* it is unloaded while armed, *Then* `uncertain`
    (`target-unloaded`); *When* it never leaves resting within 300 s of the
    confirmed dispatch, *Then* `uncertain` (`target-never-started`); *When*
    a job reaches its 24 h expiry with no outcome, *Then* outcome
    `uncertain` (`still-running-at-expiry`, or `dispatch-not-confirmed` when the dispatch never reached `watching`), a confirmed job stays non-terminal (`watching`), an unconfirmed one ends `dispatch-uncertain` with its payload dropped, and
    the callback path runs. [25010: Fault tolerance]
  - Trace: `delegations.test.mjs`, `delegation-scan.test.mjs` · it-5 · fixtures
    `test/fixtures/agy-screens.json`, `input-lines.json`; dialog scope helper
    `runner.js:2840,3394`; quiet clock `runner.js:258-260`
    (`age`) behind `BUSY_SECS` `runner.js:95`, advancing only after
    `inputSeen` `runner.js:240`; `readiness` `runner.js:2913` whose `ready`
    branch (`:2924`) runs no dialog scan, hence `stateScreen` adds the
    scan of `runner.js:2827-2828`; warning that a matched `waiting` is not
    completion `SKILL.md:113`; stuck-check window `SKILL.md:104`; resting
    gate `index.js:548`; silent expiry and the callback skip
    `delegations.js:317,358`; mapped outcomes precedent
    `delegations.js:349-355`.
- **REQ-21** Every notify outcome shall carry its confidence tier.
  - Scenario: *Given* any completed job, *When* the parent reads the
    delegation, *Then* `evidence.confidence` is `transcript` or
    `state-observation`, and a state-observation callback's text says the
    completion was inferred and must be verified. [25010: Transparency/Operability]
  - Trace: `delegations.test.mjs` · it-5.
- **REQ-22** For transcript-tier CLIs, the exact transcript-marker matching
  shall remain the completion mechanism and its semantics unchanged.
  - Scenario (Functional correctness): *Given* a vibe or cursor child with a
    pending notify job, *When* its journal records the matched exchange's
    end, *Then* the outcome is completed via marker/hash exactly as before
    this change. [25010: Functional correctness]
  - Trace: `vibe-delegation.test.mjs`, `delegations.test.mjs` · it-5 ·
    `consumeEvidence` doc comment "Only harness records can end the exact
    dispatched exchange."

- **REQ-24** The system shall give every outcome that AM resolves itself (every state-tier outcome and `dispatch-not-confirmed`, in either tier) a 24 h callback
  window in which an undelivered callback keeps being retried, and shall
  never drop an outcome silently when that window ends.
  - Scenario: *Given* a state-tier job with an outcome whose parent stays
    busy for more than the job's original 24 h, *When* ticks run past the
    original `expiresAt`, *Then* the job is still non-terminal and the
    callback is attempted whenever the parent rests; *When* the parent rests
    inside the window, *Then* `delivered`; *Given* the parent stays busy past
    `outcomeAt + 24 h`, *Then* the job is `expired` with
    `reason:"callback-undelivered"` and `GET /api/delegations/:id` still
    returns the outcome and the result text. [25010: Reliability,
    Transparency]
  - Trace: `delegations.test.mjs` · it-3 (window, reason text, `dispatch-not-confirmed`) and it-5 (state-tier outcomes) · base expiry `delegations.js:317`
    and callback gate `delegations.js:358`; ready-retry
    `delegations.js:373`; `view()` `delegations.js:264` (outcome and result
    fields); `deliveryOf`/`reasonOf` `delegation-delivery.js:21-40` (force `reason` to the state name today; changed in it-3 with the callback window, R9-F1).

**it-6 — docs**

- **REQ-23** The delegation documentation and skill shall describe the
  capability matrix, the outbox semantics, the input-line route and the
  confidence tiers, with trust-model wording that makes no authentication
  claim, before the change ships.
  - Scenario (Maintainability): *Given* this feature delivered, *When* an
    agent reads `.vibe/skills/agent-manager-delegation/SKILL.md`, *Then* it
    finds the 200+`delivery` contract, `/api/outbox` routes, the input-line
    remediation, the confidence tiers and the trust wording, with no stale
    pair-matrix or security-boundary text. [25010: Maintainability]
  - Trace: it-6 · docs gate: the skill today tells agents
    "Use `completion:\"notify\"` when you need a real callback"
    (`.vibe/skills/agent-manager-delegation/SKILL.md:113` context) while
    pairs like vibe→vibe were refused — the doc/code drift to remove.

| REQ | scenario | test file | iteration |
|---|---|---|---|
| REQ-1..REQ-5 | input-line Gherkins (REQ-3 `composerReading`) | `server/test/input-line-clear.test.mjs`, `server/test/input-line-composer.test.mjs` | it-2 |
| REQ-6..REQ-14, REQ-25 | outbox Gherkins (REQ-11 incl. header alias, REQ-13 terminal guard, REQ-25 independent boot) | `server/test/agent-outbox.test.mjs` | it-3 |
| REQ-15 | notify dispatch retry (dispatch-pending, observe-only restore) | `server/test/agent-outbox.test.mjs`, `server/test/delegations.test.mjs` | it-3 |
| REQ-16..REQ-18 | matrix/receipt Gherkins (REQ-17 link-commit, concurrent writers) | `server/test/delegations.test.mjs`, `server/test/delegation-delivery.test.mjs`, `server/test/delegation-capabilities.test.mjs` | it-4 |
| REQ-19 | size test (no lint exists in this repo) | `server/test/delegation-module-size.test.mjs` | it-1 (guards it-2..it-6) |
| REQ-20..REQ-22, REQ-24 | completion-tier Gherkins (REQ-20 pinned 120 s/300 s, REQ-24 callback window, built in it-3 and exercised again in it-5) | `server/test/delegations.test.mjs`, `server/test/vibe-delegation.test.mjs`, `server/test/delegation-scan.test.mjs` | it-5 |
| REQ-23 | docs Gherkin | manual + parity `--check` | it-6 |

Non-functional coverage by ISO/IEC 25010:2023 — Reliability (REQ-3, 5..10,
12, 13, 15, 17, 18, 19), Availability (REQ-7, 8, 15, 25), Time behavior (REQ-6: the fast
path stays in-request), Fault tolerance (REQ-9, REQ-20, REQ-25), Operability (REQ-1,
2, 13, 21), Confidentiality (REQ-1), Accountability (REQ-4, 14), Security
(REQ-11),
Maintainability (REQ-19, 23), Adaptability (REQ-16), Functional correctness
(REQ-22).

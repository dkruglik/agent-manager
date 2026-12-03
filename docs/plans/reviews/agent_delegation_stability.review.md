# Review — docs/plans/agent_delegation_stability.plan.md (:check)

Verdict: pass

Revision 11, read-only. The only file written by this check is this review. The plan, code, tests, schema, and config were not edited.

Quorum: three skeptic passes, run by this agent one after another in this chat, because the task forbade subagents and background tasks. Pass 1 read the plan for internal consistency and checked each round-10 and round-9 finding against the requirement, the test bullet, and the flow. Pass 2 then tried to falsify the citations against the code and the recorded screens. Pass 3 then walked the clear-route call and the dispatch restore and expiry races. Findings were merged only after all three. A finding is confirmed only when at least two passes raised it. This is weaker independence than three agents.

Spec ↔ code conformance (skill §9.A.4) does not apply. The arguments were `:check docs/plans/agent_delegation_stability.plan.md` with no implementation branch. The plan is an untracked file on `main` and the feature is not implemented.

Structural lint (pass 1): required sections are present. REQ-1 through REQ-25 each appear once as a requirement. The traceability table maps every group to a scenario file. No structural defect is confirmed.

Historical changelog rows are not the spec. The Revision 7 row Z-13 still says a forged `?from=` is refused; Revision 10 withdraws it, and Revision 11 aligns REQ-4 and the it-2 bullet with that withdrawal.

## Revision 11 check of R10-1, R10-2, and R10-F1

| id | requirement, test, and flow |
|---|---|
| R10-1 | Closed. REQ-4: an unrelated sender gets 403; a caller whose `?from=` names an allowed parent is accepted and audited under that name. The it-2 bullet says the same, and does not require 403 for a forged `?from=`. F8 and the §8 input-line row say `requestOrigin` (`operations.js:208-213`) takes `?from=` first, so the check refuses only a mismatch between claimed identities. Pass 2: `requestOrigin` still prefers `req.query.from` over `X-AM-Origin` (`operations.js:208-213`), and `sender()` reads that same query (`index.js:1146`), so the two sides agree. |
| R10-2 | Closed. it-5: a state-tier job restored in `dispatching` resolves to `uncertain`; a restored `dispatch-uncertain` job waits for `expiresAt`. REQ-15: ticks never dispatch a `dispatch-uncertain` job; only a restored `dispatching` job is resolved immediately, and only the state tier gets `dispatch-not-confirmed` then. F6.4 matches that immediate resolve and sets state `dispatch-uncertain` in the same write. F6.7 resolves a `dispatch-uncertain` job when it reaches `expiresAt`, not on restore. |
| R10-F1 | Closed. The §2 terminal-state guard re-checks `terminal.has(j.state)` and whether `j.outcome` is already set after every await. F6.5 states the same check. F6.2 and the race-rules paragraph say a settle after an outcome writes no state. |

Round-9 findings, still closed in the body:

| id | where it still agrees |
|---|---|
| R9-1 | F6.7, F9 step 9, and REQ-20: a confirmed job with no outcome at expiry stays `watching`; an unconfirmed one ends `dispatch-uncertain` with the payload dropped. A job that already has an outcome is not resolved again (F6.4). |
| R9-2 | F6.2, F6.7, and the race rules: a late settle records `evidence.lateTyped` or `late-settle` and does not start completion observation. The it-3 bullet says a late settle after an outcome writes no state. |
| R9-3 | §2 fire-and-forget row, HTTP compatibility row, F2b, F4, REQ-7, and the it-3 scenario: the id is released only while the row is unanswered; an answered row ends `failed`, and a re-POST returns that state. F4's list includes `failed`. |
| R9-4 | §5 stores `parentCli` and `targetCli` and compares both through `sameTarget`. Pass 2: `sameTarget` strips `sessionUuid` only when `j.cli` is `cursor` or `vibe` (`delegations.js:272`). §11 keeps `Delegations.valid`'s strict parent compare as a follow-up for delegation jobs. |
| R9-5 | §2 order for `STATE_IDLE_CLIS`: a `MENU_ROW` → `dialog`; else an empty located composer with no footer match → `idle`; else `unverified`. it-5 says the menu row decides. Pass 2: `agy-screens.json:389` is `> 1. Yes, run command`; the `working` prompt line does not match `MENU_ROW` (`runner.js:2827`); the footers at `:223` and `:413` are both `esc to cancel`. |
| R9-6 | Closed by R10-1. F8, §8, REQ-4, and the it-2 bullet now describe one behavior. |
| R9-7 | §4 and F8 both loop Ctrl+U up to `CLEAR_MAX_WRITES = 3`. |
| R9-F1 | The REQ-24 trace says the `reasonOf` change ships in it-3 with the callback window. The callback-window paragraph says the same. |
| R9-F2 | The race rules require one attempt per target: the outbox `inflight` set and the notify `creating` map are claimed, on the `claimedElsewhere` pattern, before the resting check. |

## Confirmed findings (>=2/3)

None. No finding was raised by two passes.

## Unconfirmed (1/3, FYI)

### R11-F1 — minor — the one-attempt rule does not name the callback paste

Pass 3 only. The race rules cover an outbox attempt and a notify re-dispatch for the same target. A callback paste is also a detached `deliver()` onto a pane, and the paragraph does not say it consults that same marker. A callback onto a pane that is another row's target can pass the resting gate in the same period. The original R9-F2 pair is specified. Not confirmed.

## Validation artifacts (draft validation aid)

Source is the plan text only. These are not a design.

**Clear route.** An unrelated sender receives 403 and no byte is written. A caller whose `?from=` names an allowed parent is accepted, and the audit row carries that name. The route does not try to prove the caller is that parent.

**Notify restore.** A state-tier job restored in `dispatching` is resolved at once to `dispatch-not-confirmed`, and its state becomes `dispatch-uncertain` in that write. A job restored already in `dispatch-uncertain` is not dispatched and is resolved only at `expiresAt`. A settle that finishes after the outcome is on record does not change the state.

## Assumptions · Open questions · Blockers

Assumptions, copied from the plan:

- 1 h TTL is right for queued prompt rows.
- State-observation completion (armed by a repaint at least 3 s after the confirmed dispatch, completed after 120 s of screen quiet) is an acceptable labeled lower-confidence outcome. A silent tool run longer than 120 s can still read `completed`.
- `submit` stays dropped. Operators press Enter; agents `clear` and re-send.
- `agentInfo().age` is the quiet-time source; `STATE_QUIET_SECS` stays a code constant until a second consumer needs it configurable.
- The pre-typing allowlist is `input-line-busy`, `input-pane-view`, `input-not-ready`, and the dispatch port's `delegation-busy`.
- Vibe's composer can be read positively. If the it-2 fixture cannot, `clear` does not cover Vibe and the plan is amended before merge.
- A swallowed paste plus a later repaint on a CLI with no `confirmSubmit` (antigravity) can report `completed` after 120 s. The label and the verify text are the accepted mitigation.

Open questions, copied from the plan:

- Do gemini, hermes, and openclaw operators want notify on, or should those CLIs stay unsubscribable until a reader exists?
- Should the outbox also cover `POST /api/sessions/:id/input`? The plan's current decision is no.

Blockers: none.

The plan is consumable by `am-feature-impl` only after a human approves this review.

Note: draft requiring expert validation.

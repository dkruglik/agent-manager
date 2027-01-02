# ADR 0002: Delegation lock and target gone

Status: accepted. Decisions taken on 2027-01-01.

## Context

A delegation job stays active until its callback is delivered, and the callback
needs a resting parent. Every active job blocked new delegations to its child,
so a child that had long finished was refused as `delegation-busy` for up to
24 h. A target that was deleted, archived or replaced turned the job `stale`,
a final state without a callback, so the parent waited for an answer that
never came.

## Decisions

1. **A target is free once its job's outcome is `completed` or `failed`**,
   whether or not the callback was delivered. A job with `blocked` or
   `uncertain` keeps blocking its target until the job reaches a final state
   (its callback is delivered, it is cancelled, or it expires), because the
   child may still be busy or showing a question.
2. **A target that is gone releases the lock, whatever the outcome.** The tick
   marks the job `targetGone`. The conversation the job ran in no longer
   exists, so a cleared Claude agent or a replaced agent takes new work, and
   may delegate.
3. **The parent's side of the busy rule is unchanged.** An agent that is owed
   a callback cannot be made the target of a new job. An agent that is the
   target of an active job cannot delegate, even when that job has completed,
   unless the job is marked `targetGone`.
4. **A gone target ends `uncertain` / `target-gone` with a callback, not
   `stale`.** A job that already has an outcome keeps it. A job without one
   gets a last look at its transcript first, so an answer written just before
   the target went away still counts. Nothing is typed into a gone target.
   The callback is attributed from the sender identity stored on the job,
   never from a live lookup.
5. **Only a lost or changed parent ends a job `stale`.** An identity lookup
   that fails for another reason is no verdict; the next tick tries again.

A `/clear` changes a Claude target's identity, so it counts as gone. It does
not change the identity of a Cursor or Vibe target; their job ends
`target-chat-changed`, an `uncertain` outcome that keeps the lock.

## Alternatives rejected

- **Keep the lock until the callback is delivered, for every outcome** (the
  behaviour before). A busy parent then keeps a finished child unusable.
- **Release on any outcome.** `blocked` and `uncertain` do not show that the
  child has stopped, and a new task could be typed into a running turn or into
  an open question.
- **Keep the lock of a gone target until its `target-gone` callback is
  delivered.** There is no conversation left to protect.
- **Keep ending a gone target `stale`.** The parent is never told.

## Consequences

- A second job for a target can run while the first one's callback still
  waits. Each job has its own callback id; the callbacks go to a resting
  parent one at a time, at most one per parent in a tick pass.
- A job whose callback is being delivered is not marked during that delivery.
  If the delivery ends the job, it is never marked; if the job goes back to
  waiting, it is marked on a later tick.
- The last look is one bounded scan of at most 4 MiB: from the saved position
  for a Claude or shared Codex transcript, the last 4 MiB for Cursor and Vibe.
  An answer outside that, or behind a read that stays hung for a second pass, is
  missed and the job ends `uncertain`. A job without a transcript (state tier)
  has no last look.
- A prompt gated job (a spawn's first task, or a fresh Claude pane not yet
  pinned to a transcript) is typed only into an empty prompt. A running pane
  that never shows one keeps the job waiting until its 24 h expiry; the parent
  then receives `uncertain` / `dispatch-not-confirmed`.
- A caller that expected `stale` after its target was deleted now sees
  `uncertain` (`target-gone`) and receives a callback.

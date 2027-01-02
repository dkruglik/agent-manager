// One notify dispatch attempt and what follows a failure (F6): which failures
// may be typed again, the backoff, the attempt cap, and the 24 h resolutions.
// delegations.js owns the tick; this module owns the dispatch-side state moves.
import {classifyDeliveryError} from './delivery-outcome.js';
import {logOnce,codeOf} from './log-once.js';
import {decideState} from './delegation-scan.js';
import {hash} from './delegation-text.js';

export const TERMINAL_STATES=new Set(['delivered','cancelled','expired','stale','notification-uncertain','notification-review','failed']);
export const MAX_DISPATCH_ATTEMPTS=60;
export const CALLBACK_WINDOW_MS=86400000;
export const MATCH_DEADLINE_MS=300000;
const BACKOFF_MS=[5000,15000,60000];
// Pre-write throws of typeAndSubmitSteps, plus the dispatch port's own refusal
// that says nothing was submitted. A new pre-write code needs a decision here.
const PRE_TYPING=new Set(['input-line-busy','input-pane-view','input-not-ready','delegation-busy']);
const UNCONFIRMED=new Set(['dispatch-pending','dispatching','dispatch-uncertain']);

/** True only for a pane runtime, an untyped error and a code known to leave nothing submitted. */
export const retryableBeforeTyping=(runtime,error)=>
  runtime==='tui' && error?.typed!==true && PRE_TYPING.has(error?.code) && classifyDeliveryError(runtime,error)==='pending';

/** The `classify` port's verdict: 'retry' | 'stale' | 'uncertain'. */
export function classifyDispatchError(runtime,error) {
  if(error?.typed!==true && error?.code==='delegation-stale')return 'stale';
  return retryableBeforeTyping(runtime,error) ? 'retry' : 'uncertain';
}

/** Expiry as the tick judges it: a retry never types at or after expiresAt, so a pending job is due at the boundary. */
export const pastExpiry=(d,j)=>j.state==='dispatch-pending' ? d.now()>=j.expiresAt : d.now()>j.expiresAt;
export const stateTier=j=>j.tier==='state';
export const backoffMs=attempt=>BACKOFF_MS[Math.min(Math.max(attempt,1),BACKOFF_MS.length)-1];

/** Open the 24 h callback window of an outcome, once. True when this call opened it. */
export function openCallbackWindow(d,j) {
  if(!j.evidence.outcome || j.evidence.outcomeAt!==undefined)return false;
  const at=d.now();
  j.evidence.outcomeAt=at;j.expiresAt=at+CALLBACK_WINDOW_MS;
  return true;
}
/** Set the outcome once and open its callback window; a second call changes nothing. */
export function setOutcome(d,j,outcome,reason) {
  if(j.evidence.outcome)return;
  Object.assign(j.evidence,{outcome,reason});openCallbackWindow(d,j);
}
function resolveUnconfirmed(d,j) {
  setOutcome(d,j,'uncertain','dispatch-not-confirmed');
  j.state='dispatch-uncertain';delete j.dispatchPayload;delete j.dispatchRetryAt;
  d.save(j);
}

/**
 * The tick's expiry branch. True when the job ended; false when an unconfirmed
 * job just got its outcome and the callback path should run in this pass.
 */
export function expireJob(d,j) {
  if(!j.evidence.outcome && UNCONFIRMED.has(j.state)){resolveUnconfirmed(d,j);return false;}
  // A confirmed job still running at its 24 h expiry keeps its state and gets its callback.
  if(!j.evidence.outcome && j.state==='watching'){setOutcome(d,j,'uncertain','still-running-at-expiry');d.save(j);return false;}
  j.state='expired';if(j.evidence.outcome)j.reason='callback-undelivered';
  d.save(j);return true;
}

/**
 * Match deadline (F2, F3): a confirmed transcript-tier job whose prompt never showed in the
 * transcript, or an unconfirmed job nobody settled, gets an uncertain outcome after 5 minutes.
 * Cursor writes nothing until its turn ends, so it keeps the 24 h rule. Run it after the scan.
 */
export function matchDeadline(d,j) {
  if(j.cli==='cursor' || j.evidence.outcome || j.evidence.matched===true)return;
  if(!stateTier(j) && j.state==='watching' && d.now()-(j.confirmedAt ?? j.createdAt)>=MATCH_DEADLINE_MS){setOutcome(d,j,'uncertain','turn-not-matched');return d.save(j);}
  const held=j.state==='dispatching' && d.creating.get(j.targetId)?.id===j.id;
  if((j.state==='dispatch-uncertain' || (j.state==='dispatching' && !held)) && d.now()-(j.dispatchedAt ?? j.updatedAt)>=MATCH_DEADLINE_MS)resolveUnconfirmed(d,j);
}

/** A dispatching job nobody holds was cut off by a restart: observe it, or resolve it when it has no reader. */
export function resolveRestored(d,j) {
  if(j.state!=='dispatching' || j.evidence.outcome || d.creating.get(j.targetId)?.id===j.id || !stateTier(j))return;
  resolveUnconfirmed(d,j);
}

/** One tick's look at a confirmed state-tier job (F9): arm it, or give it its outcome. */
export async function observeStateTier(d,j) {
  if(j.state!=='watching' || j.evidence.outcome){matchDeadline(d,j);return;} // an unconfirmed state-tier job gets the 5-minute rule (F2)
  const state=await d.state(j.targetId),seen=(await d.observe(j.targetId)) || {};
  if(TERMINAL_STATES.has(j.state) || j.evidence.outcome)return; // a cancel or expiry that landed during the awaits wins
  const r=decideState(j.evidence.stateObs,{...seen,state,now:d.now()});
  if(r.stale){ // the session is unknown to the state port: the identities say what happened (F5)
    const side=d.lostSide(j);
    if(side==='parent'){j.state='stale';d.save(j);}else if(side==='target')await targetGone(d,j);
    return;
  }
  if(r.armedAt!==undefined)j.evidence.stateObs={...j.evidence.stateObs,armedAt:r.armedAt};
  if(r.outcome)setOutcome(d,j,r.outcome,r.reason);
  if(r.armedAt!==undefined || r.outcome)d.save(j);
}

// The transcript of these states may hold an answer written just before the target went.
export const SCANNABLE=new Set(['watching','dispatching','dispatch-uncertain']);

/**
 * One more look at the transcript before AM decides without it. False when the job ended meanwhile, or while a hung
 * read is pending: it is awaited in one more pass, then decided without.
 */
export async function lastLook(d,j) {
  if(j.cursor?.chat && !j.cursor.file){ // pinned by id: the file may be there by now
    try {j.cursor.file=await d.bounded(()=>d.locate(j.cli,j.cursor.chat)) || null;}
    catch(e) {logOnce('delegation-locate:'+j.id+':'+codeOf(e),e,{scope:'delegations',id:j.id});}
    if(TERMINAL_STATES.has(j.state))return false;
  }
  if(j.cursor?.file || j.vibe?.session){
    const waited=d.scanPending.has(j.id);
    if(!await d.scanBounded(j) && !waited)return false;
  }
  return !TERMINAL_STATES.has(j.state);
}

/**
 * F5: the target's identity is gone and the parent's holds. Records it, which releases the lock (F4), and gives a job
 * without an outcome one after a last look at its transcript. False while that read is pending or when the job ended.
 */
export async function targetGone(d,j) {
  if(j.targetGone)return true;
  if(!j.evidence.outcome && SCANNABLE.has(j.state) && !await lastLook(d,j))return false;
  setOutcome(d,j,'uncertain','target-gone');
  if(j.state==='dispatch-pending' || j.state==='dispatching'){j.state='watching';delete j.reason;}
  delete j.dispatchPayload;delete j.dispatchRetryAt;
  j.targetGone=true;d.save(j);return true;
}

// A late settle is a fact in the record, not a success and not a state move.
function late(d,j,error) {
  // Only a known pre-typing refusal proves nothing was typed; anything else may have been.
  if(error && error.typed!==true && PRE_TYPING.has(error.code))j.evidence.lateSettle=true;else j.evidence.lateTyped=true;
  d.save(j);
}

/** One attempt, the first included: save `dispatching` before the PTY effect, then settle. */
export async function attemptDispatch(d,j,payload) {
  d.assertWritable();
  const before={state:j.state,dispatchPayload:j.dispatchPayload,dispatchRetryAt:j.dispatchRetryAt,dispatchAttempt:j.dispatchAttempt,reason:j.reason};
  j.state='dispatching';j.dispatchedAt=d.now();j.dispatchAttempt=(j.dispatchAttempt||0)+1;delete j.dispatchRetryAt;delete j.reason;
  try {d.save(j);} catch(e) {Object.assign(j,before);throw e;}
  let failure=null;
  try {await d.dispatch(j,payload);} catch(error) {failure=error||new Error('dispatch failed');}
  if(TERMINAL_STATES.has(j.state) || j.evidence.outcome)return late(d,j,failure);
  if(!failure){
    j.state='watching';j.confirmedAt=d.now();
    if(stateTier(j))j.evidence.stateObs={...j.evidence.stateObs,confirmedAt:d.now()};
    return d.save(j);
  }
  let verdict='uncertain';
  try {verdict=d.classify ? d.classify(j,failure) : 'uncertain';} catch(e) {logOnce('delegation-classify:'+j.id+':'+codeOf(e),e,{scope:'delegations',id:j.id});}
  j.reason=failure?.code || 'dispatch-uncertain';
  // `stale` is answered when either identity changed: both are looked at again, and a change that did not last is retried.
  let lost=null;
  if(verdict==='stale'){
    try {lost=d.lostSide(j);} catch(e) {logOnce('delegation-identity:'+j.id+':'+codeOf(e),e,{scope:'delegations',id:j.id});}
    if(!lost)verdict='retry';
  }
  if(lost==='target'){if(!await targetGone(d,j))d.save(j);return;}
  if(lost==='parent')j.state='stale';
  else if(verdict==='retry' && j.dispatchAttempt<MAX_DISPATCH_ATTEMPTS){
    j.state='dispatch-pending';j.dispatchPayload=payload;j.dispatchRetryAt=d.now()+backoffMs(j.dispatchAttempt);
  } else {
    j.state='dispatch-uncertain';if(verdict==='retry')j.reason='attempts-exhausted';
  }
  d.save(j);
}

// Detached attempts must not hold the tick, yet a quick one is observed in the
// same pass: wait one macrotask, no longer.
export async function detach(d,run) {
  const p=run.catch(()=>{}).finally(()=>d.inflight.delete(p));
  d.inflight.add(p);
  await Promise.race([p,new Promise(r=>setImmediate(r))]);
}

/** A Claude pin made by `sessionUuid` before its transcript exists: a pane that may still show a login or update dialog. */
export const latePin=p=>p.cli==='claude' && !!p.cursor?.chat && !p.cursor.file;
// A spawned job and a late-pinned one (`promptGated`) are typed only into a pane that positively shows an empty
// prompt (F7), never one that is merely quiet.
const promptMissing=(d,j)=>!!(j.spawned || j.promptGated) && d.promptReady?.(j.targetId)!==true;

/**
 * A target that could not be started, logged once per key with its cause. The message is a launch error, as the
 * `[launch]` line of a plain spawn prints it: a start types no prompt.
 */
export function logStartFailure(key,e,ctx) {
  if(logOnce(key,e,ctx))console.warn(oneLine(`[delegations] could not start ${ctx.targetId}: ${e?.message}`));
}
// A session name or a message with a line break must not write log lines of its own.
const oneLine=text=>text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,' ');

// Why a queued job waits now: what an earlier attempt left is replaced. A change is written at once.
function waitsFor(d,j,reason) {
  if(j.state!=='dispatch-pending' || j.reason===reason)return;
  j.reason=reason;d.save(j);
}

// A stopped gated target is started and typed into on a later pass. Each start counts as a dispatch attempt with
// its backoff, so a pane that exits at once is not started on every tick.
async function startGated(d,j) {
  if((j.dispatchAttempt||0)>=MAX_DISPATCH_ATTEMPTS)return resolveUnconfirmed(d,j);
  d.assertWritable();
  j.dispatchAttempt=(j.dispatchAttempt||0)+1;j.dispatchRetryAt=d.now()+backoffMs(j.dispatchAttempt);d.save(j);
  try {await d.ensureRunning(j.targetId);}
  catch(e) {
    logStartFailure('delegation-start:'+j.id+':'+codeOf(e),e,{scope:'delegations',id:j.id,targetId:j.targetId});
    waitsFor(d,j,'launch-failed');return;
  }
  waitsFor(d,j,'input-not-ready');
}

/** The tick's re-dispatch of a `dispatch-pending` job. Never types after expiry or when the target is not resting. */
export async function redispatch(d,j) {
  if(d.now()>=j.expiresAt)return;
  const state=await d.state(j.targetId);
  if(!['waiting','idle','stopped','unloaded'].includes(state)){
    if(state==='input-required' || state==='needs-input')waitsFor(d,j,'input-required');
    else if(state==='working')waitsFor(d,j,'delegation-busy');
    return;
  }
  if(d.now()<(j.dispatchRetryAt||0))return; // the backoff holds the typing, not the reason above
  if(j.state!=='dispatch-pending' || d.now()>=j.expiresAt || d.creating.has(j.targetId) || d.attemptingElsewhere(j.targetId) || !d.valid(j))return;
  if(promptMissing(d,j)){ // without both ports nothing can show the prompt: the job waits for its expiry
    if((state==='stopped' || state==='unloaded') && d.promptReady && d.ensureRunning)await startGated(d,j);
    else waitsFor(d,j,'input-not-ready');
    return;
  }
  d.assertWritable();
  const payload=j.dispatchPayload;
  if(typeof payload!=='string')return;
  d.creating.set(j.targetId,{id:j.id,parentId:j.parentId,targetId:j.targetId});
  await detach(d,(async()=>{
    try {
      if(!await repin(d,j,payload))return;
      if(promptMissing(d,j)){j.reason='input-not-ready';d.save(j);} // the re-pin turned out late: remembered for the next pass and a restart
      else await attemptDispatch(d,j,payload);
    }
    catch(e) {
      logOnce('delegation-redispatch:'+j.id+':'+codeOf(e),e,{scope:'delegations',id:j.id});
      // Back off instead of re-running prepare on every tick; best effort, the next tick retries it anyway.
      try {if(j.state==='dispatch-pending'){j.dispatchRetryAt=d.now()+backoffMs(j.dispatchAttempt||1);d.save(j);}} catch(e2) {logOnce('delegation-redispatch-save:'+j.id+':'+codeOf(e2),e2,{scope:'delegations',id:j.id});}
    }
    finally {d.creating.delete(j.targetId);}
  })());
}

const DECISION_CODES=new Set(['delegation-stale','delegation-unsupported','delegation-trace']);
const isDecision=e=>e?.statusCode===409 || e?.status===409 || DECISION_CODES.has(e?.code) || String(e?.code||'').startsWith('codex-');
// A failed re-pin typed nothing. A decision error ends the job; anything else (timeout, fs, socket) keeps the
// prompt and retries after a backoff, up to the attempt cap.
function repinFailed(d,j,e) {
  j.reason=e?.code || 'prepare-failed';
  if(isDecision(e)){
    if(e?.code==='delegation-stale')d.save(j); // both identities still hold (the caller checked): keep the prompt for the next pass
    else resolveUnconfirmed(d,j); // no pin to scan: tell the parent it was not confirmed
    return false;
  }
  j.dispatchAttempt=(j.dispatchAttempt||0)+1;
  if(j.dispatchAttempt>=MAX_DISPATCH_ATTEMPTS)resolveUnconfirmed(d,j);
  else{j.dispatchRetryAt=d.now()+backoffMs(j.dispatchAttempt);d.save(j);}
  return false;
}

// Every re-dispatch pins the target again (REQ-14): the pane may have been cleared or the
// transcript rotated while the job waited. True when the job may be typed now.
async function repin(d,j,payload) {
  let r;
  try {r=await d.prepare(j.parentId,j.targetId,payload);}
  catch(e) {
    if(j.state!=='dispatch-pending' || d.now()>=j.expiresAt || !d.valid(j))return false; // a cancel, stale or expiry that landed during the await wins
    if(!isDecision(e))logOnce('delegation-repin:'+j.id+':'+codeOf(e),e,{scope:'delegations',id:j.id});
    return repinFailed(d,j,e);
  }
  if(j.state!=='dispatch-pending' || d.now()>=j.expiresAt || !d.valid(j))return false;
  if(r?.busy){j.reason='delegation-busy';j.dispatchRetryAt=d.now()+backoffMs(1);d.save(j);return false;} // still working: no attempt is counted
  j.expectedHash=hash(r.expectedText.trim());j.cursor=r.cursor;
  if(r.cli)j.cli=r.cli;
  if(latePin({cli:j.cli,cursor:j.cursor}))j.promptGated=true;else delete j.promptGated;
  if(r.vibe)j.vibe=r.vibe;else delete j.vibe;
  if(r.senderName!==undefined)j.senderName=r.senderName;
  if(r.tier==='state')j.tier='state';else delete j.tier;
  d.assertWritable();
  return true;
}

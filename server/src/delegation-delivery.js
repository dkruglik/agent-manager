// How a finished delegation's callback reaches its parent, recorded apart from
// the delegation's outcome (docs/agent-delegation-workflow.md). Pure record
// keeping plus the callback receipt files; the state machine stays in delegations.js.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ApiError} from './api-errors.js';
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
const fail = (code, message) => new ApiError(409, code, message);

/**
 * @typedef {'pending'|'delivered'|'uncertain'|'not-delivered'} DeliveryState
 * @typedef {{state: DeliveryState, reason: string|null, attempts: number, lastAttemptAt: number|null}} Delivery
 */
// Job states that end a delegation without a callback (no delivery follows).
const ENDED = new Set(['cancelled','expired','stale','failed']);
// What a journal written before `delivery` existed says about its callback.
const DERIVED = {'delivered':'delivered','notification-uncertain':'uncertain','notification-review':'uncertain','ready':'pending'};

/** The job's delivery record, derived from `state`/`reason` for an older journal. @returns {Delivery} */
export function deliveryOf(j) {
  const stored = j.delivery ? {...j.delivery} : {state:DERIVED[j.state] || 'pending', reason:DERIVED[j.state] && j.state!=='delivered' ? j.reason || null : null, attempts:0, lastAttemptAt:null};
  // An outcome AM resolved itself that nobody took within its callback window keeps that reason.
  const undelivered = j.state==='expired' && j.evidence?.outcome && j.reason==='callback-undelivered';
  if (ENDED.has(j.state) && stored.state!=='delivered') return {...stored, state:'not-delivered', reason:undelivered ? j.reason : j.state};
  return stored;
}
/** Record the start of one callback attempt. */
export const startAttempt = (j, now) => {const d=deliveryOf(j);j.delivery={...d, state:'pending', reason:null, attempts:d.attempts+1, lastAttemptAt:now};};
/** Record how the attempt ended: the job state tick() chose, and the error code if any. */
export const endAttempt = (j, reason=null) => {
  const state=j.state==='delivered' ? 'delivered' : DERIVED[j.state] || 'pending';
  j.delivery={...deliveryOf(j), state, reason:state==='delivered' ? null : reason};
};
/**
 * Append `event` to the job's audit ring (100 entries). Only a changed state, outcome or
 * reason is a new event; a changed attempts count updates the last event in place, and a
 * retry's `notifying` after a failed `ready` is not an event of its own.
 */
export function appendAudit(j, event) {
  const last=j.audit?.at(-1);
  if (last && event.state==='notifying' && last.state==='ready') return;
  if (last && ['state','outcome','reason'].every(k=>last[k]===event[k])) {
    if (last.attempts!==event.attempts) j.audit[j.audit.length-1]={...last, attempts:event.attempts, at:event.at};
    return;
  }
  j.audit=[...(j.audit || []), event].slice(-100);
}
/**
 * The reason a caller sees: the delivery's, once the result is known and the
 * callback did not land; otherwise the outcome's (or the dispatch's).
 */
export function reasonOf(j) {
  const d=deliveryOf(j);
  if (j.evidence?.outcome && d.reason && d.state!=='delivered') return d.reason;
  return j.evidence?.reason || j.reason || null;
}

/** How the outcome was established: 'transcript' (exact harness records) or 'state-observation' (inferred from the pane). */
export const confidenceOf=j=>j.evidence?.confidence || (j.tier==='state' ? 'state-observation' : 'transcript');
/** Stamp `evidence.confidence` on every outcome, whoever set it. */
export const stampConfidence=j=>{if(j.evidence?.outcome && !j.evidence.confidence)j.evidence.confidence=confidenceOf(j);};
const NEVER_STARTED='No activity seen after the dispatch: the child may have ignored it or finished instantly; verify.';
const NOT_MATCHED="AM did not see the delegated prompt in the child's transcript within 5 minutes: the child may not have received it, or the transcript could not be read; read the child before relying on this.";
/** The lead line of a callback whose outcome AM inferred from the terminal; empty for an exact transcript outcome. */
export function confidenceNote(j) {
  if(j.evidence.reason==='turn-not-matched')return NOT_MATCHED+'\n';
  if(confidenceOf(j)!=='state-observation')return '';
  if(j.evidence.outcome==='completed')return 'AM inferred completion from terminal quiet; verify before relying on it.\n';
  if(j.evidence.reason==='target-never-started')return 'AM inferred this outcome from the terminal, not from a transcript. '+NEVER_STARTED+'\n';
  return 'AM inferred this outcome from the terminal, not from a transcript; verify before relying on it.\n';
}

// A pane parent has no native receipt channel. The `sending` receipt is created
// exclusively (link-commit) before the paste, whatever the parent CLI, and a retry
// of `sending`/`submitted` never pastes again. A throw before any byte is typed
// deletes the receipt so the next tick can try; once the paste is accepted the
// receipt is never deleted.
const notifyPath = (dir, id) => path.join(dir, 'notify', id + '.json');
export function readNotifyReceipt(dir, id) {
  if(!uuid(id))return {status:'sending'};
  let fd;
  try {
    fd=fs.openSync(notifyPath(dir,id),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    const s=fs.fstatSync(fd);
    if(!s.isFile() || s.size>8192)return {status:'sending'};
    return JSON.parse(fs.readFileSync(fd,'utf8'));
  } catch(e){if(e.code==='ENOENT')return null;return {status:'sending'};}
  finally {if(fd!==undefined)fs.closeSync(fd);}
}
export function writeNotifyReceipt(dir, id, record) {
  if(!uuid(id))throw fail('delegation-notify-uncertain','Callback id is not durable.');
  const folder=path.join(dir,'notify');
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const dest=notifyPath(dir,id),tmp=dest+'.'+randomUUID()+'.tmp';
  let fd;
  try {
    fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(record));fs.fsyncSync(fd);fs.closeSync(fd);fd=null;
    fs.renameSync(tmp,dest);fd=fs.openSync(folder,'r');fs.fsyncSync(fd);
  } finally {if(fd!==null && fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp);}catch{}}
}
/**
 * Create the receipt only if none exists: write a temporary file, then link() it to
 * the final name, so a second creator (another instance on the same DATA_DIR, a racing
 * tick) gets EEXIST and the file never appears half written. Any other link error
 * falls back to an exclusive open of the final name. Synchronous on purpose: no
 * await sits between the existence check and the commit. @returns {boolean} true when this caller created it
 */
export function createExclusive(dir, id, record) {
  if(!uuid(id))throw fail('delegation-notify-uncertain','Callback id is not durable.');
  const folder=path.join(dir,'notify');
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const dest=notifyPath(dir,id),tmp=dest+'.'+randomUUID()+'.tmp',body=JSON.stringify(record);
  let fd=null,created=false;
  try {
    fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,body);fs.fsyncSync(fd);fs.closeSync(fd);fd=null;
    try {fs.linkSync(tmp,dest);created=true;}
    catch(e) {
      if(e.code==='EEXIST')return false;
      try {fd=fs.openSync(dest,'wx',0o600);created=true;fs.writeFileSync(fd,body);fs.fsyncSync(fd);fs.closeSync(fd);fd=null;}
      catch(e2) {if(e2.code==='EEXIST')return false;throw e2;}
    }
    fd=fs.openSync(folder,'r');fs.fsyncSync(fd);
    return created;
  } catch(e) {
    // Created but not durable, and nothing was pasted yet: leave no receipt that would read as uncertain.
    if(created){if(fd!==null){try{fs.closeSync(fd);}catch{}fd=null;}try{fs.unlinkSync(dest);}catch{}}
    throw e;
  } finally {if(fd!==null)try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(tmp);}catch{}}
}
export function clearNotifyReceipt(dir, id) {
  if(!uuid(id))return;
  try{fs.unlinkSync(notifyPath(dir,id));}catch{}
}
export async function notifyOnce(dir, callbackId, send, write=writeNotifyReceipt) {
  if(!createExclusive(dir,callbackId,{status:'sending'})) {
    const existing=readNotifyReceipt(dir,callbackId);
    if(existing?.status==='accepted')return {ok:true,repeated:true};
    throw fail('delegation-notify-uncertain','The callback may already have been typed; it was not pasted again.');
  }
  let result;
  try {result=await send();}
  catch(error) {
    if(error?.typed===true){
      try {write(dir,callbackId,{status:'submitted'});}catch{} // the `sending` receipt already reads uncertain
      error.code='delegation-notify-uncertain';
      throw error;
    }
    clearNotifyReceipt(dir,callbackId);
    throw error;
  }
  // Pasted. A failed `accepted` write leaves the `sending` receipt, so the callback stays uncertain.
  try {write(dir,callbackId,{status:'accepted'});}
  catch {throw fail('delegation-notify-uncertain','The callback was typed but its receipt could not be updated; it will not be pasted again.');}
  return result ?? {ok:true};
}
export const notifyClaudeOnce=notifyOnce;

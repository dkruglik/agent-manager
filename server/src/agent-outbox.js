// Durable outbox for agent prompts that carry a requestId (plan it-3-outbox, F1-F4, F10).
// A row is journaled `sending` before the first byte is typed; only `attempt` ever writes `sending`.
// Ports: {dir, identity, state, deliver, assertWritable, now, claimedElsewhere, targetBusy}.
import path from 'node:path';
import {ApiError} from './api-errors.js';
import {hash} from './delegation-text.js';
import {retryableBeforeTyping,backoffMs} from './delegation-dispatch.js';
import {uuid,TERMINAL,loadRows,writeRow,removeRowFile,commitRow} from './agent-outbox-store.js';
import {logOnce,codeOf} from './log-once.js';
import {withTimeout,STATE_TIMEOUT_MS} from './port-timeout.js';
import {tickOutbox} from './agent-outbox-tick.js';
export {SENDING_DEADLINE_MS} from './agent-outbox-tick.js';

export const TTL_MS=3600000;
export const MAX_ATTEMPTS=60;
export const MAX_ACTIVE=100;
export const MAX_ROWS=10000;
const fail=(code,message)=>new ApiError(409,code,message);
const lockAbort=e=>e?.code==='locked' && e?.statusCode===403;
const strip=v=>{try{const {sessionUuid,...rest}=JSON.parse(v);return JSON.stringify(rest);}catch{return v;}};
// A Cursor chat id or Vibe session id changing is the same pane moving on (/clear), not another target.
const same=(cli,a,b)=>(cli==='cursor' || cli==='vibe') ? strip(a)===strip(b) : a===b;

export class AgentOutbox {
  constructor({dir,identity,state,deliver,assertWritable,now=Date.now,claimedElsewhere=()=>false,targetBusy=()=>false,portTimeoutMs=STATE_TIMEOUT_MS}) {
    state=withTimeout(state,portTimeoutMs); // a hung state call skips its row, never the tick
    Object.assign(this,{dir,identity,state,deliver,assertWritable,now,claimedElsewhere,targetBusy});
    this.busy=false;this.inflight=new Set();this.attemptingTargets=new Map(); // target id -> ids of the rows with a live attempt
    this.quarantined=new Set(); // ids of journal files skipped for a bad field: they may already have been typed, so the id stays taken
    this.rows=loadRows(dir,this.quarantined);
    // A crash mid-attempt reads as "may have been typed": submitted, before any tick can run.
    for(const row of this.rows.values())if(row.state==='sending'){row.state='submitted';row.reason='restart';row.endedAt=this.now();this.save(row);}
  }
  save(row) {writeRow(this.dir,row);}
  commit(row,mutate) {commitRow(r=>this.save(r),row,mutate);}
  log(key,e,row) {logOnce(key+':'+row.id+':'+codeOf(e),e,{scope:'outbox',id:row.id,targetId:row.targetId});}
  view(row) {return {id:row.id,state:row.state,reason:row.reason ?? null,attempts:row.attempts,lastAttemptAt:row.lastAttemptAt ?? null,expiresAt:row.expiresAt};}
  delivery(row) {const v=this.view(row);return v.reason ? {state:v.state,reason:v.reason} : {state:v.state};}
  /** The id namespace check the delegation store consults: a row that still exists holds its id. */
  claims(id) {return this.rows.has(id) || this.quarantined.has(id);}
  attempting(targetId) {return (this.attemptingTargets.get(targetId)?.size ?? 0)>0;}
  mark(row) {const set=this.attemptingTargets.get(row.targetId) ?? new Set();set.add(row.id);this.attemptingTargets.set(row.targetId,set);}
  /** Releases only this row's claim: another live attempt on the same target keeps it held. */
  unmark(row) {
    const set=this.attemptingTargets.get(row.targetId);if(!set)return;
    set.delete(row.id);if(!set.size)this.attemptingTargets.delete(row.targetId);
  }
  blockedOnBusyLine(parentId,targetId) {
    return [...this.rows.values()].some(r=>r.parentId===parentId && r.targetId===targetId && (r.state==='pending' || r.state==='sending') && r.reason==='input-line-busy');
  }
  valid(row) {
    try {return same(row.parentCli,this.identity(row.parentId),row.parentIdentity) && same(row.targetCli,this.identity(row.targetId),row.targetIdentity);}
    catch(e){if(['codex-sender-stale','codex-sender-archived','codex-unmapped','codex-binding-stale'].includes(e?.code))return false;throw e;}
  }
  /** `answered`: saved before any 200 that carries the row is sent. */
  answer(row) {if(!row.answered){row.answered=true;this.save(row);}return this.delivery(row);}
  get(id,parentId) {
    if(!uuid(id))throw new ApiError(400,'invalid-input','requestId must be a UUID.');
    const row=this.rows.get(id);
    if(!row || row.parentId!==parentId)throw new ApiError(404,'not-found','Outbox row not found.');
    return this.view(row);
  }
  cancel(id,parentId) {
    this.get(id,parentId);this.assertWritable();const row=this.rows.get(id);
    if(row.state==='sending')throw fail('outbox-busy','An attempt is in flight; retry cancellation after it settles.');
    if(row.state==='pending'){
      this.commit(row,r=>{r.state='cancelled';r.reason='cancelled';r.endedAt=this.now();delete r.nextAttemptAt;}); // a failed save rolls back: memory matches the journal
    }
    return this.view(row);
  }
  /** Journal, then try once in the request. Throws only what today's route throws (409 untyped failure, lock abort). */
  async send(parentId,targetId,{requestId,text,parentCli,targetCli,signal=null}) {
    if(!uuid(requestId) || typeof text!=='string' || !text.trim() || text.length>40000)throw new ApiError(400,'invalid-input','A UUID requestId and text of at most 40000 characters are required.');
    this.assertWritable();
    if(this.quarantined.has(requestId))throw fail('delegation-conflict','This requestId belongs to an unreadable journal row.');
    const key=hash(JSON.stringify([parentId,targetId,text])),existing=this.rows.get(requestId);
    if(existing){
      if(existing.key!==key)throw fail('delegation-conflict','This requestId belongs to different work.');
      return {delivery:this.answer(existing),started:false};
    }
    // The row is written in this same synchronous step, so it is the in-flight claim the delegation store sees.
    if(this.claimedElsewhere(requestId))throw fail('delegation-conflict','This requestId belongs to a delegation.');
    const active=[...this.rows.values()].filter(r=>!TERMINAL.has(r.state)).length;
    if(this.rows.size>=MAX_ROWS || active>=MAX_ACTIVE)throw fail('outbox-limit','Too many outstanding queued prompts.');
    const at=this.now();
    // Another live attempt on this target (outbox or notify re-dispatch): queue instead of typing over it.
    const held=this.attempting(targetId) || this.targetBusy(targetId);
    const row={version:1,id:requestId,key,parentId,targetId,parentIdentity:this.identity(parentId),targetIdentity:this.identity(targetId),parentCli,targetCli,text,
      state:held ? 'pending' : 'sending',reason:held ? 'delegation-busy' : null,attempts:held ? 0 : 1,lastAttemptAt:held ? null : at,createdAt:at,expiresAt:at+TTL_MS,answered:false};
    if(held)row.nextAttemptAt=at+backoffMs(1);
    this.save(row);this.rows.set(row.id,row);
    if(held)return {delivery:this.answer(row),started:false};
    const {started,error}=await this.attempt(row,{signal});
    if(error)throw error;
    return {delivery:this.answer(row),started};
  }
  /** One attempt. The row is `sending`; this is the only code that settles it, and it never throws. */
  async attempt(row,{signal=null}={}) {
    this.mark(row);
    let committed=false;
    try {
      let failure=null,started=false;
      try {started=await this.deliver(row,{signal,onCommitted:()=>{committed=true;}});} catch(e) {failure=e || new Error('delivery failed');}
      return this.settle(row,failure,committed,started);
    } finally {
      try {if(row.state==='sending')this.finish(row,'submitted','attempt-failed');} // a settle that could not save is retried here
      catch(e) {this.log('outbox-finish',e,row);} // the row stays sending in memory and on disk; the tick's deadline ends it
      this.unmark(row);
    }
  }
  finish(row,state,reason) {
    this.commit(row,r=>{r.state=state;r.reason=reason;r.endedAt=this.now();delete r.nextAttemptAt;});
  }
  settle(row,failure,committed,started) {
    if(row.state!=='sending'){console.warn(`[outbox] late-settle ${row.id} (row is ${row.state})`);return {started:false};}
    try {
      if(!failure || committed){this.finish(row,'delivered',null);return {started:!!started};}
      if(failure.typed===true){this.finish(row,'submitted',failure.code || 'input-not-submitted');return {started:false};}
      if(lockAbort(failure)){this.finish(row,'cancelled','space-locked');return {started:false,error:failure};}
      if(retryableBeforeTyping('tui',failure)) {
        if(row.attempts>=MAX_ATTEMPTS)this.finish(row,'expired','attempts-exhausted');
        else this.commit(row,r=>{r.state='pending';r.reason=failure.code;r.nextAttemptAt=this.now()+backoffMs(r.attempts);});
        return {started:false};
      }
      if(!row.answered){removeRowFile(this.dir,row.id);this.rows.delete(row.id);row.state='removed';return {started:false,error:failure};}
      this.log('outbox-failed',failure,row);
      this.finish(row,'failed',typeof failure.code==='string' ? failure.code : 'error');
      return {started:false,error:failure};
    } catch(e) {
      this.log('outbox-settle',e,row);
      try {this.finish(row,'submitted','attempt-failed');} catch(e2) {this.log('outbox-finish',e2,row);} // still sending, as the journal says
      return {started:false};
    }
  }
  tick() {return tickOutbox(this);}
  /** Resolves when every detached attempt has settled (tests, shutdown). */
  async settled() {while(this.inflight.size)await Promise.all([...this.inflight]);}
  start() {const t=setInterval(()=>this.tick().catch(e=>logOnce('outbox-interval:'+codeOf(e),e,{scope:'outbox'})),5000);t.unref();return ()=>clearInterval(t);}
}

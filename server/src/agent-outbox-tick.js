// The outbox tick (F2, F10): expiry, stale marking, the sending deadline, the prune and due retries.
// It awaits only the target's state check (`o.state`); a due attempt starts detached and is tracked in `o.inflight`.
import {backoffMs} from './delegation-dispatch.js';
import {TERMINAL,removeRowFile,commitRow} from './agent-outbox-store.js';
import {logOnce,codeOf,expectedCode,noteWritable} from './log-once.js';

export const SENDING_DEADLINE_MS=300000;
export const RETENTION_MS=86400000;
const RESTING=['waiting','idle','stopped','unloaded'];

/** Ends a row. A failed save rolls the row back and throws: it stays what the journal says, and the next tick judges it again (expiry, identity and the deadline do not go away). */
function end(o,row,state,reason) {
  commitRow(r=>o.save(r),row,r=>{r.state=state;r.reason=reason;r.endedAt=o.now();delete r.nextAttemptAt;});
}

/** A `sending` row older than the deadline belongs to a hung attempt: submitted, and its target is freed. */
function ageOut(o,row) {
  end(o,row,'submitted','attempt-timeout');
  o.unmark(row);
}

function prune(o) {
  for(const row of [...o.rows.values()]) {
    if(!TERMINAL.has(row.state) || o.now()<(row.endedAt ?? row.createdAt)+RETENTION_MS)continue;
    try{removeRowFile(o.dir,row.id);o.rows.delete(row.id);}catch{/* retried next tick */}
  }
}

async function due(o,row) {
  if(o.now()>=row.expiresAt)return end(o,row,'expired','ttl');
  if(!o.valid(row))return end(o,row,'stale','identity-changed');
  if(o.now()<(row.nextAttemptAt||0) || o.targetBusy(row.targetId) || o.attempting(row.targetId))return;
  const state=await o.state(row.targetId);
  // Everything below reads the row again: a cancel, expiry or stale mark that landed during the await wins.
  if(row.state!=='pending' || o.rows.get(row.id)!==row)return;
  if(o.now()>=row.expiresAt || o.targetBusy(row.targetId) || o.attempting(row.targetId))return;
  o.assertWritable();
  if(!o.valid(row))return end(o,row,'stale','identity-changed');
  if(state==='unknown')return end(o,row,'stale','target-gone');
  if(!RESTING.includes(state))return;
  const before={state:row.state,attempts:row.attempts,lastAttemptAt:row.lastAttemptAt,nextAttemptAt:row.nextAttemptAt};
  row.state='sending';row.attempts+=1;row.lastAttemptAt=o.now();delete row.nextAttemptAt;
  try{o.save(row)}catch(e){Object.assign(row,before);throw e;}
  const run=o.attempt(row).catch(e=>logOnce('outbox-attempt:'+row.id+':'+codeOf(e),e,{scope:'outbox',id:row.id,targetId:row.targetId})).finally(()=>o.inflight.delete(run));
  o.inflight.add(run);
}

export async function tickOutbox(o) {
  if(o.busy)return;o.busy=true;
  try {
    if(!noteWritable(o,()=>o.assertWritable(),'outbox'))return;
    prune(o);
    for(const row of [...o.rows.values()]) {
      if(TERMINAL.has(row.state) || o.rows.get(row.id)!==row)continue;
      try {
        if(row.state==='sending'){if(o.now()-row.lastAttemptAt>=SENDING_DEADLINE_MS)ageOut(o,row);continue;}
        await due(o,row);
      } catch(e) {
        // Fail closed: the next tick looks again. A lock or a moved Codex identity is expected; anything else is logged once per row and code.
        if(!expectedCode(e))logOnce('outbox-tick:'+row.id+':'+codeOf(e),e,{scope:'outbox',id:row.id,targetId:row.targetId});
      }
    }
  } finally {o.busy=false;}
}

export {backoffMs};

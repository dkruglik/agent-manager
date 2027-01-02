// May this agent archive that one (F10, REQ-10)? A decision only: the route stops and archives.
import {TERMINAL_STATES} from './delegation-dispatch.js';
import {TERMINAL} from './agent-outbox-store.js';

// `idle` is a shell at its prompt, `unloaded` a shared Codex task that is not loaded. Anything else may be work.
const RESTING=new Set(['waiting','idle','stopped','unloaded']);

/** Parent or target of a job that is not over, a create in flight included: a callback may be owed either way. */
export const inDelegation=(id,jobs,creating)=>
  [...jobs].some(j=>!TERMINAL_STATES.has(j.state) && (j.parentId===id || j.targetId===id)) || [...creating].some(r=>r.parentId===id || r.targetId===id);
/** Sender or target of a queued prompt that is not finished. */
export const inOutbox=(id,rows)=>[...rows].some(r=>!TERMINAL.has(r.state) && (r.parentId===id || r.targetId===id));

const refuse=(status,code,message)=>({ok:false,status,code,message});

/**
 * `{ok:true, stop}` or `{ok:false, status, code, message}`. The order matters: ownership comes first and nothing else
 * about a foreign agent is read or told; the operator's pin comes before what waiting could change; `state` is the
 * only await, and every check of work in progress runs after it, so the caller must stop and archive with no await of
 * its own. A port that throws rejects.
 */
export async function mayArchive({callerId,targetId},{getSession,groupOf,shared,state,inputInFlight,jobs,creating,outboxRows}) {
  const s=getSession(targetId);
  if(!s)return refuse(404,'not-found','Agent not found.');
  if(!callerId || s.spawnedBy!==callerId)return refuse(409,'not-spawned-by-caller','Only the agent that created this one can archive it.');
  const pinned=record=>!!(record.pinnedAt || groupOf(record.id)?.pinnedAt);
  const pin=()=>refuse(409,'agent-pinned','The operator pinned this agent or its group.');
  if(pinned(s))return pin();
  const now=await state(s.id);
  // Read again: the operator may have pinned or removed it during the await.
  const fresh=getSession(targetId);
  if(!fresh)return refuse(404,'not-found','Agent not found.');
  if(pinned(fresh))return pin();
  if(!RESTING.has(now) || inputInFlight(s.id)!==false)return refuse(409,'agent-busy','The agent is working, waiting for an answer or receiving input.');
  const held=jobs(),starting=creating();
  if(!held || !starting)return refuse(503,'delegation-unavailable','Delegation journal unavailable.');
  const rows=outboxRows();
  if(!rows)return refuse(503,'outbox-unavailable','Queued-prompt journal unavailable.');
  if(inDelegation(s.id,held,starting) || inOutbox(s.id,rows))return refuse(409,'delegation-active','The agent still takes part in a delegation or a queued prompt.');
  return {ok:true,stop:!shared(fresh)}; // stop() refuses a shared Codex task
}

// The `prepare` and `notify` ports of Delegations, built from injected pieces so the
// three capability gates (REQ-16, REQ-17) can be tested without booting index.js.
import path from 'node:path';
import {ApiError} from './api-errors.js';
import {isRemote} from './config.js';
import {delegationSupported,needsTrace,targetTier} from './delegation-capabilities.js';
import {delegationResultText} from './delegations.js';
import {notifyOnce} from './delegation-delivery.js';

const BYTES=/[\x00-\x1f\x7f\[\]]/g;
const IDLE=['waiting','idle','stopped','unloaded'];
const CONTROL=/[\x00-\x1f\x7f-\x9f\[\]]/g;
const ID=/^[\w.:-]{1,128}$/;
const isId=v=>typeof v==='string' && ID.test(v);

/**
 * The target as it was stored at create time, in the shape and key order of `agentSource` (a shared Codex receipt
 * compares its JSON). Anything unusable is replaced: the ids are typed into the parent's terminal.
 */
function storedSource(job) {
  let o;try{o=JSON.parse(job.targetIdentity);}catch{}
  if(!o || typeof o!=='object' || !isId(o.id))return {id:job.targetId,name:null,threadId:null};
  const text=v=>typeof v==='string' ? v : null;
  return {id:o.id,sessionUuid:text(o.sessionUuid),name:text(o.name),cli:text(o.cli),threadId:isId(o.threadId) ? o.threadId : null,binding:text(o.binding)};
}

export function makePrepare({store,shared,codexInput,state,refreshCursorPin,refreshVibePin,sharedCodexRollout,cursorTranscriptPath,vibeTranscriptPath,traceLocation,traceCheckpoint}) {
  return async(parentId,targetId,payload)=>{
    const parent=store.get(parentId),target=store.get(targetId);
    if(!delegationSupported(parent,target,shared))
      throw new ApiError(409,'delegation-unsupported','Follow-up requires a promptable parent pane (not a remote agent) and a promptable target pane or shared Codex.');
    if(shared(parent))codexInput.context(parentId);
    const isShared=shared(target);
    // A working target is not a refusal: the job is queued and pinned when it rests (REQ-13, REQ-14).
    if(!IDLE.includes(await state(targetId)))return {busy:true,cli:target.cli,tier:targetTier(target,shared)};
    const source=codexInput.agentSource(parentId);
    // A /clear moves a Cursor pane to a new chat (and /clear a Vibe pane to a
    // new session), and the 20 s pin watcher may not have run yet.
    if(!isShared&&target.cli==='cursor')refreshCursorPin(targetId);
    if(!isShared&&target.cli==='vibe')refreshVibePin(targetId);
    const chat=!isShared&&target.cli==='cursor' ? store.get(targetId)?.sessionUuid : null;
    const vibe=!isShared&&target.cli==='vibe' ? store.get(targetId)?.sessionUuid : null;
    // A fresh Cursor chat or Vibe session (after /clear) has no transcript until its first message; follow it by id.
    // Only a transcript-tier target has a native trace to pin; a sqlite-backed trace is never checkpointed.
    const traced=needsTrace(target,shared);
    const file=!traced ? null : isShared ? await sharedCodexRollout(target) : chat ? await cursorTranscriptPath(chat) : vibe ? await vibeTranscriptPath(vibe) : (await traceLocation(store.get(targetId)))?.path;
    if(traced&&!file&&!chat&&!vibe)throw new ApiError(409,'delegation-trace','A pinned existing native trace is required before delegation.');
    const name=String(source.name||source.id).replace(BYTES,' ');
    const expectedText=isShared ? `[message from ${name}:] [AM source ${JSON.stringify({amSessionId:source.id,threadId:source.threadId})}]\n${payload}` : `[message from ${parent.name}:] ${payload}`;
    const checkpoint=file ? await traceCheckpoint(file) : {file:null};
    return {cli:target.cli,senderName:isShared ? name : parent.name,tier:targetTier(target,shared),expectedText,
      cursor:chat ? {...checkpoint,chat} : (!vibe ? checkpoint : undefined),
      vibe:vibe ? {...checkpoint,session:vibe,chat:vibe} : undefined};
  };
}

export function makeNotify({store,shared,codexInput,deliver,dir}) {
  return async(job,verify)=>{
    const message=delegationResultText(job);
    const parent=store.get(job.parentId);
    if(parent && shared(parent))
      return codexInput.sendFromAgent(job.parentId,{text:message,requestId:job.callbackId},job.targetId,{cancelled:verify,source:storedSource(job)});
    if(!parent || isRemote(parent.cli))throw new ApiError(409,'delegation-unsupported','This parent cannot receive a delegation callback.');
    verify();
    const source=storedSource(job); // never the live target, which may be gone
    const name=String(source.name||source.id).replace(CONTROL,' ');
    const attributed=`[message from ${name}:] [AM source ${JSON.stringify({amSessionId:source.id,threadId:source.threadId})}]\n${message}`;
    // Every pane parent: the receipt is created exclusively before the paste.
    return notifyOnce(path.join(dir),job.callbackId,async()=>{
      verify();
      const started=await deliver(parent,{text:attributed},name,{agentSourceId:source.id,requestId:job.callbackId});
      return {ok:true,queued:true,started:!!started};
    });
  };
}

/** The text typed into a non-shared target: the name hashed at prepare time, so a rename cannot break the transcript match. */
export function dispatchText(job,parentName,payload,sharedTarget) {return sharedTarget?payload:`[message from ${job.senderName??parentName}:] ${payload}`;}

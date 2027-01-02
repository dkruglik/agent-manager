// The `prepare` and `notify` ports of Delegations, built from injected pieces so the
// three capability gates (REQ-16, REQ-17) can be tested without booting index.js.
import path from 'node:path';
import {ApiError} from './api-errors.js';
import {isRemote} from './config.js';
import {delegationSupported,needsTrace,targetTier,promptable,spawnNotifyCli} from './delegation-capabilities.js';
import {delegationResultText} from './delegations.js';
import {reserve,moveReservation,spawnKey} from './delegation-spawn.js';
import {jobKey,checkInput} from './delegation-text.js';
import {logOnce,codeOf} from './log-once.js';
import {logStartFailure} from './delegation-dispatch.js';
import {notifyOnce} from './delegation-delivery.js';

const BYTES=/[\x00-\x1f\x7f\[\]]/g;
const IDLE=['waiting','idle','stopped','unloaded'];
const CONTROL=/[\x00-\x1f\x7f-\x9f\[\]]/g;
const ID=/^[\w.:-]{1,128}$/;
// Errors of a failed reservation that are not a launch code.
const NO_LAUNCH_CODE=new Set(['UNKNOWN','spawn-session-gone']);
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

const unsupported=()=>new ApiError(409,'delegation-unsupported','Follow-up requires a promptable parent pane (not a remote agent) and a promptable target pane or shared Codex.');

/** The parent's half of the capability rule, for `precheck` and `prepare`: it must be able to receive the callback. */
export function makeCheckParent({store,shared,codexInput}) {
  return parentId=>{
    const parent=store.get(parentId);
    if(!promptable(parent))throw unsupported();
    if(shared(parent))codexInput.context(parentId);
  };
}

/** The `locate` port: the transcript of a pin that has no file yet. A Claude file is looked for by id in every project folder. */
export function makeLocate({traceLocation,cursorTranscriptPath,vibeTranscriptPath}) {
  return async(cli,id)=>cli==='claude' ? (await traceLocation({cli,sessionUuid:id}))?.path ?? null : cli==='vibe' ? vibeTranscriptPath(id) : cursorTranscriptPath(id);
}

export function makePrepare({store,shared,codexInput,state,refreshCursorPin,refreshVibePin,sharedCodexRollout,cursorTranscriptPath,vibeTranscriptPath,traceLocation,traceCheckpoint}) {
  const checkParent=makeCheckParent({store,shared,codexInput});
  return async(parentId,targetId,payload)=>{
    const parent=store.get(parentId),target=store.get(targetId);
    if(!delegationSupported(parent,target,shared))throw unsupported();
    checkParent(parentId);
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
    // A fresh Claude pane (`--session-id`) writes its transcript with the first message: pin it by that id (F7).
    const late=!isShared&&target.cli==='claude'&&!file ? target.sessionUuid : null;
    if(traced&&!file&&!chat&&!vibe&&!late)throw new ApiError(409,'delegation-trace','A pinned existing native trace is required before delegation.');
    const name=String(source.name||source.id).replace(BYTES,' ');
    const expectedText=isShared ? `[message from ${name}:] [AM source ${JSON.stringify({amSessionId:source.id,threadId:source.threadId})}]\n${payload}` : `[message from ${parent.name}:] ${payload}`;
    const checkpoint=file ? await traceCheckpoint(file) : {file:null};
    return {cli:target.cli,senderName:isShared ? name : parent.name,tier:targetTier(target,shared),expectedText,
      cursor:chat ? {...checkpoint,chat} : late ? {file:null,chat:late,offset:0} : (!vibe ? checkpoint : undefined),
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

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const READY_TIMEOUT_MS=30000,READY_POLL_MS=250;
// An ApiError of a later step carries the session id, so the caller can act on the agent that now exists.
const withId=(e,id)=>e instanceof ApiError ? new ApiError(e.statusCode,e.code,e.message,{...e.data,id}) : e;

/**
 * Spawn with a callback, F7 steps 2 to 7: reserve the requestId and a session id, create and start the session
 * without a prompt, wait for its empty prompt, delegate. A repeat acts on what the first attempt left.
 * `options` is what the caller sent and makes the key; `resolve` adds the defaults, once.
 * Identical calls that overlap share one run and get the same answer.
 * Answers `{sessionId, session, delegation}`; `session` is null when it is gone.
 */
export function makeSpawnDelegation({delegations,checkCreation,newSessionId,createSession,ensureRunning,promptReady,getSession,isDeleting=()=>false,readyTimeoutMs=READY_TIMEOUT_MS,pollMs=READY_POLL_MS}) {
  for(const port of ['checkParent','promptReady','ensureRunning'])if(!delegations[port])throw new Error(`Delegations needs the ${port} port for a spawn.`);
  const running=new Map(); // requestId -> {parentId, key, done}
  const now=()=>delegations.now();
  const move=(r,state,error)=>moveReservation(delegations.spawns,r,state,now(),error);
  // A note on a reservation that has its answer already: a lost write is logged and never replaces that answer.
  const record=(r,state,error)=>{
    try {return move(r,state,error);}
    catch(e) {logOnce('delegation-spawn-save:'+r.id+':'+codeOf(e),e,{scope:'delegations',id:r.id});return r;}
  };
  const conflict=()=>new ApiError(409,'delegation-conflict','This requestId belongs to different work.');
  const sessionGone=r=>{if(!isDeleting(r.sessionId))record(r,'failed','spawn-session-gone');return new ApiError(409,'spawn-session-gone','The spawned agent no longer exists.',{id:r.sessionId});};
  const live=id=>{const s=getSession(id);return s && !s.archivedAt && !isDeleting(id) ? s : null;};
  const answer=(r,delegation)=>({sessionId:r.sessionId,session:getSession(r.sessionId) ?? null,delegation});
  // A session being deleted is gone for a spawn; the reservation fails only once its record is, as a delete can be refused.

  async function waitForPrompt(r) {
    const until=Date.now()+readyTimeoutMs;
    for(;;){
      if(!live(r.sessionId))throw sessionGone(r);
      if(promptReady(r.sessionId)===true)return;
      if(Date.now()>=until)throw new ApiError(409,'input-not-ready','The new agent did not show an empty prompt in time; nothing was typed. Repeat the request to resume.',{id:r.sessionId});
      await sleep(pollMs);
    }
  }

  // Steps 5 to 7: the session is stored and the reservation says `created`.
  async function deliver(r,parentId,requestId,text) {
    if(!live(r.sessionId))throw sessionGone(r);
    try {await ensureRunning(r.sessionId);}
    catch(e) {
      logStartFailure('delegation-spawn-launch:'+r.id+':'+codeOf(e),e,{scope:'delegations',id:r.id,targetId:r.sessionId});
      // The plain spawn's rule: only a refusal of ours names its code; anything else is kept as UNKNOWN and answers none.
      const launchCode=e instanceof ApiError ? e.code : undefined;
      record(r,'failed',launchCode ?? 'UNKNOWN');
      throw new ApiError(503,'launch-failed','The agent could not be started.',{id:r.sessionId,...(launchCode ? {launchCode} : {})});
    }
    await waitForPrompt(r);
    let delegation;
    try {delegation=await delegations.create(parentId,r.sessionId,{requestId,text});}
    catch(e) {throw withId(e,r.sessionId);}
    record(r,'delegated'); // the job exists: a lost write is repaired by the next repeat
    return answer(r,delegation);
  }

  // What an earlier attempt left: its answer, or null when no session exists yet and the spawn starts over.
  function repeated(r,parentId,requestId,text) {
    const job=delegations.jobs.get(requestId);
    if(job?.targetId===r.sessionId && job.parentId===parentId){
      if(r.state!=='delegated')r=record(r,'delegated');
      return answer(r,delegations.get(requestId,parentId));
    }
    // `launchCode` says why a start failed; a session that went away had started.
    if(r.state==='failed')throw new ApiError(409,'spawn-failed','The first attempt failed; a new task needs a new requestId.',{id:r.sessionId,...(!NO_LAUNCH_CODE.has(r.error) ? {launchCode:r.error} : {})});
    if(r.state==='delegated')return answer(r,{id:requestId,state:'unknown'});
    if(r.state==='creating' && getSession(r.sessionId))r=move(r,'created');
    return r.state==='created' ? deliver(r,parentId,requestId,text) : null;
  }

  async function run({parentId,requestId,text,options,resolve=()=>options},key) {
    let r=delegations.spawns.rows.get(requestId);
    if(r && (r.parentId!==parentId || r.key!==key))throw conflict();
    // After the conflict: a repeat that names another CLI is different work, whatever that CLI can do.
    if(!spawnNotifyCli(options?.cli))throw new ApiError(400,'completion-unsupported-cli','A callback on spawn is not offered for this CLI.');
    const done=r && repeated(r,parentId,requestId,text);
    if(done)return done;
    // No session yet: every refusal comes before the reservation and the session. Defaults are resolved once.
    const resolved=r?.creation ?? await resolve();
    await checkCreation(resolved);
    delegations.precheck(parentId,{requestId,text},{ownReservation:r});
    const {prompt,...creation}=resolved; // the text goes by delegation, never with the launch or the reservation
    if(!r){
      const sessionId=newSessionId(resolved);
      r=reserve(delegations.spawns,{id:requestId,parentId,key,textKey:jobKey(parentId,sessionId,text),sessionId,creation},now());
    }
    const session=await createSession({...creation,id:r.sessionId,spawnedBy:parentId});
    if(!session || session.error)throw new ApiError(400,'invalid-launch-option',session?.error || 'The agent could not be created.');
    return deliver(move(r,'created'),parentId,requestId,text);
  }

  return async function spawn(request) {
    const {parentId,requestId,text,options}=request;
    checkInput(requestId,text); // the id names a file
    const key=spawnKey(text,options),current=running.get(requestId);
    if(current){if(current.parentId!==parentId || current.key!==key)throw conflict();return current.done;}
    const done=run(request,key).finally(()=>running.delete(requestId));
    running.set(requestId,{parentId,key,done});
    return done;
  };
}

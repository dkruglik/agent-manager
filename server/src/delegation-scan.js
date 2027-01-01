// Native-trace evidence for delegations: per-CLI record consumption and trace scanning.
import fs from 'node:fs';
import {ApiError} from './api-errors.js';
import {vibeUserText,vibeActionResult,vibePartText,vibeApproval,vibeNewestJournal,vibeCheckpointTurn} from './vibe-conversation.js';
import {hash,textOf,inputText} from './delegation-text.js';
const fail = (code, message) => new ApiError(409, code, message);
// Claude tools that can leave an agent running after the turn ends. An Agent call counts by its
// launch record instead: a denied or foreground one leaves nothing running.
const AGENT_TOOLS=new Set(['SendMessage','Workflow']);
// Only harness records can end the exact dispatched exchange. A tool output,
// quoted marker, old answer, or pane state cannot establish completion.
export function consumeEvidence(e, record, expectedHash, cli) {
  if (e.outcome) return;
  const p=record.payload || {}, m=record.message || {};
  if (cli === 'codex' && record.type === 'event_msg' && p.type === 'task_started') e.recentTurn=p.turn_id;
  const vibeText=cli === 'vibe' ? vibeUserText(record) : undefined;
  const user=cli === 'claude' ? record.type === 'user' && !record.isMeta && !record.isSidechain && record.origin?.kind !== 'task-notification'
    : cli === 'cursor' ? record.role === 'user'
    : cli === 'vibe' ? vibeText !== null
    : record.type === 'response_item' && p.type === 'message' && p.role === 'user';
  const content=cli === 'codex' ? p.content : cli === 'vibe' ? (vibeText ?? '') : m.content;
  if (user) {
    const text=textOf(content);
    // tool_result blocks are not new user input.
    if (text) {
      if (!e.matched && hash(inputText(text,cli)) === expectedHash) {e.matched=true;e.turnId=e.recentTurn || null;return;}
      if (e.matched) {e.outcome='uncertain';e.reason='another-user-input';return;}
    }
  }
  if (!e.matched) return;
  if (cli === 'claude') {
    if (record.isSidechain) return;
    if (record.type === 'assistant') {
      const text=textOf(m.content);
      if (text) e.answer=((e.answer || '')+text).slice(-16000);
      if ((m.content || []).some?.(v=>v.type==='tool_use' && v.name==='AskUserQuestion')) e.blocked=true;
      if ((m.content || []).some?.(v=>v.type==='tool_use' && AGENT_TOOLS.has(v.name))) e.agents=true;
      e.turnEnded=false;
      if (m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence') {
        // With agents used, the turn_duration record that follows says whether any still run.
        if (text && e.answer && e.agents) e.turnEnded=true;
        else if (text && e.answer) {e.outcome='completed';e.reason='harness-end-turn';}
      } else if (m.stop_reason && !['tool_use'].includes(m.stop_reason)) {e.outcome='failed';e.reason='harness-stop-'+m.stop_reason;}
      if (record.isApiErrorMessage) {e.outcome='failed';e.reason='harness-api-error';}
    }
    if (record.type === 'user' && Array.isArray(m.content) && m.content.some(v=>v.type==='tool_result')) e.blocked=false;
    if (record.type === 'user' && record.toolUseResult?.status === 'async_launched') e.agents=true;
    if (record.type === 'system' && record.subtype === 'turn_duration' && e.turnEnded && !(record.pendingBackgroundAgentCount > 0)) {e.outcome='completed';e.reason='harness-end-turn';}
    if (record.type === 'result' && record.is_error) {e.outcome='failed';e.reason='harness-error';}
  } else if (cli === 'cursor') {
    // `{type:'turn_ended'}` is the harness end of the rewritten turn. Assistant
    // text and tool calls before it are not a final. Only `success` (or a marker
    // with no status, which the reader already treats as finished) can complete.
    if (record.role === 'assistant') {
      const text=textOf(m.content);
      if (text) e.answer=((e.answer || '')+text).slice(-16000);
    }
    if (record.type === 'turn_ended') {
      if (record.status != null && record.status !== 'success') {e.outcome='failed';e.reason='harness-turn-failed';}
      else {e.outcome=e.answer ? 'completed' : 'uncertain';e.reason=e.answer ? 'harness-turn-ended' : 'no-final-result';}
    }
  } else if (cli === 'vibe') {
    // A Vibe turn is the journal's action_result records: finish_reason
    // 'tool_call' means the step is still working, 'stop' ends the turn.
    const approval = vibeApproval(record);
    if (approval) {
      // Copied, not changed: a scan starts from the evidence kept at the last rotation.
      const {[approval.id]: _, ...open} = e.approvals || {};
      if (!approval.answered) open[approval.id] = approval.at;
      e.approvals = open;
      if (Object.keys(open).length) e.blockedSince = Math.min(...Object.values(open));
      else delete e.blockedSince;
    }
    const res = vibeActionResult(record);
    if (res) {
      // The model goes on only when every request is settled, even if the answer's record was missed.
      delete e.approvals;delete e.blockedSince;
      for (const part of res.parts || []) {
        const text = vibePartText(part);
        if (text) e.answer = ((e.answer || '') + text).slice(-16000);
      }
      if (res.finish_reason === 'stop') {
        e.outcome = e.answer ? 'completed' : 'uncertain';
        e.reason = e.answer ? 'harness-turn-ended' : 'no-final-result';
      } else if (res.finish_reason && res.finish_reason !== 'tool_call') {
        e.outcome = 'failed';
        e.reason = 'harness-' + res.finish_reason;
      }
    }
  } else {
    if (record.type==='turn_context') {
      if (e.turnId && e.turnId !== p.turn_id) {e.outcome='uncertain';e.reason='turn-changed';}
      else e.turnId=p.turn_id;
    }
    if (record.type==='response_item' && p.role==='assistant' && p.type==='message' && ['final','final_answer'].includes(p.phase)) e.answer=textOf(p.content).slice(-16000);
    if (record.type==='event_msg' && p.turn_id === e.turnId && e.turnId) {
      if (p.type==='task_complete') {e.outcome=e.answer ? 'completed':'uncertain';e.reason=e.answer?'harness-task-complete':'no-final-result';}
      if (p.type==='turn_aborted') {e.outcome='failed';e.reason='harness-aborted';}
    }
  }
}

export function traceCheckpoint(file) {
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {const s=fs.fstatSync(fd);if(!s.isFile())throw fail('delegation-trace','A regular native trace is required.');
    if(s.size){const b=Buffer.alloc(1);fs.readSync(fd,b,0,1,s.size-1);if(b[0]!==10)throw fail('delegation-trace','The native trace is being written; retry.');}
    return {file,dev:s.dev,ino:s.ino,offset:s.size};
  } finally {fs.closeSync(fd);}
}
// Cursor rewrites the transcript each turn, so the append-only offset would
// treat a shorter replacement as a rotated trace. Re-read a consistent snapshot.
// A file larger than this is correlated from its tail: the dispatched turn is
// the newest one, and a match that then disappears fails closed.
export const CURSOR_SCAN_BYTES=4*1024*1024;
// Read a consistent tail of an open fd: the last `max` bytes, cut at the first
// newline when the window starts mid-line. Returns null when the file does not
// end on a record boundary (or a short read), i.e. "not caught up".
function readScanTail(fd,s,max){
  const start=s.size>max?s.size-max:0,bytes=s.size-start,buf=Buffer.alloc(bytes);
  if(bytes){const got=fs.readSync(fd,buf,0,bytes,start);if(got!==bytes)return null;}
  const ends=bytes===0 || buf[bytes-1]===10;
  if(!ends)return null;
  let slice=buf;
  if(start>0){
    const prior=Buffer.alloc(1);fs.readSync(fd,prior,0,1,start-1);
    if(prior[0]!==10){
      const nl=buf.indexOf(10);
      if(nl<0)return null;
      slice=buf.subarray(nl+1);
    }
  }
  return slice;
}

// Feed every complete record of a scan tail into fresh evidence, counting
// unparseable lines instead of skipping them silently.
function consumeScanTail(slice,fresh,expectedHash,cli){
  const lines=slice.length?slice.toString('utf8').split('\n'):[];
  for(let i=0;i<lines.length-1;i++){
    if(!lines[i])continue;
    let record;try{record=JSON.parse(lines[i]);}catch{fresh.corrupt=(fresh.corrupt||0)+1;continue;}
    if(record && typeof record==='object')consumeEvidence(fresh,record,expectedHash,cli);
  }
}

// In memory only: the signature of the last transcript a job read completely. An
// unchanged file is not read or re-parsed again; a failed or partial read forgets it.
const lastRead=new WeakMap();
const sameFile=(job,file,s)=>{
  const l=lastRead.get(job);
  return !!l && l.file===file && l.dev===s.dev && l.ino===s.ino && l.size===s.size && l.mtimeMs===s.mtimeMs;
};
const remember=(job,file,s)=>lastRead.set(job,{file,dev:s.dev,ino:s.ino,size:s.size,mtimeMs:s.mtimeMs});

function scanCursor(job) {
  const c=job.cursor,max=job.scanBytes||CURSOR_SCAN_BYTES;
  const fd=fs.openSync(c.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const s=fs.fstatSync(fd);
    if(!s.isFile())throw fail('delegation-trace-changed','Native trace changed.');
    if(sameFile(job,c.file,s))return;
    lastRead.delete(job);
    const slice=readScanTail(fd,s,max);
    if(slice===null){job.evidence.caughtUp=false;return;}
    const fresh={};
    consumeScanTail(slice,fresh,job.expectedHash,'cursor');
    fresh.caughtUp=true;
    if(job.evidence?.matched && !job.evidence.outcome && !fresh.matched && !fresh.outcome){
      fresh.outcome='uncertain';fresh.reason='trace-rewritten';
    }
    job.evidence=fresh;c.dev=s.dev;c.ino=s.ino;c.offset=s.size;remember(job,c.file,s);
  } finally {fs.closeSync(fd);}
}
// A permission request answered within this time does not end the delegation.
const APPROVAL_GRACE_MS=60_000;
export const approvalOverdue=(e,now)=>e.blockedSince!==undefined && now-e.blockedSince>=APPROVAL_GRACE_MS;

// Vibe's journal rotates to a new file inside the session dir, so each scan
// resolves the newest journal and re-reads a consistent tail with fresh
// evidence, exactly like scanCursor's rewritten-file handling: a shorter or
// rotated trace never extends an append-only offset, and a match that
// disappears from the tail fails closed. A match made before this journal began
// is kept in `job.vibe.base`, the evidence every read of this journal starts from.
function scanVibeJournal(job) {
  const v=job.vibe;
  if(!v || !v.session)throw fail('delegation-trace-changed','No Vibe session is pinned for this delegation.');
  const max=job.scanBytes||CURSOR_SCAN_BYTES;
  const newest=vibeNewestJournal(v.session);
  const file=newest||v.file;
  if(!file)return;
  if(file!==v.file){v.file=file;v.offset=0;v.dev=undefined;v.ino=undefined;v.unread=true;}
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const s=fs.fstatSync(fd);
    if(!s.isFile())throw fail('delegation-trace-changed','Native trace changed.');
    if(v.dev!==undefined && (s.dev!==v.dev || s.ino!==v.ino))throw fail('delegation-trace-changed','Native trace changed.');
    if(sameFile(job,file,s))return;
    lastRead.delete(job);
    const slice=readScanTail(fd,s,max);
    if(slice===null){job.evidence.caughtUp=false;return;}
    // On rotation the matched prompt lives in the superseded file: carry the
    // match (and accumulated answer) so rotation is not read as a rewrite.
    if(v.unread){
      delete v.unread;delete v.base;
      if(job.evidence?.matched){v.base={};for(const k of ['matched','turnId','recentTurn','answer','blocked','approvals','blockedSince'])if(job.evidence[k]!==undefined)v.base[k]=job.evidence[k];}
    }
    const fresh={...v.base};
    consumeScanTail(slice,fresh,job.expectedHash,'vibe');
    fresh.caughtUp=true;
    if(job.evidence?.matched && !job.evidence.outcome && !fresh.matched && !fresh.outcome){
      fresh.outcome='uncertain';fresh.reason='trace-rewritten';
    }
    job.evidence=fresh;v.dev=s.dev;v.ino=s.ino;v.offset=s.size;remember(job,file,s);
  } finally { fs.closeSync(fd); }
}

// The journals with the prompt or the end of the turn may be pruned before a
// scan sees them; the session's checkpoint still has both. It can be older than
// the journal, so a turn that is not the job's only counts against a match that
// came from a checkpoint itself.
const seenGeneration=new WeakMap();
function scanVibeCheckpoint(job) {
  const v=job.vibe,e=job.evidence;
  const turn=vibeCheckpointTurn(v.session,{known:seenGeneration.get(job)});
  if(!turn)return;
  seenGeneration.set(job,turn.generation);
  if(turn.prompt===null || hash(inputText(turn.prompt,'vibe'))!==job.expectedHash){
    if(v.checkpointTurn && v.checkpointTurn!==turn.turnId){e.outcome='uncertain';e.reason='turn-changed';}
    return;
  }
  v.checkpointTurn=turn.turnId;
  if(!e.matched){e.matched=true;v.base={...v.base,matched:true};lastRead.delete(job);} // read the journal again: an open approval counts only after the match
  if(turn.status==='completed'){
    if(turn.output)e.answer=turn.output.slice(-16000);
    e.outcome=e.answer ? 'completed' : 'uncertain';e.reason=e.answer ? 'harness-turn-ended' : 'no-final-result';
  } else if(turn.status==='failed' || turn.status==='interrupted'){e.outcome='failed';e.reason='harness-'+turn.status;}
}

function scanVibe(job) {
  scanVibeJournal(job);
  if(!job.evidence.outcome)scanVibeCheckpoint(job);
}

export function scanEvidence(job) {
  if(job.cli==='cursor'){scanCursor(job);return;}
  if(job.cli==='vibe'){scanVibe(job);return;}
  const c=job.cursor,fd=fs.openSync(c.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const s=fs.fstatSync(fd);
    if(s.dev!==c.dev || s.ino!==c.ino || s.size<c.offset)throw fail('delegation-trace-changed','Native trace changed.');
    const bytes=Math.min(s.size-c.offset,4*1024*1024),buf=Buffer.alloc(bytes);
    fs.readSync(fd,buf,0,bytes,c.offset);const end=buf.lastIndexOf(10);
    if(end<0){job.evidence.caughtUp=bytes===0;if(bytes===4*1024*1024)throw fail('delegation-trace-limit','Native record exceeds the scan limit.');return;}
    for(const line of buf.subarray(0,end).toString('utf8').split('\n')) {
      if(line)consumeEvidence(job.evidence,JSON.parse(line),job.expectedHash,job.cli);
    }
    c.offset+=end+1;job.evidence.caughtUp=c.offset===s.size;
  } finally {fs.closeSync(fd);}
}

// Completion by state observation, for targets without a transcript reader (F9). It is
// inference: a long silent tool run reads as quiet, so every outcome is labeled as such.
export const STATE_QUIET_SECS=120;
export const STATE_GRACE_SECS=300;
export const STATE_ARM_MARGIN_MS=3000;
const result=(outcome,reason,armedAt)=>({outcome,reason,...(armedAt!==undefined?{armedAt}:{})});

/**
 * Pure decider, first match wins. `obs` is the persisted `{confirmedAt, armedAt}`;
 * the input is one tick's reading: the target's `state`, `quietSecs` (null until the pane
 * has seen input since launch), `startedAt`, `changedAt`, `screen` and the clock `now`.
 * Returns `{}` (nothing yet), `{armedAt}`, `{stale:true}` or `{outcome, reason[, armedAt]}`.
 */
export function decideState(obs,{state,quietSecs=null,startedAt=null,changedAt=null,screen='unverified',now}) {
  const confirmedAt=obs?.confirmedAt;
  if(!Number.isFinite(confirmedAt))return {};
  if(state==='unknown')return {stale:true};
  if(startedAt!==null && startedAt>confirmedAt)return result('uncertain','target-restarted');
  if(state==='input-required' || state==='needs-input')return result('blocked','input-required',obs.armedAt??now);
  // A child that exits between two ticks leaves no changedAt, so a stop cannot require arming.
  if(state==='stopped')return result('failed','process-stopped-without-result');
  let armedAt=obs.armedAt??null,fresh;
  if(armedAt!==null && state==='unloaded')return result('uncertain','target-unloaded');
  // Armed by a repaint the pane's own clock saw after the dispatch, never by a sampled `working`.
  if(armedAt===null && changedAt!==null && changedAt>=confirmedAt+STATE_ARM_MARGIN_MS){armedAt=now;fresh=now;}
  if(armedAt===null)return now-confirmedAt>=STATE_GRACE_SECS*1000 ? result('uncertain','target-never-started') : {};
  if(quietSecs===null || quietSecs<STATE_QUIET_SECS)return fresh!==undefined ? {armedAt:fresh} : {};
  if(screen==='idle')return result('completed','state-quiet-idle',fresh);
  if(screen==='dialog')return result('blocked','dialog-on-screen',fresh);
  return result('uncertain','quiet-unverified',fresh);
}

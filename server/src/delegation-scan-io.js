// The transcript reads of a delegation scan, on async file handles; the evidence rules are in delegation-scan.js.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {ApiError} from './api-errors.js';
import {vibeNewestJournal,vibeCheckpointTurn} from './vibe-conversation.js';
import {hash,inputText} from './delegation-text.js';
import {consumeEvidence} from './delegation-scan.js';
const fail = (code, message) => new ApiError(409, code, message);

// Never follows a link; the handle is closed however `read` ends.
async function withTrace(file,read) {
  const handle=await fsp.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {return await read(handle,await handle.stat());} finally {await handle.close();}
}

export function traceCheckpoint(file) {
  return withTrace(file,async(handle,s)=>{
    if(!s.isFile())throw fail('delegation-trace','A regular native trace is required.');
    if(s.size){const b=Buffer.alloc(1);await handle.read(b,0,1,s.size-1);if(b[0]!==10)throw fail('delegation-trace','The native trace is being written; retry.');}
    return {file,dev:s.dev,ino:s.ino,offset:s.size};
  });
}
// The tick scans a copy of a job and adopts it once the read has settled for the pass that awaits it,
// so a read never changes a job that a cancel or an expiry may be changing (F3). What the skip of an
// unchanged file remembers moves with the copy: a dropped result is read again.
function carry(from,to){for(const memo of [lastRead,seenGeneration]){if(memo.has(from))memo.set(to,memo.get(from));else memo.delete(to);}}
export function scanCopy(job){const copy=structuredClone(job);carry(job,copy);return copy;}
// In place: the tick holds on to the pin object across the scan.
function replace(to,from){for(const key of Object.keys(to))if(!(key in from))delete to[key];Object.assign(to,from);}
export function adoptScan(job,copy){
  job.evidence=copy.evidence;
  for(const pin of ['cursor','vibe'])if(job[pin])replace(job[pin],copy[pin]);
  carry(copy,job);
}
// Cursor rewrites the transcript each turn, so the append-only offset would
// treat a shorter replacement as a rotated trace. Re-read a consistent snapshot.
// A file larger than this is correlated from its tail: the dispatched turn is
// the newest one, and a match that then disappears fails closed.
export const CURSOR_SCAN_BYTES=4*1024*1024;
// Read a consistent tail of an open file: the last `max` bytes, cut at the first
// newline when the window starts mid-line. Returns null when the file does not
// end on a record boundary (or a short read), i.e. "not caught up".
async function readScanTail(handle,s,max){
  const start=s.size>max?s.size-max:0,bytes=s.size-start,buf=Buffer.alloc(bytes);
  if(bytes){const {bytesRead}=await handle.read(buf,0,bytes,start);if(bytesRead!==bytes)return null;}
  const ends=bytes===0 || buf[bytes-1]===10;
  if(!ends)return null;
  let slice=buf;
  if(start>0){
    const prior=Buffer.alloc(1);await handle.read(prior,0,1,start-1);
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

async function scanCursor(job) {
  const c=job.cursor,max=job.scanBytes||CURSOR_SCAN_BYTES;
  await withTrace(c.file,async(handle,s)=>{
    if(!s.isFile())throw fail('delegation-trace-changed','Native trace changed.');
    if(sameFile(job,c.file,s))return;
    lastRead.delete(job);
    const slice=await readScanTail(handle,s,max);
    if(slice===null){job.evidence.caughtUp=false;return;}
    const fresh={};
    consumeScanTail(slice,fresh,job.expectedHash,'cursor');
    fresh.caughtUp=true;
    if(job.evidence?.matched && !job.evidence.outcome && !fresh.matched && !fresh.outcome){
      fresh.outcome='uncertain';fresh.reason='trace-rewritten';
    }
    job.evidence=fresh;c.dev=s.dev;c.ino=s.ino;c.offset=s.size;remember(job,c.file,s);
  });
}
// Vibe's journal rotates to a new file inside the session dir, so each scan
// resolves the newest journal and re-reads a consistent tail with fresh
// evidence, exactly like scanCursor's rewritten-file handling: a shorter or
// rotated trace never extends an append-only offset, and a match that
// disappears from the tail fails closed. A match made before this journal began
// is kept in `job.vibe.base`, the evidence every read of this journal starts from.
async function scanVibeJournal(job) {
  const v=job.vibe;
  if(!v || !v.session)throw fail('delegation-trace-changed','No Vibe session is pinned for this delegation.');
  const max=job.scanBytes||CURSOR_SCAN_BYTES;
  const newest=await vibeNewestJournal(v.session);
  const file=newest||v.file;
  if(!file)return;
  if(file!==v.file){v.file=file;v.offset=0;v.dev=undefined;v.ino=undefined;v.unread=true;}
  await withTrace(file,async(handle,s)=>{
    if(!s.isFile())throw fail('delegation-trace-changed','Native trace changed.');
    if(v.dev!==undefined && (s.dev!==v.dev || s.ino!==v.ino))throw fail('delegation-trace-changed','Native trace changed.');
    if(sameFile(job,file,s))return;
    lastRead.delete(job);
    const slice=await readScanTail(handle,s,max);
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
  });
}

// The journals with the prompt or the end of the turn may be pruned before a
// scan sees them; the session's checkpoint still has both. It can be older than
// the journal, so a turn that is not the job's only counts against a match that
// came from a checkpoint itself.
const seenGeneration=new WeakMap();
async function scanVibeCheckpoint(job) {
  const v=job.vibe;
  const turn=await vibeCheckpointTurn(v.session,{known:seenGeneration.get(job)});
  const e=job.evidence;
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

async function scanVibe(job) {
  await scanVibeJournal(job);
  if(!job.evidence.outcome)await scanVibeCheckpoint(job);
}

export async function scanEvidence(job) {
  if(job.cli==='cursor')return scanCursor(job);
  if(job.cli==='vibe')return scanVibe(job);
  const c=job.cursor;
  await withTrace(c.file,async(handle,s)=>{
    if(c.chat && c.dev===undefined){c.dev=s.dev;c.ino=s.ino;c.offset=0;} // pinned by id before the file existed (F7)
    if(s.dev!==c.dev || s.ino!==c.ino || s.size<c.offset)throw fail('delegation-trace-changed','Native trace changed.');
    const bytes=Math.min(s.size-c.offset,4*1024*1024),buf=Buffer.alloc(bytes);
    await handle.read(buf,0,bytes,c.offset);const end=buf.lastIndexOf(10);
    if(end<0){job.evidence.caughtUp=bytes===0;if(bytes===4*1024*1024)throw fail('delegation-trace-limit','Native record exceeds the scan limit.');return;}
    for(const line of buf.subarray(0,end).toString('utf8').split('\n')) {
      if(line)consumeEvidence(job.evidence,JSON.parse(line),job.expectedHash,job.cli);
    }
    c.offset+=end+1;job.evidence.caughtUp=c.offset===s.size;
  });
}

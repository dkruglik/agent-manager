// Retention: a terminal job, its journal file and its callback receipt are deleted 30 days after the last update.
import fs from 'node:fs';
import path from 'node:path';
import {TERMINAL_STATES} from './delegation-dispatch.js';
import {logOnce,codeOf} from './log-once.js';
export const JOB_RETENTION_MS=2592000000,PRUNE_EVERY_MS=3600000;
const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
const unlink=file=>{try{fs.unlinkSync(file);}catch(e){if(e?.code!=='ENOENT')throw e;}};

/** Deletes expired terminal jobs. A failed delete keeps its job for the next pass; one failure never stops the rest. */
export function pruneJobs(d) {
  const cutoff=d.now()-JOB_RETENTION_MS;
  for(const j of [...d.jobs.values()]) {
    if(!TERMINAL_STATES.has(j.state) || (j.updatedAt??j.createdAt)>cutoff)continue;
    try {
      if(uuid(j.callbackId))unlink(path.join(d.dir,'notify',j.callbackId+'.json'));
      if(uuid(j.id))unlink(path.join(d.dir,j.id+'.json'));
    } catch(e) {logOnce('delegation-prune:'+j.id+':'+codeOf(e),e,{scope:'delegations',id:j.id});continue;}
    d.jobs.delete(j.id);d.written.delete(j.id);d.lastFind.delete(j.id);
  }
}

/** The boot log line for a journal that did not load. Names the file and code only (never contents). */
export function journalErrorLine(e) {
  const safe=(v,re)=>typeof v==='string' && re.test(v) ? v : null,file=safe(e?.file,/^[a-f0-9-]{36}\.json$/),code=safe(e?.code,/^[a-z-]{1,40}$/);
  return `[delegations] journal unavailable${file&&code?` (${file}: ${code})`:''}; automatic follow-up disabled`;
}

/** The boot log line for any other startup failure of the delegation wiring: the error type and code, never its message or paths. */
export function startupErrorLine(e) {
  const word=/^[A-Za-z][A-Za-z0-9_-]{0,40}$/,safe=v=>typeof v==='string' && word.test(v) ? v : null,name=safe(e?.name),code=safe(e?.code);
  return `[delegations] unavailable${name?` (${name}${code?`: ${code}`:''})`:''}; automatic follow-up disabled`;
}

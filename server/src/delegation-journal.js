// The delegations journal: one JSON file per job, named by its requestId. delegations.js owns
// the jobs; this module owns reading them at boot and writing them.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {appendAudit,deliveryOf,reasonOf,stampConfidence} from './delegation-delivery.js';
import {hash} from './delegation-text.js';
import {TERMINAL_STATES} from './delegation-dispatch.js';
import {codeOf} from './log-once.js';

const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
const signatureOf=j=>hash(JSON.stringify({...j,updatedAt:null,audit:null}));
// Without what a scan moves on nearly every pass (F2): a change only there waits PROGRESS_SAVE_MS for its write.
const PROGRESS_SAVE_MS=30000;
const unread=c=>c && {...c,offset:undefined};
const stableSignatureOf=j=>signatureOf({...j,...(j.cursor?{cursor:unread(j.cursor)}:{}),...(j.vibe?{vibe:unread(j.vibe)}:{}),
  evidence:{...j.evidence,answer:undefined,caughtUp:undefined}});
// What is on disk for a job: both signatures and when this process wrote it (unknown after a load).
const writtenAs=(j,at)=>({full:signatureOf(j),stable:stableSignatureOf(j),at});

// Every state the code writes (a missing one would quarantine a healthy job), and the terminal set.
const STATES=new Set(['dispatch-pending','dispatching','dispatch-uncertain','watching','ready','notifying',...TERMINAL_STATES]);
const TMP_AGE_MS=60000;
const isStr=v=>typeof v==='string',isNum=v=>typeof v==='number' && Number.isFinite(v);
/**
 * The fields every code path reads (the outbox's `validRow`, for a job). Every version has written the identities and
 * `cli`, and a queued job's prompt: without one, a live target would be judged gone or nothing could be typed.
 */
const validJob=j=>STATES.has(j.state) && ['parentId','targetId','parentIdentity','targetIdentity','cli','key','callbackId'].every(k=>isStr(j[k]))
  && (j.state!=='dispatch-pending' || isStr(j.dispatchPayload))
  && j.evidence!==null && typeof j.evidence==='object' && !Array.isArray(j.evidence) && isNum(j.createdAt) && isNum(j.expiresAt);

/**
 * One journal file: `{job}`, or `{code}` for why it cannot be used. Never the content or a parse message, which quotes it.
 * `parentId` names the owner of a file that is this id's journal and only fails the shape check.
 */
function readJob(dir,name) {
  let j;
  try {j=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));} catch(e) {return {code:e instanceof SyntaxError?'invalid-json':codeOf(e).toLowerCase()};}
  if(j?.version!==1 || !uuid(j.id) || name!==j.id+'.json')return {code:'invalid-journal'};
  return validJob(j) ? {job:j} : {code:'invalid-shape',parentId:isStr(j.parentId) ? j.parentId : null};
}

// Left by a write the process did not finish. A younger one may belong to a write still in flight.
export function removeOldTmp(dir,names) {
  for(const name of names.filter(n=>n.endsWith('.tmp'))) {
    const file=path.join(dir,name);
    try {if(Date.now()-fs.lstatSync(file).mtimeMs>TMP_AGE_MS)fs.unlinkSync(file);}
    catch(e) {if(e?.code!=='ENOENT')console.warn(`[delegations] could not remove ${name}: ${codeOf(e)}`);}
  }
}

/**
 * Every usable job on disk, with the signature of what is written for it. A file that cannot be
 * used is left in place and its id goes into `quarantined` (id to owner, or null), so it stays reserved. A folder that
 * cannot be listed throws.
 */
export function loadJournal(dir) {
  const started=Date.now(),jobs=new Map(),written=new Map(),quarantined=new Map();
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const names=fs.readdirSync(dir);
  for(const name of names.filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))) {
    const {job,code,parentId=null}=readJob(dir,name);
    if(code){quarantined.set(name.slice(0,-5),parentId);console.warn(`[delegations] quarantined ${name}: ${code}`);continue;}
    jobs.set(job.id,job);written.set(job.id,writtenAs(job));
  }
  removeOldTmp(dir,names);
  console.log(`[delegations] loaded ${jobs.size} jobs (${quarantined.size} quarantined) in ${Date.now()-started} ms`);
  return {jobs,written,quarantined};
}

/**
 * Writes a changed job (tmp + fsync + rename, then fsync of the directory); an unchanged one is not
 * rewritten. Progress alone is kept in memory until the job's last write is PROGRESS_SAVE_MS old;
 * the tick saves every watched job on every pass, so it is written then.
 */
export function saveJob({dir,jobs,written,now},j) {
  stampConfidence(j);
  if(j.state!=='dispatch-pending')delete j.dispatchPayload; // the prompt text lives in the journal only while a retry needs it
  const last=written.get(j.id),at=now(),next=writtenAs(j,at);
  if(last?.full===next.full || (last?.stable===next.stable && at-last.at<PROGRESS_SAVE_MS))return;
  j.updatedAt=at;
  const event={at:j.updatedAt,state:j.state,outcome:j.evidence?.outcome || null,reason:reasonOf(j),attempts:deliveryOf(j).attempts};
  appendAudit(j,event);
  const file=path.join(dir,j.id+'.json'),tmp=file+'.'+randomUUID()+'.tmp';
  let fd;
  try {fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(j));fs.fsyncSync(fd);fs.closeSync(fd);fd=null;fs.renameSync(tmp,file);
    fd=fs.openSync(dir,'r');fs.fsyncSync(fd);jobs.set(j.id,j);written.set(j.id,next);
  } finally {if(fd!==null && fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp)}catch{}}
}

// Spawn reservations (F7): one JSON file per requestId in delegations/spawn/, written with fsync before the session is
// created, so a repeat after a crash finds the session id again. It holds keys of the prompt, never its text.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ApiError} from './api-errors.js';
import {hash,isUuid} from './delegation-text.js';
import {removeOldTmp} from './delegation-journal.js';
import {logOnce,codeOf} from './log-once.js';

const STATES=new Set(['creating','created','delegated','failed']);
const valid=(r,name)=>r?.version===1 && isUuid(r.id) && name===r.id+'.json' && STATES.has(r.state)
  && ['parentId','key','textKey','sessionId'].every(k=>typeof r[k]==='string') && Number.isFinite(r.updatedAt)
  && (r.creation===undefined || validCreation(r.creation))
  && (r.state!=='failed' || (typeof r.error==='string' && r.error!=='')); // every version wrote why it failed
// A repeat creates the session from these options.
const validCreation=c=>c!==null && typeof c==='object' && !Array.isArray(c) && typeof c.cli==='string';

/** The text with every creation option, in a fixed order: a repeat that asks for another agent is other work. */
export const spawnKey=(text,options)=>hash(JSON.stringify([text,Object.keys(options).sort()
  .filter(k=>options[k]!==undefined && options[k]!==null && options[k]!=='').map(k=>[k,options[k]])]));

/** Every reservation on disk. A damaged file is left in place and its id stays claimed, as in the journal. */
export function loadReservations(dir) {
  const rows=new Map(),quarantined=new Set();
  let names;
  try {names=fs.readdirSync(dir);} catch(e) {if(e?.code==='ENOENT')return {dir,rows,quarantined};throw e;}
  for(const name of names.filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))) {
    let r,code='invalid-reservation';
    try {r=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));} catch(e) {code=e instanceof SyntaxError?'invalid-json':codeOf(e).toLowerCase();}
    if(!valid(r,name)){quarantined.add(name.slice(0,-5));console.warn(`[delegations] quarantined spawn/${name}: ${code}`);continue;}
    rows.set(r.id,r);
  }
  removeOldTmp(dir,names);
  return {dir,rows,quarantined};
}

const syncDir=dir=>{const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};

function write(store,r) {
  if(fs.mkdirSync(store.dir,{recursive:true,mode:0o700}))syncDir(path.dirname(store.dir));
  const file=path.join(store.dir,r.id+'.json'),tmp=file+'.'+randomUUID()+'.tmp';
  let fd;
  try {fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(r));fs.fsyncSync(fd);fs.closeSync(fd);fd=null;fs.renameSync(tmp,file);
    syncDir(store.dir);store.rows.set(r.id,r);
  } finally {if(fd!==null && fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp)}catch{}}
  return r;
}

export function reserve(store,{id,parentId,key,textKey,sessionId,creation},now) {
  if(!isUuid(id))throw new ApiError(400,'invalid-input','A stable UUID is required.');
  return write(store,{version:1,id,parentId,key,textKey,sessionId,creation,state:'creating',error:null,createdAt:now,updatedAt:now});
}

export const moveReservation=(store,r,state,now,error=null)=>write(store,{...r,state,error,updatedAt:now});

/** Removes reservations last changed before `cutoff`, with or without a job. One failure never stops the rest. */
export function pruneReservations(store,cutoff) {
  for(const r of [...store.rows.values()]) {
    if(r.updatedAt>cutoff)continue;
    try {fs.unlinkSync(path.join(store.dir,r.id+'.json'));}
    catch(e) {if(e?.code!=='ENOENT'){logOnce('delegation-spawn-prune:'+r.id+':'+codeOf(e),e,{scope:'delegations',id:r.id});continue;}}
    store.rows.delete(r.id);
  }
}

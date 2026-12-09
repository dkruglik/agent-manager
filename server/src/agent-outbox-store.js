// The outbox journal: one JSON file per row, named by its requestId. Only uuid-shaped names are
// ever read, written or removed, so a client-controlled id can never become another path.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {logOnce} from './log-once.js';

export const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
export const TERMINAL=new Set(['delivered','submitted','expired','cancelled','stale','failed']);
const STATES=new Set(['sending','pending',...TERMINAL]);

const isStr=v=>typeof v==='string';
const isNum=v=>typeof v==='number' && Number.isFinite(v);
const optNum=v=>v===undefined || v===null || isNum(v);
/** The fields every code path reads. A row without a numeric expiresAt would never expire, so the whole shape is checked. */
export const validRow=r=>STATES.has(r.state) && isStr(r.text) && ['key','parentId','targetId','parentIdentity','targetIdentity','parentCli','targetCli'].every(k=>isStr(r[k]))
  && isNum(r.createdAt) && isNum(r.expiresAt) && isNum(r.attempts) && optNum(r.lastAttemptAt) && optNum(r.nextAttemptAt) && optNum(r.endedAt)
  && (r.reason===undefined || r.reason===null || isStr(r.reason)) && (r.answered===undefined || typeof r.answered==='boolean');

/** Every row on disk. A file that is not JSON or whose version, id or name is wrong fails the whole load; a row with a bad field is skipped and logged once, and its id goes into `quarantined` so it stays reserved. */
export function loadRows(dir,quarantined=new Set()) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const rows=new Map();
  for(const name of fs.readdirSync(dir).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))) {
    const row=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
    if(!row || row.version!==1 || !uuid(row.id) || name!==row.id+'.json')throw new Error('Invalid outbox journal');
    if(!validRow(row)){logOnce('outbox-load:'+row.id,new Error('invalid outbox row skipped'),{scope:'outbox',id:row.id});quarantined.add(row.id);continue;}
    rows.set(row.id,row);
  }
  return rows;
}

/** Applies `mutate` to the row and saves it. A failed save puts the row back as it was and rethrows, so memory matches the journal. */
export function commitRow(save,row,mutate) {
  const before={...row};
  mutate(row);
  try{save(row)}catch(e){for(const k of Object.keys(row))delete row[k];Object.assign(row,before);throw e;}
}

/** tmp + fsync + rename, then fsync of the directory (the delegations journal pattern). */
export function writeRow(dir,row) {
  if(!uuid(row.id))throw new Error('Invalid outbox id');
  const file=path.join(dir,row.id+'.json'),tmp=file+'.'+randomUUID()+'.tmp';
  let fd;
  try {
    fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(row));fs.fsyncSync(fd);fs.closeSync(fd);fd=null;fs.renameSync(tmp,file);
    fd=fs.openSync(dir,'r');fs.fsyncSync(fd);
  } finally {
    if(fd!==null && fd!==undefined)fs.closeSync(fd);
    try{fs.unlinkSync(tmp)}catch{}
  }
}

export function removeRowFile(dir,id) {
  if(!uuid(id))throw new Error('Invalid outbox id');
  try{fs.unlinkSync(path.join(dir,id+'.json'))}catch(e){if(e.code!=='ENOENT')throw e;}
}

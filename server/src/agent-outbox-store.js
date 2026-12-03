// The outbox journal: one JSON file per row, named by its requestId. Only uuid-shaped names are
// ever read, written or removed, so a client-controlled id can never become another path.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
export const TERMINAL=new Set(['delivered','submitted','expired','cancelled','stale','failed']);
const STATES=new Set(['sending','pending',...TERMINAL]);

/** Every row on disk, strictly: any bad file fails the whole load. */
export function loadRows(dir) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const rows=new Map();
  for(const name of fs.readdirSync(dir).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))) {
    const row=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
    if(row.version!==1 || !uuid(row.id) || name!==row.id+'.json' || !STATES.has(row.state) || typeof row.text!=='string')throw new Error('Invalid outbox journal');
    rows.set(row.id,row);
  }
  return rows;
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

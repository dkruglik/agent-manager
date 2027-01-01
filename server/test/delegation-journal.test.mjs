// The delegations journal at boot (REQ-5, REQ-11): a damaged file is quarantined and its id stays
// reserved, the other jobs load, old .tmp files go, and one line reports the load.
// Run with: node test/delegation-journal.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {Delegations} from '../src/delegations.js';
import {pruneJobs,JOB_RETENTION_MS} from '../src/delegation-prune.js';

const NOW=100*86400000;
const STATES=['dispatch-pending','dispatching','dispatch-uncertain','watching','ready','notifying',
  'delivered','cancelled','expired','stale','notification-uncertain','notification-review','failed'];
const job=(over={})=>{const id=randomUUID();return {version:1,id,key:'k',parentId:'p',targetId:'t',parentIdentity:'p',targetIdentity:'t',cli:'claude',
  state:'delivered',evidence:{},createdAt:1,expiresAt:2,updatedAt:1,callbackId:randomUUID(),...over};};
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'am-journal-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const lines=[];
  for(const level of ['log','warn','error'])t.mock.method(console,level,(...a)=>{lines.push(a.join(' '));});
  const write=(name,body)=>{const file=path.join(dir,name);fs.writeFileSync(file,body);return file;};
  const put=(j,name=j.id+'.json')=>write(name,JSON.stringify(j));
  const open=()=>new Delegations({dir,identity:id=>id,state:async()=>'waiting',assertWritable:()=>{},now:()=>NOW});
  return {dir,lines,write,put,open};
}
const refused=(d,id)=>assert.rejects(d.create('a','b',{requestId:id,text:'x'}),{code:'delegation-conflict'});

/** One damaged file beside two good jobs: skipped, reserved (also after a restart), logged by name and code, untouched. */
async function quarantines(t,f,id,code) {
  const good=[job(),job({state:'watching'})];for(const j of good)f.put(j);
  const file=path.join(f.dir,id+'.json'),before=fs.readFileSync(file);
  for(const d of [f.open(),f.open()]) {
    assert.deepEqual([...d.jobs.keys()].sort(),good.map(j=>j.id).sort());
    assert.equal(d.claims(id),true);
    await refused(d,id);
  }
  const named=f.lines.filter(l=>l.includes(id));
  assert.deepEqual(named,Array(2).fill(`[delegations] quarantined ${id}.json: ${code}`));
  assert.equal(f.lines.some(l=>l.includes('SECRET')),false,'file content reached the log');
  assert.deepEqual(fs.readFileSync(file),before);
}

test('a file with invalid JSON is quarantined',async t=>{
  const f=fixture(t),id=randomUUID();f.write(id+'.json','SECRET {not json');
  await quarantines(t,f,id,'invalid-json');
});

test('a wrong-version file, a wrong id and a file that is not an object are quarantined',async t=>{
  for(const body of [j=>({...j,version:2}),j=>({...j,id:randomUUID()}),j=>({...j,id:'SECRET'}),()=>null,()=>['SECRET']]) {
    await t.test(String(body),async t=>{
      const f=fixture(t),j=job();f.write(j.id+'.json',JSON.stringify(body(j)));
      await quarantines(t,f,j.id,'invalid-journal');
    });
  }
});

test('a file that fails the shape check is quarantined',async t=>{
  const bad={'no evidence':{evidence:undefined},'null evidence':{evidence:null},'array evidence':{evidence:[]},
    'unknown state':{state:'SECRET'},'no state':{state:undefined},'no parentId':{parentId:undefined},'numeric targetId':{targetId:7},
    'no key':{key:undefined},'no callbackId':{callbackId:undefined},'no createdAt':{createdAt:undefined},'text expiresAt':{expiresAt:'SECRET'}};
  for(const [what,over] of Object.entries(bad)) {
    await t.test(what,async t=>{
      const f=fixture(t),j=job(over);f.put(j);
      await quarantines(t,f,j.id,'invalid-shape');
    });
  }
});

test('a file that cannot be read is quarantined',async t=>{
  for(const code of ['EIO','EACCES']) {
    await t.test(code,async t=>{
      const f=fixture(t),j=job();f.put(j);
      const read=fs.readFileSync;
      // Only the store's utf8 read fails; the byte comparison below still reads the file.
      t.mock.method(fs,'readFileSync',(file,...rest)=>{
        if(String(file).endsWith(j.id+'.json') && rest.length)throw Object.assign(new Error('SECRET read error'),{code});
        return read(file,...rest);
      });
      await quarantines(t,f,j.id,code.toLowerCase());
    });
  }
});

test('a folder that cannot be listed still fails the load',t=>{
  const f=fixture(t);
  t.mock.method(fs,'readdirSync',()=>{throw Object.assign(new Error('denied'),{code:'EACCES'});});
  assert.throws(()=>f.open(),{code:'EACCES'});
});

test('a job in every state the code can write loads',t=>{
  const f=fixture(t),jobs=STATES.map(state=>job({state}));for(const j of jobs)f.put(j);
  const d=f.open();
  for(const j of jobs)assert.equal(d.jobs.get(j.id)?.state,j.state,j.state);
});

test('an old journal without the optional fields loads unchanged',t=>{
  const f=fixture(t),j=job({state:'watching',expectedHash:'h',cursor:{file:'/x',dev:1,ino:2,offset:0}});
  delete j.updatedAt;
  const file=f.put(j),before=fs.readFileSync(file);
  const d=f.open();
  assert.deepEqual(d.jobs.get(j.id),j);d.save(d.jobs.get(j.id));
  assert.deepEqual(fs.readFileSync(file),before);
});

test('the prune pass never touches a quarantined file',async t=>{
  const f=fixture(t),old=NOW-JOB_RETENTION_MS-1;
  const j=job({version:2,updatedAt:old}),file=f.put(j),before=fs.readFileSync(file);
  const d=f.open();pruneJobs(d);await d.tick();
  assert.deepEqual(fs.readFileSync(file),before);assert.equal(d.claims(j.id),true);
});

test('a .tmp file older than 60 s is removed and a fresh one is kept',t=>{
  const f=fixture(t),age=(file,secs)=>{const at=new Date(Date.now()-secs*1000);fs.utimesSync(file,at,at);};
  const old=f.write(`${randomUUID()}.json.${randomUUID()}.tmp`,'x'),fresh=f.write(`${randomUUID()}.json.${randomUUID()}.tmp`,'x');
  age(old,120);age(fresh,30);
  f.open();
  assert.equal(fs.existsSync(old),false);assert.equal(fs.existsSync(fresh),true);
});

test('a .tmp entry that cannot be removed does not stop the load',t=>{
  const f=fixture(t),j=job();f.put(j);
  const stuck=path.join(f.dir,'stuck.tmp');fs.mkdirSync(stuck);
  const at=new Date(Date.now()-120000);fs.utimesSync(stuck,at,at);
  assert.equal(f.open().jobs.has(j.id),true);
});

test('the boot line names the jobs loaded, the number quarantined and the time',t=>{
  const f=fixture(t);for(let i=0;i<3;i++)f.put(job());f.write(randomUUID()+'.json','{');
  f.open();
  const boot=f.lines.filter(l=>l.includes('loaded'));
  assert.equal(boot.length,1);assert.match(boot[0],/^\[delegations\] loaded 3 jobs \(1 quarantined\) in \d+ ms$/);
});

// The delegations journal at boot (REQ-5, REQ-11): a damaged file is quarantined and its id stays
// reserved, the other jobs load, old .tmp files go, and one line reports the load. Then its writes
// (REQ-4, NFR-1, NFR-3): scan progress alone is written at most every 30 s.
// Run with: node test/delegation-journal.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {Delegations,hash,traceCheckpoint} from '../src/delegations.js';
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
    'no key':{key:undefined},'no parentIdentity':{parentIdentity:undefined},'object parentIdentity':{parentIdentity:{id:'p'}},
    'no targetIdentity':{targetIdentity:undefined},'null targetIdentity':{targetIdentity:null},'no cli':{cli:undefined},'numeric cli':{cli:1},
    'queued without its prompt':{state:'dispatch-pending'},'queued with a numeric prompt':{state:'dispatch-pending',dispatchPayload:5},'no callbackId':{callbackId:undefined},'no createdAt':{createdAt:undefined},'text expiresAt':{expiresAt:'SECRET'}};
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
  const f=fixture(t),jobs=STATES.map(state=>job({state,...(state==='dispatch-pending'?{dispatchPayload:'x'}:{})}));for(const j of jobs)f.put(j);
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

// ---- progress persistence ------------------------------------------------------------
const PROMPT='review this';
const line=record=>JSON.stringify(record)+'\n';
const asked=line({type:'user',message:{content:PROMPT}});
const said=(text,stop_reason='tool_use')=>line({type:'assistant',message:{content:[{type:'text',text}],stop_reason}});
const returned=line({type:'user',message:{content:[{type:'tool_result',content:'ok'}]}});
/** A turn under way: the prompt, one answer and one tool result, so evidence holds every field it keeps. */
const underWay=asked+said('start ')+returned;

/** A watched Claude job on a real transcript, scanned by the real scanEvidence under a hand-moved clock. */
async function watched(t,{jobs=1,first=underWay}={}) {
  const f=fixture(t),clock={now:NOW},writes=[],rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{if(String(to).endsWith('.json'))writes.push(String(to));return rename(from,to);});
  const list=await Promise.all(Array.from({length:jobs},async()=>{
    const id=randomUUID(),trace=f.write(`${id}.trace`,'');
    const j=job({id,state:'watching',expectedHash:hash(PROMPT),cursor:await traceCheckpoint(trace),createdAt:NOW,dispatchedAt:NOW,confirmedAt:NOW,expiresAt:NOW+86400000});
    f.put(j);fs.appendFileSync(trace,first);
    return {id,trace};
  }));
  const open=(dir=f.dir)=>new Delegations({dir,identity:id=>id,state:async id=>id==='p'?'waiting':'working',notify:async()=>({ok:true}),assertWritable:()=>{},now:()=>clock.now});
  const disk=(id=list[0].id,dir=f.dir)=>JSON.parse(fs.readFileSync(path.join(dir,id+'.json'),'utf8'));
  const grow=text=>{for(const x of list)fs.appendFileSync(x.trace,text);};
  /** The clock moves `secs` past NOW, then one tick. */
  const tickAt=async(d,secs)=>{clock.now=NOW+secs*1000;await d.tick();};
  return {...f,clock,writes,list,...list[0],open,disk,grow,tickAt};
}

test('a transcript that only grows is written once per 30 s, and an outcome at once with the newest position and answer',async t=>{
  const f=await watched(t),d=f.open();
  await f.tickAt(d,0);assert.equal(f.writes.length,1,'the match');assert.equal(f.disk().evidence.matched,true);
  const first=f.disk();
  for(const secs of [5,10,15,20,25]) {f.grow(said(`step ${secs} `)+returned);await f.tickAt(d,secs);}
  assert.equal(f.writes.length,1,'progress inside 30 s was written');
  assert.deepEqual(f.disk(),first,'a skipped write changed the file');
  assert.deepEqual([d.jobs.get(f.id).updatedAt,d.jobs.get(f.id).audit],[first.updatedAt,first.audit],'a skipped write moved updatedAt or the audit');
  assert.match(d.jobs.get(f.id).evidence.answer,/step 25/);
  f.grow(said('step 30 '));await f.tickAt(d,30);
  assert.equal(f.writes.length,2);
  assert.equal(f.disk().cursor.offset,fs.statSync(f.trace).size);assert.match(f.disk().evidence.answer,/step 30/);
  assert.equal(f.disk().updatedAt,NOW+30000);assert.deepEqual(f.disk().audit,first.audit);

  f.grow(said('done','end_turn'));await f.tickAt(d,31);
  const job=f.disk();
  assert.equal(job.state,'delivered');assert.equal(job.evidence.outcome,'completed');assert.match(job.evidence.answer,/done$/);
  assert.equal(job.cursor.offset,fs.statSync(f.trace).size);
  assert.equal(f.writes.length,5,'the outcome, the callback attempt and the delivery each write at once');
});

test('the first answer and the first tool result add fields that are written at once, and only then',async t=>{
  const f=await watched(t,{first:asked}),d=f.open();
  await f.tickAt(d,0);
  f.grow(said('a'));await f.tickAt(d,5);assert.equal(f.disk().evidence.turnEnded,false);assert.equal(f.writes.length,2);
  f.grow(returned);await f.tickAt(d,10);assert.equal(f.disk().evidence.blocked,false);assert.equal(f.writes.length,3);
  f.grow(said('b')+returned);await f.tickAt(d,15);assert.equal(f.writes.length,3);
});

test('a transcript that stops growing still gets its last progress written',async t=>{
  const f=await watched(t),d=f.open();
  await f.tickAt(d,0);f.grow(said('last words'));await f.tickAt(d,5);
  for(const secs of [10,15,20,25])await f.tickAt(d,secs);
  assert.equal(f.writes.length,1);
  await f.tickAt(d,30);
  assert.equal(f.writes.length,2);assert.equal(f.disk().evidence.answer,'start last words');assert.equal(f.disk().cursor.offset,fs.statSync(f.trace).size);
  for(const secs of [35,70,120])await f.tickAt(d,secs);
  assert.equal(f.writes.length,2,'an unchanged job was rewritten');
});

test('a flipped caughtUp alone waits for the 30 s',async t=>{
  const f=await watched(t),d=f.open();
  await f.tickAt(d,0);f.grow('{"type":"assis');await f.tickAt(d,5);
  assert.equal(d.jobs.get(f.id).evidence.caughtUp,false);assert.equal(f.disk().evidence.caughtUp,true);assert.equal(f.writes.length,1);
  await f.tickAt(d,30);
  assert.equal(f.writes.length,2);assert.equal(f.disk().evidence.caughtUp,false);
});

test('only scan position, caughtUp and answer wait; every other change is written at once',async t=>{
  const f=await watched(t),d=f.open(),j=d.jobs.get(f.id);
  j.vibe={session:'s',file:'a',offset:0};d.save(j);
  const saves=change=>{const before=f.writes.length;change();d.save(j);return f.writes.length-before;};
  const progress={'cursor.offset':()=>{j.cursor.offset+=1;},'vibe.offset':()=>{j.vibe.offset+=1;},
    'evidence.answer':()=>{j.evidence.answer='more';},'evidence.caughtUp':()=>{j.evidence.caughtUp=false;}};
  for(const [what,change] of Object.entries(progress))assert.equal(saves(change),0,what);
  const other={match:()=>{j.evidence.matched=true;},turnId:()=>{j.evidence.turnId='a';},recentTurn:()=>{j.evidence.recentTurn='a';},
    agents:()=>{j.evidence.agents=true;},turnEnded:()=>{j.evidence.turnEnded=true;},blocked:()=>{j.evidence.blocked=true;},
    approvals:()=>{j.evidence.approvals={a:1};},blockedSince:()=>{j.evidence.blockedSince=1;},corrupt:()=>{j.evidence.corrupt=1;},
    'cursor.ino':()=>{j.cursor.ino+=1;},'cursor.dev':()=>{j.cursor.dev+=1;},'cursor.file':()=>{j.cursor.file='b';},
    'vibe.file':()=>{j.vibe.file='b';},'vibe.base':()=>{j.vibe.base={matched:true};},
    'dispatch attempt':()=>{j.dispatchAttempt=1;},'state change':()=>{j.state='ready';},
    'callback attempt':()=>{j.delivery={state:'pending',reason:null,attempts:1,lastAttemptAt:NOW};},
    notification:()=>{j.notification={ok:true};},outcome:()=>{j.evidence.outcome='completed';}};
  for(const [what,change] of Object.entries(other))assert.equal(saves(change),1,what);
});

test('after a restart the first progress save writes at once, then the 30 s apply',async t=>{
  const f=await watched(t);await f.tickAt(f.open(),0);
  const d=f.open();
  f.grow(said('a'));await f.tickAt(d,5);assert.equal(f.writes.length,2);
  f.grow(said('b'));await f.tickAt(d,10);assert.equal(f.writes.length,2);
});

test('a store rebuilt after a skipped write reaches the same outcome and answer as one never restarted',async t=>{
  const f=await watched(t);
  const other=fs.mkdtempSync(path.join(os.tmpdir(),'am-journal-'));t.after(()=>fs.rmSync(other,{recursive:true,force:true}));
  fs.copyFileSync(path.join(f.dir,f.id+'.json'),path.join(other,f.id+'.json'));
  const steady=f.open();let restarted=f.open(other);
  const both=async secs=>{await f.tickAt(steady,secs);await f.tickAt(restarted,secs);};
  await both(0);f.grow(said('first '));await both(5);f.grow(said('second '));await both(10);
  assert.equal(f.disk(f.id,other).evidence.answer,'start ','nothing was skipped, so this proves nothing');
  restarted=f.open(other);
  await both(15);f.grow(said('third','end_turn'));await both(20);
  const result=d=>{const v=d.view(d.jobs.get(f.id));return [v.state,v.outcome,v.outcomeReason,v.result,d.jobs.get(f.id).cursor.offset];};
  assert.deepEqual(result(restarted),result(steady));
  assert.deepEqual(result(steady).slice(0,4),['delivered','completed','harness-end-turn','start first second third']);
});

test('100 watched jobs whose transcripts grow on every tick write at most 100 files per 30 s',async t=>{
  const f=await watched(t,{jobs:100}),d=f.open();
  await f.tickAt(d,0);
  const at=[];
  for(let secs=5;secs<=90;secs+=5) {
    const before=f.writes.length;f.grow(said('x')+returned);await f.tickAt(d,secs);
    at.push(f.writes.length-before);
  }
  // Six ticks are 30 s: every run of six writes each job once.
  for(let i=0;i+6<=at.length;i++)assert.equal(at.slice(i,i+6).reduce((a,b)=>a+b),100,`ticks ${i+1}..${i+6}: ${at}`);
});

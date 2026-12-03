// The durable agent outbox (plan it-3-outbox, REQ-6..REQ-13): a prompt with a requestId is journaled
// before it is typed, retried only when nothing was typed, and never sent twice. Fake ports, fake clock.
// Run with: node test/agent-outbox.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {AgentOutbox} from '../src/agent-outbox.js';
import {Delegations,traceCheckpoint,hash} from '../src/delegations.js';

const busy=()=>Object.assign(new Error('line busy'),{code:'input-line-busy',statusCode:409});
function fixture(t,overrides={}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-outbox-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const f={root,dir:path.join(root,'agent-outbox'),state:{target:'waiting'},identities:{parent:'p1',target:'t1'},calls:[],lock:false,claimed:new Set(),busyTargets:new Set(),
  impl:async()=>true,clock:1000};
 f.options={dir:f.dir,identity:id=>f.identities[id],state:async id=>f.state[id],now:()=>f.clock,
  assertWritable:()=>{if(f.lock)throw Object.assign(new Error('locked'),{code:'locked',statusCode:403})},
  claimedElsewhere:id=>f.claimed.has(id),targetBusy:id=>f.busyTargets.has(id),
  deliver:async(row,io)=>{f.calls.push({id:row.id,disk:readRow(f.dir,row.id)});return f.impl(row,io,f.calls.length)},...overrides};
 f.create=()=>new AgentOutbox(f.options);f.o=f.create();
 f.send=(over={},id=randomUUID(),text='review this')=>f.o.send('parent','target',{requestId:id,text,parentCli:'claude',targetCli:'claude',...over});
 f.time=n=>{f.clock=n};
 return f;
}
const readRow=(dir,id)=>{try{return JSON.parse(fs.readFileSync(path.join(dir,id+'.json'),'utf8'))}catch{return null}};
const tick=async f=>{await f.o.tick();await f.o.settled();};
const gate=()=>{let release;const p=new Promise(r=>release=r);return {p,release}};

test('a prompt with a requestId is journaled sending before the first attempt, then delivered',async t=>{
 const f=fixture(t);const id=randomUUID();
 const r=await f.send({},id);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].disk.state,'sending');assert.equal(f.calls[0].disk.attempts,1);assert.equal(f.calls[0].disk.text,'review this');
 assert.equal(f.calls[0].disk.version,1);assert.equal(f.calls[0].disk.expiresAt,1000+3600000);
 assert.deepEqual(r.delivery,{state:'delivered'});assert.equal(r.started,true);
 assert.equal(readRow(f.dir,id).state,'delivered');assert.equal(readRow(f.dir,id).answered,true);assert.ok(readRow(f.dir,id).endedAt);
});

test('a busy line queues the prompt: pending, answered, row kept',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};
 const id=randomUUID(),r=await f.send({},id);
 assert.deepEqual(r.delivery,{state:'pending',reason:'input-line-busy'});assert.equal(r.started,false);
 const disk=readRow(f.dir,id);assert.equal(disk.state,'pending');assert.equal(disk.answered,true);
 assert.equal(f.o.blockedOnBusyLine('parent','target'),true);assert.equal(f.o.blockedOnBusyLine('other','target'),false);
});

test('an untyped error outside the allowlist removes the unanswered row, gives the error, and the id can be re-sent',async t=>{
 for(const err of [new TypeError('boom'),Object.assign(new Error('x'),{statusCode:409,code:'codex-shared-delivery-pending'}),Object.assign(new Error('x'),{statusCode:409,code:'launch-refused'})]){
  const f=fixture(t);f.impl=async()=>{throw err};const id=randomUUID();
  await assert.rejects(()=>f.send({},id),e=>e===err);
  assert.equal(readRow(f.dir,id),null);assert.equal(f.o.claims(id),false);
  f.impl=async()=>true;const r=await f.send({},id);assert.equal(r.delivery.state,'delivered');
 }
});

test('an answered row that then fails untyped ends failed and a re-POST answers its state, never sends again',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 f.impl=async()=>{throw Object.assign(new Error('x'),{statusCode:409,code:'launch-refused'})};
 f.time(7000);await tick(f);
 const row=f.o.get(id,'parent');assert.equal(row.state,'failed');assert.equal(row.reason,'launch-refused');
 const again=await f.send({},id);assert.equal(again.delivery.state,'failed');assert.equal(f.calls.length,2);
});

test('a throw after committed() ends delivered, like the messenger helper',async t=>{
 const f=fixture(t);f.impl=async(row,io)=>{io.onCommitted();throw new Error('launch failed after commit')};
 const r=await f.send();assert.equal(r.delivery.state,'delivered');
});

test('a privacy-lock abort ends cancelled space-locked, is thrown to the caller and never replayed',async t=>{
 const f=fixture(t);f.impl=async()=>{throw Object.assign(new Error('locked'),{code:'locked',statusCode:403})};const id=randomUUID();
 await assert.rejects(()=>f.send({},id),{code:'locked'});
 const row=f.o.get(id,'parent');assert.equal(row.state,'cancelled');assert.equal(row.reason,'space-locked');
 f.impl=async()=>true;f.time(900000);await tick(f);assert.equal(f.calls.length,1);
 assert.equal((await f.send({},id)).delivery.state,'cancelled');assert.equal(f.calls.length,1);
});

test('retries skip locked spaces and non-resting targets, back off, and write sending before each attempt',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 assert.equal(f.o.get(id,'parent').attempts,1);
 f.time(5999);await tick(f);assert.equal(f.calls.length,1,'before the 5 s backoff');
 f.time(6000);f.lock=true;await tick(f);assert.equal(f.calls.length,1,'locked space: no attempt');assert.equal(f.o.get(id,'parent').attempts,1,'and none counted');
 f.lock=false;f.state.target='working';await tick(f);assert.equal(f.calls.length,1,'target not resting');
 f.state.target='waiting';f.busyTargets.add('target');await tick(f);assert.equal(f.calls.length,1,'another attempt holds the target');
 f.busyTargets.clear();await tick(f);assert.equal(f.calls.length,2);
 assert.equal(f.calls[1].disk.state,'sending');assert.equal(f.calls[1].disk.attempts,2);
 assert.equal(f.o.get(id,'parent').state,'pending');
 f.time(6000+14999);await tick(f);assert.equal(f.calls.length,2,'15 s backoff');
 f.time(6000+15000);await tick(f);assert.equal(f.calls.length,3);
 f.time(21000+59999);await tick(f);assert.equal(f.calls.length,3,'60 s backoff');
 f.time(21000+60000);await tick(f);assert.equal(f.calls.length,4);
 f.time(81000+60000);await tick(f);assert.equal(f.calls.length,5,'60 s is the cap');
 f.impl=async()=>true;f.time(141000+60000);await tick(f);assert.equal(f.o.get(id,'parent').state,'delivered');
});

test('a gone target is stale, and a real identity change is stale while a Vibe session id change is not',async t=>{
 let f=fixture(t);f.impl=async()=>{throw busy()};let id=randomUUID();await f.send({},id);
 f.state.target='unknown';f.time(7000);await tick(f);assert.equal(f.o.get(id,'parent').state,'stale');
 f=fixture(t);f.impl=async()=>{throw busy()};id=randomUUID();await f.send({},id);f.identities.target='t2';f.time(7000);await tick(f);assert.equal(f.o.get(id,'parent').state,'stale');
 f=fixture(t);f.impl=async()=>{throw busy()};f.identities.target=JSON.stringify({id:'t',sessionUuid:'a',name:'n'});id=randomUUID();
 await f.send({targetCli:'vibe'},id);f.identities.target=JSON.stringify({id:'t',sessionUuid:'b',name:'n'});
 f.impl=async()=>true;f.time(7000);await tick(f);assert.equal(f.o.get(id,'parent').state,'delivered');
 f=fixture(t);f.impl=async()=>{throw busy()};f.identities.target=JSON.stringify({id:'t',sessionUuid:'a'});id=randomUUID();
 await f.send({targetCli:'claude'},id);f.identities.target=JSON.stringify({id:'t',sessionUuid:'b'});f.time(7000);await tick(f);
 assert.equal(f.o.get(id,'parent').state,'stale','only a Cursor or Vibe session id is not identity');
});

test('the 60th failed attempt ends expired attempts-exhausted',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 f.o.rows.get(id).attempts=59;f.time(7000);await tick(f);
 const row=f.o.get(id,'parent');assert.equal(row.state,'expired');assert.equal(row.reason,'attempts-exhausted');assert.equal(row.attempts,60);
});

test('typed failures become submitted and are never retried; a restored sending row reads submitted before the first tick',async t=>{
 let f=fixture(t);f.impl=async()=>{throw Object.assign(new Error('x'),{typed:true,code:'input-not-confirmed',statusCode:409})};
 let id=randomUUID();let r=await f.send({},id);
 assert.deepEqual(r.delivery,{state:'submitted',reason:'input-not-confirmed'});f.time(900000);await tick(f);assert.equal(f.calls.length,1);
 // a typed error on a retry
 f=fixture(t);f.impl=async()=>{throw busy()};id=randomUUID();await f.send({},id);
 f.impl=async()=>{throw Object.assign(new Error('x'),{typed:true,code:'input-not-submitted'})};f.time(7000);await tick(f);
 assert.equal(f.o.get(id,'parent').state,'submitted');f.time(900000);await tick(f);assert.equal(f.calls.length,2);
 // a crash mid-attempt
 f=fixture(t);const hang=gate();f.impl=()=>hang.p;id=randomUUID();const pending=f.send({},id);
 assert.equal(readRow(f.dir,id).state,'sending');
 const restarted=f.create();assert.equal(restarted.get(id,'parent').state,'submitted');
 assert.equal(readRow(f.dir,id).state,'submitted');assert.ok(readRow(f.dir,id).endedAt);
 hang.release();await pending;
});

test('same requestId is idempotent, different text conflicts, concurrent same-id POSTs deduplicate',async t=>{
 const f=fixture(t);const id=randomUUID();
 const first=await f.send({},id);const second=await f.send({},id);
 assert.equal(f.calls.length,1);assert.equal(second.delivery.state,first.delivery.state);
 await assert.rejects(()=>f.send({},id,'different'),{code:'delegation-conflict'});
 const hang=gate();f.impl=()=>hang.p;const id2=randomUUID();
 const a=f.send({},id2),b=f.send({},id2);
 assert.equal((await b).delivery.state,'sending');
 await assert.rejects(()=>f.send({},id2,'other text'),{code:'delegation-conflict'});
 hang.release();assert.equal((await a).delivery.state,'delivered');assert.equal(f.calls.length,2);
});

test('an id held by the delegation store is refused with no row and no file',async t=>{
 const f=fixture(t);const id=randomUUID();f.claimed.add(id);
 await assert.rejects(()=>f.send({},id),{code:'delegation-conflict'});
 assert.equal(readRow(f.dir,id),null);assert.equal(f.calls.length,0);
});

function delegationsWith(f,outbox,over={}) {
 const file=path.join(f.root,'trace.jsonl');fs.writeFileSync(file,'');
 return new Delegations({dir:path.join(f.root,'delegations'),identity:id=>f.identities[id],state:async id=>f.state[id],assertWritable:()=>{},now:()=>f.clock,
  prepare:async()=>({cli:'claude',expectedText:'x',cursor:traceCheckpoint(file)}),dispatch:async(j,p)=>{j.expectedHash=hash(p)},notify:async()=>({ok:true}),
  claimedElsewhere:id=>outbox.claims(id),attemptingElsewhere:id=>outbox.attempting(id),...over});
}
test('ids cannot collide with delegation jobs, even for a plain prompt racing a notify POST in flight',async t=>{
 // plain prompt in flight first
 let f=fixture(t);let hang=gate();f.impl=()=>hang.p;let id=randomUUID();let d=delegationsWith(f,f.o);f.options.claimedElsewhere=x=>d.claims(x);
 let prompt=f.send({},id);
 await assert.rejects(()=>d.create('parent','target',{requestId:id,text:'review'}),{code:'delegation-conflict'});
 hang.release();await prompt;
 // notify create in flight first
 f=fixture(t);hang=gate();id=randomUUID();
 d=delegationsWith(f,f.o,{prepare:async()=>{await hang.p;return {cli:'claude',expectedText:'x',cursor:{file:null}}}});f.o.claimedElsewhere=x=>d.claims(x);
 const notify=d.create('parent','target',{requestId:id,text:'review'});
 await assert.rejects(()=>f.send({},id),{code:'delegation-conflict'});
 assert.equal(readRow(f.dir,id),null);hang.release();await notify;
 // after the outbox row ended, a delegation job with that id is still refused while the row exists, taken once pruned
 f=fixture(t);id=randomUUID();d=delegationsWith(f,f.o);await f.send({},id);
 await assert.rejects(()=>d.create('parent','target',{requestId:id,text:'review'}),{code:'delegation-conflict'});
 f.time(1000+86400000+1);await tick(f);assert.equal(f.o.claims(id),false);
 assert.equal((await d.create('parent','target',{requestId:id,text:'review'})).id,id);
});

test('a notify re-dispatch holding the target blocks the outbox attempt and the reverse',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 const d=delegationsWith(f,f.o);
 assert.equal(d.attemptingElsewhere('target'),false);
 f.options.targetBusy=x=>d.creating.has(x);f.o.targetBusy=f.options.targetBusy;d.creating.set('target',{id:'x'});
 f.impl=async()=>true;f.time(7000);await tick(f);assert.equal(f.calls.length,1);
 d.creating.delete('target');await tick(f);assert.equal(f.calls.length,2);
 const hang=gate();f.impl=()=>hang.p;const id2=randomUUID(),p=f.send({targetCli:'claude'},id2);
 assert.equal(f.o.attempting('target'),true);hang.release();await p;assert.equal(f.o.attempting('target'),false);
});

test('non-uuid requestIds are refused 400 and no file is written',async t=>{
 const f=fixture(t);
 for(const bad of ['../../etc/passwd','not-a-uuid','',' ',null,42,'A'.repeat(36),randomUUID()+'/x']){
  await assert.rejects(()=>f.send({},bad),{statusCode:400,code:'invalid-input'});
  assert.throws(()=>f.o.get(bad,'parent'),{statusCode:400});
  assert.throws(()=>f.o.cancel(bad,'parent'),{statusCode:400});
 }
 assert.deepEqual(fs.readdirSync(f.dir),[]);assert.equal(f.calls.length,0);
});

test('a journal with a non-uuid file name, wrong id or version fails the whole load',async t=>{
 const f=fixture(t);const id=randomUUID();await f.send({},id);
 fs.writeFileSync(path.join(f.dir,randomUUID()+'.json'),JSON.stringify({version:1,id:randomUUID(),state:'pending'}));
 assert.throws(()=>f.create());
 fs.rmSync(f.dir,{recursive:true});fs.mkdirSync(f.dir);
 fs.writeFileSync(path.join(f.dir,id+'.json'),'{not json');assert.throws(()=>f.create());
});

test('rows expire after 1 h; caps refuse with outbox-limit; terminal rows are pruned 24 h after they ended; an id re-sent after prune is new work',async t=>{
 let f=fixture(t);f.impl=async()=>{throw busy()};let id=randomUUID();await f.send({},id);
 f.time(1000+3600000-1);await tick(f);assert.equal(f.o.get(id,'parent').state,'pending');
 f.time(1000+3600000);await tick(f);assert.equal(f.o.get(id,'parent').state,'expired');
 f.time(1000+3600000+86400000-1);await tick(f);assert.ok(readRow(f.dir,id));
 f.time(1000+3600000+86400000);await tick(f);assert.equal(readRow(f.dir,id),null);assert.equal(f.o.claims(id),false);
 f.impl=async()=>true;const calls=f.calls.length;assert.equal((await f.send({},id)).delivery.state,'delivered');assert.equal(f.calls.length,calls+1);
 // caps
 f=fixture(t);f.impl=async()=>{throw busy()};
 for(let i=0;i<100;i++)await f.send({},randomUUID());
 await assert.rejects(()=>f.send({},randomUUID()),{code:'outbox-limit',statusCode:409});
 const row=[...f.o.rows.values()][0];await f.o.cancel(row.id,'parent');
 await f.send({},randomUUID()); // a terminal row frees an active slot
 f=fixture(t);f.impl=async()=>true;
 for(let i=0;i<10000;i++)f.o.rows.set('r'+i,{id:'r'+i,state:'delivered'});
 await assert.rejects(()=>f.send({},randomUUID()),{code:'outbox-limit'});
});

test('the parent reads and cancels its pending row; others get 404; cancel of a sending row is 409 outbox-busy; terminal cancel returns the row',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 assert.equal(f.o.get(id,'parent').state,'pending');assert.throws(()=>f.o.get(id,'stranger'),{statusCode:404});
 assert.throws(()=>f.o.cancel(id,'stranger'),{statusCode:404});
 assert.equal(f.o.cancel(id,'parent').state,'cancelled');assert.equal(f.o.cancel(id,'parent').state,'cancelled');
 f.impl=async()=>true;f.time(900000);await tick(f);assert.equal(f.calls.length,1,'a cancelled row is never attempted');
 const hang=gate();f.impl=()=>hang.p;const id2=randomUUID(),p=f.send({},id2);
 assert.throws(()=>f.o.cancel(id2,'parent'),{statusCode:409,code:'outbox-busy'});
 hang.release();await p;assert.equal(f.o.cancel(id2,'parent').state,'delivered');
 assert.deepEqual(Object.keys(f.o.get(id2,'parent')).sort(),['attempts','expiresAt','id','lastAttemptAt','reason','state']);
});

test('the expiry sweep and the tick skip a sending row, and a restored sending row is submitted before the tick',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 const hang=gate();f.impl=()=>hang.p;f.time(7000);await f.o.tick();
 assert.equal(f.o.get(id,'parent').state,'sending');
 f.time(7000+3600000);await f.o.tick(); // past the TTL, but 5 min deadline not yet judged here
 assert.notEqual(f.o.get(id,'parent').state,'expired');
 hang.release();await f.o.settled();
});

test('a cancel during the tick\'s awaited resting check wins and nothing is typed',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 const resting=gate();f.state=new Proxy({},{get:()=>undefined});f.options.state=null;
 f.o.state=async()=>{await resting.p;return 'waiting'};f.impl=async()=>true;f.time(7000);
 const running=f.o.tick();f.o.cancel(id,'parent');resting.release();await running;await f.o.settled();
 assert.equal(f.calls.length,1);assert.equal(f.o.get(id,'parent').state,'cancelled');
});

test('the settle step leaves a cancelled or timed-out row untouched and never throws; a settle that throws leaves submitted, never sending',async t=>{
 // late settle after the 5 min deadline moved the row to submitted
 let f=fixture(t);let hang=gate();f.impl=()=>hang.p;let id=randomUUID();let p=f.send({},id).catch(()=>{});
 f.time(1000+300000);await f.o.tick();
 assert.equal(f.o.get(id,'parent').state,'submitted');assert.equal(readRow(f.dir,id).reason,'attempt-timeout');
 hang.release();await p;assert.equal(f.o.get(id,'parent').state,'submitted');
 // late settle finding a cancelled row
 f=fixture(t);f.impl=async()=>{throw busy()};id=randomUUID();await f.send({},id);
 hang=gate();f.impl=async()=>{await hang.p;return true};f.time(7000);await f.o.tick();
 f.o.rows.get(id).state='cancelled';hang.release();await f.o.settled();assert.equal(f.o.get(id,'parent').state,'cancelled');
 // a failed save while settling
 f=fixture(t);id=randomUUID();let saves=0;const realSave=f.o.save.bind(f.o);
 f.o.save=row=>{if(row.state==='delivered'||row.state==='pending')throw new Error('disk full');return realSave(row)};
 await f.send({},id).catch(()=>{});
 assert.equal(f.o.rows.get(id).state,'submitted');assert.equal(f.o.rows.get(id).reason,'attempt-failed');
 // and cancel and the cap are free again
 assert.equal(f.o.cancel(id,'parent').state,'submitted');void saves;
});

test('a hung attempt ages out after 5 min while later ticks keep expiring, pruning and attempting other rows',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};
 const hungId=randomUUID(),otherId=randomUUID(),oldId=randomUUID();
 f.state.other='waiting';f.identities.other='o1';
 await f.send({},hungId);await f.o.send('parent','other',{requestId:otherId,text:'x',parentCli:'claude',targetCli:'claude'});await f.send({},oldId);
 f.o.rows.get(oldId).state='delivered';f.o.rows.get(oldId).endedAt=1000-86400000-1;f.o.save(f.o.rows.get(oldId));
 const hang=gate();f.impl=async row=>{if(row.id===hungId)await hang.p;return true};
 f.time(7000);await f.o.tick();await new Promise(r=>setImmediate(r));
 assert.equal(f.o.get(otherId,'parent').state,'delivered','other rows proceed while one hangs');
 assert.equal(f.o.rows.has(oldId),false,'prune ran');
 f.time(7000+299999);await f.o.tick();assert.equal(f.o.get(hungId,'parent').state,'sending');
 f.time(7000+300000);await f.o.tick();assert.equal(f.o.get(hungId,'parent').state,'submitted');
 assert.equal(f.o.attempting('target'),false,'the timed-out attempt no longer holds the target');
 hang.release();await f.o.settled();
});

test('a corrupt agent-outbox file fails the outbox load without touching the delegation store, and the reverse',async t=>{
 const f=fixture(t);fs.mkdirSync(f.dir,{recursive:true});fs.writeFileSync(path.join(f.dir,randomUUID()+'.json'),'garbage');
 assert.throws(()=>new AgentOutbox(f.options));
 const d=delegationsWith(f,{claims:()=>false,attempting:()=>false});assert.ok(d);
 const g=fixture(t);const bad=randomUUID();fs.mkdirSync(path.join(g.root,'delegations'),{recursive:true});fs.writeFileSync(path.join(g.root,'delegations',bad+'.json'),'garbage');
 assert.throws(()=>delegationsWith(g,g.o));
 assert.equal((await g.send()).delivery.state,'delivered');
});

test('one attempt per target: a fast-path POST is queued, not typed, while a tick attempt on the target is in flight',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const a=randomUUID(),b=randomUUID(),c=randomUUID();await f.send({},a);
 const hang=gate();f.impl=async row=>{if(row.id===a)await hang.p;return true};
 f.time(7000);await f.o.tick();assert.equal(f.o.get(a,'parent').state,'sending');assert.equal(f.o.attempting('target'),true);
 const calls=f.calls.length;
 const queued=await f.send({},b);
 assert.deepEqual(queued.delivery,{state:'pending',reason:'delegation-busy'});assert.equal(f.calls.length,calls,'B was typed while A was in flight');
 assert.equal(readRow(f.dir,b).state,'pending');assert.equal(readRow(f.dir,b).answered,true);assert.equal(f.o.attempting('target'),true);
 await f.send({},c);
 f.time(7000+100000);await f.o.tick();assert.equal(f.calls.length,calls,'the next tick does not type B or C early');assert.equal(f.o.attempting('target'),true);
 hang.release();await f.o.settled();assert.equal(f.o.attempting('target'),false,'free only after A settles');
 assert.equal(f.o.get(a,'parent').state,'delivered');
 await tick(f);assert.equal(f.calls.length,calls+1,'one queued row at a time');
});

test('a settling attempt releases only its own claim on the target',async t=>{
 const f=fixture(t);const x={id:'x',targetId:'T'},y={id:'y',targetId:'T'};
 f.o.mark(x);f.o.mark(y);f.o.unmark(x);assert.equal(f.o.attempting('T'),true);f.o.unmark(y);assert.equal(f.o.attempting('T'),false);
});

test('a cancel whose save fails answers the error and leaves the row pending in memory and on disk',async t=>{
 const f=fixture(t);f.impl=async()=>{throw busy()};const id=randomUUID();await f.send({},id);
 const real=f.o.save.bind(f.o);f.o.save=()=>{throw new Error('disk full')};
 assert.throws(()=>f.o.cancel(id,'parent'),/disk full/);
 assert.equal(f.o.get(id,'parent').state,'pending');assert.equal(readRow(f.dir,id).state,'pending');assert.equal(f.o.rows.get(id).endedAt,undefined);
 f.o.save=real;assert.equal(f.o.cancel(id,'parent').state,'cancelled');assert.equal(readRow(f.dir,id).state,'cancelled');
});

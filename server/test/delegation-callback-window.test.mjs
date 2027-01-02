// Every outcome opens its 24 h callback window once, whoever set it: a transcript scan, the tick itself, or an
// older version whose journal has an outcome and no `outcomeAt` (plan F2).
// Run with: node test/delegation-callback-window.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {Delegations,hash,traceCheckpoint} from '../src/delegations.js';

const DAY=86400000,T0=1000;
const said={type:'assistant',message:{content:[{type:'text',text:'Review ready'}],stop_reason:'end_turn'}};
const started={type:'assistant',message:{content:[{type:'text',text:'working'}],stop_reason:'tool_use'}};

function fixture(t,{cli='claude',chat}={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-window-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'trace.jsonl');fs.writeFileSync(file,'');
  const state={parent:'working',target:'waiting'},identities={parent:'p1',target:'t1'},clock={now:T0},sent={n:0};
  const append=r=>fs.appendFileSync(file,JSON.stringify(r)+'\n');
  const options={dir:path.join(root,'journal'),identity:id=>identities[id],state:async id=>state[id],assertWritable:()=>{},now:()=>clock.now,
    prepare:async()=>({cli,expectedText:'placeholder',cursor:{...await traceCheckpoint(file),...(chat?{chat}:{})}}),
    dispatch:async(j,payload)=>{j.expectedHash=hash(payload);append(cli==='cursor'?{role:'user',message:{content:payload}}:{type:'user',message:{content:payload}});},
    cursorChat:async()=>'another-chat',notify:async()=>{sent.n++;return {ok:true};}};
  const d=new Delegations(options);
  const start=async()=>(await d.create('parent','target',{requestId:randomUUID(),text:'review'})).id;
  const disk=id=>JSON.parse(fs.readFileSync(path.join(options.dir,id+'.json'),'utf8'));
  const tickAt=async(at,store=d)=>{clock.now=at;await store.tick();await Promise.all(store.inflight);};
  return {d,options,state,identities,clock,sent,append,start,disk,tickAt,open:()=>new Delegations(options)};
}
const LATE=T0+DAY-1000; // just before the job's own expiry
const window=(f,id,at)=>{const j=f.disk(id);assert.deepEqual([j.evidence.outcomeAt,j.expiresAt],[at,at+DAY]);};

test('a job that finishes just before its expiry while the parent works is delivered later',async t=>{
  const f=fixture(t),id=await f.start();f.append(said);
  await f.tickAt(LATE);window(f,id,LATE);
  await f.tickAt(T0+DAY+5000);assert.equal(f.d.get(id,'parent').state,'watching','expired while its callback was owed');
  window(f,id,LATE); // not extended again
  f.state.parent='waiting';await f.tickAt(T0+DAY+10000);
  assert.deepEqual([f.d.get(id,'parent').state,f.d.get(id,'parent').outcome,f.sent.n],['delivered','completed',1]);
});

test('a scan outcome still owed after its window ends expired with callback-undelivered',async t=>{
  const f=fixture(t),id=await f.start();f.append(said);
  await f.tickAt(LATE);await f.tickAt(LATE+DAY+1);
  const v=f.d.get(id,'parent');
  assert.deepEqual([v.state,v.reason,v.outcome,f.sent.n],['expired','callback-undelivered','completed',0]);
});

test('the last look at a gone target opens the window too',async t=>{
  const f=fixture(t),id=await f.start();f.append(said);f.identities.target='t2';
  await f.tickAt(LATE);window(f,id,LATE);
});

for(const [reason,arrange,options] of [
  ['input-required',f=>{f.append(started);f.state.target='input-required';}],
  ['process-stopped-without-result',f=>{f.append(started);f.state.target='stopped';}],
  ['target-chat-changed',()=>{},{cli:'cursor',chat:'first-chat'}],
]) test(`${reason}, written by the tick itself, opens the window`,async t=>{
  const f=fixture(t,options),id=await f.start();arrange(f);
  await f.tickAt(LATE);
  assert.equal(f.disk(id).evidence.reason,reason);window(f,id,LATE);
});

test('an outcome an older version wrote without outcomeAt gets one window, never a second',async t=>{
  const f=fixture(t),id=await f.start(),file=path.join(f.options.dir,id+'.json'),j=f.disk(id);
  j.state='ready';j.evidence={...j.evidence,outcome:'completed',reason:'harness-end-turn'};
  fs.writeFileSync(file,JSON.stringify(j));
  const d=f.open();
  await f.tickAt(LATE,d);window(f,id,LATE);
  await f.tickAt(LATE+60000,d);await f.tickAt(LATE+120000,f.open());window(f,id,LATE);
  const last=f.open();await f.tickAt(LATE+DAY+1,last);
  assert.deepEqual([last.get(id,'parent').state,last.get(id,'parent').reason],['expired','callback-undelivered']);
});

test('a loaded outcome without outcomeAt that is already past its expiry is not revived',async t=>{
  const f=fixture(t),id=await f.start(),file=path.join(f.options.dir,id+'.json'),j=f.disk(id);
  j.state='ready';j.evidence={...j.evidence,outcome:'completed',reason:'harness-end-turn'};
  fs.writeFileSync(file,JSON.stringify(j));f.state.parent='waiting';
  const d=f.open();await f.tickAt(T0+DAY+1,d);
  assert.deepEqual([d.get(id,'parent').state,d.get(id,'parent').reason,f.sent.n],['expired','callback-undelivered',0]);
});

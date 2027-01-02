import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import fsp from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {Delegations,consumeEvidence,hash,traceCheckpoint,delegationSupported,notifyClaudeOnce,delegationResultText} from '../src/delegations.js';
import {logStartFailure} from '../src/delegation-dispatch.js';
const input=text=>({type:'user',message:{content:text}});
const answer=(text='Review ready',reason='end_turn')=>({type:'assistant',message:{content:[{type:'text',text}],stop_reason:reason}});
function fixture(t,overrides={}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-delegation-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'trace.jsonl');fs.writeFileSync(file,JSON.stringify(answer('old answer'))+'\n');
 const state={parent:'working',target:'waiting'}, identities={parent:'p1',target:'t1'};let now=1000,dispatches=0,notifications=0,lock=false;
 const append=r=>fs.appendFileSync(file,JSON.stringify(r)+'\n');
 const options={dir:path.join(root,'journal'),identity:id=>identities[id],state:async id=>state[id],assertWritable:()=>{if(lock)throw Error('locked')},now:()=>now,
  prepare:async()=>({cli:'claude',expectedText:'placeholder',cursor:await traceCheckpoint(file)}),
  dispatch:async(j,payload)=>{dispatches++;j.expectedHash=hash(payload);append(input(payload));},
  notify:async()=>{notifications++;return {ok:true,queued:true,queuedSubmissionId:'native-ack'}},...overrides};
 const create=()=>new Delegations(options);const d=create();
 return {d,create,options,file,state,identities,append,counts:()=>({dispatches,notifications}),time:n=>{now=n},lock:v=>{lock=v}};
}
async function start(f,id=randomUUID()){const result=await f.d.create('parent','target',{requestId:id,text:'review'});return result.id;}

test('exact exchange and terminal text, not waiting, old output, tool data or intermediate text',async t=>{
 const f=fixture(t);const id=await start(f);await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,null);
 f.append({type:'user',message:{content:[{type:'tool_result',content:'end_turn: result ready'}]}});
 f.append(answer('Working on it','tool_use'));await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,null);
 f.append(answer('The review is done'));await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,'completed');assert.equal(f.counts().notifications,0);
 f.state.parent='waiting';await Promise.all([f.d.tick(),f.d.tick()]);assert.equal(f.counts().notifications,1);assert.equal(f.d.get(id,'parent').state,'delivered');
 await f.create().tick();assert.equal(f.counts().notifications,1);
});
test('retry idempotency and restart during initial dispatch never paste twice',async t=>{
 const f=fixture(t,{dispatch:async()=>{throw Error('lost ack')}});const id=await start(f);
 assert.equal(f.d.get(id,'parent').state,'dispatch-uncertain');
 await f.d.create('parent','target',{requestId:id,text:'review'});
 const resumed=f.create();await resumed.tick();assert.equal(resumed.get(id,'parent').state,'dispatch-uncertain');
 await assert.rejects(()=>resumed.create('parent','target',{requestId:id,text:'changed'}),{code:'delegation-conflict'});
});
test('notification crash retry uses the same receipt UUID, not a new callback',async t=>{
 const seen=[];const f=fixture(t,{notify:async j=>{seen.push(j.callbackId);return {ok:true,repeated:seen.length>1}}});
 const id=await start(f);f.append(answer());f.state.parent='waiting';await f.d.tick();
 const j=f.d.jobs.get(id);j.state='notifying';f.d.save(j);await f.create().tick();assert.equal(seen.length,2);assert.equal(seen[0],seen[1]);
});
test('uncertain notification acknowledgement is durable and never replayed',async t=>{
 let calls=0;const f=fixture(t,{notify:async()=>{calls++;throw Object.assign(Error(),{code:'codex-send-uncertain'})}});
 const id=await start(f);f.append(answer());f.state.parent='waiting';await f.d.tick();await f.create().tick();
 assert.equal(calls,1);assert.equal(f.d.get(id,'parent').state,'notification-uncertain');
});
test('blocked, failed, and displaced exchanges are not completed',async t=>{
 for(const [state,record,outcome] of [['input-required',null,'blocked'],['stopped',null,'failed'],['waiting',input('unrelated new prompt'),'uncertain']]){
  const f=fixture(t);const id=await start(f);f.state.target=state;if(record)f.append(record);await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,outcome);
 }
});
test('privacy lock, expired or remapped parent and cancellation suppress wakeups',async t=>{
 for(const mode of ['lock','expired','remap','cancel']){
  const f=fixture(t);const id=await start(f);f.append(answer());
  // A job with no outcome at expiry now resolves and notifies (REQ-5, covered below); an outcome nobody collected lapses with its own callback window.
  if(mode==='expired')await f.d.tick();
  f.state.parent='waiting';
  if(mode==='lock')f.lock(true);if(mode==='expired')f.time(90000000);if(mode==='remap')f.identities.parent='p2';if(mode==='cancel')f.d.cancel(id,'parent');
  await f.d.tick();assert.equal(f.counts().notifications,0,mode);
 }
});
test('concurrent retry, duplicate target, and delegation cycles are refused before effect',async t=>{
 let release;const barrier=new Promise(r=>release=r);const f=fixture(t);const original=f.options.prepare;f.d.prepare=async(...args)=>{await barrier;return original(...args)};
 const id=randomUUID(),first=f.d.create('parent','target',{requestId:id,text:'review'});
 await assert.rejects(()=>f.d.create('parent','target',{requestId:id,text:'review'}),{code:'delegation-busy'});release();await first;
 await assert.rejects(()=>f.d.create('parent','target',{requestId:randomUUID(),text:'more'}),{code:'delegation-busy'});
 await assert.rejects(()=>f.d.create('target','parent',{requestId:randomUUID(),text:'loop'}),{code:'delegation-busy'});
 assert.equal(f.counts().dispatches,1);
});
test('partial records survive restart; rotated traces fail closed',async t=>{
 const f=fixture(t),id=await start(f);await f.d.tick();const line=JSON.stringify(answer());fs.appendFileSync(f.file,line.slice(0,10));await f.d.tick();
 assert.equal(f.d.get(id,'parent').outcome,null);fs.appendFileSync(f.file,line.slice(10)+'\n');const resumed=f.create();await resumed.tick();assert.equal(resumed.get(id,'parent').outcome,'completed');
 const f2=fixture(t),id2=await start(f2);fs.renameSync(f2.file,f2.file+'.old');fs.writeFileSync(f2.file,'');await f2.d.tick();assert.equal(f2.d.get(id2,'parent').outcome,'uncertain');
});
for (const phase of ['final','final_answer']) test('Codex '+phase+' needs matched input and same native completion',()=>{
 const e={},expected=hash('exact');const feed=r=>consumeEvidence(e,r,expected,'codex');
 feed({type:'event_msg',payload:{type:'task_started',turn_id:'turn'}});
 feed({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'exact'}]}});
 feed({type:'turn_context',payload:{turn_id:'turn'}});
 feed({type:'response_item',payload:{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'intermediate'}]}});
 assert.equal(e.outcome,undefined);
 feed({type:'response_item',payload:{type:'message',role:'assistant',phase,content:[{type:'output_text',text:'done'}]}});
 feed({type:'event_msg',payload:{type:'task_complete',turn_id:'wrong'}});assert.equal(e.outcome,undefined);
 feed({type:'event_msg',payload:{type:'task_complete',turn_id:'turn'}});assert.equal(e.outcome,'completed');
});
test('foreign source cannot read or cancel a follow-up',async t=>{
 const f=fixture(t),id=await start(f);assert.throws(()=>f.d.get(id,'other'),{code:'not-found'});assert.throws(()=>f.d.cancel(id,'other'),{code:'not-found'});
});

test('Claude bracketed paste is matched as a whole; quoted or mismatched wrappers are not',()=>{
 const expected='[message from parent:] review\n\n[AM delegation 123]';
 for(const [text,match] of [[`\n\n<pasted_content id="0040">\n${expected}\n</pasted_content id="0040">\n`,true],
  [`\n\n<pasted_content id="7f31">\n${expected}\n</pasted_content id="7f31">\n`,true],
  [`<pasted_content id="dfa5">\n${expected}\n</pasted_content id="dfa5">`,true],
  [`<pasted_content id="7f3g">\n${expected}\n</pasted_content id="7f3g">`,false],
  [`quoted: ${expected}`,false],[`<pasted_content id="0040">\n${expected}\n</pasted_content id="0041">`,false]]){
  const e={};consumeEvidence(e,input(text),hash(expected),'claude');assert.equal(!!e.matched,match);
 }
});

test('cancellation during an asynchronous parent check cannot be overwritten by notification',async t=>{
 const f=fixture(t),id=await start(f);f.append(answer());f.state.parent='waiting';
 let release,entered;const pending=new Promise(r=>release=r),seen=new Promise(r=>entered=r);
 f.d.state=async sid=>{if(sid==='parent'){entered();await pending;}return f.state[sid]};
 const ticking=f.d.tick();await seen;f.d.cancel(id,'parent');release();await ticking;
 assert.equal(f.counts().notifications,0);assert.equal(f.d.get(id,'parent').state,'cancelled');
});

test('uncertain recovery or mismatched restored settings never becomes an automatic second attempt',async t=>{
 for(const code of ['codex-recovery-uncertain','codex-recovery-review']){
  let count=0;const f=fixture(t,{notify:async()=>{count++;throw Object.assign(Error(),{code})}});
  const id=await start(f);f.append(answer());f.state.parent='unloaded';await f.d.tick();await f.create().tick();
  assert.equal(count,1);assert.match(f.d.get(id,'parent').state,/^notification-(uncertain|review)$/);
 }
});


test('cancellation during target observation or scan stays terminal across restart',async t=>{
 for(const boundary of ['target','scan']){
  const f=fixture(t),id=await start(f);f.state.parent='waiting';
  let release,entered;const pending=new Promise(r=>release=r),seen=new Promise(r=>entered=r);
  if(boundary==='target')f.d.state=async sid=>{if(sid==='target'){entered();await pending;}return f.state[sid]};
  else {const scan=f.d.scan;f.d.scan=async j=>{await scan(j);entered();await pending;};}
  const ticking=f.d.tick();await seen;f.d.cancel(id,'parent');release();await ticking;
  assert.equal(f.d.get(id,'parent').state,'cancelled',boundary);
  f.append(answer());await f.create().tick();assert.equal(f.counts().notifications,0,boundary);
 }
});
test('reused Claude child correlates each request and treats a scope update as uncertain, never completed',async t=>{
 const f=fixture(t);f.state.parent='waiting';
 const first=await start(f);f.append(answer('first run'));await f.d.tick();assert.equal(f.d.get(first,'parent').state,'delivered');
 const second=await start(f);await f.d.tick();assert.equal(f.d.get(second,'parent').outcome,null);
 f.append(answer('tool gap','tool_use'));await f.d.tick();assert.equal(f.counts().notifications,1);
 f.append(input('new scope from another input'));f.append(answer('answer to updated scope'));
 await f.d.tick();assert.equal(f.d.get(second,'parent').outcome,'uncertain');assert.equal(f.d.get(second,'parent').reason,'another-user-input');
 assert.equal(f.d.get(second,'parent').state,'delivered');assert.equal(f.counts().notifications,2);
 await f.create().tick();assert.equal(f.counts().notifications,2);
});
test('archiving a parent during observation invalidates callback instead of retrying forever',async t=>{
 const f=fixture(t);const id=await start(f);f.append(answer());f.state.parent='waiting';
 f.options.identity=()=>{throw Object.assign(Error('archived'),{code:'codex-sender-archived'});};
 const restored=f.create();await restored.tick();assert.equal(restored.get(id,'parent').state,'stale');assert.equal(f.counts().notifications,0);
});

const sharedOf=s=>s.shared===true;
test('notify is capability based: a promptable parent and a transcript-tier target',()=>{
 const claude={id:'c',cli:'claude'},cursor={id:'u',cli:'cursor'},codex={id:'x',cli:'codex',shared:true},local={id:'y',cli:'codex'};
 assert.equal(delegationSupported(codex,claude,sharedOf),true);
 assert.equal(delegationSupported(codex,{...codex,id:'z'},sharedOf),true);
 assert.equal(delegationSupported(codex,cursor,sharedOf),true);
 assert.equal(delegationSupported(claude,cursor,sharedOf),true);
 assert.equal(delegationSupported(claude,claude,sharedOf),true); // capability only; delegation-self still refuses a self-target at create
 assert.equal(delegationSupported(claude,codex,sharedOf),true);
 assert.equal(delegationSupported(cursor,cursor,sharedOf),true);
 assert.equal(delegationSupported(local,cursor,sharedOf),true);
 assert.equal(delegationSupported(claude,local,sharedOf),true); // a non-shared Codex pane is a state-tier target, accepted since it-5
 assert.equal(delegationSupported(null,cursor,sharedOf),false);
});

test('a self-target is still refused by the create-time check, though the capability rule allows claude→claude',async t=>{
 const f=fixture(t);
 await assert.rejects(()=>f.d.create('parent','parent',{requestId:randomUUID(),text:'x'}),e=>e.code==='delegation-self');
});

const cursorUser=text=>({role:'user',message:{content:[{type:'text',text:`<timestamp>Tuesday, Nov 3, 2026, 5:44 PM (UTC)</timestamp>\n<user_query>\n${text}\n</user_query>`}]}});
const cursorAssistant=text=>({role:'assistant',message:{content:[{type:'text',text}]}});
function cursorHarness(t){
 const f=fixture(t);let payload='',dispatches=0;
 const write=records=>{
  const next=f.file+'.next';
  fs.writeFileSync(next,records.map(r=>JSON.stringify(r)).join('\n')+'\n');
  fs.renameSync(next,f.file);
 };
 f.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:await traceCheckpoint(f.file)});
 f.d.dispatch=async(j,text)=>{dispatches++;payload=text;j.expectedHash=hash(text);write([cursorUser(text)]);};
 return {f,write,payload:()=>payload,dispatches:()=>dispatches};
}

test('Cursor user_query matches the dispatched text; a quote or an earlier turn_ended does not',()=>{
 const prompt='[message from parent:] review\n\n[AM delegation 123]',expected=hash(prompt),e={};
 const wrapped=`<timestamp>Tuesday, Nov 3, 2026, 5:44 PM (UTC)</timestamp>\n<user_query>\n${prompt}\n</user_query>`;
 consumeEvidence(e,{type:'turn_ended',status:'success'},expected,'cursor');
 consumeEvidence(e,{role:'assistant',message:{content:[{type:'text',text:'stale'}]}},expected,'cursor');
 assert.equal(e.matched,undefined);assert.equal(e.outcome,undefined);
 consumeEvidence(e,{role:'user',message:{content:[{type:'text',text:`quoted: ${prompt}`}]}},expected,'cursor');
 assert.equal(!!e.matched,false);
 consumeEvidence(e,{role:'user',message:{content:[{type:'text',text:wrapped}]}},expected,'cursor');
 assert.equal(e.matched,true);
 consumeEvidence(e,{role:'assistant',message:{content:[{type:'text',text:'ready'},{type:'tool_use',name:'Shell',input:{command:'ls'}}]}},expected,'cursor');
 assert.equal(e.outcome,undefined);
 consumeEvidence(e,{type:'turn_ended',status:'success'},expected,'cursor');
 assert.equal(e.outcome,'completed');assert.equal(e.reason,'harness-turn-ended');assert.equal(e.answer,'ready');
});

test('Cursor rewrite completes on turn_ended; displacement, failure, and a vanished turn do not',async t=>{
 const c=cursorHarness(t),id=await start(c.f);
 await c.f.d.tick();assert.equal(c.f.d.get(id,'parent').outcome,null);
 c.write([cursorUser(c.payload()),cursorAssistant('working'),{role:'assistant',message:{content:[{type:'tool_use',name:'Shell',input:{command:'ls'}}]}}]);
 await c.f.d.tick();assert.equal(c.f.d.get(id,'parent').outcome,null,'tool text is not a final');
 c.write([
  cursorUser('older'),cursorAssistant('OLD'),{type:'turn_ended',status:'success'},
  cursorUser(c.payload()),cursorAssistant('The review is done'),{type:'turn_ended',status:'success'},
  cursorUser('after'),cursorAssistant('later'),{type:'turn_ended',status:'success'},
 ]);
 c.f.state.parent='waiting';await c.f.d.tick();
 const done=c.f.d.get(id,'parent');
 assert.equal(done.outcome,'completed');assert.equal(done.reason,'harness-turn-ended');assert.equal(done.result,'The review is done');
 assert.equal(done.state,'delivered');assert.equal(c.f.counts().notifications,1);

 const displaced=cursorHarness(t),id2=await start(displaced.f);
 displaced.write([cursorUser(displaced.payload()),cursorUser('new scope'),cursorAssistant('answer to updated scope'),{type:'turn_ended',status:'success'}]);
 await displaced.f.d.tick();
 assert.equal(displaced.f.d.get(id2,'parent').outcome,'uncertain');
 assert.equal(displaced.f.d.get(id2,'parent').reason,'another-user-input');

 const noText=cursorHarness(t),id3=await start(noText.f);
 noText.write([cursorUser(noText.payload()),{role:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{path:'/work/README.md'}}]}},{type:'turn_ended',status:'success'}]);
 await noText.f.d.tick();
 assert.equal(noText.f.d.get(id3,'parent').outcome,'uncertain');assert.equal(noText.f.d.get(id3,'parent').reason,'no-final-result');

 const failed=cursorHarness(t),id4=await start(failed.f);
 failed.write([cursorUser(failed.payload()),cursorAssistant('partial'),{type:'turn_ended',status:'error'}]);
 await failed.f.d.tick();
 assert.equal(failed.f.d.get(id4,'parent').outcome,'failed');assert.equal(failed.f.d.get(id4,'parent').reason,'harness-turn-failed');

 const unmarked=cursorHarness(t),id5=await start(unmarked.f);
 unmarked.write([cursorUser(unmarked.payload()),cursorAssistant('done'),{type:'turn_ended'}]);
 await unmarked.f.d.tick();
 assert.equal(unmarked.f.d.get(id5,'parent').outcome,'completed');assert.equal(unmarked.f.d.get(id5,'parent').reason,'harness-turn-ended');

 const blocked=cursorHarness(t),id6=await start(blocked.f);
 blocked.f.state.target='input-required';await blocked.f.d.tick();
 assert.equal(blocked.f.d.get(id6,'parent').outcome,'blocked');assert.equal(blocked.f.d.get(id6,'parent').reason,'input-required');

 const stopped=cursorHarness(t),id7=await start(stopped.f);
 stopped.f.state.target='stopped';await stopped.f.d.tick();
 assert.equal(stopped.f.d.get(id7,'parent').outcome,'failed');assert.equal(stopped.f.d.get(id7,'parent').reason,'process-stopped-without-result');

 const vanished=cursorHarness(t),id8=await start(vanished.f);
 await vanished.f.d.tick();assert.equal(vanished.f.d.get(id8,'parent').outcome,null);
 vanished.write([cursorUser('something else'),cursorAssistant('nope'),{type:'turn_ended',status:'success'}]);
 await vanished.f.d.tick();
 assert.equal(vanished.f.d.get(id8,'parent').outcome,'uncertain');assert.equal(vanished.f.d.get(id8,'parent').reason,'trace-rewritten');
});

test('Cursor retry stays one dispatch, a torn rewrite is not final, and the tail window sees the new turn',async t=>{
 const c=cursorHarness(t),id=randomUUID();
 const first=await c.f.d.create('parent','target',{requestId:id,text:'review'});
 const second=await c.f.d.create('parent','target',{requestId:id,text:'review'});
 assert.equal(first.id,second.id);assert.equal(c.dispatches(),1);
 await assert.rejects(()=>c.f.d.create('parent','target',{requestId:id,text:'changed'}),{code:'delegation-conflict'});

 const torn=cursorHarness(t),id2=await start(torn.f);
 await torn.f.d.tick();
 const body=[cursorUser(torn.payload()),cursorAssistant('done'),{type:'turn_ended',status:'success'}].map(r=>JSON.stringify(r)).join('\n');
 fs.writeFileSync(torn.f.file,body);
 await torn.f.d.tick();assert.equal(torn.f.d.get(id2,'parent').outcome,null);
 fs.appendFileSync(torn.f.file,'\n');await torn.f.d.tick();
 assert.equal(torn.f.d.get(id2,'parent').outcome,'completed');assert.equal(torn.f.d.get(id2,'parent').result,'done');

 const tail=cursorHarness(t),id3=await start(tail.f);
 const prefix=[cursorUser('old'),cursorAssistant('OLD'),{type:'turn_ended',status:'success'}].map(r=>JSON.stringify(r)).join('\n')+'\n';
 const suffix=[cursorUser(tail.payload()),cursorAssistant('tail answer'),{type:'turn_ended',status:'success'}].map(r=>JSON.stringify(r)).join('\n')+'\n';
 fs.writeFileSync(tail.f.file,prefix+suffix);
 tail.f.d.jobs.get(id3).scanBytes=Buffer.byteLength(suffix);
 await tail.f.d.tick();
 assert.equal(tail.f.d.get(id3,'parent').outcome,'completed');assert.equal(tail.f.d.get(id3,'parent').result,'tail answer');
});

test('Cursor job on a chat with no transcript yet waits for it, then completes',async t=>{
 const f=fixture(t),CHAT=randomUUID(),pending=path.join(path.dirname(f.file),'pending.jsonl');let payload='',located=0;
 f.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:{file:null,chat:CHAT}});
 f.d.locate=async (cli,chat)=>{located++;assert.equal(cli,"cursor");assert.equal(chat,CHAT);return fs.existsSync(pending)?pending:null;};
 f.d.dispatch=async(j,text)=>{payload=text;j.expectedHash=hash(text);};
 const id=await start(f),job=()=>f.d.jobs.get(id);
 assert.deepEqual(job().cursor,{file:null,chat:CHAT});
 await f.d.tick();await f.d.tick();
 assert.equal(f.d.get(id,'parent').outcome,null);assert.equal(job().cursor.file,null);assert.ok(located>=1);
 const write=r=>fs.writeFileSync(pending,r.map(x=>JSON.stringify(x)).join('\n')+'\n');
 write([cursorUser(payload)]);await f.d.tick();
 assert.equal(job().cursor.file,pending);assert.equal(f.d.get(id,'parent').outcome,null);
 write([cursorUser(payload),cursorAssistant('fresh chat answer'),{type:'turn_ended',status:'success'}]);
 await f.d.tick();
 assert.equal(f.d.get(id,'parent').outcome,'completed');assert.equal(f.d.get(id,'parent').result,'fresh chat answer');
});

function chatHarness(t,withChat=true){
 const c=cursorHarness(t),CHAT=randomUUID();
 c.f.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:withChat?{...await traceCheckpoint(c.f.file),chat:CHAT}:await traceCheckpoint(c.f.file)});
 c.f.d.cursorChat=async()=>randomUUID();
 return c;
}
test('Cursor target that moves to another chat ends uncertain, unless the turn already ended',async t=>{
 const open=chatHarness(t),id=await start(open.f);
 open.write([cursorUser(open.payload()),cursorAssistant('working')]);
 await open.f.d.tick();
 assert.equal(open.f.d.get(id,'parent').outcome,'uncertain');assert.equal(open.f.d.get(id,'parent').outcomeReason,'target-chat-changed');

 const ended=chatHarness(t),id2=await start(ended.f);
 ended.write([cursorUser(ended.payload()),cursorAssistant('finished'),{type:'turn_ended',status:'success'}]);
 await ended.f.d.tick();
 assert.equal(ended.f.d.get(id2,'parent').outcome,'completed');assert.equal(ended.f.d.get(id2,'parent').result,'finished');

 const same=chatHarness(t),id3=await start(same.f),chat=same.f.d.jobs.get(id3).cursor.chat;
 same.f.d.cursorChat=async()=>chat;same.write([cursorUser(same.payload()),cursorAssistant('working')]);
 await same.f.d.tick();assert.equal(same.f.d.get(id3,'parent').outcome,null);
 same.f.d.cursorChat=async()=>null;await same.f.d.tick();assert.equal(same.f.d.get(id3,'parent').outcome,null);
});
test('a Cursor job journaled without a chat id ignores the target chat',async t=>{
 const legacy=chatHarness(t,false),id=await start(legacy.f);
 legacy.write([cursorUser(legacy.payload()),cursorAssistant('working')]);
 await legacy.f.d.tick();
 assert.equal(legacy.f.d.get(id,'parent').outcome,null);
});

test('a Claude parent callback is pasted once and a typed failure is not repeated',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-notify-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let calls=0;
 const f=fixture(t,{notify:async job=>notifyClaudeOnce(root,job.callbackId,async()=>{calls++;return {ok:true,queued:true};})});
 const id=await start(f);f.append(answer());f.state.parent='waiting';
 await f.d.tick();assert.equal(calls,1);assert.equal(f.d.get(id,'parent').state,'delivered');
 await f.d.tick();assert.equal(calls,1);assert.equal(f.d.get(id,'parent').notification.repeated,undefined);

 let typed=0;
 const f2=fixture(t,{notify:async job=>notifyClaudeOnce(root,job.callbackId,async()=>{typed++;throw Object.assign(Error('pasted'),{typed:true});})});
 const id2=await start(f2);f2.append(answer());f2.state.parent='waiting';
 await f2.d.tick();await f2.d.tick();
 assert.equal(typed,1);assert.equal(f2.d.get(id2,'parent').state,'notification-uncertain');

 let early=0;
 const f3=fixture(t,{notify:async job=>notifyClaudeOnce(root,job.callbackId,async()=>{early++;if(early===1)throw Object.assign(Error('not yet'),{code:'input-not-ready'});return {ok:true};})});
 const id3=await start(f3);f3.append(answer());f3.state.parent='waiting';
 await f3.d.tick();assert.equal(f3.d.get(id3,'parent').state,'ready');
 f3.time(6000); await f3.d.tick();assert.equal(early,2);assert.equal(f3.d.get(id3,'parent').state,'delivered');
});
test('a Cursor job still waiting for a fresh chat transcript ends when the target moves on',async t=>{
 const f=fixture(t),CHAT=randomUUID();
 f.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:{file:null,chat:CHAT}});
 f.d.locate=async()=>null;
 f.d.dispatch=async(j,text)=>{j.expectedHash=hash(text);};
 const id=await start(f);
 f.d.cursorChat=async()=>CHAT;await f.d.tick();
 assert.equal(f.d.get(id,'parent').outcome,null,'still waiting while the target is on that chat');
 f.d.cursorChat=async()=>randomUUID();await f.d.tick();
 assert.equal(f.d.get(id,'parent').outcome,'uncertain');assert.equal(f.d.get(id,'parent').outcomeReason,'target-chat-changed');
});
test('a Cursor turn that lands in another chat is found by its marker and completes',async t=>{
 // The pane moved to a new chat AM could not see (its /proc fds are unreadable), so
 // the pin and the journal still name the old one, and the turn is written elsewhere.
 const f=fixture(t),OLD=randomUUID(),NEW=randomUUID(),moved=path.join(path.dirname(f.file),'new-chat.jsonl');
 let payload='',found=0;
 const write=r=>fs.writeFileSync(moved,r.map(x=>JSON.stringify(x)).join('\n')+'\n');
 f.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:{...await traceCheckpoint(f.file),chat:OLD}});
 f.d.dispatch=async(j,text)=>{payload=text;j.expectedHash=hash(text);write([cursorUser(text)]);};
 let pin=OLD;f.d.cursorChat=async()=>pin;
 f.d.findTurn=async j=>{found++;assert.equal(j.cursor.chat,OLD);pin=NEW;return {file:moved,chat:NEW};};
 const id=await start(f),job=()=>f.d.jobs.get(id);
 await f.d.tick();
 assert.equal(found,1);assert.equal(job().cursor.file,moved);assert.equal(job().cursor.chat,NEW);
 assert.equal(f.d.get(id,'parent').outcome,null,'matched, still working');
 write([cursorUser(payload),cursorAssistant('answered in the new chat'),{type:'turn_ended',status:'success'}]);
 f.state.parent='waiting';await f.d.tick();
 const done=f.d.get(id,'parent');
 assert.equal(done.outcome,'completed');assert.equal(done.result,'answered in the new chat');
 assert.equal(found,1,'once matched, it stops looking');
});
test('a Cursor job keeps its chat while the marker is nowhere else',async t=>{
 const c=chatHarness(t);let found=0;
 c.f.d.findTurn=async()=>{found++;return null;};
 const id=await start(c.f),chat=c.f.d.jobs.get(id).cursor.chat;
 c.f.d.cursorChat=async()=>chat;
 c.write([cursorUser('something else')]);
 await c.f.d.tick();
 assert.equal(found,1);assert.equal(c.f.d.jobs.get(id).cursor.file,c.f.file);assert.equal(c.f.d.get(id,'parent').outcome,null);
 await c.f.d.tick();assert.equal(found,1,'not again within FIND_MS');
});

test('Cursor target re-pinned to another chat after the match still completes; a different target is gone',async t=>{
 const ident=(uuid,over={})=>JSON.stringify({id:'target',sessionUuid:uuid,name:'cur',cli:'cursor',threadId:null,binding:null,...over});
 const c=cursorHarness(t);c.f.identities.target=ident('chat-1');
 const id=await start(c.f);await c.f.d.tick();
 c.write([cursorUser(c.payload()),cursorAssistant('working')]);
 await c.f.d.tick();assert.equal(c.f.d.jobs.get(id).evidence.matched,true);
 c.f.identities.target=ident('chat-2');
 c.write([cursorUser(c.payload()),cursorAssistant('The review is done'),{type:'turn_ended',status:'success'}]);
 c.f.state.parent='waiting';await c.f.d.tick();
 const done=c.f.d.get(id,'parent');
 assert.equal(done.outcome,'completed');assert.equal(done.state,'delivered');assert.equal(c.f.counts().notifications,1);

 // A rename is no longer a different target (REQ-11, asserted by the rename tests at the end of this file); another pane still is.
 for(const change of [ident('chat-1',{id:'other'})]){
  const s=cursorHarness(t);s.f.identities.target=ident('chat-1');
  const sid=await start(s.f);s.f.identities.target=change;await s.f.d.tick();
  assert.equal(s.f.d.get(sid,'parent').outcomeReason,'target-gone');
 }
 const gone=cursorHarness(t);gone.f.identities.target=ident('chat-1');
 const gid=await gone.f.d.create('parent','target',{requestId:randomUUID(),text:'x'});
 gone.f.options.identity=null;gone.f.d.identity=()=>{throw Object.assign(Error(),{code:'codex-sender-stale'})};
 await gone.f.d.tick();assert.equal(gone.f.d.get(gid.id,'parent').state,'stale');
});

test('Cursor match tolerates a leading attached-skills block, but not other text around the query',()=>{
 const prompt='[message from parent:] review\n\n[AM delegation 456]',expected=hash(prompt);
 const turn=(pre,body=prompt)=>({role:'user',message:{content:[{type:'text',text:`${pre}<timestamp>Tuesday, Nov 3, 2026, 5:44 PM (UTC)</timestamp>\n<user_query>\n${body}\n</user_query>`}]}});
 const skills='<manually_attached_skills>\nSkill Name: review-suite\n</manually_attached_skills>\n';
 const a={};consumeEvidence(a,turn(skills),expected,'cursor');assert.equal(a.matched,true);
 const b={};consumeEvidence(b,turn(skills,'different task'),expected,'cursor');assert.notEqual(b.matched,true);
 const c={};consumeEvidence(c,turn('stray text '),expected,'cursor');assert.notEqual(c.matched,true);
});

// it-3: notify dispatch retry (dispatch-pending), callback window, detached callback paste.
import {classifyDispatchError,retryableBeforeTyping,backoffMs,MAX_DISPATCH_ATTEMPTS} from '../src/delegation-dispatch.js';
const busy=(code='input-line-busy',extra={})=>Object.assign(new Error('nothing typed'),{code,...extra});
const tui=(j,e)=>classifyDispatchError('tui',e);
const settle=async f=>{await Promise.all([...f.d.inflight]);};
// `prepare` reads the trace asynchronously, so a create or a detached re-dispatch reaches its next step a few turns later.
const until=async cond=>{while(!cond())await new Promise(r=>setImmediate(r));};
// A dispatch that fails with `errors` in turn, then types; records the typed payloads.
function flaky(errors){const typed=[];let n=0;return {typed,calls:()=>n,dispatch:async(j,payload)=>{const e=errors[n++];if(e)throw e;typed.push(payload);}};}
const DAY=86400000;
const readJournal=(f,id)=>JSON.parse(fs.readFileSync(path.join(f.options.dir,id+'.json'),'utf8'));

test('a pre-typing failure becomes dispatch-pending and the tick types the same bytes again',async t=>{
 const g=flaky([busy()]);const f=fixture(t,{dispatch:g.dispatch,classify:tui});
 const id=await start(f);let j=f.d.jobs.get(id);
 assert.equal(j.state,'dispatch-pending');assert.equal(j.dispatchAttempt,1);assert.equal(j.dispatchRetryAt,6000);assert.match(j.dispatchPayload,/review/);
 const payload=j.dispatchPayload;
 await f.d.tick();assert.equal(g.calls(),1,'not due yet');
 f.time(6000);await f.d.tick();await settle(f);
 j=f.d.jobs.get(id);assert.equal(j.state,'watching');assert.equal(j.dispatchAttempt,2);assert.equal(g.typed[0],payload);assert.equal(j.dispatchPayload,undefined);
});
test('typed, codex, remote, unclassified and unwired failures stay dispatch-uncertain and are never re-dispatched',async t=>{
 const cases=[['typed',busy('input-line-busy',{typed:true}),tui],['codex',busy(),(j,e)=>classifyDispatchError('codex',e)],['remote',busy(),(j,e)=>classifyDispatchError('remote',e)],
  ['unclassified',Error('lost ack'),tui],['no port',busy(),undefined]];
 for(const [name,error,classify] of cases){
  const g=flaky([error]);const f=fixture(t,{dispatch:g.dispatch,...(classify?{classify}:{})});const id=await start(f);
  assert.equal(f.d.get(id,'parent').state,'dispatch-uncertain',name);
  f.time(100000);await f.d.tick();await settle(f);assert.equal(g.calls(),1,name);assert.equal(f.d.jobs.get(id).dispatchPayload,undefined,name);
 }
 assert.equal(retryableBeforeTyping('tui',busy('input-not-ready')),true);assert.equal(retryableBeforeTyping('tui',busy('locked')),false);
});
test("the dispatch port's own delegation-busy retries and its delegation-stale retries while both identities hold",async t=>{
 const f=fixture(t,{dispatch:flaky([busy('delegation-busy')]).dispatch,classify:tui});assert.equal(f.d.get(await start(f),'parent').state,'dispatch-pending');
 const g=fixture(t,{dispatch:flaky([busy('delegation-stale')]).dispatch,classify:tui}),gid=await start(g);assert.equal(g.d.get(gid,'parent').state,'dispatch-pending');assert.match(g.d.jobs.get(gid).dispatchPayload,/^review/);
});
test('a restored dispatching job resolves at once, a restored dispatch-uncertain job waits for expiresAt',async t=>{
 const f=fixture(t),id=await start(f);const j=f.d.jobs.get(id);j.state='dispatching';j.tier='state';f.d.save(j);
 const r=f.create();await r.tick();let v=r.get(id,'parent');
 assert.equal(v.state,'dispatch-uncertain');assert.equal(v.outcome,'uncertain');assert.equal(v.reason,'dispatch-not-confirmed');
 const g=fixture(t,{dispatch:flaky([Error('lost ack')]).dispatch}),gid=await start(g);
 const r2=g.create();await r2.tick();assert.equal(r2.get(gid,'parent').outcome,null);
 g.time(1000+DAY+1);await r2.tick();assert.equal(r2.get(gid,'parent').outcome,'uncertain');
});
test('re-dispatch attempts stop at 60',async t=>{
 const g=flaky(Array(100).fill(busy()));const f=fixture(t,{dispatch:g.dispatch,classify:tui});const id=await start(f);let at=1000;
 for(let i=0;i<80;i++){at+=60000;f.time(at);await f.d.tick();await settle(f);}
 const j=f.d.jobs.get(id);assert.equal(g.calls(),60);assert.equal(j.state,'dispatch-uncertain');assert.equal(j.reason,'attempts-exhausted');assert.equal(j.dispatchAttempt,60);
});
test('cancel during a re-dispatch is refused; a dispatch-pending job can be cancelled and drops its prompt',async t=>{
 let release;const hold=new Promise(r=>release=r);let n=0;
 const f=fixture(t,{classify:tui,dispatch:async()=>{if(n++===0)throw busy();await hold;}});const id=await start(f);
 f.time(6000);await f.d.tick();assert.throws(()=>f.d.cancel(id,'parent'),{code:'delegation-busy'});release();await settle(f);
 const g=fixture(t,{classify:tui,dispatch:flaky([busy()]).dispatch}),gid=await start(g);
 assert.ok(readJournal(g,gid).dispatchPayload);g.d.cancel(gid,'parent');assert.equal(readJournal(g,gid).dispatchPayload,undefined);
});
test('dispatch-pending keeps its prompt across a restart and the journal drops it on leaving that state',async t=>{
 const g=flaky([busy()]);const f=fixture(t,{dispatch:g.dispatch,classify:tui});const id=await start(f);
 const saved=readJournal(f,id).dispatchPayload;assert.ok(saved);
 const r=f.create();f.time(6000);await r.tick();await Promise.all([...r.inflight]);
 assert.equal(g.typed[0],saved);assert.equal(readJournal(f,id).dispatchPayload,undefined);assert.equal(readJournal(f,id).state,'watching');
});
test('an unconfirmed job at its 24 h expiry resolves dispatch-not-confirmed, in both tiers, and the callback is delivered',async t=>{
 for(const tier of ['transcript','state']){
  const f=fixture(t,{dispatch:flaky([Error('lost ack')]).dispatch});const id=await start(f);
  if(tier==='state'){const j=f.d.jobs.get(id);j.tier='state';f.d.save(j);}
  f.state.parent='waiting';f.time(1000+DAY+1);await f.d.tick();
  const v=f.d.get(id,'parent');assert.equal(v.outcome,'uncertain',tier);assert.equal(v.outcomeReason,'dispatch-not-confirmed',tier);assert.equal(v.state,'delivered',tier);
  assert.equal(f.d.jobs.get(id).expiresAt,1000+DAY+1+DAY,tier);assert.equal(f.counts().notifications,1,tier);
 }
});
test('an undelivered callback ends expired with callback-undelivered after its own 24 h window, outcome kept',async t=>{
 const f=fixture(t,{dispatch:flaky([Error('lost ack')]).dispatch});const id=await start(f);
 f.time(1000+DAY+1);await f.d.tick();assert.equal(f.d.get(id,'parent').state,'dispatch-uncertain');assert.equal(f.counts().notifications,0);
 f.time(1000+2*DAY);await f.d.tick();assert.equal(f.d.get(id,'parent').state,'dispatch-uncertain','still inside the window');
 f.time(1000+2*DAY+2);await f.d.tick();const v=f.d.get(id,'parent');
 assert.equal(v.state,'expired');assert.equal(v.reason,'callback-undelivered');assert.equal(v.delivery.reason,'callback-undelivered');assert.equal(v.outcome,'uncertain');
});
test('a dispatch-pending job past expiresAt never types again and its prompt leaves the journal',async t=>{
 const g=flaky([busy()]);const f=fixture(t,{dispatch:g.dispatch,classify:tui});const id=await start(f);
 f.time(1000+DAY+1);await f.d.tick();await settle(f);
 assert.equal(g.calls(),1);assert.equal(f.d.jobs.get(id).state,'dispatch-uncertain');assert.equal(readJournal(f,id).dispatchPayload,undefined);assert.equal(readJournal(f,id).dispatchRetryAt,undefined);
});
test('a late settle after an outcome writes no state, only evidence',async t=>{
 for(const late of ['typed','failed']){
  let release;const hold=new Promise(r=>release=r);let n=0;
  const f=fixture(t,{classify:tui,dispatch:async()=>{if(n++===0)throw busy();await hold;if(late==='failed')throw busy();}});const id=await start(f);
  f.time(6000);await f.d.tick();await until(()=>n===2);f.time(1000+DAY+1);await f.d.tick();
  assert.equal(f.d.jobs.get(id).state,'dispatch-uncertain');assert.equal(f.d.jobs.get(id).evidence.outcome,'uncertain');
  release();await settle(f);const j=f.d.jobs.get(id);
  assert.equal(j.state,'dispatch-uncertain',late);assert.equal(j.evidence.reason,'dispatch-not-confirmed',late);
  assert.equal(late==='typed' ? j.evidence.lateTyped : j.evidence.lateSettle,true,late);assert.equal(j.evidence.outcomeAt,1000+DAY+1,late);
 }
});
test('a hung parent paste holds only its own job: another job still expires and no second paste starts',async t=>{
 const hung=new Promise(()=>{});const pasted=[];
 const f=fixture(t,{dispatch:async (j,payload)=>{if(j.targetId==='target2')throw Error('lost ack');j.expectedHash=hash(payload);f.append(input(payload));},
  notify:async j=>{pasted.push(j.id);if(j.parentId==='parent')return hung;return {ok:true};}});
 f.identities.parent2='p2';f.identities.target2='t2';f.state.parent2='waiting';f.state.target2='waiting';
 const a=await start(f);f.append(answer());f.state.parent='waiting';
 const b=(await f.d.create('parent2','target2',{requestId:randomUUID(),text:'other'})).id;
 await f.d.tick();assert.deepEqual(pasted,[a]);await f.d.tick();assert.deepEqual(pasted,[a],'one paste per job');
 f.time(1000+DAY+1);await f.d.tick();
 assert.equal(f.d.get(b,'parent2').outcome,'uncertain');assert.equal(f.d.get(b,'parent2').state,'delivered');assert.equal(f.d.get(a,'parent').state,'expired','the hung job is expired by the tick too');
});

// V-3: a retry types only while now < expiresAt, even when the clock moves during the resting check.
for(const [name,offset] of [['after',5],['exactly at',0]]) test(`the clock reaching expiresAt during the resting check (${name}) never lets a retry type`,async t=>{
 const g=flaky([busy()]);const f=fixture(t,{dispatch:g.dispatch,classify:tui});const id=await start(f);
 const expiresAt=f.d.jobs.get(id).expiresAt;f.time(6000);
 f.d.state=async sid=>{if(sid==='target')f.time(expiresAt+offset);return 'waiting';};
 await f.d.tick();await settle(f);
 assert.equal(g.calls(),1);assert.equal(f.d.jobs.get(id).dispatchAttempt,1);assert.equal(f.d.jobs.get(id).state,'dispatch-pending');
});
test('a tick at exactly expiresAt resolves a dispatch-pending job instead of typing',async t=>{
 const g=flaky([busy()]);const f=fixture(t,{dispatch:g.dispatch,classify:tui});const id=await start(f);
 f.time(f.d.jobs.get(id).expiresAt);await f.d.tick();await settle(f);
 assert.equal(g.calls(),1);assert.equal(f.d.jobs.get(id).state,'dispatch-uncertain');assert.equal(f.d.jobs.get(id).evidence.reason,'dispatch-not-confirmed');
});
test('a late settle with an error outside the pre-typing allowlist counts as possibly typed',async t=>{
 let release;const hold=new Promise(r=>release=r);let n=0;
 const f=fixture(t,{classify:tui,dispatch:async()=>{if(n++===0)throw busy();await hold;throw Error('lost ack');}});const id=await start(f);
 f.time(6000);await f.d.tick();await until(()=>n===2);f.time(1000+DAY+1);await f.d.tick();release();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(j.evidence.lateTyped,true);assert.equal(j.evidence.lateSettle,undefined);
});
test('a restored transcript-tier dispatching job is never dispatched again',async t=>{
 const f=fixture(t),id=await start(f);const j=f.d.jobs.get(id);j.state='dispatching';f.d.save(j);
 const r=f.create();f.time(100000);await r.tick();await settle({d:r});
 assert.equal(f.counts().dispatches,1);assert.notEqual(r.jobs.get(id).state,'dispatch-pending');
});

// ---- review fixes: B1 create refuses a busy target, A2/A4 silent catches ----
const capture=t=>{const w=[];t.mock.method(console,'warn',(...a)=>w.push(a.join(' ')));return w;};
test('B1: create refuses delegation-busy while an outbox attempt holds the target, creating nothing',async t=>{
 let held=true;const f=fixture(t,{attemptingElsewhere:id=>held && id==='target'});
 await assert.rejects(()=>f.d.create('parent','target',{requestId:randomUUID(),text:'review'}),{code:'delegation-busy'});
 assert.equal(f.counts().dispatches,0);assert.equal(f.d.jobs.size,0);assert.equal(f.d.creating.size,0);
 held=false;assert.ok(await start(f),'free again once the attempt settles');
});

test('A4: a tick failure that is not a lock or identity code is logged once per job and code',async t=>{
 const w=capture(t);const f=fixture(t);const id=await start(f);
 f.d.identity=sid=>{throw Object.assign(new Error('identity boom'),{code:'EIDBOOM'})};
 await f.d.tick();await f.d.tick();
 assert.equal(w.filter(m=>m.includes(id)&&m.includes('EIDBOOM')).length,1,JSON.stringify(w));
 f.d.identity=sid=>{throw Object.assign(new Error('gone'),{code:'codex-unmapped'})};w.length=0;
 const g=fixture(t);const id2=await start(g);g.d.identity=f.d.identity;await g.d.tick();assert.equal(w.filter(m=>m.includes(id2)).length,0,'an identity code is expected');
});

test('A4: a failed save after the notification paste is logged once with the job id and code',async t=>{
 const w=capture(t);const f=fixture(t);const id=await start(f);f.append(answer());f.state.parent='waiting';
 const real=f.d.save.bind(f.d);f.d.save=j=>{if(j.state==='delivered')throw Object.assign(new Error('disk full'),{code:'ENOSPC'});return real(j)};
 await f.d.tick();await settle(f);
 assert.ok(w.some(m=>m.includes(id)&&m.includes('ENOSPC')&&!m.includes('disk full')),JSON.stringify(w));
});

test('A4: a classify port that throws is logged once per job and code, and the job is dispatch-uncertain',async t=>{
 const w=capture(t);const id=randomUUID();
 const f=fixture(t,{dispatch:async()=>{throw Error('lost ack')},classify:()=>{throw Object.assign(new Error('bad classify'),{code:'ECLASS'})}});
 await start(f,id);await f.d.tick();
 assert.equal(f.d.get(id,'parent').state,'dispatch-uncertain');
 assert.equal(w.filter(m=>m.includes(id)&&m.includes('ECLASS')).length,1,JSON.stringify(w));
});

test('A2: the interval tick logs a rejected tick once per code; the store loss and recovery are logged once each',async t=>{
 t.mock.timers.enable({apis:['setInterval']});const w=capture(t);const f=fixture(t);
 f.d.tick=()=>Promise.reject(Object.assign(new Error('tick broke'),{code:'EDTICK'}));
 const stop=f.d.start();for(let i=0;i<2;i++){t.mock.timers.tick(5000);await new Promise(r=>setImmediate(r));}stop();
 assert.equal(w.filter(m=>m.includes('EDTICK')).length,1,JSON.stringify(w));
 w.length=0;const g=fixture(t);await start(g);
 g.lock(true);await g.d.tick();await g.d.tick();assert.equal(w.filter(m=>m.includes('unwritable')).length,1,JSON.stringify(w));
 g.lock(false);await g.d.tick();await g.d.tick();assert.equal(w.filter(m=>m.includes('writable again')).length,1,JSON.stringify(w));
});

// it-2: match deadline, unconfirmed deadline, expiry of any confirmed job.
const MIN=60000,silent=async()=>{};
test('a watching Claude job unmatched after 5 minutes resolves uncertain turn-not-matched and its callback is sent; at 4 min 59 s it is still watching',async t=>{
 const texts=[];const f=fixture(t,{dispatch:silent,notify:async j=>{texts.push(delegationResultText(j));return {ok:true}}});const id=await start(f);
 assert.equal(f.d.jobs.get(id).confirmedAt,1000);
 f.state.parent='waiting';f.time(1000+5*MIN-1000);await f.d.tick();
 assert.equal(f.d.get(id,'parent').state,'watching');assert.equal(f.d.get(id,'parent').outcome,null);
 f.time(1000+5*MIN);await f.d.tick();await settle(f);
 const v=f.d.get(id,'parent');assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'turn-not-matched');assert.equal(v.state,'delivered');
 assert.equal(texts.length,1);assert.match(texts[0],/did not see the delegated prompt in the child's transcript within 5 minutes/);
});
test('a Cursor job is not resolved by the match deadline',async t=>{
 const CHAT=randomUUID(),f=fixture(t,{dispatch:silent});
 f.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:{file:null,chat:CHAT}});
 const id=await start(f);f.state.parent='waiting';f.time(1000+10*MIN);await f.d.tick();
 assert.equal(f.d.get(id,'parent').outcome,null);assert.equal(f.d.get(id,'parent').state,'watching');
 const g=cursorHarness(t);g.f.d.dispatch=async()=>{};const gid=await start(g.f);g.f.time(1000+10*MIN);await g.f.d.tick();assert.equal(g.f.d.get(gid,'parent').outcome,null);
});
test('a match found in the same tick as the deadline wins',async t=>{
 let payload='';const f=fixture(t,{dispatch:async(j,p)=>{payload=p;j.expectedHash=hash(p);}});const id=await start(f);
 f.time(1000+5*MIN);f.append(input(payload));await f.d.tick();
 const j=f.d.jobs.get(id);assert.equal(j.evidence.matched,true);assert.equal(j.evidence.outcome,undefined);assert.equal(j.state,'watching');
});
test('a dispatch-uncertain job and a restored dispatching job, unmatched for 5 minutes, resolve dispatch-not-confirmed with a callback; a Cursor one does not',async t=>{
 const lost=()=>flaky([Error('lost ack')]).dispatch;
 const f=fixture(t,{dispatch:lost()});const id=await start(f);assert.equal(f.d.get(id,'parent').state,'dispatch-uncertain');
 f.state.parent='waiting';f.time(1000+5*MIN-1000);await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,null);
 f.time(1000+5*MIN);await f.d.tick();await settle(f);
 let v=f.d.get(id,'parent');assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'dispatch-not-confirmed');assert.equal(v.state,'delivered');assert.equal(f.counts().notifications,1);
 const g=fixture(t,{dispatch:silent}),gid=await start(g);const j=g.d.jobs.get(gid);j.state='dispatching';g.d.save(j);
 const r=g.create();g.state.parent='waiting';await r.tick();assert.equal(r.get(gid,'parent').outcome,null);
 g.time(1000+5*MIN);await r.tick();await Promise.all([...r.callbackInflight]);
 v=r.get(gid,'parent');assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'dispatch-not-confirmed');assert.equal(g.counts().notifications,1);
 const CHAT=randomUUID(),c=fixture(t,{dispatch:lost()});c.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:{file:null,chat:CHAT}});
 const cid=await start(c);assert.equal(c.d.get(cid,'parent').state,'dispatch-uncertain');c.time(1000+10*MIN);await c.d.tick();assert.equal(c.d.get(cid,'parent').outcome,null);
});
test('a confirmed transcript-tier job at its 24 h expiry gets still-running-at-expiry and a callback',async t=>{
 const f=fixture(t);const id=await start(f);await f.d.tick();assert.equal(f.d.jobs.get(id).evidence.matched,true);
 f.state.parent='waiting';f.time(1000+DAY+1);await f.d.tick();await settle(f);
 let v=f.d.get(id,'parent');assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'still-running-at-expiry');assert.equal(v.state,'delivered');assert.equal(f.counts().notifications,1);
 const g=cursorHarness(t);const gid=await start(g.f);await g.f.d.tick();g.f.state.parent='waiting';g.f.time(1000+DAY+1);await g.f.d.tick();await settle(g.f);
 v=g.f.d.get(gid,'parent');assert.equal(v.outcomeReason,'still-running-at-expiry');assert.equal(v.state,'delivered');assert.equal(g.f.counts().notifications,1);
});
test('a state port that never settles skips its job after the timeout and the other jobs in the same tick are processed; the next tick runs normally',{timeout:3000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-delegation-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files={target:path.join(root,'t1.jsonl'),target2:path.join(root,'t2.jsonl')};
 for(const p of Object.values(files))fs.writeFileSync(p,JSON.stringify(answer('old answer'))+'\n');
 const state={parent:'working',parent2:'working',target:'waiting',target2:'waiting'},identities={parent:'p1',parent2:'p2',target:'t1',target2:'t2'};
 let hang=true,dispatches=[],notified=[];
 const f=new Delegations({dir:path.join(root,'journal'),identity:id=>identities[id],portTimeoutMs:30,assertWritable:()=>{},
  state:id=>id==='target'&&hang?new Promise(()=>{}):Promise.resolve(state[id]),
  prepare:async(p,tg)=>({cli:'claude',expectedText:'placeholder',cursor:await traceCheckpoint(files[tg])}),
  dispatch:async(j,payload)=>{dispatches.push(j.targetId);j.expectedHash=hash(payload);fs.appendFileSync(files[j.targetId],JSON.stringify(input(payload))+'\n');},
  notify:async j=>{notified.push(j.id);return {ok:true,queued:true,queuedSubmissionId:'native-ack'}}});
 const a=(await f.create('parent','target',{requestId:randomUUID(),text:'review'})).id;
 const b=(await f.create('parent2','target2',{requestId:randomUUID(),text:'review'})).id;
 fs.appendFileSync(files.target2,JSON.stringify(answer())+'\n');
 state.parent2='waiting';
 await f.tick();await Promise.all([...f.callbackInflight]);
 assert.equal(f.get(b,'parent2').outcome,'completed');assert.deepEqual(notified,[b]);
 const first=f.get(a,'parent');assert.equal(first.outcome,null);assert.equal(first.state==='delivered'||first.state==='failed'||first.state==='stale',false);
 assert.deepEqual(dispatches,['target','target2']);assert.equal(f.busy,false);
 hang=false;state.target='stopped';await f.tick();assert.equal(f.get(a,'parent').outcome,'failed');
});
const busyInput=()=>Object.assign(Error('input line busy'),{code:'input-not-ready'});
async function busyParent(t,fails=Infinity){
 let calls=0;
 const f=fixture(t,{notify:async()=>{calls++;if(calls<=fails)throw busyInput();return {ok:true,queued:true,queuedSubmissionId:'native-ack'};}});
 const id=await start(f);f.append(answer());f.state.parent='waiting';
 return {f,id,calls:()=>calls};
}
async function tickAt(f,at){f.time(at);await f.d.tick();await settle(f);}
test('a callback that fails before typing is retried after 5 s, 15 s, then every 60 s, and still lands when the parent frees up',async t=>{
 const {f,id,calls}=await busyParent(t,4);
 await tickAt(f,1000);assert.equal(calls(),1);assert.equal(f.d.jobs.get(id).callbackRetryAt,6000);
 await tickAt(f,5999);assert.equal(calls(),1,'not due before 5 s');
 await tickAt(f,6000);assert.equal(calls(),2);assert.equal(f.d.jobs.get(id).callbackRetryAt,6000+15000);
 await tickAt(f,20999);assert.equal(calls(),2,'not due before 15 s');
 await tickAt(f,21000);assert.equal(calls(),3);assert.equal(f.d.jobs.get(id).callbackRetryAt,21000+60000);
 await tickAt(f,80999);assert.equal(calls(),3,'not due before 60 s');
 await tickAt(f,81000);assert.equal(calls(),4);assert.equal(f.d.jobs.get(id).callbackRetryAt,81000+60000);
 await tickAt(f,141000);assert.equal(calls(),5);
 const j=f.d.jobs.get(id);assert.equal(j.state,'delivered');assert.equal('callbackRetryAt' in j,false);assert.equal(f.d.get(id,'parent').delivery.attempts,5);
});
test('20 failed callback attempts add one audit event',async t=>{
 const {f,id,calls}=await busyParent(t);
 await tickAt(f,1000);const afterFirst=f.d.get(id,'parent').audit.length;
 assert.deepEqual(f.d.get(id,'parent').audit.slice(-2).map(e=>e.state),['notifying','ready']);
 let at=1000;for(let i=0;i<19;i++){at+=60000;await tickAt(f,at);}
 const v=f.d.get(id,'parent');assert.equal(calls(),20);assert.equal(v.audit.length,afterFirst);
 assert.equal(v.audit.at(-1).state,'ready');assert.equal(v.audit.at(-1).attempts,20);assert.equal(v.audit.at(-1).at,at);
 assert.equal(v.audit.filter(e=>e.state==='notifying').length,1);
 const g=fixture(t,{notify:async()=>{throw Object.assign(Error('pasted'),{code:'delegation-notify-uncertain'});}});
 const gid=await start(g);g.append(answer());g.state.parent='waiting';
 await tickAt(g,1000);await tickAt(g,500000);
 assert.equal(g.d.get(gid,'parent').state,'notification-uncertain');assert.equal(g.d.get(gid,'parent').delivery.attempts,1);
 
});
test('a parent that is busy for 10 minutes gets at most 13 attempts',async t=>{
 const {f,calls}=await busyParent(t);
 for(let at=1000;at<=1000+10*60000;at+=5000)await tickAt(f,at);
 assert.ok(calls()<=13,'attempts: '+calls());
});
test('the marker search runs every 5 s in a job\'s first minute and every 60 s after',async t=>{
 const c=chatHarness(t);let found=0;
 c.f.d.findTurn=async()=>{found++;return null;};
 const id=await start(c.f),chat=c.f.d.jobs.get(id).cursor.chat,t0=c.f.d.jobs.get(id).createdAt;
 c.f.d.cursorChat=async()=>chat;
 c.write([cursorUser('something else')]);
 const tickAt=async ms=>{c.f.time(t0+ms);await c.f.d.tick();};
 await tickAt(0);assert.equal(found,1);
 await tickAt(5000);assert.equal(found,2,'every 5 s in the first minute');
 await tickAt(10000);assert.equal(found,3);
 await tickAt(59000);assert.equal(found,4,'still the first minute');
 await tickAt(64000);assert.equal(found,4,'after the first minute: not at 5 s');
 await tickAt(118000);assert.equal(found,4,'not before 60 s');
 await tickAt(119000);assert.equal(found,5,'60 s after the last search');
 await tickAt(124000);assert.equal(found,5);
});

const ident=(o)=>JSON.stringify({id:'x',cli:'claude',sessionUuid:'s1',name:'n1',threadId:null,binding:null,...o});
test('renaming the parent or the target does not stale a watching job',async t=>{
 const f=fixture(t);f.identities.parent=ident({id:'p'});f.identities.target=ident({id:'t'});
 const id=await start(f);
 f.identities.parent=ident({id:'p',name:'new parent'});f.identities.target=ident({id:'t',name:'new target'});
 assert.equal(f.d.valid(f.d.jobs.get(id)),true);
 await f.d.tick();assert.notEqual(f.d.get(id,'parent').state,'stale');
});
test('a new conversation id on a Claude parent pane does not stale its jobs and its callback is delivered',async t=>{
 const f=fixture(t);f.identities.parent=ident({id:'p'});f.identities.target=ident({id:'t'});
 const id=await start(f);
 f.identities.parent=ident({id:'p',sessionUuid:'s2'}); // /clear on the parent
 f.append(answer());f.state.parent='waiting';await f.d.tick();
 assert.equal(f.d.get(id,'parent').state,'delivered');assert.equal(f.counts().notifications,1);
});
test('a different target pane, or a new conversation id on a Claude target, is a gone target',async t=>{
 const f=fixture(t);f.identities.parent=ident({id:'p'});f.identities.target=ident({id:'t'});
 const a=await start(f);f.identities.target=ident({id:'other'});
 assert.equal(f.d.valid(f.d.jobs.get(a)),false);await f.d.tick();assert.equal(f.d.get(a,'parent').outcomeReason,'target-gone');
 const g=fixture(t);g.identities.parent=ident({id:'p'});g.identities.target=ident({id:'t'});
 const b=await start(g);g.identities.target=ident({id:'t',sessionUuid:'s2'});
 assert.equal(g.d.valid(g.d.jobs.get(b)),false);await g.d.tick();assert.equal(g.d.get(b,'parent').outcomeReason,'target-gone');
 const h=fixture(t);h.identities.parent=ident({id:'p'});h.identities.target=ident({id:'t'});
 const c=await start(h);h.identities.parent=ident({id:'other'});
 assert.equal(h.d.valid(h.d.jobs.get(c)),false);
});
test('create stores the prepared sender name on the job',async t=>{
 const f=fixture(t,{prepare:async()=>({cli:'claude',expectedText:'placeholder',senderName:'Boss',cursor:await traceCheckpoint(f.file)})});
 const id=await start(f);assert.equal(f.d.jobs.get(id).senderName,'Boss');
});

// it-6: a busy target queues the job (REQ-13); every re-dispatch pins again (REQ-14).
const prep=async(f,over={})=>({cli:'claude',expectedText:'placeholder',cursor:await traceCheckpoint(f.file),...over});
function busyThen(f,results){let n=0;f.options.prepare=f.d.prepare=async()=>{const r=results[Math.min(n++,results.length-1)];if(r instanceof Error)throw r;return r;};return ()=>n;}
test('a notify create for a working target is queued dispatch-pending with reason delegation-busy and types nothing',async t=>{
 const f=fixture(t),calls=busyThen(f,[{busy:true,cli:'claude',tier:'transcript'}]);f.state.target='working';
 const id=await start(f);const j=f.d.jobs.get(id);
 assert.equal(j.state,'dispatch-pending');assert.equal(j.reason,'delegation-busy');assert.equal(j.dispatchAttempt,0);
 assert.equal(j.expectedHash,null);assert.equal(j.cursor,undefined);assert.equal(j.vibe,undefined);
 assert.equal(j.dispatchRetryAt,1000+backoffMs(1));assert.ok(j.dispatchPayload.includes(id));
 assert.equal(f.counts().dispatches,0);assert.equal(calls(),1);assert.equal(f.d.hasActive('parent','target'),true);
 assert.equal(f.d.get(id,'parent').state,'dispatch-pending');
});
test('when the target rests the job is pinned again and typed once',async t=>{
 const f=fixture(t),second=prep(f,{expectedText:'second text',cursor:{file:'/second',size:7},senderName:'Boss'});
 const calls=busyThen(f,[{busy:true,cli:'claude',tier:'transcript'},second]);const typed=[];f.options.dispatch=f.d.dispatch=async(j,p)=>{typed.push([p,j.expectedHash]);};
 f.state.target='working';const id=await start(f);f.state.target='waiting';
 f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 assert.equal(calls(),2);assert.equal(typed.length,1);const j=f.d.jobs.get(id);
 assert.equal(typed[0][1],hash('second text'));assert.equal(j.expectedHash,hash('second text'));assert.deepEqual(j.cursor,{file:'/second',size:7});
 assert.equal(j.senderName,'Boss');assert.equal(j.state,'watching');assert.equal(j.dispatchAttempt,1);
});
test('a re-dispatch after the Vibe pane was cleared watches the new session',async t=>{
 const f=fixture(t);const calls=busyThen(f,[{busy:true,cli:'vibe',tier:'transcript'},prep(f,{cli:'vibe',vibe:{file:null,session:'new',chat:'new'}})]);
 f.state.target='working';const id=await start(f);f.d.jobs.get(id).vibe={session:'old',chat:'old'};
 f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 assert.equal(calls(),2);assert.equal(f.d.jobs.get(id).vibe.session,'new');assert.equal(f.d.jobs.get(id).cli,'vibe');
});
test('a re-dispatch whose prepare finds the target busy again types nothing and counts no attempt',async t=>{
 const f=fixture(t);busyThen(f,[{busy:true,cli:'claude',tier:'transcript'}]);f.state.target='working';const id=await start(f);
 f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(f.counts().dispatches,0);assert.equal(j.state,'dispatch-pending');assert.equal(j.dispatchAttempt,0);
 assert.equal(j.dispatchRetryAt,1000+2*backoffMs(1));assert.ok(j.dispatchPayload);
});
test('a re-dispatch whose prepare throws ends the job dispatch-uncertain with that code and types nothing',async t=>{
 const f=fixture(t);busyThen(f,[{busy:true,cli:'claude',tier:'transcript'},Object.assign(new Error('x'),{code:'delegation-trace'})]);f.state.target='working';const id=await start(f);
 f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(f.counts().dispatches,0);assert.equal(j.state,'dispatch-uncertain');assert.equal(j.reason,'delegation-trace');
 assert.equal(j.dispatchPayload,undefined);assert.equal(j.dispatchRetryAt,undefined);
});
test('an incompatible active job, the limits, self-delegation and an unsupported pair still answer 409 even when the target is working',async t=>{
 const f=fixture(t);f.state.target='working';busyThen(f,[{busy:true,cli:'claude',tier:'transcript'}]);
 await start(f);
 await assert.rejects(()=>f.d.create('parent','target',{requestId:randomUUID(),text:'more'}),{code:'delegation-busy'});
 await assert.rejects(()=>f.d.create('target','parent',{requestId:randomUUID(),text:'loop'}),{code:'delegation-busy'});
 await assert.rejects(()=>f.d.create('parent','parent',{requestId:randomUUID(),text:'me'}),{code:'delegation-self'});
 const g=fixture(t);g.state.target='working';
 g.d.prepare=async()=>{throw Object.assign(new Error('u'),{status:409,code:'delegation-unsupported'});};
 await assert.rejects(()=>g.d.create('parent','target',{requestId:randomUUID(),text:'x'}),{code:'delegation-unsupported'});assert.equal(g.d.jobs.size,0);
 const h=fixture(t);h.state.target='working';busyThen(h,[{busy:true,cli:'claude',tier:'transcript'}]);
 for(let i=0;i<100;i++){const j={version:1,id:randomUUID(),parentId:'a'+i,targetId:'b'+i,evidence:{},state:'watching'};h.d.jobs.set(j.id,j);}
 await assert.rejects(()=>h.d.create('parent','target',{requestId:randomUUID(),text:'x'}),{code:'delegation-limit'});
});
test('a queued job that reaches its expiry resolves dispatch-not-confirmed and never types',async t=>{
 const f=fixture(t);busyThen(f,[{busy:true,cli:'claude',tier:'transcript'}]);f.state.target='working';const id=await start(f);
 f.state.target='waiting';f.time(1000+400000);await f.d.tick();assert.equal(f.d.jobs.get(id).state,'dispatch-pending');assert.equal(f.d.jobs.get(id).evidence.outcome,undefined);
 f.time(1000+DAY+1);await f.d.tick();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(j.state,'dispatch-uncertain');assert.equal(j.evidence.outcome,'uncertain');assert.equal(j.evidence.reason,'dispatch-not-confirmed');assert.equal(f.counts().dispatches,0);
});
test('a cancel that lands during the re-prepare wins and nothing is typed',async t=>{
 const f=fixture(t);let release,n=0;const hold=new Promise(r=>release=r);
 f.options.prepare=f.d.prepare=async()=>{if(n++===0)return {busy:true,cli:'claude',tier:'transcript'};await hold;return prep(f);};
 f.state.target='working';const id=await start(f);f.state.target='waiting';f.time(1000+backoffMs(1));
 const tick=f.d.tick();await new Promise(r=>setImmediate(r));
 assert.throws(()=>f.d.cancel(id,'parent'),{code:'delegation-busy'}); // the slot is held; cancel directly
 f.d.jobs.get(id).state='cancelled';release();await tick;await settle(f);
 assert.equal(f.counts().dispatches,0);assert.equal(f.d.jobs.get(id).state,'cancelled');
});

// F2/F4: the unconfirmed 5-minute rule covers every non-Cursor target; the match deadline is transcript-tier only.
test('a state-tier job left dispatch-uncertain resolves dispatch-not-confirmed 5 minutes after its last dispatch attempt, not at 24 h',async t=>{
 const stateTierPrepare=async()=>({cli:'gemini',tier:'state',expectedText:'x',cursor:{file:null}});
 const f=fixture(t,{dispatch:flaky([Error('lost ack')]).dispatch});f.d.prepare=stateTierPrepare;
 const id=await start(f);assert.equal(f.d.jobs.get(id).tier,'state');assert.equal(f.d.get(id,'parent').state,'dispatch-uncertain');
 f.state.parent='waiting';f.time(1000+5*MIN-1000);await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,null);
 f.time(1000+5*MIN);await f.d.tick();await settle(f);
 const v=f.d.get(id,'parent');assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'dispatch-not-confirmed');assert.equal(v.state,'delivered');assert.equal(f.counts().notifications,1);
 const CHAT=randomUUID(),c=fixture(t,{dispatch:flaky([Error('lost ack')]).dispatch});c.d.prepare=async()=>({cli:'cursor',tier:'state',expectedText:'x',cursor:{file:null,chat:CHAT}});
 const cid=await start(c);assert.equal(c.d.get(cid,'parent').state,'dispatch-uncertain');c.time(1000+10*MIN);await c.d.tick();assert.equal(c.d.get(cid,'parent').outcome,null);
});
test('a state-tier watching job is not resolved by the match deadline',async t=>{
 const f=fixture(t,{dispatch:silent});f.d.prepare=async()=>({cli:'gemini',tier:'state',expectedText:'x',cursor:{file:null}});
 const id=await start(f);assert.equal(f.d.jobs.get(id).state,'watching');f.state.parent='waiting';f.time(1000+10*MIN);await f.d.tick();
 assert.notEqual(f.d.get(id,'parent').outcomeReason,'turn-not-matched');assert.notEqual(f.d.jobs.get(id).evidence.reason,'turn-not-matched');
});
test('a watching shared-Codex-target job (cli codex, no state tier) unmatched 5 minutes resolves uncertain turn-not-matched',async t=>{
 const f=fixture(t,{dispatch:silent});const prep=f.d.prepare;f.d.prepare=async(...a)=>({...(await prep.apply(f.d,a)),cli:'codex'});
 const id=await start(f);assert.equal(f.d.jobs.get(id).cli,'codex');f.state.parent='waiting';
 f.time(1000+5*MIN-1000);await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,null);
 f.time(1000+5*MIN);await f.d.tick();await settle(f);
 const v=f.d.get(id,'parent');assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'turn-not-matched');
});
test('a watching Vibe-target job unmatched 5 minutes after the confirmed dispatch resolves uncertain turn-not-matched and sends the callback',async t=>{
 const f=fixture(t,{dispatch:silent});const dir=fs.mkdtempSync(path.join(os.tmpdir(),'am-vibe-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const ID='11111111-1111-4111-8111-111111111111';fs.writeFileSync(path.join(dir,'0000000000000001.jsonl'),'');
 f.d.prepare=async()=>({cli:'vibe',expectedText:'x',cursor:{file:null,chat:ID},vibe:{session:ID,file:path.join(dir,'0000000000000001.jsonl'),chat:ID}});
 const id=await start(f);assert.equal(f.d.jobs.get(id).cli,'vibe');f.state.parent='waiting';
 f.time(1000+5*MIN-1000);await f.d.tick();assert.equal(f.d.get(id,'parent').outcome,null);
 f.time(1000+5*MIN);await f.d.tick();await settle(f);
 const v=f.d.get(id,'parent');assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'turn-not-matched');assert.equal(v.state,'delivered');assert.equal(f.counts().notifications,1);
});

// F1/F6: a hung or failing prepare never holds a slot, never types, and a transient failure keeps the queued prompt.
const queuedThen=(f,next)=>{let n=0;f.options.prepare=f.d.prepare=async(...a)=>{if(n++===0)return {busy:true,cli:'claude',tier:'transcript'};return next(...a);};};
test('a prepare that does not settle in time fails create with prepare-timeout and holds no slot',{timeout:3000},async t=>{
 let hang=true;const f=fixture(t,{portTimeoutMs:30,prepare:async()=>hang?new Promise(()=>{}):{cli:'claude',expectedText:'placeholder',cursor:{file:null}}});
 await assert.rejects(()=>f.d.create('parent','target',{requestId:randomUUID(),text:'review'}),e=>e.statusCode===503 && e.code==='prepare-timeout');
 assert.equal(f.d.creating.size,0);assert.equal(f.counts().dispatches,0);hang=false;
 await f.d.create('parent','target',{requestId:randomUUID(),text:'review'}); // no leftover slot: not refused as busy
});
test('a re-dispatch whose prepare hangs is retried later and types nothing',{timeout:3000},async t=>{
 const f=fixture(t,{portTimeoutMs:30});let n=0;
 f.options.prepare=async()=>{if(n++===0)return {busy:true,cli:'claude',tier:'transcript'};return new Promise(()=>{});};
 f.d=f.create(); // a fresh instance built from the same options: its prepare is wrapped
 f.state.target='working';const id=await start(f);f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(f.counts().dispatches,0);assert.equal(j.state,'dispatch-pending');assert.equal(j.reason,'prepare-timeout');
 assert.equal(j.dispatchAttempt,1);assert.ok(j.dispatchPayload);assert.equal(f.d.creating.size,0);
});
test('a re-dispatch whose prepare fails with a transient error keeps the prompt, counts an attempt and retries after a backoff',async t=>{
 const f=fixture(t);queuedThen(f,()=>{throw Object.assign(new Error('socket'),{code:'ECONNRESET'});});
 f.state.target='working';const id=await start(f);f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(f.counts().dispatches,0);assert.equal(j.state,'dispatch-pending');assert.equal(j.reason,'ECONNRESET');
 assert.equal(j.dispatchAttempt,1);assert.ok(j.dispatchPayload);assert.equal(j.dispatchRetryAt,1000+backoffMs(1)+backoffMs(1));
 f.options.prepare=f.d.prepare=async()=>prep(f);f.time(j.dispatchRetryAt);await f.d.tick();await settle(f);
 assert.equal(f.counts().dispatches,1);assert.equal(f.d.jobs.get(id).state,'watching');
});
test('after MAX_DISPATCH_ATTEMPTS prepare failures the job ends dispatch-uncertain and nothing was typed',async t=>{
 const f=fixture(t);queuedThen(f,()=>{throw new Error('boom');});
 f.state.target='working';const id=await start(f);f.state.target='waiting';let at=1000;
 for(let i=0;i<MAX_DISPATCH_ATTEMPTS+2 && f.d.jobs.get(id).state==='dispatch-pending';i++){at=Math.max(at,f.d.jobs.get(id).dispatchRetryAt);f.time(at);await f.d.tick();await settle(f);}
 const j=f.d.jobs.get(id);assert.equal(f.counts().dispatches,0);assert.equal(j.state,'dispatch-uncertain');assert.equal(j.reason,'prepare-failed');
 assert.equal(j.dispatchAttempt,MAX_DISPATCH_ATTEMPTS);assert.equal(j.dispatchPayload,undefined);assert.equal(j.dispatchRetryAt,undefined);
});
test('a re-dispatch whose prepare throws delegation-stale while both identities hold keeps the prompt',async t=>{
 const f=fixture(t);queuedThen(f,()=>{throw Object.assign(new Error('s'),{status:409,code:'delegation-stale'});});
 f.state.target='working';const id=await start(f);f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(f.counts().dispatches,0);assert.equal(j.state,'dispatch-pending');assert.match(j.dispatchPayload,/^review/);
});

// A: a queued job that ends dispatch-uncertain in its re-pin has no pin to scan; the parent is told it was not confirmed.
async function pinlessEnd(t,name,failPrepare,{attempts}={}){
 const f=fixture(t);queuedThen(f,failPrepare);const w=capture(t);
 f.state.target='working';const id=await start(f);f.state.target='waiting';
 let at=1000;
 for(let i=0;i<(attempts||1) && f.d.jobs.get(id).state==='dispatch-pending';i++){at=Math.max(at,f.d.jobs.get(id).dispatchRetryAt);f.time(at);await f.d.tick();await settle(f);}
 assert.equal(f.d.jobs.get(id).state,'dispatch-uncertain',name);
 f.state.parent='waiting';
 await tickAt(f,at+5000);await tickAt(f,at+10000);
 const v=f.d.get(id,'parent'),j=f.d.jobs.get(id);
 assert.deepEqual(w.filter(x=>x.includes('delegation-scan')),[],name+': no scan error');
 assert.equal(v.outcome,'uncertain',name);assert.equal(v.outcomeReason,'dispatch-not-confirmed',name);
 assert.equal(f.counts().dispatches,0,name);assert.equal(f.counts().notifications,1,name);assert.equal(v.state,'delivered',name);
 return {f,j,id};
}
test('a queued job whose re-pin ends it on a decision error is resolved dispatch-not-confirmed, never scanned, and the callback is sent once',async t=>{
 const {j}=await pinlessEnd(t,'decision',()=>{throw Object.assign(new Error('x'),{code:'delegation-trace'});});
 assert.equal(j.reason,'delegation-trace');assert.equal(j.dispatchPayload,undefined);assert.equal(j.dispatchRetryAt,undefined);
});
test('a queued job whose re-pin fails until the attempt cap is resolved dispatch-not-confirmed, never scanned, and the callback is sent once',async t=>{
 const {j}=await pinlessEnd(t,'cap',()=>{throw new Error('boom');},{attempts:MAX_DISPATCH_ATTEMPTS+2});
 assert.equal(j.reason,'prepare-failed');assert.equal(j.dispatchAttempt,MAX_DISPATCH_ATTEMPTS);
});

import {matchDeadline} from '../src/delegation-dispatch.js';
import {resetLogOnce} from '../src/log-once.js';
// B: failures a background tick would otherwise swallow are logged once.
test('a re-dispatch whose prepare fails with a non-decision error logs once per job and code, a decision error does not',async t=>{
 const w=capture(t);resetLogOnce();
 const f=fixture(t);queuedThen(f,()=>{throw Object.assign(new Error('socket'),{code:'ECONNRESET'});});
 f.state.target='working';const id=await start(f);f.state.target='waiting';
 for(let i=0;i<3;i++){f.time(Math.max(f.d.jobs.get(id).dispatchRetryAt,1000));await f.d.tick();await settle(f);}
 assert.equal(f.d.jobs.get(id).dispatchAttempt,3);
 assert.equal(w.filter(x=>x.includes('delegation-repin:'+id+':ECONNRESET')).length,1);
 const g=fixture(t);queuedThen(g,()=>{throw Object.assign(new Error('x'),{code:'delegation-trace'});});
 g.state.target='working';const gid=await start(g);g.state.target='waiting';g.time(1000+backoffMs(1));await g.d.tick();await settle(g);
 assert.equal(w.filter(x=>x.includes('delegation-repin:'+gid)).length,0);
});
test('an unexpected throw inside the detached re-dispatch is logged once and the job backs off instead of re-preparing every tick',async t=>{
 const w=capture(t);resetLogOnce();
 const f=fixture(t);let calls=0;queuedThen(f,()=>{calls++;return undefined;}); // r.expectedText throws a TypeError
 f.state.target='working';const id=await start(f);f.state.target='waiting';
 f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 const j=f.d.jobs.get(id);assert.equal(j.state,'dispatch-pending');assert.equal(j.dispatchRetryAt,1000+2*backoffMs(1));assert.equal(f.d.creating.size,0);
 assert.equal(w.filter(x=>x.includes('delegation-redispatch:'+id+':UNKNOWN')).length,1);
 await f.d.tick();await settle(f);assert.equal(calls,1,'not prepared again before the retry time');
 f.time(j.dispatchRetryAt);await f.d.tick();await settle(f);assert.equal(calls,2);
 assert.equal(w.filter(x=>x.includes('delegation-redispatch:'+id)).length,1,'logged once');
});

// D: coverage of the queued-job and tick paths.
test('a queued job whose target pane is replaced while it waits ends target-gone and nothing is typed',async t=>{
 const f=fixture(t);queuedThen(f,async()=>{f.identities.target='t2';return prep(f);}); // the pane changes during the re-pin
 f.state.target='working';const id=await start(f);f.state.target='waiting';
 f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 assert.equal(f.counts().dispatches,0);await f.d.tick();assert.equal(f.d.jobs.get(id).evidence.reason,'target-gone');
 const g=fixture(t);queuedThen(g,async()=>prep(g));
 g.state.target='working';const gid=await start(g);g.identities.target='t2';g.state.target='waiting';g.time(1000+backoffMs(1));await g.d.tick();await settle(g);
 assert.equal(g.counts().dispatches,0);assert.equal(g.d.jobs.get(gid).evidence.reason,'target-gone');
});
test('a job still being typed is not resolved by the 5-minute rule',async t=>{
 const f=fixture(t,{dispatch:()=>new Promise(()=>{})});
 const p=f.d.create('parent','target',{requestId:randomUUID(),text:'review'});p.catch(()=>{});
 await new Promise(r=>setImmediate(r));await until(()=>f.d.jobs.size);
 const j=[...f.d.jobs.values()][0];assert.equal(j.state,'dispatching');assert.equal(f.d.creating.get('target').id,j.id);
 f.time(1000+5*MIN);await f.d.tick();assert.equal(j.evidence.outcome,undefined);
 matchDeadline(f.d,j);assert.equal(j.evidence.outcome,undefined,'the held job is left to its dispatch');
 f.d.creating.delete('target');matchDeadline(f.d,j);assert.equal(j.evidence.outcome,'uncertain','a job nobody holds is resolved');
});
test('a re-pin error that is a decision ends the job at once, with no retry, no attempt and nothing typed',async t=>{
 const cases=[[{code:'delegation-unsupported'},'delegation-unsupported'],[{code:'codex-binding-stale'},'codex-binding-stale'],[{statusCode:409},'prepare-failed'],[{status:409},'prepare-failed']];
 for(const [props,reason] of cases){
  const f=fixture(t);queuedThen(f,()=>{throw Object.assign(new Error('x'),props);});
  f.state.target='working';const id=await start(f);f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
  const j=f.d.jobs.get(id),label=JSON.stringify(props);
  assert.equal(j.state,'dispatch-uncertain',label);assert.equal(j.reason,reason,label);assert.equal(j.dispatchAttempt,0,label);
  assert.equal(j.evidence.outcome,'uncertain',label);assert.equal(j.evidence.reason,'dispatch-not-confirmed',label);
  assert.equal(j.dispatchPayload,undefined,label);assert.equal(j.dispatchRetryAt,undefined,label);assert.equal(f.counts().dispatches,0,label);
 }
});
test('a parent cancel of an idle queued job cancels it, drops the payload and nothing is typed when the target rests',async t=>{
 const f=fixture(t);busyThen(f,[{busy:true,cli:'claude',tier:'transcript'}]);f.state.target='working';const id=await start(f);
 assert.equal(f.d.creating.size,0);assert.ok(f.d.jobs.get(id).dispatchPayload);
 assert.equal(f.d.cancel(id,'parent').state,'cancelled');
 assert.equal(f.d.jobs.get(id).dispatchPayload,undefined);assert.equal(readJournal(f,id).dispatchPayload,undefined);
 f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 assert.equal(f.counts().dispatches,0);assert.equal(f.d.jobs.get(id).state,'cancelled');
});
test('a queued job survives a restart and is typed once when the target rests',async t=>{
 const f=fixture(t);queuedThen(f,async()=>prep(f));f.state.target='working';const id=await start(f);
 const r=f.create();const j=r.jobs.get(id);
 assert.equal(j.state,'dispatch-pending');assert.equal(j.expectedHash,null);assert.equal(j.dispatchRetryAt,1000+backoffMs(1));assert.ok(j.dispatchPayload.includes(id));
 f.state.target='waiting';f.time(1000+backoffMs(1));await r.tick();await Promise.all([...r.inflight]);
 assert.equal(f.counts().dispatches,1);assert.equal(r.jobs.get(id).state,'watching');
 f.append(answer());f.state.parent='waiting';f.time(1000+backoffMs(1)+5000);await r.tick();await Promise.all([...r.callbackInflight]);
 assert.equal(r.get(id,'parent').outcome,'completed');assert.equal(f.counts().dispatches,1);assert.equal(f.counts().notifications,1);
});
test('a parent that is busy for 10 minutes gets between 10 and 13 callback attempts',async t=>{
 const {f,calls}=await busyParent(t);
 for(let at=1000;at<=1000+10*60000;at+=5000)await tickAt(f,at);
 assert.ok(calls()>=10 && calls()<=13,'attempts: '+calls());
});
test('a hung observe port skips its job for one tick and the other jobs still progress',{timeout:3000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-delegation-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files={target:path.join(root,'t1.jsonl'),target2:path.join(root,'t2.jsonl')};
 for(const p of Object.values(files))fs.writeFileSync(p,JSON.stringify(answer('old answer'))+'\n');
 const state={parent:'working',parent2:'working',target:'waiting',target2:'waiting'},identities={parent:'p1',parent2:'p2',target:'t1',target2:'t2'};
 const notified=[];capture(t);resetLogOnce();
 const f=new Delegations({dir:path.join(root,'journal'),identity:id=>identities[id],portTimeoutMs:30,assertWritable:()=>{},
  state:async id=>state[id],observe:id=>id==='target'?new Promise(()=>{}):Promise.resolve(null),
  prepare:async(p,tg)=>({cli:'claude',tier:tg==='target'?'state':undefined,expectedText:'placeholder',cursor:await traceCheckpoint(files[tg])}),
  dispatch:async(j,payload)=>{j.expectedHash=hash(payload);fs.appendFileSync(files[j.targetId],JSON.stringify(input(payload))+'\n');},
  notify:async j=>{notified.push(j.id);return {ok:true,queued:true,queuedSubmissionId:'native-ack'}}});
 const a=(await f.create('parent','target',{requestId:randomUUID(),text:'review'})).id;
 const b=(await f.create('parent2','target2',{requestId:randomUUID(),text:'review'})).id;
 fs.appendFileSync(files.target2,JSON.stringify(answer())+'\n');state.parent2='waiting';
 await f.tick();await Promise.all([...f.callbackInflight]);
 assert.equal(f.get(b,'parent2').outcome,'completed');assert.deepEqual(notified,[b]);assert.equal(f.get(a,'parent').outcome,null);assert.equal(f.busy,false);
});
test('a re-dispatch that finds the target is now another CLI or tier copies cli and tier onto the job',async t=>{
 const f=fixture(t);queuedThen(f,async()=>prep(f,{cli:'vibe',tier:'state',vibe:{file:null,session:'s',chat:'s'}}));
 f.state.target='working';const id=await start(f);assert.equal(f.d.jobs.get(id).cli,'claude');assert.equal(f.d.jobs.get(id).tier,undefined);
 f.state.target='waiting';f.time(1000+backoffMs(1));await f.d.tick();await settle(f);
 assert.equal(f.d.jobs.get(id).cli,'vibe');assert.equal(f.d.jobs.get(id).tier,'state');
 const g=fixture(t);let n=0;g.options.prepare=g.d.prepare=async()=>n++===0?{busy:true,cli:'claude',tier:'state'}:prep(g);
 g.state.target='working';const gid=await start(g);assert.equal(g.d.jobs.get(gid).tier,'state');
 g.state.target='waiting';g.time(1000+backoffMs(1));await g.d.tick();await settle(g);
 assert.equal(g.d.jobs.get(gid).tier,undefined);
});
test('a job with an unscanned answer at its 24 h expiry sends exactly one callback with still-running-at-expiry',async t=>{
 const f=fixture(t);const id=await start(f);f.append(answer());f.state.parent='waiting';
 f.time(90000000);await f.d.tick();await settle(f);
 const v=f.d.get(id,'parent');
 assert.equal(f.counts().notifications,1);assert.equal(v.outcome,'uncertain');assert.equal(v.outcomeReason,'still-running-at-expiry');assert.equal(v.state,'delivered');
 await f.d.tick();await settle(f);assert.equal(f.counts().notifications,1);
});

test('a hung findTurn port is bounded: the tick finishes and the job stays watching',{timeout:3000},async t=>{
 const c=chatHarness(t);c.f.d.portTimeoutMs=30;
 c.f.d.findTurn=()=>new Promise(()=>{});
 const id=await start(c.f),chat=c.f.d.jobs.get(id).cursor.chat;
 c.f.d.cursorChat=async()=>chat;
 c.write([cursorUser('something else')]);
 await c.f.d.tick();
 assert.equal(c.f.d.get(id,'parent').state,'watching');assert.equal(c.f.d.get(id,'parent').outcome,null);
});

test('hung locate and cursorChat ports are bounded: a chat with no file yet keeps waiting and the tick finishes',{timeout:3000},async t=>{
 const c=chatHarness(t);c.f.d.portTimeoutMs=30;
 const id=await start(c.f);c.f.d.jobs.get(id).cursor.file=null;
 c.f.d.locate=()=>new Promise(()=>{});c.f.d.cursorChat=()=>new Promise(()=>{});
 await c.f.d.tick();
 assert.equal(c.f.d.get(id,'parent').state,'watching');assert.equal(c.f.d.get(id,'parent').outcome,null);
});

// ---- bounded transcript reads (REQ-12, NFR-2) ------------------------------------------
const gated=()=>{let release,fail;const p=new Promise((r,j)=>{release=r;fail=j;});p.catch(()=>{});return {p,release,fail};};
/** The handle class is not exported, so take it from one. */
const handleClass=async()=>{const h=await fsp.open(new URL(import.meta.url));const proto=Object.getPrototypeOf(h);await h.close();return proto;};
const nextTurns=()=>new Promise(r=>setTimeout(r,20));
/** How many handles are opened and closed from here on. */
function handles(t) {
 const open=fsp.open,n={opened:0,closed:0};
 t.mock.method(fsp,'open',async(...args)=>{const h=await open(...args),close=h.close;n.opened++;h.close=async()=>{n.closed++;return close();};return h;});
 return n;
}
/** Holds the scans of the jobs `hold` names: each reads its copy first, then waits for the gate. */
function holdScans(d,hold) {
 const gate=gated(),calls=[],real=d.scan;
 d.scan=async j=>{calls.push(j.id);if(hold(j)){await real(j);await gate.p;return;}await real(j);};
 return {gate,calls:id=>calls.filter(x=>x===id).length};
}
async function twoWatched(t) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-delegation-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files={target:path.join(root,'t1.jsonl'),target2:path.join(root,'t2.jsonl')};
 for(const p of Object.values(files))fs.writeFileSync(p,JSON.stringify(answer('old answer'))+'\n');
 const state={parent:'working',parent2:'working',target:'waiting',target2:'waiting'},identities={parent:'p1',parent2:'p2',target:'t1',target2:'t2'},notified=[];
 const d=new Delegations({dir:path.join(root,'journal'),identity:id=>identities[id],portTimeoutMs:30,assertWritable:()=>{},state:async id=>state[id],
  prepare:async(p,tg)=>({cli:'claude',expectedText:'placeholder',cursor:await traceCheckpoint(files[tg])}),
  dispatch:async(j,payload)=>{j.expectedHash=hash(payload);fs.appendFileSync(files[j.targetId],JSON.stringify(input(payload))+'\n');},
  notify:async j=>{notified.push(j.id);return {ok:true};}});
 const a=(await d.create('parent','target',{requestId:randomUUID(),text:'review'})).id;
 const b=(await d.create('parent2','target2',{requestId:randomUUID(),text:'review'})).id;
 for(const p of Object.values(files))fs.appendFileSync(p,JSON.stringify(answer())+'\n');
 state.parent=state.parent2='waiting';
 return {d,a,b,state,notified,files};
}

test('a cancel during a scan read keeps the job cancelled, and the late read changes nothing and is closed',{timeout:3000},async t=>{
 const f=fixture(t),id=await start(f);f.d.portTimeoutMs=30;f.append(answer());f.state.parent='waiting';
 const proto=await handleClass(),read=proto.read,gate=gated(),entered=gated();
 t.mock.method(proto,'read',async function(...args){entered.release();await gate.p;return read.apply(this,args);});
 const seen=handles(t),before=structuredClone(f.d.jobs.get(id).evidence);
 const ticking=f.d.tick();await entered.p;f.d.cancel(id,'parent');await ticking;
 const written=fs.readFileSync(path.join(f.options.dir,id+'.json'),'utf8');
 assert.deepEqual(seen,{opened:1,closed:0},'the read is still pending');
 gate.release();await nextTurns();
 assert.deepEqual(seen,{opened:1,closed:1},'the handle of a late read is closed');
 await f.d.tick();
 assert.equal(f.d.get(id,'parent').state,'cancelled');assert.deepEqual(f.d.jobs.get(id).evidence,before);
 assert.equal(fs.readFileSync(path.join(f.options.dir,id+'.json'),'utf8'),written);assert.equal(f.counts().notifications,0);
});

test('a read that does not settle leaves its job as it was, starts no second read and does not hold the other job',{timeout:3000},async t=>{
 const f=await twoWatched(t),held=holdScans(f.d,j=>j.id===f.a);
 const before=structuredClone(f.d.jobs.get(f.a));
 await f.d.tick();await Promise.all([...f.d.callbackInflight]);
 assert.deepEqual(f.d.jobs.get(f.a),before,'the pending job changed');
 assert.equal(f.d.get(f.b,'parent2').outcome,'completed');assert.deepEqual(f.notified,[f.b]);assert.equal(f.d.busy,false);
 await f.d.tick();await f.d.tick();
 assert.equal(held.calls(f.a),1,'a second read started');assert.deepEqual(f.d.jobs.get(f.a),before);
 held.gate.release();await nextTurns();
 assert.deepEqual(f.d.jobs.get(f.a),before,'a result was applied with no pass awaiting it');
 await f.d.tick();await Promise.all([...f.d.callbackInflight]);
 assert.equal(held.calls(f.a),1,'the next pass takes the same read');
 assert.equal(f.d.get(f.a,'parent').outcome,'completed');assert.deepEqual(f.notified,[f.b,f.a]);
});

test('a read that never settles leaves its job to the expiry, and nothing else is judged meanwhile',{timeout:3000},async t=>{
 const f=fixture(t),id=await start(f);f.d.portTimeoutMs=30;f.state.parent='waiting';
 const held=holdScans(f.d,()=>true),outcome=()=>f.d.get(id,'parent').outcome;
 await f.d.tick();assert.equal(outcome(),null);
 f.time(1000+5*MIN);await f.d.tick();assert.equal(outcome(),null,'the match deadline was applied during a pending read');
 f.state.target='stopped';await f.d.tick();assert.equal(outcome(),null,'the target state was judged against unread evidence');
 f.time(1000+DAY+1);await f.d.tick();await settle(f);
 const v=f.d.get(id,'parent');
 assert.deepEqual([v.outcomeReason,v.state,f.counts().notifications,held.calls(id)],['still-running-at-expiry','delivered',1,1]);
 await f.d.tick();assert.equal(f.d.scanPending.size,0,'a finished job keeps its pending read');
 held.gate.release();await nextTurns();await f.d.tick();assert.deepEqual(f.d.get(id,'parent'),v);
});

test('a cancelled job drops its pending read, and so does a pruned one',{timeout:3000},async t=>{
 const f=fixture(t),id=await start(f);f.d.portTimeoutMs=30;holdScans(f.d,()=>true);
 await f.d.tick();assert.equal(f.d.scanPending.size,1);
 f.d.cancel(id,'parent');await f.d.tick();assert.equal(f.d.scanPending.size,0);
 f.d.scanPending.set(id,{});f.time(1000+40*DAY);await f.d.tick();
 assert.equal(f.d.jobs.has(id),false);assert.equal(f.d.scanPending.size,0);
});

test('a read error is a scan failure, also when it arrives late, and the handle is closed',{timeout:3000},async t=>{
 const proto=await handleClass();
 for(const late of [false,true]){
  const f=fixture(t),id=await start(f);f.d.portTimeoutMs=30;
  const gate=gated(),boom=()=>Object.assign(Error('read failed'),{code:'EIO'});
  const read=t.mock.method(proto,'read',async()=>{if(late)await gate.p;throw boom();}),seen=handles(t);
  await f.d.tick();
  if(late){assert.equal(f.d.get(id,'parent').outcome,null);gate.release();await nextTurns();await f.d.tick();}
  assert.equal(f.d.get(id,'parent').outcomeReason,'trace-unavailable-or-changed:EIO',String(late));
  assert.deepEqual(seen,{opened:1,closed:1});
  read.mock.restore();fsp.open.mock.restore();
 }
});

test('a pending read of the old file is not applied to a new pin',{timeout:3000},async t=>{
 const f=fixture(t),id=await start(f);f.d.portTimeoutMs=30;f.append(answer('from the old file'));
 const held=holdScans(f.d,j=>j.cursor.file===f.file);
 await f.d.tick();
 const next=f.file+'.next';fs.writeFileSync(next,'');
 f.d.jobs.get(id).cursor=await traceCheckpoint(next);
 fs.appendFileSync(next,JSON.stringify(answer('unmatched'))+'\n');
 await f.d.tick();assert.equal(held.calls(id),1,'no second read while the first is pending');
 held.gate.release();await nextTurns();await f.d.tick();
 const j=f.d.jobs.get(id);
 assert.equal(held.calls(id),2);assert.equal(j.cursor.file,next);assert.equal(j.cursor.offset,fs.statSync(next).size);
 assert.equal(j.evidence.answer,undefined);assert.equal(j.evidence.outcome,undefined);
});

test('a marker move whose first read hangs saves the new pin and is scanned by a later pass',{timeout:3000},async t=>{
 const f=fixture(t),next=f.file+'.found';let payload,chat='old';
 f.d.prepare=async()=>({cli:'cursor',expectedText:'placeholder',cursor:{...await traceCheckpoint(f.file),chat:'old'}});
 f.d.dispatch=async(j,p)=>{payload=p;j.expectedHash=hash(p);};
 const id=await start(f);f.d.portTimeoutMs=30;
 fs.writeFileSync(next,[{role:'user',message:{content:[{type:'text',text:payload}]}},{role:'assistant',message:{content:[{type:'text',text:'found it'}]}},{type:'turn_ended',status:'success'}].map(r=>JSON.stringify(r)+'\n').join(''));
 f.d.cursorChat=async()=>chat;f.d.findTurn=async()=>{chat='new';return {file:next,chat};};
 const held=holdScans(f.d,j=>j.cursor.file===next);
 await f.d.tick();
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.options.dir,id+'.json'),'utf8')).cursor.file,next);
 assert.equal(f.d.get(id,'parent').outcome,null);
 held.gate.release();await nextTurns();await f.d.tick();
 const v=f.d.get(id,'parent');assert.deepEqual([v.outcome,v.result],['completed','found it']);
});

test('progress held back by the 30 s is still written while a read is pending',{timeout:3000},async t=>{
 const f=fixture(t),id=await start(f);f.d.portTimeoutMs=30;await f.d.tick();
 const disk=()=>JSON.parse(fs.readFileSync(path.join(f.options.dir,id+'.json'),'utf8')).evidence.answer;
 f.append(answer('more','tool_use'));await f.d.tick();f.append(answer(' and more','tool_use'));f.time(2000);await f.d.tick();
 const held=disk();assert.notEqual(held,'more and more');
 holdScans(f.d,()=>true);f.time(60000);await f.d.tick();assert.equal(disk(),'more and more');
});


// ---- lock release (REQ-1) ------------------------------------------------------------
/** Job 1 (parent -> target) after `records` were scanned, with its parent still working, beside two bystanders. */
async function firstJob(t,records=[answer()],overrides={}) {
 const f=fixture(t,overrides);Object.assign(f.identities,{other:'o1',third:'h1'});Object.assign(f.state,{other:'working',third:'waiting'});
 const id=await start(f);for(const r of records)f.append(r);await f.d.tick();
 return {f,id,job:f.d.jobs.get(id)};
}
const delegate=(f,parentId,targetId)=>f.d.create(parentId,targetId,{requestId:randomUUID(),text:'more'});
const busyCode={code:'delegation-busy'};

test('a finished child takes new work while its parent is busy, and both callbacks are delivered',async t=>{
 for(const [reason,outcome] of [['end_turn','completed'],['max_tokens','failed']]){
  const {f,id}=await firstJob(t,[answer('first run',reason)]);
  assert.equal(f.d.get(id,'parent').outcome,outcome);const first=f.d.get(id,'parent');
  const second=(await delegate(f,'parent','target')).id;
  assert.equal(f.counts().dispatches,2);assert.equal(f.d.hasActive('parent','target'),true);
  // The real scan: the second prompt in the same transcript is not another input of job 1.
  await f.d.tick();
  assert.equal(f.d.jobs.get(second).evidence.matched,true);assert.equal(f.d.get(second,'parent').outcome,null);
  assert.deepEqual([f.d.get(id,'parent').outcome,f.d.get(id,'parent').outcomeReason,f.d.get(id,'parent').result],[outcome,first.outcomeReason,'first run']);
  f.append(answer('second run'));f.state.parent='waiting';await f.d.tick();await settle(f);await f.d.tick();await settle(f);
  assert.deepEqual([id,second].map(x=>f.d.get(x,'parent').state),['delivered','delivered']);
  assert.equal(f.d.get(id,'parent').result,'first run');assert.equal(f.d.get(second,'parent').result,'second run');
  assert.equal(f.counts().notifications,2);
 }
});
test('a finished child takes new work from another parent, but still cannot delegate itself',async t=>{
 const {f}=await firstJob(t);
 await assert.rejects(()=>delegate(f,'target','third'),busyCode);
 await delegate(f,'other','target');
});
test('a job without an outcome, blocked or uncertain keeps the lock',async t=>{
 const {f,job}=await firstJob(t,[]);
 await assert.rejects(()=>delegate(f,'other','target'),busyCode,'no outcome');
 for(const [outcome,reason] of [['blocked','input-required'],['uncertain','still-running-at-expiry'],['uncertain','turn-not-matched'],
   ['uncertain','target-chat-changed'],['uncertain','another-user-input'],['uncertain','dispatch-not-confirmed'],['uncertain','no-final-result']]){
  Object.assign(job.evidence,{outcome,reason});f.d.save(job);
  await assert.rejects(()=>delegate(f,'other','target'),busyCode,outcome+' '+reason);
 }
});
/** Job 1 as it-5 will leave it: an outcome that keeps the lock, and a target that is gone. */
async function goneTarget(t,outcome='blocked') {
 const made=await firstJob(t,[]);
 Object.assign(made.job.evidence,{outcome,reason:outcome==='blocked'?'input-required':'target-gone'});made.job.targetGone=true;made.f.d.save(made.job);
 return made;
}
test('a gone target takes new work, whatever the outcome of the old job',async t=>{
 for(const outcome of ['blocked','uncertain']){
  const {f,id}=await goneTarget(t,outcome);
  await delegate(f,'other','target');
  assert.equal(f.d.hasActive('parent','target'),true,'the old callback is still owed');assert.equal(f.d.get(id,'parent').outcome,outcome);
 }
});
test('a gone target may delegate, but not to the parent that is owed its callback',async t=>{
 const {f}=await goneTarget(t);
 await assert.rejects(()=>delegate(f,'target','parent'),busyCode);
 await delegate(f,'target','third');
});
test('an agent owed a callback is not a target, also when its job target is gone',async t=>{
 const done=await firstJob(t);await assert.rejects(()=>delegate(done.f,'other','parent'),busyCode);
 const gone=await goneTarget(t);await assert.rejects(()=>delegate(gone.f,'other','parent'),busyCode);
});
test('jobs that only wait for their callback still count toward the 100 active jobs',async t=>{
 const {f,job}=await firstJob(t);
 for(let i=0;i<99;i++){const id=randomUUID();f.d.jobs.set(id,{...job,id,parentId:'p'+i,targetId:'t'+i});}
 await assert.rejects(()=>delegate(f,'other','target'),{code:'delegation-limit'});
});
test('the dispatch of a second job does not block cancelling the finished first one',async t=>{
 let release,n=0;const hold=new Promise(r=>release=r);let made;
 const dispatch=async(j,payload)=>{if(n++)await hold;j.expectedHash=hash(payload);made.f.append(input(payload));};
 const f=fixture(t,{dispatch});made={f};
 const id=await start(f);f.append(answer());await f.d.tick();
 let refused;const second=randomUUID(),creating=f.d.create('parent','target',{requestId:second,text:'more'});creating.catch(e=>{refused=e;});
 await until(()=>n===2 || refused);assert.ifError(refused);
 assert.equal(f.d.cancel(id,'parent').state,'cancelled');
 assert.throws(()=>f.d.cancel(second,'parent'),busyCode,'the job being typed is still not cancellable');
 release();await creating;assert.equal(f.d.get(second,'parent').state,'watching');
});

// ---- one callback per parent at a time (F4) ---------------------------------------------
/** Three finished jobs: two of `parent`, one of `other`; both parents rest. */
async function owed(t,notify) {
 const {f,id}=await firstJob(t,[answer()],{notify});
 const second=(await delegate(f,'parent','third')).id,third=(await delegate(f,'other','target')).id;
 for(const x of [second,third]){const j=f.d.jobs.get(x);Object.assign(j.evidence,{outcome:'completed',reason:'harness-end-turn'});f.d.save(j);}
 f.state.parent=f.state.other='waiting';
 return {f,first:id,second,third};
}
const ok={ok:true,queued:true,queuedSubmissionId:'native-ack'};

test('a second callback of a parent waits for a later pass, also when the first returns at once',async t=>{
 const calls=[],o=await owed(t,async j=>{calls.push(j.id);return ok;});
 await o.f.d.tick();assert.deepEqual(calls,[o.first,o.third]);
 assert.equal(o.f.d.get(o.second,'parent').delivery.attempts,0,'the waiting job counts no attempt');
 await o.f.d.tick();assert.deepEqual(calls,[o.first,o.third,o.second]);
});
test('a hung paste holds the other callbacks of its parent only, and an expired job stops holding them',async t=>{
 let release;const hold=new Promise(r=>release=r),calls=[];
 const o=await owed(t,async j=>{calls.push(j.id);if(j.id===calls[0])await hold;return ok;});
 for(let i=0;i<3;i++)await o.f.d.tick();
 assert.deepEqual(calls,[o.first,o.third],'a second paste to the hung parent started');
 assert.equal(o.f.d.get(o.third,'other').state,'delivered');
 const j=o.f.d.jobs.get(o.second);j.expiresAt=4*DAY;o.f.d.save(j);o.f.time(2*DAY);
 await o.f.d.tick();await o.f.d.tick();
 assert.equal(o.f.d.get(o.first,'parent').state,'expired');assert.deepEqual(calls,[o.first,o.third,o.second]);
 release();await nextTurns();
});

// ---- target gone (F5): the tick records it, which releases the lock ----------------------
const targetFields=(f,id)=>{const j=f.d.jobs.get(id);return [j.targetGone,j.evidence.outcome,j.evidence.reason];};
const saved=(f,id)=>JSON.parse(fs.readFileSync(path.join(f.options.dir,id+'.json'),'utf8'));

test('a watching job whose Claude target is cleared gets targetGone at that tick and the target takes new work',async t=>{
 const {f,id}=await firstJob(t,[]);f.identities.target='t2';
 await assert.rejects(()=>delegate(f,'other','target'),busyCode);
 await f.d.tick();
 assert.deepEqual(targetFields(f,id),[true,'uncertain','target-gone']);
 assert.deepEqual([saved(f,id).targetGone,saved(f,id).evidence.reason],[true,'target-gone']);
 await delegate(f,'other','target');
 assert.equal(f.create().jobs.get(id).targetGone,true,'survives a restart');
});
for(const [name,pair] of [['the target takes new work',['other','target']],['the cleared agent delegates to a third',['target','third']]]){
 test(`a blocked job whose target is then cleared keeps blocked and ${name}`,async t=>{
  const {f,id,job}=await firstJob(t,[]);Object.assign(job.evidence,{outcome:'blocked',reason:'input-required'});f.d.save(job);
  f.identities.target='t2';await f.d.tick();
  assert.deepEqual(targetFields(f,id),[true,'blocked','input-required']);assert.equal(saved(f,id).targetGone,true);
  await delegate(f,...pair);
  f.state.parent='waiting';await f.d.tick();
  assert.equal(f.d.get(id,'parent').state,'delivered');assert.equal(f.d.get(id,'parent').outcome,'blocked');
 });
}
test('a Cursor target cleared to another chat ends target-chat-changed, carries no targetGone and stays refused',async t=>{
 const c=chatHarness(t);const ident=uuid=>JSON.stringify({id:'target',sessionUuid:uuid,name:'cur',cli:'cursor',threadId:null,binding:null});
 c.f.identities.target=ident('chat-1');Object.assign(c.f.identities,{other:'o1'});
 const id=await start(c.f);c.f.identities.target=ident('chat-2');c.f.d.cursorChat=async()=>'another-chat';
 await c.f.d.tick();await c.f.d.tick();
 assert.deepEqual(targetFields(c.f,id),[undefined,'uncertain','target-chat-changed']);
 await assert.rejects(()=>delegate(c.f,'other','target'),busyCode);
});
for(const [name,error,after] of [['fails before typing',{code:'input-line-busy'},'ready'],['succeeds',null,'delivered']]){
 test(`a target cleared while the callback is being delivered: the field waits for the delivery, which ${name}`,async t=>{
  let settleNotify;const hold=new Promise((res,rej)=>{settleNotify=()=>error?rej(Object.assign(Error(),error)):res({ok:true});});
  const {f,id}=await firstJob(t,[answer()],{notify:()=>hold});
  f.state.parent='waiting';await f.d.tick();assert.equal(f.d.jobs.get(id).state,'notifying');
  f.identities.target='t2';await f.d.tick();assert.equal(f.d.jobs.get(id).targetGone,undefined);
  settleNotify();await nextTurns();
  assert.equal(f.d.jobs.get(id).state,after);assert.equal(f.d.jobs.get(id).targetGone,undefined);
  await f.d.tick();
  assert.equal(f.d.jobs.get(id).targetGone,after==='ready'?true:undefined);
  await delegate(f,'other','target');
 });
}
test('a repeated create answers for a target-gone job, before and after the tick',async t=>{
 const {f,id}=await firstJob(t,[]);const again=()=>f.d.create('parent','target',{requestId:id,text:'review'});
 f.identities.target='t2';assert.equal((await again()).id,id);
 await f.d.tick();assert.equal((await again()).outcomeReason,'target-gone');
 assert.equal(f.d.parentValid(f.d.jobs.get(id)),true);assert.equal(f.d.get(id,'parent').outcome,'uncertain');
 f.identities.parent='p2';await assert.rejects(again,{code:'delegation-stale'});
});

// ---- a queued spawned job and the Claude late pin (F7) -----------------------------------
/** A queued job marked spawned; the pane starts stopped and shows no prompt. */
async function queuedSpawn(t,over={}) {
 const pane={ready:false,started:0};
 const f=fixture(t,{classify:(j,e)=>classifyDispatchError('tui',e),promptReady:()=>pane.ready,ensureRunning:()=>{pane.started++;},...over});
 const real=f.d.prepare;let first=true;f.d.prepare=async(...a)=>{if(first){first=false;return {busy:true,cli:'claude'};}return real(...a);};
 f.state.target='working';const id=await start(f);
 Object.assign(f.d.jobs.get(id),{spawned:true});f.d.save(f.d.jobs.get(id));
 return {f,id,pane,job:f.d.jobs.get(id)};
}
const pass=async(f,at)=>{f.time(at);await f.d.tick();await Promise.all(f.d.inflight);};

test('a queued spawned job is typed only once the pane shows an empty prompt, also after a restart',async t=>{
 const {f,id,pane}=await queuedSpawn(t);f.state.target='waiting';
 await pass(f,10000);await pass(f,20000);
 assert.deepEqual([f.counts().dispatches,pane.started,f.d.jobs.get(id).state],[0,0,'dispatch-pending']);
 const restarted=f.create();await restarted.tick();assert.equal(f.counts().dispatches,0);
 pane.ready=true;await pass(f,30000);
 assert.equal(f.counts().dispatches,1);
});
test('a prompt that is gone after the re-pin is not typed into',async t=>{
 const {f,pane}=await queuedSpawn(t);f.state.target='waiting';pane.ready=true;
 const real=f.d.prepare;f.d.prepare=async(...a)=>{pane.ready=false;return real(...a);};
 await pass(f,10000);assert.equal(f.counts().dispatches,0);
});
test('a stopped spawned target is started, once per backoff step, and typed once it is ready',async t=>{
 const {f,id,pane,job}=await queuedSpawn(t);f.state.target='stopped';
 let at=job.dispatchRetryAt;await pass(f,at);
 assert.deepEqual([pane.started,f.counts().dispatches,f.d.jobs.get(id).dispatchAttempt],[1,0,1]);
 await pass(f,at+4000);assert.equal(pane.started,1,'not on every tick');
 at+=backoffMs(1);await pass(f,at);assert.equal(pane.started,2);
 pane.ready=true;f.state.target='waiting';await pass(f,at+backoffMs(2));
 assert.deepEqual([pane.started,f.counts().dispatches],[2,1]);
});
test('a spawned target that keeps exiting stops being started at the attempt cap',async t=>{
 const {f,id,pane}=await queuedSpawn(t,{ensureRunning:undefined});let starts=0;
 f.d.ensureRunning=()=>{starts++;throw Object.assign(Error('x'),{code:'ENOENT'});};f.state.target='stopped';
 let at=10000;for(let i=0;i<MAX_DISPATCH_ATTEMPTS+3 && f.d.jobs.get(id).state==='dispatch-pending';i++){await pass(f,at);at+=60000;}
 const j=f.d.jobs.get(id);assert.equal(starts,MAX_DISPATCH_ATTEMPTS);assert.deepEqual([j.state,j.evidence.reason],['dispatch-uncertain','dispatch-not-confirmed']);
});

/** A Claude job pinned by sessionUuid, with no transcript yet. */
async function lateClaude(t,over={}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-late-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'u1.jsonl'),seen={locate:[],find:0};let payload;
 const f=fixture(t,{promptReady:()=>true,prepare:async()=>({cli:'claude',expectedText:'x',cursor:{file:null,chat:'u1',offset:0}}),
  dispatch:async(j,text)=>{payload=text;j.expectedHash=hash(text);},cursorChat:async()=>'u1',findTurn:async()=>{seen.find++;return null;},
  locate:async(cli,id)=>{seen.locate.push([cli,id]);return fs.existsSync(file)?file:null;},...over});
 const id=await start(f);
 const write=(...records)=>fs.appendFileSync(file,records.map(r=>JSON.stringify(r)+'\n').join(''));
 return {f,id,file,seen,write,payload:()=>payload};
}
test('a late-pinned Claude job waits for the file, is not read as moved, takes dev and ino on first sight and matches',async t=>{
 const {f,id,file,seen,write,payload}=await lateClaude(t);
 await f.d.tick();await f.d.tick();
 assert.deepEqual([f.d.jobs.get(id).evidence.outcome,seen.locate[0]],[undefined,['claude','u1']]);
 write(input(payload()),answer('late hello'));
 await f.d.tick();await f.d.tick();
 const j=f.d.jobs.get(id),s=fs.statSync(file);
 assert.deepEqual([j.evidence.outcome,j.evidence.answer,j.cursor.dev,j.cursor.ino,seen.find],['completed','late hello',s.dev,s.ino,0]);
});
test('a late-pinned Claude job whose file never appears ends turn-not-matched at the match deadline',async t=>{
 const {f,id}=await lateClaude(t);f.time(1000+5*MIN);await f.d.tick();
 assert.equal(f.d.jobs.get(id).evidence.reason,'turn-not-matched');
});
test('a target gone before the late file was looked for still gives its answer',async t=>{
 const {f,id,write,payload}=await lateClaude(t);
 write(input(payload()),answer('quick'));f.identities.target='t2';await f.d.tick();
 const j=f.d.jobs.get(id);assert.deepEqual([j.evidence.outcome,j.evidence.answer,j.targetGone],['completed','quick',true]);
});

// ---- a late Claude pin waits for an empty prompt (F7): the pane may be showing a dialog ------
const latePrepare=async()=>({cli:'claude',expectedText:'x',cursor:{file:null,chat:'u1',offset:0}});
function latePane(t,over={}) {
 const pane={ready:false,started:0};
 const f=fixture(t,{prepare:latePrepare,promptReady:()=>pane.ready,ensureRunning:()=>{pane.started++;},classify:(j,e)=>classifyDispatchError('tui',e),...over});
 return {f,pane};
}
const onDisk=(f,id)=>JSON.parse(fs.readFileSync(path.join(f.options.dir,id+'.json'),'utf8'));

test('a late pin types nothing into a running pane that shows no empty prompt, and types once it does, also after a restart',async t=>{
 const {f,pane}=latePane(t);const id=await start(f);
 assert.deepEqual([f.counts().dispatches,onDisk(f,id).state,onDisk(f,id).promptGated,onDisk(f,id).spawned],[0,'dispatch-pending',true,undefined]);
 await pass(f,10000);f.d=f.create();await pass(f,20000);
 assert.deepEqual([f.counts().dispatches,pane.started],[0,0]);
 pane.ready=true;await pass(f,30000);assert.equal(f.counts().dispatches,1);
});
test('a late pin is typed at once into a ready pane, and a retry of it waits for the prompt again',async t=>{
 let n=0;const {f,pane}=latePane(t,{dispatch:async()=>{if(n++===0)throw busy();}});pane.ready=true;
 const id=await start(f);assert.deepEqual([n,onDisk(f,id).promptGated],[1,true]);
 pane.ready=false;await pass(f,10000);assert.equal(n,1);
 pane.ready=true;await pass(f,20000);assert.equal(n,2);
});
test('a late pin for a stopped pane is queued; the tick starts it and types once its prompt is empty',async t=>{
 const {f,pane}=latePane(t);f.state.target='stopped';const id=await start(f);
 assert.deepEqual([f.counts().dispatches,pane.started],[0,0]);
 let at=f.d.jobs.get(id).dispatchRetryAt;await pass(f,at);
 assert.deepEqual([pane.started,f.counts().dispatches,f.d.jobs.get(id).dispatchAttempt],[1,0,1]);
 pane.ready=true;f.state.target='waiting';await pass(f,at+backoffMs(1));
 assert.deepEqual([pane.started,f.counts().dispatches],[1,1]);
});
test('a queued job whose re-pin turns out to be late waits for the prompt',async t=>{
 const {f,pane}=latePane(t);let first=true;f.d.prepare=async()=>{if(first){first=false;return {busy:true,cli:'claude'};}return latePrepare();};
 f.state.target='working';const id=await start(f);f.state.target='waiting';
 await pass(f,10000);await pass(f,20000);
 assert.deepEqual([f.counts().dispatches,onDisk(f,id).promptGated,onDisk(f,id).state],[0,true,'dispatch-pending']);
 pane.ready=true;await pass(f,30000);assert.equal(f.counts().dispatches,1);
});
test('without the promptReady port a late pin is never typed and ends dispatch-not-confirmed at expiry',async t=>{
 const {f,pane}=latePane(t,{promptReady:undefined});const id=await start(f);
 await pass(f,10000);f.state.target='stopped';await pass(f,20000);
 assert.deepEqual([f.counts().dispatches,pane.started,f.d.jobs.get(id).state],[0,0,'dispatch-pending']);
 await pass(f,1000+DAY);
 assert.deepEqual([f.counts().dispatches,f.d.jobs.get(id).evidence.reason],[0,'dispatch-not-confirmed']);
});
test('a Claude target with a transcript is typed without asking for the prompt',async t=>{
 let asked=0;const f=fixture(t,{promptReady:()=>{asked++;return false;}});const id=await start(f);
 assert.deepEqual([f.counts().dispatches,asked,onDisk(f,id).promptGated],[1,0,undefined]);
});

// ---- the two last parent checks before a callback paste -----------------------------------
test('a parent replaced while its state is read gets no callback: the job is stale and notify is not called',async t=>{
 let pastes=0;
 const f=fixture(t,{notify:async()=>{pastes++;return {ok:true};}});
 const id=await start(f);f.append(answer());f.state.parent='waiting';
 f.d.state=async who=>{if(who==='parent')f.identities.parent='p2';return f.state[who];};
 await pass(f,2000);
 assert.deepEqual([f.d.jobs.get(id).state,pastes],['stale',0]);
});
test('a parent replaced after notify began is refused by the check inside the paste: nothing is typed',async t=>{
 let typed=0,refusal;
 const f=fixture(t,{notify:async(job,verify)=>{f.identities.parent='p2';try{verify();}catch(e){refusal=e.code;throw e;}typed++;return {ok:true};}});
 const id=await start(f);f.append(answer());f.state.parent='waiting';
 await pass(f,2000);
 assert.deepEqual([typed,refusal,f.d.jobs.get(id).state],[0,'delegation-stale','ready']);
});

// ---- why a queued job waits ---------------------------------------------------------------
const queuedAs=async(f,id,at)=>{await pass(f,at);return [f.d.jobs.get(id).state,f.d.get(id,'parent').reason];};
test('a queued job whose target shows a question says input-required, and delegation-busy once it works again',async t=>{
 const {f,id}=await queuedSpawn(t);
 f.state.target='input-required';assert.deepEqual(await queuedAs(f,id,10000),['dispatch-pending','input-required']);
 f.state.target='working';assert.deepEqual(await queuedAs(f,id,20000),['dispatch-pending','delegation-busy']);
 f.state.target='needs-input';assert.deepEqual(await queuedAs(f,id,30000),['dispatch-pending','input-required']);
});
test('a resting target without an empty prompt says input-not-ready, and is typed once it shows one',async t=>{
 const {f,id,pane}=await queuedSpawn(t);f.state.target='waiting';
 assert.deepEqual(await queuedAs(f,id,10000),['dispatch-pending','input-not-ready']);
 assert.equal(onDisk(f,id).reason,'input-not-ready');
 pane.ready=true;await pass(f,20000);assert.equal(f.counts().dispatches,1);
});
test('a job queued for a prompt that is not there yet does not claim the target is busy',async t=>{
 const {f}=latePane(t);const id=await start(f);
 assert.deepEqual([f.d.get(id,'parent').state,f.d.get(id,'parent').reason],['dispatch-pending','input-not-ready']);
});
test('a target that cannot be started says launch-failed, keeps the cause and is started again',async t=>{
 const warned=capture(t);let starts=0,broken=true;
 const {f,id,job}=await queuedSpawn(t,{ensureRunning:()=>{starts++;if(broken)throw Error('no libghostty here');}});
 f.state.target='stopped';let at=job.dispatchRetryAt;
 assert.deepEqual(await queuedAs(f,id,at),['dispatch-pending','launch-failed']);
 assert.equal(onDisk(f,id).startError,undefined,'nothing reads it; the cause is in the log');
 assert.ok(warned.some(line=>line.includes('target') && line.includes('no libghostty here')),warned.join('\n'));
 await pass(f,at+=backoffMs(1));assert.equal(starts,2,'retried as before');
 assert.equal(warned.filter(line=>line.includes('no libghostty here')).length,1,'logged once');
 broken=false;await pass(f,at+=backoffMs(2));
 assert.deepEqual([f.d.get(id,'parent').reason,onDisk(f,id).startError],['input-not-ready',undefined]);
});

// The reason of a waiting job is the current one, not what an earlier attempt left.
test('a queued job whose attempt failed says delegation-busy once the target works, also during its backoff',async t=>{
 const typing=flaky([busy()]);const f=fixture(t,{dispatch:typing.dispatch,classify:(j,e)=>classifyDispatchError('tui',e)});
 const id=await start(f);assert.deepEqual([f.d.jobs.get(id).state,f.d.get(id,'parent').reason],['dispatch-pending','input-line-busy']);
 f.state.target='working';
 assert.deepEqual(await queuedAs(f,id,1001),['dispatch-pending','delegation-busy']);
 assert.equal(onDisk(f,id).reason,'delegation-busy');
 assert.equal(typing.calls(),1,'nothing is typed into a working target');
});
test('a queued job whose re-pin finds the target busy again says delegation-busy',async t=>{
 const f=fixture(t),answers=[{busy:true,cli:'claude'},Object.assign(Error('no'),{code:'EIO'}),{busy:true,cli:'claude'}];
 busyThen(f,answers);f.state.target='working';const id=await start(f);f.state.target='waiting';
 const j=f.d.jobs.get(id);assert.deepEqual(await queuedAs(f,id,j.dispatchRetryAt),['dispatch-pending','EIO']);
 assert.deepEqual(await queuedAs(f,id,j.dispatchRetryAt),['dispatch-pending','delegation-busy']);
 assert.equal(f.counts().dispatches,0);
});
test('a journal that still carries startError loads and its job goes on',async t=>{
 const {f,id,pane}=await queuedSpawn(t),file=path.join(f.options.dir,id+'.json');
 fs.writeFileSync(file,JSON.stringify({...onDisk(f,id),reason:'launch-failed',startError:'UNKNOWN'}));
 f.d=f.create();assert.equal(f.d.quarantined.size,0);
 f.state.target='waiting';pane.ready=true;await pass(f,10000);
 assert.equal(f.counts().dispatches,1);
});

// AM was down past a job's expiry: its transcript is read once more before the job is called still running.
const downPastExpiry=async(t,overrides)=>{
 const f=fixture(t,overrides);const id=await start(f);f.state.parent='waiting';
 return {f,id,restart:()=>{f.time(1000+DAY+1);f.d=f.create();return f.d;}};
};
const ran=async(f,id)=>{await f.d.tick();await settle(f);return f.d.get(id,'parent');};
test('a turn that finished while AM was down past the expiry is reported completed',async t=>{
 const {f,id,restart}=await downPastExpiry(t);f.append(answer('Done while AM was down'));restart();
 const v=await ran(f,id);
 assert.deepEqual([v.outcome,v.outcomeReason,v.state,f.counts().notifications],['completed','harness-end-turn','delivered',1]);
 assert.equal(v.result,'Done while AM was down');
 await ran(f,id);assert.equal(f.counts().notifications,1);assert.equal(f.counts().dispatches,1);
});
test('a turn still running after AM was down past the expiry is still-running-at-expiry',async t=>{
 const {f,id,restart}=await downPastExpiry(t);restart();
 const v=await ran(f,id);
 assert.deepEqual([v.outcomeReason,v.state,f.counts().notifications],['still-running-at-expiry','delivered',1]);
});
test('a last look that hangs holds the expiry for one more pass only',{timeout:3000},async t=>{
 const {f,id,restart}=await downPastExpiry(t,{portTimeoutMs:30});f.append(answer());
 const d=restart(),held=holdScans(d,()=>true);
 await d.tick();assert.deepEqual([d.get(id,'parent').outcome,f.counts().notifications],[null,0]);
 await d.tick();await settle(f);
 const v=d.get(id,'parent');
 assert.deepEqual([v.outcomeReason,v.state,f.counts().notifications,held.calls(id)],['still-running-at-expiry','delivered',1,1]);
 held.gate.release();await nextTurns();await d.tick();assert.equal(f.counts().notifications,1);
});

// A job that AM stopped on while it was being typed, or whose send was never confirmed, may have reached its target.
for(const state of ['dispatching','dispatch-uncertain']){
 const unconfirmed=async(t,overrides)=>{
  const r=await downPastExpiry(t,overrides),j=r.f.d.jobs.get(r.id);j.state=state;r.f.d.save(j);return r;
 };
 test(`S3-02: a ${state} job past its expiry gets one last look and its result is delivered once`,async t=>{
  const {f,id,restart}=await unconfirmed(t);f.append(answer('Done while AM was down'));restart();
  const v=await ran(f,id);
  assert.deepEqual([v.outcome,v.outcomeReason,v.state,f.counts().notifications],['completed','harness-end-turn','delivered',1]);
  assert.equal(v.result,'Done while AM was down');
  await ran(f,id);await ran(f,id);assert.deepEqual(f.counts(),{dispatches:1,notifications:1});
 });
 test(`S3-02: a ${state} job whose prompt the last look finds, with the turn still running, is still-running-at-expiry`,async t=>{
  const {f,id,restart}=await unconfirmed(t);restart();
  const v=await ran(f,id);
  assert.deepEqual([v.outcomeReason,v.state,f.counts().notifications],['still-running-at-expiry','delivered',1]);
  assert.equal(f.counts().dispatches,1);
 });
 test(`S3-02: a hung last look holds a ${state} job for one more pass only`,{timeout:3000},async t=>{
  const {f,id,restart}=await unconfirmed(t,{portTimeoutMs:30});f.append(answer());
  const d=restart(),held=holdScans(d,()=>true);
  await d.tick();assert.deepEqual([d.get(id,'parent').outcome,d.get(id,'parent').state,f.counts().notifications],[null,state,0]);
  await d.tick();await settle(f);
  const v=d.get(id,'parent');
  assert.deepEqual([v.outcomeReason,v.state,f.counts().notifications,held.calls(id)],['dispatch-not-confirmed','delivered',1,1]);
  held.gate.release();await nextTurns();await d.tick();assert.deepEqual(f.counts(),{dispatches:1,notifications:1});
 });
}
test('S3-10: a start failure is logged with the control characters of the session id and the message replaced',async t=>{
 const warned=capture(t),clean=/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/;
 logStartFailure('delegation-start:s3-10',Error('no pane\n[delegations] forged\r\x1b[2J\u2028end'),{scope:'delegations',targetId:'target\nforged'});
 assert.equal(warned.length,2);
 for(const line of warned)assert.match(line,clean);
 assert.match(warned[1],/could not start target forged: no pane \[delegations\] forged  \[2J end$/);
});

// ---- a quarantined delegation -------------------------------------------------------------
test('a quarantined delegation answers its parent delegation-quarantined, another agent 404',async t=>{
 const warned=capture(t);const f=fixture(t),id=await start(f),file=path.join(f.options.dir,id+'.json');
 fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),targetIdentity:undefined}));
 const d=f.create();
 assert.throws(()=>d.get(id,'parent'),e=>e.code==='delegation-quarantined' && e.statusCode===409 && /read the target/.test(e.message));
 assert.throws(()=>d.cancel(id,'parent'),{code:'delegation-quarantined'});
 assert.throws(()=>d.get(id,'other'),{code:'not-found'});
 assert.ok(warned.some(line=>line.includes('invalid-shape')));
});
test('a quarantined file whose parent cannot be known answers the code without detail',async t=>{
 capture(t);const f=fixture(t),id=randomUUID();
 fs.mkdirSync(f.options.dir,{recursive:true});fs.writeFileSync(path.join(f.options.dir,id+'.json'),'{not json');
 const d=f.create();
 assert.throws(()=>d.get(id,'parent'),e=>e.code==='delegation-quarantined' && e.message==='This delegation cannot be read.');
});

// REQ-20..REQ-22, REQ-24: completion by state observation for CLIs without a transcript reader.
// The decider is pure, so these tests drive it with a fake clock and fake state, quietSecs,
// startedAt, changedAt and screen values; stateScreen is tested on recorded grids only.
// Run with: node test/delegation-state-tier.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Delegations,delegationResultText} from '../src/delegations.js';
import { makeNotify } from '../src/delegation-ports.js';
import {decideState,STATE_QUIET_SECS,STATE_GRACE_SECS,STATE_ARM_MARGIN_MS} from '../src/delegation-scan.js';
import {stateScreen,stateObservation,rowsBelowComposer} from '../src/runner.js';
import {cliById} from '../src/config.js';

const HERE=path.dirname(fileURLToPath(import.meta.url));
const AGY=JSON.parse(fs.readFileSync(path.join(HERE,'fixtures/agy-screens.json'),'utf8'));
const LINES=JSON.parse(fs.readFileSync(path.join(HERE,'fixtures/input-lines.json'),'utf8'));
const DAY=86400000,T0=1000000;

// ---- stateScreen on recorded grids -------------------------------------------------
test('stateScreen on the recorded antigravity screens: after_turn idle, permission dialog, working unverified (the menu row decides)',()=>{
 const confirm=cliById('antigravity')?.confirmSubmit;
 assert.equal(stateScreen(AGY.after_turn,confirm,'antigravity'),'idle');
 assert.equal(stateScreen(AGY.permission,confirm,'antigravity'),'dialog');
 assert.equal(stateScreen(AGY.working,confirm,'antigravity'),'unverified');
});
test('stateScreen: gemini, hermes, openclaw and opencode composers have no idle recording, so they are never idle',()=>{
 for(const cli of ['gemini','hermes','openclaw','opencode']){
  for(const kind of ['empty','typed'])assert.equal(stateScreen(LINES[cli][kind],cliById(cli)?.confirmSubmit,cli),'unverified',`${cli} ${kind}`);
 }
});
test('stateScreen: a finished answer containing "1." and "press enter" above an empty composer is idle, not dialog',()=>{
 const grid=structuredClone(AGY.after_turn);
 grid.visibleLines[22].text='  1. Open the file, then press enter to continue';
 grid.visibleLines[24].text='  esc to cancel';
 assert.equal(stateScreen(grid,undefined,'antigravity'),'idle');
});
test('stateScreen: every recorded idle screen is free of dialog matches',()=>{
 const idle=[['antigravity',AGY.after_turn]];
 for(const [cli,screens] of Object.entries(LINES))idle.push([cli,screens.empty]);
 for(const [cli,grid] of idle){
  assert.notEqual(stateScreen(grid,cliById(cli)?.confirmSubmit,cli),'dialog',cli);
  assert.ok(rowsBelowComposer(grid) instanceof Array,cli);
 }
});
test('stateScreen: no snapshot is unverified, and a CLI outside the idle list is never idle even on an empty composer',()=>{
 assert.equal(stateScreen(null,undefined,'antigravity'),'unverified');
 assert.equal(stateScreen(AGY.after_turn,undefined,'gemini'),'unverified');
});
test('stateObservation is null for a pane that is not running',()=>assert.equal(stateObservation('no-such-session'),null));

// ---- the pure decider ----------------------------------------------------------------
const S=1000;
const base={confirmedAt:T0};
const at=(secs)=>T0+secs*S;
const ok={state:'waiting',quietSecs:0,startedAt:T0-5*S,changedAt:T0,screen:'idle'};
const decide=(obs,input)=>decideState(obs,{now:at(130),...ok,...input});

test('constants: quiet 120 s, grace 300 s, arm margin 3 s',()=>{
 assert.equal(STATE_QUIET_SECS,120);assert.equal(STATE_GRACE_SECS,300);assert.equal(STATE_ARM_MARGIN_MS,3000);
});
test('decider: completed only when armed, quiet for 120 s, input seen and screen idle',()=>{
 const armed={...base,armedAt:at(5)};
 const done=decide(armed,{quietSecs:120,changedAt:at(5)});
 assert.deepEqual([done.outcome,done.reason],['completed','state-quiet-idle']);
 assert.equal(decide(armed,{quietSecs:119,changedAt:at(5)}).outcome,undefined,'119 s');
 assert.equal(decide(armed,{quietSecs:null,changedAt:at(5)}).outcome,undefined,'null clock');
 assert.equal(decide(base,{quietSecs:200,changedAt:at(1)}).outcome,undefined,'quiet but never armed');
});
test('decider: a child that ignores Enter is never armed, however it samples, and ends target-never-started at 300 s',()=>{
 const input={state:'working',changedAt:T0+STATE_ARM_MARGIN_MS-1,quietSecs:1};
 assert.deepEqual(decide(base,{...input,now:at(299)}),{});
 const r=decide(base,{...input,now:at(300)});assert.deepEqual([r.outcome,r.reason],['uncertain','target-never-started']);
});
test('decider: a repaint 3 s after confirmedAt arms, even when the turn finished between two ticks', ()=>{
 assert.equal(decide(base,{changedAt:T0+STATE_ARM_MARGIN_MS,quietSecs:10}).armedAt,at(130));
 const r=decide(base,{changedAt:at(4),quietSecs:126});
 assert.equal(r.armedAt,at(130));assert.equal(r.outcome,'completed');
});
test('decider: an input-required marker blocks at once and arms the job',()=>{
 for(const state of ['input-required','needs-input']){
  const r=decide(base,{state,quietSecs:1,changedAt:T0,now:at(2)});
  assert.deepEqual([r.outcome,r.reason,r.armedAt],['blocked','input-required',at(2)],state);
 }
});
test('decider: a dialog at quiet time is blocked, an unverifiable screen is uncertain quiet-unverified, never completed',()=>{
 const armed={...base,armedAt:at(5)};
 let r=decide(armed,{quietSecs:150,screen:'dialog'});assert.deepEqual([r.outcome,r.reason],['blocked','dialog-on-screen']);
 r=decide(armed,{quietSecs:150,screen:'unverified'});assert.deepEqual([r.outcome,r.reason],['uncertain','quiet-unverified']);
});
test('decider: a relaunch after confirmedAt is uncertain target-restarted; a launch at confirmedAt is not',()=>{
 const armed={...base,armedAt:at(5)};
 const r=decide(armed,{startedAt:T0+1,quietSecs:500});assert.deepEqual([r.outcome,r.reason],['uncertain','target-restarted']);
 assert.equal(decide(armed,{startedAt:T0,quietSecs:5}).outcome,undefined);
});
test('decider: a stop after the confirmed dispatch fails, armed or not; an unloaded target is uncertain once armed',()=>{
 for(const o of [base,{...base,armedAt:at(5)}]){
  const r=decide(o,{state:'stopped',changedAt:null,quietSecs:null,startedAt:null});assert.deepEqual([r.outcome,r.reason],['failed','process-stopped-without-result']);
 }
 const r=decide({...base,armedAt:at(5)},{state:'unloaded'});assert.deepEqual([r.outcome,r.reason],['uncertain','target-unloaded']);
 assert.equal(decide(base,{state:'unloaded',changedAt:null,now:at(10)}).outcome,undefined);
 assert.equal(decide(base,{state:'unknown'}).stale,true);
});
test('decider: a job without confirmedAt is left alone',()=>assert.deepEqual(decide({},{quietSecs:500}),{}));

// ---- the tick --------------------------------------------------------------------------
function fixture(t,{tier='state',overrides={}}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'am-state-tier-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const state={parent:'working',target:'waiting'},identities={parent:'p1',target:'t1'};let now=T0,notifications=0,observed=0;
 const f={state,identities,obs:{...ok,screen:'idle'},time:n=>{now=n},counts:()=>({notifications,observed}),pasted:[]};
 f.options={dir:path.join(root,'journal'),identity:id=>identities[id],state:async id=>state[id],assertWritable:()=>{},now:()=>now,
  prepare:async()=>({cli:'gemini',...(tier?{tier}:{}),expectedText:'x',cursor:{file:null}}),dispatch:async()=>{},
  observe:async()=>{observed++;return f.obs;},
  notify:async j=>{notifications++;f.pasted.push(delegationResultText(j));return {ok:true,queued:true};},...overrides};
 f.create=()=>new Delegations(f.options);f.d=f.create();
 return f;
}
const start=async f=>(await f.d.create('parent','target',{requestId:randomUUID(),text:'review'})).id;
const outcome=(f,id)=>{const v=f.d.get(id,'parent');return [v.outcome,v.outcomeReason];};

test('a state-tier job is completed only after arming and 120 s of quiet; the callback says it was inferred',async t=>{
 const f=fixture(t),id=await start(f);assert.equal(f.d.jobs.get(id).tier,'state');assert.equal(f.d.jobs.get(id).evidence.stateObs.confirmedAt,T0);
 f.time(at(130));f.obs={...ok,changedAt:at(5),quietSecs:119};await f.d.tick();
 assert.equal(f.d.jobs.get(id).evidence.stateObs.armedAt,at(130));assert.deepEqual(outcome(f,id),[null,null]);
 f.obs={...f.obs,quietSecs:120};f.state.parent='waiting';await f.d.tick();
 assert.deepEqual(outcome(f,id),['completed','state-quiet-idle']);
 const j=f.d.jobs.get(id);assert.equal(j.evidence.confidence,'state-observation');assert.equal(j.evidence.outcomeAt,at(130));assert.equal(j.expiresAt,at(130)+DAY);
 assert.equal(f.counts().notifications,1);assert.match(f.pasted[0],/AM inferred completion from terminal quiet; verify before relying on it\./);
 assert.equal(f.d.get(id,'parent').confidence,'state-observation');
});
test('a burst of output between two samples resets the clock: a fresh changedAt reads as running',async t=>{
 const f=fixture(t),id=await start(f);
 f.time(at(400));f.obs={...ok,changedAt:at(5),quietSecs:300};await f.d.tick();assert.equal(f.d.jobs.get(id).outcome??f.d.jobs.get(id).evidence.outcome,'completed');
 const g=fixture(t),gid=await start(g);g.time(at(100));g.obs={...ok,changedAt:at(5),quietSecs:100};await g.d.tick();
 g.time(at(125));g.obs={...g.obs,changedAt:at(120),quietSecs:5};await g.d.tick();assert.deepEqual(outcome(g,gid),[null,null]);
});
test('a child that ignores Enter is never armed and ends target-never-started; the callback says what that means',async t=>{
 const f=fixture(t),id=await start(f);f.obs={...ok,state:'working',changedAt:T0+1000,quietSecs:1};
 f.time(at(299));await f.d.tick();assert.deepEqual(outcome(f,id),[null,null]);assert.equal(f.d.jobs.get(id).evidence.stateObs.armedAt,undefined);
 f.time(at(300));f.state.parent='waiting';await f.d.tick();assert.deepEqual(outcome(f,id),['uncertain','target-never-started']);
 assert.match(f.pasted[0],/no activity seen after the dispatch: the child may have ignored it or finished instantly; verify/i);
});
test('input-required blocks at once and a dialog at quiet time is blocked',async t=>{
 const f=fixture(t),id=await start(f);f.state.target='input-required';f.time(at(5));await f.d.tick();assert.deepEqual(outcome(f,id),['blocked','input-required']);
 const g=fixture(t),gid=await start(g);g.time(at(200));g.obs={...ok,changedAt:at(5),quietSecs:150,screen:'dialog'};await g.d.tick();
 assert.deepEqual(outcome(g,gid),['blocked','dialog-on-screen']);
});
test('an unverifiable screen at quiet time is uncertain quiet-unverified, never completed',async t=>{
 const f=fixture(t),id=await start(f);f.time(at(200));f.obs={...ok,changedAt:at(5),quietSecs:150,screen:'unverified'};await f.d.tick();
 assert.deepEqual(outcome(f,id),['uncertain','quiet-unverified']);
});
test('a pane relaunched after confirmedAt is uncertain target-restarted',async t=>{
 const f=fixture(t),id=await start(f);f.time(at(20));f.obs={...ok,startedAt:at(10)};await f.d.tick();assert.deepEqual(outcome(f,id),['uncertain','target-restarted']);
});
test('a stop after the confirmed dispatch fails, armed or not; an unloaded target is uncertain once armed',async t=>{
 const f=fixture(t),id=await start(f);f.state.target='stopped';f.time(at(2));f.obs=null;await f.d.tick();assert.deepEqual(outcome(f,id),['failed','process-stopped-without-result']);
 const g=fixture(t),gid=await start(g);g.time(at(10));g.obs={...ok,changedAt:at(5),quietSecs:5};await g.d.tick();g.state.target='stopped';await g.d.tick();
 assert.deepEqual(outcome(g,gid),['failed','process-stopped-without-result']);
 const h=fixture(t),hid=await start(h);h.time(at(10));h.obs={...ok,changedAt:at(5),quietSecs:5};await h.d.tick();h.state.target='unloaded';await h.d.tick();
 assert.deepEqual(outcome(h,hid),['uncertain','target-unloaded']);
});
test('a state-tier job whose target is gone ends uncertain target-gone and the parent gets one callback',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'am-state-gone-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 for(const how of ['seen by the tick','reported unknown during the observation']){
  const pasted=[],f=fixture(t,{overrides:{notify:makeNotify({store:{get:id=>({id,cli:'claude',name:id})},shared:()=>false,dir:path.join(dir,how),
   codexInput:{agentSource:()=>{throw Object.assign(Error(),{code:'codex-sender-stale'})}},deliver:async(p,input)=>{pasted.push(input.text);return true;}})}});
  const id=await start(f);
  if(how==='seen by the tick')f.identities.target='t2';
  else{f.state.target='unknown';f.d.observe=async()=>{f.identities.target='t2';return null;};}
  await f.d.tick();
  assert.deepEqual([...outcome(f,id),f.d.jobs.get(id).targetGone],['uncertain','target-gone',true],how);
  assert.equal(f.d.get(id,'parent').confidence,'state-observation');
  f.state.parent='waiting';await f.d.tick();await f.d.tick();
  assert.equal(pasted.length,1,how);assert.match(pasted[0],/evidence: target-gone/);
 }
});
test('an unknown state while both identities hold keeps the job watching',async t=>{
 const f=fixture(t),id=await start(f);f.state.target='unknown';await f.d.tick();assert.equal(f.d.jobs.get(id).state,'watching');
});
test('no outcome at the 24 h expiry: uncertain still-running-at-expiry, non-terminal, and the callback is delivered',async t=>{
 const f=fixture(t),id=await start(f);f.obs={...ok,state:'working',changedAt:at(5),quietSecs:1};
 f.time(T0+DAY+1);await f.d.tick();
 assert.deepEqual(outcome(f,id),['uncertain','still-running-at-expiry']);assert.equal(f.d.jobs.get(id).state,'watching');assert.equal(f.d.jobs.get(id).expiresAt,T0+DAY+1+DAY);
 f.state.parent='waiting';await f.d.tick();assert.equal(f.d.get(id,'parent').state,'delivered');assert.equal(f.counts().notifications,1);
});
test('an outcome with a busy parent retries past the original expiresAt and expires callback-undelivered only after outcomeAt + 24 h',async t=>{
 const f=fixture(t),id=await start(f);f.state.target='input-required';f.time(at(5));await f.d.tick();
 const outcomeAt=at(5);f.state.target='waiting';
 f.time(T0+DAY+5);await f.d.tick();assert.equal(f.d.jobs.get(id).state,'watching','past the original expiresAt, still inside the window');
 f.state.parent='waiting';f.time(outcomeAt+DAY);
 f.state.parent='working';await f.d.tick();assert.equal(f.d.jobs.get(id).state,'watching');
 f.time(outcomeAt+DAY+1);await f.d.tick();const v=f.d.get(id,'parent');
 assert.equal(v.state,'expired');assert.equal(v.reason,'callback-undelivered');assert.equal(v.delivery.reason,'callback-undelivered');assert.deepEqual([v.outcome,v.outcomeReason],['blocked','input-required']);
 assert.equal(f.counts().notifications,0);
});
test('a restored dispatching state-tier job resolves uncertain; a restored dispatch-uncertain one waits for expiresAt',async t=>{
 const f=fixture(t),id=await start(f);const j=f.d.jobs.get(id);j.state='dispatching';delete j.evidence.stateObs;f.d.save(j);
 const r=f.create();await r.tick();assert.equal(r.jobs.get(id).state,'dispatch-uncertain');assert.deepEqual([r.jobs.get(id).evidence.outcome,r.jobs.get(id).evidence.reason],['uncertain','dispatch-not-confirmed']);
 assert.equal(r.jobs.get(id).evidence.confidence,'state-observation');
 const g=fixture(t,{overrides:{dispatch:async()=>{throw Error('lost ack');}}}),gid=await start(g);
 const r2=g.create();await r2.tick();assert.equal(r2.jobs.get(gid).evidence.outcome,undefined);
 g.time(T0+DAY+1);await r2.tick();assert.equal(r2.jobs.get(gid).evidence.reason,'dispatch-not-confirmed');
});
test('a reader CLI keeps transcript matching: the state port is never read and the outcome says transcript',async t=>{
 const f=fixture(t,{tier:null,overrides:{scan:async j=>{j.evidence.matched=true;j.evidence.caughtUp=true;j.evidence.outcome='completed';j.evidence.reason='harness-end-turn';}}});
 const id=await start(f);f.state.parent='waiting';await f.d.tick();
 assert.equal(f.counts().observed,0);assert.equal(f.d.jobs.get(id).tier,undefined);assert.equal(f.d.jobs.get(id).evidence.confidence,'transcript');
 assert.doesNotMatch(f.pasted[0],/inferred/);assert.equal(f.d.get(id,'parent').confidence,'transcript');
});
test('every outcome carries evidence.confidence, whichever way it was set',async t=>{
 const f=fixture(t,{overrides:{dispatch:async()=>{throw Error('lost ack');}}}),id=await start(f);f.time(T0+DAY+1);await f.d.tick();
 assert.equal(f.d.jobs.get(id).evidence.confidence,'state-observation');
 const g=fixture(t,{tier:null,overrides:{dispatch:async()=>{throw Error('lost ack');}}}),gid=await start(g);g.time(T0+DAY+1);await g.d.tick();
 assert.equal(g.d.jobs.get(gid).evidence.confidence,'transcript');
});
test('a cancel that lands while the state is being read wins: no outcome is written over it',async t=>{
 let id;const f=fixture(t,{overrides:{observe:async()=>{f.d.cancel(id,'parent');return {...ok,changedAt:at(5),quietSecs:150,screen:'idle'};}}});
 id=await start(f);f.time(at(200));await f.d.tick();
 assert.equal(f.d.jobs.get(id).state,'cancelled');assert.equal(f.d.jobs.get(id).evidence.outcome,undefined);
});

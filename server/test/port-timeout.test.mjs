// withTimeout: bounds an injected port call so one hung socket cannot stall a serial tick.
// Run with: node test/port-timeout.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {withTimeout,STATE_TIMEOUT_MS} from '../src/port-timeout.js';

test('withTimeout rejects with the code when the call never settles, passes results and errors through, clears its timer and swallows a late rejection',async()=>{
 assert.equal(STATE_TIMEOUT_MS,10000);
 const started=Date.now();
 await assert.rejects(()=>withTimeout(()=>new Promise(()=>{}),20)('x'),e=>e.code==='state-timeout' && /timed out/.test(e.message));
 await assert.rejects(()=>withTimeout(()=>new Promise(()=>{}),20,'observe-timeout')(),{code:'observe-timeout'});
 assert.ok(Date.now()-started<1000);
 assert.equal(await withTimeout(async(a,b)=>a+b,1000)(1,2),3);
 const boom=new Error('boom');
 await assert.rejects(()=>withTimeout(async()=>{throw boom},1000)(),e=>e===boom);
 assert.equal(withTimeout(undefined,10),undefined);assert.equal(withTimeout(null,10),null);
 // A late rejection of the abandoned call must not become an unhandledRejection.
 const seen=[];const on=e=>seen.push(e);process.on('unhandledRejection',on);
 try{
  await assert.rejects(()=>withTimeout(()=>new Promise((_,rej)=>setTimeout(()=>rej(new Error('late')),60)),20)(),{code:'state-timeout'});
  await new Promise(r=>setTimeout(r,120));
 }finally{process.off('unhandledRejection',on);}
 assert.deepEqual(seen,[]);
 // The timer is unref'd and cleared: a settled call leaves no pending 1 h timer (the test process would hang otherwise).
 await withTimeout(async()=>true,3600000)();
});

import {resetLogOnce} from '../src/log-once.js';
test('a rejection that arrives after the timeout fired is logged once, not dropped',async t=>{
 resetLogOnce();const lines=[];t.mock.method(console,'warn',(...a)=>lines.push(a.join(' ')));
 const call=withTimeout(()=>new Promise((_,rej)=>setTimeout(()=>rej(Object.assign(new Error('late secret text'),{code:'EPIPE'})),50)),10,'observe-timeout');
 await assert.rejects(()=>call(),{code:'observe-timeout'});
 await new Promise(r=>setTimeout(r,120));
 assert.equal(lines.length,1);assert.match(lines[0],/port-late:observe-timeout:EPIPE/);assert.doesNotMatch(lines[0],/secret/);
 // a rejection before the timeout is the caller's, not a late one
 await assert.rejects(()=>withTimeout(async()=>{throw new Error('early')},1000)(),{message:'early'});
 assert.equal(lines.length,1);
});

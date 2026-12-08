// logOnce: one structured warning per key, a bounded key set, and no text beyond ids, codes and messages.
// Run with: node test/log-once.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {logOnce,resetLogOnce,codeOf,expectedCode,noteWritable,MAX_KEYS} from '../src/log-once.js';

const capture=t=>{const w=[];t.mock.method(console,'warn',(...a)=>w.push(a.join(' ')));resetLogOnce();return w;};

test('a key logs once with its scope, code, message and context ids',t=>{
 const w=capture(t);
 assert.equal(logOnce('k1',Object.assign(new Error('disk full'),{code:'ENOSPC'}),{scope:'outbox',id:'row-1'}),true);
 assert.equal(logOnce('k1',new Error('again')),false);
 assert.equal(w.length,1);
 for(const part of ['[outbox]','k1','ENOSPC','disk full','row-1'])assert.ok(w[0].includes(part),`${part} missing from ${w[0]}`);
});

test('an error without a code is logged as UNKNOWN and a non-error value does not throw',t=>{
 const w=capture(t);logOnce('a',new Error('x'));logOnce('b','just a string');
 assert.equal(codeOf(new Error('x')),'UNKNOWN');assert.equal(codeOf({code:'E1'}),'E1');assert.equal(codeOf(null),'UNKNOWN');
 assert.equal(w.length,2);assert.ok(w[0].includes('UNKNOWN'));assert.ok(w[1].includes('just a string'));
});

test('the key set is bounded: the oldest key is forgotten first',t=>{
 const w=capture(t);
 for(let i=0;i<MAX_KEYS+1;i++)logOnce('k'+i,new Error('e'));
 assert.equal(w.length,MAX_KEYS+1);
 assert.equal(logOnce('k'+MAX_KEYS,new Error('e')),false,'a recent key stays remembered');
 assert.equal(logOnce('k0',new Error('e')),true,'the oldest key was evicted');
});

test('lock and identity codes are expected conditions, anything else is not',()=>{
 for(const code of ['space-locked','locked','codex-sender-stale','codex-sender-archived','codex-unmapped','codex-binding-stale'])assert.equal(expectedCode({code}),true,code);
 for(const code of ['ENOSPC','EACCES',undefined])assert.equal(expectedCode({code}),false,String(code));
});

test('noteWritable logs the loss and the recovery of the store once each, and says whether it is writable',t=>{
 const w=capture(t);const holder={};let locked=true;
 const gate=()=>{if(locked)throw Object.assign(new Error('locked'),{code:'space-locked'})};
 assert.equal(noteWritable(holder,gate,'outbox'),false);assert.equal(noteWritable(holder,gate,'outbox'),false);
 assert.equal(w.filter(m=>m.includes('unwritable')).length,1);
 locked=false;assert.equal(noteWritable(holder,gate,'outbox'),true);assert.equal(noteWritable(holder,gate,'outbox'),true);
 assert.equal(w.filter(m=>m.includes('writable again')).length,1);
 locked=true;noteWritable(holder,gate,'outbox');
 assert.equal(w.filter(m=>m.includes('unwritable')).length,2,'a second outage is logged again');
});

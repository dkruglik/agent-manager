// REQ-11: what makes a parent or target pane "the same" across a rename or a /clear.
// Run with: node test/delegation-identity.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {sameIdentity} from '../src/delegation-identity.js';

const id=(o)=>JSON.stringify(o);
const base=(cli,extra={})=>({id:'a',cli,sessionUuid:'s1',name:'n1',threadId:null,binding:null,...extra});

test('renaming a pane does not change its identity, for a parent or a target',()=>{
  for(const role of ['parent','target'])for(const cli of ['claude','cursor','vibe','codex'])
    assert.equal(sameIdentity(role,id(base(cli)),id(base(cli,{name:'renamed'}))),true,role+' '+cli);
});
test('a new conversation id does not change a claude, cursor or vibe parent',()=>{
  for(const cli of ['claude','cursor','vibe'])
    assert.equal(sameIdentity('parent',id(base(cli)),id(base(cli,{sessionUuid:'s2'}))),true,cli);
});
test('a new conversation id changes a claude target but not a cursor or vibe target',()=>{
  assert.equal(sameIdentity('target',id(base('claude')),id(base('claude',{sessionUuid:'s2'}))),false);
  for(const cli of ['cursor','vibe'])assert.equal(sameIdentity('target',id(base(cli)),id(base(cli,{sessionUuid:'s2'}))),true,cli);
});
test('a different pane id, cli, thread or binding changes the identity',()=>{
  for(const role of ['parent','target']){
    assert.equal(sameIdentity(role,id(base('cursor')),id(base('cursor',{id:'b'}))),false,'id');
    assert.equal(sameIdentity(role,id(base('cursor')),id(base('vibe'))),false,'cli');
    assert.equal(sameIdentity(role,id(base('cursor')),id(base('cursor',{threadId:'t'}))),false,'thread');
    assert.equal(sameIdentity(role,id(base('cursor')),id(base('cursor',{binding:'b'}))),false,'binding');
  }
});
test('a codex pane keeps its conversation id, thread and binding strict, as parent and as target',()=>{
  for(const role of ['parent','target']){
    assert.equal(sameIdentity(role,id(base('codex')),id(base('codex',{sessionUuid:'s2'}))),false,role+' sessionUuid');
    assert.equal(sameIdentity(role,id(base('codex',{threadId:'t1'})),id(base('codex',{threadId:'t2'}))),false,role+' thread');
  }
});
test('identities that are not JSON objects compare strictly',()=>{
  assert.equal(sameIdentity('parent','id-parent','id-parent'),true);
  assert.equal(sameIdentity('parent','id-parent','p2'),false);
  assert.equal(sameIdentity('target','p1',id(base('cursor'))),false);
  assert.equal(sameIdentity('target','5','5'),true);
});
test('key order does not matter',()=>{
  assert.equal(sameIdentity('target',id({id:'a',cli:'claude',sessionUuid:'s'}),id({sessionUuid:'s',cli:'claude',id:'a'})),true);
});
test('sameIdentity uses the recorded cli when the identity JSON has none',()=>{
  const a=id({id:'a',sessionUuid:'s1'}),b=id({id:'a',sessionUuid:'s2'});
  assert.equal(sameIdentity('target',a,b,'cursor'),true,'a cursor target ignores a new conversation id');
  assert.equal(sameIdentity('target',a,b,'claude'),false,'a claude target does not');
  assert.equal(sameIdentity('parent',a,b,'claude'),true,'a claude parent does');
  assert.equal(sameIdentity('target',a,id({id:'a',cli:'vibe',sessionUuid:'s1'}),'cursor'),false,'a recorded cli that differs from the identity cli');
});

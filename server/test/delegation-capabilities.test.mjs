// REQ-16: the completion subscription is governed by capability, not by a CLI pair.
// Run with: node test/delegation-capabilities.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {delegationSupported as reExported} from '../src/delegations.js';
import {delegationSupported,targetTier,needsTrace,promptable} from '../src/delegation-capabilities.js';

const shared=s=>s.shared===true;
const pane=cli=>({id:cli,cli});
const codexShared={id:'x',cli:'codex',shared:true};

test('delegations.js re-exports the capability rule', () => assert.equal(reExported, delegationSupported));

test('the tier of a target: claude, cursor, vibe and shared Codex read transcripts; other promptable panes read state', () => {
  for (const cli of ['claude', 'cursor', 'vibe']) assert.equal(targetTier(pane(cli), shared), 'transcript', cli);
  assert.equal(targetTier(codexShared, shared), 'transcript');
  for (const cli of ['codex', 'gemini', 'opencode', 'antigravity']) assert.equal(targetTier(pane(cli), shared), 'state', cli);
  for (const cli of ['remote', 'shell', 'files', 'trace']) assert.equal(targetTier(pane(cli), shared), null, cli);
  assert.equal(targetTier(null, shared), null);
});

test('vibe→vibe, claude→claude, cursor→cursor and a gemini parent with a transcript-tier target are supported', () => {
  for (const cli of ['vibe', 'claude', 'cursor']) assert.equal(delegationSupported(pane(cli), pane(cli), shared), true, cli);
  for (const target of ['claude', 'cursor', 'vibe']) assert.equal(delegationSupported(pane('gemini'), pane(target), shared), true, target);
  assert.equal(delegationSupported(pane('gemini'), codexShared, shared), true);
  assert.equal(delegationSupported(codexShared, pane('gemini'), shared), true); // state-tier target, accepted since it-5
});

test('a state-tier target is accepted since it-5, for a pane parent and for shared Codex', () => {
  for (const cli of ['codex', 'gemini', 'opencode', 'antigravity']) {
    assert.equal(delegationSupported(pane('claude'), pane(cli), shared), true, cli);
    assert.equal(delegationSupported(codexShared, pane(cli), shared), true, cli);
  }
});

test('the trace requirement applies to transcript-tier targets only', () => {
  for (const cli of ['claude', 'cursor', 'vibe']) assert.equal(needsTrace(pane(cli), shared), true, cli);
  assert.equal(needsTrace(codexShared, shared), true);
  for (const cli of ['opencode', 'antigravity', 'gemini', 'codex']) assert.equal(needsTrace(pane(cli), shared), false, cli);
});

test('a remote agent is refused as parent and as target; so are shell and passive panes and a missing session', () => {
  const remote = pane('remote');
  assert.equal(delegationSupported(remote, pane('claude'), shared), false);
  assert.equal(delegationSupported(pane('claude'), remote, shared), false);
  assert.equal(delegationSupported(pane('shell'), pane('claude'), shared), false);
  assert.equal(delegationSupported(pane('claude'), pane('files'), shared), false);
  assert.equal(delegationSupported(null, pane('claude'), shared), false);
  assert.equal(delegationSupported(pane('claude'), undefined, shared), false);
  assert.equal(promptable(remote), false);
});

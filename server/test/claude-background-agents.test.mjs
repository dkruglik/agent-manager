// A Claude child that ends its turn while background agents run has not finished the delegated task.
// Record shapes taken from live Claude Code 2.1.358 transcripts, 2027-01-01.
// Run with: node test/claude-background-agents.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeEvidence, hash } from '../src/delegations.js';

const PROMPT = 'check the plan [AM delegation 485b192f-3db5-4965-ae33-8240ac9622d5]';
const user = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, origin: { kind: 'human' }, ...extra });
const says = (text, stop_reason = 'end_turn') => ({ type: 'assistant', message: { content: [{ type: 'text', text }], stop_reason } });
const calls = (name) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: {} }], stop_reason: 'tool_use' } });
const launched = user([{ type: 'tool_result', content: 'Async agent launched' }], { origin: undefined, toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' } });
const turnEnd = (pending) => ({ type: 'system', subtype: 'turn_duration', ...(pending ? { pendingBackgroundAgentCount: pending } : {}) });
const notification = user('<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>', { origin: { kind: 'task-notification' } });
const handBack = user('<agent-message from="a1">report</agent-message>', { isMeta: true, origin: { kind: 'peer' } });
// The evidence is saved as JSON between scans, so each record may arrive in its own scan.
const run = (records, e = {}) => records.reduce((prev, r) => {
  const next = JSON.parse(JSON.stringify(prev));
  consumeEvidence(next, r, hash(PROMPT), 'claude');
  return next;
}, e);

test('a turn that ends with background agents running does not complete the task', () => {
  const e = run([user(PROMPT), calls('Agent'), launched, says('waiting for three agents'), turnEnd(3)]);
  assert.equal(e.matched, true);
  assert.equal(e.outcome, undefined);
});

test('agents reporting back are not new input, and the turn that ends with none left completes', () => {
  const waiting = run([user(PROMPT), calls('Agent'), launched, says('waiting. '), turnEnd(2)]);
  const one = run([handBack, notification, says('one left. '), turnEnd(1)], waiting);
  assert.equal(one.outcome, undefined);
  const done = run([handBack, notification, says('the review'), turnEnd(0)], one);
  assert.equal(done.outcome, 'completed');
  assert.equal(done.reason, 'harness-end-turn');
  assert.match(done.answer, /the review$/);
});

test('with agents used, the end of the turn counts only once Claude has reported how many still run', () => {
  const ended = run([user(PROMPT), calls('SendMessage'), says('all done')]);
  assert.equal(ended.outcome, undefined);
  assert.equal(run([turnEnd(0)], ended).outcome, 'completed');
});

test('a turn record without a final answer before it does not complete the task', () => {
  const e = run([user(PROMPT), calls('Agent'), launched, says('looking', 'tool_use'), turnEnd(0)]);
  assert.equal(e.outcome, undefined);
});

test('a task without agents completes at the end of its turn, as before', () => {
  assert.equal(run([user(PROMPT), calls('Bash'), says('done')]).outcome, 'completed');
});

test('an agent that was denied or ran in the foreground leaves nothing to wait for', () => {
  const answered = user([{ type: 'tool_result', content: 'result' }], { origin: undefined });
  assert.equal(run([user(PROMPT), calls('Agent'), answered, says('done')]).outcome, 'completed');
});

test('a person typing while the agents run still ends the match as uncertain', () => {
  const e = run([user(PROMPT), calls('Agent'), launched, says('waiting'), turnEnd(1), user('something else')]);
  assert.equal(e.outcome, 'uncertain');
  assert.equal(e.reason, 'another-user-input');
});

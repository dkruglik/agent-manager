// A server started from inside an Agent Manager pane (a test suite, usually) inherits that pane's
// AM_LOCAL, where the operator's live board is stored: it must not open it.
// Run with: node test/boards-config.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { boardsConfig } from '../src/boards.js';
import { suiteEnv } from '../../scripts/run-suites.mjs';

const at = { dataDir: '/x/data', stateDir: '/x/data/state' };
const enabled = (env) => boardsConfig(env, at).enabled;

test('the personal board is on by default and off on request', () => {
  assert.equal(enabled({ AM_LOCAL: '/x/local' }), true);
  assert.equal(enabled({ AM_LOCAL: '/x/local', AM_PERSONAL_BOARD: '0' }), false);
});
test('a server inside a pane opens no board, unless it names its own board folder', () => {
  assert.equal(enabled({ AM_LOCAL: '/x/local', AM_ID: 'agent-1' }), false);
  assert.equal(enabled({ AM_LOCAL: '/x/local', AM_ID: 'agent-1', AM_BOARD_DATA: '/x/own-board' }), true);
});
test('the suite runner switches the board off for every suite', () => {
  assert.equal(enabled(suiteEnv({}, { AM_LOCAL: '/x/local' })), false);
});

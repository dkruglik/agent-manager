// A server started from inside an Agent Manager pane (a test suite, usually) inherits that pane's
// AM_LOCAL, where the operator's live board is stored: it must not open it.
// Run with: node test/boards-config.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

// `npm run verify` switches the board off, but a suite is also run alone from a pane. There the inherited
// AM_ID is what keeps its server off the live board, so a suite that takes AM_ID away (or takes AM_LOCAL
// without it) has to switch the board off itself.
const DROPS_PANE_ID = /\bAM_ID\s*:\s*(?:''|""|undefined)|delete\s+[\w.]*\.AM_ID\b|\bAM_ID\b[^{}=]*\.\.\.\w+\s*\}\s*=\s*process\.env|AM_LOCAL\s*:\s*process\.env/;
const BOARD_OFF = /\bAM_PERSONAL_BOARD\s*:\s*'0'/;
const startsServer = (source) => /src\/index\.js['"]/.test(source);
const couldOpenLiveBoard = (source) => startsServer(source) && DROPS_PANE_ID.test(source) && !BOARD_OFF.test(source);

test('no suite that starts a server can open the live board when it is run from a pane', () => {
  const server = "spawn(process.execPath, ['src/index.js'], { env: ";
  assert.equal(couldOpenLiveBoard(`${server}{ ...process.env, AM_ID: '' } })`), true, 'the check sees a cleared id');
  assert.equal(couldOpenLiveBoard(`${server}{ ...process.env, AM_ID: '', AM_PERSONAL_BOARD: '0' } })`), false);
  assert.equal(couldOpenLiveBoard(`const { AM_ID, ...env } = process.env; ${server}env })`), true, 'and a removed one');
  const dirs = ['./', './fixtures/', './helpers/'].map((dir) => new URL(dir, import.meta.url));
  const files = dirs.flatMap((dir) => fs.readdirSync(dir).filter((name) => name.endsWith('.mjs')).map((name) => new URL(name, dir)))
    .filter((file) => file.href !== import.meta.url);
  const open = files.filter((file) => couldOpenLiveBoard(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(open.map((file) => file.pathname.split('/test/')[1]), []);
  // Its users override the environment, so it switches the board off itself, before their values.
  assert.match(fs.readFileSync(new URL('./fake-pane-server.mjs', import.meta.url), 'utf8'), /AM_PERSONAL_BOARD: '0'[^}]*\.\.\.extra/);
});

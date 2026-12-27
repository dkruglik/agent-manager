// The turn time of a Vibe pane from the keys typed into it (Review R16-I1).
// Run with: node test/turn-input.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnInput } from '../src/turn-input.js';

const typed = (frames, asking = () => false) => {
  const t = createTurnInput();
  return frames.map((f) => t.feed('p', f, asking));
};

test('a line of text ended by Enter is a prompt, also when typed one key per frame', () => {
  assert.deepEqual(typed(['next task\r']), [true]);
  assert.deepEqual(typed(['n', 'e', 'x', 't', '\r']), [false, false, false, false, true]);
});

test('an empty Enter, a slash command, or a line cleared before the Enter is no prompt', () => {
  assert.deepEqual(typed(['\r']), [false]);
  assert.deepEqual(typed(['   \r']), [false]);
  assert.deepEqual(typed(['/status\r']), [false]);
  assert.deepEqual(typed(['oops', '\x15', '\r']), [false, false, false]);
  assert.deepEqual(typed(['ab', '\x7f\x7f', '\r']), [false, false, false]);
  assert.deepEqual(typed(['ab', '\x03', '\r']), [false, false, false]);
});

test('Enter inside a bracketed paste is part of the text; the Enter after the paste submits it', () => {
  assert.deepEqual(typed(['\x1b[200~line one\rline two\x1b[201~']), [false]);
  assert.deepEqual(typed(['\x1b[200~line one\rline two\x1b[201~', '\r']), [false, true]);
});

test('an Enter on a question of the pane (an approval, a choice) is no prompt', () => {
  assert.deepEqual(typed(['y\r'], () => true), [false]);
  assert.deepEqual(typed(['\x1b[B', '\r']), [false, false], 'an arrow and Enter on a menu');
});

test('escape sequences add no text, and each pane has its own line', () => {
  const t = createTurnInput();
  assert.equal(t.feed('a', 'half'), false);
  assert.equal(t.feed('b', '\r'), false, 'pane b has no text');
  assert.equal(t.feed('a', '\x1b[1;5C\x1bOA\r'), true);
  t.feed('a', 'left over');
  t.clear('a');
  assert.equal(t.feed('a', '\r'), false, 'a cleared pane starts with an empty line');
  assert.equal(t.feed('a', Buffer.from('x\r')), false, 'only text frames are read');
});

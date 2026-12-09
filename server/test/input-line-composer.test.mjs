// Which part of a TUI's screen is the input line (#167 follow-up).
//
// The guard refused the operator's messages to a working Claude Code session.
// Three separate reasons, all of them here as grids:
//
//   - Claude Code's idle composer is `❯` followed by U+00A0, not a space.
//     `trim()` drops an NBSP, so a refusal reported the text as just "❯", and a
//     baseline photographed with one kind of space never matched the other.
//   - The composer was located by the cursor's row. While the agent works the
//     cursor is wherever the redraw left it, and every submitted prompt is
//     echoed into the transcript as its own `❯ <text>` line — so the guard read
//     the operator's previous message, already delivered and answered, as
//     unsent input. It is located by the rules around the box now; nothing
//     above the top rule is input.
//   - Focus and mouse reports are not typing. They are not terminal replies
//     either, so opening a pane or clicking in it started the guard with
//     nothing typed.
//
// The grids below keep the shape of the real screen: the idle one is the
// manager pane's own composer, read off the live grid while this was written.
//
// Run with:  node test/input-line-composer.test.mjs
import assert from 'node:assert/strict';
import { composerShape, composerBody, sameComposer, isTypedInput, lineVerdict } from '../src/runner.js';

let failed = 0;
const check = (what, fn) => {
  try { fn(); console.log(`  ok  ${what}`); } catch (e) {
    failed++; console.log(`  FAIL ${what}\n       ${e.message.split('\n')[0]}`);
  }
};

const RULE = '─'.repeat(70);
const grid = (rows, cursorRow, cursorCol) => ({
  cursorRow, cursorCol, isAltScreen: false,
  visibleLines: rows.map((text, row) => ({ row, text })),
});

// ── Claude Code, idle. `❯` + U+00A0, exactly as the live pane reports it.
const idle = grid([
  '│ a previous answer                      │',
  '',
  '✻ Brewed for 59s · done 9:12 AM',
  '',
  RULE,
  '❯ ',
  RULE,
  '  Opus 5.5 · 5h 10% · wk 24%',
], 5, 2);

// ── Working: a spinner, the echo of the prompt just sent sitting in the
//    transcript, and an empty composer. The cursor is NOT in the box.
const busy = grid([
  '❯ still an issue, let me paste the error',
  '',
  '✻ Thinking… (12s · ↓ 1.2k tokens)',
  '',
  RULE,
  '❯ ',
  RULE,
  '  Opus 5.5 · 5h 10% · wk 24%',
], 2, 33);

// ── The same, with the echo wrapped across rows and cropped by the box.
const wrapped = grid([
  '❯ still an issue, let me past',
  '  e the error from the deploy log and see wh',
  '  at it says about the bucket mount',
  '',
  '✻ Thinking… (31s)',
  RULE,
  '❯ ',
  RULE,
], 1, 44);

// ── Genuinely half-typed: the cursor IS in the box, after real text.
const halfTyped = grid([
  '❯ still an issue, let me paste the error',
  '',
  '✻ Thinking… (12s)',
  RULE,
  '❯ let me paste the err',
  RULE,
], 4, 22);

// ── Codex: a composer with no box around it.
const codexIdle = grid(['  working…', '', '› '], 2, 2);
const codexTyped = grid(['  working…', '', '› half a thought'], 2, 16);

console.log('\n# Claude Code');
check('an idle composer reads as empty, NBSP and all', () => {
  const shape = composerShape(idle);
  assert.equal(shape.located, true, 'the box was not found');
  assert.equal(shape.cursorInside, true, 'the cursor was not placed in the box');
  assert.equal(composerBody(shape), '', `reads as ${JSON.stringify(composerBody(shape))}`);
});
check('…and never reports the bare prompt character', () => {
  assert.notEqual(composerBody(composerShape(idle)), '❯');
});
check('a working session with an empty composer is empty', () => {
  const shape = composerShape(busy);
  assert.equal(shape.located, true);
  assert.equal(composerBody(shape), '', `read the transcript as input: ${JSON.stringify(composerBody(shape))}`);
});
check('the prompt echoed into the transcript is not input', () => {
  assert.ok(!composerShape(busy).full.includes('still an issue'),
    'the operator\'s delivered message was read off the transcript');
});
check('a wrapped, cropped echo is not input either', () => {
  const shape = composerShape(wrapped);
  assert.equal(composerBody(shape), '');
  assert.ok(!shape.full.includes('let me past'), 'the cropped echo was read as unsent text');
});
check('a half-typed composer still blocks', () => {
  const shape = composerShape(halfTyped);
  assert.equal(shape.cursorInside, true);
  assert.equal(composerBody(shape), 'let me paste the err');
});

console.log('\n# input the guard used to erase');
// Decided through lineVerdict, which is what the send path asks, rather than
// through the formatter alone.
const verdict = (g, empty) => lineVerdict(composerShape(g), empty ? composerShape(empty) : null);

// A single typed `>`: stripping every marker glyph greedily left nothing.
const typedAngle = grid([RULE, '❯\u00a0>', RULE], 1, 4);
check('a typed > is not decoration', () => {
  assert.equal(verdict(typedAngle), '>', 'the line was erased by the marker strip');
});

// Typing that fills the row exactly: the cursor sits at the start of the
// wrapped continuation, so the cursor's own row holds nothing.
const exactWrap = grid([
  RULE,
  '❯\u00a0rm -rf the-wrong-directory --no-preserve-root --force',
  '',
  RULE,
], 2, 0);
check('a line that fills its row exactly still blocks', () => {
  assert.equal(verdict(exactWrap), 'rm -rf the-wrong-directory --no-preserve-root --force');
});

// Up-recall: the composer holds exactly what AM last sent. It is still the
// operator's unsent input, and merging it is the failure this guard is for.
const recalled = grid([
  '❯ echo FIRST >> probe',
  '',
  RULE,
  '❯\u00a0echo FIRST >> probe',
  RULE,
], 3, 22);
check('recalling the last sent command still blocks', () => {
  assert.equal(verdict(recalled), 'echo FIRST >> probe',
    'matching a previous send was treated as proof the line is clear');
});

console.log('\n# Codex, which draws no box');
check('an empty composer matches its own picture', () => {
  assert.equal(sameComposer(composerShape(codexIdle), composerShape(codexIdle)), true);
});
check('and a typed one does not', () => {
  assert.equal(sameComposer(composerShape(codexIdle), composerShape(codexTyped)), false);
});

console.log('\n# whitespace');
// Not a reproduction: JS `\s` already matches NBSP, so this holds today for
// free. It is here so a future change to how the line is normalised cannot
// quietly make two spellings of the same empty composer look different.
check('an NBSP prompt and a plain-space one are the same line', () => {
  const nbsp = composerShape(grid([RULE, '❯ ', RULE], 1, 2));
  const plain = composerShape(grid([RULE, '❯ ', RULE], 1, 2));
  assert.equal(sameComposer(nbsp, plain), true, 'an NBSP made the baseline unmatchable');
});

console.log('\n# what counts as typing');
// Focus and mouse reports reach the PTY through the same frame as keystrokes.
for (const [name, seq, typing] of [
  ['focus in', '\x1b[I', false],
  ['focus out', '\x1b[O', false],
  ['an SGR mouse press', '\x1b[<0;10;5M', false],
  ['an SGR mouse release', '\x1b[<0;10;5m', false],
  ['a legacy mouse report', '\x1b[M !!', false],
  ['an arrow key', '\x1b[A', true],
  ['a character', 'x', true],
]) {
  check(`${name} ${typing ? 'is' : 'is not'} typing`, () => {
    assert.equal(isTypedInput(seq), typing);
  });
}

console.log('\n# composerReading: the ten-row table of clear (REQ-3)');
// Every arm of the decision table, first match wins. The reading is the oracle
// of `clear`, so it answers `empty` only on positive evidence.
const runnerApi = await import('../src/runner.js');
const reading = (snap, empty, quiet = true) => runnerApi.composerReading(snap, empty ? composerShape(empty) : null, { quiet });
const shell = (text, col) => grid([text, '', ''], 0, col);
const typedBox = grid(['  answer', RULE, '❯ half typed', RULE, '  footer'], 2, 12);
const emptyBox = grid(['  answer', RULE, '❯ ', RULE, '  footer'], 2, 2);
const outsideBox = grid(['  answer', RULE, '❯ half typed', RULE, '  footer'], 0, 4);
const dialogBelow = (box) => grid([...box.visibleLines.map((l) => l.text), '  1. Yes', '  Esc to cancel'], box.cursorRow, box.cursorCol);
check('row 1: no snapshot is unreadable', () => assert.equal(reading(null), 'unreadable'));
check('row 2: an alternate screen with no box is unreadable', () => {
  const alt = { ...shell('vim ~', 5), isAltScreen: true };
  assert.equal(reading(alt, shell('$ ', 2)), 'unreadable');
});
check('row 3: a dialog row below the composer is unreadable, with text or empty', () => {
  assert.equal(reading(dialogBelow(typedBox)), 'unreadable');
  assert.equal(reading(dialogBelow(emptyBox)), 'unreadable');
});
check('row 3: an answer above the composer containing "1." never refuses', () => {
  const above = grid(['  1. first point', '  press enter to read on', RULE, '❯ half typed', RULE, '  footer'], 3, 12);
  assert.equal(reading(above), 'text');
});
check('row 4: located, cursor inside, text reads text', () => assert.equal(reading(typedBox), 'text'));
check('row 5: located, cursor inside, empty body reads empty', () => assert.equal(reading(emptyBox), 'empty'));
check('row 6: located, cursor outside the box, no recorded picture (after a restart) is unreadable', () => {
  assert.equal(reading(outsideBox), 'unreadable');
});
check('row 7: no box, an identical picture reads empty', () => {
  assert.equal(reading(shell('$ ', 2), shell('$ ', 2), false), 'empty');
});
check('row 8: no box, a differing picture on a quiet pane reads text', () => {
  assert.equal(reading(shell('$ abc', 5), shell('$ ', 2), true), 'text');
});
check('row 9: no box, a differing picture while the screen still changes is unreadable', () => {
  assert.equal(reading(shell('$ abc', 5), shell('$ ', 2), false), 'unreadable');
});
check('row 10: no box and no recorded picture is unreadable', () => {
  assert.equal(reading(shell('$ abc', 5), null, true), 'unreadable');
});
check('row 10: the guard\'s unsent sentinel is not a picture of an empty line', () => {
  const sentinel = { alt: false, located: false, typed: '\u0000unsent', full: '\u0000unsent' };
  assert.equal(runnerApi.composerReading(shell('$ abc', 5), sentinel, { quiet: true }), 'unreadable');
});
check('rowsBelowComposer scans only under the box, or under the cursor row with no box', () => {
  assert.deepEqual(runnerApi.rowsBelowComposer(typedBox).map((l) => l.text), ['  footer']);
  assert.deepEqual(runnerApi.rowsBelowComposer(grid(['a', '$ ', 'b'], 1, 2)).map((l) => l.text), ['b']);
});
check('a reading never mutates the snapshot or the recorded picture', () => {
  const snap = shell('$ abc', 5), empty = composerShape(shell('$ ', 2));
  const before = JSON.stringify([snap, empty]);
  runnerApi.composerReading(snap, empty, { quiet: true });
  assert.equal(JSON.stringify([snap, empty]), before);
});


console.log('\n# Vibe: a composer whose top rule carries a title');
// Only `vibeEmpty` was read off a live Vibe pane (the tail API, nothing typed
// into it). `vibeTyped` and `vibeMulti` are SYNTHESIZED from it: the same
// screen with the text on the composer row and the cursor after it.
const VIBE_TOP = '─'.repeat(65) + ' Mistral Large 4 (strong)[high] · auto approve ─';
const VIBE_RULE = '─'.repeat(VIBE_TOP.length);
const vibeScreen = (composer, cursorRow, cursorCol, below = []) => grid([
  ' '.repeat(92) + '○ 11 agents · ≡ 3/15',
  VIBE_TOP,
  ...composer,
  VIBE_RULE,
  '← sessions · /data/workspaces/ReverseATS-3                                usage ████▎  70% · ctx ████▏  279k/400k',
  ...below,
], cursorRow, cursorCol);
const vibeEmpty = vibeScreen(['>', '', ''], 2, 2);
const vibeTyped = vibeScreen(['> hello there', '', ''], 2, 13);
const vibeMulti = vibeScreen(['> hello there', '  second line', '  third'], 4, 7);
check('vibe: the empty composer is located and reads empty', () => {
  assert.equal(composerShape(vibeEmpty).located, true);
  assert.equal(reading(vibeEmpty), 'empty');
});
check('vibe: typed text reads text', () => assert.equal(reading(vibeTyped), 'text'));
// Read off the live mistral-agent-1 pane (tail API) with a line typed and not submitted: two spaces after the marker.
const vibeTypedLive = vibeScreen(['>  clear-test-line zz 1111', '', ''], 2, 26);
check('vibe: a typed line read off a live pane reads text', () => assert.equal(reading(vibeTypedLive), 'text'));
// A real Vibe tool-approval dialog (ask mode), read off the live mistral-agent-1 pane with the tail API and
// not answered. No composer is on screen, so `clear` must never write Ctrl+U here.
const vibeApproval = [
  '■ Running 1 command, loaded 2 skills, th… █', '',
  '┌─────────────────────────────────────────┐',
  '│                                         │',
  '│   1. Allow once                         │',
  '│   2. Allow for remainder of this sessi… │',
  '│   3. Always allow (this exact command)  │',
  '│   4. Deny                               │',
  '└─────────────────────────────────────────┘',
  '…/ForkAgentManager ⧉ usage ▆ 71% · ctx ▁ 6%',
];
check('vibe: an approval dialog reads unreadable wherever the cursor is', () => {
  for (let cursorRow = 0; cursorRow < vibeApproval.length; cursorRow++) {
    const g = grid(vibeApproval, cursorRow, 3);
    assert.equal(reading(g), 'unreadable', `cursor on row ${cursorRow}`);
    assert.equal(reading(g, undefined, false), 'unreadable', `not quiet, cursor on row ${cursorRow}`);
  }
});
check('vibe: a multi-row line reads text', () => assert.equal(reading(vibeMulti), 'text'));
check('vibe: a narrow pane (short leading run) still locates its own composer, never a rule higher up', () => {
  const top = '─'.repeat(4) + ' Mistral Large 4 (strong)[high] · auto approve ─';
  for (const [composer, col, want] of [[['>', '', ''], 2, 'empty'], [['> hello there', '', ''], 13, 'text']]) {
    const g = grid([
      'Some answer text', '─'.repeat(45), 'more answer',
      top, ...composer, '─'.repeat(top.length), '← sessions',
    ], 4, col);
    assert.notEqual(reading(g), want === 'empty' ? 'text' : 'empty');
    assert.equal(reading(g), want);
  }
});
check('vibe: a menu under the box stays unreadable', () => {
  assert.equal(reading(vibeScreen(['> hello there', '', ''], 2, 13, ['  1. Yes', '  Esc to cancel'])), 'unreadable');
  assert.equal(reading(vibeScreen(['>', '', ''], 2, 2, ['  1. Yes'])), 'unreadable');
});
check('a titled rule with no prompt row under it is not a box', () => {
  const g = grid(['  answer', VIBE_TOP, '  plain text', '', VIBE_RULE, '  footer'], 0, 0);
  assert.equal(composerShape(g).located, false);
});

if (failed) { console.log(`\ninput-line-composer: ${failed} failed`); process.exit(1); }
console.log('\ninput-line-composer: the composer is the box, not the cursor\'s row');

// REQ-19: delegation modules stay small, and delegations.js keeps its public surface.
// Run with: node test/delegation-module-size.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const MAX = 300;

// Non-blank, non-comment lines (line comments and block comments), like ESLint max-lines.
function codeLines(text) {
  let inBlock = false, n = 0;
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end < 0) continue;
      inBlock = false;
      line = line.slice(end + 2).trim();
    }
    while (line.startsWith('/*')) {
      const end = line.indexOf('*/', 2);
      if (end < 0) { inBlock = true; line = ''; break; }
      line = line.slice(end + 2).trim();
    }
    if (!line || line.startsWith('//')) continue;
    n++;
  }
  return n;
}

test('every server/src/delegation*.js is under 300 non-blank, non-comment lines', () => {
  const files = fs.readdirSync(src).filter(f => /^delegation.*\.js$/.test(f));
  assert.ok(files.includes('delegations.js'));
  for (const f of files) {
    const n = codeLines(fs.readFileSync(path.join(src, f), 'utf8'));
    assert.ok(n < MAX, `${f} has ${n} code lines, limit is ${MAX}`);
  }
});

test('delegations.js keeps its export list', async () => {
  const mod = await import('../src/delegations.js');
  assert.deepEqual(Object.keys(mod).sort(), [
    'hash', 'inputText', 'delegationSupported', 'delegationResultText', 'consumeEvidence',
    'traceCheckpoint', 'CURSOR_SCAN_BYTES', 'scanEvidence', 'Delegations', 'notifyClaudeOnce',
    'readNotifyReceipt', 'writeNotifyReceipt', 'clearNotifyReceipt',
  ].sort());
});

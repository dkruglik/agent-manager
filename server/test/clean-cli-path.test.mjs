// The clean PATH of the server suites: agent CLIs are left out, the tools beside them are kept.
// Run with: node test/clean-cli-path.test.mjs  (from server/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanCliPath, REAL_CLIS } from './clean-cli-path.mjs';

const tool = (dir, name, mode = 0o755) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), '#!/bin/sh\n', { mode }); };

test('a CLI beside jq is left out, jq is kept, the first executable of a name wins, and node is this process', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-clean-path-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const [one, two] = [path.join(root, 'one'), path.join(root, 'two')];
  tool(one, 'claude'); tool(one, 'jq'); tool(one, 'env', 0o644); tool(two, 'env'); tool(two, 'jq'); tool(two, 'cursor-agent');
  const dir = cleanCliPath(root, [one, path.join(root, 'missing'), two].join(path.delimiter));
  assert.ok(REAL_CLIS.includes('claude') && REAL_CLIS.includes('cursor-agent') && !REAL_CLIS.includes('bash'));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['env', 'jq', 'node']);
  assert.equal(fs.readlinkSync(path.join(dir, 'jq')), path.join(one, 'jq'));
  assert.equal(fs.readlinkSync(path.join(dir, 'env')), path.join(two, 'env'), 'a file that is not executable does not win');
  assert.equal(fs.readlinkSync(path.join(dir, 'node')), process.execPath);
});

test('a name in `without` is left out too', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-clean-path-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  tool(path.join(root, 'one'), 'jq'); tool(path.join(root, 'one'), 'curl');
  assert.deepEqual(fs.readdirSync(cleanCliPath(root, path.join(root, 'one'), ['jq'])).sort(), ['curl', 'node']);
});

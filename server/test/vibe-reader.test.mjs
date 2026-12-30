// The Vibe CLI journal reader: harness sniffing, digest stats, and transcript
// location by the pane's session id. Fixture: fixtures/vibe-journal.jsonl
// (shapes captured from a live vibe 3.1.5 session journal, 2026-11-28).
// Run with: node test/vibe-reader.test.mjs
import fs from 'node:fs';

import path from 'node:path';

import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-reader-'));

process.env.HOME = path.join(TMP, 'home');

process.env.DATA_DIR = path.join(TMP, 'data');

process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'no-claude');

process.env.CODEX_HOME = path.join(TMP, 'no-codex');

process.env.AM_TRACE_WORKERS = '0';

fs.mkdirSync(process.env.DATA_DIR, { recursive: true });

let pass = 0, fail = 0;

const check = (name, got, want) => {
  const ok = Object.is(got, want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n          got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`}`);
};

const ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

const FIX = fs.readFileSync(new URL('./fixtures/vibe-journal.jsonl', import.meta.url), 'utf8');

const unified = path.join(process.env.HOME, '.vibe', 'logs', 'session', 'unified');

const put = (id, text) => {
  const d = path.join(unified, id, 'journal');
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, '0000000000000001.jsonl');
  fs.writeFileSync(f, text);
  return f;
};

const FILE = put(ID, FIX);

// chunks carry the prompt timestamps, keyed by vibe_client_message_id
fs.mkdirSync(path.join(unified, ID, 'chunks'), { recursive: true });
fs.writeFileSync(path.join(unified, ID, 'chunks', 'aaa.json'), JSON.stringify([
  { id: 'rs-aaaa', role: 'user', createdAt: 1795890000000, content: [{ type: 'text', text: 'fix the login bug' }] },
  { id: 'rs-bbbb', role: 'user', createdAt: 1795890060000, content: [{ type: 'text', text: 'now the tests' }] },
]));

const traces = await import('../src/traces.js');

const { vibeTranscriptPath } = await import('../src/vibe-conversation.js');

console.log('location');

check('transcript is located by session id', await vibeTranscriptPath(ID), FILE);

check('a non-uuid id locates nothing', await vibeTranscriptPath('nope'), null);

console.log('\nharness sniffing');

check('journal records sniff as vibe, not codex (payload collision)', await traces.__sniffHarnessForTest(FILE), 'vibe');

console.log('\ndigest');

const { stats, digest } = traces.__parseVibeForTest(FIX);

check('one file', stats.files, 1);

console.log(`  prompts=${stats.prompts} turns=${stats.turns} toolCalls=${stats.toolCalls} running=${digest.running}`);

check('prompts counted', stats.prompts, 2);

check('turns counted', stats.turns, 2);

check('tool calls counted', stats.toolCalls, 3);

check('tool names histogrammed', JSON.stringify(stats.tools), JSON.stringify({ read_file: 1, edit: 1, bash: 1 }));

check('last record is a tool_call step, so the turn is running', digest.running, true);

const done = traces.__parseVibeForTest(FIX.split('\n').slice(0, 5).join('\n') + '\n');

check('a journal ending on finish_reason stop is not running', done.digest.running, false);

const empty = traces.__parseVibeForTest('');

check('an empty journal is not running and has no prompts', JSON.stringify([empty.digest.running, empty.stats.prompts]), JSON.stringify([false, 0]));

console.log('\ntrace panel via readTrace');

const sv = { id: 'am-v', cli: 'vibe', sessionUuid: ID };

const tv = await traces.readTrace(sv);

const vusers = tv.turns.filter((m) => m.role === 'user');

check('two user turns', vusers.length, 2);

check('prompt text', vusers[0].blocks[0].text, 'fix the login bug');

check('prompt ts resolved from chunks', vusers[0].ts, 1795890000000);

check('second prompt ts', vusers[1].ts, 1795890060000);

const vuses = tv.turns.flatMap((m) => m.blocks).filter((b) => b.type === 'tool_use');

check('three tool calls', vuses.length, 3);

check('read_file shows the path', vuses.find((b) => b.name === 'read_file')?.text, 'server/src/auth.js');

check('bash shows the command', vuses.find((b) => b.name === 'bash')?.text, 'npm test');

check('harness label', tv.harnessLabel, 'Vibe CLI');

check('last record is a tool_call step, so working', tv.activity, 'working');

console.log('\nactivity tracking (normalizeVibe)');

const u = (text) => ({ type: 'core_input', payload: { input: { type: 'user_message', content: [{ type: 'text', text }] } } });
const r = (finish_reason) => ({ type: 'action_result', payload: { result: { result: { finish_reason, parts: [{ content: [{ type: 'text', text: 'working' }] }] } } } });
const actFile = path.join(unified, ID, 'journal', '0000000000000002.jsonl');

fs.writeFileSync(actFile, [JSON.stringify(u('again')), JSON.stringify(r('tool_call')), JSON.stringify({ type: 'projection_delta', payload: {} }), ''].join('\n'));
const actOut = [];
await traces.__normalizeVibeForTest(actFile, actOut);
check('a trailing projection_delta after an in-flight tool_call is still working', actOut.activity, 'working');

fs.writeFileSync(actFile, [JSON.stringify(u('again')), JSON.stringify(r('stop')), JSON.stringify({ type: 'receipt_succeeded', payload: {} }), ''].join('\n'));
const actOut2 = [];
await traces.__normalizeVibeForTest(actFile, actOut2);
check('a trailing receipt after a stop is waiting', actOut2.activity, 'waiting');

console.log('\nvibe 3.2.9 record shapes');

const LIVE = fs.readFileSync(new URL('./fixtures/vibe-journal-3.2.9.jsonl', import.meta.url), 'utf8');
const live = traces.__parseVibeForTest(LIVE);
check('the prompt is counted once', live.stats.prompts, 1);
check('the tool call is counted by name', JSON.stringify(live.stats.tools), JSON.stringify({ bash: 1 }));
check('a hook record after the stop leaves the turn ended', live.digest.running, false);
const midTurn = traces.__parseVibeForTest(LIVE.split('\n').slice(0, 5).join('\n') + '\n');
check('a tool result after an in-flight step is still running', midTurn.digest.running, true);

const ID29 = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6c';
const live1 = put(ID29, LIVE);
check('the journal with the turn is located', await vibeTranscriptPath(ID29), live1);
const live2 = path.join(path.dirname(live1), '0000000000000002.jsonl');
fs.writeFileSync(live2, '');
check('the empty journal left at the end of a turn is skipped', await vibeTranscriptPath(ID29), live1);
const t29 = await traces.readTrace({ id: 'am-v29', cli: 'vibe', sessionUuid: ID29 });
const blocks29 = t29.turns.flatMap((m) => m.blocks);
check('the panel shows the prompt', t29.turns[0].role, 'user');
check('the panel shows the command', blocks29.find((b) => b.type === 'tool_use')?.text, 'git diff');
check('the panel shows no reasoning as an answer', blocks29.some((b) => /thoughts/.test(b.text || '')), false);
check('the panel reads as waiting', t29.activity, 'waiting');
fs.writeFileSync(live2, LIVE);
fs.utimesSync(live2, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
check('a newer journal with records replaces the older one', await vibeTranscriptPath(ID29), live2);

console.log(`\n${pass} passed, ${fail} failed`);

process.exit(fail ? 1 : 0);

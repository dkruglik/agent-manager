// resumeDecision holds the same answer as the launch line, for each CLI: where the line asks
// the shell, the shell's answer; where it does not, whether the line resumes.
// Run with: node test/resume-decision.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-decision-'));
const HOME = path.join(TMP, 'home');
fs.mkdirSync(path.join(TMP, 'data'), { recursive: true });
fs.mkdirSync(HOME, { recursive: true });
Object.assign(process.env, {
  DATA_DIR: path.join(TMP, 'data'), HOME,
  AM_REPIN_DIR: path.join(TMP, 'repin'), AM_INPUT_REQUIRED_DIR: path.join(TMP, 'input-required'),
});
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.VIBE_HOME;

const sessions = await import('../src/sessions.js');
const runner = await import('../src/runner.js');
const { vibeSessionDir } = await import('../src/vibe-conversation.js');
sessions.init();

const session = (cli, extra = {}) => ({ id: `s-${cli}`, name: cli, cli, everStarted: true, sessionUuid: crypto.randomUUID(), ...extra });
const inShell = (test) => execFileSync('bash', ['-c', `if ${test}; then echo yes; else echo no; fi`], { encoding: 'utf8', env: process.env }).trim() === 'yes';
// What the launch itself answers.
function launchResumes(s) {
  const line = runner.commandFor(s);
  const asked = line.match(/^if (.*?); then exec /);
  if (asked) return inShell(asked[1]);
  return /--resume /.test(line);
}
const both = (s, expected, name) => {
  assert.equal(launchResumes(s), expected, `launch line: ${name}`);
  assert.equal(runner.resumeDecision(s)?.now() === true, expected, `resumeDecision: ${name}`);
};
const write = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '{}\n'); };

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  PASS  ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n${e.stack}`); }
};

test('Claude: the transcript find and the Node walk agree', () => {
  const projects = path.join(HOME, '.claude', 'projects');
  const s = session('claude');
  both(s, false, 'no projects folder');
  write(path.join(projects, 'slug', 'other.jsonl'));
  both(s, false, 'no transcript');
  write(path.join(projects, 'slug', `${s.sessionUuid}.jsonl`));
  both(s, true, 'a transcript');
  both(session('claude', { everStarted: false, sessionUuid: s.sessionUuid }), false, 'never started');
  const deep = session('claude');
  write(path.join(projects, 'a', 'b', 'c', `${deep.sessionUuid}.jsonl`));
  both(deep, true, 'any depth');
  const folder = session('claude');
  fs.mkdirSync(path.join(projects, 'slug', folder.sessionUuid));
  both(folder, true, 'a folder of that name');
  const link = session('claude');
  fs.symlinkSync(path.join(TMP, 'nowhere'), path.join(projects, 'slug', `${link.sessionUuid}.jsonl`));
  both(link, true, 'a link of that name');
  const behind = session('claude');
  write(path.join(TMP, 'elsewhere', `${behind.sessionUuid}.jsonl`));
  fs.symlinkSync(path.join(TMP, 'elsewhere'), path.join(projects, 'linked'));
  both(behind, false, 'a linked folder is not entered');
});

test('Claude: CLAUDE_CONFIG_DIR is read as the shell reads it', () => {
  const config = path.join(TMP, 'config');
  const s = session('claude');
  write(path.join(config, 'projects', 'slug', `${s.sessionUuid}.jsonl`));
  both(s, false, 'unset');
  process.env.CLAUDE_CONFIG_DIR = '';
  both(s, false, 'empty falls back to HOME');
  process.env.CLAUDE_CONFIG_DIR = config;
  both(s, true, 'set');
  fs.mkdirSync(path.join(TMP, 'config2'));
  fs.symlinkSync(path.join(config, 'projects'), path.join(TMP, 'config2', 'projects'));
  process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'config2');
  both(s, false, 'a linked projects folder is not entered');
  delete process.env.CLAUDE_CONFIG_DIR;
});

test('Codex: the rollout test and the Node check agree', () => {
  const rollout = path.join(TMP, 'rollout.jsonl');
  const s = session('codex', { codexSessionId: crypto.randomUUID(), codexRollout: rollout });
  both(s, false, 'no rollout file');
  fs.mkdirSync(rollout);
  both(s, false, 'a folder');
  fs.rmdirSync(rollout);
  write(rollout);
  both(s, true, 'the file');
  const link = path.join(TMP, 'rollout-link.jsonl');
  fs.symlinkSync(rollout, link);
  both({ ...s, codexRollout: link }, true, 'a link to the file');
  both(session('codex', { codexSessionId: crypto.randomUUID() }), false, 'no rollout recorded');
  both(session('codex', { codexRollout: rollout }), false, 'no session id');
});

test('Cursor and Vibe: the answer is whether the line resumes', () => {
  both(session('cursor'), true, 'a pinned chat');
  both(session('cursor', { sessionUuid: 'not-an-id' }), false, 'no chat');
  const vibe = session('vibe');
  both(vibe, false, 'no session folder');
  fs.mkdirSync(vibeSessionDir(vibe.sessionUuid), { recursive: true });
  both(vibe, true, 'the session folder');
  both(session('vibe', { sessionUuid: '' }), false, 'no id');
});

// These are never stopped, whatever their launch does (F11).
test('every other CLI is answered no', () => {
  for (const cli of ['shell', 'files', 'trace', 'remote', 'pi', 'opencode', 'openclaw', 'fx', 'hermes', 'antigravity']) {
    assert.equal(runner.resumeDecision(session(cli, { opencodeSessionId: 'ses_1', fxSessionId: 'x', agyConversationId: crypto.randomUUID() })), null, cli);
  }
});

fs.rmSync(TMP, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

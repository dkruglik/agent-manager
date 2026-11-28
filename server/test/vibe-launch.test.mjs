// The Vibe CLI (`vibe`) in the registry: launch/resume lines, launch flags,
// readiness, and how runner.commandFor pins a pane to its own session id.
// `vibe --continue` is folder-scoped, so there is deliberately no `cont`.
// Run with: node test/vibe-launch.test.mjs
import fs from 'node:fs';

import path from 'node:path';

import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-launch-'));

const HOME = path.join(TMP, 'home');

const BIN = path.join(TMP, 'bin');

fs.mkdirSync(HOME, { recursive: true });

fs.mkdirSync(BIN, { recursive: true });

fs.mkdirSync(path.join(TMP, 'data'), { recursive: true });

fs.writeFileSync(path.join(BIN, 'vibe'), '#!/bin/sh\necho 0.0.0-stub\n', { mode: 0o755 });

process.env.DATA_DIR = path.join(TMP, 'data');

process.env.HOME = HOME;

process.env.AM_REPIN_DIR = path.join(TMP, 'repin');

process.env.AM_INPUT_REQUIRED_DIR = path.join(TMP, 'input-required');

process.env.PATH = `${BIN}:${process.env.PATH}`;

delete process.env.MISTRAL_API_KEY;

delete process.env.VIBE_HOME;

const { cliById, cliCatalog, launchFlags } = await import('../src/config.js');

const sessions = await import('../src/sessions.js');

const runner = await import('../src/runner.js');

sessions.init();

let pass = 0, fail = 0;

const check = (name, got, want) => {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n          got ${got}\n         want ${want}`}`);
};

const row = () => cliCatalog().find((c) => c.id === 'vibe');

const vibe = cliById('vibe');

console.log('the catalog entry');

check('vibe is registered', !!vibe, true);

check('binary is vibe', vibe?.bin, 'vibe');

check('not updated through npm', !!vibe?.noUpdate && !vibe?.npm, true);

check('no cont: --continue is folder-scoped', vibe?.cont, undefined);

check('has withPrompt, so a quickstart prompt is queued for the launch line', typeof vibe?.withPrompt, 'function');

check('unpinned withPrompt carries flags and prompt behind --', vibe?.withPrompt("'hi'", [], "--model 'm'"), "vibe --trust --model 'm' -- 'hi'");

console.log('\nsetup text and credentials');

check('secrets list the key', JSON.stringify(row().secrets), '["MISTRAL_API_KEY"]');

check('setup recommends the key', /MISTRAL_API_KEY/.test(row().setup || ''), true);

// `available` depends on `command -v` under /bin/sh, which this Windows dev
// box cannot run (the cursor suite fails the same way here); the credential
// half of `ready` is what this test pins down: with a credential present,
// ready === available; without one, ready is false.
check('not ready with no credential', row().ready, false);

process.env.MISTRAL_API_KEY = 'key';

check('with MISTRAL_API_KEY the credential is no longer the blocker', row().ready, row().available);

delete process.env.MISTRAL_API_KEY;

fs.mkdirSync(path.join(HOME, '.vibe'), { recursive: true });

fs.writeFileSync(path.join(HOME, '.vibe', '.env'), '');

check('an empty .env is not a credential', row().ready, false);

fs.writeFileSync(path.join(HOME, '.vibe', '.env'), 'MISTRAL_API_KEY=x\n');

check('a non-empty ~/.vibe/.env counts as configured', row().ready, row().available);

console.log('\nlaunch lines');

const ID = '79cd3d9b-b387-44da-91c0-2df98a2ae37e';

check('run trusts the folder for this invocation only', vibe?.run(''), 'vibe --trust');

const resumed = vibe?.resume(ID, "--model 'x'");

check('resume keeps trust, id and flags', resumed, `vibe --trust --resume '${ID}' --model 'x'`);

check('never auto-approves tools', /--auto-approve|--yolo/.test(`${vibe?.run('')} ${resumed}`), false);

console.log('\nsession settings');

check('model and thinking level are launch flags', launchFlags({ cli: 'vibe', model: 'mistral-large-4', effort: 'high' }), "--model 'mistral-large-4' --thinking 'high'");

check('no model, no flags', launchFlags({ cli: 'vibe' }), '');

console.log('\nevery pane is pinned to its own session id');

const mk = (fields = {}) => {
  const c = sessions.create({ name: 'vib', cli: 'vibe', path: fields.path ?? 'proj-a' });
  return sessions.update(c.id, fields);
};

const sessionDir = (id) => path.join(HOME, '.vibe', 'logs', 'session', 'unified', id);

const first = mk();

check('sessionUuid is minted', /^[0-9a-f-]{36}$/.test(first.sessionUuid), true);

check('first launch is a fresh trusted run (no session on disk yet)', runner.commandFor(first), 'exec vibe --trust');

const seeded = mk({ pendingPrompt: "fix it; don't" });

check('a queued first prompt rides behind --, quoted', runner.commandFor(seeded), "exec vibe --trust -- 'fix it; don'\\''t'");

// The session now exists on disk (the pane booted and wrote it).

fs.mkdirSync(sessionDir(seeded.sessionUuid), { recursive: true });

const again = sessions.update(seeded.id, { everStarted: true, pendingPrompt: "fix it; don't" });

check('a restart resumes the pane session by id', runner.commandFor(again), `exec vibe --trust --resume '${seeded.sessionUuid}'`);

const modelled = mk({ model: 'zai-glm-5-3-flash', effort: 'low' });

fs.mkdirSync(sessionDir(modelled.sessionUuid), { recursive: true });

check('the model and thinking flags ride the resume line', runner.commandFor(modelled), `exec vibe --trust --resume '${modelled.sessionUuid}' --model 'zai-glm-5-3-flash' --thinking 'low'`);

const modelledSeeded = mk({ model: 'zai-glm-5-3-flash', pendingPrompt: 'hi' });

fs.mkdirSync(sessionDir(modelledSeeded.sessionUuid), { recursive: true });

check('flags come before the positional prompt', runner.commandFor(modelledSeeded), `exec vibe --trust --resume '${modelledSeeded.sessionUuid}' --model 'zai-glm-5-3-flash' -- 'hi'`);

const bad = mk({ sessionUuid: 'x; rm -rf /', pendingPrompt: 'hi' });

const badLine = runner.commandFor(bad);

check('a malformed id runs unpinned, keeping the queued prompt', badLine, "exec vibe --trust -- 'hi'");

check('the malformed id never reaches the line', badLine.includes('rm -rf'), false);

const purged = mk({});

sessions.update(purged.id, { everStarted: true });

check('a purged session dir starts fresh instead of resuming', runner.commandFor(purged), 'exec vibe --trust');

const yolo = mk({ pendingPrompt: '--yolo' });

const yoloLine = runner.commandFor(yolo);

check('a prompt that looks like a flag follows --', yoloLine.includes(" -- '--yolo'"), true);

check('a flag-looking prompt is never a bare argument', yoloLine.replace(" -- '--yolo'", '').includes('--yolo'), false);

const gone = mk({ sessionUuid: null });

check('a missing id falls back to a plain run', runner.commandFor(gone), 'exec vibe --trust');

console.log(`\n${pass} passed, ${fail} failed`);

process.exit(fail ? 1 : 0);

// parseVibeCatalog: Vibe's own model catalog cache -> the launch model list.
// Run with: node test/vibe-catalog.test.mjs
import fs from 'node:fs';

import os from 'node:os';

import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-catalog-'));

const { parseVibeCatalog } = await import('../src/model-catalog.js');

let pass = 0, fail = 0;

const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n          got ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`}`);
};

const cache = {
  fp1: { payload: { models: [
    { id: 'mistral-large-4-0', label: 'Mistral Large 4', aliases: ['mistral-large-4'], parameters: { reasoning: ['low', 'medium', 'high'] } },
    { id: 'zai-glm-5-3-flash', label: 'GLM 5.3 Flash', aliases: ['zai-glm-5-3-flash'], parameters: { reasoning: ['low', 'high', 'max'] } },
    { id: "bad'; rm -rf /", label: 'hostile' },
    { id: 'no-reasoning' },
  ] } },
  fp2: { payload: { models: [
    { id: 'mistral-large-4-0', label: 'duplicate across fingerprints' }, // deduped
    { id: 'deepseek-v4-1-flash-1017', aliases: ['ok-alias', 'bad alias!'], parameters: { reasoning: ['none', 'low', 'high', 'max'] } },
  ] } },
};

const models = parseVibeCatalog(cache);

check('deduped across fingerprint entries', models.map((m) => m.id), ['mistral-large-4-0', 'zai-glm-5-3-flash', 'no-reasoning', 'deepseek-v4-1-flash-1017']);

check('hostile id filtered by LAUNCH_MODEL', models.some((m) => m.id.includes('rm -rf')), false);

check('label kept', models[0].label, 'Mistral Large 4');

check('efforts from reasoning levels', models[0].efforts, ['low', 'medium', 'high']);

check('missing reasoning -> no efforts', models[2].efforts, []);

check('aliases filtered', models[3].aliases, ['ok-alias']);

check('empty cache -> empty list', parseVibeCatalog({}), []);

check('garbage -> empty list', parseVibeCatalog(null), []);

console.log(`\n${pass} passed, ${fail} failed`);

process.exit(fail ? 1 : 0);

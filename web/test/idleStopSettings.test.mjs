// Settings -> "Stop idle agents": what the control shows, what it saves, and that
// a server without idleStop reads as never. The page is built against a stub of
// api.ts, as in agentPermissionsToggle.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from '../../scripts/test-chromium.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-stop-settings-'));
const bundle = path.join(tmp, 'app.js');
const stub = path.join(tmp, 'api-stub.ts');

fs.writeFileSync(stub, `
export * from ${JSON.stringify(path.join(WEB, 'src/api.ts'))};
import { SettingsConflict } from ${JSON.stringify(path.join(WEB, 'src/api.ts'))};
const clean = { pending: false, error: null, at: null };
const config = {
  artifacts: { enabled: true, space: 'me/artifacts', visibility: 'private' }, jobs: { askAboveUsd: 5 },
  archive: { after: 'month' }, revive: { enabled: true, days: 3, continue: true },
  backup: { every: 'never', dataset: '', exclude: [] }, defaultArtifactsSpace: 'me/agent-artifacts',
  agentPermissions: { claude: { allow: [], deny: [] }, cursor: { allow: [], deny: [] } },
  ...(window.__stored || {}),
};
let n = 0;
window.__saves = [];
export const getConfig = () => Promise.resolve({ ...structuredClone(config), rev: 'rev-0', readError: null, derived: clean });
export const getDerivedStatus = () => Promise.resolve(clean);
export const saveConfig = (c) => {
  window.__saves.push(structuredClone(c));
  if (window.__refuse) {
    const theirs = { ...structuredClone(config), idleStop: { after: '72h' } };
    return Promise.reject(new SettingsConflict(window.__refuse, 'stale', 'rev-9', theirs));
  }
  return Promise.resolve({ ok: true, ...structuredClone(c), rev: 'rev-' + (++n), derived: clean });
};
export const getSecrets = () => Promise.resolve({ detected: [], notes: {}, rev: 'n0', readError: null, derived: clean });
export const saveSecrets = (notes) => Promise.resolve({ ok: true, notes, rev: 'n1', derived: clean });
export const getTree = () => Promise.resolve({ order: [], groups: [], hidden: [], sessions: [] });
export const getCrons = () => Promise.resolve({ crons: [] });
export const backupStatus = () => new Promise(() => {});
export const checkUpdate = () => new Promise(() => {});
export const getSkills = () => Promise.resolve([]);
export const getUsage = () => new Promise(() => {});
`);

await build({
  stdin: {
    resolveDir: WEB,
    loader: 'tsx',
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import SettingsView from './src/components/SettingsView.tsx';
      createRoot(document.getElementById('root')).render(
        <SettingsView page="general" onPage={() => {}} onClose={() => {}} theme="light" onToggleTheme={() => {}} clis={[]} info={{ dataDir: '/data' }} />);
    `,
  },
  outfile: bundle, bundle: true, format: 'iife', platform: 'browser', logLevel: 'error',
  plugins: [{ name: 'stub-api', setup(b) { b.onResolve({ filter: /(^|\/)\.\.?\/api$/ }, () => ({ path: stub })); } }],
});

const css = fs.readFileSync(path.join(WEB, 'src/styles.css'), 'utf8');
let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`  ok  ${what}`); } catch (e) { failed++; console.log(`  FAIL ${what}\n       ${String(e.message).split('\n')[0]}`); }
};
const browser = await chromium.launch(chromiumLaunchOptions());
const open = async (globals = {}) => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1200 } });
  page.on('pageerror', (e) => { failed++; console.log('[pageerror]', String(e).slice(0, 200)); });
  await page.setContent(`<style>${css}</style><div id="root"></div>`);
  await page.evaluate((g) => Object.assign(window, g), globals);
  await page.addScriptTag({ path: bundle });
  const group = page.getByRole('group', { name: 'Stop idle agents' });
  await group.waitFor({ timeout: 5000 });
  return { page, group };
};
const pressed = (group) => group.locator('button[aria-pressed="true"]').allTextContents();

try {
  await check('a server without idleStop reads as never, and opening the page saves nothing', async () => {
    const { page, group } = await open();
    assert.deepEqual(await group.locator('button').allTextContents(), ['never', '6 h', '24 h', '72 h']);
    assert.deepEqual(await pressed(group), ['never']);
    assert.equal(await page.evaluate(() => window.__saves.length), 0);
    await page.close();
  });

  await check('choosing a time saves idleStop: {after} with the rest of the config', async () => {
    const { page, group } = await open({ __stored: { idleStop: { after: 'never' } } });
    for (const [label, after] of [['24 h', '24h'], ['6 h', '6h'], ['72 h', '72h'], ['never', 'never']]) {
      const before = await page.evaluate(() => window.__saves.length);
      await group.getByRole('button', { name: label, exact: true }).click();
      await page.waitForFunction((n) => window.__saves.length > n, before, { timeout: 3000 });
      const sent = await page.evaluate(() => window.__saves.at(-1));
      assert.deepEqual(sent.idleStop, { after });
      assert.deepEqual(sent.archive, { after: 'month' });
      assert.deepEqual(await pressed(group), [label]);
    }
    await page.close();
  });

  await check('a stored value is shown, and one the page does not know reads as never', async () => {
    for (const [after, label] of [['72h', '72 h'], ['2w', 'never']]) {
      const { page, group } = await open({ __stored: { idleStop: { after } } });
      assert.deepEqual(await pressed(group), [label]);
      await page.close();
    }
  });

  await check('the help says what stops, that it resumes, and what keeps an agent running', async () => {
    const { page, group } = await open();
    const help = await page.locator(`#${await group.getAttribute('aria-describedby')}`).textContent();
    for (const part of [/resumes on its next prompt/, /work in progress/, /pinned/, /browser tab/, /background process/, /unsent text on its input line/, /timer or wake-up/]) assert.match(help, part);
    await page.close();
  });

  await check('a settings conflict is shown and "Use theirs" shows the stored time', async () => {
    const { page, group } = await open({ __refuse: 'these settings changed elsewhere' });
    await group.getByRole('button', { name: '24 h' }).click();
    await page.getByRole('button', { name: 'Use theirs' }).first().click({ timeout: 3000 });
    assert.deepEqual(await pressed(group), ['72 h']);
    await page.close();
  });

  await check('a lost save answer: a server that still holds the old time is not read as saved', async () => {
    const out = path.join(tmp, 'saves.mjs');
    await build({ entryPoints: [path.join(WEB, 'src/lib/settingsSaves.ts')], outfile: out, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' });
    const { configLanded } = await import(out);
    const base = { archive: { after: 'month' } };
    assert.equal(configLanded({ ...base, idleStop: { after: '24h' } }, { ...base, idleStop: { after: 'never' } }, false), false);
    assert.equal(configLanded({ ...base, idleStop: { after: '24h' } }, { ...base, idleStop: { after: '24h' } }, false), true);
    assert.equal(configLanded({ ...base, idleStop: { after: 'never' } }, base, false), true);
  });

  await check('a lost save answer: a side without idleStop is no conflict', async () => {
    const { configLanded } = await import(path.join(tmp, 'saves.mjs'));
    const base = { archive: { after: 'month' } };
    // A save from a page that read no idleStop: the server keeps its stored time.
    assert.equal(configLanded(base, { ...base, idleStop: { after: '24h' } }, false), true);
    assert.equal(configLanded({ ...base, idleStop: { after: '24h' } }, base, false), true);
    assert.equal(configLanded(base, { archive: { after: 'week' }, idleStop: { after: '24h' } }, false), false);
  });
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} failed` : '\nidle-stop-settings: ok');
process.exit(failed ? 1 : 0);

// Settings, Resource guard group, in the production build against a real backend: the form
// is never remounted by its own save, so Tab keeps focus; and a click on "Guard enabled" right
// after an edit takes effect and reaches the server's config. Run with:
//   node test/resourceGuardSettings.browser.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from '../../scripts/test-chromium.mjs';
import { startFixtureServer, buildWeb } from './helpers/fixture-server.mjs';

const dist = buildWeb(spawnSync, 'am-rg-dist-');
const server = await startFixtureServer({ publicDir: dist, tag: 'am-rg-' });
let browser;
let failed = 0;
const stored = async () => (await fetch(`${server.origin}/api/config`).then((r) => r.json())).resourceGuard;

try {
  browser = await chromium.launch(chromiumLaunchOptions());
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  ctx.setDefaultTimeout(15_000);
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('am-active-ref', 'overview'));
  await page.goto(`${server.origin}/`);
  await page.locator('.icon-btn[title="Settings"]').first().click();
  await page.locator('#rg-maxLiveSubagents').waitFor();
  const before = await stored();

  try {
    // Edit a count, then Tab: the save runs on blur and focus must land on the next field.
    await page.locator('#rg-maxLiveSubagents').fill('5');
    await page.keyboard.press('Tab');
    await page.waitForFunction(async () => (await fetch('/api/config').then((r) => r.json())).resourceGuard.maxLiveSubagents === 5);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'rg-staleSlotSecs', 'focus after Tab');
    // The draft of another field survives the save of this one.
    await page.locator('#rg-staleSlotSecs').fill('3600');
    await page.locator('#rg-maxLiveSubagents').focus();
    assert.equal(await page.locator('#rg-staleSlotSecs').inputValue(), '3600');
    assert.equal(await page.locator('[id^="rg-memory"], #rg-sampleIntervalSecs').count(), 0, 'no memory fields');
    console.log('  ok  Tab after an edit saves it and keeps focus');
  } catch (e) { failed++; console.log(`  FAIL Tab keeps focus\n       ${String(e.message).split('\n')[0]}`); }

  try {
    // An edit still in the field, then a click on the checkbox: the toggle takes effect.
    await page.locator('#rg-maxLiveSubagents').fill('6');
    await page.locator('#rg-enabled').click();
    await page.waitForFunction(async () => (await fetch('/api/config').then((r) => r.json())).resourceGuard.enabled === false);
    assert.equal(await page.locator('#rg-enabled').isChecked(), false);
    const after = await stored();
    assert.equal(after.enabled, !before.enabled);
    assert.equal(after.maxLiveSubagents, 6, 'the edit made just before the click was stored');
    console.log('  ok  a click on "Guard enabled" right after an edit takes effect');
  } catch (e) { failed++; console.log(`  FAIL checkbox after an edit\n       ${String(e.message).split('\n')[0]}`); }

  // The note under the title, seeded by stubbing the GET answer in the page: both sentences, and
  // the note goes away once a save answers with no problem.
  for (const [enforcing, sentence] of [[false, /The guard is not enforcing\./], [true, /The guard keeps its last good settings until this is fixed\./]]) {
    try {
      const pctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      pctx.setDefaultTimeout(15_000);
      const pp = await pctx.newPage();
      await pp.route('**/api/config', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const real = await route.fetch();
        const body = await real.json();
        return route.fulfill({ response: real, json: { ...body, resourceGuardProblem: 'The saved guard settings are not valid.', resourceGuardEnforcing: enforcing } });
      });
      await pp.addInitScript(() => localStorage.setItem('am-active-ref', 'overview'));
      await pp.goto(`${server.origin}/`);
      await pp.locator('.icon-btn[title="Settings"]').first().click();
      const note = pp.locator('.cfg-bad-note', { hasText: 'The saved guard settings are not valid.' });
      await note.waitFor();
      assert.match(await note.innerText(), sentence);
      assert.equal(await note.innerText().then((t) => t.includes(enforcing ? 'only counts' : 'last good settings')), false, 'only the sentence for this state');
      // A save answers with the real server's state: no problem, so the note goes.
      await pp.locator('#rg-maxLiveSubagents').fill(enforcing ? '8' : '4');
      await pp.keyboard.press('Tab');
      await note.waitFor({ state: 'detached' });
      await pctx.close();
      console.log(`  ok  the problem note ${enforcing ? 'while enforcing' : 'while only counting'} shows its sentence and clears after a save`);
    } catch (e) { failed++; console.log(`  FAIL problem note (enforcing ${enforcing})\n       ${String(e.message).split('\n')[0]}`); }
  }
} finally {
  await browser?.close();
  await server.stop();
}
console.log(failed ? `\n${failed} failed` : '\nresource-guard-settings browser: ok');
process.exit(failed ? 1 : 0);

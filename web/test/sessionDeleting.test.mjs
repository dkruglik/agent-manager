// While a delete is open (the server waits for the pane's processes), the session says
// "Deleting…", announced to screen readers, and its Delete and Restore are disabled (REQ-7).
//
// The real App over a fixture server; the DELETE answer is held back in the browser.
//
// Run with:  node test/sessionDeleting.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from '../../scripts/test-chromium.mjs';
import { buildWeb, startFixtureServer } from './helpers/fixture-server.mjs';

const server = await startFixtureServer({ publicDir: buildWeb(spawnSync), tag: 'am-deleting-' });
const browser = await chromium.launch(chromiumLaunchOptions());
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
};
try {
  const make = async (name) => {
    const s = await server.api('/api/sessions', 'POST', { name, cli: 'files' });
    await server.api(`/api/sessions/${s.id}/archive`, 'POST');
    return s.id;
  };
  const going = await make('going-away');
  const other = await make('staying');
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const held = [];
  await page.route(`**/api/sessions/${going}`, (route) => {
    if (route.request().method() === 'DELETE') held.push(route);
    else route.continue();
  });
  await page.goto(server.origin);
  await page.getByText('archived session').click();
  const row = (id) => page.locator(`[data-ref="s:${id}"]`);
  const button = (id, name) => row(id).getByRole('button', { name, exact: true });
  const status = page.getByRole('status').filter({ hasText: 'Deleting' });
  await row(going).hover();
  await button(going, 'Delete').click();

  await check('the session shows "Deleting…" while the request is open', async () => {
    await row(going).getByText('Deleting…').waitFor({ timeout: 3000 });
  });
  await check('it is announced to screen readers, by name', async () => {
    await status.waitFor({ state: 'attached', timeout: 3000 });
    assert.match(await status.textContent(), /going-away/);
  });
  await check('its Delete and Restore are disabled', async () => {
    assert.equal(await button(going, 'Delete').isDisabled(), true);
    assert.equal(await button(going, 'Restore').isDisabled(), true);
  });
  await check('another session keeps its own', async () => {
    assert.equal(await button(other, 'Delete').isDisabled(), false);
    assert.equal(await button(other, 'Restore').isDisabled(), false);
    assert.equal(await row(other).getByText('Deleting…').count(), 0);
  });
  await check('a refused delete gives the controls back', async () => {
    await held.shift().fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'try again', code: 'session-sweep-pending' }) });
    await row(going).getByText('Deleting…').waitFor({ state: 'detached', timeout: 3000 });
    assert.equal(await button(going, 'Delete').isDisabled(), false);
    assert.equal(await status.count(), 0);
  });
  await check('a finished delete removes the row and the announcement', async () => {
    await row(going).hover();
    await button(going, 'Delete').click();
    await row(going).getByText('Deleting…').waitFor({ timeout: 3000 });
    await held.shift().continue();
    await row(going).waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await status.count(), 0);
  });
} finally {
  await browser.close();
  await server.stop();
}
console.log(failed ? `\n${failed} failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);

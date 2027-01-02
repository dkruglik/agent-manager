// A quick start whose launch failed keeps the session the server named: the retry sends the
// prompt to it and creates no second one (REQ-8).
//
// The real App over a fixture server. The 503 is the server's own body, answered in the browser
// and parsed by apiResponse.ts.
//
// Run with:  node test/launchFailedRetry.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { chromiumLaunchOptions } from '../../scripts/test-chromium.mjs';
import { buildWeb, startFixtureServer } from './helpers/fixture-server.mjs';

const server = await startFixtureServer({ publicDir: buildWeb(spawnSync), tag: 'am-launch-retry-' });
const browser = await chromium.launch(chromiumLaunchOptions());
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
};
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const creates = [];
  const inputs = [];
  let kept = null;
  await page.route('**/api/sessions', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    creates.push(request.postDataJSON());
    // What the server leaves behind: the session, stopped and never started.
    kept = await server.api('/api/sessions', 'POST', { name: 'kept', cli: 'claude' });
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({
      error: 'The agent could not be started.', code: 'launch-failed', id: kept.id, requestId: '00000000-0000-4000-8000-000000000000',
    }) });
  });
  await page.route('**/api/sessions/*/input', (route) => {
    inputs.push({ url: route.request().url(), body: route.request().postDataJSON() });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, started: true }) });
  });
  await page.goto(server.origin);
  await page.locator('[title="New agent or group"]').click();
  await page.locator('.quick-cli[title^="Claude"]').click();
  const prompt = page.locator('textarea.quick-prompt');
  await prompt.fill('do the thing');
  const submit = page.getByRole('button', { name: 'Create & send', exact: true });
  await submit.click();

  await check('says the launch failed and that a retry reuses the agent', async () => {
    await page.getByRole('alert').filter({ hasText: 'The agent could not be started.' }).waitFor({ timeout: 5000 });
    await page.getByText('Retry will reuse it').waitFor({ timeout: 3000 });
    assert.equal(await prompt.inputValue(), 'do the thing');
  });
  await check('the retry sends the prompt to that session and creates no second one', async () => {
    await submit.click();
    await prompt.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(creates.length, 1, `${creates.length} sessions created`);
    assert.equal(inputs.length, 1);
    assert.ok(inputs[0].url.endsWith(`/api/sessions/${kept.id}/input`));
    assert.equal(inputs[0].body.text, 'do the thing');
  });
  await check('the session is not discarded after the retry', async () => {
    assert.ok((await server.api('/api/sessions')).some((s) => s.id === kept.id));
  });

  // The modal does not trap focus, so a trace pane behind it can still hand over.
  await check('a handover after a failed launch does not prompt the failed agent', async () => {
    const other = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const made = [];
    const sent = [];
    await other.route('**/api/sessions', async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.continue();
      const session = await server.api('/api/sessions', 'POST', { name: `failed-${made.length}`, cli: 'claude' });
      made.push(session.id);
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({
        error: 'The agent could not be started.', code: 'launch-failed', id: session.id,
      }) });
    });
    await other.route('**/api/sessions/*/input', (route) => {
      sent.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });
    await other.goto(server.origin);
    await other.locator('.name').getByText('trace', { exact: true }).click();
    const handover = other.locator('[title="Continue from this trace in a new agent"]');
    await handover.waitFor({ timeout: 10000 });
    await other.locator('[title="New agent or group"]').click();
    await other.locator('.quick-cli[title^="Claude"]').click();
    const box = other.locator('textarea.quick-prompt');
    await box.fill('first task');
    const go = other.getByRole('button', { name: 'Create & send', exact: true });
    await go.click();
    await other.getByText('Retry will reuse it').waitFor({ timeout: 5000 });
    await handover.focus();
    await other.keyboard.press('Enter');
    await other.waitForFunction(() => document.querySelector('textarea.quick-prompt')?.value.includes('session traces'), null, { timeout: 5000 });
    await go.click();
    await other.waitForTimeout(1000);
    assert.deepEqual(sent, [], 'the handover prompt went to the failed agent');
    assert.equal(made.length, 2, `${made.length} sessions created`);
    await other.close();
  });
} finally {
  await browser.close();
  await server.stop();
}
console.log(failed ? `\n${failed} failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);

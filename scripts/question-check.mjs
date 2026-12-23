// Run with scripts/preview.mjs on its default port, or pass the same --port=5197 to both.
// Exercise the real chat UI. Intercept all answers so the mock question stays reusable.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const port = Number(process.argv.find(a => a.startsWith('--port='))?.split('=')[1] ?? 5183);
assert(Number.isInteger(port) && port >= 5183 && port <= 5199);
const origin = 'http://127.0.0.1:' + port;
const exe = process.env.MADS_REGRESSION_CHROME;
const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const replies = [];
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() === 'POST' && url.searchParams.get('queue') === 'send') {
      replies.push(request.postDataJSON());
      return route.fulfill({ json: {} });
    }
    return route.continue();
  });
  await page.goto(origin);
  assert.equal(await page.locator('meta[name="mads-preview"]').count(), 1);
  await page.locator('.conv').filter({ hasText: 'Choose the export format' }).click();
  const draft = page.locator('.cm-content').first();
  const other = page.getByRole('textbox', { name: 'Your own answer' });
  await draft.fill('Keep this separate draft');
  await other.fill('   ');
  await other.press('Enter');
  await other.fill('  Spreadsheet  ');
  await other.press('Shift+Enter');
  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    await other.dispatchEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...flags });
  }
  assert.equal(replies.length, 0);
  await other.press('Enter');
  await page.getByText('Answer sent.', { exact: true }).waitFor();
  assert.equal(replies.length, 1);
  assert.ok(replies[0].replyTo);
  assert.deepEqual(replies[0].recipients, ['claude']);
  assert.ok(replies[0].body.endsWith('→ Spreadsheet'));
  assert.equal(await draft.innerText(), 'Keep this separate draft');
  console.log('PASS: Enter submits one custom answer and preserves the composer draft.');
} finally {
  await browser.close();
}

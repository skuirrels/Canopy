import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.env.PLANNER_TEST_URL;
assert.equal(new URL(url).hostname, '127.0.0.1');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const factory = async () => {
    await page.goto(url);
    await page
      .getByRole('button', { name: /^Factory setup verification/ })
      .first()
      .click();
    await page.getByRole('tab', { name: 'Software Factory' }).click();
    await page.getByRole('heading', { name: 'Choose a task' }).waitFor();
  };
  await factory();
  const toggle = page.locator('button[aria-expanded]').filter({ hasText: /tasks? that/ });
  for (const expanded of [true, false, true]) {
    assert.equal(await toggle.getAttribute('aria-expanded'), String(expanded));
    assert.equal(await page.locator('.guided-tasks.not-ready').isVisible(), expanded);
    if (expanded) await page.getByText('Write a description').first().waitFor();
    await toggle.click();
  }
  const search = page.getByRole('searchbox', { name: 'Find a task' });
  await search.fill('No such fixture');
  await page.getByText('No available tasks match this search.').waitFor();
  await page.getByRole('button', { name: 'Clear search' }).click();
  assert.equal(await search.inputValue(), '');
  await page.getByRole('button', { name: 'Advanced tools' }).click();
  await page.locator('.factory-stage-heading').first().waitFor();
  console.log('PASS guided visibility, search and advanced pipeline canvas');
  const workspace = async () => (await fetch(url + '/api/workspace')).json();
  let state = await workspace();
  const done = state.statuses.find((s) => s.isCompleted);
  for (const item of state.items) {
    const result = await fetch(url + '/api/items/' + item.id + '/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        statusId: done.id,
        parentId: item.parentId,
        beforeId: null,
        expectedRevision: state.projects[0].revision,
      }),
    });
    assert.ok(result.ok);
    state = await result.json();
  }
  await factory();
  await page.getByText('All tasks are complete.').waitFor();
  await page.getByRole('button', { name: 'Add a task' }).waitFor();
  // Only the active-build list is simulated. No provider work is dispatched.
  await page.route('**/api/factory/projects/*/builds', (route) =>
    route.fulfill({
      json: state.items.map((item) => ({
        itemId: item.id,
        runId: crypto.randomUUID(),
        title: item.title,
        phase: 'failed',
        createdAt: new Date().toISOString(),
      })),
    }),
  );
  await factory();
  await page.getByText(/Remaining tasks have builds/).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS completed and busy states');
} finally {
  await browser.close();
}

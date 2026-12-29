import { verifyWorkspaceSync } from './workspace-sync.mjs';
import { withWorkspaceClient } from '../../mcp/tests/browser-client.mjs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const url = process.env.PLANNER_TEST_URL;
assert.equal(new URL(url).hostname, '127.0.0.1');
const api = async (path = 'workspace', body) => {
  const response = await fetch(
    url + '/api/' + path,
    body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  assert.equal(response.status, 200);
  return response.json();
};
assert.equal((await api()).projects.length, 0, 'Requires a disposable workspace');
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1366, height: 820 } });
const page = await context.newPage();
context.setDefaultTimeout(5000);
const errors = [];
context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
page.on('pageerror', (e) => errors.push(e.message));
const button = (p, name) => p.getByRole('button', { name, exact: true });
const tab = async (p, name) => p.getByRole('tab', { name, exact: true }).click();
const title = (p) => p.getByRole('textbox', { name: 'Task title' });
// Hold a real local write until another client commits. This tests an actual
// overlap even when a fast background refresh would otherwise win the race.
async function holdSave(p, id, text) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const path = '**/api/items/' + id;
  await p.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
  const sent = p.waitForRequest(path);
  await title(p).fill(text);
  await sent;
  return release;
}

async function open(p) {
  await p.goto(url);
  await p
    .getByRole('button', { name: /^Browser regression/ })
    .first()
    .click();
  await tab(p, 'Components');
}
try {
  let state = await api('projects', { name: 'Browser regression', description: 'Temporary', color: '#695d91' });
  const pid = state.projects[0].id;
  const rev = () => state.projects.find((x) => x.id === pid).revision;
  const add = async (name, parentId = null) => {
    state = await api('projects/' + pid + '/items', {
      expectedRevision: rev(),
      title: name,
      parentId,
      statusId: state.statuses[0].id,
    });
    return state.items.find((i) => i.title === name).id;
  };
  const parent = await add('Release');
  const child = await add('Review task', parent);
  state = await api('items/' + parent + '/notes', {
    expectedRevision: rev(),
    title: 'Review note',
    markdown: 'Saved text',
  });
  await open(page);
  for (const kind of ['task', 'note']) {
    const field = page.getByRole('textbox', { name: kind === 'task' ? 'Task title' : 'Note title' });
    const edit = () =>
      kind === 'task' ? button(page, 'Review task').click() : page.locator('.epic-notes').first().click();
    const close = () => button(page, kind === 'task' ? 'Close task details' : 'Close notes').click();
    await edit();
    const value = await field.inputValue();
    await field.fill(value + 'X');
    await page.waitForTimeout(80);
    await field.fill(value);
    await page.waitForTimeout(850);
    await close();
    await edit();
    await page.waitForTimeout(900);
    assert.equal(await field.inputValue(), value);
    assert.equal((await api()).projects[0].revision, rev());
    await close();
    console.log('PASS reverted ' + kind + ' draft');
  }
  // Hold a successful response while the operator reverts. The second write must
  // restore the original value, even though it matched the old baseline.
  await button(page, 'Review task').click();
  const endpoint = '**/api/items/' + child;
  let release, seen;
  const pending = new Promise((r) => (release = r)),
    received = new Promise((r) => (seen = r));
  await page.route(
    endpoint,
    async (route) => {
      const response = await route.fetch();
      seen();
      await pending;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await title(page).fill('Pending');
  await Promise.race([
    received,
    page.waitForTimeout(5000).then(() => {
      throw Error('Missing delayed write');
    }),
  ]);
  await title(page).fill('Review task');
  release();
  await page.getByText('All changes saved').waitFor();
  assert.equal((await api()).items.find((i) => i.id === child).title, 'Review task');
  await page.route(endpoint, (route) => route.abort(), { times: 1 });
  await title(page).fill('Offline');
  await page.getByText('Save failed').waitFor();
  await title(page).fill('Review task');
  await page.getByText('All changes saved').waitFor();
  await button(page, 'Close task details').click();
  console.log('PASS revert during delayed and failed writes');
  const other = await context.newPage();
  await open(other);
  for (const p of [page, other]) {
    await button(p, 'Review task').click();
    await title(p).waitFor();
  }
  const releaseOther = await holdSave(other, child, 'Second tab');
  await title(page).fill('First tab');
  await page.getByText('All changes saved').waitFor();
  releaseOther();
  await other.getByText('Review conflicting edits').waitFor();
  await button(other, 'Close task details').click();
  const persisted = async () => (await api()).items.find((i) => i.id === child);
  assert.equal((await persisted()).title, 'First tab');
  await other.reload();
  await button(other, 'First tab').click();
  await other.getByText('Review conflicting edits').waitFor();
  await button(other, 'Use my edits').click();
  await other.getByText('All changes saved').waitFor();
  assert.equal((await persisted()).title, 'Second tab');
  await other.close();
  await page.reload();
  console.log('PASS conflict retained across close and reload until explicit resolution');
  const download = async (activate) => {
    const event = page.waitForEvent('download');
    await activate();
    return readFile(await (await event).path(), 'utf8');
  };
  const scan = async (label) => {
    await page.waitForTimeout(800);
    if (!(await page.evaluate(() => !!window.axe)))
      await page.addScriptTag({
        path: fileURLToPath(new URL('../node_modules/axe-core/axe.min.js', import.meta.url)),
      });
    const violations = await page.evaluate(async () =>
      (await window.axe.run()).violations.map((v) => [
        v.id,
        v.impact,
        v.nodes.map((n) => n.target),
        v.nodes[0].failureSummary.slice(0, 130),
      ]),
    );
    console.log('AXE', label, JSON.stringify(violations));
    assert.deepEqual(
      violations.filter(([, impact]) => ['serious', 'critical'].includes(impact)),
      [],
    );
  };
  await button(page, 'Second tab').click();
  await scan('editor');
  await button(page, 'Close task details').click();
  await button(page, 'Project settings').click();
  const exported = JSON.parse(
    await download(() => page.getByRole('menuitem', { name: 'Export project JSON' }).click()),
  );
  assert.equal(exported.format, 'canopy-project-v2');
  assert.equal(exported.notes[0].markdown, 'Saved text');
  assert.deepEqual(exported.people, []);
  console.log('PASS project download');
  state = await api();
  const root = await add('Another component');
  await page.reload();
  await button(page, 'Release').click();
  for (const destination of [root, '']) {
    const moved = page.waitForResponse((r) => r.url().endsWith('/move'));
    await page.getByLabel('Parent item').selectOption(destination);
    assert.ok((await moved).ok());
    await button(page, 'Notes (1)').click();
    const note = page.getByRole('textbox', { name: 'Note title' });
    await note.waitFor();
    if (destination) await note.fill('Moved note');
    else assert.equal(await note.inputValue(), 'Moved note');
    const markdown = await download(() => button(page, 'Download note as Markdown').click());
    assert.ok(markdown.includes('Saved text'));
    await button(page, 'Close notes').click();
    await note.waitFor({ state: 'hidden' });
  }
  await button(page, 'Close task details').click();
  console.log('PASS notes after reparenting');
  for (const [width, height] of [
    [375, 812],
    [1366, 820],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    const taskRow = page.locator('.epic-task-row').first();
    const row = await taskRow.boundingBox();
    const visibleBottom = await taskRow.evaluate(node =>
      Math.min(...['.epic-component', '.epics-scroll'].map(selector => node.closest(selector).getBoundingClientRect().bottom)),
    );
    assert.ok(
      row && row.y + row.height <= Math.min(visibleBottom, height) && row.x + row.width <= width,
      'First task fully visible at ' + width,
    );
    if (process.env.CANOPY_CAPTURE) await page.screenshot({ path: 'tmp/components-' + width + '.png' });
  }
  await scan('components');
  // The single card action must work even before the component has a note.
  const notesCard = page.getByRole('article', { name: 'Component: Another component' });
  const notesAction = notesCard.locator('.epic-notes');
  assert.equal(await notesCard.locator('.epic-component-actions button').count(), 1);
  await button(page, 'Call notes Add notes from a call for component Another component').press('Enter');
  await page.getByText('No notes yet').waitFor();
  const noteTitle = page.getByRole('textbox', { name: 'Note title' });
  const closeNote = async () => {
    await button(page, 'Close notes').click();
    await page.locator('.notes-dialog').waitFor({ state: 'hidden' });
  };
  await button(page, 'New note').click();
  await noteTitle.fill('Kickoff');
  await button(page, 'Markdown').click();
  await page.getByLabel('Note Markdown').fill('**Initial** plan');
  await closeNote();
  await button(page, 'Kickoff Initial plan 1 note for component Another component').click();
  assert.equal(await noteTitle.inputValue(), 'Kickoff');
  await button(page, 'New note').click();
  await page.getByRole('textbox', { name: 'Note title' }).and(page.locator('input:placeholder-shown')).waitFor();
  const longTitle = 'Follow-up decisions and outstanding actions for the next meeting';
  await noteTitle.fill(longTitle);
  await page.getByLabel('Note Markdown').fill('## Next steps');
  await closeNote();
  await page.reload();
  await notesAction.getByText('2 notes').waitFor();
  assert.equal(await notesAction.locator('strong').textContent(), longTitle);
  await notesAction.getByText('Next steps').waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  await notesAction.scrollIntoViewIfNeeded();
  assert.ok(await notesAction.evaluate(el => el.scrollWidth <= el.clientWidth), 'Note count fits on mobile');
  await notesAction.click();
  assert.equal(await noteTitle.inputValue(), longTitle);
  await closeNote();
  await page.setViewportSize({ width: 1366, height: 820 });
  await scan('multiple call notes');
  console.log('PASS empty, single and multiple call notes, latest note after reload and mobile access');
  await button(page, 'Open Tasks for component Release').click();
  await page.locator('.component-task-list .epic-task-row').first().waitFor();
  await button(page, 'All components').click();
  await api('projects', { name: 'First use', color: '#326cb2', description: 'Test' });
  await page.reload();
  await page
    .getByRole('button', { name: /^First use/ })
    .first()
    .click();
  await tab(page, 'Board');
  await button(page, 'Create first component').waitFor();
  await page.locator('.add-card').nth(1).click();
  await title(page).fill('Keep my title');
  const column = await page.getByRole('dialog').getByRole('combobox').first().inputValue();
  await page.getByLabel('First component').fill('First milestone');
  await button(page, 'Create component and task').click();
  await button(page, 'Close task details').click();
  await page.reload();
  await button(page, 'Open Keep my title').waitFor();
  const created = (await api()).items;
  const first = created.find((x) => x.title === 'Keep my title');
  assert.equal(first.parentId, created.find((x) => x.title === 'First milestone').id);
  assert.equal(first.statusId, column);
  console.log('PASS first Board task survives reload');
  await scan('board');
  const card = page.locator('[data-task-id="' + first.id + '"]');
  await card.focus();
  const movement = page.waitForResponse((r) => r.url().endsWith('/' + first.id + '/move'));
  for (const key of ['Space', 'ArrowRight', 'Space']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
  }
  assert.ok((await movement).ok());
  assert.notEqual((await api()).items.find((i) => i.id === first.id).statusId, column);
  console.log('PASS keyboard drag');
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/' + first.id + '/move')),
    button(page, 'Undo').last().click(),
  ]);
  await page.locator('.project-heading h1').click();

  const selected = () => page.getByRole('tab', { selected: true }).textContent();
  for (const [key, view] of [
    ['c', 'Components'],
    ['b', 'Board'],
    ['m', 'Mind map'],
    ['g', 'Gantt'],
  ]) {
    await page.keyboard.press(key);
    await page.getByRole('tab', { name: view, selected: true }).waitFor();
  }
  await page
    .locator('h1')
    .first()
    .evaluate((el) => window.getSelection().selectAllChildren(el));
  for (const key of ['Control+c', 'Meta+c', 'Alt+b', 'Shift+m']) {
    await page.keyboard.press(key);
    assert.equal(await selected(), 'Gantt');
  }
  await page.keyboard.press('Control+k');
  await page.getByLabel('Search all tasks and projects').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.keyboard.press('n');
  await title(page).fill('bcgm');
  await button(page, 'Cancel').click();
  assert.equal(await selected(), 'Gantt');
  console.log('PASS shortcuts');
  for (const label of ['default', 'alternate']) {
    await page.mouse.move(0, 0);
    await scan(label + ' Gantt');
    await page.getByRole('switch', { name: 'Dark mode' }).click();
  }
  for (const view of ['Gantt chart', 'Mind map']) {
    if (view === 'Mind map') {
      await tab(page, 'Mind map');
      for (const direction of ['Horizontal', 'Vertical']) {
        await button(page, direction).click();
        await page.locator('.react-flow__node').first().waitFor();
        await page.waitForTimeout(650);
        assert.equal(await button(page, direction).getAttribute('aria-pressed'), 'true');
      }
    }
    await button(page, 'Export ' + view).click();
    const html = await download(() => page.getByRole('menuitem', { name: /Download static HTML/ }).click());
    const offline = await browser.newPage();
    await offline.context().setOffline(true);
    await offline.setContent(html);
    await offline.getByText('Keep my title', { exact: false }).first().waitFor({ timeout: 2500 });
    await offline.close();
    console.log('PASS offline ' + view);
  }
  await tab(page, 'Components');
  const changeStatus = async (id, completed) => {
    const current = await api();
    const item = current.items.find((x) => x.id === id);
    const status = current.statuses.find((s) => s.projectId === item.projectId && s.isCompleted === completed);
    await api('items/' + id + '/move', {
      expectedRevision: current.projects.find((p) => p.id === item.projectId).revision,
      parentId: item.parentId,
      statusId: status.id,
      beforeId: null,
    });
  };
  for (const completeRoot of [true, false]) {
    await changeStatus(first.parentId, completeRoot);
    await changeStatus(first.id, !completeRoot);
    await page.reload();
    await page.getByText('1 of 2 items complete (including components)').waitFor();
    await page
      .locator('.epics-summary')
      .getByText((completeRoot ? '0' : '1') + '/1 tasks complete')
      .waitFor();
  }
  await changeStatus(first.id, false);
  await page.reload();
  console.log('PASS independent component and task progress');
  await button(page, 'Import plan').click();
  await page.getByLabel('Plan source name').fill('review.md');
  await page.getByLabel('Plan contents').fill(`| ID | Task | Acceptance | Verification method |
|---|---|---|---|
| T1 | First | Works | Exercise it |
| T2 | Second | Works | |`);
  await button(page, 'Preview backlog').click();
  for (const [key, method] of [
    ['T1', 'Exercise it'],
    ['T2', ''],
  ]) {
    const row = page.locator('.plan-import-preview summary').filter({ hasText: key + ':' });
    await row.click();
    assert.equal(await page.getByLabel('Verification for ' + key).inputValue(), method);
  }
  await button(page, 'Import reviewed plan').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  for (const [key, method] of [
    ['T1', 'Exercise it'],
    ['T2', ''],
  ]) {
    const entry = (await api()).planImports.find((i) => i.key === key);
    const [criteria] = (await api('factory/tasks/' + entry.itemId + '/criteria')).criteria;
    assert.equal(criteria.verificationMethod, method);
    assert.equal(criteria.needsClarification, !method);
  }
  console.log('PASS mixed verification methods');
  await withWorkspaceClient(url, async (call) => {
    await tab(page, 'Board');
    await button(page, 'Open Keep my title').click();
    await title(page).waitFor();
    const expectedRevision = (await api()).projects.find((x) => x.id === first.projectId).revision;
    const releaseTitle = await holdSave(page, first.id, 'Local title');
    await call('set_task_spec', {
      taskId: first.id,
      expectedRevision,
      mode: 'replace',
      markdown: '- [x] Parent\n  - [ ] Nested task\n\n| Name | Result |\n|---|---|\n| Example | Verified |',
    });
    releaseTitle();
    await page.getByText('Review conflicting edits').waitFor();
    await button(page, 'Use my edits').click();
    await page.getByText('All changes saved').waitFor();
    await page.locator('.spec-editor table').waitFor();
    await page.locator('.spec-editor li li').first().waitFor();
    await page.locator('.spec-editor').press('Control+End');
    await page.keyboard.type(' Edited');
    await page.getByText('All changes saved').waitFor();
    await button(page, 'Close task details').click();
    const result = await call('get_task', { taskId: first.id, includeDocument: true });
    assert.ok(
      result.markdown.includes('Nested task') &&
        result.markdown.includes('Edited') &&
        result.markdown.includes('Verified'),
    );
    assert.equal((await api()).items.find((i) => i.id === first.id).title, 'Local title');
    console.log('PASS disjoint MCP edit and Tiptap round trip');
  });
  await tab(page, 'Components');
  await button(page, 'Mark Local title as done').click();
  await button(page, 'Mark as done').click();
  await page.getByRole('img', { name: /Local title:/ }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Local title');
  await page.mouse.move(0, 0);
  await scan('completed task');
  console.log('PASS keyboard focus after completion');
  await verifyWorkspaceSync(page, url);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

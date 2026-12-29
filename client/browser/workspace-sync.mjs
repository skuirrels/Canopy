import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { withWorkspaceClient } from '../../mcp/tests/browser-client.mjs';

export async function verifyWorkspaceSync(page, url) {
  page.setDefaultTimeout(9000);
  const button = name => page.getByRole('button', { name, exact: true });
  const view = name => page.getByRole('tab', { name, exact: true }).click();
  const wake = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const text = value => page.getByText(value, { exact: true }).first();
  await withWorkspaceClient(url, async call => {
    const { groups: [created] } = await call('create_batch', { groups: [{
      newProject: { name: 'External updates', color: '#315c42' },
      tasks: [{ key: 'root', title: 'Launch' }, { key: 'child', title: 'First draft', parentKey: 'root' }],
    }] });
    const { projectId, taskIds } = created;
    let expectedRevision = created.revision;
    const write = async (tool, args) => {
      const saved = await call(tool, { ...args, expectedRevision });
      expectedRevision = saved.revision;
      return saved;
    };
    // No focus event or navigation. The project must appear on the regular poll.
    await page.getByRole('navigation', { name: 'Projects' }).getByText('External updates').click();
    for (const name of ['Components', 'Board', 'Mind map', 'Gantt']) {
      await view(name);
      const title = 'Changed on ' + name;
      await write('update_task', { taskId: taskIds.child, title });
      await wake();
      await page.getByRole('tabpanel').getByText(title, { exact: true }).first().waitFor();
    }
    console.log('PASS external project and task updates in Components, Board, map and Gantt');

    await button('Project settings').click();
    await page.getByRole('menuitem', { name: 'Edit project' }).click();
    const name = page.getByLabel('Project name', { exact: true });
    await name.fill('Local project name');
    await write('update_project', { projectId, description: 'Remote context' });
    await wake();
    await button('Review my edits').waitFor();
    assert.equal(await name.inputValue(), 'Local project name');
    assert.ok(await button('Save changes').isDisabled());
    await button('Review my edits').click();
    await button('Save changes').click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    const { project } = await call('get_project', { projectId });
    assert.equal(project.name, 'Local project name');
    assert.equal(project.description, 'Remote context');
    expectedRevision = project.revision;

    await view('Components');
    const { note } = await write('create_note', { taskId: taskIds.root, title: 'Original call', markdown: 'Discussion' });
    await wake();
    await text('Original call').click();
    const heading = page.getByRole('textbox', { name: 'Note title' });
    await page.route('**/api/notes/' + note.id, route => route.abort(), { times: 1 });
    await heading.fill('Local call');
    await page.locator('.save-indicator.error').waitFor();
    await write('update_note', { noteId: note.id, title: 'Remote call' });
    await wake();
    await text('Review conflicting edits').waitFor();
    assert.equal(await heading.inputValue(), 'Local call');
    assert.equal((await call('get_note', { noteId: note.id })).note.title, 'Remote call');
    await button('Use current version').click();
    await button('Close notes').click();
    await text('Remote call').waitFor();
    console.log('PASS remote note and project changes preserve local edits until explicit review');

    await button('Changed on Gantt').click();
    const editor = page.getByRole('textbox', { name: 'Task title' });
    await page.route('**/api/workspace', route => route.abort());
    await wake();
    await text('API · Reconnecting').waitFor({ state: 'attached' });
    assert.equal(await editor.inputValue(), 'Changed on Gantt');
    await write('update_task', { taskId: taskIds.child, title: 'Back online' });
    await page.unroute('**/api/workspace');
    await wake();
    await page.locator('textarea.task-title-input').filter({ visible: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('textarea.task-title-input')?.value === 'Back online');
    await page.route('**/api/items/' + taskIds.child, route => route.abort(), { times: 1 });
    await editor.fill('Recover this title');
    await text('Save failed').waitFor();
    await write('delete_task', { taskId: taskIds.child });
    await wake();
    await editor.waitFor({ state: 'detached' });
    const downloaded = page.waitForEvent('download');
    await button('Download draft').click();
    const recovered = JSON.parse(await readFile(await (await downloaded).path(), 'utf8'));
    assert.equal(recovered.title, 'Recover this title');
    await button('Back online').waitFor({ state: 'detached' });
    console.log('PASS offline recovery keeps editors mounted and syncs external changes and deletions');
  });
}

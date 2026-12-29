import assert from 'node:assert/strict';

export async function verifyPlanning({ base, call, check, workspace, fixtureName, pid, rev, taskId }) {
  const read = async tag => fetch(base + '/api/workspace', { headers: tag ? { 'If-None-Match': tag } : {} });
  const response = await read();
  const tag = response.headers.get('etag');
  const original = (await response.json()).projects.find(p => p.id === pid);
  check(tag && (await read(tag)).status === 304, 'An unchanged workspace revalidates without a payload');
  check(!(await call('check_connection')).readOnly, 'Connection reports read/write capability');
  const renamed = await call('update_project', { projectId: pid, expectedRevision: rev, name: fixtureName + ' revised' });
  check(renamed.project.description === original.description && renamed.project.color === original.color &&
    renamed.project.name === fixtureName + ' revised' && (await read(tag)).status === 200, 'Rename preserves metadata and invalidates open clients');
  const stale = await call('update_project', { projectId: pid, expectedRevision: rev, description: 'Stale edit' }, true);
  check(stale.error.code === 'revision_conflict', 'Stale project edit refused');
  rev = renamed.revision;
  const newProject = { name: fixtureName + ' batch', color: original.color };
  const tasks = [{ key: 'root', title: 'First' }, { key: 'other', title: 'Other' },
    { key: 'a', parentKey: 'root', title: 'Draft' }, { key: 'b', parentKey: 'other', title: 'Draft' }];
  const existing = { projectId: pid, expectedRevision: rev, tasks: [{ key: 'x', parentId: taskId, title: 'Child' }] };
  const before = await workspace();
  try {
    await call('create_batch', { groups: [{ newProject, tasks }, existing, {
      newProject: { ...newProject, name: newProject.name + ' invalid' }, tasks: [{ key: 'bad', title: 'Cycle', parentKey: 'bad' }],
    }] }, true);
    await call('create_batch', { groups: [{ newProject, tasks }, { ...existing, expectedRevision: rev - 1 }] }, true);
    assert.deepEqual(await workspace(), before);
    check(true, 'Invalid parent and stale final group each roll back all projects and tasks');
    const { groups } = await call('create_batch', { groups: [{ newProject, tasks }, existing] });
    const [added, changed] = groups;
    const result = await call('get_task', { taskId: added.taskIds.a });
    check(result.task.parentId === added.taskIds.root && (await call('get_task', { taskId: changed.taskIds.x })).task.parentId === taskId,
      'One atomic batch creates a new hierarchy and extends an existing project');
    rev = changed.revision;
    const after = await workspace();
    await call('create_batch', { groups: [{ newProject, tasks }] }, true);
    assert.deepEqual(await workspace(), after);
    check(true, 'Replaying the new project is refused');
    const lookup = await call('resolve_name', { kind: 'task', name: ' dRaFt ', projectId: added.projectId, limit: 1 });
    check(lookup.resolution === 'ambiguous' && lookup.requiresClarification && lookup.total === 2 && lookup.items[0].parentTitle,
      'Duplicate task names require clarification even with a single paged result');
    const found = await call('resolve_name', { kind: 'project', name: newProject.name });
    check(found.resolution === 'unique' && found.items[0].id === added.projectId, 'Exact project lookup supplies the stored ID');
    const note = await call('create_note', { taskId, expectedRevision: rev, title: 'Call', markdown: '**Action**', heldOn: '2026-10-26' });
    const updated = await call('update_note', { noteId: note.note.id, expectedRevision: note.revision, title: 'Follow-up' });
    const notes = await call('list_notes', { taskId });
    const saved = await call('get_note', { noteId: note.note.id });
    check(notes.items[0].title === 'Follow-up' && saved.note.markdown === '**Action**' && saved.note.heldOn === note.note.heldOn,
      'Call note discovery and partial edits preserve Markdown and date');
    await call('delete_note', { noteId: saved.note.id, expectedRevision: note.revision }, true);
    await call('update_note', { noteId: saved.note.id, expectedRevision: note.revision, title: 'Stale' }, true);
    const removed = await call('delete_note', { noteId: saved.note.id, expectedRevision: updated.revision });
    check((await call('list_notes', { taskId })).total === 0, 'Stale note writes refused and explicit deletion succeeds');
    return removed.revision;
  } finally {
    const project = (await workspace()).projects.find(p => p.name === newProject.name);
    if (project) assert.ok((await fetch(base + '/api/projects/' + project.id + '?expectedRevision=' + project.revision, { method: 'DELETE' })).ok);
  }
}

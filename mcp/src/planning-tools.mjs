import * as z from 'zod/v4';
import { paginate, PlannerError } from './planner.mjs';

const name = z.string().trim().min(1).max(200);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const normal = value => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const write = { write: true };
const invalid = message => { throw new PlannerError(message, 400); };

export function registerPlanningTools({ tool, planner, config, id, revision, page }) {
  tool('check_connection', 'Check access to the configured Canopy workspace and whether this MCP process permits writes.', {}, async () => {
    const state = await planner.request();
    return { connected: true, readOnly: config.readOnly, projectCount: state.projects.length };
  });

  tool('resolve_name', 'Find all exact name matches before editing. Tasks require projectId. Ask for clarification if ambiguous. Never guess an ID.', {
    kind: z.enum(['project', 'task', 'assignee']), name, projectId: id.optional(), ...page,
  }, async ({ kind, name, projectId, offset, limit }) => {
    if ((kind === 'task') !== !!projectId) invalid('Provide projectId only for task lookups.');
    const s = await planner.request();
    if (projectId) planner.project(s, projectId);
    const entries = kind === 'project' ? s.projects : kind === 'assignee' ? s.people : s.items.filter(i => i.projectId === projectId);
    const matches = entries.filter(entry => normal(entry.title ?? entry.name) === normal(name)).map(entry => {
      if (kind !== 'task') return entry;
      const parent = s.items.find(p => p.id === entry.parentId);
      return { id: entry.id, title: entry.title, parentId: entry.parentId, parentTitle: parent?.title ?? null, statusId: entry.statusId };
    });
    return {
      resolution: matches.length === 1 ? 'unique' : matches.length ? 'ambiguous' : 'not_found',
      requiresClarification: matches.length !== 1, ...paginate(matches, offset, limit),
    };
  });

  tool('update_project', 'Rename a project or edit description and colour. Omitted fields are preserved.', {
    projectId: id, expectedRevision: revision, name: name.optional(), description: z.string().optional(), color: color.optional(),
  }, async ({ projectId, expectedRevision, ...changes }) => {
    if (!Object.keys(changes).length) invalid('Supply at least one project field.');
    const { name, description, color } = planner.project(await planner.request(), projectId, expectedRevision);
    const saved = await planner.request(`projects/${projectId}`, 'PATCH', { expectedRevision, name, description, color, ...changes });
    const project = planner.project(saved, projectId);
    return { project, revision: project.revision };
  }, write);

  const task = z.strictObject({
    key: z.string().trim().min(1).max(100), title: name,
    parentKey: z.string().trim().min(1).max(100).optional(), parentId: id.optional(), statusId: id.optional(),
  });
  tool('create_batch', 'Atomically create projects and tasks. Each group needs newProject or projectId plus expectedRevision. Supply parents before children using parentKey or use an existing parentId. Omit statusId for workflow defaults. Maximum 500 tasks total. On interruption read back before retrying.', {
    groups: z.array(z.strictObject({
      newProject: z.strictObject({ name, description: z.string().default(''), color }).optional(),
      projectId: id.optional(), expectedRevision: revision.optional(), tasks: z.array(task).max(500),
    })).min(1).max(50),
  }, async ({ groups }) => {
    const created = await planner.send('projects/batch', 'POST', { groups });
    if (!Array.isArray(created) || created.length !== groups.length || created.some(g => !g.projectId || !g.taskIds || !Number.isSafeInteger(g.revision)))
      throw new Error('Could not confirm the batch result. Inspect projects and tasks before retrying.');
    return { groups: created };
  }, write);

  registerNotes({ tool, planner, id, revision, page });
}

function registerNotes({ tool, planner, id, revision, page }) {
  const fields = { title: z.string().max(200).optional(), heldOn: z.iso.date().nullable().optional(), markdown: z.string().optional() };
  function getNote(state, noteId) {
    const note = state.notes?.find(n => n.id === noteId);
    if (!note) throw new PlannerError('Note not found.', 404);
    return note;
  }
  function read(state, noteId) {
    const note = getNote(state, noteId);
    return { note, revision: planner.project(state, note.projectId).revision };
  }
  tool('list_notes', 'List call notes for a component or task, newest call first. Use get_note for Markdown.', {
    taskId: id, ...page,
  }, async ({ taskId, offset, limit }) => {
    const s = await planner.request();
    const task = planner.task(s, taskId);
    const notes = s.notes.filter(n => n.itemId === taskId)
      .sort((a, b) => (b.heldOn ?? '').localeCompare(a.heldOn ?? '') || b.createdAt.localeCompare(a.createdAt))
      .map(({ markdown, ...summary }) => summary);
    return { ...paginate(notes, offset, limit), revision: planner.project(s, task.projectId).revision };
  });
  tool('get_note', 'Read a call note including its Markdown and project revision.', { noteId: id },
    async ({ noteId }) => read(await planner.request(), noteId));
  tool('create_note', 'Add a call note to a component or task. Supply title or Markdown. heldOn is an optional ISO call date.', {
    taskId: id, expectedRevision: revision, ...fields,
  }, async ({ taskId, expectedRevision, ...values }) => {
    if (!values.title?.trim() && !values.markdown?.trim()) invalid('Supply a title or note content.');
    const before = await planner.request();
    planner.task(before, taskId, expectedRevision);
    const ids = new Set(before.notes.map(n => n.id));
    const saved = await planner.request(`items/${taskId}/notes`, 'POST', { expectedRevision, ...values });
    const added = saved.notes.filter(n => n.itemId === taskId && !ids.has(n.id));
    if (added.length !== 1) throw new Error('Could not identify the new note. List notes before retrying.');
    return read(saved, added[0].id);
  }, write);
  tool('update_note', 'Change supplied fields only. Markdown replaces the whole note body. Set heldOn to null to clear the date.', {
    noteId: id, expectedRevision: revision, ...fields,
  }, async ({ noteId, expectedRevision, ...changes }) => {
    if (!Object.keys(changes).length) invalid('Supply at least one note field.');
    const s = await planner.request();
    const { projectId, title, heldOn, markdown } = getNote(s, noteId);
    planner.project(s, projectId, expectedRevision);
    return read(await planner.request(`notes/${noteId}`, 'PATCH', { expectedRevision, title, heldOn, markdown, ...changes }), noteId);
  }, { write: true, destructive: true });
  tool('delete_note', 'Permanently remove a single call note only when explicitly requested.', {
    noteId: id, expectedRevision: revision,
  }, async ({ noteId, expectedRevision }) => {
    const before = await planner.request();
    const { projectId } = getNote(before, noteId);
    planner.project(before, projectId, expectedRevision);
    const saved = await planner.request(`notes/${noteId}?expectedRevision=${expectedRevision}`, 'DELETE');
    return { deletedNoteId: noteId, revision: planner.project(saved, projectId).revision };
  }, { write: true, destructive: true });
}

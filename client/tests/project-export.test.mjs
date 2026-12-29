import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectSnapshot } from '../src/lib/project-export.ts';
test('project downloads include co-owners, notes and import provenance without other projects or local paths', () => {
  const rows = [
    { projectId: 'a', source: '/private/plan.md' },
    { projectId: 'b', source: 'foreign' },
  ];
  const result = projectSnapshot(
    {
      items: [
        { projectId: 'a', assigneeIds: ['one', 'shared'] },
        { projectId: 'b', assigneeIds: ['shared', 'two'] },
      ],
      people: ['one', 'shared', 'two', 'none'].map((id) => ({ id })),
      dependencies: [],
      statuses: [],
      notes: rows.map(({ projectId }) => ({ projectId })),
      planImports: rows,
      specFiles: [{ projectId: 'a', path: '/private/file' }],
    },
    { id: 'a' },
  );
  assert.deepEqual(
    result.people.map((x) => x.id),
    ['one', 'shared'],
  );
  assert.deepEqual(result.notes, [{ projectId: 'a' }]);
  assert.deepEqual(result.planImports, [{ projectId: 'a', source: 'plan.md' }]);
  assert.doesNotMatch(JSON.stringify(result), /private|foreign/);
});

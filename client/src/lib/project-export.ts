import { assignedIds } from './types.ts';
import type { Project, Workspace } from './types.ts';

// Portable planning data only. File links contain local absolute paths.
export function projectSnapshot(data: Workspace, project: Project) {
  const belongs = (row: { projectId: string }) => row.projectId === project.id;
  const items = data.items.filter(belongs);
  const people = new Set(items.flatMap(assignedIds));
  return {
    format: 'canopy-project-v2',
    exportedAt: new Date().toISOString(),
    project,
    items,
    statuses: data.statuses.filter(belongs),
    dependencies: data.dependencies.filter(belongs),
    people: data.people.filter((p) => people.has(p.id)),
    notes: data.notes?.filter(belongs) ?? [],
    planImports: data.planImports?.filter(belongs).map(({ source, ...entry }) => ({
      ...entry,
      source: source.split(/[\\/]/).at(-1),
    })),
    exclusions: ['Local file links', 'Factory configuration and history', 'Unassigned workspace contacts'],
  };
}

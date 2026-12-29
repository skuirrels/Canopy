import { useState } from 'react';
import type { Project, Workspace } from '../lib/types';
import { useWorkspace } from '../lib/workspace';

// The revision the user reviewed must also match when the queued delete runs.
export function useDeleteConfirmation(projectId: string | null) {
 const { data } = useWorkspace();
 const [reviewed, setReviewed] = useState<Project>();
 const matches = (state: Workspace) => !!reviewed && reviewed.id === projectId &&
   state.projects.find(p => p.id === reviewed.id)?.revision === reviewed.revision;
 return {
   open: !!reviewed,
   setOpen: (open: boolean) => setReviewed(open ? data.projects.find(p => p.id === projectId) : undefined),
   matches,
   blockedReason: reviewed && !matches(data) ? 'This project changed. Close this dialog and review the latest version before deleting.' : null,
 };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { useWorkspace } from '../lib/workspace';
import type { Workspace } from '../lib/types';
import { toast } from 'sonner';

const serial = JSON.stringify;
type Status = 'saved' | 'saving' | 'unsaved' | 'error';
type Draft<T> = { baseline: T; value: T; conflict: boolean };
function read<T extends object>(key: string, remote: T, restore?: (initial: T, stored: T) => T): Draft<T> {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const stored = JSON.parse(raw);
      const value = stored.value ?? (restore ? restore(remote, stored) : { ...remote, ...stored });
      if (serial(value) !== serial(remote))
        return {
          value,
          baseline: stored.baseline ?? remote,
          conflict: !!stored.conflict || serial(stored.baseline) !== serial(remote),
        };
    }
  } catch {
    /* An unreadable draft cannot safely replace server data. */
  }
  return { value: remote, baseline: remote, conflict: false };
}

// Each mounted editor owns only its own pending write. An old tab must never
// clear a newer draft, even when its own request eventually succeeds.
export function useDraft<T extends object>(
  key: string,
  remote: T,
  path: string,
  projectId: string,
  select: (state: Workspace) => T | undefined,
  restore?: (initial: T, stored: T) => T,
) {
  const { mutate, data, watchSnapshot } = useWorkspace();
  const [initial] = useState(() => read(key, remote, restore));
  const [draft, setDraft] = useState(initial.value);
  const [saveState, setSaveState] = useState<Status>('saved');
  const [conflict, setConflict] = useState(initial.conflict);
  const blocked = useRef(initial.conflict);
  const latest = useRef(draft);
  latest.current = draft;
  const baseline = useRef(initial.baseline);
  const owned = useRef<string | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const selector = useRef(select);
  selector.current = select;
  const remember = useCallback(
    (clean: boolean) => {
      try {
        if (clean) {
          if (owned.current && localStorage.getItem(key) === owned.current) localStorage.removeItem(key);
          owned.current = null;
        } else {
          owned.current = serial({ value: latest.current, baseline: baseline.current, conflict: blocked.current });
          localStorage.setItem(key, owned.current);
        }
      } catch {
        toast.error('Browser storage unavailable. Keep this editor open until saved.');
      }
    },
    [key],
  );
  const block = useCallback(() => {
    blocked.current = true;
    setConflict(true);
    setSaveState('error');
    remember(false);
  }, [remember]);
  // A removed task or note will unmount the editor. Keep a usable copy even
  // when the original ID can no longer be opened to resolve a conflict.
  useEffect(() => watchSnapshot((next) => {
    if (serial(latest.current) === serial(baseline.current) || selector.current(next)) return;
    blocked.current = true;
    remember(false);
    const copy = JSON.stringify(latest.current, null, 2);
    toast.error('This item was removed. Recover your unsaved edits.', {
      duration: Infinity,
      action: {
        label: 'Download draft',
        onClick: () => {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob([copy], { type: 'application/json' }));
          link.download = 'canopy-draft.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        },
      },
    });
  }), [watchSnapshot, remember]);
  const save = useCallback(
    async function flush(): Promise<void> {
      if (blocked.current) throw new Error('Resolve conflicting edits first.');
      if (inFlight.current) {
        await inFlight.current;
        return flush();
      }
      const value = latest.current;
      if (serial(value) === serial(baseline.current)) {
        remember(true);
        setSaveState('saved');
        return;
      }
      const base = serial(baseline.current);
      setSaveState('saving');
      const operation = mutate(
        path,
        'PATCH',
        value,
        projectId,
        (state) => serial(selector.current(state)) === base,
      )
        .then((state) => {
          baseline.current = selector.current(state) ?? value;
          if (serial(latest.current) === serial(value)) {
            latest.current = baseline.current;
            setDraft(baseline.current);
          }
          const clean = serial(latest.current) === serial(baseline.current);
          remember(clean);
          setSaveState(clean ? 'saved' : 'unsaved');
        })
        .catch((error) => {
          if (error instanceof ApiError && error.status === 409) block();
          else {
            const clean = serial(latest.current) === serial(baseline.current);
            remember(clean);
            setSaveState(clean ? 'saved' : 'error');
          }
          throw error;
        })
        .finally(() => {
          inFlight.current = null;
        });
      inFlight.current = operation;
      await operation;
      if (serial(latest.current) !== serial(baseline.current)) await flush();
    },
    [path, projectId, mutate, remember, block],
  );
  const snapshot = serial(remote);
  useEffect(() => {
    if (inFlight.current || blocked.current || snapshot === serial(baseline.current)) return;
    if (serial(latest.current) !== serial(baseline.current) && serial(latest.current) !== snapshot) {
      block();
      return;
    }
    baseline.current = remote;
    latest.current = remote;
    setDraft(remote);
  }, [snapshot, block]);
  useEffect(() => {
    if (blocked.current) {
      remember(false);
      setSaveState('error');
      return;
    }
    const clean = !inFlight.current && serial(draft) === serial(baseline.current);
    remember(clean);
    if (clean) {
      setSaveState('saved');
      return;
    }
    setSaveState('unsaved');
    const timer = setTimeout(() => void save().catch(() => {}), 700);
    return () => clearTimeout(timer);
  }, [draft, remember, save, conflict]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (inFlight.current || serial(latest.current) !== serial(baseline.current)) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  function resolve(useMine: boolean) {
    const next = { ...remote };
    if (useMine)
      for (const k of Object.keys(draft) as (keyof T)[]) {
        if (serial(draft[k]) !== serial(baseline.current[k])) next[k] = draft[k];
      }
    baseline.current = remote;
    latest.current = next;
    blocked.current = false;
    setConflict(false);
    setDraft(next);
    remember(!useMine);
    if (useMine) void save().catch(() => {});
  }
  function display(field: keyof T, value: unknown) {
    if (value === null || value === '') return 'Empty';
    if (field === 'statusId') return data.statuses.find((s) => s.id === value)?.name ?? String(value);
    if (field === 'assigneeIds' && Array.isArray(value))
      return value.map((id) => data.people.find((p) => p.id === id)?.name ?? id).join(', ') || 'Unassigned';
    if (field === 'dependencyIds' && Array.isArray(value))
      return value.map((id) => data.items.find((i) => i.id === id)?.title ?? id).join(', ') || 'None';
    if (field === 'specJson' && typeof value === 'string') {
      try {
        return JSON.stringify(JSON.parse(value), null, 2);
      } catch {
        return value;
      }
    }
    return typeof value === 'string' ? value : serial(value);
  }
  const conflictPanel = conflict && (
    <section role="alert" className="draft-conflict">
      <strong>Review conflicting edits</strong>
      <p>
        Another edit or a recovered draft needs your decision. Closing keeps your draft without saving over the
        current version.
      </p>
      {(Object.keys(draft) as (keyof T)[])
        .filter((k) => serial(remote[k]) !== serial(draft[k]))
        .map((k) => (
          <details key={String(k)} open>
            <summary>{String(k)}</summary>
            <div>
              Current <pre>{display(k, remote[k])}</pre>Draft <pre>{display(k, draft[k])}</pre>
            </div>
          </details>
        ))}
      <button className="text-button" onClick={() => resolve(false)}>
        Use current version
      </button>
      <button className="text-button" onClick={() => resolve(true)}>
        Use my edits
      </button>
    </section>
  );
  return { draft, setDraft, latest, save, saveState, conflictPanel, conflict, inFlight, blocked };
}

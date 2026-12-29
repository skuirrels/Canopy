import { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { ApiError, readWorkspace, request } from './api';
import { emptyWorkspace } from './types';
import type { Workspace } from './types';

type SnapshotListener = (next: Workspace) => void;
type PlannerContext = {
 watchSnapshot: (listener: SnapshotListener) => () => void;
 connection: 'Connecting' | 'Connected' | 'Reconnecting'; data: Workspace; loading: boolean; error: string | null; pending: number;
 refresh: () => Promise<void>;
 mutate: (path: string, method: string, body?: unknown, projectId?: string, matches?: (workspace:Workspace)=>boolean) => Promise<Workspace>;
};
const Context = createContext<PlannerContext | null>(null);
export function WorkspaceProvider({ children }: { children: ReactNode }) {
 const [data, setData] = useState(emptyWorkspace); const latest = useRef(data);
 const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null); const [pending, setPending] = useState(0);
 const queue = useRef<Promise<unknown>>(Promise.resolve());
 const listeners = useRef(new Set<SnapshotListener>());
 const watchSnapshot = useCallback((listener: SnapshotListener) => {
   listeners.current.add(listener);
   return () => { listeners.current.delete(listener); };
 }, []);
 const apply = useCallback((next: Workspace) => {
   for (const notify of listeners.current) notify(next);
   latest.current = next;
   setData(next);
 }, []);
 const [connection, setConnection] = useState<PlannerContext['connection']>('Connecting');
 const tag = useRef<string | null>(null);
 const reading = useRef<AbortController | null>(null);
 const writes = useRef(0);
 const cancelRead = useCallback(() => {
   reading.current?.abort();
   reading.current = null;
 }, []);
 const sync = useCallback(async (background: boolean) => {
   if (background && (document.hidden || writes.current || reading.current)) return;
   cancelRead();
   const reader = new AbortController();
   reading.current = reader;
   const timeout = window.setTimeout(() => reader.abort(), 15000);
   try {
     const snapshot = await readWorkspace(background ? tag.current : null, reader.signal);
     if (reading.current !== reader) return;
     if (snapshot) {
       tag.current = snapshot.tag;
       // Local writes return a full snapshot too. Avoid resetting views for an identical echo.
       if (JSON.stringify(snapshot.data) !== JSON.stringify(latest.current)) apply(snapshot.data);
     }
     setError(null);
     setConnection('Connected');
   } catch (e) {
     if (reading.current !== reader) return;
     setConnection('Reconnecting');
     // Only the first load may replace the whole page with an error.
     if (latest.current === emptyWorkspace) setError((e as Error).message);
   } finally {
     window.clearTimeout(timeout);
     if (reading.current === reader) {
       reading.current = null;
       setLoading(false);
     }
   }
 }, [apply, cancelRead]);
 const refresh = useCallback(() => sync(false), [sync]);
 useEffect(() => {
   void refresh();
   const poll = () => void sync(true);
   const timer = window.setInterval(poll, 3000);
   window.addEventListener('focus', poll);
   window.addEventListener('online', poll);
   document.addEventListener('visibilitychange', poll);
   return () => {
     cancelRead();
     window.clearInterval(timer);
     window.removeEventListener('focus', poll);
     window.removeEventListener('online', poll);
     document.removeEventListener('visibilitychange', poll);
   };
 }, [refresh, sync, cancelRead]);
 const mutate = useCallback((path: string, method: string, body?: unknown, projectId?: string, matches?: (workspace:Workspace)=>boolean): Promise<Workspace> => {
   writes.current++;
   cancelRead();
   setPending(n => n + 1);
   const operation = queue.current.catch(() => undefined).then(async () => {
     cancelRead();
     try {
       let url = path; let payload = body;
       if (projectId) {
         const project = latest.current.projects.find(p => p.id === projectId);
         if (!project) throw new Error('Project no longer exists.');
         if (method === 'DELETE') url += `${path.includes('?') ? '&' : '?'}expectedRevision=${project.revision}`;
         else payload = { ...(body as object), expectedRevision: project.revision };
       }
       if (matches && !matches(latest.current)) throw new ApiError('The saved version changed. Review your edits.',409);
       const next = await request(url, method, payload);
       cancelRead();
       apply(next);
       return next;
     } catch (e) {
       toast.error((e as Error).message, { duration: 8000 });
       if (e instanceof ApiError && e.status === 409) await refresh();
       throw e;
     }
   }).finally(() => { writes.current--; setPending(n => n - 1); });
   queue.current = operation; return operation;
 }, [apply, refresh, cancelRead]);
 return <Context.Provider value={{ watchSnapshot, connection, data, loading, error, pending, refresh, mutate }}>{children}</Context.Provider>;
}
export function useWorkspace() { const context = useContext(Context); if (!context) throw new Error('WorkspaceProvider is required.'); return context; }

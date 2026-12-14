// Case workspace state: the case data, the append-only event log (base events from the case
// file plus events recorded in this browser), the signed-in demo user, and the pipeline result
// recomputed from the events. Every review action is an event; nothing edits a value in place.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { CaseData, CaseResult } from '../engine/pipeline';
import { runCase } from '../engine/pipeline';
import type { ReviewEvent, ReviewEventType, User } from '../engine/types';
import { DEMO_USERS, can, makeEvent } from '../engine/review/events';
import { recordedOnEarlierCopy, sealEvents, verifyStoredChain, type StoredChainCheck } from '../engine/output/audit';
import { clearEvents, getCase, getFile, loadEvents, saveEvents } from './store';
import { ensurePlatform } from './platform';

export type CaseRef = { kind: 'reference'; slug: string } | { kind: 'local'; caseId: string };

const USER_KEY = 'veriipo.user';

export function useCurrentUser(): [User, (id: string) => void] {
  const [id, setId] = useState<string>(() => localStorage.getItem(USER_KEY) ?? 'u-priya');
  const user = DEMO_USERS.find((u) => u.id === id) ?? DEMO_USERS[0];
  const set = useCallback((v: string) => {
    localStorage.setItem(USER_KEY, v);
    setId(v);
  }, []);
  return [user, set];
}

export interface Workspace {
  ref: CaseRef;
  data: CaseData;
  events: ReviewEvent[];
  localEvents: ReviewEvent[];
  result: CaseResult;
  /** latest result (ignores the version being viewed) */
  latest: CaseResult;
  user: User;
  asOfVersion: number | null;
  setAsOfVersion: (v: number | null) => void;
  readOnly: boolean;
  /** the stored hash chain of the event log, checked whenever the log changes (null while it is being checked) */
  chain: StoredChainCheck | null;
  /** an event no longer matches the hash stored when it was recorded: nothing more is recorded on the case */
  logBroken: boolean;
  /**
   * events this browser recorded on an earlier copy of the published reference case (it has been
   * rebuilt since): set aside, not applied, and nothing new is recorded until they are cleared
   */
  earlier: ReviewEvent[];
  can: (t: ReviewEventType) => boolean;
  record: (type: ReviewEventType, fields: Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>>) => Promise<ReviewEvent | null>;
  /** several events recorded together, in the order given (all of them or none): accepting a set of AI readings with one reason */
  recordMany: (items: { type: ReviewEventType; fields: Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>> }[]) => Promise<ReviewEvent[] | null>;
  reset: () => Promise<void>;
  fileUrl: (docId: string) => Promise<string | null>;
  openSource: (docId: string, page: number | null, opts?: { bbox?: [number, number, number, number] | null; excerpt?: string; locator?: string; rawText?: string }) => void;
  viewer: ViewerTarget | null;
  closeViewer: () => void;
}

export interface ViewerTarget {
  docId: string;
  page: number | null;
  bbox?: [number, number, number, number] | null;
  excerpt?: string;
  locator?: string;
  rawText?: string;
}

const Ctx = createContext<Workspace | null>(null);
export const WorkspaceProvider = Ctx.Provider;
export function useWs(): Workspace {
  const w = useContext(Ctx);
  if (!w) throw new Error('No workspace');
  return w;
}

export function useWorkspaceState(ref: CaseRef, user: User): { ws: Workspace | null; error: string | null; loading: boolean } {
  const [data, setData] = useState<CaseData | null>(null);
  const [localEvents, setLocalEvents] = useState<ReviewEvent[]>([]);
  const [earlier, setEarlier] = useState<ReviewEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [asOfVersion, setAsOfVersion] = useState<number | null>(null);
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);
  const key = ref.kind === 'reference' ? ref.slug : ref.caseId;

  useEffect(() => {
    let alive = true;
    ensurePlatform();
    setData(null);
    setError(null);
    setAsOfVersion(null);
    (async () => {
      try {
        let d: CaseData | null;
        if (ref.kind === 'reference') {
          const res = await fetch(`/cases/${ref.slug}/case.json`);
          if (!res.ok) throw new Error(`Could not load the case file (${res.status})`);
          d = (await res.json()) as CaseData;
        } else {
          d = await getCase(ref.caseId);
          if (!d) throw new Error('This case is not stored in this browser');
        }
        const ev = await loadEvents(d.caseId);
        // Actions recorded here on an earlier copy of the published case no longer fit its log (the
        // case was rebuilt): they are set aside, neither applied nor reported as an edit. A case
        // created in this browser keeps its own events with it, so there a mismatch is an edit.
        const stale = ref.kind === 'reference' && (await recordedOnEarlierCopy(d.events, ev));
        if (alive) {
          setData(d);
          setLocalEvents(stale ? [] : ev);
          setEarlier(stale ? ev : []);
        }
      } catch (e) {
        if (alive) setError(String((e as Error).message ?? e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const events = useMemo(() => (data ? [...data.events, ...localEvents] : []), [data, localEvents]);

  // The log is checked against its stored hashes every time it changes, not only on the audit
  // screen: a case whose log was edited in storage must not be reviewed or approved as if it were sound.
  const [chain, setChain] = useState<StoredChainCheck | null>(null);
  useEffect(() => {
    let alive = true;
    if (!data) {
      setChain(null);
      return;
    }
    (async () => {
      const v = await verifyStoredChain(events);
      if (alive) setChain(v);
    })();
    return () => {
      alive = false;
    };
  }, [data, events]);
  // events recorded before hashes were stored have none to compare; that is reported on the audit screen, not treated as an edit
  const logBroken = chain !== null && !chain.ok && !(chain.brokenAt !== null && chain.unsealed.includes(chain.brokenAt));
  const latest = useMemo(() => (data ? runCase(data, events) : null), [data, events]);
  const result = useMemo(() => {
    if (!data || !latest) return null;
    if (asOfVersion === null) return latest;
    return runCase(data, events.filter((e) => e.version <= asOfVersion));
  }, [data, latest, events, asOfVersion]);

  const recordMany = useCallback<Workspace['recordMany']>(
    async (items) => {
      if (!data || !items.length) return null;
      // saving now would overwrite the set-aside events in storage without anyone deciding to
      if (items.some((it) => !can(user.role, it.type)) || logBroken || earlier.length) return null;
      const all = [...events];
      const fresh: ReviewEvent[] = [];
      const at = new Date().toISOString();
      for (const it of items) {
        const e = makeEvent(all, it.type, user, { at, ...it.fields });
        all.push(e);
        fresh.push(e);
      }
      const sealed = await sealEvents(events, fresh);
      const next = [...localEvents, ...sealed];
      setLocalEvents(next);
      await saveEvents(data.caseId, next);
      return sealed;
    },
    [data, events, localEvents, user, logBroken, earlier],
  );
  const record = useCallback<Workspace['record']>(async (type, fields) => (await recordMany([{ type, fields }]))?.[0] ?? null, [recordMany]);

  const reset = useCallback(async () => {
    if (!data) return;
    await clearEvents(data.caseId);
    setLocalEvents([]);
    setEarlier([]);
    setAsOfVersion(null);
  }, [data]);

  const fileUrl = useCallback(
    async (docId: string) => {
      if (!data) return null;
      if (data.files?.[docId]) return data.files[docId];
      const bytes = await getFile(data.caseId, docId);
      if (!bytes) return null;
      const doc = data.docs.find((d) => d.docId === docId);
      return URL.createObjectURL(new Blob([bytes as BlobPart], { type: doc?.mediaType ?? 'application/octet-stream' }));
    },
    [data],
  );

  if (error) return { ws: null, error, loading: false };
  if (!data || !result || !latest) return { ws: null, error: null, loading: true };
  const ws: Workspace = {
    ref,
    data,
    events,
    localEvents,
    result,
    latest,
    user,
    asOfVersion,
    setAsOfVersion,
    readOnly: asOfVersion !== null,
    chain,
    logBroken,
    earlier,
    can: (t) => asOfVersion === null && !logBroken && !earlier.length && can(user.role, t),
    record,
    recordMany,
    reset,
    fileUrl,
    openSource: (docId, page, opts) => setViewer({ docId, page, ...opts }),
    viewer,
    closeViewer: () => setViewer(null),
  };
  return { ws, error: null, loading: false };
}

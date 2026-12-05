// Local persistence in IndexedDB: review events per case (append-only), cases created in this
// browser, the bytes of documents uploaded to them (for the page viewer) and the text of their
// public pages (for page search by the language model).

import { openDB, type IDBPDatabase } from 'idb';
import type { CaseData } from '../engine/pipeline';
import type { ReviewEvent } from '../engine/types';
import type { PagesFile } from '../engine/ai/corpus';

interface LocalCaseMeta {
  caseId: string;
  title: string;
  createdAt: string;
  createdBy: string;
  docCount: number;
}

/** Fired when the store cannot be upgraded because another tab still runs an older version, and when it opens. */
export const STORE_BLOCKED = 'veriipo-store-blocked';
export const STORE_READY = 'veriipo-store-ready';

let dbp: Promise<IDBPDatabase> | null = null;
function db() {
  if (!dbp) {
    dbp = openDB('veriipo', 2, {
      upgrade(d, oldVersion) {
        if (oldVersion < 1) {
          d.createObjectStore('events');
          d.createObjectStore('cases');
          d.createObjectStore('files');
        }
        if (oldVersion < 2) d.createObjectStore('pages');
      },
      // An open tab of an older version holds the store at its old version, and the upgrade waits
      // until that tab is closed or reloaded: say so instead of loading for ever.
      blocked() {
        window.dispatchEvent(new Event(STORE_BLOCKED));
      },
      // A newer version opened in another tab and needs to upgrade the store: reload this tab so it
      // steps aside and runs the new version too. Every action is saved when it is taken.
      blocking() {
        window.location.reload();
      },
    });
    // The browser does not always deliver "blocked" to the waiting page (for example after a reload
    // while the request of the previous page is still queued), so a slow open says the same.
    const slow = setTimeout(() => window.dispatchEvent(new Event(STORE_BLOCKED)), 3000);
    dbp.then(
      () => {
        clearTimeout(slow);
        window.dispatchEvent(new Event(STORE_READY));
      },
      () => clearTimeout(slow),
    );
  }
  return dbp;
}

export async function loadEvents(caseId: string): Promise<ReviewEvent[]> {
  return ((await (await db()).get('events', caseId)) as ReviewEvent[] | undefined) ?? [];
}

export async function saveEvents(caseId: string, events: ReviewEvent[]): Promise<void> {
  await (await db()).put('events', events, caseId);
}

export async function clearEvents(caseId: string): Promise<void> {
  await (await db()).delete('events', caseId);
}

export async function saveCase(data: CaseData): Promise<void> {
  await (await db()).put('cases', data, data.caseId);
}

export async function getCase(caseId: string): Promise<CaseData | null> {
  return ((await (await db()).get('cases', caseId)) as CaseData | undefined) ?? null;
}

export async function listCases(): Promise<LocalCaseMeta[]> {
  const d = await db();
  const keys = (await d.getAllKeys('cases')) as string[];
  const out: LocalCaseMeta[] = [];
  for (const k of keys) {
    const c = (await d.get('cases', k)) as CaseData;
    out.push({ caseId: c.caseId, title: c.title, createdAt: c.createdAt, createdBy: c.createdBy, docCount: c.docs.length });
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteCase(caseId: string): Promise<void> {
  const d = await db();
  const c = (await d.get('cases', caseId)) as CaseData | undefined;
  for (const doc of c?.docs ?? []) await d.delete('files', `${caseId}/${doc.docId}`);
  await d.delete('cases', caseId);
  await d.delete('events', caseId);
  await d.delete('pages', caseId);
}

export async function saveFile(caseId: string, docId: string, bytes: Uint8Array): Promise<void> {
  await (await db()).put('files', bytes, `${caseId}/${docId}`);
}

export async function getFile(caseId: string, docId: string): Promise<Uint8Array | null> {
  return ((await (await db()).get('files', `${caseId}/${docId}`)) as Uint8Array | undefined) ?? null;
}

export async function savePages(caseId: string, pages: PagesFile): Promise<void> {
  await (await db()).put('pages', pages, caseId);
}

export async function getPages(caseId: string): Promise<PagesFile | null> {
  return ((await (await db()).get('pages', caseId)) as PagesFile | undefined) ?? null;
}

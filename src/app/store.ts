// Local persistence in IndexedDB: review events per case (append-only), cases created in this
// browser, and the bytes of documents uploaded to them (for the page viewer).

import { openDB, type IDBPDatabase } from 'idb';
import type { CaseData } from '../engine/pipeline';
import type { ReviewEvent } from '../engine/types';

interface LocalCaseMeta {
  caseId: string;
  title: string;
  createdAt: string;
  createdBy: string;
  docCount: number;
}

let dbp: Promise<IDBPDatabase> | null = null;
function db() {
  if (!dbp)
    dbp = openDB('veriipo', 1, {
      upgrade(d) {
        d.createObjectStore('events');
        d.createObjectStore('cases');
        d.createObjectStore('files');
      },
    });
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
}

export async function saveFile(caseId: string, docId: string, bytes: Uint8Array): Promise<void> {
  await (await db()).put('files', bytes, `${caseId}/${docId}`);
}

export async function getFile(caseId: string, docId: string): Promise<Uint8Array | null> {
  return ((await (await db()).get('files', `${caseId}/${docId}`)) as Uint8Array | undefined) ?? null;
}

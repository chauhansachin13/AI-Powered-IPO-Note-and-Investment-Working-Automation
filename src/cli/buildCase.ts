// Build the CaseData for a manifest: ingest, parse (cached), extract, and seed the review events
// that the reference case starts with (case creation, ingestion, snapshot approvals).

import fs from 'node:fs';
import path from 'node:path';
import type { CaseParameters, Candidate, ParsedDocument, ReviewEvent, SourceDocument } from '../engine/types';
import type { CaseData } from '../engine/pipeline';
import { extractDocument } from '../engine/extract';
import { DEMO_USERS } from '../engine/review/events';
import { loadDocument, readManifest } from './loadCase';
import { REPO_ROOT } from './nodePlatform';
import { DEFAULT_PARAMS } from '../engine/params';

export { DEFAULT_PARAMS };

const user = (id: string) => DEMO_USERS.find((u) => u.id === id) ?? DEMO_USERS[0];

export interface BuiltCase {
  data: CaseData;
  files: { docId: string; abs: string; fileName: string }[];
  /** parsed text of every document by docId (tests check gold evidence against any page) */
  parsed: Record<string, ParsedDocument>;
}

export async function buildCaseData(manifestFile: string, log = (s: string) => console.error(s)): Promise<BuiltCase> {
  const m = readManifest(manifestFile);
  const createdAt = '2026-12-04T23:30:00+05:30';
  const docs: SourceDocument[] = [];
  const candidates: Candidate[] = [];
  const docNotes: Record<string, string[]> = {};
  const pageText: Record<string, Record<number, string>> = {};
  const files: BuiltCase['files'] = [];
  const parsed: BuiltCase['parsed'] = {};
  const events: ReviewEvent[] = [];
  let seq = 0;
  const ev = (e: Omit<ReviewEvent, 'seq' | 'version' | 'id'> & { id?: string }) => {
    seq++;
    events.push({ id: e.id ?? `seed-${String(seq).padStart(3, '0')}`, seq, version: seq, ...e } as ReviewEvent);
  };
  const actor = (id: string) => {
    const u = user(id);
    return { id: u.id, name: u.name, role: u.role };
  };
  ev({ type: 'case-created', at: createdAt, actor: actor(m.createdBy), target: { kind: 'case', id: m.caseId }, reason: m.title, payload: { parameters: m.parameters } });
  let minute = 31;
  for (const d of m.documents) {
    const at = `2026-12-04T23:${String(minute).padStart(2, '0')}:00+05:30`;
    const L = await loadDocument(d, m.createdBy, at, log);
    const ctx = extractDocument(L.doc, L.parsed);
    docs.push(L.doc);
    parsed[L.doc.docId] = L.parsed;
    candidates.push(...ctx.out);
    docNotes[L.doc.docId] = [...L.parsed.warnings, ...ctx.notes];
    files.push({ docId: L.doc.docId, abs: path.resolve(REPO_ROOT, d.path), fileName: L.doc.fileName });
    const cited = new Set(ctx.out.map((c) => c.citation.page).filter((p): p is number => p !== null));
    if (cited.size) {
      pageText[L.doc.docId] = {};
      for (const p of L.parsed.pages) if (cited.has(p.pageNo)) pageText[L.doc.docId][p.pageNo] = p.text;
    }
    ev({ type: 'document-ingested', at, actor: actor(m.createdBy), target: { kind: 'document', id: L.doc.docId }, payload: { fileName: L.doc.fileName, docType: L.doc.docType, sha256: L.doc.checksumSha256, pages: L.doc.pageCount, ocrPages: L.doc.ocrPages.length, values: ctx.out.length } });
    minute = Math.min(59, minute + 1);
  }
  let am = 46;
  for (const d of m.documents) {
    if (!d.approve) continue;
    const doc = docs[m.documents.indexOf(d)];
    ev({ type: 'snapshot-approved', at: `2026-12-04T23:${String(am++).padStart(2, '0')}:00+05:30`, actor: actor(d.approve.by), target: { kind: 'document', id: doc.docId }, reason: d.approve.note ?? 'Approved for use', payload: { retrievedAt: doc.retrievedAt, dataAsOf: doc.dataAsOf } });
  }
  // The analyst confirms the bank's industry classification of the issuer (the RHP describes the
  // business; the bank's book uses its own industry names), which the exposure lookup depends on.
  const ind = candidates.find((c) => c.fieldKey === 'issuer.industry');
  if (ind) {
    ev({
      type: 'conflict-resolved', at: '2026-12-04T23:52:00+05:30', actor: actor(m.createdBy),
      target: { kind: 'field', id: 'issuer.industry' }, before: ind.value, after: ind.value,
      reason: 'Confirmed: the RHP describes the issuer as a defence and security electro-optics company, which the bank classifies under Aerospace & Defence',
      source: `${docs.find((d) => d.docId === ind.citation.docId)?.title ?? ind.citation.docId}${ind.citation.page ? `, page ${ind.citation.page}` : ''}`,
      payload: { candidateId: ind.id, unit: ind.unit, confirm: true },
    });
  }
  ev({ type: 'pipeline-run', at: '2026-12-04T23:55:00+05:30', actor: { id: 'system', name: 'VeriIPO engine', role: 'system' }, target: { kind: 'case', id: m.caseId }, payload: { candidates: candidates.length, documents: docs.length } });
  const baseParams: CaseParameters = { ...DEFAULT_PARAMS, ...(m.parameters as Partial<CaseParameters>) };
  return {
    data: { caseId: m.caseId, title: m.title, createdAt, createdBy: m.createdBy, docs, candidates, docNotes, baseParams, events, scenarios: m.scenarios, pageText },
    files,
    parsed,
  };
}

export function writeJson(file: string, obj: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
}

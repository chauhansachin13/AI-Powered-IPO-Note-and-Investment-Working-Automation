// Build the CaseData for a manifest: ingest, parse (cached), extract, and seed the review events
// that the reference case starts with (case creation, ingestion, snapshot approvals).

import fs from 'node:fs';
import path from 'node:path';
import type { CaseParameters, Candidate, FieldNote, ParsedDocument, ReviewEvent, SourceDocument } from '../engine/types';
import type { CaseData } from '../engine/pipeline';
import { extractDocument, type ExtractOptions } from '../engine/extract';
import { DEMO_USERS } from '../engine/review/events';
import { loadDocument, readManifest } from './loadCase';
import { REPO_ROOT } from './nodePlatform';
import { DEFAULT_PARAMS } from '../engine/params';
import { sealEvents } from '../engine/output/audit';
import { normText } from '../engine/resolve/reconcile';
import { deriveIndustry } from '../engine/resolve/industry';

export { DEFAULT_PARAMS };

const user = (id: string) => DEMO_USERS.find((u) => u.id === id) ?? DEMO_USERS[0];

export interface BuiltCase {
  data: CaseData;
  files: { docId: string; abs: string; fileName: string }[];
  /** parsed text of every document by docId (tests check gold evidence against any page) */
  parsed: Record<string, ParsedDocument>;
}

/** The reference case was opened at this time; manifests may give their own. */
const DEFAULT_CREATED_AT = '2026-12-04T23:30:00+05:30';

/** `base` plus n minutes, written with the same UTC offset as `base`. */
export function minutesAfter(base: string, n: number): string {
  const off = /([+-])(\d{2}):(\d{2})$/.exec(base);
  const offMin = off ? (off[1] === '-' ? -1 : 1) * (+off[2] * 60 + +off[3]) : 0;
  const t = Date.parse(base);
  if (Number.isNaN(t)) throw new Error(`Not a valid time: ${base}`);
  const local = new Date(t + (n + offMin) * 60000).toISOString().slice(0, 19);
  return `${local}${off ? off[0] : 'Z'}`;
}

/**
 * VERIIPO_STATEMENTS=off runs the fallback test of the summary-table readers: the readers of the
 * financial statements are switched off (see ExtractOptions.statements). Only the holdout report
 * asks for it, and says so in its title: no other command reads the variable, so nothing else can
 * be run with half the readers off by an environment left set.
 */
export function extractOptions(): ExtractOptions {
  const v = process.env.VERIIPO_STATEMENTS;
  if (!v) return {};
  if (v !== 'off') throw new Error('VERIIPO_STATEMENTS takes off');
  return { statements: false };
}

/**
 * A change made to the parsed pages of a document before its values are read. Only the robustness
 * bench (scripts/robustness-bench.ts) passes one: it rewrites the pages of a case into another
 * common print form, to see which readers depend on one form. Never set in normal use.
 */
export type ParsedTransform = (doc: SourceDocument, parsed: ParsedDocument) => void;

export async function buildCaseData(manifestFile: string, log = (s: string) => console.error(s), options: ExtractOptions = {}, transform?: ParsedTransform): Promise<BuiltCase> {
  const m = readManifest(manifestFile);
  const createdAt = m.createdAt ?? DEFAULT_CREATED_AT;
  const at = (n: number) => minutesAfter(createdAt, n);
  const docs: SourceDocument[] = [];
  const candidates: Candidate[] = [];
  const docNotes: Record<string, string[]> = {};
  const fieldNotes: Record<string, FieldNote[]> = {};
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
  let minute = 1;
  for (const d of m.documents) {
    const ingestedAt = at(minute);
    const L = await loadDocument(d, m.createdBy, ingestedAt, log);
    transform?.(L.doc, L.parsed);
    const ctx = extractDocument(L.doc, L.parsed, options);
    docs.push(L.doc);
    parsed[L.doc.docId] = L.parsed;
    candidates.push(...ctx.out);
    docNotes[L.doc.docId] = [...L.parsed.warnings, ...ctx.notes];
    if (ctx.fieldNotes?.length) fieldNotes[L.doc.docId] = ctx.fieldNotes;
    files.push({ docId: L.doc.docId, abs: path.resolve(REPO_ROOT, d.path), fileName: L.doc.fileName });
    const cited = new Set(ctx.out.map((c) => c.citation.page).filter((p): p is number => p !== null));
    if (cited.size) {
      pageText[L.doc.docId] = {};
      for (const p of L.parsed.pages) if (cited.has(p.pageNo)) pageText[L.doc.docId][p.pageNo] = p.text;
    }
    ev({ type: 'document-ingested', at: ingestedAt, actor: actor(m.createdBy), target: { kind: 'document', id: L.doc.docId }, payload: { fileName: L.doc.fileName, docType: L.doc.docType, sha256: L.doc.checksumSha256, pages: L.doc.pageCount, ocrPages: L.doc.ocrPages.length, ...(L.doc.cloudOcrPages?.length ? { cloudOcrPages: L.doc.cloudOcrPages.length } : {}), values: ctx.out.length } });
    minute = Math.min(29, minute + 1);
  }
  let am = 16;
  for (const d of m.documents) {
    if (!d.approve) continue;
    const doc = docs[m.documents.indexOf(d)];
    ev({ type: 'snapshot-approved', at: at(am++), actor: actor(d.approve.by), target: { kind: 'document', id: doc.docId }, reason: d.approve.note ?? 'Approved for use', payload: { retrievedAt: doc.retrievedAt, dataAsOf: doc.dataAsOf } });
  }
  // The analyst confirms the bank's industry classification of the issuer (the RHP describes the
  // business; the bank's book uses its own industry names), which the exposure lookup depends on.
  // Only a manifest that records this confirmation gets it; otherwise it waits for a reviewer.
  // the industry the engine matched in the bank's book, else one a document states
  const inds = deriveIndustry(candidates).filter((c) => c.fieldKey === 'issuer.industry');
  const named = m.industryConfirmation?.value;
  const ind = confirmedIndustry(inds, named);
  if (m.industryConfirmation && !ind) console.warn(`${m.caseId}: the industry confirmation of the manifest is not applied: ${named !== undefined ? `"${named}" is not among the industries proposed` : `${inds.length} industries are proposed and it names none`}`);
  if (ind && m.industryConfirmation) {
    ev({
      type: 'conflict-resolved', at: at(22), actor: actor(m.industryConfirmation.by ?? m.createdBy),
      target: { kind: 'field', id: 'issuer.industry' }, before: ind.value, after: ind.value,
      reason: m.industryConfirmation.reason,
      source: `${docs.find((d) => d.docId === ind.citation.docId)?.title ?? ind.citation.docId}${ind.citation.page ? `, page ${ind.citation.page}` : ''}`,
      payload: { candidateId: ind.id, unit: ind.unit, confirm: true },
    });
  }
  ev({ type: 'pipeline-run', at: at(25), actor: { id: 'system', name: 'VeriIPO engine', role: 'system' }, target: { kind: 'case', id: m.caseId }, payload: { candidates: candidates.length, documents: docs.length } });
  const baseParams: CaseParameters = { ...DEFAULT_PARAMS, ...(m.parameters as Partial<CaseParameters>) };
  return {
    data: { caseId: m.caseId, title: m.title, createdAt, createdBy: m.createdBy, docs, candidates, docNotes, fieldNotes, baseParams, events: await sealEvents([], events), scenarios: m.scenarios, pageText },
    files,
    parsed,
  };
}

/**
 * The industry reading a manifest's confirmation confirms: the one it names, else the one value all
 * readings give (the proposal where there is one). Where the readings differ (several proposals,
 * or a proposal and an exchange's own classification) a person chooses, so a confirmation that
 * names no value confirms nothing.
 */
export function confirmedIndustry(inds: Candidate[], named?: string): Candidate | undefined {
  if (named !== undefined) return inds.find((c) => normText(String(c.value)) === normText(named));
  if (new Set(inds.map((c) => normText(String(c.value)))).size !== 1) return undefined;
  return inds.find((c) => c.method === 'derived-in-source') ?? inds[0];
}

export function writeJson(file: string, obj: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
}

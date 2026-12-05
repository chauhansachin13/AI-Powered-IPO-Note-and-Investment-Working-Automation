// The pages the language model may read: the parsed text of every page of the case's PUBLIC
// documents. Internal, confidential and restricted files (the Investment Policy, the exposure
// summary) are never part of it, so they are never sent to a model. Each line keeps its box in
// PDF points, so a passage the model quotes can be outlined in the page viewer.

import type { Confidentiality, ParsedDocument, SourceDocument } from '../types';
import type { Span } from './text';

export const PAGES_FORMAT = 'veriipo-pages/1';

/** One page: number, text (lines joined with newlines, as parsed) and per-line boxes [x0, baseline y, x1, height]. */
export interface PageRecord {
  p: number;
  t: string;
  b: number[][] | null;
}

/** The page file of a case (public/cases/<slug>/pages.json, or IndexedDB for cases made in the browser). */
export interface PagesFile {
  format: typeof PAGES_FORMAT;
  docs: Record<string, PageRecord[]>;
}

export interface CorpusPage {
  docId: string;
  page: number;
  text: string;
  boxes: number[][] | null;
}

/** Only these documents are ever sent to a language model. */
export const AI_READABLE: Confidentiality[] = ['PUBLIC'];

export function aiReadable(doc: Pick<SourceDocument, 'confidentiality'>): boolean {
  return AI_READABLE.includes(doc.confidentiality);
}

/** Compact page records for one parsed document; pages with no text are left out. */
export function compactPages(parsed: ParsedDocument): PageRecord[] {
  const out: PageRecord[] = [];
  for (const pg of parsed.pages) {
    if (!pg.text.trim()) continue;
    const aligned = pg.text.split('\n').length === pg.lines.length;
    out.push({
      p: pg.pageNo,
      t: pg.text,
      b: aligned ? pg.lines.map((l) => [Math.floor(l.x0), Math.round(l.y * 10) / 10, Math.ceil(l.x1), Math.ceil(l.h * 10) / 10]) : null,
    });
  }
  return out;
}

/** The page file for a case: PUBLIC documents with a text layer or OCR text. */
export function buildPagesFile(docs: SourceDocument[], parsed: Record<string, ParsedDocument>): PagesFile {
  const out: PagesFile = { format: PAGES_FORMAT, docs: {} };
  for (const d of docs) {
    const p = parsed[d.docId];
    if (!p || !aiReadable(d)) continue;
    const pages = compactPages(p);
    if (pages.length) out.docs[d.docId] = pages;
  }
  return out;
}

/** The searchable pages: public documents still in the case, in the case's document order. */
export function buildCorpus(file: PagesFile | null, docs: SourceDocument[], excludedDocIds: string[] = []): CorpusPage[] {
  if (!file || file.format !== PAGES_FORMAT) return [];
  const out: CorpusPage[] = [];
  for (const d of docs) {
    if (!aiReadable(d) || excludedDocIds.includes(d.docId)) continue;
    for (const r of file.docs[d.docId] ?? []) out.push({ docId: d.docId, page: r.p, text: r.t, boxes: r.b });
  }
  return out;
}

/** Box around the lines a span of the page text covers, in PDF points [x0, y0, x1, y1]. */
export function spanBox(page: CorpusPage, span: Span): [number, number, number, number] | null {
  if (!page.boxes) return null;
  const lines = page.text.split('\n');
  if (lines.length !== page.boxes.length) return null;
  let off = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  lines.forEach((line, i) => {
    const s = off;
    const e = off + line.length;
    off = e + 1;
    if (e <= span.start || s >= span.end || !line.trim()) return;
    const [lx0, ly, lx1, lh] = page.boxes![i];
    x0 = Math.min(x0, lx0);
    x1 = Math.max(x1, lx1);
    y0 = Math.min(y0, ly - 2);
    y1 = Math.max(y1, ly + lh);
  });
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

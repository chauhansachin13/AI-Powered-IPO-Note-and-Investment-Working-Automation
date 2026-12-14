// The pages the language model may read: the parsed text of every page of the case's PUBLIC
// documents. Internal, confidential and restricted files (the Investment Policy, the exposure
// summary) are never part of it, so they are never sent to a model. Each line keeps its box in
// PDF points, so a passage the model quotes can be outlined in the page viewer, and the place of
// each of its cells, so that the column a quoted figure stands in can be found again.

import type { Confidentiality, Line, ParsedDocument, SourceDocument } from '../types';
import type { Span } from './text';

export const PAGES_FORMAT = 'veriipo-pages/1';

/**
 * One page: number, text (lines joined with newlines, as parsed) and per-line boxes [x0, baseline
 * y, x1, height]. Page files written since the period check also keep, per line, the cells as
 * [x0, x1, length of the cell's text] one after the other (a line's text is its cells joined by a
 * single space), the page width and the chapter the page belongs to.
 */
export interface PageRecord {
  p: number;
  t: string;
  b: number[][] | null;
  c?: number[][] | null;
  w?: number;
  s?: string | null;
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
  /** per line, its cells as [x0, x1, text length] triples; absent in page files written before the period check */
  cells?: number[][] | null;
  width?: number;
  /** the chapter of the document the page belongs to, by the document's chapter map */
  section?: string | null;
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
    const textLines = pg.text.split('\n');
    const aligned = textLines.length === pg.lines.length;
    // the cells are kept only where they give the line's text back exactly
    const celled = aligned && pg.lines.every((l, i) => Array.isArray(l.cells) && l.cells.map((c) => c.text).join(' ') === textLines[i]);
    const r1 = (x: number) => Math.round(x * 10) / 10;
    const rec: PageRecord = {
      p: pg.pageNo,
      t: pg.text,
      b: aligned ? pg.lines.map((l) => [Math.floor(l.x0), r1(l.y), Math.ceil(l.x1), Math.ceil(l.h * 10) / 10]) : null,
    };
    if (celled) {
      rec.c = pg.lines.map((l) => l.cells.flatMap((c) => [r1(c.x0), r1(c.x1), c.text.length]));
      rec.w = Math.round(pg.width);
    }
    if (pg.section) rec.s = pg.section;
    out.push(rec);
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
    for (const r of file.docs[d.docId] ?? []) out.push({ docId: d.docId, page: r.p, text: r.t, boxes: r.b, cells: r.c ?? null, width: r.w, section: r.s ?? null });
  }
  return out;
}

/**
 * The lines of a page with their cells, as the table reader takes them, rebuilt from the page
 * record. Null where the record does not keep the cells (an older page file, or a page whose text
 * is not its lines).
 */
export function linesOf(page: CorpusPage): Line[] | null {
  if (!page.boxes || !page.cells) return null;
  const texts = page.text.split('\n');
  if (texts.length !== page.boxes.length || texts.length !== page.cells.length) return null;
  const out: Line[] = [];
  for (let i = 0; i < texts.length; i++) {
    const [x0, y, x1, h] = page.boxes[i];
    const flat = page.cells[i];
    const cells: Line['cells'] = [];
    let at = 0;
    for (let k = 0; k + 2 < flat.length; k += 3) {
      const len = flat[k + 2];
      cells.push({ text: texts[i].slice(at, at + len), x0: flat[k], x1: flat[k + 1], y, h });
      at += len + 1;
    }
    if (at - 1 !== texts[i].length && !(cells.length === 0 && !texts[i].length)) return null;
    out.push({ y, x0, x1, h, text: texts[i], cells });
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

// Shared helpers for extractors: page search, citations and candidate construction.

import type {
  Candidate,
  Citation,
  ExtractionMethod,
  FieldNote,
  FieldValue,
  Line,
  ParsedDocument,
  ParsedPage,
  SourceDocument,
  Unit,
} from '../types';
import { fieldDef, fieldId } from '../catalog/fields';
import { cleanProse, truncate } from '../util/text';
import { MoneyScale, parseNumber, SCALE_EXP, shiftDecimal } from '../util/numbers';

export interface ExtractContext {
  doc: SourceDocument;
  parsed: ParsedDocument;
  out: Candidate[];
  notes: string[];
  /** notes that explain why particular fields were left unfilled */
  fieldNotes?: FieldNote[];
}

export function newContext(doc: SourceDocument, parsed: ParsedDocument): ExtractContext {
  return { doc, parsed, out: [], notes: [], fieldNotes: [] };
}

/** A document note about fields a reading was seen for but not used; their exceptions quote it. */
export function noteUnread(ctx: ExtractContext, keys: string[], text: string): void {
  ctx.notes.push(text);
  (ctx.fieldNotes ??= []).push({ keys, text });
}

/**
 * The document states that the item these fields describe does not exist (no listed peers, no
 * promoter). Where no source gives a value, the fields are then not applicable, with this text as
 * the reason, in place of a gap to chase.
 */
export function noteAbsent(ctx: ExtractContext, keys: string[], text: string): void {
  ctx.notes.push(text);
  (ctx.fieldNotes ??= []).push({ keys, text, absent: true });
}

export type BBox = [number, number, number, number];

export function lineBox(lines: Line[]): BBox | null {
  if (!lines.length) return null;
  return [
    Math.min(...lines.map((l) => l.x0)),
    Math.min(...lines.map((l) => l.y - 2)),
    Math.max(...lines.map((l) => l.x1)),
    Math.max(...lines.map((l) => l.y + l.h)),
  ];
}

export function cite(ctx: ExtractContext, page: ParsedPage | null, excerpt: string, bbox?: BBox | null, locator?: string): Citation {
  return {
    docId: ctx.doc.docId,
    fileName: ctx.doc.fileName,
    docType: ctx.doc.docType,
    page: page ? page.pageNo : null,
    printedPage: page?.printedPage ?? null,
    section: page?.section ?? null,
    excerpt: truncate(cleanProse(excerpt), 420),
    bbox: bbox ?? null,
    locator,
  };
}

export interface AddOptions {
  period?: string | null;
  unit?: Unit;
  raw: string;
  page: ParsedPage | null;
  excerpt?: string;
  bbox?: BBox | null;
  locator?: string;
  confidence: number;
  method: ExtractionMethod;
  notes?: string[];
  observedAt?: string | null;
  /** Unit of the last disclosed digit, in field units (e.g. 10,000 INR for "0.01 million"). */
  precision?: number | null;
  /** Field keys the value was worked out from, when the source does not print it (see Candidate.derivedFrom). */
  derivedFrom?: string[];
  /** The same quantity at the floor price, where it depends on the offer price (see Candidate.atFloor). */
  atFloor?: number;
}

export function add(ctx: ExtractContext, key: string, value: FieldValue, o: AddOptions): Candidate | null {
  if (value === null || value === undefined) return null;
  const def = fieldDef(key);
  if (typeof value === 'number' && !Number.isFinite(value)) {
    // never drop a reading silently: the document notes say what could not be read
    noteUnread(ctx, [key], `${def.label}: "${o.raw.replace(/\s+/g, ' ').slice(0, 80)}"${o.page ? ` on page ${o.page.pageNo}` : ''} did not give a valid number; not used`);
    return null;
  }
  const id = `${ctx.doc.docId}/${fieldId(key, o.period ?? null)}/${ctx.out.filter((c) => c.fieldKey === key && (c.period ?? null) === (o.period ?? null)).length}`;
  const c: Candidate = {
    id,
    fieldKey: key,
    period: o.period ?? null,
    value,
    unit: o.unit ?? def.unit,
    rawText: o.raw,
    citation: cite(ctx, o.page, o.excerpt ?? o.raw, o.bbox ?? null, o.locator),
    confidence: Math.max(0, Math.min(1, o.confidence)),
    method: o.method,
    hierarchyRank: ctx.doc.hierarchyRank,
    observedAt: o.observedAt ?? null,
    notes: o.notes,
    precision: o.precision ?? null,
  };
  if (o.derivedFrom?.length) c.derivedFrom = o.derivedFrom;
  if (typeof o.atFloor === 'number' && Number.isFinite(o.atFloor)) c.atFloor = o.atFloor;
  ctx.out.push(c);
  return c;
}

// ---------------------------------------------------------------------------
// Page search
// ---------------------------------------------------------------------------

export interface TextHit {
  page: ParsedPage;
  match: RegExpExecArray;
  lines: Line[];
  excerpt: string;
}

/** Lines of a page that overlap a character range of page.text. */
export function linesForRange(page: ParsedPage, start: number, end: number): Line[] {
  const out: Line[] = [];
  let pos = 0;
  for (const ln of page.lines) {
    const s = pos;
    const e = pos + ln.text.length;
    if (e >= start && s <= end) out.push(ln);
    pos = e + 1;
  }
  return out;
}

export interface SearchScope {
  pages?: number[]; // physical page numbers
  from?: number;
  to?: number;
  section?: RegExp;
  maxHits?: number;
}

export function pagesIn(parsed: ParsedDocument, scope: SearchScope = {}): ParsedPage[] {
  return parsed.pages.filter((p) => {
    if (scope.pages && !scope.pages.includes(p.pageNo)) return false;
    if (scope.from !== undefined && p.pageNo < scope.from) return false;
    if (scope.to !== undefined && p.pageNo > scope.to) return false;
    if (scope.section && !(p.section && scope.section.test(p.section))) return false;
    return true;
  });
}

/** Search page texts (newlines preserved) for a regex; returns hits with the lines they span. */
export function search(parsed: ParsedDocument, re: RegExp, scope: SearchScope = {}): TextHit[] {
  const hits: TextHit[] = [];
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
  for (const page of pagesIn(parsed, scope)) {
    const rx = new RegExp(re.source, flags);
    let m: RegExpExecArray | null;
    while ((m = rx.exec(page.text))) {
      const lines = linesForRange(page, m.index, m.index + m[0].length);
      hits.push({ page, match: m, lines, excerpt: lines.map((l) => l.text).join(' ') });
      if (scope.maxHits && hits.length >= scope.maxHits) return hits;
      if (m[0].length === 0) rx.lastIndex++;
    }
  }
  return hits;
}

export function first(parsed: ParsedDocument, re: RegExp, scope: SearchScope = {}): TextHit | null {
  return search(parsed, re, { ...scope, maxHits: 1 })[0] ?? null;
}

/** Search with whitespace (including line breaks) normalised to single spaces. */
export function searchFlat(parsed: ParsedDocument, re: RegExp, scope: SearchScope = {}): TextHit[] {
  const hits: TextHit[] = [];
  for (const page of pagesIn(parsed, scope)) {
    // map flat index -> original index
    const src = page.text;
    let flat = '';
    const map: number[] = [];
    let lastSpace = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        if (lastSpace) continue;
        flat += ' ';
        map.push(i);
        lastSpace = true;
      } else {
        flat += ch;
        map.push(i);
        lastSpace = false;
      }
    }
    const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let m: RegExpExecArray | null;
    while ((m = rx.exec(flat))) {
      const s = map[m.index] ?? 0;
      const e = map[Math.min(map.length - 1, m.index + m[0].length - 1)] ?? s;
      const lines = linesForRange(page, s, e);
      hits.push({ page, match: m, lines, excerpt: m[0] });
      if (scope.maxHits && hits.length >= scope.maxHits) return hits;
      if (m[0].length === 0) rx.lastIndex++;
    }
  }
  return hits;
}

export function firstFlat(parsed: ParsedDocument, re: RegExp, scope: SearchScope = {}): TextHit | null {
  return searchFlat(parsed, re, { ...scope, maxHits: 1 })[0] ?? null;
}

export interface KeyValueHit {
  label: string;
  text: string;
  page: ParsedPage;
  lines: Line[];
}

/**
 * Read one entry of a two-column "label | value" layout (the exchanges' security parameter
 * circulars): the cells right of the label cell, plus the lines below that start exactly in the
 * value column, which is where a long value wraps. A line starting in the label column, or a
 * centred heading, ends the value.
 */
export function keyValue(parsed: ParsedDocument, label: RegExp, scope: SearchScope = {}): KeyValueHit | null {
  for (const page of pagesIn(parsed, scope)) {
    const L = page.lines;
    for (let i = 0; i < L.length; i++) {
      const cells = L[i].cells;
      if (!cells.length || !label.test(cells[0].text.trim())) continue;
      // the value column: right of the label on its own line, else on the line above or below
      const valueX = cells[1]?.x0 ?? [L[i - 1], L[i + 1]].find((ln) => ln && ln.x0 > cells[0].x1)?.x0;
      if (valueX === undefined) continue;
      const valueOnly = (ln: Line | undefined) => !!ln && Math.abs(ln.x0 - valueX) <= 6;
      const keyLine = (ln: Line | undefined) => !!ln && ln.x0 < valueX - 6;
      const own = (ln: Line) => ln.cells.filter((c) => c.x0 >= valueX - 6).map((c) => c.text).join(' ').trim();
      // A label centred on a value of several lines has part of the value above it. A value line
      // between two labels belongs to the lower one when that label's own text is empty or carries
      // on a sentence ("equity shares (including ..."), else to the upper one.
      const startsValue = (ln: Line | undefined) => !!ln && keyLine(ln) && (own(ln) === '' || /^[a-z(]/.test(own(ln)));
      const parts = [own(L[i])];
      const lines = [L[i]];
      if (startsValue(L[i]))
        for (let j = i - 1; j >= 0 && lines.length < 6 && valueOnly(L[j]); j--) {
          parts.unshift(L[j].text);
          lines.unshift(L[j]);
        }
      for (let j = i + 1; j < L.length && lines.length < 6; j++) {
        if (!valueOnly(L[j]) || startsValue(L[j + 1])) break;
        parts.push(L[j].text);
        lines.push(L[j]);
      }
      const text = parts.join(' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      return { label: cells[0].text.trim(), text, page, lines };
    }
  }
  return null;
}

/**
 * True when a grouped figure is whole ("1,35,207,418" or "135,207,418"), not the front part of a
 * number that wrapped onto the next line of a narrow table column ("127,46").
 */
export function isWholeGroupedNumber(raw: string): boolean {
  const s = raw.trim();
  return /^\d+$/.test(s) || /^\d{1,3}(?:,\d{3})+$/.test(s) || /^\d{1,2}(?:,\d{2})*,\d{3}$/.test(s);
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** Parse "14,052,318" / "41,52,307" into an integer count. */
export function intOf(s: string): number | null {
  const p = parseNumber(s);
  return p.value === null ? null : Math.round(p.value);
}

export function numOf(s: string): number | null {
  return parseNumber(s).value;
}

export function decimalsOf(s: string): number {
  const m = /\.(\d+)/.exec(s.replace(/[^\d.]/g, ''));
  return m ? m[1].length : 0;
}

/** Money in a given scale to rupees, with the precision of the disclosed figure. */
export function money(raw: string, scale: MoneyScale): { value: number; precision: number } | null {
  const p = parseNumber(raw);
  if (p.value === null) return null;
  return { value: shiftDecimal(p.value, SCALE_EXP[scale]), precision: shiftDecimal(Math.pow(10, -p.decimals), SCALE_EXP[scale]) };
}

/** True when a figure is an unfilled placeholder ([●]) in an RHP. */
export function isPlaceholder(s: string): boolean {
  return /\[\s*[●•·]?\s*\]/.test(s);
}

export function confidenceForPage(page: ParsedPage, base = 0.97): number {
  if (page.source === 'ocr') {
    const c = (page.ocrConfidence ?? 70) / 100;
    return Math.max(0.3, Math.min(base, c * 0.95));
  }
  return base;
}

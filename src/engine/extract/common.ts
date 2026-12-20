// Shared helpers for extractors: page search, citations and candidate construction.

import type {
  Candidate,
  ChapterNotFound,
  Citation,
  Doubt,
  ExtractionMethod,
  FieldNote,
  FieldValue,
  Line,
  ParsedDocument,
  ParsedPage,
  PlausibilityRule,
  SourceDocument,
  Unit,
} from '../types';
import { fieldDef, fieldId } from '../catalog/fields';
import { cleanProse, truncate } from '../util/text';
import { MoneyScale, parseNumber, SCALE_EXP, shiftDecimal } from '../util/numbers';
import { CONTENTS_PAGE, HEADING_LINES } from '../pdf/sections';
import { comparedFigure, figureOf } from '../ocr/agree';
import { chapterMatches, standardChapter } from '../pdf/standardChapters';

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
export function noteUnread(ctx: ExtractContext, keys: string[], text: string, board?: FieldNote['board']): void {
  ctx.notes.push(text);
  (ctx.fieldNotes ??= []).push({ keys, text, ...(board ? { board } : {}) });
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
  /** The reader that made the reading, where two readings by it do not confirm each other (see Candidate.reader). */
  reader?: Candidate['reader'];
  /**
   * The readings of this document the value is worked out from, or the other pages it draws on. It
   * is no surer than they are: where one of them was read for a chapter the chapter map does not
   * have, this value carries the same mark.
   */
  basedOn?: (Candidate | ParsedPage | null | undefined)[];
  /** What the page gives to doubt this reading (see Candidate.doubts). Readings in basedOn add theirs. */
  doubts?: Doubt[];
}

/** One doubt, for AddOptions.doubts. */
export function doubt(rule: PlausibilityRule, text: string): Doubt {
  return { rule, text };
}

/** The scales a figure on a page may be converted by into a value (rupees from crore, lakh or million; a per cent as a fraction). */
const SCALES = [1, 0.01, 100, 1e3, 1e5, 1e6, 1e7, 1e9];

/** Whether a printed figure can give this value at one of the scales a reader converts by. */
function figureGives(figure: string, value: number): boolean {
  const n = Number(figure.replace(/,/g, '').replace(/%$/, ''));
  if (!Number.isFinite(n)) return false;
  return SCALES.some((s) => Math.abs(n * s - value) <= 1e-9 * Math.max(1, Math.abs(value)));
}

const boxesMeet = (a: BBox, b: BBox) => Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1]);

/**
 * Doubts on a number read from a scanned page that the OCR in the application read twice
 * (ocr/agree.ts): one for each figure of the reading's text that gives the value and that the
 * second reading gives as another figure (comparedFigure: not the same figure with the rupee sign
 * or the separators read otherwise, and not a part of it), naming both, so a person sees both
 * before the value is used. Where the second reading read nothing or only part of the figure there
 * is no doubt: the first reading is mostly right there (EVALUATION.md section 11). When the
 * reading has its place on the page, only a disputed figure inside it counts; without one, a figure
 * the two readings give the same elsewhere on the page is not doubted. A value worked out from
 * other readings is not doubted here (they carry their own doubts).
 */
export function ocrReadingDoubts(page: ParsedPage | null | undefined, raw: string, value: FieldValue, method: ExtractionMethod, bbox?: BBox | null): Doubt[] {
  const r = page?.source === 'ocr' ? page.ocrReadings : null;
  if (!page || !r || typeof value !== 'number' || method === 'derived-in-source') return [];
  const inRaw = new Set(raw.split(/\s+/).filter((t) => /\d/.test(t)).map(figureOf));
  // a figure the rules of ocr/figureForm.ts changed: the doubt says what was read
  const changed = figureChangesBehind(r.changed, inRaw, value, bbox).filter((c) => c.kind !== 'confirmed');
  const fromChanges = changed.map((c) => doubt(c.kind === 'repaired' ? 'ocr-figure-repaired' : 'ocr-readings-differ', c.text));
  if (!r.differ.length) return mergeDoubts(fromChanges);
  // figures the two readings give alike: as stored, and those whose second reading has the rupee
  // sign read otherwise or different group separators (comparedFigure)
  const agreed = new Set([...r.agreed, ...r.differ.filter((d) => comparedFigure(d.first, d.second) === 'same').map((d) => figureOf(d.first))]);
  const out: Doubt[] = [];
  for (const d of r.differ) {
    const f = figureOf(d.first);
    if (comparedFigure(d.first, d.second) !== 'differ' || !f || !inRaw.has(f) || !figureGives(f, value)) continue;
    if (bbox && d.box ? !boxesMeet(bbox, d.box) : agreed.has(f)) continue;
    const text = `The two OCR readings of page ${page.pageNo} differ on this figure: "${d.first}" and "${d.second}". Check it on the page image`;
    if (!out.some((x) => x.text === text)) out.push(doubt('ocr-readings-differ', text));
  }
  return mergeDoubts(fromChanges, out);
}

type FigureChangeRecord = NonNullable<NonNullable<ParsedPage['ocrReadings']>['changed']>[number];

/** The changed figures (ocr/figureForm.ts) a value was read from: in its text, giving the value, and inside its box when both have one. */
function figureChangesBehind(changed: FigureChangeRecord[] | undefined, inRaw: Set<string>, value: number, bbox?: BBox | null): FigureChangeRecord[] {
  return (changed ?? []).filter((c) => {
    const f = figureOf(c.as);
    return !!f && inRaw.has(f) && figureGives(f, value) && !(bbox && c.box && !boxesMeet(bbox, c.box));
  });
}


/** Notes on a number read from a figure whose form all three readings give alike (ocr/figureForm.ts, kind 'confirmed'). */
export function ocrChangeNotes(page: ParsedPage | null | undefined, raw: string, value: FieldValue, method: ExtractionMethod, bbox?: BBox | null): string[] {
  const r = page?.source === 'ocr' ? page.ocrReadings : null;
  if (!page || !r?.changed?.length || typeof value !== 'number' || method === 'derived-in-source') return [];
  const inRaw = new Set(raw.split(/\s+/).filter((t) => /\d/.test(t)).map(figureOf));
  return [...new Set(figureChangesBehind(r.changed, inRaw, value, bbox).filter((c) => c.kind === 'confirmed').map((c) => c.text))];
}

/** The doubts of several readings and sources, each text once. */
export function mergeDoubts(...lists: (readonly Doubt[] | null | undefined)[]): Doubt[] {
  const out: Doubt[] = [];
  for (const l of lists) for (const d of l ?? []) if (!out.some((x) => x.rule === d.rule && x.text === d.text)) out.push(d);
  return out;
}

export function add(ctx: ExtractContext, key: string, value: FieldValue, o: AddOptions): Candidate | null {
  if (value === null || value === undefined) return null;
  const def = fieldDef(key);
  if (typeof value === 'number' && !Number.isFinite(value)) {
    // never drop a reading silently: the document notes say what could not be read
    noteUnread(ctx, [key], `${def.label}: "${o.raw.replace(/\s+/g, ' ').slice(0, 80)}"${o.page ? ` on page ${o.page.pageNo}` : ''} did not give a valid number; not used`);
    return null;
  }
  if (typeof value === 'number' && placeholderOnly(o.raw)) {
    // an offer document prints "[●]" until the figure is known: no figure is read from it
    noteUnread(ctx, [key], `${def.label}: the page prints a placeholder ("${o.raw.replace(/\s+/g, ' ').slice(0, 80)}")${o.page ? ` on page ${o.page.pageNo}` : ''} where the figure would be; no figure is read`);
    return null;
  }
  const id = `${ctx.doc.docId}/${fieldId(key, o.period ?? null)}/${ctx.out.filter((c) => c.fieldKey === key && (c.period ?? null) === (o.period ?? null)).length}`;
  // read outside its chapter, which the document's chapter map does not have: a weaker reading
  const inherited = o.basedOn?.find((b) => b?.chapterNotFound)?.chapterNotFound;
  const lost =
    o.page?.chapterNotFound ??
    (typeof inherited === 'string' ? (ctx.parsed.chaptersNotFound?.find((x) => x.name === inherited) ?? { name: inherited, searched: 'document' as const }) : inherited);
  const ocrNotes = ocrChangeNotes(o.page, o.raw, value, o.method, o.bbox);
  const withOcr = ocrNotes.length ? [...(o.notes ?? []), ...ocrNotes.filter((n) => !(o.notes ?? []).includes(n))] : o.notes;
  const notes = lost ? [...(withOcr ?? []), chapterNotFoundNote(lost)] : withOcr;
  const c: Candidate = {
    id,
    fieldKey: key,
    period: o.period ?? null,
    value,
    unit: o.unit ?? def.unit,
    rawText: o.raw,
    citation: cite(ctx, o.page, o.excerpt ?? o.raw, o.bbox ?? null, o.locator),
    confidence: Math.max(0, Math.min(1, lost ? Math.min(o.confidence, CHAPTER_NOT_FOUND_CONFIDENCE) : o.confidence)),
    method: o.method,
    hierarchyRank: ctx.doc.hierarchyRank,
    observedAt: o.observedAt ?? null,
    notes,
    precision: o.precision ?? null,
  };
  if (lost) c.chapterNotFound = lost.name;
  if (o.derivedFrom?.length) c.derivedFrom = o.derivedFrom;
  if (o.reader) c.reader = o.reader;
  if (typeof o.atFloor === 'number' && Number.isFinite(o.atFloor)) c.atFloor = o.atFloor;
  // a value worked out from doubted readings is no surer than they are
  const doubts = mergeDoubts(o.doubts, ocrReadingDoubts(o.page, o.raw, value, o.method, o.bbox), ...(o.basedOn ?? []).map((b) => (b && 'fieldKey' in b ? b.doubts : null)));
  if (doubts.length) c.doubts = doubts;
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
  /** the chapter to read: matched against the chapter title of each page */
  section?: RegExp;
  /** that chapter's usual name, for the report when the document's chapter map does not have it */
  sectionName?: string;
  maxHits?: number;
}

/**
 * A value read for a chapter the chapter map does not have is never above this confidence, which is
 * below the default low-confidence threshold: alone, it is shown as a reading to check.
 */
export const CHAPTER_NOT_FOUND_CONFIDENCE = 0.6;
/** The pages read under a heading found in the body: at most this many. */
const HEADING_RANGE_PAGES = 40;
/** A heading is a short line. */
const HEADING_MAX_CHARS = 90;
/** The front cover of an offer document and its back: never the start of a chapter. */
const COVER_PAGES = 2;

export function chapterNotFoundNote(c: ChapterNotFound): string {
  return c.searched === 'heading'
    ? `The chapter "${c.name}" is not in the chapter map of this document. This was read from the pages under a heading of that name on page ${c.page}; check it on the page.`
    : `The chapter "${c.name}" was not found in this document. This was read from a search of the whole document; check it on the page.`;
}

/** A name for a chapter pattern that was given none. */
function nameOf(re: RegExp): string {
  return re.source.replace(/\(\?[:=!]/g, '(').replace(/[\^$\\?]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * The page in the body of the document that carries the chapter's name as a heading: a short line
 * that is (little more than) the name. A chapter starts a page, so the top lines of each page are
 * tried first, in capitals and then in any case; a heading further down a page is taken only when
 * no page starts with one. The cover and the contents list are not the body: a box on the cover
 * headed "THE ISSUE" is not the chapter. Lines of the contents list and sentences that only
 * mention the chapter ("see “Risk Factors” on page 27") are not headings.
 */
export function headingPage(parsed: ParsedDocument, chapter: RegExp): number | null {
  const isHeading = (text: string, capitalsOnly: boolean): boolean => {
    const t = text.trim().replace(/\s+/g, ' ');
    if (t.length < 4 || t.length > HEADING_MAX_CHARS) return false;
    if (capitalsOnly && t !== t.toUpperCase()) return false;
    if (!/^[A-Z0-9(]/.test(t) || /[.,;]$/.test(t) || /(?:\.{2,}|…)\s*\d{1,4}$/.test(t)) return false;
    if (/[“”"]|\bpages?\s+\d/i.test(t)) return false;
    // "12. Summary of contingent liabilities", "(c) Capital structure", "SECTION IV – RISK FACTORS"
    // and a bracketed remark or footnote mark after the name: "RISK FACTORS (CONTINUED)", "THE OFFER*"
    const bare = t
      .replace(/^(?:SECTION\s+[IVXLC\d]+\s*[-–—:.]?\s*|\(?[A-Za-z0-9]{1,4}[.)]\s+)/i, '')
      .replace(/(?:\s*\([^()]*\)|\s*[:*#^])+$/, '');
    const m = chapter.exec(bare) ?? chapter.exec(t);
    if (m) return m[0].length >= bare.length * 0.6;
    // the chapter's name worded a little differently ("Summary of Offer Document"): its standard title
    const std = standardChapter(bare);
    return std !== null && chapter.test(std);
  };
  const contents = parsed.pages.filter((p) => p.pageNo <= 20 && CONTENTS_PAGE.test(p.text)).map((p) => p.pageNo);
  // the body starts after the contents list, or after the cover and its back where there is none
  const bodyFrom = contents.length ? Math.max(...contents) + 1 : COVER_PAGES + 1;
  const body = parsed.pages.filter((p) => p.pageNo >= bodyFrom);
  for (const top of [true, false]) {
    for (const capitalsOnly of [true, false]) {
      for (const p of body) {
        const lines = top ? p.lines.slice(0, HEADING_LINES) : p.lines;
        if (lines.some((ln) => isHeading(ln.text, capitalsOnly))) return p.pageNo;
      }
    }
  }
  return null;
}

/**
 * What a reader gets for a chapter the chapter map does not have: the pages under a heading of
 * that name when one is found in the body, and the whole document otherwise. The pages are copies
 * marked with the missing chapter, so every value read from them is marked too (`add`), and the
 * document keeps the list for its "Section not found" exceptions.
 */
function withoutChapter(parsed: ParsedDocument, scope: SearchScope): ParsedPage[] {
  const name = scope.sectionName ?? nameOf(scope.section!);
  const known = (parsed.chaptersNotFound ??= []);
  let lost = known.find((c) => c.name === name);
  if (!lost) {
    const page = headingPage(parsed, scope.section!);
    lost = page === null ? { name, searched: 'document' } : { name, searched: 'heading', page };
    known.push(lost);
  }
  let pages = parsed.pages;
  if (lost.searched === 'heading' && lost.page) {
    const from = lost.page;
    // to the end of the chapter the heading stands in, or to the start of the next chapter
    const inside = parsed.sections.filter((x) => from >= x.startPage && from <= x.endPage).sort((a, b) => b.level - a.level)[0];
    const next = parsed.sections.filter((x) => x.startPage > from).sort((a, b) => a.startPage - b.startPage)[0];
    const last = parsed.pages.reduce((n, p) => Math.max(n, p.pageNo), 0);
    const to = Math.min(inside ? inside.endPage : next ? next.startPage - 1 : last, from + HEADING_RANGE_PAGES - 1);
    pages = pages.filter((p) => p.pageNo >= from && p.pageNo <= to);
  }
  const mark = lost;
  return pages.map((p) => ({ ...p, chapterNotFound: mark }));
}

export function pagesIn(parsed: ParsedDocument, scope: SearchScope = {}): ParsedPage[] {
  const within = (p: ParsedPage) => {
    if (scope.pages && !scope.pages.includes(p.pageNo)) return false;
    if (scope.from !== undefined && p.pageNo < scope.from) return false;
    if (scope.to !== undefined && p.pageNo > scope.to) return false;
    return true;
  };
  if (!scope.section) return parsed.pages.filter(within);
  const section = scope.section;
  const chapter = parsed.pages.filter((p) => p.section && chapterMatches(section, p.section));
  // the chapter is in the map: its pages, as far as the rest of the scope allows
  if (chapter.length) return chapter.filter(within);
  return withoutChapter(parsed, scope).filter(within);
}

/**
 * The pages of a chapter an offer document may do without ("Summary of the Offer Document" is not
 * in every prospectus): the chapter's pages where the chapter map has it, and none where it has
 * not. Nothing is searched in its place and nothing is reported as missing, so a reader of such a
 * chapter stays silent where the document has no such chapter.
 */
export function pagesOfOptionalChapter(parsed: ParsedDocument, section: RegExp): ParsedPage[] {
  return parsed.pages.filter((p) => p.section && chapterMatches(section, p.section));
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

/**
 * A sentence in which the issuer describes itself ("We are a ...", "Our Company is engaged in ...")
 * as a reader may take it: the company is its subject, so not "... of our Company is a material
 * document for inspection" or "... believe that we are well placed", and it is about the
 * business, not about the offer documents.
 */
export function isSelfDescription(h: TextHit): boolean {
  const before = /(\S+)\s*$/.exec(h.match.input.slice(Math.max(0, h.match.index - 30), h.match.index))?.[1] ?? '';
  if (/^(?:of|in|by|to|for|with|from|on|at|as|than|that|which|whom|whose|and|or|the)$/i.test(before)) return false;
  return !/\b(?:material documents?|for inspection|(?:draft )?red herring prospectus|prospectus|offer document)\b/i.test(h.match[0]);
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

/**
 * An unfilled placeholder of an offer document: a bracket pair holding at most three characters,
 * none of them a digit ("[●]", "[•]", "[#]", "[*]", "[]", and the forms OCR gives them).
 */
const PLACEHOLDER = /\[[^\]\d]{0,3}\]/g;

/** True when the text holds a placeholder ([●]) where a figure would be. */
export function isPlaceholder(s: string): boolean {
  return new RegExp(PLACEHOLDER.source).test(s);
}

/** True when the text gives no figure but a placeholder: no digit is left once placeholders are taken out. */
export function placeholderOnly(s: string): boolean {
  return isPlaceholder(s) && !/\d/.test(s.replace(PLACEHOLDER, ''));
}

export function confidenceForPage(page: ParsedPage, base = 0.97): number {
  if (page.source === 'ocr') {
    const c = (page.ocrConfidence ?? 70) / 100;
    return Math.max(0.3, Math.min(base, c * 0.95));
  }
  return base;
}

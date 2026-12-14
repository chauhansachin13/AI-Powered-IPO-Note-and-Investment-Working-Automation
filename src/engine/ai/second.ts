// The blind second reading of single-source critical values (WP4 part 2). A critical value that
// rests on one source family is read again by the language model from the page the engine cited,
// without being told the engine's value:
//
//   which      critical, on one source family (single-source, low-confidence, or validated only
//              within one party's documents or by a check), no override, a single value that can
//              be compared, cited on a page of a public document (secondFields)
//   requests   one per cited page, at most 8 values each; a request carries the page and, for each
//              value, its name, period and unit only (blind)
//   retry      a value not found, or whose answer failed a check, is asked once more with the page
//              before and after the cited one in the same chapter
//   compare    a checked answer is compared with the engine's value strictly (secondReadingCompare):
//              two readings of the same page must give the same printed figure
//
// Nothing here changes the case. The readings are recorded in an event, and the pipeline applies
// them on every run against the value in use then.

import type { Citation, FieldRecord, FieldValue, SecondReading, SourceDocument, Unit } from '../types';
import { FIELD_MAP } from '../catalog/fields';
import { oneDigitApart } from '../resolve/reconcile';
import { aiReadable, type CorpusPage } from './corpus';
import type { AiCall } from './claude';
import { type Asked, type FillOptions, type FillReading, type FillRun, type GapRequest, runReadings } from './fill';
import type { CaseCorpus, PageHit } from './tasks';

/** "full": every eligible value (the default); "narrow": single-source, low-confidence and check-validated values only. */
export type SecondSet = 'full' | 'narrow';

/** What the selection needs of a case. */
export interface SecondCase {
  fields: Record<string, FieldRecord>;
  docs: SourceDocument[];
}

/** The page the value in use is cited on, when it is a page of a document. */
export function citedPage(f: Pick<FieldRecord, 'primary'>): { docId: string; page: number } | null {
  const c = f.primary?.citation;
  return c && typeof c.page === 'number' && c.page >= 1 ? { docId: c.docId, page: c.page } : null;
}

/**
 * A value read again: critical; on one source family (single-source, low-confidence, or validated
 * with the agreement of one party's documents or by a check, never by independent sources); no
 * override; a single value that can be compared; its reading in use cites a page of a public
 * document and is a figure, date or words printed there. Policy and exposure values are never
 * read again. Nor is a value no page prints as such: a class assigned to what is printed (an issue
 * type, an industry bucket), or a figure the engine worked out from printed parts (a sum of rows,
 * shares x price), whose parts are read again where they are critical.
 */
export function secondEligible(f: FieldRecord, docs: SourceDocument[], set: SecondSet = 'full'): boolean {
  if (f.mandatory !== 'critical' || /^(?:pol|exp)\./.test(f.fieldKey) || f.override) return false;
  if (f.unit === 'TABLE' || f.unit === 'LIST' || f.value === null || f.value === undefined) return false;
  const def = FIELD_MAP[f.fieldKey];
  if (!def || def.compare === 'none' || def.classified || f.confidentiality !== 'PUBLIC') return false;
  const p = f.primary;
  if (!p || p.method === 'derived-in-source' || p.method === 'manual' || p.derivedFrom?.length) return false;
  const oneFamily =
    f.status === 'single-source' ||
    f.status === 'low-confidence' ||
    (f.status === 'validated' && (set === 'full' ? f.agreement === 'internal' || f.agreement === undefined : f.agreement === undefined));
  if (!oneFamily) return false;
  const at = citedPage(f);
  const doc = at ? docs.find((d) => d.docId === at.docId) : undefined;
  return !!doc && aiReadable(doc);
}

/** The values to read again, in the order of the case's fields. */
export function secondFields(c: SecondCase, set: SecondSet = 'full'): FieldRecord[] {
  return Object.values(c.fields).filter((f) => secondEligible(f, c.docs, set));
}

/** What a request may say about a value: its name, period and unit (never its value or a reading). */
export const blind = (f: Asked): Asked => ({ id: f.id, fieldKey: f.fieldKey, label: f.label, period: f.period, unit: f.unit });

/** A page read as an image: one the engine read by OCR. */
export const isImagePage = (doc: Pick<SourceDocument, 'ocrPages'> | undefined, page: number): boolean => !!doc?.ocrPages.includes(page);

export interface SecondRequest extends GapRequest {
  mode: 'text' | 'image';
  /** the page the values of the request are cited on */
  cited: { docId: string; page: number };
}

const MAX_FIELDS = 8;

/**
 * The first requests: one for each cited page, at most `maxFields` values each, in the order the
 * values are given. A text page is sent as its text; a page the engine read by OCR is read from
 * its image. A value whose cited page is not among the public pages of the case is not asked.
 */
export function planSecond(corpus: CaseCorpus, fields: FieldRecord[], o: { maxFields?: number } = {}): { requests: SecondRequest[]; noPages: Asked[] } {
  const max = o.maxFields ?? MAX_FIELDS;
  const byPage = new Map<string, { cited: { docId: string; page: number }; mode: 'text' | 'image'; page: CorpusPage | undefined; fields: Asked[] }>();
  const noPages: Asked[] = [];
  for (const f of fields) {
    const at = citedPage(f);
    const page = at ? corpus.page(at.docId, at.page) : undefined;
    const doc = at ? corpus.doc(at.docId) : undefined;
    if (!at || !doc || !aiReadable(doc)) {
      noPages.push(blind(f));
      continue;
    }
    const mode = isImagePage(doc, at.page) ? 'image' : 'text';
    if (mode === 'text' && !page) {
      noPages.push(blind(f));
      continue;
    }
    const k = `${at.docId}:${at.page}`;
    const g = byPage.get(k) ?? byPage.set(k, { cited: at, mode, page, fields: [] }).get(k)!;
    g.fields.push(blind(f));
  }
  const requests: SecondRequest[] = [];
  for (const g of byPage.values())
    for (let i = 0; i < g.fields.length; i += max) {
      const pages = g.mode === 'text' && g.page ? [g.page] : [];
      requests.push({ attempt: 1, mode: g.mode, cited: g.cited, fields: g.fields.slice(i, i + max), pages, hits: [{ docId: g.cited.docId, page: g.cited.page, score: 0 }] });
    }
  return { requests, noPages };
}

/** The cited page with the page before and after it, where they are in the same document and chapter. */
export function withNeighbours(corpus: CaseCorpus, at: { docId: string; page: number }): CorpusPage[] {
  const page = corpus.page(at.docId, at.page);
  if (!page) return [];
  const near = [corpus.page(at.docId, at.page - 1), page, corpus.page(at.docId, at.page + 1)];
  return near.filter((p): p is CorpusPage => !!p && (p === page || (p.section ?? null) === (page.section ?? null)));
}

/**
 * The retry: the values of text pages that were not found or failed a check, asked again with the
 * cited page and its neighbours (withNeighbours), one request per cited page. A value read from a
 * page image is not asked again.
 */
export function planSecondRetry(corpus: CaseCorpus, again: Asked[], cited: Map<string, { docId: string; page: number; mode: 'text' | 'image' }>, o: { maxFields?: number } = {}): SecondRequest[] {
  const max = o.maxFields ?? MAX_FIELDS;
  const byPage = new Map<string, { at: { docId: string; page: number }; fields: Asked[] }>();
  for (const f of again) {
    const at = cited.get(f.id);
    if (!at || at.mode !== 'text') continue;
    const k = `${at.docId}:${at.page}`;
    (byPage.get(k) ?? byPage.set(k, { at: { docId: at.docId, page: at.page }, fields: [] }).get(k)!).fields.push(f);
  }
  const out: SecondRequest[] = [];
  for (const g of byPage.values()) {
    const pages = withNeighbours(corpus, g.at);
    if (!pages.length) continue;
    const hits: PageHit[] = pages.map((p) => ({ docId: p.docId, page: p.page, score: 0 }));
    for (let i = 0; i < g.fields.length; i += max) out.push({ attempt: 2, mode: 'text', cited: g.at, fields: g.fields.slice(i, i + max), pages, hits });
  }
  return out;
}

export interface SecondOptions extends FillOptions {
  set?: SecondSet;
}

export interface SecondRun extends FillRun {
  /** for each value read again: the page it was read from and how */
  cited: Record<string, { docId: string; page: number; mode: 'text' | 'image' }>;
}

/**
 * Read the values again. Only text pages are read here; a value cited on a page image is left
 * "not asked" with a note until the page images are read.
 */
export async function readAgain(corpus: CaseCorpus, c: SecondCase, call: AiCall, o: SecondOptions = {}): Promise<SecondRun> {
  const chosen = o.fields ?? secondFields(c, o.set);
  const plan = planSecond(corpus, chosen, o);
  const cited = new Map<string, { docId: string; page: number; mode: 'text' | 'image' }>();
  for (const r of plan.requests) for (const f of r.fields) cited.set(f.id, { ...r.cited, mode: r.mode });
  const text = plan.requests.filter((r) => r.mode === 'text');
  const asked = chosen.map(blind).filter((f) => !cited.has(f.id) || cited.get(f.id)!.mode === 'text');
  const run = await runReadings(corpus, asked, call, o, {
    first: () => ({ requests: text, noPages: plan.noPages }),
    retry: (again) => planSecondRetry(corpus, again, cited, o),
  });
  const images: FillReading[] = chosen
    .filter((f) => cited.get(f.id)?.mode === 'image')
    .map((f) => ({ fieldId: f.id, outcome: 'not-asked', result: null, attempts: 0, answered: 0, pages: [], note: 'Cited on a page read by OCR: its image is not read in this run' }));
  return { ...run, readings: [...run.readings, ...images], cited: Object.fromEntries(cited) };
}

/** A reading as the case record keeps it, with the engine's value at the time (for the audit; never sent). */
export function toSecondReading(corpus: CaseCorpus, f: FieldRecord, rd: FillReading, at: { docId: string; page: number; mode: 'text' | 'image' }): Omit<SecondReading, 'eventId' | 'at'> | null {
  const r = rd.result;
  if (!r || rd.outcome === 'not-asked' || rd.outcome === 'error') return null;
  const src = r.sources.find((s) => s.found) ?? null;
  const doc = src ? corpus.doc(src.docId) : undefined;
  const citation: Citation | null =
    src && doc && rd.outcome !== 'not-found'
      ? { docId: src.docId, fileName: doc.fileName, docType: doc.docType, page: src.page, section: corpus.page(src.docId, src.page)?.section ?? null, excerpt: src.quote.replace(/\s+/g, ' ').trim().slice(0, 500), bbox: src.bbox ?? null }
      : null;
  return {
    fieldId: f.id,
    model: r.model ?? null,
    mode: at.mode,
    page: { docId: at.docId, page: at.page },
    outcome: rd.outcome === 'checked' ? 'read' : rd.outcome,
    value: rd.outcome === 'not-found' ? null : r.value,
    unit: f.unit,
    answer: r.answer,
    printed: r.printed,
    scale: r.scale,
    checks: r.checks,
    citation,
    attempts: rd.answered,
    engineAtReading: { value: f.value, candidateId: f.primary?.id ?? null },
  };
}

// ---------------------------------------------------------------------------------------------
// The comparison
// ---------------------------------------------------------------------------------------------

export interface SecondComparison {
  /** agrees: the same printed figure; fewer-digits: the reading prints fewer digits and does not contradict; disagrees: otherwise */
  result: 'agrees' | 'fewer-digits' | 'disagrees';
  oneDigitApart: boolean;
}

/** The precision of a figure as printed: its last decimal place, times the scale it is stated in (an amount in ₹ million, a count in lakhs). */
export function printedPrecision(printed: string | null | undefined, scale: number | null | undefined): number | null {
  if (!printed) return null;
  const m = /\d[\d,]*(?:\.(\d+))?/.exec(printed);
  if (!m) return null;
  return Math.pow(10, -(m[1]?.length ?? 0)) * (scale ?? 1);
}

const AGENCY = /\b(?:CRISIL|ICRA|CARE(?:\s+Ratings)?|India\s+Ratings(?:\s+(?:&|and)\s+Research)?|IND[-\s]?RA|IND|Brickwork(?:\s+Ratings)?|BWR|Acuit[eé](?:\s+Ratings)?|Infomerics(?:\s+Valuation(?:\s+and\s+Rating)?)?|IVR|Fitch|Moody'?s|S\s*&\s*P)(?:\s+Ratings?)?\b/gi;

/**
 * A grade or a short text as compared: the agency's name and brackets taken out, spaces collapsed,
 * capitals. The grade's letters and signs stay, so "A-" and "A" differ (a looser text compare would
 * drop the signs).
 */
export function gradeText(s: string): string {
  return s.replace(AGENCY, ' ').replace(/[()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

/** A long-term grade in a rating text ("CRISIL A+/Stable" gives "A+"); a short-term grade such as "A1+" is not one. */
const GRADE = /(?:^|[^A-Z0-9])(AAA|AA|A|BBB|BB|B|C|D)\s*([+-]?)(?![A-Z0-9])/;
/** The outlook in a rating text. */
const OUTLOOK = /\b(STABLE|POSITIVE|NEGATIVE|DEVELOPING)\b/;

/**
 * A text value as a second reading compares it. A rating grade is the grade itself, with its sign,
 * and an outlook the outlook word, wherever the text prints them ("CRISIL A-/Stable" is grade "A-"
 * and outlook "STABLE"). Any other text (a name) is its letters and figures in capitals, with "Ltd"
 * and "Pvt" or "(P)" read as Limited and Private, so spacing, dots and brackets do not count.
 */
export function comparableText(fieldKey: string, s: string): string {
  const t = gradeText(s);
  if (fieldKey === 'rating.longTerm' || fieldKey === 'rating.shortTerm') {
    // grades are printed in capitals: read in the text's own case, "a rating of A+" gives "A+", not the article
    const g = GRADE.exec(s.replace(AGENCY, ' ').replace(/[()[\]{}]/g, ' '));
    return g ? g[1] + g[2] : t;
  }
  if (fieldKey === 'rating.outlook') return OUTLOOK.exec(t)?.[1] ?? t;
  return s
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/\bLTD\b\.?/g, 'LIMITED')
    .replace(/\bPVT\b\.?|\(P\)/g, 'PRIVATE')
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Compare a checked second reading with the engine's value, strictly: two readings of the same page
 * must give the same printed figure, so neither the field's tolerance nor another document's
 * rounding applies.
 * - A figure printed to the engine reading's precision or finer agrees when it is within half the
 *   engine's last place; one printed with fewer digits disagrees only when it is more than half its
 *   own last place away, and otherwise is consistent, not an agreement.
 * - A value with no printed precision (a share count) must be equal. A date must be the same date;
 *   a grade or a text the same words (gradeText).
 */
export function secondReadingCompare(engine: { value: FieldValue; precision?: number | null }, ai: { value: FieldValue; printed?: string | null; scale?: number | null }, unit: Unit, fieldKey = ''): SecondComparison {
  const e = engine.value;
  const a = ai.value;
  if (typeof e === 'number' && typeof a === 'number') {
    const pe = engine.precision ?? null;
    const pa = printedPrecision(ai.printed, ai.scale);
    const d = Math.abs(e - a);
    const eps = 1e-9 * Math.max(1, Math.abs(e));
    const apart = oneDigitApart(e, a);
    if (pe === null || pe <= 0) return { result: d <= eps ? 'agrees' : 'disagrees', oneDigitApart: apart };
    if (pa === null || pa <= pe * (1 + 1e-9)) return { result: d <= 0.5 * pe + eps ? 'agrees' : 'disagrees', oneDigitApart: apart };
    return { result: d > 0.5 * pa + eps ? 'disagrees' : 'fewer-digits', oneDigitApart: apart };
  }
  if (unit === 'DATE') return { result: e === a ? 'agrees' : 'disagrees', oneDigitApart: false };
  if (typeof e === 'string' && typeof a === 'string') return { result: comparableText(fieldKey, e) === comparableText(fieldKey, a) ? 'agrees' : 'disagrees', oneDigitApart: false };
  return { result: 'disagrees', oneDigitApart: false };
}

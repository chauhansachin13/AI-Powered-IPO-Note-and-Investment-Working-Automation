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
//   images     a value the engine read by OCR is read from the page image (2 x 2 tiles, each sent
//              with oversized_image 'error', so a tile is never shrunk unseen), with the words
//              printed next to the figure; there is no passage to check it against, so the
//              pipeline weighs a disagreement by the cross-checks (applySecondReadings)
//
// Nothing here changes the case. The readings are recorded in an event, and the pipeline applies
// them on every run against the value in use then.

import type { Citation, FieldRecord, FieldValue, ReviewEvent, ReviewEventType, SecondReading, SourceDocument } from '../types';
import { citedPage, type SecondCase, type SecondSet, secondFields } from '../resolve/secondReading';
import { aiReadable, type CorpusPage } from './corpus';
import type { AiCall, AiContent } from './claude';
import { type Asked, type FillOptions, type FillReading, type FillRun, type GapRequest, runReadings } from './fill';
import { type CaseCorpus, type FindCheck, type FindResult, type PageHit, NOT_FOUND, answerLines, findItem, findValues, meta, numberIn, rangeAt } from './tasks';
import { canonicalFigure, datesIn, figuresIn, moneyScale, parseDate } from './text';

export * from '../resolve/secondReading';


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
      requests.push({ attempt: 1, mode: g.mode, cited: g.cited, fields: g.fields.slice(i, i + max), pages, hits: [{ docId: g.cited.docId, page: g.cited.page, score: 0 }], ...(g.mode === 'image' ? { imageTokens: TILES * TILE_TOKENS } : {}) });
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
  /** the page images of a scanned page, as tiles (the platform renders them); without it, values on scanned pages are not asked */
  pageImages?: PageImages;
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
  const images = o.pageImages ?? null;
  const sent = plan.requests.filter((r) => r.mode === 'text' || images);
  const asked = chosen.map(blind).filter((f) => !cited.has(f.id) || cited.get(f.id)!.mode === 'text' || images);
  const run = await runReadings(corpus, asked, call, o, {
    first: () => ({ requests: sent, noPages: plan.noPages }),
    retry: (again) => planSecondRetry(corpus, again, cited, o),
    send: (r, c, signal) => ((r as SecondRequest).mode === 'image' ? readImage(corpus, r as SecondRequest, images!, c, signal) : findValues(corpus, r.pages, r.hits, r.fields, c, { signal })),
  });
  const unread: FillReading[] = images
    ? []
    : chosen
        .filter((f) => cited.get(f.id)?.mode === 'image')
        .map((f) => ({ fieldId: f.id, outcome: 'not-asked', result: null, attempts: 0, answered: 0, pages: [], note: 'Cited on a page read by OCR: no page images in this run' }));
  return { ...run, readings: [...run.readings, ...unread], cited: Object.fromEntries(cited) };
}

/** A reading as the case record keeps it, with the engine's value at the time (for the audit; never sent). */
export function toSecondReading(corpus: CaseCorpus, f: FieldRecord, rd: FillReading, at: { docId: string; page: number; mode: 'text' | 'image' }): Omit<SecondReading, 'eventId' | 'at'> | null {
  const r = rd.result;
  if (!r || rd.outcome === 'not-asked' || rd.outcome === 'error') return null;
  const src = r.sources.find((s) => s.found) ?? null;
  const doc = corpus.doc(src?.docId ?? at.docId);
  const quote = r.quote?.replace(/\s+/g, ' ').trim().slice(0, 500) || null;
  // a text reading cites its passage; an image reading its page and the words it says are printed next to the figure
  const citation: Citation | null =
    rd.outcome === 'not-found' || !doc
      ? null
      : at.mode === 'image'
        ? quote
          ? { docId: at.docId, fileName: doc.fileName, docType: doc.docType, page: at.page, section: corpus.page(at.docId, at.page)?.section ?? null, excerpt: quote, bbox: null, locator: 'read from the page image' }
          : null
        : src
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
    ...(at.mode === 'image' ? { quote } : {}),
    attempts: rd.answered,
    engineAtReading: { value: f.value, candidateId: f.primary?.id ?? null },
  };
}

// ---------------------------------------------------------------------------------------------
// The record of a run, and acceptance
// ---------------------------------------------------------------------------------------------

type EventFields = Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>>;

/** Who read: the real model, or the stand-in of the tests and of runs without an API key. */
export type SecondReader = 'model' | 'stand-in';

/**
 * The event that records a second-reading run: every reading it made (the engine's value at the
 * time beside each, for the audit), the requests, the tokens and the spend. Unlike gap filling it
 * moves the case version: the pipeline applies the readings on every run.
 */
export function secondReadingsEvent(corpus: CaseCorpus, c: Pick<SecondCase, 'fields'>, run: SecondRun, caseId: string, o: { reader?: SecondReader; effort?: string | null; batch?: string | null } = {}): { type: ReviewEventType; fields: EventFields } {
  const readings = run.readings
    .map((rd) => (c.fields[rd.fieldId] && run.cited[rd.fieldId] ? toSecondReading(corpus, c.fields[rd.fieldId], rd, run.cited[rd.fieldId]) : null))
    .filter((x): x is Omit<SecondReading, 'eventId' | 'at'> => !!x);
  const p = run.progress;
  const count = (o: SecondReading['outcome']) => readings.filter((r) => r.outcome === o).length;
  const failed = run.readings.filter((rd) => rd.outcome === 'error');
  const notAsked = run.readings.length - readings.length - failed.length;
  return {
    type: 'second-readings-recorded',
    fields: {
      target: { kind: 'case', id: caseId },
      reason: `Second AI reading of ${run.readings.length} single-source critical value${run.readings.length === 1 ? '' : 's'}: ${count('read')} read and checked, ${count('failed-check')} failed a check, ${count('not-found')} not found${failed.length ? `, ${failed.length} not read: the request failed (${failed[0].note ?? 'error'})` : ''}${notAsked ? `, ${notAsked} not asked` : ''}${p.stopped ? ` (stopped: ${p.stopped === 'cost-limit' ? 'cost limit' : p.stopped})` : ''}`,
      payload: {
        ai: { task: 'second-reading', model: run.model, effort: o.effort ?? null, batch: o.batch ?? null, reader: o.reader ?? 'model', usage: { inputTokens: p.inputTokens, outputTokens: p.outputTokens }, costUsd: p.costUsd },
        readings,
        requests: run.requests.length,
        elapsedMs: p.elapsedMs,
        stopped: p.stopped,
      },
    },
  };
}

/** A field whose second reading disagrees with its value: a conflict a person resolves. */
export const secondConflict = (f: FieldRecord): boolean => f.status === 'conflict' && f.secondReading?.effect === 'conflict' && !f.override;

/**
 * A second reading of a page image that disagrees with the engine and that no check could settle:
 * the engine's value stays in use, and a person decides between the two.
 */
export const secondUnconfirmed = (f: FieldRecord): boolean => f.secondReading?.effect === 'unconfirmed' && f.secondReading.reading.value !== null && !f.override;

/**
 * The event that uses the value of a disagreeing second reading: an analyst input that keeps the
 * reading's page and quote (read from the page image, for an image reading). Keeping the engine's
 * value is a 'conflict-resolved' event with its candidate, as for any conflict.
 */
export function useSecondReadingEvent(f: FieldRecord, reason: string, sourceLabel: (c: Citation) => string): { type: ReviewEventType; fields: EventFields } | null {
  const rd = f.secondReading?.reading;
  if (!(secondConflict(f) || secondUnconfirmed(f)) || !rd || rd.value === null) return null;
  // a text reading cites its passage; an image reading its page and the words printed next to the figure ("read from the page image")
  const citation = rd.citation;
  if (!citation) return null;
  return {
    type: 'analyst-input',
    fields: {
      target: { kind: 'field', id: f.id },
      before: f.value,
      after: rd.value,
      reason,
      source: `${sourceLabel(citation)} (second AI reading${rd.mode === 'image' ? ' of the page image' : ''}, checked against the page)`,
      payload: { unit: f.unit, ai: { model: rd.model, task: 'second-reading', readingEventId: rd.eventId, batch: null, value: rd.value, citation, checks: rd.checks.length } },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Page images
// ---------------------------------------------------------------------------------------------

/** One tile of a page image, base64-encoded. */
export interface PageTile {
  mediaType: 'image/jpeg' | 'image/png';
  data: string;
}

/** The tiles of a page image, in reading order (left to right, top to bottom); the platform renders them. */
export type PageImages = (docId: string, page: number) => Promise<PageTile[]>;

/**
 * The largest image a model of the high-resolution tier (the models with a list price here) reads
 * without scaling it down: 2,576 pixels on the long edge, rounded up to whole 28-pixel blocks, and
 * 4,784 visual tokens, one for each block. Every tile is sent with oversized_image: 'error', so a
 * larger one is refused by the API, never read smaller without notice: pageImageScale keeps each
 * tile within this.
 */
export const IMAGE_LIMIT = { edge: 2576, tokens: 4784 } as const;
const BLOCK = 28;
export const imageTokens = (w: number, h: number): number => Math.ceil(w / BLOCK) * Math.ceil(h / BLOCK);
export const fitsImageLimit = (w: number, h: number): boolean => Math.ceil(w / BLOCK) * BLOCK <= IMAGE_LIMIT.edge && Math.ceil(h / BLOCK) * BLOCK <= IMAGE_LIMIT.edge && imageTokens(w, h) <= IMAGE_LIMIT.tokens;

/** Tiles a page is cut into (2 x 2), and the input tokens one is counted at in a plan: the most a tile can take. */
export const TILES = 4;
export const TILE_TOKENS = IMAGE_LIMIT.tokens;
/** The page is rendered as for OCR: 2,600 pixels wide, at a scale between 1 and 4. */
export const IMAGE_WIDTH = 2600;
export const imageScale = (pageWidthPt: number): number => Math.max(1, Math.min(4, IMAGE_WIDTH / pageWidthPt));

/**
 * The scale a page is rendered at for the second reading: as for OCR (imageScale), and smaller
 * when a tile of a page of that shape (a tall strip, a large sheet) would not fit IMAGE_LIMIT.
 */
export function pageImageScale(widthPt: number, heightPt: number): number {
  const fit = (s: number) => tileBoxes(Math.ceil(widthPt * s), Math.ceil(heightPt * s)).every((t) => fitsImageLimit(t.w, t.h));
  let s = imageScale(widthPt);
  if (fit(s)) return s;
  // the largest scale that fits, to a thousandth: the lower end always fits (a page a few pixels across)
  let lo = 0;
  let hi = s;
  while (hi - lo > s / 1000) {
    const mid = (lo + hi) / 2;
    if (fit(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The 2 x 2 tiles of an image, each overlapping its neighbours by `overlap` pixels, so a line cut at a tile's edge is whole in the next. */
export function tileBoxes(width: number, height: number, overlap = 48): { x: number; y: number; w: number; h: number }[] {
  const half = (n: number) => Math.ceil(n / 2);
  const cols = [
    [0, Math.min(width, half(width) + overlap)],
    [Math.max(0, half(width) - overlap), width],
  ];
  const rows = [
    [0, Math.min(height, half(height) + overlap)],
    [Math.max(0, half(height) - overlap), height],
  ];
  return rows.flatMap(([y0, y1]) => cols.map(([x0, x1]) => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 })));
}

export const IMAGE_SYSTEM = `You help an analyst on the debt capital markets desk of an Indian bank read the public offer documents of an IPO. You are shown one page of such a document as an image, in parts that overlap; each part is named before it.

You look for several values on the page and answer each one on its own, in a fixed numbered form. Copy every figure exactly as printed. Never calculate a value from other figures, and never take a figure for another period, entity or class of shares: if the page does not state a value asked for, its answer is NOT FOUND.`;

export function imagePrompt(fields: Asked[]): string {
  return [
    `Find each of these ${fields.length} value${fields.length === 1 ? '' : 's'} on the page shown in the images.`,
    '',
    ...fields.map((f, i) => `${i + 1}. ${findItem(f)}`),
    '',
    'Answer every number of the list with exactly these three lines, in the order of the list, and write nothing else:',
    'N. value: the value exactly as printed, or NOT FOUND',
    'N. unit: the unit or scale as printed (for example ₹ million, ₹ crore, %, ₹ per share, equity shares), or none',
    'N. quote: the words printed on the same line as the figure, the figure included, exactly as printed',
    '',
    'N is the number of the value in the list, so the first three lines begin "1. value:", "1. unit:" and "1. quote:". After "value:" write only the value as printed ("1. value: <the figure as printed>"). If the page prints a range, give only the end that is asked for.',
  ].join('\n');
}

/** The content of an image request: each tile after a line naming it (the page's source key, kind and page, no date), then the question. */
export function imageContent(corpus: CaseCorpus, at: { docId: string; page: number }, tiles: PageTile[], fields: Asked[]): AiContent[] {
  const title = corpus.title(at.docId, at.page);
  return [
    ...tiles.flatMap((t, i): AiContent[] => [
      { type: 'text', text: `${title} (image, part ${i + 1} of ${tiles.length})` },
      { type: 'image', source: { type: 'base64', media_type: t.mediaType, data: t.data }, transformations: { oversized_image: 'error' } },
    ]),
    { type: 'text', text: imagePrompt(fields) },
  ];
}

const IMAGE_LINE = /^(\d{1,2})\s*[.):]?\s*(value|unit|quote)\b/;

/** Read the values of one scanned page from its image. */
export async function readImage(corpus: CaseCorpus, r: SecondRequest, images: PageImages, call: AiCall, signal?: AbortSignal): Promise<FindResult[]> {
  const tiles = await images(r.cited.docId, r.cited.page);
  if (!tiles.length) throw new Error(`No image of ${corpus.title(r.cited.docId, r.cited.page)}`);
  const reply = await call({ task: 'image', system: IMAGE_SYSTEM, content: imageContent(corpus, r.cited, tiles, r.fields), signal });
  const answered: { value?: string; unit?: string; quote?: string }[] = r.fields.map(() => ({}));
  let last: (typeof answered)[number] | undefined;
  for (const l of answerLines(reply)) {
    const m = IMAGE_LINE.exec(l.name);
    const part = (m?.[2] ?? /^(value|unit|quote)\b/.exec(l.name)?.[1]) as 'value' | 'unit' | 'quote' | undefined;
    if (m) last = answered[+m[1] - 1];
    else if (r.fields.length === 1 && part) last = answered[0];
    if (!last || !part) continue;
    if (last[part] === undefined) last[part] = l.value;
  }
  const base = meta(reply, r.hits);
  return r.fields.map((f, i) => ({ ...base, fieldId: f.id, ...checkImageAnswer(f, answered[i]) }));
}

/**
 * The checks an image answer can go through: one value (not a range), readable in the field's
 * unit, with the words printed next to it given and holding the figure, and for an amount a scale
 * stated. Nothing can be checked against the page itself; the pipeline weighs a disagreement by
 * the cross-checks.
 */
export function checkImageAnswer(f: Pick<Asked, 'unit'>, a: { value?: string; unit?: string; quote?: string }): Omit<FindResult, keyof ReturnType<typeof meta> | 'fieldId'> {
  const answer = { value: a.value ?? null, unit: a.unit ?? null, where: a.quote ?? null };
  const quote = a.quote?.trim() || null;
  const none = { answer, found: false, value: null, printed: null, scale: null, sources: [], checks: [], verified: false, quote };
  const v = a.value?.trim() ?? '';
  if (!v || NOT_FOUND.test(v)) return none;
  const checks: FindCheck[] = [];
  checks.push(quote ? { ok: true, text: 'The answer quotes the words printed next to the figure (read from the page image)' } : { ok: false, text: 'The answer quotes no words printed next to the figure' });
  let value: FieldValue = null;
  let printed: string | null = null;
  let scale: number | null = null;
  if (f.unit === 'DATE') {
    const dates = datesIn(v);
    printed = dates[0]?.raw ?? v;
    const iso = dates.length > 1 ? null : dates[0]?.iso ?? parseDate(v);
    if (dates.length > 1) checks.push({ ok: false, text: `The value line gives more than one date (${dates.map((d) => d.raw).join(', ')}), not one value` });
    else if (!iso) checks.push({ ok: false, text: `"${v}" is not a date VeriIPO can read` });
    else {
      value = iso;
      const inQuote = !!quote && datesIn(quote).some((d) => d.iso === iso);
      checks.push(inQuote ? { ok: true, text: `The date ${printed} is in the words quoted` } : { ok: false, text: `The date ${printed} is not in the words quoted` });
    }
  } else if (f.unit === 'TEXT') {
    value = v;
    printed = v;
  } else {
    const num = numberIn(v);
    const range = num ? rangeAt(v, num.raw) : null;
    if (!num) checks.push({ ok: false, text: `"${v}" contains no figure` });
    else if (range) {
      printed = range;
      checks.push({ ok: false, text: `The value line gives a range (${range}), not one value` });
    } else {
      printed = num.raw;
      const inQuote = !!quote && figuresIn(quote).some((x) => x.canon === canonicalFigure(num.raw));
      checks.push(inQuote ? { ok: true, text: `The figure ${num.raw} is in the words quoted` } : { ok: false, text: `The figure ${num.raw} is not in the words quoted` });
      const stated = [a.unit, v].map((x) => moneyScale(x)).find((x): x is number => x !== null && (f.unit === 'INR' || x > 1)) ?? null;
      if (f.unit === 'INR') {
        if (stated === null) checks.push({ ok: false, text: 'The answer gives no scale for the amount' });
        else checks.push({ ok: true, text: `Scale: ${stated === 1 ? '₹' : `₹ ${{ 1e5: 'lakh', 1e6: 'million', 1e7: 'crore', 1e9: 'billion' }[stated] ?? stated}`}, as read from the page image` });
        scale = stated ?? 1;
        value = Math.round(num.n * scale * 100) / 100;
      } else if (f.unit === 'SHARES' || f.unit === 'COUNT') {
        if (stated !== null) scale = stated;
        value = Math.round(num.n * (stated ?? 1));
      } else value = num.n;
    }
  }
  const verified = checks.every((c) => c.ok) && value !== null;
  return { answer, found: true, value, printed, scale, sources: [], checks, verified, quote };
}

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

import type { Citation, FieldRecord, ReviewEvent, ReviewEventType, SecondReading, SourceDocument } from '../types';
import { citedPage, type SecondCase, type SecondSet, secondFields } from '../resolve/secondReading';
import { aiReadable, type CorpusPage } from './corpus';
import type { AiCall } from './claude';
import { type Asked, type FillOptions, type FillReading, type FillRun, type GapRequest, runReadings } from './fill';
import type { CaseCorpus, PageHit } from './tasks';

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
 * The event that uses the value of a disagreeing second reading: an analyst input that keeps the
 * reading's page and quote (read from the page image, for an image reading). Keeping the engine's
 * value is a 'conflict-resolved' event with its candidate, as for any conflict.
 */
export function useSecondReadingEvent(f: FieldRecord, reason: string, sourceLabel: (c: Citation) => string): { type: ReviewEventType; fields: EventFields } | null {
  const rd = f.secondReading?.reading;
  if (!secondConflict(f) || !rd || rd.value === null) return null;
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

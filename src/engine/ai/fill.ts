// "Fill gaps with AI" for a whole case. After the engine has run, every critical value it left
// empty, and every other empty value the IC note shows, is looked for in the public pages by the
// language model, in as few requests as the pages allow:
//
//   pages      the field's chapter first (from the document's chapter map) and the pages where the
//              same field was read for another period, then the page search (tasks.ts findPages)
//   requests   fields whose pages overlap are asked together; several requests run at one time
//   checks     every answer goes through the checks of the one-field lookup, and for a field with
//              a period, the period check (periodCheck.ts)
//   retry      a field that was not found, or whose answer failed a check, is asked once more with
//              the pages of its whole chapter and the next pages of the search
//   cost       the spend is counted from the token counts of the replies; no request is sent once
//              the next one could take the run past the limit
//
// Nothing here changes the case. A reading that passed every check is a suggestion for a person
// to accept; one that failed stays with its field's exception, with the model's answer shown.

import type { AiReading, Citation, FieldRecord, ReviewEvent, ReviewEventType } from '../types';
import { templateFor } from '../note/templates';
import { AccessIndex, type AccessSource } from '../security/access';
import { type AiCall, AiError } from './claude';
import type { CorpusPage } from './corpus';
import { type CaseCorpus, type FindResult, type PageHit, type SectionRef, findPages, findValues, findable, inPlace, rankPages, sectionFor } from './tasks';

/** What a gap-filling run needs of the case: its fields, the note that uses them, and what levels them. */
export type FillCase = AccessSource & { params: { board: Parameters<typeof templateFor>[0] }; note: { sections: { fieldRefs?: string[] }[] } };

/**
 * The values to look for: every missing critical field, then the missing non-critical fields the
 * IC note shows (as a fact of a section, a row of one of its tables or an input of one of its
 * calculations). Only public fields with a single value: lists and tables are entered by hand, and
 * a value that comes from an internal document is never asked of a model.
 */
export function gapFields(c: FillCase): FieldRecord[] {
  const idx = new AccessIndex(c);
  const used = new Set<string>(c.note.sections.flatMap((s) => s.fieldRefs ?? []));
  for (const spec of templateFor(c.params.board).sections) for (const key of spec.facts) used.add(key);
  const open = Object.values(c.fields).filter((f) => f.status === 'missing' && findable(f) && idx.field(f.id) === 'PUBLIC');
  return [...open.filter((f) => f.mandatory === 'critical'), ...open.filter((f) => f.mandatory === 'non-critical' && used.has(f.id))];
}

export interface GapRequest {
  attempt: 1 | 2;
  fields: FieldRecord[];
  pages: CorpusPage[];
  hits: PageHit[];
}

export interface PlanOptions {
  /** pages picked for one field on the first attempt */
  k?: number;
  /** values asked in one request, at most */
  maxFields?: number;
  /** pages sent in one first-attempt request, at most */
  maxPages?: number;
  /** pages of the field's chapter sent on the retry, at most */
  retrySectionPages?: number;
  /** pages of the search added to them on the retry */
  retryNextPages?: number;
}

const PLAN: Required<PlanOptions> = { k: 6, maxFields: 8, maxPages: 14, retrySectionPages: 24, retryNextPages: 6 };

const siblingsOf = (f: FieldRecord, fields: Record<string, FieldRecord>) => Object.values(fields).filter((x) => x.fieldKey === f.fieldKey && x.id !== f.id);

/** A text answer is a sentence or two with its own figure check: it is asked on its own. */
const groupable = (f: FieldRecord) => f.unit !== 'TEXT';

interface Open {
  fields: FieldRecord[];
  pages: CorpusPage[];
  hits: PageHit[];
  groupable: boolean;
  key?: string;
}

function addPages(g: Open, pages: CorpusPage[], hits: PageHit[]) {
  pages.forEach((p, i) => {
    if (g.pages.includes(p)) return;
    g.pages.push(p);
    g.hits.push(hits[i] ?? { docId: p.docId, page: p.page, score: 0 });
  });
}

/**
 * The first requests: each field's pages are picked (its chapter and known pages first, then the
 * search), and a field joins a request already planned when at least half of its pages are in it
 * and the request stays within its limits. Fields are taken in the order given, so the plan is the
 * same every time for the same case.
 */
export function planRequests(corpus: CaseCorpus, gaps: FieldRecord[], fields: Record<string, FieldRecord>, o: PlanOptions = {}): { requests: GapRequest[]; noPages: FieldRecord[] } {
  const opt = { ...PLAN, ...o };
  const open: Open[] = [];
  const noPages: FieldRecord[] = [];
  for (const f of gaps) {
    const sel = findPages(corpus, f, siblingsOf(f, fields), opt.k, sectionFor(corpus, f, fields));
    if (!sel.pages.length) {
      noPages.push(f);
      continue;
    }
    const shared = (g: Open) => sel.pages.filter((p) => g.pages.includes(p)).length;
    const fits = (g: Open) => g.groupable && g.fields.length < opt.maxFields && shared(g) * 2 >= sel.pages.length && g.pages.length + sel.pages.length - shared(g) <= opt.maxPages;
    let g = groupable(f) ? open.find(fits) : undefined;
    if (!g) {
      g = { fields: [], pages: [], hits: [], groupable: groupable(f) };
      open.push(g);
    }
    g.fields.push(f);
    addPages(g, sel.pages, sel.hits);
  }
  return { requests: open.map((g) => ({ attempt: 1 as const, fields: g.fields, pages: g.pages, hits: g.hits })), noPages };
}

/**
 * The retry of the fields that were not found or failed a check: the pages of the field's whole
 * chapter (the best-ranked of them when the chapter is longer than the limit, in page order), then
 * the next pages of the search that the first request did not send. Fields with the same chapter
 * are asked together.
 */
export function planRetry(corpus: CaseCorpus, again: FieldRecord[], fields: Record<string, FieldRecord>, sent: Map<string, CorpusPage[]>, o: PlanOptions = {}): GapRequest[] {
  const opt = { ...PLAN, ...o };
  const open: Open[] = [];
  for (const f of again) {
    const ranked = rankPages(corpus, f);
    const place = new Map(ranked.map((h, i) => [corpus.pages[h.i], i]));
    const sec: SectionRef | null = sectionFor(corpus, f, fields);
    let chapter = sec ? corpus.pages.filter(inPlace(sec)) : [];
    if (chapter.length > opt.retrySectionPages) {
      const best = [...chapter].sort((a, b) => (place.get(a) ?? Infinity) - (place.get(b) ?? Infinity)).slice(0, opt.retrySectionPages);
      chapter = chapter.filter((p) => best.includes(p));
    }
    const before = sent.get(f.id) ?? [];
    const next = ranked.map((h) => corpus.pages[h.i]).filter((p) => !chapter.includes(p) && !before.includes(p)).slice(0, opt.retryNextPages);
    const pages = [...chapter, ...next];
    if (!pages.length) continue;
    const hits = pages.map((p) => ({ docId: p.docId, page: p.page, score: 0 }));
    const key = `${sec ? `${sec.docId}|${sec.section ?? ''}` : '-'}`;
    let g = groupable(f) && sec ? open.find((x) => x.groupable && x.key === key && x.fields.length < opt.maxFields) : undefined;
    if (!g) {
      g = { fields: [], pages: [], hits: [], groupable: groupable(f), key };
      open.push(g);
    }
    g.fields.push(f);
    addPages(g, pages, hits);
  }
  return open.map((g) => ({ attempt: 2 as const, fields: g.fields, pages: g.pages, hits: g.hits }));
}

// ---------------------------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------------------------

/** Published list prices in US$ per million tokens (input, output). Another model: pass the price. */
export const PRICES: Record<string, [number, number]> = { 'claude-opus-5-5': [4, 20] };

export function costUsd(usage: { inputTokens: number; outputTokens: number }, price: [number, number] | null | undefined): number | null {
  return price ? (usage.inputTokens * price[0] + usage.outputTokens * price[1]) / 1e6 : null;
}

/**
 * What a request may use, before it is sent: its pages and question at three characters a token
 * (tables of figures take more tokens than prose), and room for the answer and the model's
 * thinking. It is used for the plan shown before a run and for the cost limit, never for the
 * spend reported after it, which comes from the token counts of the replies.
 */
export function estimateTokens(r: Pick<GapRequest, 'fields' | 'pages'>): { inputTokens: number; outputTokens: number } {
  const chars = r.pages.reduce((a, p) => a + p.text.length + 120, 0) + 900 + r.fields.length * 260;
  return { inputTokens: Math.ceil(chars / 3), outputTokens: 2000 + 400 * r.fields.length };
}

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

export type ReadingOutcome = 'checked' | 'failed-check' | 'not-found' | 'not-asked' | 'error';

export interface FillReading {
  fieldId: string;
  outcome: ReadingOutcome;
  /** the answer kept: the one that passed, or else the last answer that gave a value */
  result: FindResult | null;
  /** requests this field was part of */
  attempts: number;
  /** why it was not asked, or the error of its request */
  note?: string;
}

export interface FillProgress {
  fields: number;
  requestsPlanned: number;
  requestsDone: number;
  checked: number;
  failedCheck: number;
  notFound: number;
  inputTokens: number;
  outputTokens: number;
  /** spend so far by the token counts of the replies; null when the model's price is not known */
  costUsd: number | null;
  elapsedMs: number;
  /** set when the run ended early */
  stopped: null | 'cost-limit' | 'stopped' | 'error';
  message?: string;
}

export interface FillRun {
  at: string;
  model: string | null;
  readings: FillReading[];
  progress: FillProgress;
  requests: { attempt: 1 | 2; fieldIds: string[]; pages: PageHit[]; inputTokens: number; outputTokens: number; ms: number; error?: string }[];
}

export interface FillOptions extends PlanOptions {
  /** requests in flight at one time (default 4) */
  parallel?: number;
  /** no request is sent once the spend so far plus the estimate of the requests in flight and the next one passes this (US$) */
  costLimitUsd?: number | null;
  /** US$ per million tokens (input, output); without it the spend is not known and the limit cannot apply */
  price?: [number, number] | null;
  /** the fields to look for; the case's gaps (gapFields) when not given */
  fields?: FieldRecord[];
  retry?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: FillProgress) => void;
  now?: () => number;
}

/** Errors that will repeat on every request: the run stops at the first. */
const FATAL = new Set(['no-key', 'auth', 'permission', 'not-found']);

const outcomeOf = (r: FindResult): ReadingOutcome => (r.verified ? 'checked' : r.found ? 'failed-check' : 'not-found');

export async function fillGaps(corpus: CaseCorpus, c: FillCase, call: AiCall, o: FillOptions = {}): Promise<FillRun> {
  const now = o.now ?? (() => Date.now());
  const t0 = now();
  const gaps = o.fields ?? gapFields(c);
  const price = o.price ?? null;
  const limit = price && o.costLimitUsd != null ? o.costLimitUsd : null;
  const readings = new Map<string, FillReading>(gaps.map((f) => [f.id, { fieldId: f.id, outcome: 'not-asked' as ReadingOutcome, result: null, attempts: 0 }]));
  const sent = new Map<string, CorpusPage[]>();
  const requests: FillRun['requests'] = [];
  const progress: FillProgress = { fields: gaps.length, requestsPlanned: 0, requestsDone: 0, checked: 0, failedCheck: 0, notFound: 0, inputTokens: 0, outputTokens: 0, costUsd: price ? 0 : null, elapsedMs: 0, stopped: null };
  let model: string | null = null;
  let inFlight = 0; // estimated US$ of the requests sent and not yet answered

  const tally = () => {
    const all = [...readings.values()];
    progress.checked = all.filter((r) => r.outcome === 'checked').length;
    progress.failedCheck = all.filter((r) => r.outcome === 'failed-check').length;
    progress.notFound = all.filter((r) => r.outcome === 'not-found').length;
    progress.costUsd = costUsd(progress, price);
    progress.elapsedMs = now() - t0;
    o.onProgress?.({ ...progress });
  };
  const stop = (why: NonNullable<FillProgress['stopped']>, message?: string) => {
    if (progress.stopped) return;
    progress.stopped = why;
    progress.message = message;
  };

  const run = async (plan: GapRequest[]) => {
    progress.requestsPlanned += plan.length;
    tally();
    let next = 0;
    const worker = async () => {
      for (;;) {
        if (progress.stopped || next >= plan.length) return;
        if (o.signal?.aborted) return stop('stopped');
        const r = plan[next];
        const est = costUsd(estimateTokens(r), price) ?? 0;
        if (limit !== null && (progress.costUsd ?? 0) + inFlight + est > limit) return stop('cost-limit', `The cost limit of US$${limit.toFixed(2)} would be passed by the next request`);
        next++;
        inFlight += est;
        const started = now();
        for (const f of r.fields) {
          const rd = readings.get(f.id)!;
          rd.attempts++;
          sent.set(f.id, [...(sent.get(f.id) ?? []), ...r.pages]);
        }
        try {
          const out = await findValues(corpus, r.pages, r.hits, r.fields, call, { signal: o.signal });
          const usage = out[0]?.usage ?? { inputTokens: 0, outputTokens: 0 };
          model = out[0]?.model ?? model;
          progress.inputTokens += usage.inputTokens;
          progress.outputTokens += usage.outputTokens;
          requests.push({ attempt: r.attempt, fieldIds: r.fields.map((f) => f.id), pages: r.hits, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, ms: now() - started });
          for (const res of out) {
            const rd = readings.get(res.fieldId)!;
            const outcome = outcomeOf(res);
            // an answer that passed stays; otherwise the last answer that gave a value is the one shown
            if (rd.outcome === 'checked') continue;
            if (outcome === 'not-found' && rd.result?.found) continue;
            rd.outcome = outcome;
            rd.result = res;
            delete rd.note;
          }
        } catch (e) {
          const err = e instanceof AiError ? e : new AiError('other', String((e as Error)?.message ?? e));
          requests.push({ attempt: r.attempt, fieldIds: r.fields.map((f) => f.id), pages: r.hits, inputTokens: 0, outputTokens: 0, ms: now() - started, error: err.message });
          for (const f of r.fields) {
            const rd = readings.get(f.id)!;
            if (rd.result) continue;
            rd.outcome = err.kind === 'aborted' ? 'not-asked' : 'error';
            rd.note = err.message;
          }
          if (err.kind === 'aborted') stop('stopped');
          else if (FATAL.has(err.kind)) stop('error', err.message);
        } finally {
          inFlight -= est;
          progress.requestsDone++;
          tally();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(o.parallel ?? 4, plan.length)) }, worker));
  };

  const first = planRequests(corpus, gaps, c.fields, o);
  for (const f of first.noPages) readings.get(f.id)!.note = 'No public page matches this field';
  await run(first.requests);
  if (o.retry !== false && !progress.stopped) {
    const again = gaps.filter((f) => ['not-found', 'failed-check'].includes(readings.get(f.id)!.outcome));
    await run(planRetry(corpus, again, c.fields, sent, o));
  }
  if (progress.stopped) for (const rd of readings.values()) if (rd.outcome === 'not-asked' && !rd.note) rd.note = progress.stopped === 'cost-limit' ? 'Not asked: the cost limit was reached' : progress.stopped === 'stopped' ? 'Not asked: the run was stopped' : `Not asked: ${progress.message ?? 'the run ended on an error'}`;
  tally();
  return { at: new Date().toISOString(), model, readings: gaps.map((f) => readings.get(f.id)!), progress: { ...progress }, requests };
}

// ---------------------------------------------------------------------------------------------
// The record of a run, and acceptance
// ---------------------------------------------------------------------------------------------

type EventFields = Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>>;

/**
 * A reading as the case record keeps it. The citation is the passage the value was traced to (the
 * checks put it first): its document, page, quoted words and place on the page. A field that was
 * not asked, or whose request failed, leaves no reading.
 */
export function toAiReading(corpus: CaseCorpus, f: FieldRecord, rd: FillReading): Omit<AiReading, 'eventId' | 'at'> | null {
  const r = rd.result;
  if (!r || rd.outcome === 'not-asked' || rd.outcome === 'error') return null;
  const src = r.sources.find((s) => s.found) ?? null;
  const doc = src ? corpus.doc(src.docId) : undefined;
  const citation: Citation | null =
    src && doc
      ? { docId: src.docId, fileName: doc.fileName, docType: doc.docType, page: src.page, section: corpus.page(src.docId, src.page)?.section ?? null, excerpt: src.quote.replace(/\s+/g, ' ').trim().slice(0, 500), bbox: src.bbox ?? null }
      : null;
  return {
    fieldId: f.id,
    model: r.model ?? null,
    outcome: rd.outcome,
    value: rd.outcome === 'not-found' ? null : r.value,
    unit: f.unit,
    answer: r.answer,
    printed: r.printed,
    scale: r.scale,
    checks: r.checks,
    citation: rd.outcome === 'not-found' ? null : citation,
    pages: r.pages.map((p) => ({ docId: p.docId, page: p.page })),
    attempts: rd.attempts,
  };
}

/** The event that records a run: every reading it made, the pages sent, the tokens and the spend. Nothing in the case changes with it. */
export function readingsEvent(corpus: CaseCorpus, c: Pick<FillCase, 'fields'>, run: FillRun, caseId: string): { type: ReviewEventType; fields: EventFields } {
  const readings = run.readings.map((rd) => (c.fields[rd.fieldId] ? toAiReading(corpus, c.fields[rd.fieldId], rd) : null)).filter((x): x is Omit<AiReading, 'eventId' | 'at'> => !!x);
  const p = run.progress;
  const count = (o: AiReading['outcome']) => readings.filter((r) => r.outcome === o).length;
  return {
    type: 'ai-readings-recorded',
    fields: {
      target: { kind: 'case', id: caseId },
      reason: `AI search for ${p.fields} missing value${p.fields === 1 ? '' : 's'}: ${count('checked')} read and checked, ${count('failed-check')} failed a check, ${count('not-found')} not found${p.fields - readings.length ? `, ${p.fields - readings.length} not asked` : ''}${p.stopped ? ` (stopped: ${p.stopped === 'cost-limit' ? 'cost limit' : p.stopped})` : ''}`,
      payload: {
        ai: { model: run.model, task: 'fill-gaps' },
        readings,
        requests: run.requests.length,
        inputTokens: p.inputTokens,
        outputTokens: p.outputTokens,
        costUsd: p.costUsd,
        elapsedMs: p.elapsedMs,
        stopped: p.stopped,
      },
    },
  };
}

/** A field whose gap has a checked reading waiting for a person. */
export const hasCheckedReading = (f: FieldRecord): boolean => f.status === 'missing' && f.aiReading?.outcome === 'checked' && f.aiReading.value !== null && !!f.aiReading.citation;

/**
 * The events that accept checked readings: one analyst input per field, each with the reading's
 * value, page and quote, and all with the one reason the person gave. Accepted together, they
 * share a batch id. Only a reading that passed every check and cites its page can be accepted
 * this way; any other value is entered by hand.
 */
export function acceptanceEvents(fields: FieldRecord[], reason: string, sourceLabel: (c: Citation) => string, batch: string | null = null): { type: ReviewEventType; fields: EventFields }[] {
  return fields.filter(hasCheckedReading).map((f) => {
    const rd = f.aiReading!;
    return {
      type: 'analyst-input' as const,
      fields: {
        target: { kind: 'field' as const, id: f.id },
        before: null,
        after: rd.value,
        reason,
        source: `${sourceLabel(rd.citation!)} (AI reading, checked against the page)`,
        payload: { unit: f.unit, ai: { model: rd.model, task: 'fill-gaps', readingEventId: rd.eventId, batch, value: rd.value, citation: rd.citation, checks: rd.checks.length } },
      },
    };
  });
}

// "Fill gaps with AI" for a whole case. After the engine has run, every critical value it left
// empty, and every other empty value the IC note shows, is looked for in the public pages by the
// language model, in as few requests as the pages allow:
//
//   pages      the field's chapter first (from the document's chapter map) and the pages where the
//              same field was read for another period, then the page search (tasks.ts findPages)
//   requests   fields whose pages overlap are asked together; several requests run at one time
//   checks     every answer goes through the checks of the one-field lookup, and for a field with
//              a period, the period check (periodCheck.ts)
//   retry      a field that was not found, whose answer failed a check, or whose request failed on
//              an error that may pass, is asked once more with the best pages of its chapter and
//              the next pages of the search
//   errors     an error that will repeat on every request stops the run (a key or model refused,
//              the service out of reach, the same refusal of the request twice in a row)
//   cost       the spend is counted from the token counts of the replies, a billed reply that gave
//              no answer included; every request in flight is counted at its estimated input and
//              its full output limit, so no request is sent that could take the run past the limit.
//              A request that does not fit waits for those in flight to end (their replies usually
//              cost far less); the run stops at the limit only when nothing is in flight and the
//              next request still does not fit
//
// Nothing here changes the case. A reading that passed every check is a suggestion for a person
// to accept; one that failed stays with its field's exception, with the model's answer shown.

import type { AiReading, Citation, FieldRecord, ReviewEvent, ReviewEventType } from '../types';
import { templateFor } from '../note/templates';
import { AccessIndex, type AccessSource } from '../security/access';
import { type AiCall, AiError, type AiErrorKind, MAX_OUTPUT_TOKENS, type SiteTask } from './claude';
import type { CorpusPage } from './corpus';
import { type Hit, fuseRanks } from './search';
import { type CaseCorpus, type FindResult, type PageHit, type SectionRef, findPages, findRoom, findValues, findable, inPlace, rankPages, sectionFor } from './tasks';

/** What a gap-filling run needs of the case: its fields, the note that uses them, and what levels them. */
export type FillCase = AccessSource & { params: { board: Parameters<typeof templateFor>[0] }; note: { sections: { fieldRefs?: string[] }[] } };

/** The fields the IC note shows: as a fact of a section, a row of one of its tables or an input of one of its calculations. */
export function noteUses(c: Pick<FillCase, 'params' | 'note'>): Set<string> {
  const used = new Set<string>(c.note.sections.flatMap((s) => s.fieldRefs ?? []));
  for (const spec of templateFor(c.params.board).sections) for (const key of spec.facts) used.add(key);
  return used;
}

/**
 * The values to look for: every missing critical field, then the missing non-critical fields the
 * IC note shows (as a fact of a section, a row of one of its tables or an input of one of its
 * calculations). Only public fields with a single value: lists and tables are entered by hand, and
 * a value that comes from an internal document is never asked of a model.
 */
export function gapFields(c: FillCase): FieldRecord[] {
  const idx = new AccessIndex(c);
  const used = noteUses(c);
  const open = Object.values(c.fields).filter((f) => f.status === 'missing' && findable(f) && idx.field(f.id) === 'PUBLIC');
  return [...open.filter((f) => f.mandatory === 'critical'), ...open.filter((f) => f.mandatory === 'non-critical' && used.has(f.id))];
}

/**
 * The values a new run asks for: the gaps, less those whose checked reading still waits for a
 * person (asked again, the model would only read them again). The count, the plan and the run of
 * "Fill gaps with AI" all use this list.
 */
export function fieldsToAsk(c: FillCase): FieldRecord[] {
  return gapFields(c).filter((f) => !hasCheckedReading(f));
}

/**
 * What a request tells the model about a value it asks for: its name, period and unit, never a
 * value or a reading (findManyPrompt uses no more).
 */
export type Asked = Pick<FieldRecord, 'id' | 'fieldKey' | 'label' | 'period' | 'unit'>;

export interface GapRequest {
  attempt: 1 | 2;
  fields: Asked[];
  pages: CorpusPage[];
  hits: PageHit[];
  /** the input tokens of the page images the request sends, as estimated (a second reading of a scanned page) */
  imageTokens?: number;
  /** the order its pages are kept in when they do not all fit in its task's limit (indices into pages; by default the order they come in) */
  keep?: number[];
  /** the task, where it is not the one the fields and images give (taskOf) */
  task?: SiteTask;
}

/** The task a request is sent as, for its limits (SITE_TASKS). */
export const taskOf = (r: Pick<GapRequest, 'fields' | 'imageTokens' | 'task'>): SiteTask => r.task ?? (r.imageTokens ? 'image' : r.fields.length === 1 ? 'find' : 'find-many');

/**
 * The request as it is sent: its pages trimmed to its task's limit on text (findRoom), in the order
 * of r.keep. The runner sends and records this, so the pages it records for each value are the
 * pages the model was sent.
 */
export function fitRequest(corpus: CaseCorpus, r: GapRequest): GapRequest {
  if (r.pages.length <= 1 || r.pages.length !== r.hits.length) return r;
  const { pages, hits } = corpus.fit({ pages: r.pages, hits: r.hits }, findRoom(r.fields), r.keep);
  if (pages.length === r.pages.length) return r;
  const { keep: _keep, ...rest } = r;
  return { ...rest, pages, hits };
}

export interface PlanOptions {
  /** pages picked for one field on the first attempt */
  k?: number;
  /** values asked in one request, at most */
  maxFields?: number;
  /** pages sent in one first-attempt request, at most */
  maxPages?: number;
  /** pages of the chapter sent in one retry request, at most: the best for all the fields it asks */
  retrySectionPages?: number;
  /** pages of the search added to them on the retry, for each field */
  retryNextPages?: number;
  /** pages sent in one retry request, at most, unless one field alone needs more */
  retryMaxPages?: number;
}

/** A retry request has room for the best pages of the chapter and the next pages of four fields. */
const PLAN: Required<PlanOptions> = { k: 6, maxFields: 8, maxPages: 14, retrySectionPages: 24, retryNextPages: 6, retryMaxPages: 24 + 4 * 6 };

const siblingsOf = (f: FieldRecord, fields: Record<string, FieldRecord>) => Object.values(fields).filter((x) => x.fieldKey === f.fieldKey && x.id !== f.id);

/** A text answer is a sentence or two with its own figure check: it is asked on its own. */
const groupable = (f: FieldRecord) => f.unit !== 'TEXT';

interface Open {
  fields: FieldRecord[];
  pages: CorpusPage[];
  hits: PageHit[];
  groupable: boolean;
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
 * The retry of the fields that were not found, failed a check, or whose request failed on an error
 * that may pass. A request carries the pages of its fields' chapter (the whole chapter, or when it
 * is longer than retrySectionPages its best pages for all the request's fields at once, by their
 * rankings fused), in page order, then for each field the next pages of its search that `sent`
 * does not hold for it. Fields of the same chapter are asked together while the request stays
 * within retryMaxPages pages; a field that would take it past that starts a request of its own.
 */
export function planRetry(corpus: CaseCorpus, again: FieldRecord[], fields: Record<string, FieldRecord>, sent: Map<string, CorpusPage[]>, o: PlanOptions = {}): GapRequest[] {
  const opt = { ...PLAN, ...o };
  type Member = { f: FieldRecord; ranked: Hit[]; sec: SectionRef | null };
  const pagesOf = (members: Member[]): CorpusPage[] => {
    const sec = members[0].sec;
    let chapter = sec ? corpus.pages.filter(inPlace(sec)) : [];
    if (chapter.length > opt.retrySectionPages) {
      const place = new Map(fuseRanks(members.map((m) => m.ranked)).map((h, i) => [corpus.pages[h.i], i]));
      const best = [...chapter].sort((a, b) => (place.get(a) ?? Infinity) - (place.get(b) ?? Infinity)).slice(0, opt.retrySectionPages);
      chapter = chapter.filter((p) => best.includes(p));
    }
    const next: CorpusPage[] = [];
    for (const m of members) {
      const before = sent.get(m.f.id) ?? [];
      const own = m.ranked.map((h) => corpus.pages[h.i]).filter((p) => !chapter.includes(p) && !before.includes(p)).slice(0, opt.retryNextPages);
      for (const p of own) if (!next.includes(p)) next.push(p);
    }
    return [...chapter, ...next];
  };
  // when the pages do not all fit in the task's limit, each field's own next pages are kept first,
  // as they are what the retry is for, then the chapter's pages by their rank for the fields
  const keepOrder = (members: Member[], pages: CorpusPage[]): number[] => {
    const sec = members[0].sec;
    const inChapter = sec ? inPlace(sec) : () => false;
    const place = new Map(fuseRanks(members.map((m) => m.ranked)).map((h, i) => [corpus.pages[h.i], i]));
    const at = pages.map((_, i) => i);
    const own = at.filter((i) => !inChapter(pages[i]));
    const chapter = at.filter((i) => inChapter(pages[i])).sort((a, b) => (place.get(pages[a]) ?? Infinity) - (place.get(pages[b]) ?? Infinity));
    return [...own, ...chapter];
  };
  const open: { key: string; groupable: boolean; members: Member[]; pages: CorpusPage[] }[] = [];
  for (const f of again) {
    const sec: SectionRef | null = sectionFor(corpus, f, fields);
    const m: Member = { f, ranked: rankPages(corpus, f), sec };
    const alone = pagesOf([m]);
    if (!alone.length) continue;
    const key = sec ? `${sec.docId}|${sec.section ?? ''}` : '-';
    const joins = groupable(f) && !!sec;
    let into: { g: (typeof open)[number]; pages: CorpusPage[] } | undefined;
    if (joins)
      for (const g of open) {
        if (!g.groupable || g.key !== key || g.members.length >= opt.maxFields) continue;
        const pages = pagesOf([...g.members, m]);
        if (pages.length <= opt.retryMaxPages) {
          into = { g, pages };
          break;
        }
      }
    if (into) {
      into.g.members.push(m);
      into.g.pages = into.pages;
    } else open.push({ key, groupable: joins, members: [m], pages: alone });
  }
  return open.map((g) => ({ attempt: 2 as const, fields: g.members.map((m) => m.f), pages: g.pages, hits: g.pages.map((p) => ({ docId: p.docId, page: p.page, score: 0 })), keep: keepOrder(g.members, g.pages) }));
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
 * What a request is likely to use, before it is sent: its pages and question at three characters
 * a token (tables of figures take more tokens than prose), and room for the answer and some of the
 * model's thinking. It is the estimate of the plan shown before a run, an estimate and not a bound:
 * a reply may think up to its full output limit. The cost limit counts a request in flight at
 * reservedTokens, and the spend reported comes from the token counts of the replies.
 */
export function estimateTokens(r: Pick<GapRequest, 'fields' | 'pages' | 'imageTokens'>): { inputTokens: number; outputTokens: number } {
  const chars = r.pages.reduce((a, p) => a + p.text.length + 120, 0) + 900 + r.fields.length * 260;
  return { inputTokens: Math.ceil(chars / 3) + (r.imageTokens ?? 0), outputTokens: 2000 + 400 * r.fields.length };
}

/**
 * What the cost limit counts a request at until its reply comes: its estimated input, and the
 * full output it is sent with (max_tokens, the model's thinking included: MAX_OUTPUT_TOKENS, or
 * less through the sites' own connection), since a reply may use all of it.
 */
export function reservedTokens(r: Pick<GapRequest, 'fields' | 'pages' | 'imageTokens'>, outputTokens = MAX_OUTPUT_TOKENS): { inputTokens: number; outputTokens: number } {
  return { inputTokens: estimateTokens(r).inputTokens, outputTokens };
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
  /** requests the model answered for this field (one that failed is not counted) */
  answered: number;
  /** the pages of the requests the model answered for this field, each once: the pages it read for it */
  pages: { docId: string; page: number }[];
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
  /** fields whose request failed (outcome 'error'), and the error of the first of them */
  errors: number;
  firstError?: string;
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
  /** no request is sent once the spend so far plus what the requests in flight and the next one are counted at (reservedTokens) passes this (US$) */
  costLimitUsd?: number | null;
  /** US$ per million tokens (input, output); without it the spend is not known and the limit cannot apply */
  price?: [number, number] | null;
  /** the output a request of this task is sent with (max_tokens, maxTokensFor); MAX_OUTPUT_TOKENS when not given */
  outputTokens?: (task: SiteTask) => number;
  /** the fields to look for; when not given, the case's gaps with no checked reading waiting (fieldsToAsk) */
  fields?: FieldRecord[];
  retry?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: FillProgress) => void;
  now?: () => number;
}

/** Errors that will repeat on every request: the run stops at the first. */
const FATAL = new Set<AiErrorKind>(['no-key', 'auth', 'permission', 'not-found']);
/** The service out of reach: the run stops when no request has been answered yet, or at the second in a row. */
const OUT_OF_REACH = new Set<AiErrorKind>(['connection', 'timeout']);
/** Errors that may pass: the fields of a request that failed on one are asked once more, on the retry. */
const MAY_PASS = new Set<AiErrorKind>(['rate-limit', 'busy', 'server', 'connection', 'timeout']);

const outcomeOf = (r: FindResult): ReadingOutcome => (r.verified ? 'checked' : r.found ? 'failed-check' : 'not-found');

export async function fillGaps(corpus: CaseCorpus, c: FillCase, call: AiCall, o: FillOptions = {}): Promise<FillRun> {
  const gaps = o.fields ?? fieldsToAsk(c);
  return runReadings(corpus, gaps, call, o, {
    first: () => planRequests(corpus, gaps, c.fields, o),
    retry: (again, read) => planRetry(corpus, again as FieldRecord[], c.fields, read, o),
  });
}

/** How a run plans its requests: the first ones, and the retry of the values that were not read. */
export interface RunPlanner {
  first: () => { requests: GapRequest[]; noPages: Asked[] };
  retry: (again: Asked[], read: Map<string, CorpusPage[]>) => GapRequest[];
  /** sends one request and checks its answers (findValues, unless the planner reads another way) */
  send?: (r: GapRequest, call: AiCall, signal?: AbortSignal) => Promise<FindResult[]>;
}

/**
 * Run the requests of a plan: several at a time within the cost limit, each answer checked, then
 * the retry of the values that were not found, failed a check, or whose request failed on an error
 * that may pass. Used by gap filling and by the second reading, with their own planners.
 */
export async function runReadings(corpus: CaseCorpus, gaps: Asked[], call: AiCall, o: FillOptions, planner: RunPlanner): Promise<FillRun> {
  const now = o.now ?? (() => Date.now());
  const t0 = now();
  const send = planner.send ?? ((r: GapRequest, c: AiCall, signal?: AbortSignal) => findValues(corpus, r.pages, r.hits, r.fields, c, { signal }));
  const price = o.price ?? null;
  const limit = price && o.costLimitUsd != null ? o.costLimitUsd : null;
  const readings = new Map<string, FillReading>(gaps.map((f) => [f.id, { fieldId: f.id, outcome: 'not-asked' as ReadingOutcome, result: null, attempts: 0, answered: 0, pages: [] }]));
  // the pages of the requests the model answered, for each field: what the retry does not send again
  const read = new Map<string, CorpusPage[]>();
  // fields whose request failed on an error that may pass
  const mayPass = new Set<string>();
  const requests: FillRun['requests'] = [];
  const progress: FillProgress = { fields: gaps.length, requestsPlanned: 0, requestsDone: 0, checked: 0, failedCheck: 0, notFound: 0, errors: 0, inputTokens: 0, outputTokens: 0, costUsd: price ? 0 : null, elapsedMs: 0, stopped: null };
  let model: string | null = null;
  let inFlight = 0; // US$ the requests sent and not yet answered are counted at
  let sending = 0; // requests sent and not yet answered
  // the workers waiting for a request in flight to end, before they check the cost limit again
  let waiting: (() => void)[] = [];
  const settled = () => new Promise<void>((ok) => waiting.push(ok));
  let answered = 0; // requests answered so far
  let outOfReach = 0; // requests in a row that could not reach the service
  let refusal: string | null = null; // the refusal of the last request, when the service refused it as asked
  let turnedAway = 0; // requests waiting to be sent again, which the site's connection turned away as busy

  const tally = () => {
    const all = [...readings.values()];
    progress.checked = all.filter((r) => r.outcome === 'checked').length;
    progress.failedCheck = all.filter((r) => r.outcome === 'failed-check').length;
    progress.notFound = all.filter((r) => r.outcome === 'not-found').length;
    const errors = all.filter((r) => r.outcome === 'error');
    progress.errors = errors.length;
    if (errors.length) progress.firstError = errors[0].note ?? 'The request failed';
    else delete progress.firstError;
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
        const r = fitRequest(corpus, plan[next]);
        const reserve = costUsd(reservedTokens(r, o.outputTokens?.(taskOf(r)) ?? MAX_OUTPUT_TOKENS), price) ?? 0;
        if (limit !== null && (progress.costUsd ?? 0) + inFlight + reserve > limit) {
          // what a request in flight is counted at is freed when it ends, and its reply usually costs
          // far less: wait for it, and stop only when nothing is in flight and the next one still does not fit
          if (sending > 0) {
            await settled();
            continue;
          }
          return stop('cost-limit', `The cost limit of US$${limit.toFixed(2)} could be passed by the next request`);
        }
        next++;
        inFlight += reserve;
        sending++;
        const started = now();
        for (const f of r.fields) readings.get(f.id)!.attempts++;
        // the tokens of this request: from its reply, or from its error when the service billed it
        let usage = { inputTokens: 0, outputTokens: 0 };
        const counted: AiCall = async (req) => {
          try {
            const reply = await call(req);
            usage = reply.usage;
            model = reply.model ?? model;
            return reply;
          } catch (e) {
            if (e instanceof AiError && e.usage) usage = e.usage;
            throw e;
          }
        };
        try {
          let out: FindResult[];
          for (;;) {
            try {
              out = await send(r, counted, o.signal);
              break;
            } catch (e) {
              // the site's connection turned the request away while other requests of the run hold
              // its places or its budget: it is sent again when one of them has ended (requests
              // waiting here are not in progress there)
              if (!(e instanceof AiError && e.kind === 'busy') || sending - turnedAway <= 1 || progress.stopped || o.signal?.aborted) throw e;
              turnedAway++;
              await settled();
              turnedAway--;
              if (o.signal?.aborted) throw new AiError('aborted', 'Stopped.');
            }
          }
          requests.push({ attempt: r.attempt, fieldIds: r.fields.map((f) => f.id), pages: r.hits, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, ms: now() - started });
          answered++;
          outOfReach = 0;
          refusal = null;
          for (const f of r.fields) {
            readings.get(f.id)!.answered++;
            const list = read.get(f.id) ?? read.set(f.id, []).get(f.id)!;
            for (const p of r.pages) if (!list.includes(p)) list.push(p);
          }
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
          requests.push({ attempt: r.attempt, fieldIds: r.fields.map((f) => f.id), pages: r.hits, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, ms: now() - started, error: err.message });
          for (const f of r.fields) {
            const rd = readings.get(f.id)!;
            if (rd.result) continue;
            rd.outcome = err.kind === 'aborted' ? 'not-asked' : 'error';
            rd.note = err.message;
            if (MAY_PASS.has(err.kind)) mayPass.add(f.id);
            else mayPass.delete(f.id);
          }
          if (err.kind === 'aborted') stop('stopped');
          else if (FATAL.has(err.kind)) stop('error', err.message);
          else if (OUT_OF_REACH.has(err.kind)) {
            // the client has already tried this request three times
            outOfReach++;
            refusal = null;
            if (!answered || outOfReach >= 2) stop('error', err.message);
          } else {
            outOfReach = 0;
            // the same refusal of two requests in a row is a refusal of every request (a setting the service does not take)
            if (err.kind === 'bad-request' && refusal === err.message) stop('error', err.message);
            refusal = err.kind === 'bad-request' ? err.message : null;
          }
        } finally {
          inFlight -= reserve;
          sending--;
          progress.inputTokens += usage.inputTokens;
          progress.outputTokens += usage.outputTokens;
          progress.requestsDone++;
          tally();
          // the workers waiting at the cost limit check it again
          const wake = waiting;
          waiting = [];
          for (const ok of wake) ok();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(o.parallel ?? 4, plan.length)) }, worker));
  };

  const first = planner.first();
  for (const f of first.noPages) readings.get(f.id)!.note = 'No public page matches this field';
  await run(first.requests);
  if (o.retry !== false && !progress.stopped) {
    const again = gaps.filter((f) => {
      const rd = readings.get(f.id)!;
      return rd.outcome === 'not-found' || rd.outcome === 'failed-check' || (rd.outcome === 'error' && mayPass.has(f.id));
    });
    await run(planner.retry(again, read));
  }
  if (progress.stopped) for (const rd of readings.values()) if (rd.outcome === 'not-asked' && !rd.note) rd.note = progress.stopped === 'cost-limit' ? 'Not asked: the cost limit was reached' : progress.stopped === 'stopped' ? 'Not asked: the run was stopped' : `Not asked: ${progress.message ?? 'the run ended on an error'}`;
  for (const rd of readings.values()) rd.pages = (read.get(rd.fieldId) ?? []).map((p) => ({ docId: p.docId, page: p.page }));
  tally();
  return { at: new Date().toISOString(), model, readings: gaps.map((f) => readings.get(f.id)!), progress: { ...progress }, requests };
}

// ---------------------------------------------------------------------------------------------
// The record of a run, and acceptance
// ---------------------------------------------------------------------------------------------

type EventFields = Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>>;

/**
 * A reading as the case record keeps it. The citation is the passage the value was traced to (the
 * checks put it first): its document, page, quoted words and place on the page. The pages are every
 * page the model read for the field, each once, and the attempts the requests it answered for it:
 * a request that failed sent nothing the model read. A field that was not asked, or whose requests
 * all failed, leaves no reading.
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
    pages: rd.pages.map((p) => ({ docId: p.docId, page: p.page })),
    attempts: rd.answered,
  };
}

/** The event that records a run: every reading it made, the pages sent, the tokens and the spend. Nothing in the case changes with it. */
export function readingsEvent(corpus: CaseCorpus, c: Pick<FillCase, 'fields'>, run: FillRun, caseId: string): { type: ReviewEventType; fields: EventFields } {
  const readings = run.readings.map((rd) => (c.fields[rd.fieldId] ? toAiReading(corpus, c.fields[rd.fieldId], rd) : null)).filter((x): x is Omit<AiReading, 'eventId' | 'at'> => !!x);
  const p = run.progress;
  const count = (o: AiReading['outcome']) => readings.filter((r) => r.outcome === o).length;
  // a value whose request failed was asked: it is not counted as not asked
  const failed = run.readings.filter((rd) => rd.outcome === 'error');
  const notAsked = p.fields - readings.length - failed.length;
  return {
    type: 'ai-readings-recorded',
    fields: {
      target: { kind: 'case', id: caseId },
      reason: `AI search for ${p.fields} missing value${p.fields === 1 ? '' : 's'}: ${count('checked')} read and checked, ${count('failed-check')} failed a check, ${count('not-found')} not found${failed.length ? `, ${failed.length} not read: the request failed (${failed[0].note ?? 'error'})` : ''}${notAsked ? `, ${notAsked} not asked` : ''}${p.stopped ? ` (stopped: ${p.stopped === 'cost-limit' ? 'cost limit' : p.stopped})` : ''}`,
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

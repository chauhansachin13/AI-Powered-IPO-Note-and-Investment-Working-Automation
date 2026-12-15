// The anchor allocation table of a scanned letter, copied by the language model from the page
// images and checked by arithmetic (WP8 step 3). OCR often cannot read such a table well enough
// for its rows to add up, and then the number of anchor investors stays missing. The model is
// asked only to copy the rows as printed; it does no sum. The code then takes the table only when:
//
//   rows      every row's shares agree through the allocation price with its amount
//             (shares x price = amount) or with the total allocated through its percentage
//             (shares / total = the printed percentage), as the engine's own reader requires
//   total     the rows of one table, up to its total line, add up exactly to the shares allocated
//             to anchor investors, a value the engine read from the letter (and its total line,
//             where copied, gives the same)
//   serials   where every row has a serial number, they run 1, 2, 3 ... with no gap or repeat
//
// What it gives is the number of rows: the number of anchor investors, counted by the code. It is
// a suggestion like any reading of "Fill gaps with AI": a person accepts it or not. The names are
// as the model copied them and cannot be checked by arithmetic.
//
// Only the pages of a public anchor letter that the engine read by OCR are sent, one request a
// page (2 x 2 tiles, as for the second reading), and only when the count is missing and the
// allocation price and the shares allocated are values in use.

import type { FieldRecord, SourceDocument } from '../types';
import type { AiCall, AiContent } from './claude';
import { aiReadable } from './corpus';
import { type Asked, type FillCase, type FillOptions, type FillProgress, type FillReading, type FillRun, type GapRequest, fieldsToAsk, fillGaps, runReadings } from './fill';
import { type PageImages, type PageTile, TILES, TILE_TOKENS, blind } from './second';
import { type CaseCorpus, type FindCheck, type FindResult, meta } from './tasks';
import { canonicalFigure, figuresIn } from './text';

/** The field this reading gives. */
export const COUNT_FIELD = 'anchor.investorCount';

/** The most pages of one letter sent: a letter of more pages sends those with the most figures. */
export const TABLE_PAGES = 6;

export const TABLE_SYSTEM = `You help an analyst on the debt capital markets desk of an Indian bank read the public offer documents of an IPO. You are shown one page of such a document as an image, in parts that overlap; each part is named before it.

You copy a table from the page, row by row, in a fixed form. Copy every name and figure exactly as printed. Never calculate, total, round or correct a figure, never write a row that is not printed, and never copy a row twice because it shows in two parts.`;

export function tablePrompt(): string {
  return [
    'The page may hold the table of an anchor allocation: the anchor investors, each with the number of equity shares allocated to it, and often its percentage of the anchor portion and the amount.',
    '',
    'Copy every row of that table on this page, in the order printed, one line per row, in exactly this form:',
    'ROW | no: <serial number as printed, or -> | name: <investor name as printed> | shares: <shares allocated, as printed> | percent: <percentage, as printed, or -> | amount: <amount, as printed, or ->',
    '',
    'If the total line of the table is on this page, copy it in this form:',
    'TOTAL | shares: <as printed> | percent: <as printed, or -> | amount: <as printed, or ->',
    '',
    'Leave out the price per share and every other column. A name printed on two lines is one row. Write nothing else. If the page holds no such table, write only: NO TABLE',
  ].join('\n');
}

/** A request: one page of the letter. */
export interface TableRequest extends GapRequest {
  table: { docId: string; page: number };
}

/** What the code needs to check a copied table, and the pages it may come from. */
export interface TablePlan {
  field: Asked;
  doc: SourceDocument;
  pages: number[];
  /** the allocation price (₹ a share) and the shares allocated to anchor investors: values in use */
  price: number;
  total: number;
  requests: TableRequest[];
}

const inUse = (f: FieldRecord | undefined): number | null => (f && f.status !== 'missing' && f.status !== 'conflict' && typeof f.value === 'number' && Number.isFinite(f.value) ? f.value : null);

/**
 * The plan, or null: the count is among the values asked, the allocation price and the shares
 * allocated are values in use, and a public anchor letter has pages read by OCR. The letter is the
 * one the shares allocated were read from, when it is scanned.
 */
export function planAnchorTable(corpus: CaseCorpus, fields: Record<string, FieldRecord>, asked: Pick<Asked, 'id'>[]): TablePlan | null {
  const f = fields[COUNT_FIELD];
  if (!f || !asked.some((a) => a.id === COUNT_FIELD)) return null;
  const price = inUse(fields['anchor.price']);
  const total = inUse(fields['anchor.shares']);
  if (price === null || !(price > 0) || total === null || !Number.isInteger(total) || total < 2) return null;
  const scanned = corpus.docs.filter((d) => d.docType === 'ANCHOR_ALLOCATION' && aiReadable(d) && d.ocrPages.length > 0);
  const from = fields['anchor.shares']?.primary?.citation?.docId;
  const doc = scanned.find((d) => d.docId === from) ?? scanned[0];
  if (!doc) return null;
  // the pages with the most figures that could be share counts, in page order
  const figures = (page: number) => figuresIn(corpus.page(doc.docId, page)?.text ?? '').filter((x) => /\d[,.]\d{2,3}\b/.test(x.raw)).length;
  const pages =
    doc.ocrPages.length <= TABLE_PAGES
      ? [...doc.ocrPages]
      : [...doc.ocrPages]
          .sort((a, b) => figures(b) - figures(a) || a - b)
          .slice(0, TABLE_PAGES)
          .sort((a, b) => a - b);
  const field = blind(f);
  const requests: TableRequest[] = pages.map((page) => ({ attempt: 1, task: 'table', fields: [field], pages: [], hits: [{ docId: doc.docId, page, score: 0 }], imageTokens: TILES * TILE_TOKENS, table: { docId: doc.docId, page } }));
  return { field, doc, pages, price, total, requests };
}

/** The content of a request: each tile after a line naming it, then the question. */
export function tableContent(corpus: CaseCorpus, at: { docId: string; page: number }, tiles: PageTile[]): AiContent[] {
  const title = corpus.title(at.docId, at.page);
  return [
    ...tiles.flatMap((t, i): AiContent[] => [
      { type: 'text', text: `${title} (image, part ${i + 1} of ${tiles.length})` },
      { type: 'image', source: { type: 'base64', media_type: t.mediaType, data: t.data }, transformations: { oversized_image: 'error' } },
    ]),
    { type: 'text', text: tablePrompt() },
  ];
}

/** A figure as the model copied it: its digits, and the decimals printed after a point. */
export interface CopiedFigure {
  raw: string;
  int: number;
  /** digits after the decimal point, as printed ('' when none) */
  dec: string;
}

export interface CopiedRow {
  page: number;
  no: string | null;
  name: string;
  shares: CopiedFigure | null;
  percent: CopiedFigure | null;
  amount: CopiedFigure | null;
  /** the line as the model wrote it */
  line: string;
}

export interface CopiedTotal {
  page: number;
  shares: CopiedFigure | null;
  percent: CopiedFigure | null;
  amount: CopiedFigure | null;
  line: string;
}

export interface CopiedPage {
  page: number;
  /** the rows and total lines in the order the model wrote them */
  items: ({ kind: 'row'; row: CopiedRow } | { kind: 'total'; total: CopiedTotal })[];
  rows: CopiedRow[];
  totals: CopiedTotal[];
  /** the model said the page holds no such table */
  noTable: boolean;
}

/**
 * A figure as printed: Indian or international grouping, a decimal part, a rupee sign or "Rs."
 * before it and a % after it. Null for "-", nothing, or anything that is not one figure.
 */
export function copiedFigure(s: string | undefined): CopiedFigure | null {
  const t = (s ?? '')
    .trim()
    .replace(/^(?:₹|rs\.?|inr)\s*/i, '')
    .replace(/\s*%$/, '')
    .trim();
  if (!/^\d{1,3}(?:,\d{2,3})*(?:\.\d+)?$|^\d+(?:\.\d+)?$/.test(t)) return null;
  const [int, dec = ''] = t.replace(/,/g, '').split('.');
  return { raw: t, int: Number(int), dec };
}

const LINE = /^\s*(?:[-*•]\s*)?(ROW|TOTAL)\s*\|(.*)$/i;

/** The rows and total lines of one page's answer. */
export function parseTableReply(text: string, page: number): CopiedPage {
  const out: CopiedPage = { page, items: [], rows: [], totals: [], noTable: false };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^NO TABLE\b/i.test(line)) {
      out.noTable = true;
      continue;
    }
    const m = LINE.exec(line);
    if (!m) continue;
    const parts: Record<string, string> = {};
    for (const p of m[2].split('|')) {
      const kv = /^\s*(no|name|shares|percent|amount)\s*:\s*(.*?)\s*$/i.exec(p);
      if (kv) parts[kv[1].toLowerCase()] = kv[2];
    }
    const figs = { shares: copiedFigure(parts.shares), percent: copiedFigure(parts.percent), amount: copiedFigure(parts.amount) };
    if (m[1].toUpperCase() === 'TOTAL') {
      const total: CopiedTotal = { page, ...figs, line };
      out.totals.push(total);
      out.items.push({ kind: 'total', total });
    } else {
      const no = parts.no && parts.no !== '-' ? parts.no.replace(/[.)\s]+$/, '') : null;
      const row: CopiedRow = { page, no, name: (parts.name ?? '').replace(/\s+/g, ' ').trim(), ...figs, line };
      out.rows.push(row);
      out.items.push({ kind: 'row', row });
    }
  }
  if (out.rows.length || out.totals.length) out.noTable = false;
  return out;
}

const hundredths = (f: CopiedFigure) => f.int * 100 + Number((f.dec + '00').slice(0, 2));

/** shares x price = amount: to the paisa where the amount prints paise, to the rupee where it prints none. */
export function amountAgrees(shares: number, price: number, a: CopiedFigure): boolean {
  if (a.dec.length > 2) return false;
  const cents = Math.round(shares * Math.round(price * 100));
  return a.dec.length ? hundredths(a) === cents : Math.abs(a.int * 100 - cents) <= 50;
}

/** shares / total = the printed percentage, rounded or cut off at the decimals printed (two or more: within 0.01, as the engine's reader). */
export function percentAgrees(shares: number, total: number, p: CopiedFigure): boolean {
  const v = p.int + (p.dec ? Number(`0.${p.dec}`) : 0);
  if (v > 100) return false;
  const unit = 10 ** -Math.min(p.dec.length, 2);
  return Math.abs(v - (100 * shares) / total) <= Math.max(0.01, unit) + 1e-9;
}

/** One table of the letter: its rows in order, ended by its total line or by the end of what was read. */
interface Run {
  rows: CopiedRow[];
  total: CopiedTotal | null;
}

/** The tables of the pages in order. A new table begins after a total line, or where the serial numbers start again at 1 (a letter may print the table twice). */
function runsOf(pages: CopiedPage[]): Run[] {
  const runs: Run[] = [{ rows: [], total: null }];
  for (const p of [...pages].sort((a, b) => a.page - b.page))
    for (const it of p.items) {
      const cur = runs[runs.length - 1];
      if (it.kind === 'total') {
        // a total line ends the table above it; one with no rows above it is not a table's
        if (cur.rows.length && !cur.total) cur.total = it.total;
        continue;
      }
      if (cur.total || (it.row.no !== null && /^0*1$/.test(it.row.no) && cur.rows.length)) runs.push({ rows: [], total: null });
      runs[runs.length - 1].rows.push(it.row);
    }
  return runs.filter((r) => r.rows.length);
}

export interface TableCheck {
  verified: boolean;
  /** rows of the table taken (or of the first table copied, when none passed) */
  rows: CopiedRow[];
  checks: FindCheck[];
}

/**
 * Checks the copied tables against the allocation price and the shares allocated. The first table
 * that passes every check is taken; a second copy of it that passes too is named in the checks.
 * `ocrText(page)` is the page's OCR text, for the count of row figures OCR also read.
 */
export function checkCopiedTable(pages: CopiedPage[], price: number, total: number, ocrText: (page: number) => string): TableCheck {
  const runs = runsOf(pages);
  if (!runs.length) return { verified: false, rows: [], checks: [{ ok: false, text: 'The model copied no row of an allocation table from the pages sent' }] };
  const judged = runs.map((run) => {
    const checks: FindCheck[] = [];
    const bad = run.rows.map((r, i) => ({ r, i })).filter(({ r }) => !r.shares || !((r.amount && amountAgrees(r.shares.int, price, r.amount)) || (r.percent && percentAgrees(r.shares.int, total, r.percent))));
    const n = run.rows.length;
    checks.push(
      bad.length
        ? { ok: false, text: `Row${bad.length > 1 ? 's' : ''} ${bad.map((b) => b.i + 1).slice(0, 8).join(', ')}${bad.length > 8 ? ' ...' : ''}: the shares agree neither with the amount through the allocation price (₹${price}) nor with the percentage through the total allocated` }
        : { ok: true, text: `Each of the ${n} rows agrees by arithmetic: shares x the allocation price (₹${price}) = the amount, or shares / the ${total.toLocaleString('en-IN')} shares allocated = the percentage` },
    );
    const sum = run.rows.reduce((s, r) => s + (r.shares?.int ?? 0), 0);
    checks.push(sum === total ? { ok: true, text: `The rows add up to the ${total.toLocaleString('en-IN')} shares allocated to anchor investors (read by the engine from the letter)` } : { ok: false, text: `The rows add up to ${sum.toLocaleString('en-IN')} shares, not the ${total.toLocaleString('en-IN')} allocated: a row is missing, repeated or misread` });
    if (run.total) {
      const t = run.total;
      const ok = (!t.shares || t.shares.int === total) && (!t.amount || amountAgrees(total, price, t.amount));
      checks.push(ok ? { ok: true, text: `The total line copied gives the same: ${t.line.replace(/^TOTAL\s*\|\s*/i, '')}` } : { ok: false, text: `The total line copied does not give ${total.toLocaleString('en-IN')} shares at ₹${price}: ${t.line.replace(/^TOTAL\s*\|\s*/i, '')}` });
    }
    const nos = run.rows.map((r) => r.no);
    if (nos.every((x) => x !== null && /^\d+$/.test(x))) {
      const inOrder = nos.every((x, i) => Number(x) === i + 1);
      checks.push(inOrder ? { ok: true, text: `The serial numbers run from 1 to ${n} with no gap or repeat` } : { ok: false, text: `The serial numbers do not run from 1 to ${n} (${nos.slice(0, 12).join(', ')}${n > 12 ? ' ...' : ''})` });
    }
    // what OCR also read: the shares figure of each row in the OCR text of its page
    const inOcr = run.rows.filter((r) => r.shares && figuresIn(ocrText(r.page)).some((f) => canonicalFigure(f.raw) === canonicalFigure(r.shares!.raw))).length;
    checks.push({ ok: true, text: `${inOcr} of the ${n} rows' share figures are also in the OCR text of their page` });
    return { run, checks, verified: checks.every((c) => c.ok) };
  });
  const taken = judged.find((j) => j.verified);
  if (!taken) return { verified: false, rows: judged[0].run.rows, checks: judged[0].checks };
  const same = (a: CopiedRow[], b: CopiedRow[]) => a.length === b.length && a.every((r, i) => r.shares?.int === b[i].shares?.int);
  const again = judged.filter((j) => j !== taken && j.verified);
  const checks = [...taken.checks];
  for (const j of again) {
    const pagesOf = [...new Set(j.run.rows.map((r) => r.page))].join(', ');
    checks.push(same(j.run.rows, taken.run.rows) ? { ok: true, text: `The table is printed again on page ${pagesOf}, with the same figures` } : { ok: false, text: `Another table that adds up is copied from page ${pagesOf}, with other figures: which one is the allocation is for a person to decide` });
  }
  return { verified: checks.every((c) => c.ok), rows: taken.run.rows, checks };
}

/** Sends one page and keeps what the model copied. */
export async function readTablePage(corpus: CaseCorpus, r: TableRequest, images: PageImages, call: AiCall, signal?: AbortSignal): Promise<{ page: CopiedPage; meta: ReturnType<typeof meta> }> {
  const tiles = await images(r.table.docId, r.table.page);
  if (!tiles.length) throw new Error(`No image of ${corpus.title(r.table.docId, r.table.page)}`);
  const reply = await call({ task: 'table', system: TABLE_SYSTEM, content: tableContent(corpus, r.table, tiles), signal });
  return { page: parseTableReply(reply.text, r.table.page), meta: meta(reply, r.hits) };
}

/**
 * The reading of the count from the pages copied: checked when the table passes every check of
 * checkCopiedTable, with the value the number of its rows. Its source is the page of the table's
 * last row, with a description of the table in place of a quote (there is no text to quote: the
 * figures come from the image).
 */
export function tableReading(plan: TablePlan, copied: CopiedPage[], answered: { meta: ReturnType<typeof meta> | null; failed: { page: number; error: string }[] }, ocrText: (page: number) => string): FillReading {
  const pages = copied.map((c) => ({ docId: plan.doc.docId, page: c.page }));
  const base = { fieldId: plan.field.id, attempts: plan.requests.length, answered: copied.length, pages };
  if (!copied.length) return { ...base, outcome: 'error', result: null, note: answered.failed[0]?.error ?? 'No page of the letter was read' };
  const c = checkCopiedTable(copied, plan.price, plan.total, ocrText);
  const failed = answered.failed.map((f): FindCheck => ({ ok: false, text: `Page ${f.page} of the letter could not be read: ${f.error}` }));
  const checks = [...c.checks, ...failed, { ok: true, text: 'The names are as the model copied them from the page images; they cannot be checked by arithmetic' }];
  const verified = c.verified && !failed.length;
  const n = c.rows.length;
  const first = c.rows[0];
  const last = c.rows[n - 1];
  const describe = n
    ? `Allocation table copied from the page images: ${n} anchor investor${n === 1 ? '' : 's'}, from ${first.name || 'row 1'} (${first.shares?.raw ?? '?'} shares) to ${last.name || `row ${n}`} (${last.shares?.raw ?? '?'} shares)`
    : '';
  const m = answered.meta ?? { at: new Date().toISOString(), model: '', fallback: false, usage: { inputTokens: 0, outputTokens: 0 }, pages: [] };
  const result: FindResult = {
    ...m,
    fieldId: plan.field.id,
    answer: { value: n ? `${n} rows` : null, unit: null, where: describe || null },
    found: n > 0,
    value: n > 0 ? n : null,
    printed: n > 0 ? `${n} rows` : null,
    scale: null,
    sources: n ? [{ n: 1, docId: plan.doc.docId, page: last.page, quote: describe, found: true, span: null, bbox: null }] : [],
    checks,
    verified: verified && n > 0,
    quote: describe || null,
  };
  return { ...base, outcome: result.verified ? 'checked' : n ? 'failed-check' : 'not-found', result };
}

/** Puts the reading of the count into a run of gap filling: it replaces the run's own reading of the count unless that one is checked. */
export function withTableReading(run: FillRun, table: FillRun, reading: FillReading): FillRun {
  const own = run.readings.find((r) => r.fieldId === reading.fieldId);
  const take = !own || own.outcome !== 'checked';
  const readings = take ? (own ? run.readings.map((r) => (r === own ? reading : r)) : [...run.readings, reading]) : run.readings;
  const progress = {
    ...addProgress(run.progress, table.progress),
    checked: readings.filter((r) => r.outcome === 'checked').length,
    failedCheck: readings.filter((r) => r.outcome === 'failed-check').length,
    notFound: readings.filter((r) => r.outcome === 'not-found').length,
  };
  return { ...run, model: run.model ?? table.model, readings, progress, requests: [...run.requests, ...table.requests] };
}

/** The progress of the run of the table's pages, added to that of the gap search before it (the same field, so the fields and outcomes are the gap search's). */
function addProgress(base: FillProgress, p: FillProgress): FillProgress {
  return {
    ...base,
    requestsPlanned: base.requestsPlanned + p.requestsPlanned,
    requestsDone: base.requestsDone + p.requestsDone,
    inputTokens: base.inputTokens + p.inputTokens,
    outputTokens: base.outputTokens + p.outputTokens,
    costUsd: base.costUsd === null || p.costUsd === null ? (base.costUsd ?? p.costUsd) : base.costUsd + p.costUsd,
    elapsedMs: base.elapsedMs + p.elapsedMs,
    stopped: base.stopped ?? p.stopped,
    ...(p.stopped && !base.stopped && p.message ? { message: p.message } : {}),
  };
}

export interface TableFillOptions extends FillOptions {
  /** the page images; without them no table is copied */
  pageImages?: PageImages;
}

/**
 * "Fill gaps with AI" with the anchor table: the gap search first (fillGaps), then, when the
 * number of anchor investors is still not read and checked, its letter's scanned pages copied by
 * the model and checked by arithmetic (planAnchorTable). The table's requests keep to what is left
 * of the cost limit, and are not sent when the gap search stopped.
 */
export async function fillWithTable(corpus: CaseCorpus, c: FillCase, call: AiCall, o: TableFillOptions = {}): Promise<FillRun> {
  const gaps = o.fields ?? fieldsToAsk(c);
  const run = await fillGaps(corpus, c, call, { ...o, fields: gaps });
  const plan = o.pageImages ? planAnchorTable(corpus, c.fields, gaps) : null;
  const own = run.readings.find((r) => r.fieldId === COUNT_FIELD);
  if (!plan || !o.pageImages || run.progress.stopped || o.signal?.aborted || own?.outcome === 'checked') return run;
  const images = o.pageImages;
  const copied: CopiedPage[] = [];
  let last: ReturnType<typeof meta> | null = null;
  const left = o.costLimitUsd != null && run.progress.costUsd != null ? Math.max(0, o.costLimitUsd - run.progress.costUsd) : o.costLimitUsd;
  const table = await runReadings(corpus, [plan.field], call, { ...o, costLimitUsd: left, retry: false, onProgress: o.onProgress ? (p) => o.onProgress!(addProgress(run.progress, p)) : undefined }, {
    first: () => ({ requests: plan.requests, noPages: [] }),
    retry: () => [],
    send: async (r, send, signal) => {
      const got = await readTablePage(corpus, r as TableRequest, images, send, signal);
      copied.push(got.page);
      last = got.meta;
      // the page's rows are judged with the other pages' once all are in
      return [];
    },
  });
  const failed = table.requests.filter((q) => q.error).map((q) => ({ page: q.pages[0]?.page ?? 0, error: q.error! }));
  const done = new Set([...copied.map((x) => x.page), ...failed.map((x) => x.page)]);
  for (const page of plan.pages) if (!done.has(page)) failed.push({ page, error: table.progress.stopped === 'cost-limit' ? 'not sent, the cost limit was reached' : 'not sent, the run stopped' });
  const reading = tableReading(plan, copied, { meta: last, failed }, (page) => corpus.page(plan.doc.docId, page)?.text ?? '');
  return withTableReading(run, table, reading);
}

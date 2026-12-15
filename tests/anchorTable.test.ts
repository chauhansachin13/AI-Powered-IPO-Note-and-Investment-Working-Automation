// The anchor allocation table of a scanned letter, copied by the language model from the page
// images and taken only when it adds up (WP8 step 3). The model is a stand-in that answers each
// request by its task; the letter, its investors and its figures are made up and belong to no real
// offer.

import { describe, expect, it } from 'vitest';
import type { AiCall, AiReply, AiRequest } from '../src/engine/ai/claude';
import { buildCorpus, buildPagesFile } from '../src/engine/ai/corpus';
import { COUNT_FIELD, TABLE_PAGES, TABLE_SYSTEM, amountAgrees, checkCopiedTable, copiedFigure, fillWithTable, parseTableReply, percentAgrees, planAnchorTable, withTableReading } from '../src/engine/ai/anchorTable';
import { hasCheckedReading, readingsEvent, type FillReading, type FillRun } from '../src/engine/ai/fill';
import type { PageImages } from '../src/engine/ai/second';
import { CaseCorpus } from '../src/engine/ai/tasks';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { makeEvent } from '../src/engine/review/events';
import type { Candidate, Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';

// ---------------------------------------------------------------------------------------------
// A made-up letter: five investors, ₹215 a share, 3,60,000 shares in all
// ---------------------------------------------------------------------------------------------

const PRICE = 215;
const TOTAL = 360_000;
const ROWS = [
  'ROW | no: 1 | name: Harrow Lane Opportunities Fund | shares: 1,20,000 | percent: 33.33 | amount: 2,58,00,000.00',
  'ROW | no: 2 | name: Tamarind Coast Equity Trust | shares: 90,000 | percent: 25.00 | amount: 1,93,50,000.00',
  'ROW | no: 3 | name: Quillfeather Mutual Fund - Small Cap Plan | shares: 60,000 | percent: 16.67 | amount: 1,29,00,000.00',
  'ROW | no: 4 | name: Old Mill Insurance Company | shares: 45,000 | percent: 12.50 | amount: 96,75,000.00',
  'ROW | no: 5 | name: Pebblestone Pension Fund | shares: 45,000 | percent: 12.50 | amount: 96,75,000.00',
];
const TOTAL_LINE = 'TOTAL | shares: 3,60,000 | percent: 100.00 | amount: 7,74,00,000.00';
const page = (no: number) => parseTableReply(no === 2 ? ROWS.slice(0, 3).join('\n') : [...ROWS.slice(3), TOTAL_LINE].join('\n'), no);
const ocr = (page: number) => (page === 2 ? 'S.No Name of the Anchor Investor 1,20,000 33.33 9O,000 25.00' : '45,000 12.50');

function line(y: number, text: string): Line {
  return { y, x0: 60, x1: 60 + text.length * 5, h: 9, text, cells: [{ text, x0: 60, x1: 60 + text.length * 5, y, h: 9 }] };
}
const scanned = (pageNo: number, texts: string[]): ParsedPage => ({ pageNo, printedPage: null, width: 595, height: 842, lines: texts.map((t, i) => line(780 - 14 * i, t)), text: texts.join('\n'), source: 'ocr', ocrEngine: 'local', section: null });
const LETTER: ParsedPage[] = [
  scanned(1, ['To the Stock Exchange', 'Sub: Allocation to anchor investors', 'The Company in consultation with the managers has allocated 3,60,000 Equity Shares to anchor investors at ₹215 per share.']),
  scanned(2, ['S.No Name of the Anchor Investor No. of shares % Amount', 'Harow Lane Opportunlties 1,20,000 33.33', 'Tamarlnd Coast 9O,000 25.00 1,93,5O,000.00']),
  scanned(3, ['0ld Mill lnsurance 45,000 12.50', 'Pebblestone 45,0O0', 'Total 3,6O,000']),
];
const RHP: ParsedPage[] = [{ pageNo: 1, printedPage: null, width: 612, height: 792, lines: [line(740, 'RED HERRING PROSPECTUS OF A MADE-UP COMPANY')], text: 'RED HERRING PROSPECTUS OF A MADE-UP COMPANY', source: 'text', section: null }];

function sourceDocument(docId: string, docType: SourceDocument['docType'], confidentiality: SourceDocument['confidentiality'], pageCount: number, ocrPages: number[]): SourceDocument {
  return { docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: 'v1', versionDate: '2026-09-30', sourceOwner: '', confidentiality, checksumSha256: '', sizeBytes: 0, mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages, hierarchyRank: 3 };
}
const parsedOf = (docId: string, pages: ParsedPage[]): ParsedDocument => ({ docId, pages, printedPageIndex: {}, sections: [], warnings: [] });

let n = 0;
const read = (fieldKey: string, value: Candidate['value'], unit: Candidate['unit'], excerpt: string): Candidate =>
  ({ id: `c${n++}`, fieldKey, period: null, value, unit, rawText: excerpt, citation: { docId: 'letter', fileName: 'letter.pdf', docType: 'ANCHOR_ALLOCATION', page: 1, section: null, excerpt }, confidence: 0.9, method: 'pattern', hierarchyRank: 3, precision: null }) as Candidate;

function made(o: { confidentiality?: SourceDocument['confidentiality']; price?: boolean } = {}) {
  const docs = [sourceDocument('rhp', 'RHP', 'PUBLIC', 1, []), sourceDocument('letter', 'ANCHOR_ALLOCATION', o.confidentiality ?? 'PUBLIC', 3, [1, 2, 3])];
  const parsed = { rhp: parsedOf('rhp', RHP), letter: parsedOf('letter', LETTER) };
  const data: CaseData = {
    caseId: 'made-up-anchor',
    title: 'Made-up anchor letter',
    createdAt: '2026-10-14T10:00:00+05:30',
    createdBy: 'u',
    docs,
    candidates: [
      read('anchor.shares', TOTAL, 'SHARES', 'has allocated 3,60,000 Equity Shares to anchor investors'),
      ...(o.price === false ? [] : [read('anchor.price', PRICE, 'INR_PER_SHARE', 'at ₹215 per share')]),
    ],
    docNotes: {},
    baseParams: DEFAULT_PARAMS,
    events: [],
  };
  const corpus = new CaseCorpus(buildCorpus(buildPagesFile(docs, parsed), docs), docs);
  return { data, corpus, result: runCase(data) };
}

/** Four made-up tiles for every page. */
const images: PageImages = async () => Array.from({ length: 4 }, () => ({ mediaType: 'image/png' as const, data: 'iVBORw0KGgo=' }));

const replyOf = (text: string): AiReply => ({ blocks: [{ text, citations: [] }], text, model: 'stand-in', requestedModel: 'stand-in', fallback: false, stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 60 } });
const promptOf = (req: AiRequest): string => {
  const texts = (req.content as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text ?? '');
  return texts[texts.length - 1] ?? '';
};
/** The page a table request is about, from the name of its first image part. */
const pageOf = (req: AiRequest): number => Number(/page (\d+)/i.exec((req.content as { type: string; text?: string }[])[0].text ?? '')?.[1] ?? 0);

/** Answers every search NOT FOUND, and each table request with what `table(page)` gives. */
function standIn(table: (page: number) => string, seen: AiRequest[] = []): AiCall {
  return async (req) => {
    seen.push(req);
    if (req.task === 'table') return replyOf(table(pageOf(req)));
    const items = [...promptOf(req).matchAll(/^(\d+)\. /gm)].map((m) => m[1]);
    const text = items.length ? items.map((k) => `${k}. value: NOT FOUND\n${k}. unit: none\n${k}. where: not stated`).join('\n') : 'value: NOT FOUND\nunit: none\nwhere: not stated';
    return replyOf(text);
  };
}
const LETTER_TABLE = (p: number) => (p === 1 ? 'NO TABLE' : p === 2 ? ROWS.slice(0, 3).join('\n') : [...ROWS.slice(3), TOTAL_LINE].join('\n'));

// ---------------------------------------------------------------------------------------------

describe('a copied anchor table', () => {
  it('reads figures as printed, and the rows and total lines of an answer', () => {
    expect(copiedFigure('1,20,000')).toEqual({ raw: '1,20,000', int: 120000, dec: '' });
    expect(copiedFigure('₹ 2,58,00,000.00')).toEqual({ raw: '2,58,00,000.00', int: 25800000, dec: '00' });
    expect(copiedFigure('Rs. 96,75,000')?.int).toBe(9675000);
    expect(copiedFigure('33.33%')).toEqual({ raw: '33.33', int: 33, dec: '33' });
    for (const x of ['-', '', 'about 40,000', '1,20,000 and 5', undefined]) expect(copiedFigure(x)).toBe(null);
    const p = parseTableReply(['Here is the table:', `- ${ROWS[0]}`, ROWS[1], 'ROW | name: No serial Fund | shares: 5,000 | percent: - | amount: -', TOTAL_LINE].join('\n'), 4);
    expect(p.rows.map((r) => [r.no, r.name, r.shares?.int, r.percent?.raw ?? null, r.amount?.int ?? null])).toEqual([
      ['1', 'Harrow Lane Opportunities Fund', 120000, '33.33', 25800000],
      ['2', 'Tamarind Coast Equity Trust', 90000, '25.00', 19350000],
      [null, 'No serial Fund', 5000, null, null],
    ]);
    expect(p.totals.map((t) => t.shares?.int)).toEqual([TOTAL]);
    expect(p.items.map((i) => i.kind)).toEqual(['row', 'row', 'row', 'total']);
    expect(parseTableReply('NO TABLE', 1)).toMatchObject({ noTable: true, rows: [] });
  });

  it('checks a row by arithmetic: shares x price = amount, or shares / total = the percentage', () => {
    expect(amountAgrees(120000, PRICE, copiedFigure('2,58,00,000.00')!)).toBe(true);
    expect(amountAgrees(120000, PRICE, copiedFigure('2,58,00,000')!)).toBe(true);
    expect(amountAgrees(120000, PRICE, copiedFigure('2,58,00,215.00')!)).toBe(false);
    // a price with paise: the amount to the paisa, or to the rupee where it prints none
    expect(amountAgrees(3, 10.5, copiedFigure('31.50')!)).toBe(true);
    expect(amountAgrees(3, 10.5, copiedFigure('32')!)).toBe(true);
    expect(amountAgrees(3, 10.5, copiedFigure('31.00')!)).toBe(false);
    expect(percentAgrees(60000, TOTAL, copiedFigure('16.67')!)).toBe(true);
    expect(percentAgrees(60000, TOTAL, copiedFigure('16.66')!)).toBe(true);
    expect(percentAgrees(60000, TOTAL, copiedFigure('16.69')!)).toBe(false);
    expect(percentAgrees(60000, TOTAL, copiedFigure('16.7')!)).toBe(true);
    expect(percentAgrees(60000, TOTAL, copiedFigure('167')!)).toBe(false);
  });

  it('is taken when every row agrees, the rows add up to the shares allocated and the serial numbers run on, across pages', () => {
    const c = checkCopiedTable([page(2), page(3)], PRICE, TOTAL, ocr);
    expect(c.verified).toBe(true);
    expect(c.rows.map((r) => r.shares?.int)).toEqual([120000, 90000, 60000, 45000, 45000]);
    expect(c.checks.map((x) => x.text).join('\n')).toMatch(/Each of the 5 rows agrees by arithmetic[\s\S]*add up to the 3,60,000 shares[\s\S]*total line copied gives the same[\s\S]*run from 1 to 5[\s\S]*3 of the 5 rows' share figures are also in the OCR text/);
    // percentages alone are enough for a row
    const pctOnly = parseTableReply(ROWS.map((r) => r.replace(/amount: [\d,.]+/, 'amount: -')).join('\n'), 2);
    expect(checkCopiedTable([pctOnly], PRICE, TOTAL, ocr).verified).toBe(true);
  });

  it('is not taken when a row is missing, repeated or misread, the serial numbers skip, or the total line differs', () => {
    const not = (text: string, why: RegExp) => {
      const c = checkCopiedTable([parseTableReply(text, 2)], PRICE, TOTAL, ocr);
      expect(c.verified, text).toBe(false);
      expect(c.checks.filter((x) => !x.ok).map((x) => x.text).join('\n')).toMatch(why);
    };
    not(ROWS.slice(0, 4).join('\n'), /add up to 3,15,000 shares, not the 3,60,000/);
    not([...ROWS, ROWS[4].replace('no: 5', 'no: 6')].join('\n'), /add up to 4,05,000/);
    not([ROWS[0].replace('1,20,000', '1,26,000').replace('33.33', '-'), ...ROWS.slice(1)].join('\n'), /Row 1: the shares agree neither/);
    not([...ROWS.slice(0, 4), ROWS[4].replace('no: 5', 'no: 7')].join('\n'), /serial numbers do not run from 1 to 5/);
    not([...ROWS, TOTAL_LINE.replace('3,60,000', '3,06,000')].join('\n'), /total line copied does not give 3,60,000/);
    expect(checkCopiedTable([], PRICE, TOTAL, ocr)).toMatchObject({ verified: false, rows: [] });
  });

  it('takes a table printed twice once, and leaves two different tables that add up to a person', () => {
    const twice = checkCopiedTable([page(2), page(3), parseTableReply([...ROWS, TOTAL_LINE].join('\n'), 5)], PRICE, TOTAL, ocr);
    expect(twice.verified).toBe(true);
    expect(twice.rows).toHaveLength(5);
    expect(twice.checks.map((x) => x.text)).toContain('The table is printed again on page 5, with the same figures');
    // a second table of other rows that also adds up (here two investors in place of the last three)
    const other = ['ROW | no: 1 | name: A | shares: 1,20,000 | percent: 33.33 | amount: -', 'ROW | no: 2 | name: B | shares: 2,40,000 | percent: 66.67 | amount: -'].join('\n');
    const two = checkCopiedTable([page(2), page(3), parseTableReply(other, 5)], PRICE, TOTAL, ocr);
    expect(two.verified).toBe(false);
    expect(two.checks.filter((x) => !x.ok).map((x) => x.text).join('\n')).toMatch(/Another table that adds up[\s\S]*for a person to decide/);
  });
});

describe('when the table is asked for', () => {
  it('plans one request a scanned page of the public letter, when the count is asked and the price and shares allocated are in use', () => {
    const { corpus, result } = made();
    expect(result.fields[COUNT_FIELD].status).toBe('missing');
    const plan = planAnchorTable(corpus, result.fields, [result.fields[COUNT_FIELD]])!;
    expect(plan).toMatchObject({ price: PRICE, total: TOTAL, pages: [1, 2, 3] });
    expect(plan.doc.docId).toBe('letter');
    expect(plan.requests.map((r) => [r.task, r.table.page, r.pages.length, r.imageTokens! > 0])).toEqual([
      ['table', 1, 0, true],
      ['table', 2, 0, true],
      ['table', 3, 0, true],
    ]);
    // the request names the field only: no value and no reading
    expect(plan.field).toEqual({ id: COUNT_FIELD, fieldKey: COUNT_FIELD, label: result.fields[COUNT_FIELD].label, period: result.fields[COUNT_FIELD].period, unit: 'COUNT' });
  });

  it('plans nothing when the count is not asked, the price is not known, or the letter is not public', () => {
    const { corpus, result } = made();
    expect(planAnchorTable(corpus, result.fields, [])).toBe(null);
    const noPrice = made({ price: false });
    expect(planAnchorTable(noPrice.corpus, noPrice.result.fields, [noPrice.result.fields[COUNT_FIELD]])).toBe(null);
    const internal = made({ confidentiality: 'INTERNAL' });
    expect(planAnchorTable(internal.corpus, internal.result.fields, [internal.result.fields[COUNT_FIELD]])).toBe(null);
  });

  it(`sends at most ${TABLE_PAGES} pages of a longer letter: those with the most figures`, () => {
    const { result } = made();
    const many = Array.from({ length: TABLE_PAGES + 2 }, (_, i) => scanned(i + 1, i === 0 || i === 4 ? ['Covering letter, no figures here'] : Array.from({ length: i + 1 }, (_, k) => `Investor ${k} ${k + 1},000`)));
    const docs = [sourceDocument('letter', 'ANCHOR_ALLOCATION', 'PUBLIC', many.length, many.map((p) => p.pageNo))];
    const corpus = new CaseCorpus(buildCorpus(buildPagesFile(docs, { letter: parsedOf('letter', many) }), docs), docs);
    expect(planAnchorTable(corpus, result.fields, [result.fields[COUNT_FIELD]])!.pages).toEqual([2, 3, 4, 6, 7, 8]);
  });
});

describe('Fill gaps with AI, with the anchor table', () => {
  it('copies the table from the page images after the search, and suggests the count only because the rows add up', async () => {
    const { corpus, result, data } = made();
    const seen: AiRequest[] = [];
    const run = await fillWithTable(corpus, result, standIn(LETTER_TABLE, seen), { pageImages: images, price: [4, 20] });
    const tables = seen.filter((r) => r.task === 'table');
    expect(tables).toHaveLength(3);
    for (const r of tables) {
      expect(r.system).toBe(TABLE_SYSTEM);
      const content = r.content as { type: string }[];
      expect(content.filter((c) => c.type === 'image')).toHaveLength(4);
      expect(content.some((c) => c.type === 'document')).toBe(false);
    }
    // the searches came first
    expect(seen.findIndex((r) => r.task === 'table')).toBeGreaterThan(0);
    const rd = run.readings.find((r) => r.fieldId === COUNT_FIELD)!;
    expect(rd).toMatchObject({ outcome: 'checked', attempts: 3, answered: 3 });
    expect(rd.result).toMatchObject({ value: 5, verified: true, printed: '5 rows' });
    expect(rd.pages).toEqual([1, 2, 3].map((page) => ({ docId: 'letter', page })));
    expect(run.progress.checked).toBe(1);
    expect(run.requests.filter((q) => q.fieldIds.includes(COUNT_FIELD)).length).toBeGreaterThanOrEqual(3);

    // recorded as any reading of the run, it waits on the field for a person
    const ev = readingsEvent(corpus, result, run, data.caseId);
    const reading = (ev.fields.payload!.readings as { fieldId: string }[]).find((r) => r.fieldId === COUNT_FIELD)!;
    expect(reading).toMatchObject({ outcome: 'checked', value: 5, unit: 'COUNT', citation: { docId: 'letter', page: 3 } });
    const events = [makeEvent([], ev.type, { id: 'u1', name: 'Made-up Analyst', role: 'analyst' }, ev.fields)];
    const after = runCase({ ...data, events });
    expect(after.fields[COUNT_FIELD].status).toBe('missing');
    expect(hasCheckedReading(after.fields[COUNT_FIELD])).toBe(true);
  });

  it('suggests nothing when the copied rows do not add up, and says which page was not read', async () => {
    const { corpus, result } = made();
    const lost = await fillWithTable(corpus, result, standIn((p) => (p === 3 ? ROWS[3] : LETTER_TABLE(p))), { pageImages: images });
    const rd = lost.readings.find((r) => r.fieldId === COUNT_FIELD)!;
    expect(rd.outcome).toBe('failed-check');
    expect(rd.result!.checks.filter((c) => !c.ok).map((c) => c.text).join('\n')).toMatch(/add up to 3,15,000/);

    const failing: AiCall = async (req) => {
      if (req.task === 'table' && pageOf(req) === 3) throw new Error('made-up failure');
      return standIn(LETTER_TABLE)(req);
    };
    const half = await fillWithTable(corpus, result, failing, { pageImages: images });
    const h = half.readings.find((r) => r.fieldId === COUNT_FIELD)!;
    expect(h.outcome).toBe('failed-check');
    expect(h.result!.checks.map((c) => c.text)).toContain('Page 3 of the letter could not be read: made-up failure');
  });

  it('sends no page image without the images, when the count is not asked, or past the cost limit', async () => {
    const { corpus, result } = made();
    const seen: AiRequest[] = [];
    await fillWithTable(corpus, result, standIn(LETTER_TABLE, seen), {});
    await fillWithTable(corpus, result, standIn(LETTER_TABLE, seen), { pageImages: images, fields: [result.fields['anchor.amount']].filter(Boolean) });
    expect(seen.filter((r) => r.task === 'table')).toEqual([]);
    // the searches fit in the limit; a page image does not
    const capped = await fillWithTable(corpus, result, standIn(LETTER_TABLE, seen), { pageImages: images, price: [4, 20], costLimitUsd: 0.06, outputTokens: () => 1000 });
    expect(seen.filter((r) => r.task === 'table')).toEqual([]);
    expect(capped.progress.stopped).toBe('cost-limit');
    const rd = capped.readings.find((r) => r.fieldId === COUNT_FIELD)!;
    expect(rd.outcome).not.toBe('checked');
  });

  it('keeps a checked reading of the count from the search, and adds what the table run spent', () => {
    const progress = { fields: 1, requestsPlanned: 1, requestsDone: 1, checked: 1, failedCheck: 0, notFound: 0, errors: 0, inputTokens: 10, outputTokens: 5, costUsd: 0.01, elapsedMs: 5, stopped: null };
    const own: FillReading = { fieldId: COUNT_FIELD, outcome: 'checked', result: null, attempts: 1, answered: 1, pages: [] };
    const run: FillRun = { at: '', model: 'm', readings: [own], progress, requests: [] };
    const table: FillRun = { at: '', model: 'm', readings: [], progress: { ...progress, checked: 0, requestsPlanned: 2, requestsDone: 2, inputTokens: 100, costUsd: 0.5 }, requests: [] };
    const other: FillReading = { ...own, outcome: 'checked', attempts: 2 };
    const merged = withTableReading(run, table, other);
    expect(merged.readings).toEqual([own]);
    expect(merged.progress).toMatchObject({ requestsPlanned: 3, inputTokens: 110, costUsd: 0.51, checked: 1 });
    const replaced = withTableReading({ ...run, readings: [{ ...own, outcome: 'not-found' }] }, table, other);
    expect(replaced.readings).toEqual([other]);
  });
});

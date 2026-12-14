// "Fill gaps with AI" (work package 3): the values the readers left empty are asked of the
// language model in grouped requests on public pages, every answer is checked (with the period
// check for a value of one period), a miss is asked once more with the whole chapter, and what
// was read is a suggestion until a person accepts it. The model is the stand-in Messages API.
// Every page here is made up: the company, the dates and the figures belong to no real offer.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callClaude, type AiCall } from '../src/engine/ai/claude';
import { buildCorpus, buildPagesFile, linesOf, type CorpusPage } from '../src/engine/ai/corpus';
import { acceptanceEvents, fillGaps, gapFields, hasCheckedReading, planRequests, planRetry, readingsEvent } from '../src/engine/ai/fill';
import { checkPeriod } from '../src/engine/ai/periodCheck';
import { CaseCorpus, findManyPrompt, findPages, findValues, sectionFor } from '../src/engine/ai/tasks';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { DEMO_USERS, makeEvent, makerCheckerConflict } from '../src/engine/review/events';
import type { Candidate, FieldRecord, Line, ParsedDocument, ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';
import { standInReader, type GoldField } from '../src/cli/holdoutAi';
import { type MockApi, type MockBlock, type MockRequest, cite, requestDocuments, requestPrompt, startMockApi } from './helpers/mockMessagesApi';

// ---------------------------------------------------------------------------------------------
// A made-up case
// ---------------------------------------------------------------------------------------------

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}
function page(lines: Line[], pageNo: number, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}
/** A figure cell that ends at the given right edge, as figures in a column do. */
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
const C = [370, 460, 550]; // the right edges of three columns of figures
const row = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(C[i], f)));
const YEARS = (y: number) => line(y, [60, 'Particulars'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025'), fig(C[2], 'Fiscal 2024'));
const prose = (y: number, text: string) => line(y, [60, text]);

const SUMMARY = 'SUMMARY OF FINANCIAL INFORMATION';
const BASIS = 'BASIS FOR OFFER PRICE';

const RHP_PAGES: ParsedPage[] = [
  page([prose(740, 'RED HERRING PROSPECTUS'), prose(720, 'NORTHFIELD GASKETS LIMITED'), prose(700, 'Initial public offer of Equity Shares of face value of ₹ 5 each')], 1),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Revenue from operations', '6,143.27', '5,208.61', '4,417.93'),
      row(694, 'Other income', '71.36', '58.14', '48.97'),
      row(682, 'Total income', '6,214.63', '5,266.75', '4,466.90'),
      row(670, 'Finance costs', '183.44', '171.09', '160.57'),
      row(658, 'Depreciation and amortisation expense', '254.18', '231.77', '209.46'),
      row(646, 'Profit before tax', '702.31', '611.85', '498.26'),
      row(634, 'Profit for the year', '527.19', '455.63', '371.48'),
    ],
    2,
    SUMMARY,
  ),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF ASSETS AND LIABILITIES'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Total assets', '9,318.74', '8,406.12', '7,552.39'),
      row(694, 'Equity share capital', '318.50', '318.50', '318.50'),
      row(682, 'Total equity', '3,871.56', '3,344.37', '2,888.74'),
    ],
    3,
    SUMMARY,
  ),
  page(
    [
      prose(750, 'Key performance indicators'),
      line(736, [400, '(₹ in million, except percentages)']),
      YEARS(722),
      row(706, 'EBITDA', '1,139.93', '1,014.71', '868.29'),
      row(694, 'EBITDA Margin (%)', '18.56', '19.48', '19.65'),
      row(682, 'Return on Net Worth (%)', '13.62', '13.62', '12.81'),
    ],
    4,
    BASIS,
  ),
  page(
    [
      prose(750, 'Revenue by market'),
      line(736, [430, '(₹ in million)']),
      line(722, [60, 'Particulars'], fig(C[0], 'Domestic'), fig(C[1], 'Exports')),
      row(706, 'Revenue from operations', '4,907.11', '1,236.16'),
    ],
    5,
    'OUR BUSINESS',
  ),
  page(
    [
      prose(750, 'Results of operations'),
      prose(730, 'Our revenue from operations was ₹ 6,143.27 million and ₹ 5,208.61 million in Fiscal 2026 and Fiscal 2025, respectively.'),
      prose(710, 'Our finance costs for Fiscal 2024 were ₹ 160.57 million.'),
      prose(690, 'Total equity'),
      prose(678, '3,871.56'),
    ],
    6,
    'MANAGEMENT’S DISCUSSION AND ANALYSIS',
  ),
  ...[7, 8, 9, 10, 11, 12].map((n) =>
    page([prose(750, `Risk factor ${n}`), prose(730, `We depend on a small number of suppliers of rubber compounds and a delay at plant ${n} could harm our business.`), prose(710, 'Our Promoters will continue to hold a majority of our Equity Shares after the Offer.')], n, 'RISK FACTORS'),
  ),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF CASH FLOWS'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Net cash generated from operating activities', '804.52', '733.18', '640.07'),
    ],
    13,
    SUMMARY,
  ),
];

const ANCHOR_PAGES: ParsedPage[] = [
  page([prose(750, 'Sub: Allocation to Anchor Investors'), prose(730, 'The Company has allocated 46,25,000 Equity Shares to Anchor Investors at ₹ 412 per Equity Share.')], 1),
  page([prose(750, 'Number of Anchor Investors 19'), prose(730, 'Each Anchor Investor was allotted Equity Shares in one or more schemes.')], 2),
];

const POLICY_PAGES: ParsedPage[] = [page([prose(750, 'INVESTMENT POLICY'), prose(730, 'Internal ceiling for one issuer: ₹ 7,431.25 million. Revenue from operations of the issuer must exceed the floor.')], 1)];

function sourceDocument(docId: string, docType: SourceDocument['docType'], confidentiality: SourceDocument['confidentiality'], pageCount: number, rank: number): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality, checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages: [], hierarchyRank: rank,
  };
}
const DOCS = [sourceDocument('rhp', 'RHP', 'PUBLIC', RHP_PAGES.length, 1), sourceDocument('anchor', 'ANCHOR_ALLOCATION', 'PUBLIC', 2, 2), sourceDocument('policy', 'INVESTMENT_POLICY', 'CONFIDENTIAL', 1, 9)];
const parsedOf = (docId: string, pages: ParsedPage[]): ParsedDocument => ({ docId, pages, printedPageIndex: {}, sections: [], warnings: [] });
const PARSED = { rhp: parsedOf('rhp', RHP_PAGES), anchor: parsedOf('anchor', ANCHOR_PAGES), policy: parsedOf('policy', POLICY_PAGES) };

let n = 0;
/** A value the readers did read, on a page of the prospectus. */
const stated = (fieldKey: string, period: string | null, value: number, pageNo: number, section: string | null, unit: Candidate['unit'] = 'INR'): Candidate =>
  ({ id: `c${n++}`, fieldKey, period, value, unit, rawText: String(value), citation: { docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', page: pageNo, section, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: 1, precision: 10_000 }) as Candidate;

/** The case: the readers read the two earlier years of the statements and left Fiscal 2026 empty. */
const DATA: CaseData = {
  caseId: 'made-up',
  title: 'Made-up case',
  createdAt: '2026-10-14T10:00:00+05:30',
  createdBy: 'u',
  docs: DOCS,
  candidates: [
    stated('fin.revenue', 'FY2025', 5_208_610_000, 2, SUMMARY),
    stated('fin.revenue', 'FY2024', 4_417_930_000, 2, SUMMARY),
    stated('fin.otherIncome', 'FY2026', 71_360_000, 2, SUMMARY),
    stated('fin.totalIncome', 'FY2026', 6_214_630_000, 2, SUMMARY),
    stated('fin.pbt', 'FY2025', 611_850_000, 2, SUMMARY),
    stated('fin.totalAssets', 'FY2025', 8_406_120_000, 3, SUMMARY),
    stated('fin.cfo', 'FY2025', 733_180_000, 13, SUMMARY),
    // a year is part of the case once five lines of the statements were read for it
    stated('fin.pat', 'FY2026', 527_190_000, 2, SUMMARY),
    stated('fin.totalEquity', 'FY2026', 3_871_560_000, 3, SUMMARY),
    stated('fin.totalBorrowings', 'FY2026', 1_412_800_000, 3, SUMMARY),
    stated('fin.pat', 'FY2025', 455_630_000, 2, SUMMARY),
    stated('fin.totalEquity', 'FY2025', 3_344_370_000, 3, SUMMARY),
    stated('fin.otherIncome', 'FY2025', 58_140_000, 2, SUMMARY),
    stated('fin.totalIncome', 'FY2025', 5_266_750_000, 2, SUMMARY),
    stated('fin.pat', 'FY2024', 371_480_000, 2, SUMMARY),
    stated('fin.totalEquity', 'FY2024', 2_888_740_000, 3, SUMMARY),
    stated('fin.otherIncome', 'FY2024', 48_970_000, 2, SUMMARY),
    stated('fin.totalIncome', 'FY2024', 4_466_900_000, 2, SUMMARY),
    stated('kpi.ebitda', 'FY2025', 1_014_710_000, 4, BASIS),
    stated('anchor.price', null, 412, 1, null, 'INR_PER_SHARE'),
  ],
  docNotes: {},
  baseParams: DEFAULT_PARAMS,
  events: [],
};
// the anchor price was read from the anchor filing, not the prospectus
DATA.candidates[DATA.candidates.length - 1].citation = { docId: 'anchor', fileName: 'anchor.pdf', docType: 'ANCHOR_ALLOCATION', page: 1, section: null, excerpt: '' };

const pagesFile = buildPagesFile(DOCS, PARSED);
const corpus = new CaseCorpus(buildCorpus(pagesFile, DOCS), DOCS);
const base = runCase(DATA);
const F = (id: string): FieldRecord => base.fields[id];
const P = (docId: string, pageNo: number): CorpusPage => corpus.page(docId, pageNo)!;
const span = (p: CorpusPage, text: string) => {
  const start = p.text.indexOf(text);
  if (start < 0) throw new Error(`not on the page: ${text}`);
  return { start, end: start + text.length };
};

// ---------------------------------------------------------------------------------------------
// The stand-in model
// ---------------------------------------------------------------------------------------------

/** What the stand-in answers for one value: the figure, the passage it quotes, and the unit. */
type Scripted = { value: string; quote: RegExp | string; unit?: string } | null;

/** The values a request asks for, in its own order: the label and period words of each. */
const askedIn = (req: MockRequest): string[] => {
  const prompt = requestPrompt(req);
  const items = [...prompt.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => m[2]);
  if (items.length) return items;
  // one value: "Find this value in the attached pages: <label>, for <period>."
  const one = /^Find this value in the attached pages: (.+)$/m.exec(prompt);
  return [one ? one[1] : prompt];
};

/** A reply in the form the request asks for: numbered when several values were asked. */
function reply(req: MockRequest, answerFor: (item: string) => Scripted): { kind: 'reply'; blocks: MockBlock[] } {
  const items = askedIn(req);
  const many = /^Find each of these/.test(requestPrompt(req));
  const blocks: MockBlock[] = [];
  items.forEach((item, i) => {
    const k = many ? `${i + 1}. ` : '';
    const a = answerFor(item);
    const c = a ? cite(req, a.quote) : null;
    if (!a || !c) blocks.push({ text: `${k}value: NOT FOUND\n${k}unit: none\n${k}where: not stated on the attached pages\n` });
    else blocks.push({ text: `${k}value: ` }, { text: a.value, citations: [c] }, { text: `\n${k}unit: ${a.unit ?? '₹ million'}\n${k}where: the row quoted\n` });
  });
  return { kind: 'reply', blocks };
}

describe('fill gaps with AI', () => {
  let api: MockApi;
  let call: AiCall;
  beforeAll(async () => {
    api = await startMockApi();
    call = (req) => callClaude({ baseUrl: api.url, model: 'claude-opus-5-5', apiKey: 'test-key' }, req);
  });
  afterAll(async () => {
    await api.close();
  });
  const requestsFrom = (at: number) => api.requests.slice(at);
  const titles = (req: MockRequest) => requestDocuments(req).map((d) => d.title);

  // -------------------------------------------------------------------------------------------
  describe('the page file keeps where every cell stands', () => {
    it('gives back the lines with their cells, the page width and the chapter', () => {
      const p = P('rhp', 2);
      expect(p.section).toBe(SUMMARY);
      expect(p.width).toBe(612);
      const lines = linesOf(p)!;
      const revenue = lines.find((l) => l.text.startsWith('Revenue from operations'))!;
      expect(revenue.cells.map((c) => c.text)).toEqual(['Revenue from operations', '6,143.27', '5,208.61', '4,417.93']);
      expect(revenue.cells.map((c) => c.x1)).toEqual([60 + 23 * 5, ...C]);
    });
    it('has no lines to give for a page stored without its cells', () => {
      const { cells: _cells, ...old } = P('rhp', 2);
      expect(linesOf(old)).toBeNull();
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the period check', () => {
    const p2 = P('rhp', 2);
    it('goes by the heading of the column the figure stands in', () => {
      const s = span(p2, 'Revenue from operations 6,143.27 5,208.61 4,417.93');
      expect(checkPeriod(p2, s, '6,143.27', 'FY2026')).toMatchObject({ ok: true, by: 'column' });
      const next = checkPeriod(p2, s, '5,208.61', 'FY2026')!;
      expect(next).toMatchObject({ ok: false, by: 'column' });
      expect(next.text).toBe('Period: the figure stands in the column for FY2025, not FY2026');
      expect(checkPeriod(p2, s, '4,417.93', 'FY2024')).toMatchObject({ ok: true, by: 'column' });
    });
    it('takes a figure printed for two periods when one of its columns is the period asked for', () => {
      const p4 = P('rhp', 4);
      const s = span(p4, 'Return on Net Worth (%) 13.62 13.62 12.81');
      expect(checkPeriod(p4, s, '13.62', 'FY2025')).toMatchObject({ ok: true, by: 'column' });
      expect(checkPeriod(p4, s, '13.62', 'FY2026')).toMatchObject({ ok: true, by: 'column' });
      expect(checkPeriod(p4, s, '13.62', 'FY2024')).toMatchObject({ ok: false, by: 'column' });
    });
    it('goes by the order of a sentence that gives as many figures as periods', () => {
      const p6 = P('rhp', 6);
      const s = span(p6, 'Our revenue from operations was ₹ 6,143.27 million and ₹ 5,208.61 million in Fiscal 2026 and Fiscal 2025, respectively.');
      expect(checkPeriod(p6, s, '6,143.27', 'FY2026')).toMatchObject({ ok: true, by: 'order' });
      expect(checkPeriod(p6, s, '5,208.61', 'FY2026')).toMatchObject({ ok: false, by: 'order' });
      expect(checkPeriod(p6, s, '5,208.61', 'FY2025')).toMatchObject({ ok: true, by: 'order' });
    });
    it('goes by the one period a sentence names', () => {
      const p6 = P('rhp', 6);
      const s = span(p6, 'Our finance costs for Fiscal 2024 were ₹ 160.57 million.');
      expect(checkPeriod(p6, s, '160.57', 'FY2024')).toMatchObject({ ok: true, by: 'passage' });
      expect(checkPeriod(p6, s, '160.57', 'FY2026')).toMatchObject({ ok: false, by: 'passage' });
    });
    it('turns away a figure that is one of several in a row whose headings are not periods', () => {
      const p5 = P('rhp', 5);
      const s = span(p5, 'Revenue from operations 4,907.11 1,236.16');
      const r = checkPeriod(p5, s, '4,907.11', 'FY2026')!;
      expect(r).toMatchObject({ ok: false, by: 'none' });
      expect(r.text).toMatch(/one of several in its row/);
    });
    it('takes a figure alone in its line only where the cited page names the period', () => {
      const p6 = P('rhp', 6);
      const s = span(p6, 'Total equity\n3,871.56');
      expect(checkPeriod(p6, s, '3,871.56', 'FY2026')).toMatchObject({ ok: true, by: 'page' });
      // the page says nothing of Fiscal 2023
      expect(checkPeriod(p6, s, '3,871.56', 'FY2023')).toMatchObject({ ok: false, by: 'page' });
    });
    it('cannot date a row of figures on a page stored without its cells', () => {
      const { cells: _cells, ...old } = p2;
      const s = span(old, 'Revenue from operations 6,143.27 5,208.61 4,417.93');
      expect(checkPeriod(old, s, '6,143.27', 'FY2026')).toMatchObject({ ok: false, by: 'none' });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('several values in one request', () => {
    const fields = [F('fin.revenue@FY2026'), F('fin.pbt@FY2026'), F('fin.financeCost@FY2026')];
    const pages = [P('rhp', 2), P('rhp', 6)];
    const hits = pages.map((p) => ({ docId: p.docId, page: p.page, score: 1 }));

    it('asks for them as a numbered list and takes each answer by its number', async () => {
      const at = api.requests.length;
      api.handle((req) =>
        reply(req, (item) =>
          item.startsWith('Revenue from operations') ? { value: '6,143.27', quote: 'Revenue from operations 6,143.27 5,208.61 4,417.93' } : item.startsWith('Profit before tax') ? { value: '702.31', quote: 'Profit before tax 702.31 611.85 498.26' } : null,
        ),
      );
      const out = await findValues(corpus, pages, hits, fields, call);
      expect(requestsFrom(at)).toHaveLength(1);
      expect(requestPrompt(api.requests[at])).toBe(findManyPrompt(fields));
      expect(requestPrompt(api.requests[at])).toContain('1. Revenue from operations, for the fiscal year ended March 31, 2026');
      expect(out.map((r) => r.fieldId)).toEqual(fields.map((f) => f.id));
      expect(out[0]).toMatchObject({ found: true, value: 6_143_270_000, verified: true });
      expect(out[1]).toMatchObject({ found: true, value: 702_310_000, verified: true });
      expect(out[2]).toMatchObject({ found: false, verified: false });
      // each answer is checked against its own passage
      expect(out[0].sources.map((s) => s.quote)).toEqual(['Revenue from operations 6,143.27 5,208.61 4,417.93']);
      expect(out[1].sources.map((s) => s.quote)).toEqual(['Profit before tax 702.31 611.85 498.26']);
    });

    it('turns away the figure of the next column, which passes every other check', async () => {
      api.handle((req) => reply(req, (item) => (item.startsWith('Revenue from operations') ? { value: '5,208.61', quote: 'Revenue from operations 6,143.27 5,208.61 4,417.93' } : null)));
      const [r] = await findValues(corpus, pages, hits, fields, call);
      expect(r.found).toBe(true);
      expect(r.verified).toBe(false);
      const failed = r.checks.filter((c) => !c.ok);
      expect(failed).toEqual([{ ok: false, kind: 'period', text: 'Period: the figure stands in the column for FY2025, not FY2026' }]);
      // the page, the passage, the figure and the scale are all in order: only the period is wrong
      expect(r.checks.filter((c) => c.ok).length).toBeGreaterThanOrEqual(4);
    });

    it('takes answers without numbers by their order, and leaves a list it cannot follow unanswered', async () => {
      api.handle((req) => {
        const a = cite(req, 'Revenue from operations 6,143.27 5,208.61 4,417.93')!;
        const b = cite(req, 'Profit before tax 702.31 611.85 498.26')!;
        return {
          kind: 'reply',
          blocks: [
            { text: 'value: ' }, { text: '6,143.27', citations: [a] }, { text: '\nunit: ₹ million\nwhere: summary statement\n' },
            { text: 'value: ' }, { text: '702.31', citations: [b] }, { text: '\nunit: ₹ million\nwhere: summary statement\n' },
            { text: 'value: NOT FOUND\nunit: none\nwhere: -\n' },
          ],
        };
      });
      const byOrder = await findValues(corpus, pages, hits, fields, call);
      expect(byOrder.map((r) => r.value)).toEqual([6_143_270_000, 702_310_000, null]);
      expect(byOrder.map((r) => r.verified)).toEqual([true, true, false]);

      // two answers for three values, without numbers: nothing says which value each belongs to
      api.handle((req) => {
        const a = cite(req, 'Profit before tax 702.31 611.85 498.26')!;
        return { kind: 'reply', blocks: [{ text: 'value: ' }, { text: '702.31', citations: [a] }, { text: '\nunit: ₹ million\nwhere: -\nvalue: NOT FOUND\nunit: none\nwhere: -\n' }] };
      });
      const lost = await findValues(corpus, pages, hits, fields, call);
      expect(lost.map((r) => r.found)).toEqual([false, false, false]);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the pages picked for a value', () => {
    it('knows the chapter a value is printed in', () => {
      // where the same value was read for another year
      expect(sectionFor(corpus, F('fin.revenue@FY2026'), base.fields)).toEqual({ docId: 'rhp', section: SUMMARY });
      // where the other lines of its statement were read
      expect(sectionFor(corpus, F('fin.financeCost@FY2026'), base.fields)).toEqual({ docId: 'rhp', section: SUMMARY });
      // where the other key indicators were read
      expect(sectionFor(corpus, F('kpi.ebitdaMargin@FY2026'), base.fields)).toEqual({ docId: 'rhp', section: BASIS });
      // a short document without chapters that the rest of its group was read from, taken whole
      expect(sectionFor(corpus, F('anchor.investorCount'), base.fields)).toEqual({ docId: 'anchor', section: null });
      // a value with no place of its own
      expect(sectionFor(corpus, F('issuer.industry'), base.fields)).toBeNull();
    });
    it('falls back on the chapter the format prescribes, and the document the value is filed in', () => {
      const nothingRead = Object.fromEntries(Object.entries(base.fields).map(([id, f]) => [id, { ...f, candidates: [], primary: null }]));
      expect(sectionFor(corpus, F('kpi.ebitdaMargin@FY2026'), nothingRead)).toEqual({ docId: 'rhp', section: BASIS });
      expect(sectionFor(corpus, F('anchor.investorCount'), nothingRead)).toEqual({ docId: 'anchor', section: null });
    });
    it('adds the pages of the chapter to what the search picked, and gives up none of those', () => {
      const f = F('fin.cfo@FY2026');
      const alone = findPages(corpus, f, [], 2);
      const withChapter = findPages(corpus, f, [], 2, { docId: 'rhp', section: SUMMARY });
      for (const p of alone.pages) expect(withChapter.pages).toContain(p);
      expect(withChapter.pages.length).toBeGreaterThanOrEqual(alone.pages.length);
      // a page of the chapter that the search alone did not pick is added
      expect(alone.pages).not.toContain(P('rhp', 3));
      expect(withChapter.pages).toContain(P('rhp', 3));
      expect(withChapter.pages.filter((p) => p.section === SUMMARY).length).toBeGreaterThan(alone.pages.filter((p) => p.section === SUMMARY).length);
      expect(withChapter.hits).toHaveLength(withChapter.pages.length);
      expect(withChapter.hits.map((h) => h.page)).toEqual(withChapter.pages.map((p) => p.page));
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the plan of a run', () => {
    const gaps = [F('fin.revenue@FY2026'), F('fin.pbt@FY2026'), F('fin.financeCost@FY2026'), F('fin.totalAssets@FY2026'), F('anchor.investorCount'), F('issuer.business')];

    it('asks together the values whose pages overlap, a text value alone, and plans the same way every time', () => {
      const plan = planRequests(corpus, gaps, base.fields);
      expect(plan.noPages).toEqual([]);
      const of = (id: string) => plan.requests.find((q) => q.fields.some((f) => f.id === id))!;
      // the three lines of the statement of profit and loss share their pages
      expect(of('fin.revenue@FY2026')).toBe(of('fin.pbt@FY2026'));
      expect(of('fin.revenue@FY2026')).toBe(of('fin.financeCost@FY2026'));
      expect(of('fin.revenue@FY2026').pages).toContain(P('rhp', 2));
      expect(of('anchor.investorCount').pages).toEqual(expect.arrayContaining([P('anchor', 1), P('anchor', 2)]));
      // a value whose pages are mostly elsewhere is asked on its own
      const apart = planRequests(corpus, [F('fin.revenue@FY2026'), F('fin.pbt@FY2026'), F('anchor.investorCount')], base.fields);
      const anchor = apart.requests.find((q) => q.fields.some((f) => f.id === 'anchor.investorCount'))!;
      expect(anchor.fields.map((f) => f.id)).toEqual(['anchor.investorCount']);
      expect(anchor.pages).toEqual(expect.arrayContaining([P('anchor', 1), P('anchor', 2)]));
      expect(apart.requests).toHaveLength(2);
      // a text value is a sentence or two with its own figure check
      expect(of('issuer.business').fields).toHaveLength(1);
      expect(plan.requests.length).toBeLessThan(gaps.length);
      for (const q of plan.requests) expect(q.hits.map((h) => `${h.docId}|${h.page}`)).toEqual(q.pages.map((p) => `${p.docId}|${p.page}`));
      const again = planRequests(corpus, gaps, base.fields);
      expect(again.requests.map((q) => [q.fields.map((f) => f.id), q.pages.map((p) => `${p.docId}|${p.page}`)])).toEqual(plan.requests.map((q) => [q.fields.map((f) => f.id), q.pages.map((p) => `${p.docId}|${p.page}`)]));
    });
    it('keeps a request within its limits', () => {
      const plan = planRequests(corpus, gaps, base.fields, { maxFields: 2 });
      for (const q of plan.requests) expect(q.fields.length).toBeLessThanOrEqual(2);
      const narrow = planRequests(corpus, gaps, base.fields, { maxPages: 1 });
      // no value can join another's request when a request holds one page: each is asked with its own pages
      expect(narrow.requests).toHaveLength(gaps.length);
    });
    it('asks again with the whole chapter, then the next pages of the search', () => {
      const f = F('fin.cfo@FY2026');
      // a page of the chapter and the two best pages of the search outside it were sent the first time
      const sent = new Map([[f.id, [P('rhp', 2), P('rhp', 4), P('rhp', 7)]]]);
      const [retry] = planRetry(corpus, [f], base.fields, sent, { retryNextPages: 2 });
      expect(retry.attempt).toBe(2);
      const chapter = corpus.pages.filter((p) => p.docId === 'rhp' && p.section === SUMMARY);
      expect(chapter.map((p) => p.page)).toEqual([2, 3, 13]);
      // the whole chapter in page order, with the page already sent (the model reads the chapter as a whole)
      expect(retry.pages.slice(0, 3)).toEqual(chapter);
      // then pages of the search from outside the chapter that were not sent before
      const more = retry.pages.slice(3);
      expect(more.length).toBeLessThanOrEqual(2);
      for (const p of more) expect(p.section).not.toBe(SUMMARY);
      for (const p of more) expect(sent.get(f.id)).not.toContain(p);
      expect(more.map((p) => p.page)).toEqual([8, 9]);
      // nothing sent before: the search's own best pages outside the chapter come next
      const [fresh] = planRetry(corpus, [f], base.fields, new Map(), { retryNextPages: 2 });
      expect(fresh.pages.slice(3).map((p) => p.page)).toEqual([4, 7]);
    });
    it('keeps the best pages of a chapter longer than the limit, in page order', () => {
      const f = F('fin.cfo@FY2026');
      const [retry] = planRetry(corpus, [f], base.fields, new Map(), { retrySectionPages: 1, retryNextPages: 0 });
      expect(retry.pages.map((p) => p.page)).toEqual([13]);
      // the two best pages of the chapter are 13 and 3, in that order of the search: they are sent in page order
      const [two] = planRetry(corpus, [f], base.fields, new Map(), { retrySectionPages: 2, retryNextPages: 0 });
      expect(two.pages.map((p) => p.page)).toEqual([3, 13]);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a run', () => {
    const ANSWERS: Record<string, Scripted> = {
      'Revenue from operations': { value: '6,143.27', quote: 'Revenue from operations 6,143.27 5,208.61 4,417.93' },
      'Profit before tax': { value: '702.31', quote: 'Profit before tax 702.31 611.85 498.26' },
      'Finance cost': { value: '183.44', quote: 'Finance costs 183.44 171.09 160.57' },
      'Total assets': { value: '9,318.74', quote: 'Total assets 9,318.74 8,406.12 7,552.39' },
      'Net cash from operating activities': { value: '804.52', quote: 'Net cash generated from operating activities 804.52 733.18 640.07' },
    };
    const scripted = (item: string): Scripted => Object.entries(ANSWERS).find(([label]) => item.startsWith(label))?.[1] ?? null;
    const gaps = () => [F('fin.revenue@FY2026'), F('fin.pbt@FY2026'), F('fin.financeCost@FY2026'), F('fin.totalAssets@FY2026'), F('anchor.investorCount')];

    it('reads the values in fewer requests than values, on public pages only', async () => {
      const at = api.requests.length;
      api.handle((req) => reply(req, scripted));
      const seen: number[] = [];
      const run = await fillGaps(corpus, base, call, { fields: gaps(), retry: false, onProgress: (p) => seen.push(p.requestsDone) });
      const sent = requestsFrom(at);
      expect(sent.length).toBeLessThan(gaps().length);
      expect(run.requests).toHaveLength(sent.length);
      expect(run.readings.map((r) => [r.fieldId, r.outcome])).toEqual([
        ['fin.revenue@FY2026', 'checked'],
        ['fin.pbt@FY2026', 'checked'],
        ['fin.financeCost@FY2026', 'checked'],
        ['fin.totalAssets@FY2026', 'checked'],
        ['anchor.investorCount', 'not-found'],
      ]);
      expect(run.readings[0].result).toMatchObject({ value: 6_143_270_000, verified: true });
      expect(run.progress).toMatchObject({ fields: 5, checked: 4, failedCheck: 0, notFound: 1, stopped: null, requestsDone: sent.length, requestsPlanned: sent.length });
      expect(seen[seen.length - 1]).toBe(sent.length);
      // nothing of the internal policy document is ever sent: not its pages, not its words
      for (const req of sent) {
        expect(titles(req).some((t) => t.startsWith(corpus.key('policy')))).toBe(false);
        expect(JSON.stringify(req.body)).not.toContain('7,431.25');
        expect(JSON.stringify(req.body)).not.toContain('Internal ceiling');
      }
      expect(corpus.pages.some((p) => p.docId === 'policy')).toBe(false);
    });

    it('asks once more, with the whole chapter, for a value not found or turned away', async () => {
      const at = api.requests.length;
      const fields = [F('fin.cfo@FY2026'), F('fin.revenue@FY2026')];
      const asked = new Map<string, number>();
      api.handle((req) =>
        reply(req, (item) => {
          const label = Object.keys(ANSWERS).find((l) => item.startsWith(l)) ?? item;
          const n = (asked.get(label) ?? 0) + 1;
          asked.set(label, n);
          if (n > 1) return scripted(item);
          // asked the first time, the model misses the cash flow and gives revenue from the wrong column
          return label === 'Revenue from operations' ? { value: '5,208.61', quote: 'Revenue from operations 6,143.27 5,208.61 4,417.93' } : null;
        }),
      );
      const run = await fillGaps(corpus, base, call, { fields });
      const [cfo, revenue] = run.readings;
      expect(cfo).toMatchObject({ outcome: 'checked', attempts: 2 });
      expect(cfo.result).toMatchObject({ value: 804_520_000, verified: true });
      expect(revenue).toMatchObject({ outcome: 'checked', attempts: 2 });
      expect(revenue.result).toMatchObject({ value: 6_143_270_000, verified: true });
      expect(run.progress).toMatchObject({ checked: 2, failedCheck: 0, notFound: 0 });
      // both are asked again in one request, which carries every page of their chapter
      const retries = run.requests.filter((q) => q.attempt === 2);
      expect(retries).toHaveLength(1);
      expect(retries[0].fieldIds).toEqual(['fin.cfo@FY2026', 'fin.revenue@FY2026']);
      for (const pageNo of [2, 3, 13]) expect(retries[0].pages).toContainEqual(expect.objectContaining({ docId: 'rhp', page: pageNo }));
      expect(requestsFrom(at)).toHaveLength(run.requests.length);
      expect(run.progress.requestsDone).toBe(run.requests.length);
    });

    it('keeps the answer that failed a check when asking again finds nothing', async () => {
      let asked = 0;
      api.handle((req) => reply(req, (item) => (item.startsWith('Revenue from operations') && asked++ === 0 ? { value: '5,208.61', quote: 'Revenue from operations 6,143.27 5,208.61 4,417.93' } : null)));
      const run = await fillGaps(corpus, base, call, { fields: [F('fin.revenue@FY2026')] });
      expect(run.readings[0]).toMatchObject({ outcome: 'failed-check', attempts: 2 });
      expect(run.readings[0].result?.answer.value).toBe('5,208.61');
      expect(run.progress).toMatchObject({ checked: 0, failedCheck: 1, notFound: 0 });
    });

    it('never has more requests in flight than it was told', async () => {
      let inFlight = 0;
      let most = 0;
      api.handle(async (req) => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((ok) => setTimeout(ok, 30));
        inFlight--;
        return reply(req, scripted);
      });
      const fields = [...gaps(), F('fin.cfo@FY2026'), F('kpi.ebitdaMargin@FY2026'), F('issuer.business')];
      const run = await fillGaps(corpus, base, call, { fields, maxPages: 1, retry: false, parallel: 2 });
      expect(run.requests.length).toBeGreaterThan(2);
      expect(most).toBe(2);
      most = 0;
      await fillGaps(corpus, base, call, { fields, maxPages: 1, retry: false, parallel: 1 });
      expect(most).toBe(1);
    });

    it('stops before the request that would pass the cost limit', async () => {
      const at = api.requests.length;
      api.handle((req) => reply(req, scripted));
      const fields = [...gaps(), F('fin.cfo@FY2026')];
      // a price at which one request costs more than the limit allows for two
      const run = await fillGaps(corpus, base, call, { fields, maxPages: 1, retry: false, parallel: 1, price: [1000, 1000], costLimitUsd: 4 });
      expect(run.progress.stopped).toBe('cost-limit');
      expect(requestsFrom(at).length).toBeLessThan(fields.length);
      expect(run.progress.costUsd).toBeLessThanOrEqual(4);
      const notAsked = run.readings.filter((r) => r.outcome === 'not-asked');
      expect(notAsked.length).toBeGreaterThan(0);
      for (const r of notAsked) expect(r.note).toBe('Not asked: the cost limit was reached');
      // without a price the spend is not known, so no limit can apply and the run goes through
      const free = await fillGaps(corpus, base, call, { fields, maxPages: 1, retry: false, parallel: 1, costLimitUsd: 0.0001 });
      expect(free.progress).toMatchObject({ stopped: null, costUsd: null });
    });

    it('stops when it is told to, and at an error that every request would meet', async () => {
      const ctl = new AbortController();
      api.handle((req) => {
        ctl.abort();
        return reply(req, scripted);
      });
      const stopped = await fillGaps(corpus, base, call, { fields: [...gaps(), F('fin.cfo@FY2026')], maxPages: 1, parallel: 1, signal: ctl.signal });
      expect(stopped.progress.stopped).toBe('stopped');
      expect(stopped.readings.some((r) => r.outcome === 'not-asked')).toBe(true);

      const at = api.requests.length;
      api.handle(() => ({ kind: 'error', status: 401, type: 'authentication_error', message: 'invalid x-api-key' }));
      const refused = await fillGaps(corpus, base, call, { fields: [...gaps(), F('fin.cfo@FY2026')], maxPages: 1, parallel: 1 });
      expect(refused.progress.stopped).toBe('error');
      expect(requestsFrom(at)).toHaveLength(1);
      expect(refused.readings[0].outcome).toBe('error');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the case record', () => {
    const analyst = DEMO_USERS.find((u) => u.role === 'analyst')!;
    const reviewer = DEMO_USERS.find((u) => u.role === 'reviewer')!;
    const label = (c: { fileName: string; page: number | null }) => `${c.fileName} p.${c.page}`;

    /** A run in which revenue is read right, profit before tax from the wrong column, and the rest not found. */
    async function recorded(): Promise<{ events: ReviewEvent[]; run: Awaited<ReturnType<typeof fillGaps>> }> {
      api.handle((req) =>
        reply(req, (item) =>
          item.startsWith('Revenue from operations') ? { value: '6,143.27', quote: 'Revenue from operations 6,143.27 5,208.61 4,417.93' } : item.startsWith('Profit before tax') ? { value: '611.85', quote: 'Profit before tax 702.31 611.85 498.26' } : null,
        ),
      );
      const run = await fillGaps(corpus, base, call, { fields: [F('fin.revenue@FY2026'), F('fin.pbt@FY2026'), F('fin.financeCost@FY2026')], retry: false });
      const ev = readingsEvent(corpus, base, run, DATA.caseId);
      const events = [makeEvent([], 'pipeline-run', { id: 'system', name: 'System', role: 'system' }, {})];
      events.push(makeEvent(events, ev.type, analyst, ev.fields));
      return { events, run };
    }

    it('keeps a checked reading as a suggestion: the value is not used, and the case version does not move', async () => {
      const { events } = await recorded();
      const r = runCase(DATA, events);
      const f = r.fields['fin.revenue@FY2026'];
      expect(f.status).toBe('missing');
      expect(f.value).toBeNull();
      expect(f.aiReading).toMatchObject({ outcome: 'checked', value: 6_143_270_000, model: 'claude-opus-5-5', attempts: 1 });
      expect(f.aiReading!.citation).toMatchObject({ docId: 'rhp', fileName: 'rhp.pdf', page: 2, section: SUMMARY, excerpt: 'Revenue from operations 6,143.27 5,208.61 4,417.93' });
      expect(f.aiReading!.citation!.bbox).toBeTruthy();
      expect(hasCheckedReading(f)).toBe(true);
      // recording what the model read changes no value: the version is the one before it
      expect(events[1].version).toBe(events[0].version);
      expect(r.stats.withValue).toBe(base.stats.withValue);
      expect(r.metrics).toEqual(runCase(DATA, [events[0]]).metrics);
      const x = r.exceptions.find((e) => e.id === 'missing:fin.revenue@FY2026')!;
      expect(x.status).toBe('open');
      expect(x.detail).toContain('AI reading, checked: ');
      expect(x.detail).toContain('rhp.pdf, page 2');
      expect(x.detail).toContain('It is a suggestion and is not used until a person accepts it.');
      // the page of a reading nobody accepted is named in the text only: the exception cites nothing for it
      expect(x.citations).toEqual([]);
    });

    it('leaves a reading that failed a check with the exception, the answer shown, and never offers it', async () => {
      const { events } = await recorded();
      const r = runCase(DATA, events);
      const f = r.fields['fin.pbt@FY2026'];
      expect(f.status).toBe('missing');
      expect(f.aiReading).toMatchObject({ outcome: 'failed-check', answer: { value: '611.85' } });
      expect(hasCheckedReading(f)).toBe(false);
      const x = r.exceptions.find((e) => e.id === 'missing:fin.pbt@FY2026')!;
      expect(x.status).toBe('open');
      expect(x.detail).toContain("The model's answer: 611.85 ₹ million (rhp.pdf, page 2)");
      expect(x.detail).toContain('Failed: Period: the figure stands in the column for FY2025, not FY2026');
      // it cannot be accepted as a reading: a person enters the value by hand
      expect(acceptanceEvents([f], 'It looks right to me', label)).toEqual([]);
      // a value that was not found is recorded as searched
      expect(r.fields['fin.financeCost@FY2026'].aiReading).toMatchObject({ outcome: 'not-found', value: null, citation: null });
      expect(r.exceptions.find((e) => e.id === 'missing:fin.financeCost@FY2026')!.detail).toMatch(/An AI search of \d+ public pages? did not find it either\./);
    });

    it('uses an accepted reading as an analyst input that cites the page, and runs the cross-checks again', async () => {
      const { events } = await recorded();
      const before = runCase(DATA, events);
      const toAccept = Object.values(before.fields).filter(hasCheckedReading);
      expect(toAccept.map((f) => f.id)).toEqual(['fin.revenue@FY2026']);
      const accept = acceptanceEvents(toAccept, 'Read against the page: the figure and the year match', label, 'batch-1');
      expect(accept).toHaveLength(1);
      for (const a of accept) events.push(makeEvent(events, a.type, analyst, a.fields));
      const r = runCase(DATA, events);
      const f = r.fields['fin.revenue@FY2026'];
      expect(f.status).toBe('analyst-input');
      expect(f.value).toBe(6_143_270_000);
      expect(f.override).toMatchObject({ kind: 'analyst-input', by: analyst.name, reason: 'Read against the page: the figure and the year match', ai: { model: 'claude-opus-5-5', batch: 'batch-1' } });
      expect(f.override!.source).toBe('rhp.pdf p.2 (AI reading, checked against the page)');
      expect(f.override!.citation).toMatchObject({ docId: 'rhp', page: 2, excerpt: 'Revenue from operations 6,143.27 5,208.61 4,417.93' });
      expect(f.override!.ai!.readingEventId).toBe(events[1].id);
      expect(events[2].version).toBe(events[1].version + 1);
      // the gap is closed, and the exception shows who closed it and from which page
      const x = r.exceptions.find((e) => e.id === 'missing:fin.revenue@FY2026')!;
      expect(x.status).toBe('resolved');
      expect(x.citations).toEqual([f.override!.citation]);
      // total income = revenue + other income now has all three values, and adds up
      const check = r.checks.find((c) => c.id === 'pl-total-income@FY2026') ?? r.checks.find((c) => /total income/i.test(c.label) && c.id.endsWith('@FY2026'))!;
      expect(check.status).toBe('pass');
      expect(before.checks.find((c) => c.id === check.id)!.status).not.toBe('pass');
      // the person who accepted the value cannot approve a section that uses it
      expect(makerCheckerConflict(events, analyst.id, ['fin.revenue@FY2026'])).toEqual(['fin.revenue@FY2026']);
      expect(makerCheckerConflict(events, reviewer.id, ['fin.revenue@FY2026'])).toEqual([]);
    });

    it('shows the cross-check failing when the accepted value does not add up', async () => {
      // the model reads total income for revenue: a figure of the right year that passes every check of the reading
      api.handle((req) => reply(req, (item) => (item.startsWith('Revenue from operations') ? { value: '6,214.63', quote: 'Total income 6,214.63 5,266.75 4,466.90' } : null)));
      const run = await fillGaps(corpus, base, call, { fields: [F('fin.revenue@FY2026')], retry: false });
      expect(run.readings[0].outcome).toBe('checked');
      const ev = readingsEvent(corpus, base, run, DATA.caseId);
      const events = [makeEvent([], ev.type, analyst, ev.fields)];
      for (const a of acceptanceEvents(Object.values(runCase(DATA, events).fields).filter(hasCheckedReading), 'Accepted without reading the row', label)) events.push(makeEvent(events, a.type, analyst, a.fields));
      const r = runCase(DATA, events);
      expect(r.fields['fin.revenue@FY2026'].value).toBe(6_214_630_000);
      const check = r.checks.find((c) => /total income/i.test(c.label) && c.id.endsWith('@FY2026'))!;
      expect(check.status).toBe('fail');
      expect(r.exceptions.some((e) => e.status === 'open' && e.type === 'validation-failure' && /total income/i.test(`${e.title} ${e.detail}`))).toBe(true);
    });

    it('cites the page only for the value that was checked against it', async () => {
      const { events } = await recorded();
      const [a] = acceptanceEvents(Object.values(runCase(DATA, events).fields).filter(hasCheckedReading), 'Typed over the reading', label);
      // the person changed the figure before recording it
      events.push(makeEvent(events, a.type, analyst, { ...a.fields, after: 6_143_000_000 }));
      const f = runCase(DATA, events).fields['fin.revenue@FY2026'];
      expect(f.value).toBe(6_143_000_000);
      expect(f.override!.ai).toMatchObject({ model: 'claude-opus-5-5' });
      expect(f.override!.citation).toBeUndefined();
    });

    it('drops a reading whose page is no longer part of the case, and one that cites a document that is not public', async () => {
      const { events } = await recorded();
      const removed = [...events, makeEvent(events, 'document-removed', analyst, { target: { kind: 'document', id: 'rhp' }, reason: 'Superseded' })];
      expect(runCase(DATA, removed).fields['fin.revenue@FY2026'].aiReading).toBeUndefined();
      // an event that claims a reading from the internal policy is not a reading the search can have made
      const forged = JSON.parse(JSON.stringify(events)) as ReviewEvent[];
      const readings = (forged[1].payload as { readings: { fieldId: string; citation: { docId: string } | null }[] }).readings;
      readings.find((x) => x.fieldId === 'fin.revenue@FY2026')!.citation!.docId = 'policy';
      expect(runCase(DATA, forged).fields['fin.revenue@FY2026'].aiReading).toBeUndefined();
    });

    it('lists the gaps of a case: critical values first, then the others the note uses, public and single-valued only', () => {
      const gaps = gapFields(base);
      expect(gaps.length).toBeGreaterThan(10);
      const firstOther = gaps.findIndex((f) => f.mandatory !== 'critical');
      expect(gaps.slice(0, firstOther).every((f) => f.mandatory === 'critical')).toBe(true);
      expect(gaps.slice(firstOther).every((f) => f.mandatory === 'non-critical')).toBe(true);
      expect(gaps.every((f) => f.status === 'missing' && f.unit !== 'TABLE' && f.unit !== 'LIST')).toBe(true);
      // the bank's own policy and exposure are never asked of a model
      expect(gaps.some((f) => f.group === 'policy' || f.group === 'exposure')).toBe(false);
      expect(gaps.map((f) => f.id)).toContain('fin.revenue@FY2026');
      // a value the readers did read is not a gap
      expect(gaps.map((f) => f.id)).not.toContain('fin.totalIncome@FY2026');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the stand-in reader of the holdout run', () => {
    const gold: GoldField[] = [
      { id: 'fin.revenue@FY2026', value: 6_143_270_000, file: 'rhp.pdf', page: 2, evidence: 'Revenue from operations 6,143.27 5,208.61 4,417.93' },
      { id: 'fin.financeCost@FY2026', value: 183_440_000, file: 'rhp.pdf', page: 2, evidence: 'Finance costs 183.44 171.09 160.57' },
      { id: 'fin.cfo@FY2026', value: 804_520_000, file: 'rhp.pdf', page: 13, evidence: 'Net cash generated from operating activities 804.52 733.18 640.07' },
    ];
    const key = new Map(gold.map((g) => [g.id, g]));
    const files = new Map(DOCS.map((d) => [corpus.key(d.docId), d.fileName]));
    const same = (_id: string, v: unknown, g: GoldField) => typeof v === 'number' && typeof g.value === 'number' && Math.abs(v - g.value) < 0.5;
    const fields = () => [F('fin.revenue@FY2026'), F('fin.financeCost@FY2026'), F('fin.cfo@FY2026'), F('fin.pbt@FY2026')];

    it('answers from the page the answer key names, only when that page was sent', async () => {
      api.handle(standInReader('key', fields(), key, files, same));
      const out = await findValues(corpus, [P('rhp', 2)], [{ docId: 'rhp', page: 2, score: 1 }], fields(), call);
      expect(out.map((r) => [r.fieldId, r.found, r.value, r.verified])).toEqual([
        ['fin.revenue@FY2026', true, 6_143_270_000, true],
        ['fin.financeCost@FY2026', true, 183_440_000, true],
        // its page was not sent
        ['fin.cfo@FY2026', false, null, false],
        // it has no answer key
        ['fin.pbt@FY2026', false, null, false],
      ]);
      const one = await findValues(corpus, [P('rhp', 13)], [{ docId: 'rhp', page: 13, score: 1 }], [F('fin.cfo@FY2026')], call);
      expect(one[0]).toMatchObject({ found: true, value: 804_520_000, verified: true });
    });
    it('does not answer from another page that was sent, even when it prints the same figure for the same year', async () => {
      const elsewhere = page([prose(750, 'Cash flows'), prose(730, 'Net cash generated from operating activities was ₹ 804.52 million in Fiscal 2026.')], 1, 'MANAGEMENT’S DISCUSSION AND ANALYSIS');
      const docs = [sourceDocument('mdna', 'RHP', 'PUBLIC', 1, 1)];
      const small = new CaseCorpus(buildCorpus(buildPagesFile(docs, { mdna: parsedOf('mdna', [elsewhere]) }), docs), docs);
      const f = F('fin.cfo@FY2026');
      const ask = async (g: GoldField) => {
        api.handle(standInReader('key', [f], new Map([[f.id, g]]), new Map([[small.key('mdna'), 'mdna.pdf']]), same));
        return (await findValues(small, small.pages, [{ docId: 'mdna', page: 1, score: 1 }], [f], call))[0];
      };
      // the answer key names page 13 of the prospectus, which this request does not carry
      expect(await ask(key.get(f.id)!)).toMatchObject({ found: false, value: null, verified: false });
      // the figure on the page sent is readable: named by the answer key, it is read and passes every check
      expect(await ask({ ...key.get(f.id)!, file: 'mdna.pdf', page: 1, evidence: 'Net cash generated from operating activities was ₹ 804.52 million in Fiscal 2026.' })).toMatchObject({ found: true, value: 804_520_000, verified: true });
    });
    it('as the wrong-column reader, never gives back the amount asked for, even beside a note number that equals it', async () => {
      // "6.2" is the note the row refers to; "6.20" is the figure for the year asked
      const notes = page(
        [
          prose(750, 'RESTATED STATEMENT OF ASSETS AND LIABILITIES'),
          line(736, [430, '(₹ in million)']),
          line(722, [60, 'Particulars'], [300, 'Note'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025'), fig(C[2], 'Fiscal 2024')),
          line(706, [60, 'Borrowings'], [300, '6.2'], fig(C[0], '6.20'), fig(C[1], '5.85'), fig(C[2], '5.10')),
        ],
        1,
        SUMMARY,
      );
      const docs = [sourceDocument('notes', 'RHP', 'PUBLIC', 1, 1)];
      const small = new CaseCorpus(buildCorpus(buildPagesFile(docs, { notes: parsedOf('notes', [notes]) }), docs), docs);
      const f = F('fin.stBorrowings@FY2026');
      const g: GoldField = { id: f.id, value: 6_200_000, file: 'notes.pdf', page: 1, evidence: 'Borrowings 6.20' };
      const ask = async (mode: 'key' | 'wrong-column') => {
        api.handle(standInReader(mode, [f], new Map([[f.id, g]]), new Map([[small.key('notes'), 'notes.pdf']]), same));
        return (await findValues(small, small.pages, [{ docId: 'notes', page: 1, score: 1 }], [f], call))[0];
      };
      expect(await ask('key')).toMatchObject({ found: true, value: 6_200_000, verified: true });
      const wrong = await ask('wrong-column');
      expect(wrong).toMatchObject({ found: true, value: 5_850_000, verified: false });
      expect(wrong.checks.filter((c) => !c.ok).map((c) => c.kind)).toEqual(['period']);
    });
    it('as the wrong-column reader, gives the figure of the next column, which the period check turns away', async () => {
      api.handle(standInReader('wrong-column', fields(), key, files, same));
      const out = await findValues(corpus, [P('rhp', 2)], [{ docId: 'rhp', page: 2, score: 1 }], fields(), call);
      expect(out[0]).toMatchObject({ found: true, value: 5_208_610_000, verified: false });
      expect(out[0].checks.filter((c) => !c.ok).map((c) => c.kind)).toEqual(['period']);
      expect(out[1]).toMatchObject({ found: true, value: 171_090_000, verified: false });
    });
  });
});

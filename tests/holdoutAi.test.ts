// The AI step of the holdout run ("npm run holdout -- --ai"): a live run is planned case by case
// and refused before anything is sent when the plan of the whole run is over the cost limit; a case
// over what is left is marked not sent instead of ending the run; a reading whose request failed
// is counted apart from a value not asked; and the report says what the stand-in reader measures
// (a lower bound: it answers only from the page the answer key names). The model is the stand-in
// Messages API. Every page here is made up: the company, the dates and the figures belong to no
// real offer.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BuiltCase } from '../src/cli/buildCase';
import { type AiOptions, type GoldField, type Outcome, aiFindings, aiTotalRows, liveGate, planAi, readerText, scoreAi } from '../src/cli/holdoutAi';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import type { Candidate, FieldRecord, Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';
import { type MockApi, type MockReply, requestPrompt, startMockApi } from './helpers/mockMessagesApi';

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
  page([prose(740, 'RED HERRING PROSPECTUS'), prose(720, 'WESTBROOK VALVES LIMITED'), prose(700, 'Initial public offer of Equity Shares of face value of ₹ 5 each')], 1),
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
    ],
    4,
    BASIS,
  ),
  page(
    [
      prose(750, 'Results of operations'),
      prose(730, 'Our revenue from operations was ₹ 6,143.27 million and ₹ 5,208.61 million in Fiscal 2026 and Fiscal 2025, respectively.'),
      // a figure alone in its line: the row has no other column
      prose(710, 'Total assets'),
      prose(698, '9,318.74'),
    ],
    5,
    'MANAGEMENT’S DISCUSSION AND ANALYSIS',
  ),
  ...[6, 7, 8].map((n) => page([prose(750, `Risk factor ${n}`), prose(730, `We depend on a small number of suppliers of cast iron and a delay at plant ${n} could harm our business.`)], n, 'RISK FACTORS')),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF CASH FLOWS'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Net cash generated from operating activities', '804.52', '733.18', '640.07'),
    ],
    9,
    SUMMARY,
  ),
  // an exhibit that prints the figure under a heading of its own, which no search for the value finds
  page([prose(750, 'Exhibit Q'), line(730, [60, 'Line 7'], fig(C[0], '804.52'))], 10, 'EXHIBITS'),
];

const ANCHOR_PAGES: ParsedPage[] = [
  page([prose(750, 'Sub: Allocation to Anchor Investors'), prose(730, 'The Company has allocated 46,25,000 Equity Shares to Anchor Investors at ₹ 412 per Equity Share.')], 1),
  page([prose(750, 'Number of Anchor Investors 19'), prose(730, 'Each Anchor Investor was allotted Equity Shares in one or more schemes.')], 2),
];

function sourceDocument(docId: string, docType: SourceDocument['docType'], pageCount: number, rank: number): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages: [], hierarchyRank: rank,
  };
}
const DOCS = [sourceDocument('rhp', 'RHP', RHP_PAGES.length, 1), sourceDocument('anchor', 'ANCHOR_ALLOCATION', ANCHOR_PAGES.length, 2)];
const parsedOf = (docId: string, pages: ParsedPage[]): ParsedDocument => ({ docId, pages, printedPageIndex: {}, sections: [], warnings: [] });
const PARSED = { rhp: parsedOf('rhp', RHP_PAGES), anchor: parsedOf('anchor', ANCHOR_PAGES) };

let n = 0;
/** A value the readers did read, on a page of the prospectus. */
const stated = (fieldKey: string, period: string | null, value: number, pageNo: number, section: string | null): Candidate =>
  ({ id: `c${n++}`, fieldKey, period, value, unit: 'INR', rawText: String(value), citation: { docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', page: pageNo, section, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: 1, precision: 10_000 }) as Candidate;

/** The case: the readers read the two earlier years of the statements and left Fiscal 2026 empty. */
const DATA: CaseData = {
  caseId: 'made-up-holdout',
  title: 'Made-up case',
  createdAt: '2026-10-14T10:00:00+05:30',
  createdBy: 'u',
  docs: DOCS,
  candidates: [
    stated('fin.revenue', 'FY2025', 5_208_610_000, 2, SUMMARY),
    stated('fin.revenue', 'FY2024', 4_417_930_000, 2, SUMMARY),
    stated('fin.totalAssets', 'FY2025', 8_406_120_000, 3, SUMMARY),
    stated('fin.cfo', 'FY2025', 733_180_000, 9, SUMMARY),
    // a year is part of the case once five lines of the statements were read for it
    ...(['FY2026', 'FY2025', 'FY2024'] as const).flatMap((y, i) => [
      stated('fin.pat', y, [527_190_000, 455_630_000, 371_480_000][i], 2, SUMMARY),
      stated('fin.totalEquity', y, [3_871_560_000, 3_344_370_000, 2_888_740_000][i], 3, SUMMARY),
      stated('fin.otherIncome', y, [71_360_000, 58_140_000, 48_970_000][i], 2, SUMMARY),
      stated('fin.totalIncome', y, [6_214_630_000, 5_266_750_000, 4_466_900_000][i], 2, SUMMARY),
    ]),
    stated('fin.totalBorrowings', 'FY2026', 1_412_800_000, 3, SUMMARY),
  ],
  docNotes: {},
  baseParams: DEFAULT_PARAMS,
  events: [],
};

const BUILT: BuiltCase = { data: DATA, files: [], parsed: PARSED };
const base = runCase(DATA);

/** The answer key of the made-up case. */
const GOLD: GoldField[] = [
  // printed on its page, in a row of three periods
  { id: 'fin.revenue@FY2026', value: 6_143_270_000, file: 'rhp.pdf', page: 2, evidence: 'Revenue from operations 6,143.27 5,208.61 4,417.93' },
  // printed alone in its line
  { id: 'fin.totalAssets@FY2026', value: 9_318_740_000, file: 'rhp.pdf', page: 5, evidence: '9,318.74' },
  // the answer key names the exhibit, which is never sent; the summary statement that is sent prints the same figure
  { id: 'fin.cfo@FY2026', value: 804_520_000, file: 'rhp.pdf', page: 10, evidence: 'Line 7 804.52' },
  // the answer key names the page of the allocation, which does not print the count
  { id: 'anchor.investorCount', value: 19, file: 'anchor.pdf', page: 1, evidence: 'Allocation to Anchor Investors' },
  // a value with no period
  { id: 'issue.faceValue', value: 5, file: 'rhp.pdf', page: 1, evidence: 'face value of ₹ 5 each' },
];

const matches = (_id: string, v: unknown, g: GoldField) => (typeof v === 'number' && typeof g.value === 'number' ? Math.abs(v - g.value) < 0.5 : v === g.value);
const outcome = (f: FieldRecord | undefined, g: GoldField): Outcome =>
  !f || f.value === null || f.value === undefined || f.status === 'missing' ? 'missing' : f.status === 'conflict' ? 'conflict' : matches(g.id, f.value, g) ? 'correct' : f.status === 'low-confidence' ? 'wrong-flagged' : 'wrong';
const engineAlone = (): Record<Outcome, number> => {
  const c: Record<Outcome, number> = { correct: 0, wrong: 0, 'wrong-flagged': 0, conflict: 0, missing: 0 };
  for (const g of GOLD) c[outcome(base.fields[g.id], g)]++;
  return c;
};

/** A key that only the local stand-in sees. */
const KEY = 'made-up-key-for-the-local-stand-in';
const opts = (o: Partial<AiOptions> = {}): AiOptions => ({ live: false, dry: false, reader: 'key', task: 'gaps', secondSet: 'full', parallel: 4, limitUsd: 15, leftUsd: 15, model: 'claude-opus-5-5', effort: 'medium', baseUrl: '', apiKey: '', halted: null, ...o });
const input = (options: AiOptions, name = 'made-up') => ({ name, built: BUILT, result: base, goldFields: GOLD, outcome, matches, options });
/** A reply that finds nothing, with the input tokens the stand-in reports for it. */
const notFound = (inputTokens: number): MockReply => ({ kind: 'reply', blocks: [{ text: 'value: NOT FOUND\nunit: none\nwhere: not stated on the attached pages\n' }], inputTokens });

describe('the AI step of the holdout run', () => {
  let api: MockApi;
  beforeAll(async () => {
    api = await startMockApi(() => notFound(1000));
  });
  afterAll(async () => {
    await api.close();
  });
  const live = (o: Partial<AiOptions> = {}) => opts({ live: true, baseUrl: api.url, apiKey: KEY, ...o });

  // -------------------------------------------------------------------------------------------
  describe('a live run and its cost limit', () => {
    it('plans every case before anything is sent, and refuses a run whose plan is over the limit', () => {
      const at = api.requests.length;
      const o = live();
      const first = planAi({ name: 'first-case', built: BUILT, result: base, options: o });
      const second = planAi({ name: 'second-case', built: BUILT, result: base, options: o });
      expect(first.mostUsd).toBeGreaterThan(0);
      const total = first.mostUsd! + second.mostUsd!;
      // a limit that covers either case alone, but not the two together
      const limit = total * 0.75;
      expect(limit).toBeGreaterThan(Math.max(first.mostUsd!, second.mostUsd!));
      const gate = liveGate([first, second], { ...o, limitUsd: limit, leftUsd: limit });
      expect(gate.refusal).toMatch(/over the limit/);
      expect(gate.refusal).toMatch(/Nothing was sent/);
      // the plan of each case and of the run is shown first, as an estimate
      const shown = gate.lines.join('\n');
      expect(shown).toContain('first-case');
      expect(shown).toContain('second-case');
      expect(shown).toContain(`about US$${total.toFixed(2)}`);
      expect(shown).not.toMatch(/at most|no more than/);
      expect(api.requests.length).toBe(at);
      // a limit that covers the run lets it go
      expect(liveGate([first, second], { ...o, limitUsd: total + 1, leftUsd: total + 1 }).refusal).toBeNull();
      // without a key, or without a list price for the model, nothing is sent either
      expect(liveGate([first, second], { ...o, limitUsd: total + 1, leftUsd: total + 1, apiKey: '' }).refusal).toMatch(/ANTHROPIC_API_KEY/);
      const unpriced = { ...o, model: 'made-up-model', limitUsd: total + 1, leftUsd: total + 1 };
      expect(liveGate([planAi({ name: 'first-case', built: BUILT, result: base, options: unpriced })], unpriced).refusal).toMatch(/No list price/);
    });

    it('marks a case over what is left of the limit not sent, without ending the run, and sends no case after it', async () => {
      const at = api.requests.length;
      api.handle(() => notFound(1000));
      const plan = planAi({ name: 'made-up', built: BUILT, result: base, options: live() }).mostUsd!;
      const o = live({ limitUsd: plan * 10, leftUsd: plan / 2 });
      const s = await scoreAi(input(o));
      expect(s.sent).toBe(false);
      expect(s.skipped).toMatch(/over what is left of the limit/);
      expect(s.lines.join('\n')).toMatch(/^Not sent: .*Nothing was sent for this case/m);
      // the case is scored by the engine alone
      expect(s.counts).toEqual(engineAlone());
      expect(api.requests.length).toBe(at);
      // a later case is not sent either, even with room left
      o.leftUsd = o.limitUsd;
      const later = await scoreAi(input(o, 'later'));
      expect(later.sent).toBe(false);
      expect(later.skipped).toMatch(/made-up/);
      expect(api.requests.length).toBe(at);
    });

    it('keeps what a case spent when it stops at the cost limit, and sends no case after it', async () => {
      const at = api.requests.length;
      // every reply reports far more input than the plan allows for
      api.handle(() => notFound(2_000_000));
      const plan = planAi({ name: 'made-up', built: BUILT, result: base, options: live() }).mostUsd!;
      const o = live({ parallel: 1, limitUsd: plan * 2, leftUsd: plan * 2 });
      const first = await scoreAi(input(o));
      expect(first.sent).toBe(true);
      expect(first.requests).toBeGreaterThan(0);
      expect(first.costUsd).toBeGreaterThan(0);
      expect(first.lines.join('\n')).toMatch(/the run stopped early \(cost-limit/);
      // what is left of the limit is what the case did not spend, and never below nothing
      expect(o.leftUsd).toBe(Math.max(0, plan * 2 - first.costUsd!));
      const sent = api.requests.length - at;
      expect(sent).toBe(first.requests);
      const second = await scoreAi(input(o, 'second'));
      expect(second.sent).toBe(false);
      expect(second.skipped).toMatch(/cost limit/);
      expect(api.requests.length - at).toBe(sent);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the report', () => {
    it('counts a reading whose request failed apart from a value not asked', async () => {
      api.handle(() => notFound(1000));
      const clean = await scoreAi(input(live({ limitUsd: 1000, leftUsd: 1000 })));
      expect(clean.errors).toBe(0);
      // the requests that ask for profit before tax fail on the service's side
      api.handle((req) => (/Profit before tax/.test(requestPrompt(req)) ? { kind: 'error', status: 500, type: 'api_error', message: 'Internal server error' } : notFound(1000)));
      const o = live({ limitUsd: 1000, leftUsd: 1000 });
      const s = await scoreAi(input(o));
      expect(s.errors).toBeGreaterThan(0);
      expect(s.firstError).toMatch(/returned an error \(500\)/);
      // only the values that have no public page are not asked, as in a run without errors
      expect(s.notAsked).toBe(clean.notAsked);
      expect(s.checked + s.failedCheck + s.notFound + s.notAsked + s.errors).toBe(s.gaps);
      const readings = s.lines.find((l) => l.startsWith('Readings:'))!;
      expect(readings).toContain(`${s.errors} not read: their request failed (The model service returned an error (500)`);
      expect(aiFindings([s], o).join('\n')).toMatch(new RegExp(`Readings whose request failed: ${s.errors}`));
    });

    it('reports the stand-in numbers as a lower bound, and counts values printed on another page that was sent', async () => {
      const o = opts();
      const s = await scoreAi(input(o));
      const cfo = s.lines.find((l) => l.startsWith('| fin.cfo@FY2026 |'))!;
      expect(cfo).toContain('not found: its page was not sent, but another page that was sent prints the value');
      expect(s.printedElsewhere).toBe(1);
      expect(s.unanswered['page-not-sent']).toBe(1);
      const text = [readerText(o), ...aiFindings([s], o)].join('\n');
      expect(text).not.toMatch(/the most a model can add/);
      expect(text).toMatch(/lower bound/);
      expect(text).toContain('for 1 of them the value is printed on another page that was sent');
      // the reader text of a live run and of the wrong-column stand-in say nothing of a bound
      expect(readerText(live())).not.toMatch(/lower bound/);
      expect(readerText(opts({ reader: 'wrong-column' }))).toMatch(/a test of the checks/);
    });

    it('names the page the answer key names, and says when that page does not print the value', async () => {
      const o = opts();
      const s = await scoreAi(input(o));
      const count = s.lines.find((l) => l.startsWith('| anchor.investorCount |'))!;
      expect(count).toContain('not found: its page was sent, but does not print the value');
      expect(s.unanswered['not-printed']).toBe(1);
      const text = aiFindings([s], o).join('\n');
      expect(text).toMatch(new RegExp(`the page the answer key names was among the pages sent for ${s.pageSent}; 1 of these pages does not print the value`));
      expect(text).not.toMatch(/the page that states the value/);
      // the wrong-column stand-in: every reason a value was not answered is counted
      const w = opts({ reader: 'wrong-column' });
      const ws = await scoreAi(input(w));
      expect(ws.unanswered).toMatchObject({ 'page-not-sent': 1, 'not-printed': 1, 'no-period': 1, 'one-figure': 1 });
      const wt = aiFindings([ws], w).join('\n');
      expect(wt).toContain('1 whose answer-key page was not sent');
      expect(wt).toContain('1 whose answer-key page does not print the value');
      expect(wt).toContain('1 with no period or not a number');
      expect(wt).toContain('1 whose row has one figure');
    });

    it('keeps a case that was not sent out of the total with the checked readings accepted', async () => {
      api.handle(() => notFound(1000));
      // the stand-in reader fills a gap of the first case; the second case is over what is left of the limit
      const read = await scoreAi(input(opts(), 'read'));
      expect(read.skipped).toBeNull();
      expect(read.counts.correct).toBeGreaterThan(engineAlone().correct);
      const plan = planAi({ name: 'made-up', built: BUILT, result: base, options: live() }).mostUsd!;
      const unsent = await scoreAi(input(live({ limitUsd: plan * 10, leftUsd: plan / 2 }), 'unsent'));
      expect(unsent.skipped).toBeTruthy();
      const n = GOLD.length;
      const alone = engineAlone();
      const rows = aiTotalRows([
        { n, counts: alone, ai: read },
        { n, counts: alone, ai: unsent },
      ]);
      // every case by the engine alone; the total with AI only over the case that was sent, with its own denominator
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatch(new RegExp(`^\\| all \\| ${2 * n} \\| ${2 * alone.correct} \\(`));
      // the cell of the total with AI gives no count that mixes in the case not sent
      const cells = rows[0].split(' | ');
      expect(cells[3]).toMatch(/^1 of 2 cases not sent/);
      expect(cells[3]).not.toMatch(/\d+ \(/);
      expect(cells[4]).toBe(`${2 * alone.wrong} (engine alone)`);
      expect(rows[1]).toMatch(new RegExp(`^\\| all sent \\(1 of 2 cases\\) \\| ${n} \\| ${alone.correct} \\([\\d.]+%\\) \\| ${read.counts.correct} \\([\\d.]+%\\) \\| ${alone.wrong} and ${read.counts.wrong} \\| ${alone.missing} and ${read.counts.missing} \\|`));
      // with every case sent, one total row as before
      const both = aiTotalRows([
        { n, counts: alone, ai: read },
        { n, counts: alone, ai: read },
      ]);
      const sections = `lowest ${read.sectionsBefore.toFixed(1)}% and ${read.sectionsAfter.toFixed(1)}%`;
      expect(both).toEqual([`| all | ${2 * n} | ${2 * alone.correct} (${((alone.correct / n) * 100).toFixed(1)}%) | ${2 * read.counts.correct} (${((read.counts.correct / n) * 100).toFixed(1)}%) | ${2 * alone.wrong} and ${2 * read.counts.wrong} | ${2 * alone.missing} and ${2 * read.counts.missing} | ${2 * read.checked} | ${2 * read.acceptedRight}, ${2 * read.acceptedWrong}, ${2 * read.acceptedNoKey} | ${sections} |`]);
      // the note sections: by the engine alone, and of the case run again with the readings accepted
      expect(read.sectionsBefore).toBe(base.stats.sectionsPopulatedPct);
      expect(unsent.sectionsAfter).toBe(unsent.sectionsBefore);
      expect(rows[0].split(' | ').at(-1)).toBe(`lowest ${read.sectionsBefore.toFixed(1)}% (engine alone) |`);
    });
  });
});

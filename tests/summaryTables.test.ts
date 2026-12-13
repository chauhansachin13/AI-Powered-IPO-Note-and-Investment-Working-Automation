// The second readers (work package 2): the summary tables an offer document repeats its main
// figures in, read on their own terms, and what agreement between two of the issuer's documents
// means. Every page here is made up: the companies, dates and figures belong to no real offer.

import { describe, expect, it } from 'vitest';
import { periodFromHeader } from '../src/engine/catalog/periods';
import { newContext } from '../src/engine/extract/common';
import { extractDocument } from '../src/engine/extract';
import { extractRhp, shareholdingTotal } from '../src/engine/extract/rhp';
import { cleanLabel, columnPeriods, periodsNamedIn, readSummaryTables, runsFromApril } from '../src/engine/extract/summaryTables';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { isYearHeaderLine, readTables } from '../src/engine/pdf/tables';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { resolveFields } from '../src/engine/resolve/reconcile';
import type { Candidate, Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(lines: Line[], pageNo = 1, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

function sourceDocument(docId: string, docType: SourceDocument['docType'], pageCount = 1): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages: [], hierarchyRank: 1,
  };
}

function documentOf(pages: ParsedPage[], docType: SourceDocument['docType'] = 'ABRIDGED_PROSPECTUS', docId = 'doc') {
  const parsed: ParsedDocument = { docId, pages, printedPageIndex: {}, sections: [], warnings: [] };
  return newContext(sourceDocument(docId, docType, pages.length), parsed);
}

type Ctx = ReturnType<typeof documentOf>;
const all = (ctx: Ctx, key: string, period: string | null = null) => ctx.out.filter((c) => c.fieldKey === key && (period === null || c.period === period));
const value = (ctx: Ctx, key: string, period: string | null = null) => all(ctx, key, period)[0]?.value;
const keys = (ps: ({ key: string } | null)[]) => ps.map((p) => p?.key ?? null);

/** A figure cell that ends at the given right edge, as figures in a column do. */
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
const C = [330, 410, 490, 570]; // the right edges of four columns of figures
const row = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(C[i], f)));

const OPTIONS = { locator: 'Abridged prospectus: summary of financial information', kpiLocator: 'Abridged prospectus: key performance indicators', confidence: 0.92 };

/** The summary of financial information of a made-up abridged prospectus: a sentence, a unit note, headings, rows. */
function summaryPage(rows: Line[], pageNo = 7): ParsedPage {
  return page(
    [
      line(752, [60, 'The following details are derived from the Restated Financial Statements as at and for the three months ended']),
      line(740, [60, 'June 30, 2026 and the Financial Years ended March 31, 2026, March 31, 2025 and']),
      line(728, [60, 'March 31, 2024:']),
      line(712, [400, '(in ₹ millions, except per share data)']),
      line(698, [60, 'Particulars'], [280, 'Three months'], [375, 'Fiscal'], [455, 'Fiscal'], [535, 'Fiscal']),
      line(686, [270, 'ended June 30,'], fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')),
      line(674, fig(C[0], '2026')),
      ...rows,
    ],
    pageNo,
  );
}

const SUMMARY_ROWS = [
  row(660, 'Equity share capital', '210.40', '210.40', '52.60', '52.60'),
  row(648, 'Revenue from operations', '1,234.50', '5,678.90', '4,321.00', '3,210.70'),
  row(636, 'Restated profit for the year', '(77.30)', '412.60', '388.10', '290.45'),
  row(624, 'Net Asset Value per Equity Share(4)', '48.11', '49.52', '40.07', '31.90'),
  row(612, 'Total borrowings(5)', '905.25', '880.00', '760.40', '512.35'),
  row(600, 'Net Worth(3)', '2,150.75', '2,228.05', '1,815.45', '1,427.35'),
];

describe('the periods a sentence names', () => {
  it('reads them in the order they are named, a part of a year and whole years', () => {
    expect(keys(periodsNamedIn('as at and for the three months ended June 30, 2026 and the Financial Years ended March 31, 2026, March 31, 2025 and March 31, 2024'))).toEqual(['3M2026-06', 'FY2026', 'FY2025', 'FY2024']);
    expect(keys(periodsNamedIn('for the six-month period ended on September 30, 2026 and for Fiscals 2026, 2025 and 2024'))).toEqual(['6M2026-09', 'FY2026', 'FY2025', 'FY2024']);
    expect(keys(periodsNamedIn('for the period ended on July 31, 2026* and the financial years 2025-26, 2024-25 and 2023-24'))).toEqual(['4M2026-07', 'FY2026', 'FY2025', 'FY2024']);
  });

  it('gives a year without a month the month of the date before it, and names nothing where the text names no period', () => {
    expect(keys(periodsNamedIn('for the six months ended September 30, 2026 and 2025'))).toEqual(['6M2026-09', '6M2025-09']);
    expect(periodsNamedIn('Summary of the financial information of our Company')).toEqual([]);
  });

  it('knows a part-year period that cannot be one of an offer document', () => {
    const [threeToJune, sixToSeptember, sixToJune] = periodsNamedIn('three months ended June 30, 2026, six months ended September 30, 2026, six months ended June 30, 2026');
    expect(runsFromApril(threeToJune)).toBe(true);
    expect(runsFromApril(sixToSeptember)).toBe(true);
    expect(runsFromApril(sixToJune)).toBe(false);
  });
});

describe('a row label as its words alone', () => {
  it('drops item numbers, footnote marks, reference brackets, short names and units', () => {
    expect(cleanLabel('2 Net Worth (1)').label).toBe('net worth');
    expect(cleanLabel('Net Asset Value Per Equity Share(4)').label).toBe('net asset value per equity share');
    expect(cleanLabel('Restated profit after tax (PAT)').label).toBe('restated profit after tax');
    expect(cleanLabel('EBITDA2').label).toBe('ebitda');
    expect(cleanLabel('EBITDA (V = I-II+III+IV)').label).toBe('ebitda');
    expect(cleanLabel('EBITDA (₹ in million)')).toEqual({ label: 'ebitda', scale: 'MILLION', pct: false });
    expect(cleanLabel('Gross Margin (%)')).toEqual({ label: 'gross margin', scale: null, pct: true });
  });

  it('keeps the words of a bracket that says which part of the measure the row is', () => {
    expect(cleanLabel('Revenue from operations (From India)').label).toBe('revenue from operations from india');
  });

  it('drops a bracket in capitals only where it is the short name of the words before it', () => {
    expect(cleanLabel('Return on Net Worth (RoNW) (%)').label).toBe('return on net worth');
    expect(cleanLabel('Earnings before interest, taxes, depreciation and amortisation (EBITDA)').label).toBe('earnings before interest taxes depreciation and amortisation');
    expect(cleanLabel('Profit/(Loss) after tax (PAT)').label).toBe('profit loss after tax');
    // a market, a length of time, a line of business: the row is a part of the measure, or another measure
    expect(cleanLabel('Revenue from operations (USA)').label).toBe('revenue from operations usa');
    expect(cleanLabel('EBITDA (TTM)').label).toBe('ebitda ttm');
    expect(cleanLabel('Total income (SA)').label).toBe('total income sa');
    expect(cleanLabel('Gross Profit (OEM)').label).toBe('gross profit oem');
    // a short name alone on its line is the end of the label above it, not a row of its own
    expect(cleanLabel('(“PAT”)').label).toBe('');
  });
});

describe('the summary of financial information of an abridged prospectus', () => {
  it('reads each figure under the period the sentence names for its column, in the unit the note gives', () => {
    const ctx = documentOf([summaryPage(SUMMARY_ROWS)]);
    const n = readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(n).toBe(16);
    expect(value(ctx, 'fin.revenue', '3M2026-06')).toBe(1_234_500_000);
    expect(value(ctx, 'fin.revenue', 'FY2026')).toBe(5_678_900_000);
    expect(value(ctx, 'fin.revenue', 'FY2024')).toBe(3_210_700_000);
    expect(value(ctx, 'fin.pat', '3M2026-06')).toBe(-77_300_000);
    expect(value(ctx, 'fin.shareCapital', 'FY2025')).toBe(52_600_000);
    expect(value(ctx, 'val.navPerShare', 'FY2026')).toBe(49.52);
    // the issuer's own measures are not taken for lines of the statements
    expect(all(ctx, 'fin.totalBorrowings')).toEqual([]);
    expect(all(ctx, 'fin.totalEquity')).toEqual([]);
    const c = all(ctx, 'fin.revenue', 'FY2025')[0];
    expect(c.citation.page).toBe(7);
    expect(c.citation.locator).toBe('Abridged prospectus: summary of financial information');
    expect(c.confidence).toBe(0.92);
    expect(c.notes).toContain('Column periods as named, in order, by the sentence above the table; the year printed over each column agrees');
  });

  it('is what the abridged prospectus is read by (it used to be registered and not read)', () => {
    const p = summaryPage(SUMMARY_ROWS);
    const parsed: ParsedDocument = { docId: 'abridged', pages: [p], printedPageIndex: {}, sections: [], warnings: [] };
    const r = extractDocument(sourceDocument('abridged', 'ABRIDGED_PROSPECTUS'), parsed);
    expect(r.out.find((c) => c.fieldKey === 'fin.revenue' && c.period === 'FY2026')?.value).toBe(5_678_900_000);
    expect(r.notes.join(' ')).toContain('16 figures read from the summary of financial information and the key performance indicators');
    expect(r.notes.join(' ')).not.toMatch(/no extractor/i);
  });

  it('does not read a table whose columns nothing settles', () => {
    // the sentence names four periods; the table has three columns of figures, and no year is printed over them
    const three = page(
      [
        line(752, [60, 'The following details are derived from the Restated Financial Statements for the three months ended June 30, 2026']),
        line(740, [60, 'and the Financial Years ended March 31, 2026, March 31, 2025 and March 31, 2024:']),
        line(724, [400, '(in ₹ millions, except per share data)']),
        line(710, [60, 'Particulars'], [C[1] - 40, 'Audited'], [C[2] - 40, 'Audited'], [C[3] - 40, 'Audited']),
        line(696, [60, 'Equity share capital'], fig(C[1], '210.40'), fig(C[2], '52.60'), fig(C[3], '52.60')),
        line(684, [60, 'Revenue from operations'], fig(C[1], '5,678.90'), fig(C[2], '4,321.00'), fig(C[3], '3,210.70')),
        line(672, [60, 'Restated profit for the year'], fig(C[1], '412.60'), fig(C[2], '388.10'), fig(C[3], '290.45')),
      ],
      7,
    );
    const ctx = documentOf([three]);
    expect(readSummaryTables(ctx, ctx.parsed.pages, OPTIONS)).toBe(0);
    expect(ctx.out).toEqual([]);
    expect(ctx.notes.join(' ')).toMatch(/was not read, because the sentence above it names 4 periods .* and the table has 3 columns of figures/);
  });

  it('does not read a column for a part-year period that cannot run from 1 April, and reads the others', () => {
    const p = page(
      [
        line(752, [60, 'The following details are derived from the Restated Financial Statements for the six months ended June 30, 2026']),
        line(740, [60, 'and the Financial Years ended March 31, 2026, March 31, 2025 and March 31, 2024:']),
        line(724, [400, '(₹ in lakhs)']),
        line(710, [60, 'Particulars'], fig(C[0], '2026'), fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')),
        ...SUMMARY_ROWS,
      ],
      5,
    );
    const ctx = documentOf([p]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(all(ctx, 'fin.revenue').map((c) => c.period)).toEqual(['FY2026', 'FY2025', 'FY2024']);
    expect(value(ctx, 'fin.revenue', 'FY2026')).toBe(567_890_000);
    expect(ctx.notes.join(' ')).toMatch(/the column for the 6 months ended 2026-06-30 is not read/);
  });

  it('does not read a table introduced as a comparison with other companies', () => {
    const p = page(
      [
        line(752, [60, 'The following table compares our figures with those of our listed peers for the Financial Years ended March 31, 2026,']),
        line(740, [60, 'March 31, 2025 and March 31, 2024:']),
        line(724, [400, '(in ₹ millions)']),
        line(710, [60, 'Particulars'], fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')),
        line(696, [60, 'Revenue from operations'], fig(C[1], '5,678.90'), fig(C[2], '4,321.00'), fig(C[3], '3,210.70')),
        line(684, [60, 'EBITDA'], fig(C[1], '912.60'), fig(C[2], '688.10'), fig(C[3], '490.45')),
        line(672, [60, 'Total equity'], fig(C[1], '2,412.60'), fig(C[2], '1,988.10'), fig(C[3], '1,490.45')),
      ],
      9,
    );
    const ctx = documentOf([p]);
    expect(readSummaryTables(ctx, ctx.parsed.pages, OPTIONS)).toBe(0);
    expect(ctx.out).toEqual([]);
  });

  it('uses neither figure where the pages print two different ones for one measure and period', () => {
    const first = summaryPage(SUMMARY_ROWS, 7);
    const second = summaryPage([row(660, 'Equity share capital', '210.40', '210.40', '52.60', '52.60'), row(648, 'Revenue from operations', '1,234.50', '5,678.90', '4,321.00', '3,210.70'), row(636, 'Restated profit for the year', '(77.30)', '398.20', '388.10', '290.45')], 9);
    const ctx = documentOf([first, second]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(all(ctx, 'fin.pat', 'FY2026')).toEqual([]);
    expect(ctx.notes.join(' ')).toMatch(/Profit after tax.*FY2026.*prints 412\.60 .* on page 7 and 398\.20 .* on page 9\. The labels do not say which one is the measure, so neither is used as a reading/);
    // the periods the two pages agree on are read, once per page
    expect(all(ctx, 'fin.pat', 'FY2025').map((c) => [c.value, c.citation.page])).toEqual([[388_100_000, 7], [388_100_000, 9]]);
  });

  it('reads a percentage only where the row or the figure says it is one, and never an amount from a percentage', () => {
    const p = summaryPage([
      ...SUMMARY_ROWS,
      row(588, 'Return on Net Worth', '5.12%', '18.46%', '21.37%', '15.08%'),
      row(576, 'ROCE', '1.12', '1.46', '1.39', '1.20'),
      row(564, 'Gross Margin (%)', '36.14', '52.31', '55.93', '47.86'),
      row(552, 'Gross Profit (%)', '36.14', '52.31', '55.93', '47.86'),
    ]);
    const ctx = documentOf([p]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(value(ctx, 'val.ronw', 'FY2026')).toBe(18.46);
    expect(value(ctx, 'kpi.grossMargin', 'FY2025')).toBe(55.93);
    expect(all(ctx, 'kpi.roce')).toEqual([]);
    expect(all(ctx, 'kpi.grossProfit')).toEqual([]);
  });

  it('reads "Basic" and "Diluted" as earnings per share only under that heading', () => {
    const grouped = summaryPage([...SUMMARY_ROWS, line(588, [60, 'Earnings per Equity Share']), row(576, '- Basic (in ₹) (1)', '(1.84)', '9.81', '9.23', '6.90'), row(564, '- Diluted (in ₹) (2)', '(1.84)', '9.64', '9.10', '6.90')]);
    const ctx = documentOf([grouped]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(value(ctx, 'fin.epsBasic', 'FY2026')).toBe(9.81);
    expect(value(ctx, 'fin.epsDiluted', 'FY2026')).toBe(9.64);
    expect(value(ctx, 'fin.epsBasic', '3M2026-06')).toBe(-1.84);
    const loose = summaryPage([...SUMMARY_ROWS, row(588, '- Basic', '(1.84)', '9.81', '9.23', '6.90'), row(576, '- Diluted', '(1.84)', '9.64', '9.10', '6.90')]);
    const other = documentOf([loose]);
    readSummaryTables(other, other.parsed.pages, OPTIONS);
    expect(all(other, 'fin.epsBasic')).toEqual([]);
    expect(all(other, 'fin.epsDiluted')).toEqual([]);
  });

  it('does not take the figure of one market, or of the last twelve months, for the measure', () => {
    const p = summaryPage([
      row(660, 'Equity share capital', '210.40', '210.40', '52.60', '52.60'),
      row(648, 'Revenue from operations (USA)', '334.50', '1,478.90', '1,121.00', '810.70'),
      row(636, 'Restated profit for the year (PAT)', '(77.30)', '412.60', '388.10', '290.45'),
      row(624, 'Net Asset Value per Equity Share(4)', '48.11', '49.52', '40.07', '31.90'),
      row(612, 'EBITDA (TTM)', '905.25', '880.00', '760.40', '512.35'),
    ]);
    const ctx = documentOf([p]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(all(ctx, 'fin.revenue')).toEqual([]);
    expect(all(ctx, 'kpi.ebitda')).toEqual([]);
    // the short name of the measure, after other words for it, is still the measure
    expect(value(ctx, 'fin.pat', 'FY2026')).toBe(412_600_000);
  });

  it('does not read "Basic" and "Diluted" under a heading that only mentions earnings per share', () => {
    const shares = summaryPage([
      ...SUMMARY_ROWS,
      line(588, [60, 'Weighted average number of equity shares for computing earnings per share']),
      row(576, '- Basic', '2,10,40,000', '2,10,40,000', '2,08,15,000', '2,08,15,000'),
      row(564, '- Diluted', '2,14,90,000', '2,14,90,000', '2,08,15,000', '2,08,15,000'),
    ]);
    const ctx = documentOf([shares]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(all(ctx, 'fin.epsBasic')).toEqual([]);
    expect(all(ctx, 'fin.epsDiluted')).toEqual([]);
    // the rows above it are read as before
    expect(value(ctx, 'fin.revenue', 'FY2026')).toBe(5_678_900_000);
  });

  it('takes the unit from the sentence only where the sentence states it, never from an amount it mentions', () => {
    const under = (first: string) =>
      page(
        [
          line(752, [60, first]),
          line(740, [60, 'June 30, 2026 and the Financial Years ended March 31, 2026, March 31, 2025 and']),
          line(728, [60, 'March 31, 2024 are set out below:']),
          line(698, [60, 'Particulars'], [280, 'Three months'], [375, 'Fiscal'], [455, 'Fiscal'], [535, 'Fiscal']),
          line(686, [270, 'ended June 30,'], fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')),
          line(674, fig(C[0], '2026')),
          ...SUMMARY_ROWS,
        ],
        7,
      );
    const mentioned = documentOf([under('Our Company raised ₹ 37.50 crore before the Offer. Its key figures as at and for the three months ended')]);
    readSummaryTables(mentioned, mentioned.parsed.pages, OPTIONS);
    expect(all(mentioned, 'fin.revenue')).toEqual([]);
    expect(mentioned.notes.join(' ')).toMatch(/Revenue from operations: .* prints it without saying whether the figures are in lakhs, millions or crores; not read/);
    // a figure per share needs no unit of that kind
    expect(value(mentioned, 'val.navPerShare', 'FY2026')).toBe(49.52);
    const stated = documentOf([under('The key figures of our Company (₹ in lakhs) as at and for the three months ended')]);
    readSummaryTables(stated, stated.parsed.pages, OPTIONS);
    expect(value(stated, 'fin.revenue', 'FY2026')).toBe(567_890_000);
  });

  it('does not read a column headed as a year that does not end in March', () => {
    const p = page(
      [
        line(752, [60, 'The key financial information of our Company is set out in the table below:']),
        line(712, [400, '(in ₹ millions, except per share data)']),
        line(698, [60, 'Particulars'], [283, 'Year ended'], [363, 'Year ended'], [443, 'Year ended'], [523, 'Year ended']),
        line(686, [270, 'December 31,'], [360, 'March 31,'], [440, 'March 31,'], [520, 'March 31,']),
        line(674, fig(C[0], '2025'), fig(C[1], '2025'), fig(C[2], '2024'), fig(C[3], '2023')),
        ...SUMMARY_ROWS,
      ],
      7,
    );
    const ctx = documentOf([p]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    // twelve months to December: not the nine months from 1 April, and not a financial year
    expect(ctx.out.filter((c) => c.period !== 'FY2025' && c.period !== 'FY2024' && c.period !== 'FY2023')).toEqual([]);
    expect(value(ctx, 'fin.revenue', 'FY2025')).toBe(5_678_900_000);
    expect(value(ctx, 'fin.revenue', 'FY2023')).toBe(3_210_700_000);
    expect(ctx.notes.join(' ')).toMatch(/the column for the year ended 2025-12-31 is not read/);
  });

  it('takes a table without the rows of a summary for something else', () => {
    const p = summaryPage([row(660, 'Revenue from operations', '1,234.50', '5,678.90', '4,321.00', '3,210.70'), row(648, 'Number of stores', '41', '40', '33', '27')]);
    const ctx = documentOf([p]);
    expect(readSummaryTables(ctx, ctx.parsed.pages, OPTIONS)).toBe(0);
  });
});

describe('a summary table set out over more than one block', () => {
  const headings = [
    line(698, [60, 'Particulars'], [280, 'Three months'], [375, 'Fiscal'], [455, 'Fiscal'], [535, 'Fiscal']),
    line(686, [270, 'ended June 30,'], fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')),
    line(674, fig(C[0], '2026')),
  ];

  it('reads the rows carried over to the next page under the columns and the unit of the first page', () => {
    const first = summaryPage(SUMMARY_ROWS.slice(0, 3), 7);
    // the next page repeats the headings and nothing else: no sentence, no unit note
    const next = page([...headings, row(660, 'Total equity', '2,150.75', '2,228.05', '1,815.45', '1,427.35'), row(648, 'Total assets', '4,150.75', '4,028.05', '3,415.45', '2,827.35')], 8);
    const ctx = documentOf([first, next]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(value(ctx, 'fin.totalEquity', '3M2026-06')).toBe(2_150_750_000);
    expect(value(ctx, 'fin.totalAssets', 'FY2024')).toBe(2_827_350_000);
    const c = all(ctx, 'fin.totalEquity', 'FY2026')[0];
    expect(c.citation.page).toBe(8);
    expect(c.notes).toContain('Table carried on from page 7; its columns and unit as headed there');
    // on its own the second page is no summary table: two rows, and no unit
    const alone = documentOf([next]);
    expect(readSummaryTables(alone, alone.parsed.pages, OPTIONS)).toBe(0);
  });

  it('reads the rows set apart further down the page, without headings of their own', () => {
    const p = summaryPage([
      ...SUMMARY_ROWS.slice(0, 3),
      // a heading that runs over several lines breaks the table in two
      line(600, [60, 'Earnings per Equity Share (of face value of ₹2 each)']),
      line(588, [60, '(not annualised for the part of the year shown first)']),
      line(576, [60, '(for continuing and discontinued operations taken together,']),
      line(564, [60, 'as restated, after the bonus issue and the split of shares,']),
      line(552, [60, 'and adjusted for the shares held by the employee trust,']),
      line(540, [60, 'in accordance with the accounting standard on the subject,']),
      line(528, [60, 'and as certified by the statutory auditors of the Company)']),
      row(500, 'Total equity', '2,150.75', '2,228.05', '1,815.45', '1,427.35'),
      row(488, 'Total assets', '4,150.75', '4,028.05', '3,415.45', '2,827.35'),
    ]);
    expect(readTables(p).length).toBe(2);
    const ctx = documentOf([p]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(value(ctx, 'fin.totalEquity', 'FY2025')).toBe(1_815_450_000);
    expect(all(ctx, 'fin.totalAssets', 'FY2026')[0].notes).toContain('Table carried on from higher up the page; its columns and unit as headed there');
  });

  it('does not carry a table on into a block that has a heading row of its own, in words', () => {
    const p = summaryPage([
      ...SUMMARY_ROWS.slice(0, 4),
      line(600, [60, 'The measures below are set out by the market in which they arose:']),
      line(584, [60, 'Particulars'], [292, 'Domestic'], [375, 'Exports'], [460, 'Others'], [545, 'Total']),
      row(570, 'EBITDA', '310.20', '95.40', '12.10', '417.70'),
      row(558, 'Gross profit', '702.15', '208.30', '25.05', '935.50'),
    ]);
    const ctx = documentOf([p]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    // the columns of the block are markets, not the periods of the table above it
    expect(all(ctx, 'kpi.ebitda')).toEqual([]);
    expect(all(ctx, 'kpi.grossProfit')).toEqual([]);
    expect(value(ctx, 'fin.revenue', 'FY2026')).toBe(5_678_900_000);
  });

  it('dates each column by its own heading where one heading cell runs over all the columns', () => {
    const p = page(
      [
        line(752, [60, 'Our key performance indicators are set out below.']),
        line(736, [400, '(₹ in million)']),
        // one cell over the three columns, then a date over each
        line(722, [60, 'Particulars'], [265, 'As at and for the period or the financial year ended']),
        line(710, [C[1] - 70, 'June 30, 2026'], [C[2] - 75, 'March 31, 2026'], [C[3] - 75, 'March 31, 2025']),
        line(696, [60, 'Revenue from operations'], fig(C[1], '1,234.50'), fig(C[2], '5,678.90'), fig(C[3], '4,321.00')),
        line(684, [60, 'EBITDA'], fig(C[1], '212.60'), fig(C[2], '988.10'), fig(C[3], '690.45')),
        line(672, [60, 'EBITDA Margin (%)'], fig(C[1], '17.22'), fig(C[2], '17.40'), fig(C[3], '15.98')),
      ],
      6,
    );
    const cols = columnPeriods(p, readTables(p)[0]);
    expect('periods' in cols && keys(cols.periods)).toEqual(['3M2026-06', 'FY2026', 'FY2025']);
    expect('periods' in cols && cols.from).toBe('headings');
    const ctx = documentOf([p]);
    readSummaryTables(ctx, ctx.parsed.pages, OPTIONS);
    expect(value(ctx, 'kpi.ebitda', '3M2026-06')).toBe(212_600_000);
    expect(value(ctx, 'kpi.ebitdaMargin', 'FY2025')).toBe(15.98);
    expect(all(ctx, 'kpi.ebitda', 'FY2026')[0].citation.locator).toBe('Abridged prospectus: key performance indicators');
  });
});

describe('column headings with a month, a length or a footnote mark', () => {
  it('takes a line of a date and years, or of a length and years, for a heading and not for a row of figures', () => {
    expect(isYearHeaderLine(line(700, [270, 'July 31, 2026*'], fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')))).toBe(true);
    expect(isYearHeaderLine(line(700, [270, 'three months'], fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')))).toBe(true);
    expect(isYearHeaderLine(line(700, [270, 'August 31,'], fig(C[1], '2026'), fig(C[2], '2025')))).toBe(true);
    expect(isYearHeaderLine(line(700, [60, 'Stores opened'], fig(C[1], '2026'), fig(C[2], '2025')))).toBe(false);
  });

  it('dates a heading whose year stands after a footnote mark, or whose day is printed against the month', () => {
    expect(periodFromHeader('Three months ended June 30, * 2026')?.key).toBe('3M2026-06');
    expect(periodFromHeader('As at June 30,(1) 2026')?.key).toBe('3M2026-06');
    expect(periodFromHeader('Pre-Offer as at June30, 2026#')?.key).toBe('3M2026-06');
    expect(periodFromHeader('As at March 31, 2026')?.key).toBe('FY2026');
  });
});

describe('second readings inside the prospectus', () => {
  /** A page of "Capital Structure" with the shareholding pattern set out the way the prescribed table is. */
  const pattern = (totalRow: Line[]) =>
    page(
      [
        line(752, [60, 'The table below presents the shareholding pattern of our Company as on the date of this Red Herring Prospectus.']),
        line(730, [60, 'Category'], [150, 'Category of shareholder'], [300, 'Nos. of'], [380, 'No. of fully paid up'], [500, 'Shareholding as a %']),
        line(700, [60, '(A)'], [90, 'Promoter and Promoter Group'], fig(330, '6'), fig(450, '2,10,40,000'), fig(560, '68.09')),
        line(686, [60, '(B)'], [90, 'Public'], fig(330, '35'), fig(450, '98,60,000'), fig(560, '31.91')),
        line(672, [60, '(C)'], [90, 'Non Promoter - Non Public'], fig(330, '-'), fig(450, '-'), fig(560, '-')),
        ...totalRow,
      ],
      88,
      'CAPITAL STRUCTURE',
    );

  it('reads all the shares before the offer from the row that closes the shareholding pattern', () => {
    const ctx = documentOf([pattern([line(658, [90, 'Total'], fig(330, '41'), fig(450, '3,09,00,000'), fig(560, '100.00'))])], 'RHP');
    shareholdingTotal(ctx);
    const c = all(ctx, 'cap.preIssueShares')[0];
    expect(c.value).toBe(30_900_000);
    expect(c.citation.page).toBe(88);
    expect(c.citation.locator).toBe('Capital Structure: Our shareholding pattern');
    const summed = documentOf([pattern([line(658, [90, 'Total (A)+(B)+(C)'], fig(330, '41'), fig(450, '3,09,00,000'), fig(560, '100%'))])], 'RHP');
    shareholdingTotal(summed);
    expect(value(summed, 'cap.preIssueShares')).toBe(30_900_000);
  });

  it('takes no figure that is not whole, and never the total of one category', () => {
    // the narrow column wraps the count over two lines
    const wrapped = documentOf([pattern([line(658, [90, 'Total'], fig(330, '41'), fig(450, '3,09,00,0'), fig(560, '100.00')), line(648, fig(450, '00'))])], 'RHP');
    shareholdingTotal(wrapped);
    expect(all(wrapped, 'cap.preIssueShares')).toEqual([]);
    // a whole figure with its last digits on the line below is not whole either
    const carried = documentOf([pattern([line(658, [90, 'Total'], fig(330, '41'), fig(450, '3,09,00,000'), fig(560, '100.00')), line(648, fig(450, ',000'))])], 'RHP');
    shareholdingTotal(carried);
    expect(all(carried, 'cap.preIssueShares')).toEqual([]);
    const category = documentOf([pattern([line(658, [90, 'Total (A)'], fig(330, '6'), fig(450, '2,10,40,000'), fig(560, '100.00'))])], 'RHP');
    shareholdingTotal(category);
    expect(all(category, 'cap.preIssueShares')).toEqual([]);
  });

  it('takes the count only from before the first 100 per cent of the row, never the shares under convertible securities', () => {
    // the count is wrapped; the shares the convertible securities would give stand whole before "% assuming full conversion"
    const convertibles = documentOf(
      [pattern([line(658, [90, 'Total'], fig(330, '41'), fig(450, '3,09,00,0'), fig(560, '100.00'), fig(650, '45,00,000'), fig(720, '100.00')), line(648, fig(450, '00'))])],
      'RHP',
    );
    shareholdingTotal(convertibles);
    expect(all(convertibles, 'cap.preIssueShares')).toEqual([]);
    // the same wrapped count, printed whole further along the row: the piece and what is carried below it spell that figure
    const again = documentOf(
      [pattern([line(658, [90, 'Total'], fig(330, '41'), fig(450, '3,09,00,0'), fig(560, '100.00'), fig(650, '3,09,00,000'), fig(720, '100.00')), line(648, fig(450, '00'))])],
      'RHP',
    );
    shareholdingTotal(again);
    expect(value(again, 'cap.preIssueShares')).toBe(30_900_000);
    // a piece that spells another figure than the whole one further along is no count
    const other = documentOf(
      [pattern([line(658, [90, 'Total'], fig(330, '41'), fig(450, '3,09,00,0'), fig(560, '100.00'), fig(650, '3,09,00,000'), fig(720, '100.00')), line(648, fig(450, '50'))])],
      'RHP',
    );
    shareholdingTotal(other);
    expect(all(other, 'cap.preIssueShares')).toEqual([]);
    // a whole count before the first 100 per cent and another whole figure before a later one: two figures, no reading
    const two = documentOf([pattern([line(658, [90, 'Total'], fig(330, '41'), fig(450, '3,09,00,000'), fig(560, '100.00'), fig(650, '3,54,00,000'), fig(720, '100.00'))])], 'RHP');
    shareholdingTotal(two);
    expect(all(two, 'cap.preIssueShares')).toEqual([]);
  });

  const ratios = page(
    [
      line(752, [220, 'OTHER FINANCIAL INFORMATION']),
      line(730, [60, 'The accounting ratios derived from the Restated Financial Statements as at and for the three months ended']),
      line(718, [60, 'June 30, 2026 and the Financial Years ended March 31, 2026, March 31, 2025 and March 31, 2024 are set out below:']),
      line(700, [470, '(₹ in lakhs)']),
      line(686, [60, 'Particulars'], [280, 'Three months'], [375, 'Fiscal'], [455, 'Fiscal'], [535, 'Fiscal']),
      line(674, [270, 'ended June 30,'], fig(C[1], '2026'), fig(C[2], '2025'), fig(C[3], '2024')),
      line(662, fig(C[0], '2026')),
      row(648, 'Basic EPS (₹)', '2.31', '9.81', '9.23', '6.90'),
      row(636, 'Diluted EPS (₹)', '2.28', '9.64', '9.10', '6.90'),
      row(624, 'Return on Net Worth (%)', '5.12', '18.46', '21.37', '15.08'),
      row(612, 'Net Asset Value per Equity Share (₹)', '48.11', '49.52', '40.07', '31.90'),
      row(600, 'EBITDA (₹ in lakhs)', '1,152.40', '3,410.75', '2,987.60', '1,104.25'),
    ],
    301,
    'OTHER FINANCIAL INFORMATION',
  );

  it('reads earnings per share and return on net worth from the accounting ratios, as second readings', () => {
    const ctx = documentOf([ratios], 'RHP');
    extractRhp(ctx);
    const second = (key: string, period: string) => all(ctx, key, period).filter((c) => c.citation.locator === 'Other Financial Information: accounting ratios');
    expect(second('fin.epsBasic', 'FY2026').map((c) => c.value)).toEqual([9.81]);
    expect(second('fin.epsDiluted', '3M2026-06').map((c) => c.value)).toEqual([2.28]);
    expect(second('val.ronw', 'FY2025').map((c) => c.value)).toEqual([21.37]);
    // the other rows of the table belong to the readers that were there before
    expect(second('val.navPerShare', 'FY2026')).toEqual([]);
    expect(second('kpi.ebitda', 'FY2026')).toEqual([]);
  });

  it('reads "Summary of the Offer Document" where the prospectus has that chapter, and says nothing where it has not', () => {
    const chapter = { ...summaryPage(SUMMARY_ROWS, 21), section: 'SUMMARY OF THE OFFER DOCUMENT' };
    const withChapter = documentOf([chapter], 'RHP');
    extractRhp(withChapter);
    const read = all(withChapter, 'fin.revenue', 'FY2026').filter((c) => c.citation.locator === 'Summary of the Offer Document: summary of financial information');
    expect(read.map((c) => [c.value, c.citation.page])).toEqual([[5_678_900_000, 21]]);
    const without = documentOf([ratios], 'RHP');
    extractRhp(without);
    expect(without.out.filter((c) => /^Summary of the Offer Document/.test(c.citation.locator ?? ''))).toEqual([]);
    expect(without.notes.join(' ')).not.toMatch(/Summary of the Offer Document/);
    expect((without.parsed.chaptersNotFound ?? []).join(' ')).not.toMatch(/Summary of the Offer Document/);
  });

  it('leaves the statements unread when their readers are switched off, and still reads the summary tables', () => {
    const statement = page(
      [
        line(752, [91, 'Restated Statement of Assets and Liabilities']),
        line(738, [476, '(₹ in million)']),
        line(724, [318, 'As at March 31,'], [428, 'As at March 31,']),
        line(712, [133, 'Particulars'], fig(380, '2026'), fig(490, '2025')),
        line(696, [99, 'ASSETS']),
        line(684, [99, 'Inventories'], fig(390, '1,250.40'), fig(500, '1,100.10')),
        line(672, [99, 'Trade Receivables'], fig(390, '2,300.00'), fig(500, '2,010.50')),
        line(660, [99, 'Cash and Cash Equivalents'], fig(390, '410.60'), fig(500, '380.90')),
        line(648, [99, 'Total Current Assets'], fig(390, '3,961.00'), fig(500, '3,491.50')),
        line(636, [99, 'Total Assets'], fig(390, '7,961.00'), fig(500, '6,491.50')),
      ],
      251,
      'RESTATED FINANCIAL INFORMATION',
    );
    const on = documentOf([statement, ratios], 'RHP');
    extractRhp(on);
    expect(value(on, 'fin.inventories', 'FY2026')).toBe(1_250_400_000);
    const off = documentOf([statement, ratios], 'RHP');
    extractRhp(off, { statements: false });
    expect(all(off, 'fin.inventories')).toEqual([]);
    expect(all(off, 'fin.totalAssets')).toEqual([]);
    expect(value(off, 'fin.epsBasic', 'FY2026')).toBe(9.81);
    expect(off.notes.join(' ')).toMatch(/readers of the financial statements were switched off/);
  });
});

describe('the same figure in the prospectus and in the abridged prospectus', () => {
  const docs = [sourceDocument('rhp', 'RHP'), sourceDocument('abridged', 'ABRIDGED_PROSPECTUS'), sourceDocument('draft', 'DRHP'), sourceDocument('ad-1', 'PRICE_BAND_AD'), sourceDocument('ad-2', 'PRICE_BAND_AD')];
  let n = 0;
  const reading = (docId: string, value: number, pageNo = 10): Candidate =>
    ({ id: `${docId}/cap.preIssueShares/${n++}`, fieldKey: 'cap.preIssueShares', period: null, value, unit: 'SHARES', rawText: String(value), citation: { docId, fileName: `${docId}.pdf`, page: pageNo, excerpt: '' }, confidence: docId === 'rhp' ? 0.95 : 0.92, method: 'table', hierarchyRank: 1 }) as Candidate;
  const resolve = (candidates: Candidate[]) => resolveFields({ docs, candidates, params: DEFAULT_PARAMS }).fields['cap.preIssueShares'];

  it('is a validated value, by internal consistency and not by an independent source', () => {
    const f = resolve([reading('rhp', 30_900_000), reading('abridged', 30_900_000, 7)]);
    expect(f.status).toBe('validated');
    expect(f.agreement).toBe('internal');
    expect(f.primary?.citation.docId).toBe('rhp');
    expect(f.notes?.join(' ')).toContain("Consistent in 2 places of the issuer's own documents: rhp.pdf p.10 and abridged.pdf p.7 (internal consistency, not an independent source)");
  });

  it('is a conflict for a person where the two print different figures', () => {
    const f = resolve([reading('rhp', 30_900_000), reading('abridged', 30_900_090, 7)]);
    expect(f.status).toBe('conflict');
    expect(f.agreement).toBeUndefined();
  });

  it('is not confirmed by a second copy of the same kind of document', () => {
    expect(resolve([reading('rhp', 30_900_000)]).status).toBe('single-source');
    // the draft and the final prospectus are read the same way from the same tables
    expect(resolve([reading('rhp', 30_900_000), reading('draft', 30_900_000)]).status).toBe('single-source');
    // and so are two copies of an advertisement
    expect(resolve([reading('ad-1', 30_900_000, 1), reading('ad-2', 30_900_000, 1)]).status).toBe('single-source');
  });

  it('is not confirmed where both readings were made by the reader of summary tables', () => {
    const summary = (docId: string, value: number, pageNo: number): Candidate => ({ ...reading(docId, value, pageNo), reader: 'summary-table' });
    // the same table printed in the prospectus and in the abridged prospectus, known by its labels both times
    const twice = resolve([summary('rhp', 30_900_000, 20), summary('abridged', 30_900_000, 7)]);
    expect(twice.status).toBe('single-source');
    expect(twice.agreement).toBeUndefined();
    expect(twice.notes?.join(' ')).toMatch(/Printed in 2 places \(rhp\.pdf p\.20, abridged\.pdf p\.7\), all read by the reader of summary tables.*one reading made 2 times, not a confirmation/);
    // nor on two pages of one document
    expect(resolve([summary('rhp', 30_900_000, 20), summary('rhp', 30_900_000, 300)]).status).toBe('single-source');
    // a reading made another way and the summary table's reading confirm each other
    const mixed = resolve([reading('rhp', 30_900_000, 300), summary('abridged', 30_900_000, 7)]);
    expect(mixed.status).toBe('validated');
    expect(mixed.agreement).toBe('internal');
    expect(resolve([reading('rhp', 30_900_000, 300), summary('rhp', 30_900_000, 20)]).status).toBe('validated');
  });

  it('is confirmed by an independent source where another kind of source states it too', () => {
    const f = resolve([reading('rhp', 30_900_000), reading('abridged', 30_900_000, 7), reading('ad-1', 30_900_000, 1)]);
    expect(f.status).toBe('validated');
    expect(f.agreement).toBe('independent');
  });
});

describe('a reported total that leaves out one of its parts', () => {
  const rhp = sourceDocument('rhp', 'RHP');
  let n = 0;
  const stated = (doc: SourceDocument, fieldKey: string, value: number, period = 'FY2026'): Candidate =>
    ({ id: `${doc.docId}/${fieldKey}/${n++}`, fieldKey, period, value, unit: 'INR', rawText: String(value), citation: { docId: doc.docId, fileName: doc.fileName, page: 90, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: 1, precision: 10_000 }) as Candidate;
  const caseOf = (totalBorrowings: number): CaseData => ({
    caseId: 'made-up',
    title: 'Made-up case',
    createdAt: '2026-10-14T10:00:00+05:30',
    createdBy: 'u',
    docs: [rhp],
    candidates: [
      stated(rhp, 'fin.revenue', 5_678_900_000),
      stated(rhp, 'fin.pat', 412_600_000),
      stated(rhp, 'fin.totalAssets', 7_961_000_000),
      stated(rhp, 'fin.totalEquity', 2_228_050_000),
      stated(rhp, 'fin.ltBorrowings', 140_300_000),
      stated(rhp, 'fin.stBorrowings', 615_450_000),
      stated(rhp, 'fin.totalBorrowings', totalBorrowings),
    ],
    docNotes: {},
    baseParams: DEFAULT_PARAMS,
    events: [],
  });

  it('is raised with the part it equals and the part that is not in it', () => {
    const r = runCase(caseOf(615_450_000));
    const m = r.metrics['totalDebt@FY2026'];
    expect(m.value).toBe(755_750_000);
    expect(m.reported?.withinTolerance).toBe(false);
    expect(m.messages.join(' ')).toMatch(/The reported figure equals Short-term borrowings \(FY2026\) alone: Long-term borrowings \(FY2026\), .*, is not in it/);
    const e = r.exceptions.find((x) => x.id === 'recalc:totalDebt@FY2026');
    expect(e?.status).toBe('open');
    expect(e?.detail).toMatch(/equals Short-term borrowings \(FY2026\) alone/);
  });

  it('says nothing of the kind where the reported total is right, or differs for another reason', () => {
    const right = runCase(caseOf(755_750_000));
    expect(right.metrics['totalDebt@FY2026'].reported?.withinTolerance).toBe(true);
    expect(right.exceptions.find((x) => x.id === 'recalc:totalDebt@FY2026')).toBeUndefined();
    const other = runCase(caseOf(970_000_000));
    expect(other.metrics['totalDebt@FY2026'].reported?.withinTolerance).toBe(false);
    expect(other.metrics['totalDebt@FY2026'].messages.join(' ')).not.toMatch(/alone/);
  });
});

/**
 * The summary of contingent liabilities as a table, read as printed from made-up pages.
 */
import { describe, expect, it } from 'vitest';
import { newContext } from '../src/engine/extract/common';
import { extractRhp } from '../src/engine/extract/rhp';
import { isContingentHeading, readContingentTable } from '../src/engine/extract/contingent';
import type { Line, ParsedDocument, ParsedPage, SourceDocument, TableValue } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 8 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 8, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(pageNo: number, section: string | null, lines: Line[]): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

/** One column of the latest date: a label that wraps, a heading over the items under it, a footnote mark. */
const oneColumn = page(92, 'SUMMARY OF CONTINGENT LIABILITIES', [
  line(760, [195, 'SUMMARY OF CONTINGENT LIABILITIES']),
  line(740, [72, 'A summary of our contingent liabilities as at September 30, 2026, derived from our Restated Consolidated Financial Information, is set out below:']),
  line(720, [470, '(in ₹ million)']),
  line(710, [90, 'Particulars'], [450, 'As at September 30, 2026']),
  line(695, [76, 'Corporate guarantee given on behalf of a subsidiary towards its working'], [500, '1,318.62']),
  line(685, [76, 'capital facilities']),
  line(673, [76, 'Claims against the Company not acknowledged as debts#']),
  line(661, [76, '- Goods and services tax'], [505, '47.29']),
  line(649, [76, '- Income tax'], [510, '6.83']),
  line(641, [76, '#']),
  line(631, [76, 'Total'], [500, '1,372.74']),
  line(610, [72, 'For further details, see "Restated Consolidated Financial Information - Note 38" on page 301 of this Red Herring Prospectus.']),
]);

/** A column for each period: amounts printed a few points below their label, an item over two lines, a total without a label. */
const fourPeriods = page(64, 'SUMMARY OF CONTINGENT LIABILITY', [
  line(760, [200, 'SUMMARY OF CONTINGENT LIABILITY']),
  line(746, [470, '(₹ In Lakhs)']),
  line(734, [275, 'As at June'], [350, 'As at'], [414, 'As at'], [479, 'As at']),
  line(722, [145, 'Particulars'], [280, '30, 2026'], [339, 'March 31,'], [403, 'March 31,'], [468, 'March 31,']),
  line(711, [351, '2026'], [415, '2025'], [480, '2024']),
  line(697, [78, 'I. Contingent Liabilities']),
  line(683, [78, '(a) bank guarantees given to customers'], [290, '41.17']),
  line(677, [353, '38.92'], [417, '12.06'], [488, '-']),
  line(665, [78, '(b) claims against the company not'], [296, '-']),
  line(659, [360, '-'], [423, '-'], [488, '-']),
  line(653, [78, 'acknowledged as debt']),
  line(641, [148, 'Total (A)'], [290, '41.17'], [353, '38.92'], [417, '12.06'], [488, '-']),
  line(627, [78, 'II. Commitments']),
  line(613, [78, '(a) estimated amount of contracts remaining']),
  line(602, [78, 'to be executed on capital account'], [288, '206.54'], [351, '318.47'], [415, '97.13'], [480, '58.21']),
  line(590, [288, '247.71'], [351, '357.39'], [415, '109.19'], [480, '58.21']),
  line(570, [72, 'For further details on contingent liabilities please refer to the Restated Financial Information on page 211 of this Red Herring Prospectus.']),
]);

describe('the summary of contingent liabilities', () => {
  it('lists each item with its amount, a wrapped label joined and a heading kept over the items under it', () => {
    const t = readContingentTable(oneColumn)!;
    expect(t.columns).toEqual(['Particulars', 'As at September 30, 2026 (in ₹ million)']);
    expect(t.rows).toEqual([
      ['Corporate guarantee given on behalf of a subsidiary towards its working capital facilities', '1,318.62'],
      ['Claims against the Company not acknowledged as debts#', ''],
      ['- Goods and services tax', '47.29'],
      ['- Income tax', '6.83'],
      ['Total', '1,372.74'],
    ]);
    expect(t.doubts).toEqual([]);
  });

  it('puts amounts printed below their label in their row, and keeps a total that has no label', () => {
    const t = readContingentTable(fourPeriods)!;
    expect(t.columns).toEqual(['Particulars', 'As at June 30, 2026 (₹ In Lakhs)', 'As at March 31, 2026 (₹ In Lakhs)', 'As at March 31, 2025 (₹ In Lakhs)', 'As at March 31, 2024 (₹ In Lakhs)']);
    expect(t.rows).toEqual([
      ['I. Contingent Liabilities', '', '', '', ''],
      ['(a) bank guarantees given to customers', '41.17', '38.92', '12.06', '-'],
      ['(b) claims against the company not acknowledged as debt', '-', '-', '-', '-'],
      ['Total (A)', '41.17', '38.92', '12.06', '-'],
      ['II. Commitments', '', '', '', ''],
      ['(a) estimated amount of contracts remaining to be executed on capital account', '206.54', '318.47', '97.13', '58.21'],
      ['(no label printed)', '247.71', '357.39', '109.19', '58.21'],
    ]);
    expect(t.doubts).toEqual([]);
  });

  it('is a table field of the prospectus, cited to the chapter page', () => {
    const doc: SourceDocument = {
      docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
      mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [], hierarchyRank: 1,
    };
    const parsed: ParsedDocument = { docId: 'rhp', pages: [oneColumn], printedPageIndex: {}, sections: [], warnings: [] };
    const ctx = newContext(doc, parsed);
    extractRhp(ctx);
    const c = ctx.out.find((x) => x.fieldKey === 'risk.contingentTable')!;
    expect((c.value as TableValue).rows).toHaveLength(5);
    expect(c.citation).toMatchObject({ page: 92, locator: 'Summary of Contingent Liabilities' });
    expect(c.confidence).toBe(0.85);
  });

  it('is read under its heading only: never from a page without it, nor from a table printed above it', () => {
    // no chapter map: the reader looks through the whole document
    const cover = page(1, null, [
      line(760, [72, 'OFFER FOR SALE BY THE SELLING SHAREHOLDERS']),
      line(740, [90, 'Name of the selling shareholder'], [400, 'Number of shares offered']),
      line(725, [76, 'Larkspur Holdings LLP'], [430, '1,204,318']),
      line(711, [76, 'Ivo Mendes'], [430, '86,450']),
    ]);
    const riskFactor = page(40, null, [
      line(760, [72, 'Contingent liabilities, if they materialise, could adversely affect our financial condition.']),
      line(740, [72, 'As of the latest balance sheet date, the following were outstanding:']),
      line(725, [76, 'Claims not acknowledged as debts'], [430, '12.48']),
    ]);
    const chapter = page(93, null, [
      line(760, [72, 'Summary of related party transactions']),
      line(745, [76, 'Remuneration to directors'], [500, '33.81']),
      line(730, [76, 'Rent paid to a promoter'], [500, '4.17']),
      line(710, [195, 'SUMMARY OF CONTINGENT LIABILITIES']),
      line(695, [90, 'Particulars'], [450, 'As at September 30, 2026']),
      line(680, [76, 'Bank guarantees given'], [500, '214.06']),
      line(665, [76, 'Total'], [500, '214.06']),
    ]);
    expect(readContingentTable(cover)).toBeNull();
    expect(readContingentTable(riskFactor)).toBeNull();
    expect(readContingentTable(chapter)!.rows).toEqual([['Bank guarantees given', '214.06'], ['Total', '214.06']]);
    const doc: SourceDocument = {
      docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
      mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 3, ocrPages: [], hierarchyRank: 1,
    };
    const ctx = newContext(doc, { docId: 'rhp', pages: [cover, riskFactor, chapter], printedPageIndex: {}, sections: [], warnings: [] });
    extractRhp(ctx);
    const c = ctx.out.find((x) => x.fieldKey === 'risk.contingentTable')!;
    expect(c.citation.page).toBe(93);
    expect((c.value as TableValue).rows[0]).toEqual(['Bank guarantees given', '214.06']);
  });

  it('knows its heading with a date or a unit after it, and not a sentence or a line of the contents', () => {
    const one = (text: string) => line(700, [72, text]);
    for (const t of [
      'Summary of Contingent Liabilities as at March 31, 2026', 'Contingent Liabilities (Rs. in million)', 'Contingent liabilities as at June 30, 2026 and March 31, 2026, 2025 and 2024', 'Contingent liabilities:',
      'Contingent liabilities not provided for in respect of:', 'Contingent liabilities and capital commitments', 'Contingent liabilities as at 31-03-2026', 'Contingent liabilities, as restated', 'Contingent liabilities in ₹ million', 'Contingent liabilities as at March 31, 2026 are as follows:',
    ])
      expect([t, isContingentHeading(one(t))]).toEqual([t, true]);
    for (const t of ['Contingent liabilities could affect us.', 'Contingent liabilities not provided for could affect our results.', 'Summary of Contingent Liabilities ........ 61', 'Summary of Contingent Liabilities 61'])
      expect([t, isContingentHeading(one(t))]).toEqual([t, false]);
    const p = page(58, null, [line(760, [195, 'Summary of Contingent Liabilities as at September 30, 2026']), line(745, [90, 'Particulars'], [450, 'Amount']), line(730, [76, 'Disputed excise demands'], [500, '17.36']), line(715, [76, 'Total'], [500, '17.36'])]);
    expect(readContingentTable(p)!.rows).toEqual([['Disputed excise demands', '17.36'], ['Total', '17.36']]);
  });
});

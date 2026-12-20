// Tables with wrapped cells, read from line geometry. The pages here are made up: each test lays
// out a small table the way a kind of offer document prints it (figures at the top, the middle or
// the bottom of a wrapped name; serial numbers on their own lines; columns in another order) and
// checks that every row comes back whole. No value from a real case is used.

import { describe, expect, it } from 'vitest';
import { extractAnchor, parseAnchorRows, rejoinSplitRows } from '../src/engine/extract/anchor';
import { computeMetrics } from '../src/engine/calc/metrics';
import { newContext } from '../src/engine/extract/common';
import { peerKind, readPeerTable } from '../src/engine/extract/peers';
import { readProceedsTable } from '../src/engine/extract/proceeds';
import { employeeTrustRow, extractRhp } from '../src/engine/extract/rhp';
import { fitLayout, type Run } from '../src/engine/extract/rowLayout';
import { nameKey, readCostTables, readCoverSellers, sameCost } from '../src/engine/extract/sellers';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { extractAccountingRatios, extractCapitalisation, extractKpiTable, extractStatementRows, readStatementTables } from '../src/engine/extract/statements';
import { DEFAULT_PARAMS } from '../src/engine/params';
import type { FieldRecord, FieldValue, Line, ParsedDocument, ParsedPage, SourceDocument, TableValue, Unit } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(lines: Line[], pageNo = 1, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

/** A made-up offer document of the given pages, ready for the extractor. */
function offerDocument(pages: ParsedPage[], docType: SourceDocument['docType'] = 'RHP') {
  const doc: SourceDocument = {
    docId: 'rhp', fileName: 'rhp.pdf', docType, title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: pages.length, ocrPages: [], hierarchyRank: 1,
  };
  const parsed: ParsedDocument = { docId: 'rhp', pages, printedPageIndex: {}, sections: [], warnings: [] };
  return newContext(doc, parsed);
}

/** The four figures of an allocation row, in their columns. */
const figs = (shares: string, pct: string, price: string, amount: string): [number, string][] => [
  [291, shares],
  [369, pct],
  [428, price],
  [474, amount],
];

describe('anchor allocation rows', () => {
  it('reads names wrapped around their figures (figures at the middle of the name)', () => {
    const { rows, totals, doubts } = parseAnchorRows([
      page([
        line(385, [118, 'Name of the Anchor Investor'], [342, 'as a % of']),
        line(343, [74, '1.'], [95, 'ALPHA INFRASTRUCTURE FUND'], ...figs('2,49,690', '53.46%', '700.00', '17,47,83,000.00')),
        line(318, [95, 'BETA MUTUAL FUND - BETA']),
        line(312, [74, '2.'], ...figs('1,36,206', '29.17%', '700.00', '9,53,44,200.00')),
        line(306, [95, 'DEFENCE FUND']),
        line(294, [95, 'GAMMA TRUSTEE CO']),
        line(282, [74, '3.'], [95, 'LTD A/C GAMMA MAKE IN'], ...figs('81,123', '17.37%', '700.00', '5,67,86,100.00')),
        line(270, [95, 'INDIA FUND']),
        line(258, [164, 'TOTAL'], [285, '4,67,019'], [474, '32,69,13,300.00']),
        line(90, [322, '(Formerly known as Alpha Private Limited)']),
      ]),
    ]);
    expect(rows.map((r) => [r.sno, r.name, r.shares])).toEqual([
      [1, 'ALPHA INFRASTRUCTURE FUND', 249690],
      [2, 'BETA MUTUAL FUND - BETA DEFENCE FUND', 136206],
      [3, 'GAMMA TRUSTEE CO LTD A/C GAMMA MAKE IN INDIA FUND', 81123],
    ]);
    expect(totals).toHaveLength(1);
    expect(totals[0].shares).toBe(467019);
    expect(doubts).toEqual([]);
  });

  it('reads names printed above their figures (figures on the last line of the name)', () => {
    const { rows, doubts } = parseAnchorRows([
      page([
        line(415, [346, 'Portion'], [402, 'Equity Share)'], [486, 'Price (₹)']),
        line(402, [110, 'ALPHA TRUSTEE COMPANY']),
        line(390, [110, 'LIMITED-ALPHA FLEXI CAP']),
        line(377, [87, '1'], [110, 'FUND'], ...figs('1,90,188', '27.76%', '1665', '31,66,63,020.00')),
        line(364, [110, 'ALPHA LARGE AND MID CAP']),
        line(352, [87, '2'], [110, 'FUND'], ...figs('38,043', '5.55%', '1665', '6,33,41,595.00')),
        line(326, [87, '3'], [110, 'BETA MIDCAP FUND'], ...figs('2,28,231', '33.31%', '1665', '38,00,04,615.00')),
        line(314, [110, 'GAMMA PRUDENTIAL LONG-']),
        line(301, [87, '4'], [110, 'SHORT FUND'], ...figs('2,28,651', '33.38%', '1665', '38,07,03,915.00')),
        line(288, [164, 'TOTAL'], [285, '6,85,113'], [474, '1,14,07,13,145']),
      ]),
    ]);
    expect(rows.map((r) => [r.sno, r.name])).toEqual([
      [1, 'ALPHA TRUSTEE COMPANY LIMITED-ALPHA FLEXI CAP FUND'],
      [2, 'ALPHA LARGE AND MID CAP FUND'],
      [3, 'BETA MIDCAP FUND'],
      [4, 'GAMMA PRUDENTIAL LONG-SHORT FUND'],
    ]);
    expect(doubts).toEqual([]);
  });

  it('keeps serial numbers printed on their own lines out of the names', () => {
    const { rows, doubts } = parseAnchorRows([
      page([
        line(488, [110, 'ALPHA TRUSTEE COMPANY']),
        line(476, [92, '1.'], [110, 'LIMITED-ALPHA FLEXI CAP']),
        line(463, [110, 'FUND'], ...figs('1,90,188', '41.64%', '1665', '31,66,63,020.00')),
        line(450, [110, 'ALPHA LARGE AND MID CAP']),
        line(444, [92, '2.']),
        line(437, [110, 'FUND'], ...figs('38,043', '8.33%', '1665', '6,33,41,595.00')),
        line(419, [92, '3.']),
        line(412, [110, 'BETA MIDCAP FUND'], ...figs('2,28,231', '49.97%', '1665', '38,00,04,615.00')),
        line(399, [110, '360 DEGREES EQUITY FUND-SERIES']),
        line(393, [92, '4.']),
        line(387, [110, '2'], ...figs('286', '0.06%', '1665', '4,76,190.00')),
        line(374, [149, 'TOTAL'], [287, '4,56,748'], [366, '100.00%'], [474, '76,04,85,420']),
      ]),
    ]);
    expect(rows.map((r) => [r.sno, r.name])).toEqual([
      [1, 'ALPHA TRUSTEE COMPANY LIMITED-ALPHA FLEXI CAP FUND'],
      [2, 'ALPHA LARGE AND MID CAP FUND'],
      [3, 'BETA MIDCAP FUND'],
      [4, '360 DEGREES EQUITY FUND-SERIES 2'],
    ]);
    expect(doubts).toEqual([]);
  });

  it('reads names that continue below their figures (figures on the first line of the name)', () => {
    const { rows, doubts } = parseAnchorRows([
      page([
        line(400, [74, '1.'], [95, 'ALPHA GROWTH TRUST -'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(388, [95, 'SERIES ONE']),
        line(376, [74, '2.'], [95, 'BETA FUND'], ...figs('60,000', '30.00%', '100.00', '60,00,000.00')),
        line(364, [74, '3.'], [95, 'GAMMA PENSION'], ...figs('40,000', '20.00%', '100.00', '40,00,000.00')),
        line(352, [95, 'SCHEME']),
        line(340, [164, 'TOTAL'], [285, '2,00,000'], [474, '2,00,00,000.00']),
      ]),
    ]);
    expect(rows.map((r) => r.name)).toEqual(['ALPHA GROWTH TRUST - SERIES ONE', 'BETA FUND', 'GAMMA PENSION SCHEME']);
    expect(doubts).toEqual([]);
  });

  it('reads names centred in their column', () => {
    const { rows, doubts } = parseAnchorRows([
      page([
        line(318, [100, 'ALPHA MUTUAL FUND - ALPHA']),
        line(312, [74, '1.'], ...figs('1,36,206', '62.67%', '700.00', '9,53,44,200.00')),
        line(306, [125, 'DEFENCE FUND']),
        line(294, [110, 'BETA INFRASTRUCTURE &']),
        line(288, [74, '2.'], ...figs('81,123', '37.33%', '700.00', '5,67,86,100.00')),
        line(282, [105, 'ECONOMIC REFORM FUND']),
        line(270, [164, 'TOTAL'], [285, '2,17,329'], [474, '15,21,30,300.00']),
      ]),
    ]);
    expect(rows.map((r) => r.name)).toEqual(['ALPHA MUTUAL FUND - ALPHA DEFENCE FUND', 'BETA INFRASTRUCTURE & ECONOMIC REFORM FUND']);
    expect(doubts).toEqual([]);
  });

  it('lets the line spacing decide when the lines fit two layouts', () => {
    // two-line names above their figures, an even number of rows: the lines also fit "figures at the
    // middle" (three lines, then one), but rows are 13 points apart and lines of a row 12
    const rowsAt = (gap: number) =>
      page([
        line(400, [95, 'ALPHA INDIA']),
        line(388, [74, '1.'], [95, 'FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(388 - gap, [95, 'BETA INDIA']),
        line(376 - gap, [74, '2.'], [95, 'FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(364 - gap, [164, 'TOTAL'], [285, '2,00,000'], [474, '2,00,00,000.00']),
      ]);
    const clear = parseAnchorRows([rowsAt(13)]);
    expect(clear.rows.map((r) => r.name)).toEqual(['ALPHA INDIA FUND', 'BETA INDIA FUND']);
    expect(clear.doubts).toEqual([]);
    // the same lines evenly spaced cannot be settled: the reading is kept, with the doubt stated
    const even = parseAnchorRows([rowsAt(12)]);
    expect(even.rows).toHaveLength(2);
    expect(even.doubts).toHaveLength(1);
  });

  it('follows the layout the rest of the letter shows when one page fits two', () => {
    const first = page([
      line(400, [95, 'ALPHA INDIA']),
      line(388, [74, '1.'], [95, 'FUND'], ...figs('1,00,000', '25.00%', '100.00', '1,00,00,000.00')),
      line(376, [95, 'BETA INDIA']),
      line(364, [74, '2.'], [95, 'FUND'], ...figs('1,00,000', '25.00%', '100.00', '1,00,00,000.00')),
    ]);
    const second = page(
      [
        line(700, [95, 'GAMMA INDIA OPPORTUNITIES']),
        line(688, [95, 'TRUST - SERIES']),
        line(676, [74, '3.'], [95, 'FOUR'], ...figs('1,00,000', '25.00%', '100.00', '1,00,00,000.00')),
        line(664, [95, 'DELTA INDIA']),
        line(652, [74, '4.'], [95, 'FUND'], ...figs('1,00,000', '25.00%', '100.00', '1,00,00,000.00')),
        line(640, [164, 'TOTAL'], [285, '4,00,000'], [474, '4,00,00,000.00']),
      ],
      2,
    );
    const { rows, doubts } = parseAnchorRows([first, second]);
    expect(rows.map((r) => r.name)).toEqual(['ALPHA INDIA FUND', 'BETA INDIA FUND', 'GAMMA INDIA OPPORTUNITIES TRUST - SERIES FOUR', 'DELTA INDIA FUND']);
    expect(doubts).toEqual([]);
  });

  it('says so when text inside the table cannot be given to a row', () => {
    const { rows, doubts } = parseAnchorRows([
      page([
        line(400, [74, '1.'], [95, 'ALPHA FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(388, [30, 'A note printed across the table, from the margin to the far side of the page, in the middle']),
        line(376, [74, '2.'], [95, 'BETA FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(364, [164, 'TOTAL'], [285, '2,00,000'], [474, '2,00,00,000.00']),
      ]),
    ]);
    expect(rows.map((r) => r.name)).toEqual(['ALPHA FUND', 'BETA FUND']);
    expect(doubts).toHaveLength(1);
    expect(doubts[0]).toMatch(/1 line of text inside the allocation table/);
  });

  it('numbers the tables of a letter at each TOTAL line', () => {
    const { rows, totals } = parseAnchorRows([
      page([
        line(400, [74, '1.'], [95, 'ALPHA FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(388, [74, '2.'], [95, 'BETA INSURANCE'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(376, [164, 'TOTAL'], [285, '2,00,000'], [474, '2,00,00,000.00']),
        line(340, [72, 'Set forth below is the scheme-wise detail of the mutual funds:']),
        line(300, [74, '1.'], [95, 'ALPHA FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(288, [164, 'TOTAL'], [285, '1,00,000'], [366, '50.00%'], [474, '1,00,00,000.00']),
      ]),
    ]);
    expect(rows.map((r) => [r.table, r.name])).toEqual([
      [0, 'ALPHA FUND'],
      [0, 'BETA INSURANCE'],
      [1, 'ALPHA FUND'],
    ]);
    expect(totals.map((t) => [t.table, t.shares, t.pct])).toEqual([
      [0, 200000, null],
      [1, 100000, 50],
    ]);
  });

  it('does not take a wrapped row\'s figures for the main table\'s total when they are not the shares the letter allocates', () => {
    // a scanned letter: the second row's name is long, and its figures stand alone on the line below,
    // where they read like a total row without the word TOTAL (made-up figures)
    const scan = (): ParsedPage => ({
      ...page([
        line(400, [74, '1.'], [95, 'ALPHA FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(388, [74, '2.'], [95, 'BETA INSURANCE COMPANY LIMITED - A VERY LONG NAME']),
        line(376, [291, '1,00,000'], [474, '1,00,00,000.00']),
        line(364, [164, 'TOTAL'], [291, '2,00,000'], [474, '2,00,00,000.00']),
        line(340, [72, 'Set forth below is the scheme-wise detail of the mutual funds:']),
        line(300, [74, '1.'], [95, 'ALPHA FUND'], ...figs('1,00,000', '50.00%', '100.00', '1,00,00,000.00')),
        line(288, [164, 'TOTAL'], [291, '1,00,000'], [369, '50.00%'], [474, '1,00,00,000.00']),
      ]),
      source: 'ocr',
    });
    // the letter allocates 2,00,000 shares: the TOTAL line is the main table's, and the mutual fund
    // table's total is the next one
    expect(parseAnchorRows([scan()], 200000).totals.map((t) => [t.table, t.shares])).toEqual([
      [0, 200000],
      [1, 100000],
    ]);
    // without the allocation, a line without TOTAL can still end the main table, as before
    expect(parseAnchorRows([scan()]).totals.map((t) => [t.table, t.shares])[0]).toEqual([0, 100000]);
  });
});

/** A table line: name cells, then the figures at the x each is printed at. */
const row = (y: number, name: [number, string][], ...figures: [number, string][]): Line => line(y, ...name, ...figures);
const part = (lines: Line[], pageNo = 1) => ({ page: page(lines, pageNo), lines });

describe('listed peer comparison table', () => {
  it('reads each figure under its heading, with a basis column and names that wrap below their figures', () => {
    const t = readPeerTable([
      part([
        line(740, [79, 'Name of the'], [125, 'Standalone /'], [200, 'Revenue'], [262, 'Face'], [300, 'Closing'], [368, 'P/E'], [410, 'EPS'], [465, 'EPS'], [520, 'RoNW'], [562, 'NAV']),
        line(730, [84, 'Company'], [125, 'Consolidated'], [205, 'from'], [260, 'Value'], [302, 'price'], [405, '(Basic)'], [458, '(Diluted)'], [522, '(%)'], [556, '(₹ per']),
        line(720, [195, 'Operations'], [265, 'per'], [302, 'as on'], [412, '(₹)'], [467, '(₹)'], [556, 'share)']),
        line(710, [205, '(₹ in'], [258, 'Equity'], [298, 'October']),
        line(700, [200, 'million)'], [260, 'Share'], [300, '7, 2026']),
        line(690, [265, '(₹)']),
        row(676, [[77, 'Our'], [125, 'Consolidated']], [200, '3,626.48'], [265, '2.00'], [325, 'NA'], [372, 'NA'], [415, '9.19'], [470, '8.88'], [525, '9.75'], [560, '96.57']),
        line(666, [77, 'Company']),
        row(655, [[77, 'Alpha'], [125, 'Consolidated']], [200, '4,765.70'], [265, '5.00'], [305, '1,286.95'], [360, '117.74'], [410, '10.93'], [465, '10.93'], [530, 'NA'], [560, '90.02']),
        line(645, [77, 'Defence and']),
        line(635, [77, 'Space Limited']),
        row(624, [[77, 'Beta'], [130, 'Standalone']], [200, '9,247.70'], [265, '2.00'], [305, '4,231.00'], [365, '87.29'], [410, '48.47'], [465, '48.47'], [520, '17.00'], [555, '310.08']),
        line(614, [77, 'Patterns']),
        line(604, [77, 'Limited']),
        row(593, [[77, 'Gamma'], [125, 'Consolidated']], [190, '2,76,101.10'], [265, '1.00'], [315, '378.85'], [365, '45.70'], [415, '8.29'], [470, '8.29'], [530, 'NA'], [560, '32.82']),
        line(583, [77, 'Electronics']),
        line(573, [77, 'Limited']),
        line(563, [72, 'Source: All the financial information for listed industry peers is sourced from the filings made with the exchanges']),
        line(553, [72, 'Limited information is available for one peer']),
      ]),
    ])!;
    expect(t.columns.map((c) => c.label)).toEqual(['Company', 'Basis', 'Revenue from operations (₹ mn)', 'Face value (₹)', 'Closing price (₹)', 'P/E (x)', 'EPS basic (₹)', 'EPS diluted (₹)', 'RoNW (%)', 'NAV per share (₹)']);
    expect(t.rows).toEqual([
      ['Issuer (this company)', 'Consolidated', 3626.48, 2, null, null, 9.19, 8.88, 9.75, 96.57],
      ['Alpha Defence and Space Limited', 'Consolidated', 4765.7, 5, 1286.95, 117.74, 10.93, 10.93, null, 90.02],
      ['Beta Patterns Limited', 'Standalone', 9247.7, 2, 4231, 87.29, 48.47, 48.47, 17, 310.08],
      ['Gamma Electronics Limited', 'Consolidated', 276101.1, 1, 378.85, 45.7, 8.29, 8.29, null, 32.82],
    ]);
    expect(t.issuerRow).toBe(0);
    expect(t.columns[4].printed).toBe('Closing price as on October 7, 2026');
    expect(t.notes[1]).toBe('Row check: the printed P/E equals closing price ÷ EPS in all 3 peer rows');
    expect(t.doubts).toEqual([]);
  });

  it('follows another column order, a heading set across two columns and a "Listed Peers" line', () => {
    const t = readPeerTable(
      [
        // the heading stands at the foot of one page and the table at the top of the next
        part([line(180, [72, 'Set forth below is a comparison of our accounting ratios with our listed peers, which operate in the same industry.']), line(38, [291, '141'])], 1),
        part(
          [
            line(760, [96, 'Name of Company'], [210, 'Face'], [248, 'Closing'], [300, 'Revenue'], [360, 'EPS (₹)'], [440, 'NAV'], [492, 'P/E'], [530, 'RoN']),
            line(750, [208, 'Value'], [248, 'price'], [300, 'from'], [533, 'W']),
            line(740, [290, 'Operations'], [530, '(%)']),
            line(730, [205, '(₹ Per'], [296, '(in ₹'], [350, 'Basic'], [392, 'Diluted'], [436, '(₹ per']),
            line(720, [205, 'Share)'], [292, 'million)'], [436, 'share)']),
            row(688, [[77, 'Delta India Alternatives']], [225, '5'], [262, 'NA'], [300, '8,695.40'], [352, '41.26'], [395, '40.36'], [440, '163.69'], [497, 'NA'], [530, '25.97']),
            line(678, [77, 'Limited*']),
            line(667, [77, 'Listed Peers**']),
            row(656, [[77, '360 Degrees WAM Limited']], [225, '1'], [240, '1,041.10'], [295, '43,616.20'], [352, '30.16'], [395, '29.19'], [440, '242.17'], [490, '35.67'], [530, '14.39']),
            row(645, [[77, 'Epsilon Sun Life AMC']], [225, '5'], [240, '1,004.90'], [295, '18,450.30'], [352, '33.76'], [395, '33.68'], [440, '139.94'], [490, '29.84'], [530, '25.10']),
            line(635, [77, 'Limited']),
            row(624, [[77, 'Zeta Asset'], [140, 'Management']], [220, '10'], [250, '145.10'], [300, '1,355.31'], [357, '7.17'], [400, '7.17'], [445, '53.73'], [490, '16.47'], [530, '16.47']),
            line(614, [77, 'Company Limited']),
            line(604, [72, 'Notes:']),
            line(594, [72, 'i)'], [90, 'Financial information of our Company has been derived from the Restated Consolidated Financial Information.']),
          ],
          2,
        ),
      ],
      'DELTA INDIA ALTERNATIVES LIMITED',
    )!;
    expect(t.columns.map((c) => c.label)).toEqual(['Company', 'Face value (₹)', 'Closing price (₹)', 'Revenue from operations (₹ mn)', 'EPS basic (₹)', 'EPS diluted (₹)', 'NAV per share (₹)', 'P/E (x)', 'RoNW (%)']);
    expect(t.columns.map((c) => c.printed).slice(4, 6)).toEqual(['EPS (₹) Basic', 'EPS (₹) Diluted']);
    expect(t.rows).toEqual([
      ['Delta India Alternatives Limited (issuer)', 5, null, 8695.4, 41.26, 40.36, 163.69, null, 25.97],
      ['360 Degrees WAM Limited', 1, 1041.1, 43616.2, 30.16, 29.19, 242.17, 35.67, 14.39],
      ['Epsilon Sun Life AMC Limited', 5, 1004.9, 18450.3, 33.76, 33.68, 139.94, 29.84, 25.1],
      ['Zeta Asset Management Company Limited', 10, 145.1, 1355.31, 7.17, 7.17, 53.73, 16.47, 16.47],
    ]);
    expect(t.issuerRow).toBe(0);
    expect(t.page.pageNo).toBe(2);
    // the printed P/E of one peer is not its price over its EPS: the reviewer is told which
    expect(t.notes[1]).toBe('Row check: the printed P/E differs from closing price ÷ EPS in 1 of 3 peer rows: Zeta Asset Management Company Limited (printed 16.47, price ÷ EPS 20.24)');
    expect(t.doubts).toEqual([]);
  });

  it('reads a short table with "N.A.", percentages and no row for the issuer', () => {
    const t = readPeerTable([
      part([
        line(636, [77, 'Name of Company'], [203, 'CMP(₹)'], [261, 'Face'], [309, 'Basic'], [359, 'P/E Ratio (times)'], [458, 'RoNW(%)'], [521, 'NAV(₹)']),
        line(624, [249, 'Value(₹)'], [301, 'EPS (₹)']),
        row(612, [[42, 'Kappa Extrusion Technik Ltd.']], [194, '678.90'], [249, '5'], [296, '-0.70'], [347, 'N.A.'], [450, '-0.54%'], [514, '127.92']),
        row(600, [[42, 'Lambda Engineering Ltd.']], [194, '635.60'], [249, '5'], [296, '6.42'], [347, '99.00'], [450, '11.28%'], [514, '55.36']),
        row(588, [[42, 'Sigma Tools Ltd.']], [194, '1059.85'], [249, '10'], [296, '10.53'], [347, '100.65'], [450, '10.80%'], [514, '112.10']),
        line(576, [59, 'i.'], [82, 'The figures for the listed industry peers are based on the Audited Standalone Financial Statements filed for the year.']),
      ]),
    ])!;
    expect(t.columns.map((c) => c.label)).toEqual(['Company', 'Closing price (₹)', 'Face value (₹)', 'EPS basic (₹)', 'P/E (x)', 'RoNW (%)', 'NAV per share (₹)']);
    expect(t.rows).toEqual([
      ['Kappa Extrusion Technik Ltd.', 678.9, 5, -0.7, null, -0.54, 127.92],
      ['Lambda Engineering Ltd.', 635.6, 5, 6.42, 99, 11.28, 55.36],
      ['Sigma Tools Ltd.', 1059.85, 10, 10.53, 100.65, 10.8, 112.1],
    ]);
    expect(t.issuerRow).toBeNull();
    expect(t.notes[1]).toBe('Row check: the printed P/E equals closing price ÷ EPS in the 2 of 3 peer rows that state all three figures');
  });

  it('puts a figure under its own heading when a row leaves a cell empty, and says so', () => {
    const t = readPeerTable([
      part([
        line(636, [77, 'Name of Company'], [203, 'CMP(₹)'], [261, 'Face'], [309, 'Basic'], [359, 'P/E Ratio (times)'], [458, 'RoNW(%)'], [521, 'NAV(₹)']),
        line(624, [249, 'Value(₹)'], [301, 'EPS (₹)']),
        row(612, [[42, 'Kappa Extrusion Technik Ltd.']], [194, '678.90'], [249, '5'], [296, '-0.70'], [450, '-0.54%'], [514, '127.92']),
        row(600, [[42, 'Lambda Engineering Ltd.']], [194, '635.60'], [249, '5'], [296, '6.42'], [347, '99.00'], [450, '11.28%'], [514, '55.36']),
        row(588, [[42, 'Sigma Tools Ltd.']], [194, '1059.85'], [249, '10'], [296, '10.53'], [347, '100.65'], [450, '10.80%'], [514, '112.10']),
        line(576, [42, 'Notes:']),
      ]),
    ])!;
    expect(t.rows[0]).toEqual(['Kappa Extrusion Technik Ltd.', 678.9, 5, -0.7, null, -0.54, 127.92]);
    expect(t.doubts).toEqual(['1 row has fewer figures than the table has columns; each figure was placed under the heading it stands below']);
  });

  it('rebuilds names that wrap around their figures, with a serial number column', () => {
    const t = readPeerTable([
      part([
        line(700, [60, 'S. No.'], [100, 'Name of the company'], [300, 'Face Value (₹)'], [390, 'EPS (₹)'], [460, 'P/E'], [520, 'NAV (₹)']),
        line(680, [100, 'Alpha Precision']),
        row(674, [[64, '1.']], [320, '10.00'], [395, '12.50'], [460, '20.00'], [520, '150.25']),
        line(668, [100, 'Components Limited']),
        line(652, [100, 'Beta Forgings']),
        row(646, [[64, '2.']], [325, '2.00'], [400, '8.10'], [460, '31.20'], [525, '64.80']),
        line(640, [100, 'Limited']),
        row(624, [[64, '3.'], [100, 'Gamma Castings Limited']], [325, '5.00'], [400, '4.05'], [460, '18.75'], [525, '40.10']),
        line(606, [60, 'Notes:']),
      ]),
    ])!;
    expect(t.columns.map((c) => c.label)).toEqual(['Company', 'Face value (₹)', 'EPS (₹)', 'P/E (x)', 'NAV per share (₹)']);
    expect(t.rows).toEqual([
      ['Alpha Precision Components Limited', 10, 12.5, 20, 150.25],
      ['Beta Forgings Limited', 2, 8.1, 31.2, 64.8],
      ['Gamma Castings Limited', 5, 4.05, 18.75, 40.1],
    ]);
    expect(t.doubts).toEqual([]);
  });

  it('carries on over a page break under a repeated heading, and takes the unit from the line above the table', () => {
    const heading = () => [
      line(700, [77, 'Name of the company'], [200, 'Revenue from'], [300, 'EPS (₹)'], [380, 'P/E'], [450, 'NAV (₹)'], [520, 'Total income']),
      line(690, [205, 'operations']),
    ];
    const t = readPeerTable([
      part(
        [
          line(730, [72, 'Following is the comparison with our listed peer group companies as on the date of this document:']),
          line(715, [500, '(₹ in crore)']),
          ...heading(),
          row(676, [[77, 'Alpha Mills Limited']], [205, '1,250.40'], [305, '12.50'], [380, '20.00'], [450, '150.25'], [525, '1,301.10']),
          row(664, [[77, 'Beta Textiles Limited']], [205, '980.00'], [305, '8.10'], [380, '31.20'], [455, '64.80'], [530, '995.75']),
          line(40, [300, '87']),
        ],
        1,
      ),
      part([...heading(), row(676, [[77, 'Gamma Spinners Limited']], [205, '410.25'], [305, '4.05'], [380, '18.75'], [455, '40.10'], [530, '418.00']), line(660, [72, 'Notes:'])], 2),
    ])!;
    expect(t.columns.map((c) => c.label)).toEqual(['Company', 'Revenue from operations (₹ crore)', 'EPS (₹)', 'P/E (x)', 'NAV per share (₹)', 'Total income']);
    expect(t.rows.map((r) => r[0])).toEqual(['Alpha Mills Limited', 'Beta Textiles Limited', 'Gamma Spinners Limited']);
    expect(t.rows[2]).toEqual(['Gamma Spinners Limited', 410.25, 4.05, 18.75, 40.1, 418]);
    expect(t.lines).toHaveLength(2);
    expect(t.doubts).toEqual([]);
  });

  it('does not take another table for the peer comparison', () => {
    const t = readPeerTable([
      part([
        line(700, [77, 'Particulars'], [300, 'Fiscal 2026'], [400, 'Fiscal 2025'], [500, 'Fiscal 2024']),
        row(680, [[77, 'Revenue from operations']], [300, '1,250.40'], [400, '980.00'], [500, '410.25']),
        row(668, [[77, 'Profit after tax']], [300, '125.40'], [400, '98.00'], [500, '41.25']),
      ]),
    ]);
    expect(t).toBeNull();
  });

  it('names a column from its printed heading', () => {
    expect(peerKind('RoN W (%)')).toBe('ronw');
    expect(peerKind('Return on Net Worth for Financial Year ended March 31, 2026 (%)')).toBe('ronw');
    expect(peerKind('P/E Ratio (times)')).toBe('pe');
    expect(peerKind('Price / Earnings')).toBe('pe');
    expect(peerKind('EV/EBITDA')).toBe('other');
    expect(peerKind('Market cap / EBITDA')).toBe('other');
    expect(peerKind('Revenue from Operations (₹ in million)')).toBe('revenue');
    expect(peerKind('Total income (₹ in million)')).toBe('other');
    expect(peerKind('Basic and diluted EPS (₹)')).toBe('epsBoth');
    expect(peerKind('EPS (₹) Diluted')).toBe('epsDiluted');
    expect(peerKind('Closing price on NSE (₹)')).toBe('price');
    expect(peerKind('NAV per equity share (₹)')).toBe('nav');
    expect(peerKind('Sr. No.')).toBe('serial');
  });
});

describe('row layouts', () => {
  const run = (extra: Partial<Run>): Run => ({ values: [10, 12], frag: [true, true], pre: [], between: [[11]], post: [], y: (i) => 500 - i * 12, ...extra });

  it('fits a text line between two figure lines either way when nothing says more', () => {
    expect(fitLayout(run({}), 'top', true)).toEqual([{ above: [], below: [11] }, { above: [], below: [] }]);
    expect(fitLayout(run({}), 'bottom', true)).toEqual([{ above: [], below: [] }, { above: [11], below: [] }]);
  });

  it('keeps a line that carries on a cell of the figure line above it out of the row below', () => {
    expect(fitLayout(run({ belowOnly: new Set([11]) }), 'bottom', true)).toBeNull();
    expect(fitLayout(run({ belowOnly: new Set([11]) }), 'top', true)).not.toBeNull();
  });

  it('does not let a row begin on a line that carries on a sentence', () => {
    expect(fitLayout(run({ notFirst: new Set([11]) }), 'bottom', true)).toBeNull();
    expect(fitLayout(run({ notFirst: new Set([11]) }), 'top', true)).not.toBeNull();
    // the figure line itself may be the one that carries on
    expect(fitLayout(run({ notFirst: new Set([12]) }), 'top', true)).toBeNull();
  });
});

describe('cover table of selling shareholders', () => {
  const coverTable = page([
    line(700, [60, 'DETAILS OF THE SELLING SHAREHOLDERS, OFFER FOR SALE AND WEIGHTED AVERAGE COST OF']),
    line(688, [270, 'ACQUISITION']),
    line(676, [60, 'NAME#'], [180, 'TYPE'], [280, 'NUMBER OF EQUITY SHARES OFFERED/ AMOUNT'], [500, 'COST PER SHARE (₹)(1)']),
    line(660, [40, 'Asha Rao'], [140, 'Promoter Selling Shareholder'], [300, 'Up to 500,000 Equity Shares of face value'], [540, 'Nil']),
    line(648, [300, 'of ₹2 each aggregating to ₹[●] million']),
    line(636, [30, 'Northlight Holdings'], [140, 'Investor Selling Shareholder Up to 90,000 Equity Shares of face value'], [535, '12.50']),
    line(624, [45, 'Pte. Ltd.'], [300, 'of ₹2 each aggregating to ₹[●] million']),
    line(612, [35, 'Kiran Advisory LLP'], [150, 'Promoter Group Selling'], [300, 'Up to 90,000 Equity Shares of face value'], [530, 'Nil^']),
    line(600, [170, 'Shareholder'], [300, 'of ₹2 each aggregating to ₹[●] million']),
    line(588, [38, 'Dev Mehta*'], [140, 'Other Selling Shareholder Up to 1,200 Equity Shares of face value'], [520, 'Negligible']),
    line(576, [300, 'of ₹2 each aggregating to ₹[●] million']),
    line(566, [26, '(1)As certified by the auditor.']),
    line(554, [200, 'RISKS IN RELATION TO THE FIRST OFFER']),
  ]);

  it('reads each seller with its type, shares and cost, where a type shares its cell with the share count', () => {
    const next = page([line(760, [26, '#']), line(757, [30, 'For the complete list of the Selling Shareholders and their details, see “Capital Structure” on page 90.'])], 2);
    const t = readCoverSellers([coverTable, next])!;
    expect(t.rows).toEqual([
      { name: 'Asha Rao', type: 'Promoter Selling Shareholder', category: 'Promoter', shares: 500000, amount: null, cost: 'Nil' },
      { name: 'Northlight Holdings Pte. Ltd.', type: 'Investor Selling Shareholder', category: 'Investor', shares: 90000, amount: null, cost: '12.50' },
      { name: 'Kiran Advisory LLP', type: 'Promoter Group Selling Shareholder', category: 'Promoter group', shares: 90000, amount: null, cost: 'Nil' },
      { name: 'Dev Mehta', type: 'Other Selling Shareholder', category: 'Other', shares: 1200, amount: null, cost: 'Negligible' },
    ]);
    expect(t.partial).toBe(true);
    expect(t.doubts).toEqual([]);
    expect(readCoverSellers([coverTable])!.partial).toBe(false);
  });

  it('keeps the amount where the number of shares is left blank, with the type printed word by word', () => {
    const t = readCoverSellers([
      page([
        line(700, [230, 'DETAILS OF THE OFFER FOR SALE']),
        line(688, [20, 'NAME'], [60, 'OF'], [90, 'THE'], [130, 'SELLING TYPE'], [280, 'NUMBER'], [330, 'OF'], [350, 'EQUITY'], [400, 'SHARES'], [450, 'WEIGHTED'], [500, 'AVERAGE'], [550, 'COST']),
        line(676, [20, 'SHAREHOLDER'], [280, 'OFFERED/ AMOUNT'], [450, 'ACQUISITION PER EQUITY SHARE (IN ₹)']),
        line(660, [20, 'Meridian Capital Private'], [175, 'Promoter'], [230, 'Selling'], [283, '[●] Equity Shares of face value of ₹ 5 each'], [580, '41.20']),
        line(650, [20, 'Limited'], [175, 'Shareholder'], [281, 'aggregating up to ₹8,500 million']),
        line(640, [20, '^As certified by the auditor.']),
      ]),
    ])!;
    expect(t.rows).toEqual([{ name: 'Meridian Capital Private Limited', type: 'Promoter Selling Shareholder', category: 'Promoter', shares: null, amount: '₹8,500 million', cost: '41.20' }]);
    expect(t.doubts).toEqual([]);
  });

  it('reads nothing where the cover says there is no offer for sale', () => {
    const t = readCoverSellers([
      page([
        line(700, [45, 'DETAILS OF OFFER FOR SALE, SELLING SHAREHOLDERS AND THEIR AVERAGE COST OF ACQUISITION – NOT APPLICABLE AS THE ENTIRE ISSUE']),
        line(690, [214, 'CONSTITUTES FRESH ISSUE OF EQUITY SHARES']),
      ]),
    ]);
    expect(t).toBeNull();
  });
});

describe('table of average cost of acquisition', () => {
  const serialTable = (cost2 = '12.50') =>
    page(
      [
        line(700, [72, 'Weighted average cost of acquisition of the Equity Shares of our Promoters and Selling Shareholders']),
        line(680, [72, 'The weighted average cost of acquisition per Equity Share held by our Promoters and each of the Selling']),
        line(668, [72, 'Shareholders is as set forth below:']),
        line(650, [80, 'S.'], [140, 'Name'], [250, 'Number of'], [340, 'Weighted average'], [440, 'Number of'], [520, 'Weighted average']),
        line(640, [78, 'No.'], [245, 'Equity Shares'], [335, 'cost of acquisition'], [435, 'Equity Shares'], [515, 'cost of acquisition']),
        line(630, [255, 'held'], [345, 'per share (₹)'], [430, 'acquired in the'], [512, 'per share acquired in']),
        line(620, [435, 'last one year'], [518, 'the last one year (₹)']),
        line(606, [78, 'Promoters^']),
        line(594, [78, '1.'], [100, 'Asha'], [130, 'Rao'], [262, '900,000'], [375, 'Nil'], [455, 'N.A.'], [540, 'N.A.']),
        line(582, [78, '2.'], [100, 'Vikram Rao'], [262, '400,000'], [368, '10.00'], [455, 'N.A.'], [540, 'N.A.']),
        line(570, [78, 'Selling Shareholders']),
        line(558, [78, '3.'], [100, 'Northlight'], [160, 'Holdings'], [455, 'N.A.'], [540, 'N.A.']),
        line(548, [100, 'LLC'], [267, '90,000'], [368, cost2]),
        line(536, [78, '4.'], [100, 'Dev Mehta and']),
        line(526, [100, 'Lata'], [440, '1,200'], [542, '3.00']),
        line(516, [100, 'Mehta@'], [272, '5,000'], [368, '75.75']),
        line(504, [72, '*']),
        line(501, [77, 'As certified by the auditor.']),
      ],
      130,
      'CAPITAL STRUCTURE',
    );

  it('takes each holder\'s cost from the column headed for the whole holding, with figures on different lines of a row', () => {
    const [t, ...more] = readCostTables([serialTable()]);
    expect(more).toEqual([]);
    expect(t.heading).toBe('Weighted average cost of acquisition per share (₹)');
    expect(t.rows.map((r) => [r.name, r.cost])).toEqual([
      ['Asha Rao', 'Nil'],
      ['Vikram Rao', '10.00'],
      ['Northlight Holdings LLC', '12.50'],
      ['Dev Mehta and Lata Mehta', '75.75'],
    ]);
    expect(t.doubts).toEqual([]);
  });

  it('reads a table without serial numbers', () => {
    const [t] = readCostTables([
      page(
        [
          line(700, [72, '21. Average cost of acquisition of Equity Shares held by our Promoters (including the Promoter Selling']),
          line(688, [90, 'Shareholder)']),
          line(668, [72, 'The average cost of acquisition per Equity Share held by our Promoters is as set forth below:']),
          line(650, [150, 'Name'], [255, 'Number of Equity Shares of'], [400, 'Average cost of acquisition of']),
          line(642, [270, 'face value ₹10 each'], [405, 'Equity Shares (in ₹)*']),
          line(628, [280, 'Promoters']),
          line(616, [78, 'Harish Kumar Bansal'], [322, '4,000,000'], [506, 'Nil']),
          line(604, [78, 'Meena Bansal#'], [322, '1,500,000'], [497, '18.40']),
          line(590, [72, '*']),
          line(587, [75, 'As certified by the auditor.']),
        ],
        153,
        'CAPITAL STRUCTURE',
      ),
    ]);
    expect(t.rows.map((r) => [r.name, r.cost])).toEqual([
      ['Harish Kumar Bansal', 'Nil'],
      ['Meena Bansal', '18.40'],
    ]);
  });

  it('leaves a table alone when two columns could be the cost', () => {
    const tables = readCostTables([
      page(
        [
          line(700, [72, 'Average cost of acquisition of Equity Shares held by our Promoters is as follows:']),
          line(680, [150, 'Name'], [300, 'Cost of acquisition (₹)'], [450, 'Average cost of acquisition (₹)']),
          line(660, [78, 'Harish Kumar Bansal'], [340, '12.00'], [500, '14.00']),
          line(648, [78, 'Meena Bansal'], [340, '18.40'], [500, '19.10']),
        ],
        153,
        'CAPITAL STRUCTURE',
      ),
    ]);
    expect(tables).toEqual([]);
  });

  it('compares names and costs as printed', () => {
    expect(nameKey('CEAQ Technologies Pte. Ltd.')).toBe(nameKey('Ceaq Technologies PTE LTD'));
    expect(nameKey('Cecilia D’Souza*')).toBe(nameKey("Cecilia D'Souza"));
    expect(sameCost('Nil^', 'Nil')).toBe(true);
    expect(sameCost('33.91', '33.910')).toBe(true);
    expect(sameCost('147.15', '147.19')).toBe(false);
    expect(sameCost('Nil', '0.27')).toBe(false);
    expect(sameCost('N.A.', 'NA')).toBe(true);
  });

  const paragraph = (p = 3) =>
    page(
      [
        line(700, [21, 'INITIAL PUBLIC OFFER OF UP TO 210,000 EQUITY SHARES OF FACE VALUE OF ₹2 EACH OF ZENITH TOOLS LIMITED FOR CASH AGGREGATING TO ₹[●] MILLION']),
        line(692, [21, 'THROUGH AN OFFER FOR SALE OF UP TO 80,000 EQUITY SHARES OF FACE VALUE OF ₹2 EACH AGGREGATING TO ₹[●] MILLION BY ASHA RAO (THE “PROMOTER SELLING']),
        line(684, [21, 'SHAREHOLDER”), UP TO 50,000 EQUITY SHARES OF FACE VALUE OF ₹2 EACH AGGREGATING TO ₹[●] MILLION BY NORTHLIGHT HOLDINGS LLC (THE “INVESTOR SELLING']),
        line(676, [21, 'SHAREHOLDER”), AND UP TO 80,000 EQUITY SHARES OF FACE VALUE OF ₹2 EACH AGGREGATING TO ₹[●] MILLION BY DEV MEHTA AND LATA MEHTA (“OTHER SELLING']),
        line(668, [21, 'SHAREHOLDERS” AND TOGETHER WITH THE PROMOTER SELLING SHAREHOLDER AND THE INVESTOR SELLING SHAREHOLDER, THE “SELLING SHAREHOLDERS” AND SUCH']),
        line(660, [21, 'EQUITY SHARES, THE “OFFERED SHARES”).']),
      ],
      p,
    );
  const twoOnCover = page([
    line(700, [60, 'DETAILS OF THE SELLING SHAREHOLDERS, OFFER FOR SALE AND WEIGHTED AVERAGE COST OF ACQUISITION']),
    line(676, [60, 'NAME#'], [180, 'TYPE'], [280, 'NUMBER OF EQUITY SHARES OFFERED/ AMOUNT'], [500, 'COST PER SHARE (₹)(1)']),
    line(660, [40, 'Asha Rao'], [140, 'Promoter Selling Shareholder'], [300, 'Up to 80,000 Equity Shares of face value'], [540, 'Nil']),
    line(648, [300, 'of ₹2 each aggregating to ₹[●] million']),
    line(636, [30, 'Northlight Holdings'], [140, 'Investor Selling Shareholder Up to 50,000 Equity Shares of face value'], [535, '12.50']),
    line(624, [45, 'LLC'], [300, 'of ₹2 each aggregating to ₹[●] million']),
    line(612, [26, '(1)As certified by the auditor.']),
  ]);
  const sellers = (pages: ParsedPage[]) => {
    const ctx = offerDocument(pages);
    extractRhp(ctx);
    const c = ctx.out.find((x) => x.fieldKey === 'issue.sellingShareholders')!;
    return { rows: (c.value as TableValue).rows, confidence: c.confidence, notes: c.notes ?? [], out: ctx.out };
  };

  it('matches a cost to a seller by name: two sellers of the same number of shares keep their own costs', () => {
    const r = sellers([twoOnCover, paragraph(), serialTable()]);
    expect(r.rows).toEqual([
      ['Asha Rao', 'Promoter', 80000, 'Nil'],
      ['Northlight Holdings LLC', 'Investor', 50000, '12.50'],
      // not on the cover table, and offering as many shares as Asha Rao: the cost is this seller's own
      ['Dev Mehta and Lata Mehta', 'Other', 80000, '75.75'],
    ]);
    expect(r.confidence).toBe(0.9);
    expect(r.notes.join(' ')).toMatch(/page 130.*agrees with the cover table on all 2 selling shareholders both list/);
    expect(r.out.find((x) => x.fieldKey === 'cap.promoterOfsShares')!.value).toBe(80000);
    expect(r.out.find((x) => x.fieldKey === 'issue.ofsShares')!.value).toBe(210000);
  });

  it('does not use the second table when it disagrees with the cover table, and says so', () => {
    const r = sellers([twoOnCover, paragraph(), serialTable('13.00')]);
    expect(r.rows[2]).toEqual(['Dev Mehta and Lata Mehta', 'Other', 80000, null]);
    expect(r.confidence).toBe(0.7);
    expect(r.notes.join(' ')).toMatch(/different cost from the cover table for Northlight Holdings LLC \(13\.00 against 12\.50\); it was not used/);
    expect(r.notes.join(' ')).toMatch(/No cost of acquisition read for Dev Mehta and Lata Mehta/);
  });

  it('takes sellers from the cover table when no paragraph names them, and adds up the promoter group\'s shares', () => {
    const r = sellers([twoOnCover]);
    expect(r.rows).toEqual([
      ['Asha Rao', 'Promoter', 80000, 'Nil'],
      ['Northlight Holdings LLC', 'Investor', 50000, '12.50'],
    ]);
    expect(r.out.find((x) => x.fieldKey === 'cap.promoterOfsShares')!.value).toBe(80000);
    expect(r.out.find((x) => x.fieldKey === 'issue.ofsShares')!.value).toBe(130000);
  });
});

describe('offer for sale: none, or sized as an amount', () => {
  it('records zero shares offered for sale where the cover says the issue is all fresh', () => {
    const ctx = offerDocument([
      page([
        line(720, [60, 'THE ISSUE COMPRISES A FRESH ISSUE OF UP TO 20,00,000 EQUITY SHARES OF FACE VALUE OF ₹10 EACH']),
        line(700, [257, 'DETAILS OF THE ISSUE']),
        line(688, [53, 'TYPE'], [119, 'FRESH ISSUE SIZE'], [330, 'OFFER FOR SALE'], [440, 'TOTAL ISSUE SIZE']),
        line(676, [46, 'Fresh Issue'], [110, 'Up to 20,00,000 Equity Shares of ₹10/-'], [356, 'Nil'], [420, 'Up to 20,00,000 Equity Shares']),
      ]),
    ]);
    extractRhp(ctx);
    const value = (k: string) => ctx.out.find((x) => x.fieldKey === k)?.value;
    expect(value('issue.type')).toBe('Fresh issue');
    expect(value('issue.ofsShares')).toBe(0);
    expect(value('cap.promoterOfsShares')).toBe(0);
    expect(ctx.out.some((x) => x.fieldKey === 'issue.sellingShareholders')).toBe(false);
  });

  const rec = (id: string, value: FieldValue, unit: Unit = 'SHARES'): FieldRecord =>
    ({ id, fieldKey: id, label: id, period: null, value, unit, status: 'single-source', primary: null, candidates: [], confidence: 0.9 }) as unknown as FieldRecord;
  const sellerTable = (...cats: string[]): TableValue => ({ columns: ['Selling shareholder', 'Category', 'Shares offered', 'Cost'], rows: cats.map((c, k) => [`Seller ${k + 1}`, c, 'Not stated; up to ₹8,500 million', '41.20']) });
  const fieldsWith = (table: TableValue, extra: FieldRecord[] = []) => Object.fromEntries([rec('cap.promoterPreShares', 6000), rec('cap.postIssueShares', 8000), rec('issue.ofsShares', 1000), rec('cap.nonPublicOtherShares', 0), rec('issue.sellingShareholders', table, 'TABLE'), ...extra].map((r) => [r.id, r]));
  const periods = { annual: [], stub: [], latestAnnual: null };

  it('takes the whole offer for sale as sold by the promoter group when every seller is one and no count is stated', () => {
    const m = computeMetrics(fieldsWith(sellerTable('Promoter', 'Promoter group')), periods, DEFAULT_PARAMS).metrics;
    expect(m.promoterPostShares.value).toBe(5000);
    expect(m.promoterPostShares.formula).toMatch(/all sold by the promoter group/);
    expect(m.promoterPostShares.messages.join(' ')).toMatch(/does not state how many shares the promoter group sells/);
    expect(m.promoterPostPct.value).toBe(62.5);
    expect(m.publicFloatPost.value).toBe(37.5);
  });

  it('does not do so when a seller is not a promoter, or when the count is stated', () => {
    const mixed = computeMetrics(fieldsWith(sellerTable('Promoter', 'Investor')), periods, DEFAULT_PARAMS).metrics;
    expect(mixed.promoterPostShares.status).toBe('missing-input');
    const stated = computeMetrics(fieldsWith(sellerTable('Promoter'), [rec('cap.promoterOfsShares', 400)]), periods, DEFAULT_PARAMS).metrics;
    expect(stated.promoterPostShares.value).toBe(5600);
    expect(stated.promoterPostShares.formula).not.toMatch(/all sold/);
  });
});

describe('shares held by employee trusts (shareholding pattern)', () => {
  const trust = (lines: Line[]) => {
    const ctx = offerDocument([page(lines, 129, 'CAPITAL STRUCTURE')]);
    employeeTrustRow(ctx);
    return ctx.out.find((x) => x.fieldKey === 'cap.nonPublicOtherShares');
  };

  it('reads the count from a row marked (C2)', () => {
    const c = trust([
      line(300, [75, '(C2)'], [106, 'Shares held'], [172, '1'], [198, '8,40,300'], [251, '-'], [287, '-'], [300, '8,40,300'], [358, '2.10']),
      line(293, [106, 'by']),
      line(286, [106, 'Employee']),
      line(279, [106, 'Trusts']),
      line(272, [106, 'Total'], [165, '172'], [193, '4,00,00,000']),
    ])!;
    expect(c.value).toBe(840300);
    expect(c.citation.excerpt).toBe('Shareholding pattern — (C2) Shares held by Employee Trusts: 8,40,300');
  });

  it('passes over a figure that wraps onto the next line', () => {
    const c = trust([
      line(310, [32, '(C)'], [58, 'Non-Promoter-Non Public']),
      line(300, [32, '(2)'], [58, 'Shares'], [90, 'held'], [112, 'by'], [161, '1'], [178, '5,220,'], [225, '-'], [262, '-'], [278, '5,220,400'], [334, '3.10'], [362, '5,220,'], [400, '3.10'], [441, '-'], [456, '5,220,400']),
      line(293, [58, 'Employee Trust'], [184, '400'], [366, '400']),
      line(286, [58, 'Total (A)+(B)+(C)'], [158, '30'], [176, '150,11']),
    ])!;
    expect(c.value).toBe(5220400);
  });

  it('reads a row of dashes or of zeros as no shares', () => {
    const dashes = trust([line(300, [62, '(2)'], [86, 'Shares held by'], [170, '-'], [200, '-'], [230, '-'], [260, '-']), line(293, [92, 'Employee']), line(286, [98, 'Trust']), line(279, [98, 'Total'], [139, '56'])])!;
    expect(dashes.value).toBe(0);
    const zeros = trust([line(300, [37, '(C2)'], [65, 'Shares held by'], [151, '0'], [182, '0'], [237, '0'], [276, '0']), line(288, [65, 'Employee Trusts']), line(276, [65, 'Total'], [151, '15'])])!;
    expect(zeros.value).toBe(0);
    expect(zeros.notes).toEqual(['The row shows no shares held by employee trusts']);
  });

  it('does not take another row of the same pattern', () => {
    expect(trust([line(300, [32, '(2)'], [58, 'Shares held by'], [161, '1'], [178, '9,000'], [225, '-'], [262, '-']), line(293, [58, 'Custodians']), line(286, [58, 'Total'], [158, '30'])])).toBeUndefined();
  });
});

describe('use of fresh issue proceeds', () => {
  it('reads objects and amounts, leaves a blank amount blank and stops at the total', () => {
    const t = readProceedsTable([
      page(
        [
          line(700, [72, 'Utilisation of Net Proceeds']),
          line(680, [72, 'The Net Proceeds are proposed to be utilised in accordance with the details provided in the table below.']),
          line(660, [81, 'Sr. No'], [206, 'Particulars'], [344, 'Amount (in ₹ million)'], [470, 'Percentage of Net']),
          line(652, [475, 'Proceeds (%)(1)']),
          line(638, [93, '(i)'], [117, 'Repayment of certain borrowings availed'], [400, '1,250.50'], [520, '[●]']),
          line(628, [117, 'by our Company']),
          line(616, [93, '(ii)'], [117, 'Investment in our Subsidiary for'], [407, '310.25'], [520, '[●]']),
          line(606, [117, 'purchase of equipment']),
          line(594, [93, '(iii)'], [117, 'Funding acquisitions and general'], [420, '[●]'], [520, '[●]']),
          line(584, [117, 'corporate purposes(1)(2)']),
          line(572, [117, 'Total Net Proceeds(1)'], [420, '[●]'], [510, '100.00']),
          line(560, [72, '(1)']),
          line(557, [79, 'To be finalised upon determination of the Offer Price.']),
        ],
        165,
        'OBJECTS OF THE OFFER',
      ),
    ])!;
    expect(t.rows).toEqual([
      { object: 'Repayment of certain borrowings availed by our Company', amount: 1250.5, upTo: false },
      { object: 'Investment in our Subsidiary for purchase of equipment', amount: 310.25, upTo: false },
      { object: 'Funding acquisitions and general corporate purposes', amount: null, upTo: false },
    ]);
    expect(t.unit).toBe('million');
    expect(t.heading).toBe('Amount (in ₹ million)');
    expect(t.doubts).toEqual([]);
  });

  it('keeps "up to", takes the unit from the line above the table and passes over raised footnote marks', () => {
    const t = readProceedsTable([
      page(
        [
          line(360, [36, 'UTILISATION OF NET PROCEEDS']),
          line(340, [36, 'Our Board has approved the following objects for which the Net Proceeds are proposed to be utilised as specified below:']),
          line(326, [514, '(₹ in lakhs)']),
          line(314, [42, 'Particulars'], [241, 'Estimated Amount to be utilized'], [420, '% of Gross'], [512, '% of Net']),
          line(306.6, [352, '(1)']),
          line(302.5, [266, 'from Net Proceeds'], [425, 'Proceeds'], [512, 'Proceeds']),
          line(290, [42, 'Purchase of new machinery for our'], [282, 'Upto 900.00'], [437, '[●]'], [524, '[●]']),
          line(278.5, [42, 'manufacturing facility;']),
          line(266.5, [42, 'Funding working capital requirements of'], [285, 'Upto 250.00'], [437, '[●]'], [524, '[●]']),
          line(255, [42, 'our Company']),
          line(246.6, [172, '#']),
          line(243, [42, 'General Corporate Purposes'], [303, '[●]'], [437, '[●]'], [524, '[●]']),
          line(234.9, [102, '(1)']),
          line(231, [42, 'Net Proceeds'], [303, '[●]'], [437, '[●]'], [524, '[●]']),
          line(219, [36, '#The amount for general corporate purposes will not exceed fifteen percent of the amount raised.']),
        ],
        98,
        'OBJECTS OF THE ISSUE',
      ),
    ])!;
    expect(t.rows).toEqual([
      { object: 'Purchase of new machinery for our manufacturing facility', amount: 900, upTo: true },
      { object: 'Funding working capital requirements of our Company', amount: 250, upTo: true },
      { object: 'General Corporate Purposes', amount: null, upTo: false },
    ]);
    expect(t.unit).toBe('lakh');
    expect(t.heading).toBe('Estimated Amount to be utilized from Net Proceeds');
  });

  it('finds no table under a heading followed only by text', () => {
    expect(readProceedsTable([page([line(700, [72, 'Utilisation of Net Proceeds']), line(680, [72, 'The Net Proceeds will be used for general corporate purposes.'])], 165, 'OBJECTS OF THE OFFER')])).toBeNull();
  });

  it('shows the table in the offer document\'s own unit', () => {
    const ctx = offerDocument([
      page(
        [
          line(360, [36, 'UTILISATION OF NET PROCEEDS']),
          line(326, [514, '(₹ in lakhs)']),
          line(314, [42, 'Particulars'], [241, 'Estimated Amount to be utilized from Net Proceeds']),
          line(290, [42, 'Purchase of new machinery'], [300, 'Upto 900.00']),
          line(278, [42, 'General Corporate Purposes'], [320, '[●]']),
          line(266, [42, 'Net Proceeds'], [320, '[●]']),
        ],
        98,
        'OBJECTS OF THE ISSUE',
      ),
    ]);
    extractRhp(ctx);
    const c = ctx.out.find((x) => x.fieldKey === 'objects.freshIssueUse')!;
    expect(c.value).toEqual({ columns: ['Object', 'Amount, up to (₹ lakh)'], rows: [['Purchase of new machinery', 900], ['General Corporate Purposes', 'Left blank in the RHP']] });
    expect(c.notes).toContain('1 of 2 amounts is left blank ([●]) in the RHP, to be filled in at the prospectus stage');
  });
});

/** A statement line with its figures right-aligned under two column headings (ending at x 470 and 560). */
function statementLine(y: number, label: [number, string] | null, a?: string, b?: string): Line {
  const at = (right: number, text: string): [number, string] => [right - text.length * 5, text];
  const cells = [label, a === undefined ? null : at(470, a), b === undefined ? null : at(560, b)].filter((c): c is [number, string] => c !== null);
  return line(y, ...cells);
}

describe('accounting ratios: net asset value per share', () => {
  const ratios = (...rows: Line[]) =>
    page(
      [
        line(720, [77, 'The accounting ratios required under the SEBI ICDR Regulations are given below:']),
        line(700, [77, 'Particulars'], [300, 'Fiscal 2026'], [400, 'Fiscal 2025'], [500, 'Fiscal 2024']),
        line(680, [77, 'Basic earnings per share (in ₹)'], [300, '12.40'], [400, '10.15'], [500, '8.02']),
        line(668, [77, 'Return on Net Worth (%)'], [300, '14.10'], [400, '12.75'], [500, '11.30']),
        ...rows,
      ],
      410,
      'OTHER FINANCIAL INFORMATION',
    );

  it('reads each period the financial statements report, and not a value after the offer', () => {
    const p = ratios(
      line(656, [77, 'Net Asset Value per Equity Share (in ₹)'], [300, '88.20'], [400, '76.45'], [500, '63.90']),
      line(644, [77, 'Net Asset Value per Share after the Offer'], [300, '140.10']),
    );
    const ctx = offerDocument([p]);
    expect(extractAccountingRatios(ctx, [p], new Set(['FY2026', 'FY2025']))).toBe(2);
    expect(ctx.out.map((c) => [c.fieldKey, c.period, c.value])).toEqual([
      ['val.navPerShare', 'FY2026', 88.2],
      ['val.navPerShare', 'FY2025', 76.45],
    ]);
    expect(ctx.out[0].citation.locator).toBe('Other Financial Information: accounting ratios');
    expect(ctx.out[0].citation.excerpt).toBe('Net Asset Value per Equity Share (in ₹) — FY ended 2026-03-31: 88.20');
  });

  it('leaves a table with two net asset value rows to the analyst, with a note on the field', () => {
    const p = ratios(
      line(656, [77, 'Net Asset Value per Equity Share (B/D)'], [300, '27.10'], [400, '24.05'], [500, '310.40']),
      line(644, [77, 'Net Asset Value per Equity Share (B/E)'], [300, '27.10'], [400, '24.05'], [500, '3.10']),
    );
    const ctx = offerDocument([p]);
    expect(extractAccountingRatios(ctx, [p], new Set(['FY2026', 'FY2025', 'FY2024']))).toBe(0);
    expect(ctx.out).toEqual([]);
    expect(ctx.fieldNotes).toEqual([{ keys: ['val.navPerShare'], text: expect.stringMatching(/^Net asset value per share: the accounting ratios table on page 410 prints 2 rows for it/) }]);
    expect(ctx.notes).toEqual([ctx.fieldNotes![0].text]);
  });
});

describe('capitalisation statement: total borrowings before the offer', () => {
  const capitalisation = (heading: string, opening = 'September 30, 2026') =>
    page(
      [
        line(740, [60, 'CAPITALISATION STATEMENT']),
        line(724, [60, `The following table sets forth our Company’s capitalisation as at ${opening}, as derived from our Restated`]),
        line(712, [60, 'Financial Information, and as adjusted for the Offer.']),
        line(696, [400, '(₹ in million)']),
        statementLine(680, [60, 'Particulars'], heading, 'As adjusted'),
        statementLine(670, null, undefined, 'for the Offer'),
        statementLine(654, [60, 'Borrowings']),
        statementLine(642, [72, 'Current borrowings (A)'], '845.20', '345.20'),
        statementLine(630, [72, 'Non-current borrowings (B)'], '1,500.47', '1,500.47'),
        statementLine(618, [72, 'Total borrowings (C = A + B)'], '2,345.67', '1,845.67'),
        statementLine(602, [60, 'Equity']),
        statementLine(590, [72, 'Total equity (D)'], '9,876.54', '12,876.54'),
        statementLine(578, [72, 'Ratio: Total borrowings / Total equity (C/D)'], '0.24', '0.14'),
      ],
      452,
      'CAPITALISATION STATEMENT',
    );

  it('reads the figure before the offer, dated by the opening sentence, and not a ratio row', () => {
    const p = capitalisation('Pre-Offer');
    const ctx = offerDocument([p]);
    expect(extractCapitalisation(ctx, [p], new Set(['FY2026', '6M2026-09']))).toBe(1);
    expect(ctx.out.map((c) => [c.fieldKey, c.period, c.value])).toEqual([['fin.totalBorrowings', '6M2026-09', 2_345_670_000]]);
    expect(ctx.out[0].citation.locator).toBe('Capitalisation statement');
    expect(ctx.out[0].citation.excerpt).toBe('Total borrowings (C = A + B) — as at 2026-09-30, before the offer: 2,345.67 (₹ million)');
  });

  it('reads the row of total debts, and never a ratio row under it', () => {
    // debt set against shareholders' funds, with the two ratios printed as rows of the same table
    const p = page(
      [
        line(740, [60, 'CAPITALISATION STATEMENT']),
        line(724, [60, 'The following table sets forth our Company’s capitalisation as at June 30, 2026, on the basis of our Restated']),
        line(712, [60, 'Financial Statements, and as adjusted for the Issue.']),
        line(696, [400, '(₹ in Lakhs)']),
        statementLine(680, [60, 'Particulars'], 'Pre Issue', 'Post Issue'),
        statementLine(664, [60, 'Debt']),
        statementLine(652, [72, 'Short term debt (excluding current maturities) (A)'], '2,410.35', '[●]'),
        statementLine(640, [72, 'Long Term Debt (including current maturities) (B)'], '5,120.80', '[●]'),
        statementLine(628, [72, 'Total debts (C)'], '7,531.15', '[●]'),
        statementLine(612, [60, 'Shareholders’ funds']),
        statementLine(600, [72, 'Total shareholders’ funds (D)'], '4,890.20', '[●]'),
        statementLine(588, [72, 'Long term debt / shareholders funds (B/D)'], '1.05', '[●]'),
        statementLine(576, [72, 'Total debt / shareholders funds (C/D)'], '1.54', '[●]'),
      ],
      214,
      'CAPITALISATION STATEMENT',
    );
    const ctx = offerDocument([p]);
    expect(extractCapitalisation(ctx, [p], new Set(['FY2026', '3M2026-06']))).toBe(1);
    expect(ctx.out.map((c) => [c.fieldKey, c.period, c.value])).toEqual([['fin.totalBorrowings', '3M2026-06', 753_115_000]]);
    expect(ctx.out[0].citation.excerpt).toBe('Total debts (C) — as at 2026-06-30, before the offer: 7,531.15 (₹ lakh)');
    // the ratio rows alone give no figure of borrowings
    const ratios = page(p.lines.filter((l) => !/^Total debts/.test(l.text)), 214, 'CAPITALISATION STATEMENT');
    const alone = offerDocument([ratios]);
    expect(extractCapitalisation(alone, [ratios], new Set(['FY2026', '3M2026-06']))).toBe(0);
    expect(alone.out).toEqual([]);
    for (const label of ['Total debt to equity', 'Total borrowings / net worth', 'Total debt/ Total shareholders’ funds (times)', 'Ratio of total debt to shareholders’ funds']) {
      const one = page(p.lines.map((l) => (/^Total debt \//.test(l.text) ? statementLine(576, [72, label], '1.54', '[●]') : l)).filter((l) => !/^Total debts/.test(l.text)), 214, 'CAPITALISATION STATEMENT');
      const c = offerDocument([one]);
      expect(extractCapitalisation(c, [one], new Set(['3M2026-06'])), label).toBe(0);
    }
    // a slash alone does not make a ratio: one caption over another does ("debt / shareholders' funds")
    const slashed = page(p.lines.map((l) => (/^Total debts/.test(l.text) ? statementLine(628, [72, 'Total debt / borrowings (C)'], '7,531.15', '[●]') : l)), 214, 'CAPITALISATION STATEMENT');
    const s = offerDocument([slashed]);
    expect(extractCapitalisation(s, [slashed], new Set(['3M2026-06']))).toBe(1);
    expect(s.out.map((c) => [c.fieldKey, c.period, c.value])).toEqual([['fin.totalBorrowings', '3M2026-06', 753_115_000]]);
  });

  it('reads nothing for a date the statements do not report, or when the heading and the sentence disagree', () => {
    const notReported = capitalisation('Pre-Offer');
    const ctx1 = offerDocument([notReported]);
    expect(extractCapitalisation(ctx1, [notReported], new Set(['FY2026']))).toBe(0);
    const disagree = capitalisation('Pre-Offer as at June 30, 2026');
    const ctx2 = offerDocument([disagree]);
    expect(extractCapitalisation(ctx2, [disagree], new Set(['FY2026', '3M2026-06', '6M2026-09']))).toBe(0);
    expect([...ctx1.out, ...ctx2.out]).toEqual([]);
  });
});

describe('statements printed without a total caption or a figure on the caption line', () => {
  const balanceSheet = (currentTotal2026: string) =>
    page(
      [
        statementLine(740, [60, 'Restated Statement of Assets and Liabilities']),
        statementLine(728, null, undefined, '(₹ in Lakhs)'),
        statementLine(716, [60, 'Particulars'], '31 March 2026', '31 March 2025'),
        statementLine(700, [60, '(3) Non-current liabilities']),
        statementLine(688, [72, '(a) Long-term Borrowings'], '512.40', '430.10'),
        statementLine(676, [72, '(b) Deferred Tax Liabilities (Net)'], '18.60', '-'),
        statementLine(664, [72, 'Total'], '531.00', '430.10'),
        statementLine(648, [60, '(4) Current liabilities']),
        statementLine(636, [72, '(a) Short-term Borrowings'], '210.30', '180.20'),
        statementLine(624, [72, '(b) Trade Payables']),
        statementLine(612, [84, '- Due to Micro and Small Enterprises'], '40.15', '35.05'),
        statementLine(600, [84, '- Due to Others'], '95.25', '80.45'),
        statementLine(588, [72, '(c) Other Current Liabilities'], '60.30', '55.10'),
        statementLine(576, [72, 'Total'], currentTotal2026, '350.80'),
        statementLine(564, [60, 'Total Equity and Liabilities'], '2,000.00', '1,700.00'),
      ],
      251,
      'RESTATED FINANCIAL INFORMATION',
    );
  const read = (p: ParsedPage) => {
    const ctx = offerDocument([p]);
    extractStatementRows(ctx, readStatementTables([p], null), 'Restated Financial Statements', 0.95);
    return (key: string, period: string) => ctx.out.find((c) => c.fieldKey === key && c.period === period);
  };

  it('adds up the dashed lines under a caption that has no figure, and stops at the next numbered line', () => {
    const get = read(balanceSheet('406.00'));
    const tp = get('fin.tradePayables', 'FY2026')!;
    expect(tp.value).toBe(13_540_000); // 40.15 + 95.25 lakh, without (c) Other Current Liabilities
    expect(tp.method).toBe('derived-in-source');
    expect(tp.notes).toEqual(['Sum of 2 line items disclosed in the statement (printed under "(b) Trade Payables", which has no figure of its own)']);
    expect(get('fin.tradePayables', 'FY2025')!.value).toBe(11_550_000);
  });

  it('reads the bare "Total" that closes a heading when the lines under the heading add up to it', () => {
    const get = read(balanceSheet('406.00'));
    expect(get('fin.nonCurrentLiabilities', 'FY2026')!.value).toBe(53_100_000);
    expect(get('fin.currentLiabilities', 'FY2026')!.value).toBe(40_600_000);
    expect(get('fin.currentLiabilities', 'FY2026')!.notes).toEqual(['The "Total" closing the current liabilities heading, equal to the sum of the 4 lines printed under it']);
    expect(get('fin.currentLiabilities', 'FY2025')!.value).toBe(35_080_000);
    // a total the lines do not add up to is not taken for the heading's total
    const bad = read(balanceSheet('416.00'));
    expect(bad('fin.currentLiabilities', 'FY2026')).toBeUndefined();
    expect(bad('fin.currentLiabilities', 'FY2025')!.value).toBe(35_080_000);
  });

  it('reads captions printed in the singular, and a caption printed as a heading over its line', () => {
    const p = page(
      [
        statementLine(740, [60, 'Restated Statement of Profit and Loss']),
        statementLine(728, null, undefined, '(₹ in million)'),
        statementLine(716, [60, 'Particulars'], 'Fiscal 2026', 'Fiscal 2025'),
        statementLine(700, [60, 'Cost of Material Consumed'], '320.50', '280.40'),
        statementLine(688, [60, 'Change in Inventories of finished goods'], '(25.30)', '(12.10)'),
        statementLine(676, [60, 'Profit/(Loss) before Exceptional Item and Tax'], '1,250.00', '1,010.00'),
        statementLine(664, [60, 'Exceptional items (IV)']),
        statementLine(652, [72, 'Impairment of an investment'], '40.00', '-'),
        statementLine(640, [60, 'Profit before tax (V = III - IV)'], '1,210.00', '1,010.00'),
      ],
      252,
      'RESTATED FINANCIAL INFORMATION',
    );
    const get = read(p);
    expect(get('fin.materialCost', 'FY2026')!.value).toBe(320_500_000);
    expect(get('fin.inventoryChange', 'FY2026')!.value).toBe(-25_300_000);
    expect(get('fin.pbtPreExceptional', 'FY2026')!.value).toBe(1_250_000_000);
    const ex = get('fin.exceptionalItems', 'FY2026')!;
    expect(ex.value).toBe(40_000_000);
    expect(ex.notes).toEqual(['The line printed under "Exceptional items (IV)", which has no figure of its own']);
    expect(get('fin.exceptionalItems', 'FY2025')!.value).toBe(0);
    expect(get('fin.pbt', 'FY2026')!.value).toBe(1_210_000_000);
  });
});

describe('layouts and wordings first met in round E', () => {
  const value = (ctx: ReturnType<typeof offerDocument>, key: string, period: string | null = null) => ctx.out.find((c) => c.fieldKey === key && (period === null || c.period === period))?.value;

  it('reads the anchor bidding date from the programme box on the cover, under its label or beside it', () => {
    const under = offerDocument([
      page([
        line(700, [60, 'BID/OFFER PROGRAMME']),
        line(680, [60, 'ANCHOR INVESTOR BIDDING DATE'], [250, 'BID/OFFER OPENS ON'], [440, 'BID/OFFER CLOSES ON']),
        line(668, [60, 'MONDAY,'], [250, 'TUESDAY,'], [440, 'THURSDAY,']),
        line(656, [60, 'NOVEMBER 30, 2026'], [250, 'DECEMBER 1, 2026'], [440, 'DECEMBER 3, 2026']),
      ]),
    ]);
    extractRhp(under);
    const c = under.out.find((x) => x.fieldKey === 'issue.anchorBidDate')!;
    expect(c.value).toBe('2026-11-30');
    expect(c.citation.locator).toBe('Cover page: bid/offer programme');
    // the date in the next cell of the label's line (within 60 points), after the "ON:" that ends the label
    const beside = offerDocument([page([line(680, [60, 'ANCHOR PORTION'], [170, 'ON: WEDNESDAY, NOVEMBER 25, 2026'], [420, 'BID/OFFER OPENS ON'], [520, 'THURSDAY, NOVEMBER 26, 2026'])])]);
    extractRhp(beside);
    expect(value(beside, 'issue.anchorBidDate')).toBe('2026-11-25');
    // a date whose weekday does not fit is not taken (November 30, 2026 is a Monday)
    const wrong = offerDocument([page([line(680, [60, 'ANCHOR INVESTOR BIDDING DATE'], [250, 'BID/OFFER OPENS ON']), line(668, [60, 'FRIDAY, NOVEMBER 30, 2026'], [250, 'TUESDAY, DECEMBER 1, 2026'])])]);
    extractRhp(wrong);
    expect(value(wrong, 'issue.anchorBidDate')).toBeUndefined();
  });

  it('reads an anchor letter with a month OCR split in two, no "Equity Shares" after the count, and no mutual funds', () => {
    const ctx = offerDocument(
      [
        page([
          line(740, [60, 'Date: Nov ember 30. 2026']),
          line(720, [60, 'The IPO Committee at its meeting held on Nov ember 30, 2026 has finalised the allocation of 8,40,000 to Anchor Investors at Anchor Investor offer price of Rs. 180 per Equity Share.']),
          line(700, [60, 'No Mutual Funds, Life Insurance Companies or Pension Funds have submitted applications in the Offer.']),
        ]),
      ],
      'ANCHOR_ALLOCATION',
    );
    extractAnchor(ctx);
    expect(value(ctx, 'anchor.date')).toBe('2026-11-30');
    expect(value(ctx, 'anchor.shares')).toBe(840000);
    expect(value(ctx, 'anchor.price')).toBe(180);
    expect(value(ctx, 'anchor.mfShares')).toBe(0);
    expect(value(ctx, 'anchor.mfPct')).toBe(0);
    // a letter dated in figures is read as such
    const numeric = offerDocument([page([line(740, [60, 'Date: 30.11.2026'])])], 'ANCHOR_ALLOCATION');
    extractAnchor(numeric);
    expect(value(numeric, 'anchor.date')).toBe('2026-11-30');
  });

  it('reads the price-to-earnings ratio at the floor and cap price, and never the price as a multiple of the face value', () => {
    const ctx = offerDocument(
      [
        page([
          line(700, [40, 'THE FLOOR PRICE (%175) IS 17.50 TIMES THE FACE VALUE OF THE EQUITY SHARES AND THE CAP PRICE (3180) IS 18.00 TIMES THE FACE VALUE OF THE EQUITY SHARES.']),
          line(688, [40, 'THE PRICE TO EARNING RATIO BASED ON BASIC AND DILUTED EPS FOR FY 2026 AT THE FLOOR PRICE (3175) IS 17.16 TIMES AND AT THE CAP PRICE (3180) IS 17.65 TIMES.']),
        ]),
      ],
      'PRICE_BAND_AD',
    );
    extractPriceBandAd(ctx);
    expect(value(ctx, 'val.peAtFloor')).toBe(17.16);
    expect(value(ctx, 'val.peAtCap')).toBe(17.65);
  });

  it('reads a share count whose last separator OCR read as a space, and never takes part of it for an amount', () => {
    // the Jansatta edition of the reference case prints "57,282,100" in the market capitalisation row;
    // English OCR read "57,282 100", and "100 40" was then taken for an amount of ₹100.40 million
    const ctx = offerDocument(
      [
        page([
          line(712, [40, 'At Floor Price of ₹665.00 per Equity Share (₹ in million) At Cap Price of ₹700.00 per Equity Share (₹ in million)']),
          line(700, [40, 'Offer for Sale 12,174,046 8,094.83 12,174,046 8,520.92']),
          line(688, [40, 'Post-Offer market capitalization of the Company 57,282,100 38,092.60 57,282 100 40,097.47']),
        ]),
      ],
      'PRICE_BAND_AD',
    );
    extractPriceBandAd(ctx);
    expect(value(ctx, 'val.mcapAtFloor')).toBe(38_092_600_000);
    expect(value(ctx, 'val.mcapAtCap')).toBe(40_097_470_000);
    expect(value(ctx, 'cap.postIssueShares')).toBe(57_282_100);
    expect(value(ctx, 'issue.sizeAtFloor')).toBe(8_094_830_000);
  });

  it('reads a price band with a space after the decimal point, and the exchanges from a listing sentence OCR did not cut short', () => {
    // the Jansatta edition of the reference case, read with English OCR
    const ctx = offerDocument(
      [
        page([
          line(712, [40, 'PRICE BAND: 3665.00 TO 2700. 00 PER EQUITY SHARE BEARING FACE VALUE OF ¥2 EACH.']),
          line(700, [40, 'THE FLOOR PRICE IS 332.50 TIMES THE FACE VALUE OF THE EQUITY SHARES AND THE CAP PRICE IS 350.00 TIMES THE FACE VALUE OF THE EQUITY SHARES.']),
          line(688, [40, 'THE EQUITY SHARES WILL BE LISTED ON THE MAIN BOARD OF BE. BIDS CAN BE MADE FOR A MINIMUM OF 21 EQUITY SHARES.']),
          line(676, [40, 'THE EQUITY SHARES ARE PROPOSED TO BE LISTED ON THE MAIN BOARD OF BSE AND NSE. NSE IS THE DESIGNATED STOCK EXCHANGE.']),
        ]),
      ],
      'PRICE_BAND_AD',
    );
    extractPriceBandAd(ctx);
    expect(value(ctx, 'issue.priceBandLow')).toBe(665);
    expect(value(ctx, 'issue.priceBandHigh')).toBe(700);
    expect(value(ctx, 'issue.exchanges')).toEqual(['BSE', 'NSE']);
    expect(value(ctx, 'issue.board')).toBe('Mainboard');
  });

  const statements = (title: string, ...rows: Line[]) =>
    page(
      [statementLine(740, [60, title]), statementLine(728, null, undefined, '(₹ in Lakhs)'), statementLine(716, [60, 'Particulars'], '31 March 2026', '31 March 2025'), ...rows],
      251,
      'RESTATED FINANCIAL INFORMATION',
    );
  const read = (p: ParsedPage) => {
    const ctx = offerDocument([p]);
    extractStatementRows(ctx, readStatementTables([p], null), 'Restated Financial Statements', 0.95);
    return (key: string, period: string) => ctx.out.find((c) => c.fieldKey === key && c.period === period)?.value;
  };

  it('reads shareholders\' funds as total equity, and never the total of equity and liabilities', () => {
    const get = read(
      statements(
        'Restated Statement of Assets and Liabilities',
        statementLine(700, [60, "1 Shareholder's Funds"]),
        statementLine(688, [72, '(a) Share Capital'], '1,000.00', '1,000.00'),
        statementLine(676, [72, '(b) Reserves and Surplus'], '2,500.00', '2,000.00'),
        statementLine(664, [60, "Total Shareholder's Funds"], '3,500.00', '3,000.00'),
        statementLine(648, [60, '2 Non-Current Liabilities']),
        statementLine(636, [72, '(a) Long-term Borrowings'], '2,500.00', '2,200.00'),
        statementLine(620, [60, 'Total Equity & Liability'], '6,000.00', '5,200.00'),
      ),
    );
    expect(get('fin.totalEquity', 'FY2026')).toBe(350_000_000);
    expect(get('fin.totalEquity', 'FY2025')).toBe(300_000_000);
  });

  it('reads finance charges, and a cash flow total printed as "Cash flow from ... activities" with its figures', () => {
    const pl = read(statements('Restated Statement of Profit and Loss', statementLine(700, [60, 'Revenue from Operations'], '5,000.00', '4,200.00'), statementLine(688, [60, 'Financial Charges II.VI'], '45.60', '40.10')));
    expect(pl('fin.financeCost', 'FY2026')).toBe(4_560_000);
    const cf = read(
      statements(
        'Restated Statement of Cash Flows',
        statementLine(700, [60, 'A. Cash flow from operating activities']),
        statementLine(688, [72, 'Profit before tax'], '900.00', '800.00'),
        statementLine(676, [72, 'Operating profit before working capital changes'], '950.00', '850.00'),
        statementLine(664, [60, 'Cash flow from operating activities'], '700.00', '600.00'),
      ),
    );
    expect(cf('fin.cfo', 'FY2026')).toBe(70_000_000);
    expect(cf('fin.cfo', 'FY2025')).toBe(60_000_000);
  });

  it('skips a peer comparison that repeats a period in each column, and reads the profit margin by its printed name', () => {
    const peers = page(
      [
        line(720, [77, 'Comparison of our KPIs with listed peers']),
        line(700, [77, 'Particulars'], [300, 'Fiscal 2026'], [400, 'Fiscal 2026'], [500, 'Fiscal 2026']),
        line(680, [77, 'PAT Margin (%)'], [300, '9.10'], [400, '7.05'], [500, '6.66']),
        line(668, [77, 'EBITDA Margin (%)'], [300, '16.20'], [400, '14.00'], [500, '12.10']),
      ],
      120,
    );
    const kpis = page(
      [
        line(720, [77, 'Key Performance Indicators (KPIs) of our Company']),
        line(700, [77, 'Particulars'], [300, 'Fiscal 2026'], [400, 'Fiscal 2025'], [500, 'Fiscal 2024']),
        line(680, [77, 'EBITDA Margin (%)'], [300, '15.20'], [400, '14.10'], [500, '13.00']),
        line(668, [77, 'Profit for the year / period margin (%)'], [300, '8.21'], [400, '7.95'], [500, '6.40']),
      ],
      121,
    );
    const ctx = offerDocument([peers, kpis]);
    expect(extractKpiTable(ctx, [peers, kpis])).toBeGreaterThan(0);
    expect(value(ctx, 'kpi.patMargin', 'FY2026')).toBe(8.21);
    expect(value(ctx, 'kpi.patMargin', 'FY2024')).toBe(6.4);
    expect(value(ctx, 'kpi.ebitdaMargin', 'FY2026')).toBe(15.2);
    expect(ctx.out.every((c) => c.citation.page === 121)).toBe(true);
  });
});

describe('layouts and wordings first met in round G', () => {
  const value = (ctx: ReturnType<typeof offerDocument>, key: string, period: string | null = null) => ctx.out.find((c) => c.fieldKey === key && (period === null || c.period === period))?.value;

  it('reads an anchor letter whose figures carry no % sign or paise, two rows of it set over two lines', () => {
    const ctx = offerDocument(
      [
        page([
          line(740, [60, 'Date: March 9, 2027']),
          line(728, [60, 'The Board of Directors in their meeting held on March 9, 2027 have finalized allocation of an aggregate of 9,20,000 Equity Shares, to Anchor Investors at Anchor Investor Allocation Price of ₹ 125.00 per Equity Share in the following manner:']),
          line(700, [78, '1.'], [103, 'HARROW LANE FUND'], ...figs('4,00,000', '43.48', '125', '5,00,00,000')),
          line(682, [78, '2.'], [103, 'TAMARIND COAST'], [291, '3,00,000'], [369, '32.61'], [428, '125']),
          line(670, [103, 'EQUITY TRUST'], [474, '3,75,00,000']),
          line(652, [78, '3.'], [103, 'QUILLFEATHER'], [369, '21.74'], [428, '125']),
          line(640, [103, 'OPPORTUNITIES FUND'], [291, '2,00,000'], [474, '2,50,00,000']),
          line(622, [78, '4.'], [103, 'OLD MILL TRUST'], ...figs('20,000', '2.17', '125', '25,00,000')),
          line(604, [164, 'TOTAL'], [285, '9,20,000'], [369, '100.00'], [474, '11,50,00,000']),
          line(586, [60, 'Out of the total allocation, no equity shares are allocated to Domestic Mutual Fund, Life Insurance Companies and Pension Fund.']),
        ]),
      ],
      'ANCHOR_ALLOCATION',
    );
    extractAnchor(ctx);
    expect(value(ctx, 'anchor.shares')).toBe(920000);
    expect(value(ctx, 'anchor.price')).toBe(125);
    expect(value(ctx, 'anchor.investorCount')).toBe(4);
    expect(value(ctx, 'anchor.mfShares')).toBe(0);
    expect(value(ctx, 'anchor.mfPct')).toBe(0);
    // the rows read back with their names, the split rows whole
    const { rows } = parseAnchorRows(ctx.parsed.pages);
    expect(rows.map((r) => [r.sno, r.name, r.shares, r.amount])).toEqual([
      [1, 'HARROW LANE FUND', 400000, 50000000],
      [2, 'TAMARIND COAST EQUITY TRUST', 300000, 37500000],
      [3, 'QUILLFEATHER OPPORTUNITIES FUND', 200000, 25000000],
      [4, 'OLD MILL TRUST', 20000, 2500000],
    ]);
    // two lines whose figures do not agree by arithmetic are not joined
    const off = rejoinSplitRows([line(682, [78, '2.'], [103, 'TAMARIND COAST'], [291, '3,00,000'], [369, '32.61'], [428, '125']), line(670, [103, 'EQUITY TRUST'], [474, '3,75,10,000'])]);
    expect(off[0].text).toBe('2. TAMARIND COAST 3,00,000 32.61 125');
    // "no mutual fund scheme has applied" is the same statement
    const none = offerDocument([page([line(700, [60, 'No Mutual Fund scheme have applied through total of Nil schemes, scheme-wise details provided in the table below:'])])], 'ANCHOR_ALLOCATION');
    extractAnchor(none);
    expect(value(none, 'anchor.mfShares')).toBe(0);
  });

  it('reads statements headed by dates printed with two-figure years, and "Net Profit before tax" as the profit before tax', () => {
    const p = page(
      [
        statementLine(740, [60, 'STATEMENT OF PROFIT AND LOSS (AS RESTATED)']),
        statementLine(728, null, undefined, '(₹ in lakhs)'),
        statementLine(716, [60, 'Particulars'], 'For The Year Ended', 'For The Year Ended'),
        statementLine(704, null, '31-03-26', '31-03-25'),
        statementLine(690, [60, 'Revenue from operations'], '8,420.10', '6,105.75'),
        statementLine(678, [60, 'Net Profit before exceptional items, extraordinary items and tax (C=A-B)'], '912.40', '700.05'),
        statementLine(666, [60, 'Net Profit before extraordinary items and tax (E=C-D)'], '912.40', '700.05'),
        statementLine(654, [60, 'Net Profit before tax (G=E-F)'], '890.40', '700.05'),
      ],
      252,
      'RESTATED FINANCIAL INFORMATION',
    );
    const ctx = offerDocument([p]);
    extractStatementRows(ctx, readStatementTables([p], null), 'Restated Financial Statements', 0.95);
    const get = (key: string, period: string) => ctx.out.find((c) => c.fieldKey === key && c.period === period)?.value;
    expect(get('fin.revenue', 'FY2026')).toBe(842_010_000);
    expect(get('fin.revenue', 'FY2025')).toBe(610_575_000);
    expect(get('fin.pbt', 'FY2026')).toBe(89_040_000);
    expect(get('fin.pbt', 'FY2025')).toBe(70_005_000);
  });

  it('reads an advertisement that states the P/E for the financial year ended, the market value "of Company", and a fresh issue as the whole offer', () => {
    const ctx = offerDocument(
      [
        page([
          line(712, [40, 'THE PRICE TO EARNINGS RATIO ("P/E") BASED ON DILUTED EPS FOR FINANCIAL YEAR ENDED 2027 FOR THE COMPANY AT THE UPPER END']),
          line(700, [40, 'OF THE PRICE BAND IS 30.10 TIMES AND AT THE LOWER END OF THE PRICE BAND IS 28.20 TIMES AS COMPARED TO THE AVERAGE INDUSTRY PEER GROUP P/E RATIO OF 41.05 TIMES.']),
          line(688, [40, 'Particulars At Floor Price of ₹150 each At Cap Price of ₹160 each (₹ in million)']),
          line(676, [40, 'Fresh Issue 6,00,000 90.00 6,00,000 96.00']),
          line(664, [40, 'Post Issue Market Capitalisation of Company 24,00,000 360.00 24,00,000 384.00']),
        ]),
      ],
      'PRICE_BAND_AD',
    );
    extractPriceBandAd(ctx);
    expect(value(ctx, 'val.peAtCap')).toBe(30.1);
    expect(value(ctx, 'val.peAtFloor')).toBe(28.2);
    expect(value(ctx, 'val.mcapAtFloor')).toBe(360_000_000);
    expect(value(ctx, 'val.mcapAtCap')).toBe(384_000_000);
    expect(value(ctx, 'cap.postIssueShares')).toBe(2_400_000);
    // no offer for sale is named: the fresh issue is the whole offer, in shares as in rupees
    expect(value(ctx, 'issue.sizeAtCap')).toBe(96_000_000);
    expect(value(ctx, 'issue.totalOfferShares')).toBe(600_000);
    // the cover of an offer of a fixed number of shares (no "up to")
    const cover = offerDocument([page([line(700, [60, 'INITIAL PUBLIC OFFERING OF 6,10,000 EQUITY SHARES OF FACE VALUE OF ₹10 EACH OF MADE-UP WIDGETS LIMITED'])])]);
    extractRhp(cover);
    expect(value(cover, 'issue.totalOfferShares')).toBe(610_000);
  });

  it('keeps the half of a label printed under its figures with its own row, and places a wide heading over the figures it spans', async () => {
    const { readTables } = await import('../src/engine/pdf/tables');
    const { columnPeriods } = await import('../src/engine/extract/summaryTables');
    // labels wrapped around their figures, half above and half below: the half below sits much
    // closer to its own figures than to the next row's
    const kpi = page([
      line(760, [80, 'Particulars'], [200, 'Fiscal 2027'], [300, 'Fiscal 2026']),
      line(740, [80, 'Revenue from operations'], [200, '1,420.00'], [300, '1,180.00']),
      line(725, [80, 'Return on Capital']),
      line(720, [200, '20.34%'], [300, '14.12%']),
      line(715, [80, 'Employed (%)']),
      line(704, [80, 'Profit After Tax Margin']),
      line(699, [200, '8.45%'], [300, '7.15%']),
      line(694, [80, '(%)']),
      line(683, [80, 'EBITDA Margin (%)'], [200, '12.05%'], [300, '11.35%']),
    ]);
    expect(readTables(kpi)[0].rows.map((r) => r.label)).toEqual(['Revenue from operations', 'Return on Capital Employed (%)', 'Profit After Tax Margin (%)', 'EBITDA Margin (%)']);
    // figures set flush left under headings wider than they are: "March 31, 2027" stands over the
    // second column, though its middle lies past that column's figures
    const ratios = page(
      [
        line(770, [80, 'The accounting ratios are given below:']),
        line(760, [80, 'Particulars'], [190, 'June 30, 2027'], [275, 'March 31, 2027'], [365, 'March 31, 2026']),
        line(740, [80, 'Return on Net Worth (%)'], [190, '21.05%'], [275, '18.40%'], [365, '15.25%']),
        line(728, [80, 'EBITDA Margin (%)'], [190, '13.10%'], [275, '19.85%'], [365, '17.40%']),
      ],
      250,
    );
    const cp = columnPeriods(ratios, readTables(ratios)[0]);
    expect('periods' in cp ? cp.periods.map((p) => p?.endDate) : cp).toEqual(['2027-06-30', '2027-03-31', '2026-03-31']);
  });

  it('reads the net asset value per share of a year written "As of"', () => {
    const ctx = offerDocument(
      [
        page([
          line(700, [50, 'BASIS FOR ISSUE PRICE']),
          line(690, [50, '(d) Net Asset Value (NAV) per Equity Share']),
          line(670, [82, 'Fiscal'], [374, 'NAV per Equity Share (₹)']),
          line(655, [82, 'As of March 31, 2027'], [419, '41.25']),
          line(640, [82, 'As of September 30, 2027'], [419, '44.80']),
        ]),
      ],
      'RHP',
    );
    extractRhp(ctx);
    expect(value(ctx, 'val.navPerShare', 'FY2027')).toBe(41.25);
  });

  it('reads a scanned advertisement whose rupee signs OCR misread, the P/E before its end of the band, and a total amount read without separators', () => {
    const ad = (capAmount: string) =>
      offerDocument(
        [
          page([
            line(752, [60, 'PRICE BAND: ₹ 212 TO ₹ 224 PER EQUITY SHARE OF FACE VALUE OF ₹ 10 EACH']),
            line(738, [60, 'THE PRICE TO EARNINGS RATIO BASED ON THE BASIC AND DILUTED EPS, AS RESTATED, FOR THE FINANCIAL YEAR ENDED MARCH 31, 2027,']),
            line(726, [60, 'OF 17.00 IS 12.47 TIMES AT THE FLOOR PRICE AND 13.18 TIMES AT THE CAP PRICE.']),
            line(714, [60, 'THE PRICE TO EARNINGS RATIO BASED ON THE WEIGHTED AVERAGE EPS, AS RESTATED, OF 6.20 IS 34.19 TIMES AT THE FLOOR PRICE AND 36.13 TIMES AT THE CAP PRICE.']),
            line(698, [60, 'Particulars At the Floor Price of Z212 per Equity Share At the Cap Price of %224 per Equity Share']),
            line(686, [60, 'Up to No. of equity shares Up to amount (7 in Lakhs) Up to No. of equity shares Up to amount (7 in Lakhs)']),
            line(672, [60, `Total Issue Size 10,00,000 2,120.00 10,00,000 ${capAmount}`]),
            line(660, [60, 'Post Issue Market Capitalisation of the Company 40,00,000 8,480.00 40,00,000 8,960.00']),
          ]),
        ],
        'PRICE_BAND_AD',
      );
    const ctx = ad('224000');
    extractPriceBandAd(ctx);
    expect(value(ctx, 'val.peAtFloor')).toBe(12.47);
    expect(value(ctx, 'val.peAtCap')).toBe(13.18);
    expect(value(ctx, 'val.mcapAtCap')).toBe(896_000_000);
    expect(value(ctx, 'issue.sizeAtFloor')).toBe(212_000_000);
    // "224000": the digits of 10,00,000 shares at ₹224, in lakhs with two decimals
    const cap = ctx.out.find((c) => c.fieldKey === 'issue.sizeAtCap')!;
    expect(cap.value).toBe(224_000_000);
    expect(cap.confidence).toBeLessThan(0.7);
    expect(cap.notes?.[0]).toBe('OCR repair: "224000" read as 2240.00: its digits are the 10,00,000 shares at ₹224 each');
    expect(ctx.out.find((c) => c.fieldKey === 'issue.sizeAtFloor')!.notes?.[0]).toBe('Offer size stated in ₹ lakh');
    // digits that are not the shares times the price leave the total row unread
    const off = ad('224100');
    extractPriceBandAd(off);
    expect(value(off, 'issue.sizeAtCap')).toBeUndefined();
  });

  it('never takes a heading after a row for the end of its label', async () => {
    const { readTables } = await import('../src/engine/pdf/tables');
    // a balance sheet whose total equity is followed by the liabilities headings, the lines a little
    // uneven: the headings stay headings
    const at = (y: number, label: string, a?: string, b?: string) => line(y, [60, label], ...(a ? [[400 - a.length * 5, a] as [number, string]] : []), ...(b ? [[500 - b.length * 5, b] as [number, string]] : []));
    for (const gap of [9.8, 10.5, 11]) {
      let y = 700;
      const next = () => (y -= gap + (Math.round(y) % 2 ? 0.15 : -0.15));
      const lines = [at(740, 'Particulars', 'March 31, 2027', 'March 31, 2026'), at(y, 'Equity share capital', '210.00', '210.00')];
      for (const [label, a, b] of [['Other equity', '845.00', '702.00'], ['Total equity', '1,055.00', '912.00'], ['Liabilities'], ['Non-current liabilities'], ['Borrowings', '385.00', '362.00'], ['Total equity and liabilities', '1,440.00', '1,274.00']] as [string, string?, string?][]) lines.push(at(next(), label, a, b));
      const labels = readTables(page(lines))[0].rows.map((r) => r.label);
      expect(labels).toContain('Total equity');
      expect(labels).not.toContain('Total equity Liabilities');
    }
    // a profit and loss statement: the profit for the year is not joined to the heading under it
    const pl = page([
      line(740, [60, 'Particulars'], [355, 'Fiscal 2027'], [455, 'Fiscal 2026']),
      line(728, [60, 'Profit before tax'], [370, '1,160.20'], [470, '920.40']),
      line(716, [60, 'Profit for the year'], [375, '862.30'], [475, '688.10']),
      line(706, [60, 'Other comprehensive income']),
      line(696, [60, 'Items that will not be reclassified to profit or loss']),
      line(686, [60, 'Re-measurement of defined benefit plans'], [375, '(4.20)'], [475, '(3.30)']),
    ]);
    expect(readTables(pl)[0].rows.map((r) => r.label)).toContain('Profit for the year');
  });

  it('reads the industry P/E only under a column heading, and only when highest, average and lowest are in order', () => {
    const block = (rows: Line[]) =>
      offerDocument([page([line(760, [50, 'BASIS FOR OFFER PRICE']), line(748, [50, '3. Industry Peer Group P/E ratio and face value of the peers']), ...rows])]);
    // the columns name, face value, P/E: the figure under "PE (x)" is the P/E, never the face value
    const named = block([
      line(736, [60, 'Particulars'], [140, 'Name of the company'], [300, 'Face value (₹)'], [420, 'PE (x)']),
      line(724, [60, 'Highest'], [140, 'Made-Up Tools Limited'], [305, '5.00'], [422, '48.20']),
      line(712, [60, 'Lowest'], [140, 'Example Forge Limited'], [305, '10.00'], [422, '18.40']),
      line(700, [60, 'Average'], [422, '33.30']),
    ]);
    extractRhp(named);
    expect([value(named, 'val.peerPeHigh'), value(named, 'val.peerPeLow'), value(named, 'val.peerPeAvg')]).toEqual([48.2, 18.4, 33.3]);
    // without a heading row over the figures, the block's own title says nothing of the columns
    const bare = block([line(724, [60, 'Highest'], [140, 'Made-Up Tools Limited'], [305, '48.20'], [422, '5.00']), line(700, [60, 'Average'], [422, '33.30'])]);
    extractRhp(bare);
    expect(value(bare, 'val.peerPeHigh')).toBeUndefined();
    // figures out of order are not used
    const odd = block([
      line(736, [60, 'Particulars'], [140, 'Name of the company'], [420, 'PE (x)']),
      line(724, [60, 'Highest'], [140, 'Made-Up Tools Limited'], [422, '12.10']),
      line(712, [60, 'Lowest'], [140, 'Example Forge Limited'], [422, '18.40']),
    ]);
    extractRhp(odd);
    expect(value(odd, 'val.peerPeHigh')).toBeUndefined();
    expect(value(odd, 'val.peerPeLow')).toBeUndefined();
  });

  it('reads the EPS of a year written "As of"', () => {
    const ctx = offerDocument([
      page([
        line(760, [50, 'BASIS FOR OFFER PRICE']),
        line(748, [50, '1. Basic and Diluted Earnings Per Share (EPS)']),
        line(736, [82, 'Financial Year'], [300, 'Basic EPS (₹)'], [400, 'Diluted EPS (₹)'], [500, 'Weight']),
        line(724, [82, 'As of March 31, 2027'], [305, '11.40'], [405, '11.25'], [505, '3']),
      ]),
    ]);
    extractRhp(ctx);
    expect(value(ctx, 'fin.epsBasic', 'FY2027')).toBe(11.4);
    expect(value(ctx, 'fin.epsDiluted', 'FY2027')).toBe(11.25);
  });

  it('never takes a CIN in its short form from past the first page, nor a private company number', () => {
    const cover = (p1: string, p2: string) => offerDocument([page([line(700, [60, 'MADE-UP WIDGETS LIMITED']), line(688, [60, p1])], 1), page([line(700, [60, p2])], 2)]);
    const old = cover('Our Company was a private company bearing CIN: U12345GJ2019PTC123456', 'Registrar to the Offer: Example Registry Limited CIN: U67190MH1999PLC654321');
    extractRhp(old);
    expect(value(old, 'issuer.cin')).toBeUndefined();
    const own = cover('CIN: U12345GJ2020PLC123456', 'Registrar to the Offer: Example Registry Limited CIN: U67190MH1999PLC654321');
    extractRhp(own);
    expect(value(own, 'issuer.cin')).toBe('U12345GJ2020PLC123456');
  });

  it('takes the P/E pair only as two figures each before its own end of the band, never "respectively"', () => {
    const sentence = (s: string) => {
      const ctx = offerDocument([page([line(700, [40, 'PRICE BAND: ₹ 212 TO ₹ 224 PER EQUITY SHARE']), line(688, [40, `THE PRICE TO EARNINGS RATIO BASED ON THE BASIC AND DILUTED EPS FOR THE FINANCIAL YEAR ENDED MARCH 31, 2027, OF 17.00 IS ${s}.`])])], 'PRICE_BAND_AD');
      extractPriceBandAd(ctx);
      return [value(ctx, 'val.peAtFloor'), value(ctx, 'val.peAtCap')];
    };
    expect(sentence('12.47 TIMES AT THE FLOOR PRICE AND 13.18 TIMES AT THE CAP PRICE')).toEqual([12.47, 13.18]);
    expect(sentence('13.18 TIMES AT THE CAP PRICE AND 12.47 TIMES AT THE FLOOR PRICE')).toEqual([12.47, 13.18]);
    expect(sentence('12.47 AND 13.18 TIMES AT THE FLOOR PRICE AND THE CAP PRICE, RESPECTIVELY')).toEqual([undefined, undefined]);
  });

  it('joins split anchor rows only on a page with a text layer, and only when the percentage is the shares\' own', () => {
    const split = [line(682, [78, '2.'], [103, 'TAMARIND COAST'], [369, '32.61'], [428, '125']), line(670, [103, 'EQUITY TRUST'], [291, '3,00,000'], [474, '3,75,00,000'])];
    // shares and amount both on the second line: joined only against the total allocated (the
    // name's second line stays, without the figures)
    expect(rejoinSplitRows(split)[0].text).toBe(split[0].text);
    expect(rejoinSplitRows(split, 920_000).map((l) => l.text)).toEqual(['2. TAMARIND COAST 3,00,000 32.61 125 3,75,00,000', 'EQUITY TRUST']);
    expect(rejoinSplitRows(split, 1_000_000)[0].text).toBe(split[0].text);
    // a scanned letter keeps the stricter row form: figures without % or paise are not a row there
    const scan = { ...page([line(700, [78, '1.'], [103, 'HARROW LANE FUND'], ...figs('4,00,000', '43.48', '125', '5,00,00,000')), line(688, [164, 'TOTAL'], [285, '4,00,000'], [474, '5,00,00,000'])]), source: 'ocr' as const };
    expect(parseAnchorRows([scan]).rows).toHaveLength(0);
    expect(parseAnchorRows([{ ...scan, source: 'text' as const }]).rows).toHaveLength(1);
  });

  it('reads the opening and closing dates from the programme box on the cover, the weekday sometimes printed in the label cell', () => {
    const ctx = offerDocument([
      page([
        line(700, [60, 'MADE-UP WIDGETS LIMITED']),
        line(688, [60, 'CIN: U12345GJ2020PLC123456']),
        line(604, [220, 'BID/OFFER PROGRAMME']),
        line(590, [50, 'ANCHOR INVESTOR BIDDING DATE:'], [250, 'BID/OFFER OPENS ON:'], [400, 'BID/OFFER CLOSES ON#: MONDAY,']),
        line(578, [55, 'THURSDAY, MARCH 4, 2027'], [265, 'FRIDAY,'], [425, 'MARCH 8, 2027##']),
        line(566, [255, 'MARCH 5, 2027']),
      ]),
    ]);
    extractRhp(ctx);
    expect(value(ctx, 'issue.anchorBidDate')).toBe('2027-03-04');
    expect(value(ctx, 'issue.openDate')).toBe('2027-03-05');
    expect(value(ctx, 'issue.closeDate')).toBe('2027-03-08');
    expect(ctx.out.find((c) => c.fieldKey === 'issue.closeDate')!.citation.locator).toBe('Cover page: bid/offer programme');
    // the identity number in its short form "CIN:"
    expect(value(ctx, 'issuer.cin')).toBe('U12345GJ2020PLC123456');
    // a weekday that does not fit its date is not taken (8 March 2027 is a Monday, not a Sunday)
    const wrong = offerDocument([page([line(590, [250, 'BID/OFFER OPENS ON:'], [400, 'BID/OFFER CLOSES ON#: SUNDAY,']), line(578, [265, 'FRIDAY,'], [425, 'MARCH 8, 2027'])]), page([line(566, [255, 'MARCH 5, 2027'])], 2)]);
    extractRhp(wrong);
    expect(value(wrong, 'issue.closeDate')).toBeUndefined();
  });
});

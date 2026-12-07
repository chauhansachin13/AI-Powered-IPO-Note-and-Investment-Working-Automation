// Tables with wrapped cells, read from line geometry. The pages here are made up: each test lays
// out a small table the way a kind of offer document prints it (figures at the top, the middle or
// the bottom of a wrapped name; serial numbers on their own lines; columns in another order) and
// checks that every row comes back whole. No value from a real case is used.

import { describe, expect, it } from 'vitest';
import { parseAnchorRows } from '../src/engine/extract/anchor';
import { peerKind, readPeerTable } from '../src/engine/extract/peers';
import type { Line, ParsedPage } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(lines: Line[], pageNo = 1): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section: null };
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

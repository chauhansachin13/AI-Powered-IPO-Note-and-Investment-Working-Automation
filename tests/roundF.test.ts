// Layouts and wordings first met in round F (three offer documents the engine had never read).
// Every page here is made up: the companies, people, dates and figures belong to no real offer.
// Each test lays out one kind of page the way such a document prints it, and each one failed on
// the engine as it stood before the round.

import { describe, expect, it } from 'vitest';
import { newContext } from '../src/engine/extract/common';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { extractRhp } from '../src/engine/extract/rhp';
import { readCoverSellers } from '../src/engine/extract/sellers';
import { extractKpiTable, extractPlainEbitda, extractStatementRows, readStatementTables } from '../src/engine/extract/statements';
import { textLayerKind } from '../src/engine/pdf/scan';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { runCrossChecks } from '../src/engine/resolve/crossChecks';
import { matchLabel } from '../src/engine/util/text';
import type { Candidate, FieldRecord, FieldValue, Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}

function page(lines: Line[], pageNo = 1, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}

function offerDocument(pages: ParsedPage[], docType: SourceDocument['docType'] = 'RHP') {
  const doc: SourceDocument = {
    docId: 'rhp', fileName: 'rhp.pdf', docType, title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: pages.length, ocrPages: [], hierarchyRank: 1,
  };
  const parsed: ParsedDocument = { docId: 'rhp', pages, printedPageIndex: {}, sections: [], warnings: [] };
  return newContext(doc, parsed);
}

type Ctx = ReturnType<typeof offerDocument>;
const all = (ctx: Ctx, key: string, period: string | null = null) => ctx.out.filter((c) => c.fieldKey === key && (period === null || c.period === period));
const value = (ctx: Ctx, key: string, period: string | null = null) => all(ctx, key, period)[0]?.value;

/** A figure cell that ends at the given right edge, as figures in a column do. */
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];

describe('statements: headings and item letters in columns of their own', () => {
  it('reads a balance sheet whose year line also holds "Particulars" and "Note", with items lettered in their own column', () => {
    const p = page(
      [
        line(752, [91, 'Restated Statement of Assets and Liabilities']),
        line(738, [476, '(₹ in million)']),
        line(724, [318, 'As at March 31,'], [428, 'As at March 31,']),
        line(712, [133, 'Particulars'], [228, 'Note'], fig(380, '2026'), fig(490, '2025')),
        line(696, [99, 'ASSETS']),
        line(684, [80, '1'], [99, 'CURRENT ASSETS']),
        line(672, [80, 'a'], [99, 'Inventories'], [242, '14'], fig(390, '1,250.40'), fig(500, '1,100.10')),
        line(660, [80, 'b'], [99, 'Financial Assets']),
        line(648, [99, 'i. Trade Receivables'], [242, '15'], fig(390, '2,300.00'), fig(500, '2,000.00')),
        line(636, [99, 'ii. Cash and Cash Equivalents'], [242, '16'], fig(390, '410.60'), fig(500, '380.90')),
        line(624, [99, 'Total Current Assets'], fig(390, '3,961.00'), fig(500, '3,481.00')),
      ],
      251,
      'RESTATED FINANCIAL INFORMATION',
    );
    const ctx = offerDocument([p]);
    extractStatementRows(ctx, readStatementTables([p], null), 'Restated Financial Statements', 0.95);
    expect(value(ctx, 'fin.inventories', 'FY2026')).toBe(1_250_400_000);
    expect(value(ctx, 'fin.inventories', 'FY2025')).toBe(1_100_100_000);
    expect(value(ctx, 'fin.tradeReceivables', 'FY2026')).toBe(2_300_000_000);
    expect(value(ctx, 'fin.currentAssets', 'FY2026')).toBe(3_961_000_000);
  });

  it('keeps the column headings of a statement whose first group heading ends in a colon', () => {
    const p = page(
      [
        line(752, [69, 'STATEMENT OF CASH FLOW AS RESTATED']),
        line(740, [500, '(₹ in million)']),
        line(726, [390, 'For the year ended'], [495, 'For the year ended']),
        line(714, [143, 'Particulars'], [400, 'March 31, 2026'], [505, 'March 31, 2025']),
        // a heading inside the table, not the end of a sentence that introduces it
        line(700, [69, 'Cash Flow From Operating Activities:']),
        line(688, [69, 'Net Profit before tax as per Profit And Loss A/c'], fig(475, '3,917.95'), fig(580, '3,284.68')),
        line(676, [84, 'Depreciation and Amortisation Expense'], fig(475, '1,600.01'), fig(580, '1,101.42')),
        line(664, [69, 'Net Cash Flow from/(used in) Operating Activities: (A)'], fig(475, '4,867.90'), fig(580, '3,417.10')),
        line(650, [69, 'Cash Flow from Investing Activities:']),
        line(638, [69, 'Purchase of property, plant & equipment'], fig(475, '(9,117.50)'), fig(580, '(4,427.70)')),
        line(626, [69, 'Net Cash Flow from/(used in) Investing Activities: (B)'], fig(475, '(9,138.80)'), fig(580, '(4,339.40)')),
      ],
      227,
      'RESTATED FINANCIAL INFORMATION',
    );
    const ctx = offerDocument([p]);
    extractStatementRows(ctx, readStatementTables([p], null), 'Restated Financial Statements', 0.95);
    expect(value(ctx, 'fin.cfo', 'FY2026')).toBe(4_867_900_000);
    expect(value(ctx, 'fin.cfo', 'FY2025')).toBe(3_417_100_000);
    expect(value(ctx, 'fin.cfi', 'FY2026')).toBe(-9_138_800_000);
  });

  it('never takes "Total Non - Current liabilities" for the total of current liabilities', () => {
    expect(matchLabel('Total Non - Current liabilities', { any: ['total current liabilities'] })).toBe(0);
    expect(matchLabel('Total Non Current Liabilities', { any: ['total current liabilities'] })).toBe(0);
    expect(matchLabel('Total Non - Current liabilities', { any: ['total non-current liabilities'] })).toBe(1);
    expect(matchLabel('Total Current Liabilities', { any: ['total current liabilities'] })).toBe(1);
    // a balance sheet that breaks over two pages between the two totals
    const head = (y: number) => [line(y, [318, 'As at March 31,'], [428, 'As at March 31,']), line(y - 12, [99, 'Particulars'], fig(380, '2026'), fig(490, '2025'))];
    const first = page(
      [
        line(752, [91, 'Restated Statement of Assets and Liabilities']),
        line(738, [476, '(₹ in million)']),
        ...head(724),
        line(696, [99, 'Non-current liabilities']),
        line(684, [99, 'Borrowings'], fig(390, '1,400.00'), fig(500, '1,250.00')),
        line(672, [99, 'Provisions'], fig(390, '600.00'), fig(500, '550.00')),
        line(660, [99, 'Total Non - Current liabilities'], fig(390, '2,000.00'), fig(500, '1,800.00')),
        line(648, [99, 'Current liabilities']),
        line(636, [99, 'Borrowings'], fig(390, '3,400.00'), fig(500, '2,300.00')),
      ],
      92,
      'SUMMARY FINANCIAL INFORMATION',
    );
    const second = page(
      [
        line(752, [476, '(₹ in million)']),
        ...head(738),
        line(712, [99, 'Other current liabilities'], fig(390, '1,600.00'), fig(500, '1,200.00')),
        line(700, [99, 'Total Current Liabilities'], fig(390, '5,000.00'), fig(500, '3,500.00')),
        line(688, [99, 'Total equity and liabilities'], fig(390, '9,500.00'), fig(500, '7,400.00')),
      ],
      93,
      'SUMMARY FINANCIAL INFORMATION',
    );
    const ctx = offerDocument([first, second]);
    extractStatementRows(ctx, readStatementTables([first, second], null), 'Summary Financial Information');
    expect(value(ctx, 'fin.nonCurrentLiabilities', 'FY2026')).toBe(2_000_000_000);
    expect(value(ctx, 'fin.currentLiabilities', 'FY2026')).toBe(5_000_000_000);
    expect(all(ctx, 'fin.currentLiabilities', 'FY2026').map((c) => c.citation.page)).toEqual([93]);
  });
});

describe('key performance indicators', () => {
  const known = new Set(['FY2026', 'FY2025', 'FY2024', '3M2026-06']);

  it('does not head a column with the dates that end the sentence above the table', () => {
    const kpi = page(
      [
        line(343, [95, 'Details of KPIs as at and for the three months ended June 30, 2026 and the Fiscals ended']),
        line(331, [95, 'March 31, 2026, March 31, 2025 and March 31, 2024:']),
        line(299, [157, 'KPIs'], [255, 'Unit'], [311, 'Three'], [366, 'Fiscal 2026'], [430, 'Fiscal 2025'], [495, 'Fiscal']),
        line(289, [309, 'months'], [497, '2024']),
        line(279, [301, 'ended June']),
        line(268, [307, '30, 2026']),
        line(256, [102, 'EBITDA'], [255, '₹ (in'], fig(350, '310.25'), fig(414, '1,250.75'), fig(478, '980.10'), fig(523, '760.40')),
        line(244, [249, 'million)']),
        line(232, [102, 'EBITDA Margin'], [262, '%'], fig(350, '15.10%'), fig(414, '14.25%'), fig(478, '13.05%'), fig(523, '12.80%')),
      ],
      163,
      'BASIS FOR THE OFFER PRICE',
    );
    const ctx = offerDocument([kpi]);
    extractKpiTable(ctx, [kpi], known);
    expect(value(ctx, 'kpi.ebitda', '3M2026-06')).toBe(310_250_000);
    expect(value(ctx, 'kpi.ebitda', 'FY2026')).toBe(1_250_750_000);
    expect(value(ctx, 'kpi.ebitdaMargin', '3M2026-06')).toBe(15.1);
    expect(ctx.out.map((c) => c.period).filter((p) => !known.has(p!))).toEqual([]);
  });

  it('reads only the columns of periods the financial statements report', () => {
    const kpi = page(
      [
        line(720, [77, 'Key Performance Indicators (KPIs) of our Company']),
        line(700, [77, 'Particulars'], [280, 'Three months ended March 31, 2026'], [460, 'Fiscal 2026'], [530, 'Fiscal 2025']),
        line(680, [77, 'EBITDA Margin (%)'], fig(400, '15.20'), fig(510, '14.10'), fig(580, '13.00')),
      ],
      121,
    );
    const ctx = offerDocument([kpi]);
    extractKpiTable(ctx, [kpi], known);
    expect(value(ctx, 'kpi.ebitdaMargin', 'FY2026')).toBe(14.1);
    expect(ctx.out.some((c) => c.period === '3M2026-03')).toBe(false);
  });

  it('never reads an adjusted measure as the plain one, and takes EBITDA from "Other Financial Information" when the indicators give none', () => {
    const kpi = page(
      [
        line(720, [77, 'Key Performance Indicators (KPIs) of our Company']),
        line(700, [77, 'Particulars'], [330, 'Fiscal 2026'], [430, 'Fiscal 2025'], [530, 'Fiscal 2024']),
        line(680, [77, 'Adjusted EBITDA (₹ million)'], fig(385, '(60.10)'), fig(485, '(150.20)'), fig(585, '(240.30)')),
        line(668, [77, 'Adjusted EBITDA Margin (%)'], fig(385, '(0.60%)'), fig(485, '(1.90%)'), fig(585, '(3.70%)')),
        line(656, [77, 'Revenue from Operations (₹ million)'], fig(385, '9,870.00'), fig(485, '7,920.00'), fig(585, '6,480.00')),
      ],
      202,
      'BASIS FOR OFFER PRICE',
    );
    const ratios = page(
      [
        line(730, [77, 'The accounting ratios required under the SEBI ICDR Regulations are given below:']),
        line(716, [400, '(in ₹ million, unless otherwise specified)']),
        line(700, [77, 'Particulars'], [330, 'Fiscal 2026'], [430, 'Fiscal 2025'], [530, 'Fiscal 2024']),
        line(680, [77, 'Net asset value per share (in ₹) (5)'], fig(385, '5.20'), fig(485, '2.70'), fig(585, '5.10')),
        line(668, [77, 'EBITDA (6)'], fig(385, '(310.20)'), fig(485, '(205.40)'), fig(585, '(1,320.60)')),
        line(656, [77, 'EBITDA (excluding other income) (7)'], fig(385, '(630.10)'), fig(485, '(615.30)'), fig(585, '(1,610.90)')),
        line(644, [77, 'Adjusted EBITDA (8)'], fig(385, '(60.10)'), fig(485, '(150.20)'), fig(585, '(240.30)')),
        line(632, [77, 'EBITDA Margin % (M)= (E)/(L)'], fig(385, '(2.40%)'), fig(485, '(2.10%)'), fig(585, '(16.00%)')),
        line(620, [77, 'Adjusted EBITDA Margin % (O) = (J)/(K)'], fig(385, '(0.60%)'), fig(485, '(1.90%)'), fig(585, '(3.70%)')),
      ],
      438,
      'OTHER FINANCIAL INFORMATION',
    );
    const ctx = offerDocument([kpi, ratios]);
    extractKpiTable(ctx, [kpi], known);
    expect(all(ctx, 'kpi.ebitda')).toEqual([]);
    expect(all(ctx, 'kpi.ebitdaMargin')).toEqual([]);
    expect(value(ctx, 'fin.revenue', 'FY2026')).toBe(9_870_000_000);
    expect(ctx.notes.join(' ')).toMatch(/prints "Adjusted EBITDA", a measure of its own/);
    extractPlainEbitda(ctx, [ratios], known);
    expect(value(ctx, 'kpi.ebitda', 'FY2026')).toBe(-310_200_000);
    expect(value(ctx, 'kpi.ebitda', 'FY2024')).toBe(-1_320_600_000);
    expect(value(ctx, 'kpi.ebitdaMargin', 'FY2026')).toBe(-2.4);
    expect(all(ctx, 'kpi.ebitda', 'FY2026')[0].citation.page).toBe(438);
    // an indicator the company's own table gives is kept: the fallback adds nothing for that period
    const own = offerDocument([kpi, ratios]);
    own.out.push({ ...all(ctx, 'kpi.ebitda', 'FY2026')[0], value: 1, citation: { ...all(ctx, 'kpi.ebitda', 'FY2026')[0].citation, page: 202 } });
    extractPlainEbitda(own, [ratios], known);
    expect(all(own, 'kpi.ebitda', 'FY2026').map((c) => c.value)).toEqual([1]);
    expect(value(own, 'kpi.ebitda', 'FY2025')).toBe(-205_400_000);
  });
});

describe('basis for the offer price', () => {
  it('finds the chapter titled "Basis for the Offer Price", its sub-headings numbered in Roman capitals, and a loss printed as "(41.20%)"', () => {
    const basis = page(
      [
        line(752, [220, 'BASIS FOR THE OFFER PRICE']),
        line(730, [60, 'I. Basic and Diluted Earnings per Share (“EPS”)']),
        line(714, [60, 'Fiscal'], [300, 'Basic EPS (₹)'], [400, 'Diluted EPS (₹)'], [500, 'Weight']),
        line(700, [60, 'March 31, 2026'], [300, '(2.40)'], [400, '(2.40)'], [500, '3']),
        line(688, [60, 'March 31, 2025'], [300, '(1.80)'], [400, '(1.80)'], [500, '2']),
        line(676, [60, 'March 31, 2024'], [300, '(3.60)'], [400, '(3.60)'], [500, '1']),
        line(664, [60, 'Weighted Average'], [300, '(2.40)'], [400, '(2.40)']),
        line(640, [60, 'II. Price/Earning (“P/E”) ratio in relation to the Price Band']),
        line(620, [60, 'III. Return on Net Worth (“RoNW”)']),
        line(604, [60, 'Fiscal'], [300, 'RoNW (%)'], [500, 'Weight']),
        line(590, [60, 'March 31, 2026'], [300, '(41.20%)'], [500, '3']),
        line(578, [60, 'March 31, 2025'], [300, '(55.10%)'], [500, '2']),
        line(566, [60, 'March 31, 2024'], [300, '(30.40%)'], [500, '1']),
        line(554, [60, 'Weighted Average'], [300, '(44.03%)']),
      ],
      200,
      'BASIS FOR THE OFFER PRICE',
    );
    const ctx = offerDocument([basis]);
    extractRhp(ctx);
    expect(value(ctx, 'val.epsWeightedBasic')).toBe(-2.4);
    expect(value(ctx, 'val.epsWeightedDiluted')).toBe(-2.4);
    expect(value(ctx, 'val.ronw', 'FY2026')).toBe(-41.2);
    expect(value(ctx, 'val.ronwWeighted')).toBe(-44.03);
  });
});

describe('the offer and the capital before it', () => {
  it('reads the offer for sale after two footnote marks, and the capital under a heading that does not say "before the offer"', () => {
    const ctx = offerDocument([
      page(
        [
          line(752, [270, 'THE OFFER']),
          line(730, [60, 'Offer of Equity Shares(1)'], [300, 'Up to [●] Equity Shares of face value of ₹2 each aggregating up to ₹[●] million']),
          line(714, [60, 'of which:']),
          line(700, [60, 'Fresh Issue(1)'], [300, 'Up to [●] Equity Shares of face value of ₹2 each aggregating up to ₹2,500.00 million']),
          line(686, [60, 'Offer for Sale(2)(4)'], [300, 'Up to 6,250,000 Equity Shares of face value of ₹2 each aggregating up to ₹[●] million']),
        ],
        60,
        'THE OFFER',
      ),
      page(
        [
          line(752, [240, 'CAPITAL STRUCTURE']),
          line(730, [60, 'A'], [90, 'AUTHORISED SHARE CAPITAL']),
          line(718, [90, '120,000,000 Equity Shares of face value of ₹2 each'], [520, '240.00']),
          line(700, [60, 'B'], [90, 'ISSUED, SUBSCRIBED AND PAID-UP SHARE CAPITAL']),
          line(688, [90, '84,500,000 Equity Shares of face value of ₹2 each'], [520, '169.00']),
          line(670, [60, 'D'], [90, 'ISSUED, SUBSCRIBED AND PAID-UP CAPITAL AFTER THE OFFER']),
          line(658, [90, '[●] Equity Shares of face value of ₹2 each'], [520, '[●]']),
        ],
        80,
        'CAPITAL STRUCTURE',
      ),
    ]);
    extractRhp(ctx);
    expect(value(ctx, 'issue.ofsShares')).toBe(6_250_000);
    const pre = all(ctx, 'cap.preIssueShares');
    expect(pre.map((c) => c.value)).toEqual([84_500_000]);
    expect(pre[0].notes?.join(' ')).toMatch(/does not say "before the offer"/);
  });
});

describe('cover page: lead managers', () => {
  const cover = (...extra: Line[]) =>
    page(
      [
        line(700, [200, 'BOOK RUNNING LEAD MANAGERS']),
        line(690, [190, 'CONTACT']),
        line(684, [60, 'NAME AND LOGO OF THE BRLM'], [330, 'E-MAIL AND TELEPHONE']),
        line(678, [190, 'PERSON']),
        line(664, [60, 'Alpha Capital Limited'], [190, 'Asha Rao'], [330, 'E-mail: ipo@alpha.example Tel: +91 00 0000 0001']),
        // the gap between the two columns is narrow here: the name and the contact came out as one cell
        line(650, [60, 'Beta Securities Limited Dev Mehta'], [330, 'E-mail: ipo@beta.example Tel: +91 00 0000 0002']),
        line(636, [60, 'Gamma Advisors Limited'], [190, 'Kiran Shah'], [330, 'E-mail: ipo@gamma.example Tel: +91 00 0000 0003']),
        line(620, [200, 'REGISTRAR TO THE OFFER']),
        line(608, [60, 'NAME OF THE REGISTRAR'], [190, 'CONTACT PERSON'], [330, 'E-MAIL AND TELEPHONE']),
        line(594, [60, 'Delta Registry Private Limited'], [250, 'Meera Iyer'], [330, 'E-mail: ipo@delta.example Tel: +91 00 0000 0004']),
        line(578, [200, 'BID/OFFER PERIOD']),
        ...extra,
      ],
      1,
    );
  const definitions = (list: string) => page([line(700, [60, 'BRLMs or Book Running Lead Managers'], [260, `The book running lead managers to the Offer, namely, ${list}.`])], 8, 'DEFINITIONS AND ABBREVIATIONS');

  it('reads the names under a "BRLM" heading, and a name whose cell runs into the contact column', () => {
    const ctx = offerDocument([cover(), definitions('Alpha Capital, Beta Securities and Gamma Advisors')]);
    extractRhp(ctx);
    const c = all(ctx, 'issue.brlms')[0];
    expect(c.value).toEqual(['Alpha Capital Limited', 'Beta Securities Limited', 'Gamma Advisors Limited']);
    expect(c.confidence).toBe(0.94);
    expect(c.notes).toBeUndefined();
    expect(value(ctx, 'issue.registrar')).toBe('Delta Registry Private Limited');
  });

  it('flags the list when the definitions name another number of lead managers', () => {
    const ctx = offerDocument([cover(), definitions('Alpha Capital, Beta Securities, Gamma Advisors and Epsilon Markets')]);
    extractRhp(ctx);
    const c = all(ctx, 'issue.brlms')[0];
    expect(c.confidence).toBe(0.6);
    expect(c.notes?.join(' ')).toMatch(/The definitions name 4 book running lead managers; 3 read from the cover table/);
  });
});

describe('cover page: selling shareholders', () => {
  const head = [
    line(700, [160, 'DETAILS OF THE OFFER FOR SALE BY THE SELLING SHAREHOLDERS']),
    line(688, [40, 'NAME OF THE SELLING SHAREHOLDER'], [220, 'TYPE'], [300, 'NUMBER OF EQUITY SHARES OFFERED'], [500, 'COST PER SHARE (IN ₹)']),
  ];
  const seller = (y: number, name: string, type: string, shares: string, cost: string) => [
    line(y, [40, name], [150, type], [300, `Up to ${shares} Equity Shares of face value`], [540, cost]),
    line(y - 10, [300, 'of ₹2 each aggregating to ₹[●] million']),
  ];
  const first = page(
    [
      ...head,
      ...seller(672, 'Northlight Fund I LLP', 'Investor Selling Shareholder', '400,000', '9.10'),
      // the mark of the next name, raised above its line
      line(650, [56, '*']),
      ...seller(647, 'KV3', 'Investor Selling Shareholder', '250,000', '38.10'),
      ...seller(625, 'Harbour Partners LLP', 'Investor Selling Shareholder', '100,000', '6.70'),
    ],
    1,
  );
  const second = page(
    [
      ...seller(760, 'Meera Family Trust', 'Other Selling Shareholder', '50,000', 'Nil'),
      line(738, [40, '*']),
      line(735, [44, 'KV3 is a sub-fund of Kestrel Ventures III, acting through its trustee.']),
      line(715, [200, 'RISKS IN RELATION TO THE FIRST OFFER']),
    ],
    2,
  );

  it('reads past a footnote mark raised above a name, and on to the rows at the top of the next page', () => {
    const t = readCoverSellers([first, second])!;
    expect(t.rows.map((r) => [r.name, r.category, r.shares, r.cost])).toEqual([
      ['Northlight Fund I LLP', 'Investor', 400000, '9.10'],
      ['KV3', 'Investor', 250000, '38.10'],
      ['Harbour Partners LLP', 'Investor', 100000, '6.70'],
      ['Meera Family Trust', 'Other', 50000, 'Nil'],
    ]);
    expect(t.continuedOn).toBe(2);
    expect(t.page.pageNo).toBe(1);
    expect(t.lines.every((l) => first.lines.includes(l))).toBe(true);
  });

  it('cuts a name that runs into the type column back into the name and the type', () => {
    const p = page(
      [
        line(700, [100, 'DETAILS OF THE SELLING SHAREHOLDERS, OFFER FOR SALE AND WEIGHTED AVERAGE COST OF ACQUISITION']),
        line(688, [30, 'NAME OF THE SELLING SHAREHOLDERS'], [200, 'TYPE'], [235, 'NUMBER OF EQUITY SHARES OFFERED / AMOUNT'], [445, 'WEIGHTED AVERAGE COST (IN ₹)']),
        // the name ends where the type starts, and the two came out as one cell
        line(672, [10, 'Northlight Systems Private Promoter'], [195, 'Selling Up to [●] Equity Shares of face value of ₹ 5 each'], [506, '6.40']),
        line(661, [10, 'Limited'], [128, 'Shareholder'], [227, 'aggregating up to ₹900.00 million']),
        line(649, [10, 'Asha Rao'], [128, 'Promoter'], [195, 'Selling Up to [●] Equity Shares of face value of ₹ 5 each'], [506, '2.90']),
        line(638, [128, 'Shareholder'], [227, 'aggregating up to ₹500.00 million']),
        line(626, [10, 'Meera Iyer and Sons Promoter'], [197, 'Group Up to [●] Equity Shares of face value of ₹ 5 each'], [506, '5.00']),
        line(615, [10, 'HUF'], [40, '(through'], [85, 'its'], [104, 'karta Selling Shareholder'], [235, 'aggregating up to ₹100.00 million']),
        line(604, [10, 'Asha Rao)']),
        line(585, [195, 'RISKS IN RELATION TO THE FIRST OFFER']),
      ],
      1,
    );
    const t = readCoverSellers([p])!;
    expect(t.rows.map((r) => [r.name, r.category, r.shares, r.amount, r.cost])).toEqual([
      ['Northlight Systems Private Limited', 'Promoter', null, '₹900.00 million', '6.40'],
      ['Asha Rao', 'Promoter', null, '₹500.00 million', '2.90'],
      ['Meera Iyer and Sons HUF (through its karta Asha Rao)', 'Promoter group', null, '₹100.00 million', '5.00'],
    ]);
    expect(t.doubts).toEqual([]);
  });

  it('takes no total from a table that does not add up to the offer for sale the cover states', () => {
    const sentence = line(730, [40, 'INITIAL PUBLIC OFFERING OF UP TO [●] EQUITY SHARES COMPRISING A FRESH ISSUE OF UP TO [●] EQUITY SHARES AND AN OFFER FOR SALE OF UP TO 800,000 EQUITY SHARES.']);
    const whole = offerDocument([page([sentence, ...first.lines], 1), second]);
    extractRhp(whole);
    expect(all(whole, 'issue.ofsShares').filter((c) => c.method === 'derived-in-source').map((c) => c.value)).toEqual([800_000]);
    // the same cover without the rows on the next page: three rows, 750,000 shares
    const cut = offerDocument([page([sentence, ...first.lines], 1), page([line(760, [200, 'RISKS IN RELATION TO THE FIRST OFFER'])], 2)]);
    extractRhp(cut);
    expect(all(cut, 'issue.ofsShares').filter((c) => c.method === 'derived-in-source')).toEqual([]);
    expect(all(cut, 'cap.promoterOfsShares')).toEqual([]);
    expect(cut.notes.join(' ')).toMatch(/the 3 rows read add up to 7,50,000 shares against an offer for sale of up to 8,00,000 shares/);
  });
});

describe('price band advertisement: offer table', () => {
  const ad = () =>
    offerDocument(
      [
        page([
          line(740, [40, 'INITIAL PUBLIC OFFERING OF UP TO [●] EQUITY SHARES COMPRISING A FRESH ISSUE OF UP TO [●] EQUITY SHARES AGGREGATING UP TO ₹3,000.00 MILLION AND AN OFFER FOR SALE OF UP TO 5,000,000 EQUITY SHARES.']),
          line(724, [40, 'PRICE BAND: ₹95 TO ₹100 PER EQUITY SHARE OF FACE VALUE OF ₹2 EACH.']),
          line(712, [40, 'At Floor Price of ₹95.00 per Equity Share (₹ in million) At Cap Price of ₹100.00 per Equity Share (₹ in million)']),
          line(700, [40, 'Fresh Issue 31,263,157 2,970.00 29,700,000 2,970.00']),
          line(688, [40, 'Employee Reservation* 352,941 30.00 333,333 30.00']),
          line(676, [40, 'Offer for Sale 4,945,000 469.78 4,948,000 494.80']),
          line(664, [40, 'Total Offer Size 36,561,098 3,469.78 34,981,333 3,494.80']),
          line(652, [40, 'Post Offer Market Cap 236,561,098 22,473.30 234,981,333 23,498.13']),
        ]),
      ],
      'PRICE_BAND_AD',
    );

  it('reads the market capitalisation from a row labelled "Post Offer Market Cap"', () => {
    const ctx = ad();
    extractPriceBandAd(ctx);
    expect(value(ctx, 'val.mcapAtFloor')).toBe(22_473_300_000);
    expect(value(ctx, 'val.mcapAtCap')).toBe(23_498_130_000);
    expect(value(ctx, 'cap.postIssueShares')).toBe(234_981_333);
    expect(all(ctx, 'cap.postIssueShares')[0].atFloor).toBe(236_561_098);
  });

  it('takes the offer for sale from the sentence when its row changes with the price, and reads the employee reservation row', () => {
    const ctx = ad();
    extractPriceBandAd(ctx);
    const ofs = all(ctx, 'issue.ofsShares');
    expect(ofs.map((c) => c.value)).toEqual([5_000_000]);
    expect(ofs[0].notes?.join(' ')).toMatch(/a count that changes with the price is stated net of another portion of the offer/);
    expect(value(ctx, 'issue.employeeReservationShares')).toBe(333_333);
    expect(all(ctx, 'issue.employeeReservationShares')[0].atFloor).toBe(352_941);
    expect(value(ctx, 'issue.freshIssueShares')).toBe(29_700_000);
    expect(all(ctx, 'issue.freshIssueShares')[0].atFloor).toBe(31_263_157);
  });
});

describe('offer arithmetic at the floor price', () => {
  let n = 0;
  const cand = (key: string, value: number, extra: Partial<Candidate> = {}): Candidate =>
    ({ id: `d/${key}/${n++}`, fieldKey: key, value, unit: 'INR', rawText: String(value), citation: { docId: `d${n}`, fileName: 'ad.pdf', page: 1, excerpt: '' }, confidence: 0.8, method: 'ocr', hierarchyRank: 1, ...extra }) as Candidate;
  const rec = (key: string, value: FieldValue, ...cands: Candidate[]): FieldRecord =>
    ({ id: key, fieldKey: key, label: key, period: null, value, unit: 'INR', status: 'single-source', validation: { status: 'pass', messages: [] }, confidence: 0.8, primary: cands[0], candidates: cands, setAside: [], notes: [] }) as unknown as FieldRecord;
  const one = (key: string, value: number, extra: Partial<Candidate> = {}) => rec(key, value, cand(key, value, extra));
  const periods = { annual: [], stub: [], latestAnnual: null };
  const check = (fields: Record<string, FieldRecord>, id: string) => runCrossChecks(fields, periods).find((x) => x.id === id)!;

  it('checks the market capitalisation and the offer size at the floor price with the share counts at that price', () => {
    const fields = {
      'val.mcapAtFloor': one('val.mcapAtFloor', 22_473_300_000, { precision: 10_000 }),
      'cap.postIssueShares': one('cap.postIssueShares', 234_981_333, { atFloor: 236_561_098 }),
      'issue.priceBandLow': one('issue.priceBandLow', 95),
      // 36,561,098 x 95 - 352,941 x 10 = 3,469,774,900
      'issue.sizeAtFloor': one('issue.sizeAtFloor', 3_469_770_000, { precision: 10_000 }),
      'issue.totalOfferShares': one('issue.totalOfferShares', 34_981_333, { atFloor: 36_561_098 }),
      'issue.employeeReservationShares': one('issue.employeeReservationShares', 333_333, { atFloor: 352_941 }),
      'issue.employeeDiscount': one('issue.employeeDiscount', 10),
    };
    expect(check(fields, 'mcap-at-floor').status).toBe('pass');
    expect(check(fields, 'size-at-floor').status).toBe('pass');
  });

  it('takes the floor figure most readings give, so one misread digit in one newspaper does not fail the check', () => {
    const shares = (atFloor: number) => cand('cap.postIssueShares', 234_981_333, { atFloor });
    const fields = {
      'val.mcapAtFloor': one('val.mcapAtFloor', 22_473_300_000, { precision: 10_000 }),
      // the reading shown first has a digit misread in its floor figure; the other two agree
      'cap.postIssueShares': rec('cap.postIssueShares', 234_981_333, shares(236_561_008), shares(236_561_098), shares(236_561_098)),
      'issue.priceBandLow': one('issue.priceBandLow', 95),
    };
    expect(check(fields, 'mcap-at-floor').status).toBe('pass');
  });

  it('does not hold the parts to the total where the table shows the employee reservation on a row of its own', () => {
    const fields = (total: number) => ({
      'issue.totalOfferShares': one('issue.totalOfferShares', total),
      'issue.freshIssueShares': one('issue.freshIssueShares', 29_700_000),
      'issue.ofsShares': one('issue.ofsShares', 5_000_000),
      'issue.employeeReservationShares': one('issue.employeeReservationShares', 333_333),
    });
    // the parts fall short of the total by 281,333 shares, within the reservation of 333,333
    const within = fields(34_981_333);
    const r = check(within, 'offer-split');
    expect(r.status).toBe('skipped');
    expect(r.detail).toMatch(/within the employee reservation of 3,33,333 shares/);
    expect(within['issue.ofsShares'].validation.status).toBe('pass');
    // a shortfall larger than the reservation is a failed check, as before
    const beyond = fields(35_500_000);
    expect(check(beyond, 'offer-split').status).toBe('fail');
    expect(beyond['issue.ofsShares'].validation.status).toBe('fail');
  });
});

describe('credit rating', () => {
  const ratingOf = (...lines: Line[]) => {
    const ctx = offerDocument([page(lines, 57, 'RISK FACTORS')]);
    extractRhp(ctx);
    return ctx;
  };

  it('prefers the rating stated with the latest date over a table of earlier years, and flags a page that prints several grades', () => {
    const ctx = ratingOf(
      line(712, [60, 'While our Company has not obtained any credit ratings, our Subsidiary has received the following credit ratings on its debt:']),
      line(696, [60, 'Particulars'], [200, 'Fiscal 2026'], [300, 'Fiscal 2025'], [400, 'Fiscal 2024']),
      line(684, [60, 'ICRA'], [200, 'BBB+ (Stable)'], [300, 'BBB (Stable)'], [400, 'BBB- (Stable)']),
      line(664, [60, 'Further, in October 2026, our Subsidiary received a credit rating of A- (Stable) from ICRA for its long-term bank facilities.']),
    );
    const c = all(ctx, 'rating.longTerm')[0];
    expect(c.value).toBe('A-');
    expect(c.confidence).toBe(0.6);
    expect(c.notes?.[0]).toMatch(/The page prints 4 long-term grades \(BBB\+, BBB, BBB-, A-\).*the one stated with the latest date \(October 2026\)/);
    expect(c.notes?.[1]).toMatch(/the Company itself has not obtained a credit rating/);
    expect(value(ctx, 'rating.outlook')).toBe('Stable');
    expect(all(ctx, 'rating.agency')[0].confidence).toBe(0.6);
  });

  it('takes the column headed by the date of the offer document as the current rating in a table of ratings by date', () => {
    const table = (firstHeading: string, under: string) =>
      ratingOf(
        line(712, [60, "Our Company's credit ratings as of the dates indicated are provided below:"]),
        line(696, [60, 'Particulars'], [150, firstHeading], [300, 'As of March 31,'], [420, 'As of March 31,']),
        line(684, [165, under], [330, '2026'], [450, '2025']),
        line(672, [60, 'Long term rating'], [160, 'ICRA AA-/Stable'], [305, 'ICRA A+/Stable'], [425, 'ICRA A/Positive']),
        line(660, [60, 'Short term rating'], [175, 'ICRA A1+'], [320, 'ICRA A1+'], [440, 'ICRA A1']),
      );
    const ctx = table('As of the date of this Red', 'Herring Prospectus');
    const c = all(ctx, 'rating.longTerm')[0];
    expect(c.value).toBe('AA-');
    expect(c.confidence).toBe(0.85);
    expect(c.notes?.[0]).toMatch(/several dates \(AA-, A\+, A\).*column headed by the date of the offer document/);
    expect(value(ctx, 'rating.outlook')).toBe('Stable');
    expect(all(ctx, 'rating.agency')[0].confidence).toBe(0.8);
    expect(value(ctx, 'rating.shortTerm')).toBe('A1+');
    // a table of earlier dates only leaves open which rating is current
    const earlier = all(table('As of September 30,', '2026'), 'rating.longTerm')[0];
    expect(earlier.value).toBe('AA-');
    expect(earlier.confidence).toBe(0.6);
    expect(earlier.notes?.[0]).toMatch(/The page prints 3 long-term grades/);
  });

  it('leaves a page with one grade as it was', () => {
    const ctx = ratingOf(line(700, [60, 'Our Company has been assigned CRISIL A-/Stable for its long-term bank facilities on September 29, 2026.']));
    const c = all(ctx, 'rating.longTerm')[0];
    expect(c.value).toBe('A-');
    expect(c.confidence).toBe(0.85);
    expect(c.notes).toBeUndefined();
  });
});

describe('scanned pages with a text layer made by the scanner', () => {
  const OPS = { save: 1, restore: 2, transform: 3, setTextRenderingMode: 4, showText: 5, showSpacedText: 6, nextLineShowText: 7, nextLineSetSpacingShowText: 8, paintImageXObject: 9, paintInlineImageXObject: 10, paintImageXObjectRepeat: 11 };
  const glyphs = (n: number) => [Array.from({ length: n }, (_, i) => (i % 6 === 5 ? { unicode: ' ' } : { unicode: 'x' }))];
  const AREA = 612 * 792;
  const kind = (ops: [number, unknown][]) => textLayerKind(ops.map((o) => o[0]), ops.map((o) => o[1]), OPS, AREA);
  const fullPageImage: [number, unknown][] = [[OPS.save, null], [OPS.transform, [612, 0, 0, 792, 0, 0]], [OPS.paintImageXObject, ['img1', 2550, 3300]], [OPS.restore, null]];

  it('knows a page that is one image with all its text drawn invisibly', () => {
    const k = kind([...fullPageImage, [OPS.setTextRenderingMode, [3]], [OPS.showText, glyphs(36)], [OPS.showSpacedText, glyphs(30)]]);
    expect(k).toEqual({ image: 1, hidden: 55, visible: 0, scan: true });
    // a stamp or page number added on top may be visible
    const stamped = kind([...fullPageImage, [OPS.setTextRenderingMode, [3]], [OPS.showText, glyphs(600)], [OPS.setTextRenderingMode, [0]], [OPS.showText, glyphs(12)]]);
    expect(stamped.scan).toBe(true);
  });

  it('leaves alone a page whose text is drawn to be read, whatever images it carries', () => {
    // a page printed from a word processor over a full-page background
    expect(kind([...fullPageImage, [OPS.showText, glyphs(600)]]).scan).toBe(false);
    // a logo and invisible text (searchable watermark) on a page of ordinary text
    const logo: [number, unknown][] = [[OPS.save, null], [OPS.transform, [120, 0, 0, 40, 60, 700]], [OPS.paintImageXObject, ['logo', 300, 100]], [OPS.restore, null]];
    expect(kind([...logo, [OPS.setTextRenderingMode, [3]], [OPS.showText, glyphs(60)]]).scan).toBe(false);
    // the rendering mode belongs to the graphics state: it is put back with it
    const restored = kind([...fullPageImage, [OPS.save, null], [OPS.setTextRenderingMode, [3]], [OPS.showText, glyphs(30)], [OPS.restore, null], [OPS.showText, glyphs(300)]]);
    expect(restored.hidden).toBe(25);
    expect(restored.visible).toBe(250);
    expect(restored.scan).toBe(false);
  });
});

describe('cover page: a company with no identifiable promoter', () => {
  const coverWith = (...lines: Line[]) => {
    const ctx = offerDocument([page([line(760, [200, 'NORTHLIGHT SYSTEMS LIMITED']), ...lines, line(640, [200, 'DETAILS OF THE OFFER TO THE PUBLIC'])], 1)]);
    extractRhp(ctx);
    return ctx;
  };

  it('reads nil promoter holding, and no business group, from the statement that stands in place of the promoters', () => {
    for (const statement of ['OUR COMPANY DOES NOT HAVE AN IDENTIFIABLE PROMOTER.', 'OUR COMPANY IS A PROFESSIONALLY MANAGED COMPANY AND DOES NOT HAVE AN IDENTIFIABLE PROMOTER']) {
      const ctx = coverWith(line(700, [60, statement]));
      expect(all(ctx, 'cap.promoterPreShares').map((c) => c.value)).toEqual([0]);
      expect(all(ctx, 'cap.promoterPrePct').map((c) => c.value)).toEqual([0]);
      expect(all(ctx, 'cap.promoterPreShares')[0].notes?.[0]).toMatch(/does not have an identifiable promoter/);
      expect(all(ctx, 'cap.promoterPreShares')[0].citation.page).toBe(1);
      expect(value(ctx, 'issuer.group')).toBe('No business group (the Company has no identifiable promoter)');
      expect(all(ctx, 'issuer.promoters')).toEqual([]);
      // the promoters are not a gap to chase: the document says there are none
      expect(ctx.fieldNotes).toEqual([{ keys: ['issuer.promoters'], text: 'The cover states that the Company does not have an identifiable promoter (page 1).', absent: true }]);
    }
  });

  it('takes no such reading from a cover that names its promoters, in either wording', () => {
    for (const named of ['OUR PROMOTERS: ASHA RAO AND DEV MEHTA', 'THE PROMOTERS OF OUR COMPANY ARE ASHA RAO AND DEV MEHTA']) {
      const ctx = coverWith(line(700, [60, named]));
      expect(value(ctx, 'issuer.promoters')).toEqual(['Asha Rao', 'Dev Mehta']);
      expect(all(ctx, 'cap.promoterPreShares')).toEqual([]);
      expect(all(ctx, 'cap.promoterPrePct')).toEqual([]);
      expect(String(value(ctx, 'issuer.group'))).toMatch(/individual promoters/);
      expect(ctx.fieldNotes ?? []).toEqual([]);
    }
  });
});

describe('what a document says is not there', () => {
  // a loss-making company, run by its managers, with no listed company to compare it with
  const documentOf = () => {
    const ctx = offerDocument([
      page([line(760, [200, 'NORTHLIGHT SYSTEMS LIMITED']), line(700, [60, 'OUR COMPANY DOES NOT HAVE AN IDENTIFIABLE PROMOTER.']), line(640, [200, 'DETAILS OF THE OFFER TO THE PUBLIC'])], 1),
      page(
        [
          line(752, [230, 'BASIS FOR OFFER PRICE']),
          line(730, [60, 'A. Basic and Diluted Earnings per equity share:']),
          line(714, [60, 'Fiscal/Period ended'], [300, 'Basic EPS (in ₹)'], [400, 'Diluted EPS (in ₹)'], [500, 'Weight']),
          line(700, [60, 'March 31, 2026'], [300, '(2.40)'], [400, '(2.40)'], [500, '3']),
          line(688, [60, 'March 31, 2025'], [300, '(1.80)'], [400, '(1.80)'], [500, '2']),
          line(676, [60, 'March 31, 2024'], [300, '(3.60)'], [400, '(3.60)'], [500, '1']),
          line(664, [60, 'Weighted Average'], [300, '(2.40)'], [400, '(2.40)']),
          line(640, [60, 'B. Price/Earning (“P/E”) ratio in relation to Price Band of ₹[●] to ₹[●] per Equity Share:']),
          line(620, [60, 'C. Industry Peer Group P/E ratio:']),
          line(608, [60, 'There are no listed companies globally and/or in India that engage in a business similar to that of our Company. Accordingly, it is not']),
          line(596, [60, 'possible to provide an industry comparison in relation to our Company.']),
        ],
        200,
        'BASIS FOR OFFER PRICE',
      ),
    ]);
    extractRhp(ctx);
    return ctx;
  };
  let n = 0;
  const stated = (ctx: Ctx, fieldKey: string, value: number, period: string | null = null): Candidate =>
    ({ id: `rhp/${fieldKey}/x${n++}`, fieldKey, period, value, unit: 'INR', rawText: String(value), citation: { docId: ctx.doc.docId, fileName: ctx.doc.fileName, page: 300, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: 1 }) as Candidate;
  const caseOf = (ctx: Ctx, extra: Candidate[]): CaseData => ({
    caseId: 'made-up',
    title: 'Made-up case',
    createdAt: '2026-10-14T10:00:00+05:30',
    createdBy: 'u',
    docs: [ctx.doc],
    candidates: [...ctx.out, ...extra],
    docNotes: {},
    fieldNotes: { [ctx.doc.docId]: ctx.fieldNotes ?? [] },
    baseParams: DEFAULT_PARAMS,
    events: [],
  });

  it('notes the statement that there are no listed peers, and takes none where the chapter compares the company with peers', () => {
    const ctx = documentOf();
    expect(ctx.fieldNotes).toContainEqual({
      keys: ['val.peers', 'val.peerPeAvg', 'val.peerPeHigh', 'val.peerPeLow'],
      text: "The offer document states that there are no listed companies in a business similar to the Company's, and gives no industry comparison (page 200).",
      absent: true,
    });
    const compared = offerDocument([
      page(
        [
          line(752, [230, 'BASIS FOR OFFER PRICE']),
          line(700, [60, 'C. Industry Peer Group P/E ratio:']),
          line(688, [60, 'Based on the peer group information given below, the highest P/E ratio is 61.20, the lowest P/E ratio is 24.50 and the average P/E ratio is 42.85.']),
          line(660, [60, 'There are no listed companies in India whose business is identical to that of our Company; the peers below are the closest in size.']),
        ],
        200,
        'BASIS FOR OFFER PRICE',
      ),
    ]);
    extractRhp(compared);
    expect(value(compared, 'val.peerPeAvg')).toBe(42.85);
    expect((compared.fieldNotes ?? []).filter((x) => x.absent)).toEqual([]);
  });

  it('shows such fields as not applicable with the statement as the reason, not as gaps', () => {
    const ctx = documentOf();
    // a reporting year counts once five of its statement figures are read
    const figures: [string, number][] = [['fin.revenue', 9_870_000_000], ['fin.pat', -310_000_000], ['fin.totalAssets', 6_400_000_000], ['fin.totalEquity', 2_100_000_000], ['fin.epsBasic', -2.4], ['fin.epsDiluted', -2.4]];
    const year = figures.map(([key, v]) => stated(ctx, key, v, 'FY2026'));
    const r = runCase(caseOf(ctx, [stated(ctx, 'issue.priceBandHigh', 100), stated(ctx, 'issue.priceBandLow', 95), ...year]));
    for (const id of ['val.peers', 'val.peerPeAvg', 'val.peerPeHigh', 'val.peerPeLow']) {
      expect(r.fields[id].status).toBe('not-applicable');
      expect(r.fields[id].applicability).toMatch(/states that there are no listed companies in a business similar/);
    }
    expect(r.fields['issuer.promoters'].status).toBe('not-applicable');
    expect(r.fields['issuer.promoters'].applicability).toBe('The cover states that the Company does not have an identifiable promoter (page 1).');
    expect(r.exceptions.filter((e) => /^missing:(?:val\.peer|issuer\.promoters)/.test(e.id))).toEqual([]);
    const valuation = r.note.sections.find((x) => x.id === 'valuation')!;
    expect(valuation.missing.filter((m) => /no listed companies/.test(m))).toEqual([
      "Peer group P/E - average, Peer group P/E - highest, Peer group P/E - lowest: not applicable. The offer document states that there are no listed companies in a business similar to the Company's, and gives no industry comparison (page 200).",
    ]);

    // a P/E on a loss per share is not a gap in the sources either: nothing to find, nothing to work out
    expect(r.metrics.peAtCap.status).toBe('negative-denominator');
    const pe = valuation.missing.filter((m) => /^P\/E at cap/.test(m));
    expect(pe).toHaveLength(1);
    expect(pe[0]).toMatch(/not stated in the sources, and not worked out: .*is negative.*not meaningful/);
    expect(pe[0]).not.toMatch(/\(critical\)/);
    const gap = r.exceptions.find((e) => e.id === 'missing:val.peAtCap')!;
    expect(gap.severity).toBe('low');
    expect(gap.detail).toMatch(/not worked out \(Cap price \/ Diluted EPS \(FY2026\)\): .*is negative/);
  });

  it('keeps a value that another reading gives, whatever the statement says', () => {
    const ctx = documentOf();
    const r = runCase(caseOf(ctx, [stated(ctx, 'val.peerPeAvg', 42.85)]));
    expect(r.fields['val.peerPeAvg'].status).toBe('single-source');
    expect(r.fields['val.peerPeAvg'].value).toBe(42.85);
    expect(r.fields['val.peerPeHigh'].status).toBe('not-applicable');
    // and the statement of a document set aside by the reviewer counts for nothing
    const setAside = runCase({ ...caseOf(ctx, []), fieldNotes: {} });
    expect(setAside.fields['val.peerPeAvg'].status).toBe('missing');
  });
});

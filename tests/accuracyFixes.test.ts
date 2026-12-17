// Synthetic unit tests for the general extraction, table-structure, period-parsing,
// anchor double-lock, and calculation fixes. All issuer names, dates, and numbers are made up.

import { describe, expect, it } from 'vitest';
import { periodFromHeader } from '../src/engine/catalog/periods';
import { computeMetrics } from '../src/engine/calc/metrics';
import { extractAnchor, parseAnchorRows } from '../src/engine/extract/anchor';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { extractRhp } from '../src/engine/extract/rhp';
import { extractKpiTable, extractStatementRows, readStatementTables } from '../src/engine/extract/statements';
import { findSections, parseToc } from '../src/engine/pdf/sections';
import { readTables } from '../src/engine/pdf/tables';
import { runCrossChecks } from '../src/engine/resolve/crossChecks';
import type { CaseParameters, FieldRecord, Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';
import type { ExtractContext } from '../src/engine/extract/common';

function mkLine(y: number, cells: [number, string, number?][], h = 8): Line {
  const cs = cells.map(([x0, text, x1]) => ({ text, x0, x1: x1 ?? x0 + text.length * 4.5, y, h }));
  return { text: cs.map((c) => c.text).join(' '), cells: cs, x0: cs[0].x0, x1: cs[cs.length - 1].x1, y, h };
}

function mkPage(pageNo: number, lines: Line[], printedPage: string | null = null, source: 'text' | 'ocr' = 'text'): ParsedPage {
  return { pageNo, printedPage, width: 600, height: 800, text: lines.map((l) => l.text).join('\n'), lines, source };
}

function mkDoc(docType: SourceDocument['docType'], pages: ParsedPage[]): ExtractContext {
  const doc: SourceDocument = {
    docId: `${docType.toLowerCase()}-synth`,
    docType,
    fileName: `${docType.toLowerCase()}.pdf`,
    title: docType,
    confidentiality: 'PUBLIC',
    hierarchyRank: 1,
    pageCount: pages.length,
    ocrPages: pages.filter((p) => p.source === 'ocr').map((p) => p.pageNo),
    checksumSha256: '0'.repeat(64),
    versionLabel: 'v1',
    versionDate: null,
    sourceOwner: 'Exchange',
    sizeBytes: 1000,
    mediaType: 'application/pdf',
    ingestedAt: '2026-12-01T00:00:00Z',
    ingestedBy: 'test',
  };
  const parsed: ParsedDocument = { docId: doc.docId, pages, sections: [], printedPageIndex: {}, warnings: [] };
  return { doc, parsed, out: [], notes: [] };
}

function fieldRec(id: string, value: number, extra: Partial<FieldRecord> = {}): FieldRecord {
  const baseCand = {
    id: `c-${id}`,
    fieldKey: id.split('@')[0],
    period: null,
    value,
    rawText: String(value),
    unit: extra.unit ?? ('INR' as const),
    hierarchyRank: 1,
    citation: { docId: 'd', fileName: 'f.pdf', docType: 'RHP' as const, page: 1, printedPage: '1', section: null, excerpt: '', locator: '', bbox: null },
    confidence: 0.95,
    method: 'table' as const,
    precision: 0.01,
    ...(extra.primary ?? {}),
  };
  return {
    id,
    fieldKey: id.split('@')[0],
    label: id,
    group: 'issue',
    unit: 'INR',
    mandatory: 'critical',
    confidentiality: 'PUBLIC',
    period: null,
    value,
    status: 'validated',
    candidates: [baseCand],
    primary: baseCand,
    confidence: 0.95,
    validation: { status: 'pass', messages: [] },
    notes: [],
    ...extra,
  };
}

describe('tables: metadata / Note No. column removal', () => {
  it('drops a NOTE NO. column sitting between labels and period columns', () => {
    const p = mkPage(1, [
      mkLine(720, [[40, 'RESTATED STATEMENT OF PROFIT AND LOSS FOR THE PERIOD ENDED 30th June 2026', 540]]),
      mkLine(705, [[40, 'PARTICULARS', 180], [210, 'NOTE NO.', 245], [275, '30th June 2026', 345], [375, '31st March 2026', 445], [475, '31st March 2025', 545]]),
      mkLine(690, [[40, 'Revenue from Operations', 160], [230, '21', 240], [300, '410.50', 340], [400, '1,820.25', 440], [500, '1,405.10', 540]]),
      mkLine(676, [[40, 'Other Income', 120], [230, '22', 240], [300, '12.30', 340], [400, '44.10', 440], [500, '18.20', 540]]),
      mkLine(662, [[40, 'TOTAL INCOME', 120], [300, '422.80', 340], [400, '1,864.35', 440], [500, '1,423.30', 540]]),
    ]);
    const t = readTables(p)[0];
    expect(t.columns.map((c) => c.period?.key)).toEqual(['3M2026-06', 'FY2026', 'FY2025']);
    expect(t.rows[0].values.map((v) => v?.text)).toEqual(['410.50', '1,820.25', '1,405.10']);
  });
});

describe('sections: single-space monotonic TOC fallback', () => {
  it('parses single-space contents entries and wrapped titles when no leader dots are printed', () => {
    const entriesText = [
      'TABLE OF CONTENTS',
      'SECTION CONTENTS PAGE NO.',
      'I. GENERAL',
      'DEFINITIONS AND ABBREVIATIONS 2',
      'FORWARD LOOKING STATEMENTS 12',
      'II. RISK FACTORS 14',
      'THE ISSUE 40',
      'SUMMARY OF OUR FINANCIAL INFORMATION 42',
      'CAPITAL STRUCTURE 50',
      'OBJECTS OF THE ISSUE 62',
      'BASIS FOR ISSUE PRICE 70',
      'OUR BUSINESS 80',
      'MAIN PROVISIONS OF THE ARTICLES OF ASSOCIATION OF OUR',
      'VIII. 95',
      'COMPANY',
    ];
    const pages: ParsedPage[] = Array.from({ length: 100 }, (_, i) =>
      i === 2
        ? mkPage(3, entriesText.map((t, k) => mkLine(750 - k * 14, [[40, t]])), '1')
        : mkPage(i + 1, [mkLine(750, [[40, `Page ${i + 1}`]])], i >= 2 ? String(i - 1) : null),
    );
    const toc = parseToc(pages);
    expect(toc.length).toBeGreaterThanOrEqual(10);
    expect(toc.find((e) => e.title === 'CAPITAL STRUCTURE')?.printed).toBe(50);
    expect(toc.find((e) => e.title.startsWith('MAIN PROVISIONS'))?.printed).toBe(95);
    const idx = Object.fromEntries(pages.filter((p) => p.printedPage).map((p) => [p.printedPage!, p.pageNo]));
    const secs = findSections(pages, idx);
    expect(secs.length).toBeGreaterThanOrEqual(10);
  });
});

describe('anchor: unlabeled total row, sub-table transition and double-lock', () => {
  it('does not mistake a mutual fund sub-table total for the main anchor total', () => {
    const p1 = mkPage(1, [
      mkLine(740, [[40, 'Board of Directors at their meetings held on December 5, 2026 finalized allocation of 1,20,000 Equity Shares to Anchor Investors at Anchor Investor Allocation Price of Rs. 150/- per Equity Share.']]),
      mkLine(710, [[40, '1', 46], [55, 'ALPHA GROWTH FUND', 180], [220, '80,000', 255], [275, '66.67%', 305], [320, '150', 338], [360, '1,20,00,000.00', 430]]),
      mkLine(696, [[40, '2', 46], [55, 'BETA CAPITAL FUND', 180], [220, '40,000', 255], [275, '33.33%', 305], [320, '150', 338], [360, '60,00,000.00', 430]]),
      // Unlabeled total row for the main table
      mkLine(680, [[220, '1,20,000', 255], [360, '1,80,00,000', 430]]),
      mkLine(660, [[40, 'Out of the total allocation of 1,20,000 Equity Shares to the Anchor Investors, 80,000 Equity Shares (i.e., 66.67% of the total allocation to Anchor Investors) were allocated to 1 domestic Mutual Funds.']]),
      mkLine(640, [[40, '1', 46], [55, 'ALPHA GROWTH FUND', 180], [220, '80,000', 255], [275, '66.67%', 305], [320, '150', 338], [360, '1,20,00,000.00', 430]]),
      mkLine(624, [[40, 'Total', 70], [220, '80,000', 255], [360, '1,20,00,000', 430]]),
    ]);
    const parsed = parseAnchorRows([p1]);
    expect(parsed.totals[0].table).toBe(0);
    expect(parsed.totals[0].shares).toBe(120000);
    expect(parsed.totals[1].table).toBe(1);
    expect(parsed.totals[1].shares).toBe(80000);
    const ctx = mkDoc('ANCHOR_ALLOCATION', [p1]);
    extractAnchor(ctx);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.amount' && c.method === 'table')?.value).toBe(18_000_000);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.mfShares' && c.method === 'table')?.value).toBe(80_000);
  });

  it('flags anchor.amount if anchor.shares is in conflict and no share candidate fits', () => {
    const c1 = fieldRec('anchor.shares', 120_000).primary!;
    const c2 = { ...c1, id: 'c2', value: 80_000, rawText: '80,000' };
    const fields: Record<string, FieldRecord> = {
      'anchor.shares': fieldRec('anchor.shares', 120_000, { status: 'conflict', candidates: [c1, c2], primary: c1 }),
      'anchor.price': fieldRec('anchor.price', 150),
      'anchor.amount': fieldRec('anchor.amount', 9_999_999, { status: 'single-source' }),
    };
    const res = runCrossChecks(fields, { annual: [], stub: [], latestAnnual: null });
    expect(res.some((x) => x.id === 'anchor-amount-guard' && x.status === 'fail')).toBe(true);
    expect(fields['anchor.amount'].status).toBe('low-confidence');
  });
});

describe('periods: two-digit Indian dates and YYYY-YY fiscal year ranges', () => {
  it('parses DD-MM-YY column headers and maps YYYY-YY to the ending fiscal year', () => {
    expect(periodFromHeader('As at 30-09-26', '', { column: true })?.key).toBe('6M2026-09');
    expect(periodFromHeader('For the year ended 31-03-26', '', { column: true })?.key).toBe('FY2026');
    expect(periodFromHeader('2025-26', '', { column: true })?.key).toBe('FY2026');
    expect(periodFromHeader('2024-25', '', { column: true })?.key).toBe('FY2025');
    expect(periodFromHeader('2026-09', '', { column: true })?.key).toBe('6M2026-09');
  });
});

describe('metrics: mcapAtFloor and offerSizeAtFloor use floor-price share counts', () => {
  it('multiplies floor-price shares by floor price when share count varies with price', () => {
    const post = fieldRec('cap.postIssueShares', 100_000, {
      unit: 'SHARES',
      primary: { ...fieldRec('cap.postIssueShares', 100_000).primary!, unit: 'SHARES', atFloor: 105_000 },
      candidates: [{ ...fieldRec('cap.postIssueShares', 100_000).primary!, unit: 'SHARES', atFloor: 105_000 }],
    });
    const offer = fieldRec('issue.totalOfferShares', 20_000, {
      unit: 'SHARES',
      primary: { ...fieldRec('issue.totalOfferShares', 20_000).primary!, unit: 'SHARES', atFloor: 25_000 },
      candidates: [{ ...fieldRec('issue.totalOfferShares', 20_000).primary!, unit: 'SHARES', atFloor: 25_000 }],
    });
    const fields: Record<string, FieldRecord> = {
      'cap.postIssueShares': post,
      'issue.totalOfferShares': offer,
      'issue.employeeReservationShares': fieldRec('issue.employeeReservationShares', 0, { unit: 'SHARES' }),
      'issue.priceBandLow': fieldRec('issue.priceBandLow', 100, { unit: 'INR_PER_SHARE' }),
      'issue.priceBandHigh': fieldRec('issue.priceBandHigh', 120, { unit: 'INR_PER_SHARE' }),
    };
    const params: CaseParameters = {
      board: 'MAINBOARD',
      appraisalDate: '2026-12-01',
      bidCategory: 'QIB',
      proposedAmountInr: 10_000_000,
      bidPrice: null,
      acquisitionPrice: null,
      freshnessHoursDefault: 24,
      exposureStaleDays: 7,
      conflictTolerancePct: 0.5,
      lowConfidenceThreshold: 0.75,
      narrativeProvider: 'extractive',
    };
    const out = computeMetrics(fields, { annual: [], stub: [], latestAnnual: null }, params);
    expect(out.metrics.mcapAtCap.value).toBe(12_000_000);
    expect(out.metrics.mcapAtFloor.value).toBe(10_500_000);
    expect(out.metrics.offerSizeAtCap.value).toBe(2_400_000);
    expect(out.metrics.offerSizeAtFloor.value).toBe(2_500_000);
  });
});

describe('statements: formula-labeled asset grand total and minority-share exclusion', () => {
  it('reads Total (C = A+B) when it equals Total Equity and Liabilities and ignores minority PAT row', () => {
    const bs = mkPage(1, [
      mkLine(760, [[40, 'Restated Balance Sheet (₹ in lakhs)']]),
      mkLine(745, [[40, 'Particulars', 180], [280, '31st March 2026', 350], [400, '31st March 2025', 470]]),
      mkLine(730, [[40, 'ASSETS']]),
      mkLine(716, [[40, 'Non-Current Assets']]),
      mkLine(702, [[40, 'Total Non-Current Assets (A)', 200], [300, '100.00', 340], [420, '80.00', 460]]),
      mkLine(688, [[40, 'Current Assets']]),
      mkLine(674, [[40, 'Total Current Assets (B)', 200], [300, '150.00', 340], [420, '120.00', 460]]),
      mkLine(660, [[40, 'Total (C = A+B)', 200], [300, '250.00', 340], [420, '200.00', 460]]),
      mkLine(642, [[40, 'EQUITY AND LIABILITIES']]),
      mkLine(628, [[40, 'TOTAL EQUITY AND LIABILITIES (G = D+E+F)', 240], [300, '250.00', 340], [420, '200.00', 460]]),
    ]);
    const pl = mkPage(2, [
      mkLine(760, [[40, 'Restated Statement of Profit and Loss (₹ in lakhs)']]),
      mkLine(745, [[40, 'Particulars', 180], [280, '31st March 2026', 350], [400, '31st March 2025', 470]]),
      mkLine(720, [[40, 'Net Profit before tax (G=E-F)', 200], [300, '40.00', 340], [420, '30.00', 460]]),
      mkLine(706, [[40, 'Profit (Loss) pertaining to Minority Share', 230], [300, '-', 340], [420, '-', 460]]),
      mkLine(692, [[40, 'Restated Net Profit after tax from Continuing Operations', 260], [300, '30.00', 340], [420, '22.00', 460]]),
    ]);
    const ctx = mkDoc('RHP', [bs, pl]);
    extractStatementRows(ctx, readStatementTables([bs, pl], 'LAKH'), 'Restated');
    expect(ctx.out.find((c) => c.fieldKey === 'fin.totalAssets' && c.period === 'FY2026')?.value).toBe(25_000_000);
    expect(ctx.out.find((c) => c.fieldKey === 'fin.pbt' && c.period === 'FY2026')?.value).toBe(4_000_000);
    expect(ctx.out.filter((c) => c.fieldKey === 'fin.pat' && c.period === 'FY2026').map((c) => c.value)).toEqual([3_000_000]);
  });
});

describe('price band ad: P/E wording, SME total label and OCR decimal restoration', () => {
  it('parses reversed P/E sentence without contaminating from weighted average EPS and verifies dropped decimal', () => {
    const p = mkPage(1, [
      mkLine(740, [[40, 'PRICE BAND: ₹100 TO ₹110 PER EQUITY SHARE OF FACE VALUE OF ₹10 EACH.']]),
      mkLine(724, [[40, 'THE PRICE TO EARNINGS RATIO BASED ON THE BASIC AND DILUTED EPS, AS RESTATED, FOR THE FINANCIAL YEAR ENDED MARCH 31, 2026, OF 10.00 IS 10.00 TIMES AT THE FLOOR PRICE AND 11.00 TIMES AT THE CAP PRICE.']]),
      mkLine(706, [[40, 'THE PRICE TO EARNINGS RATIO BASED ON THE WEIGHTED AVERAGE EPS, AS RESTATED, OF 8.00 IS 12.50 TIMES AT THE FLOOR PRICE AND 13.75 TIMES AT THE CAP PRICE.']]),
      mkLine(688, [[40, 'Particulars Up to amount (2 in Lakhs) Up to amount (2 in Lakhs)']]),
      mkLine(672, [[40, 'Total Issue Size 10,00,000 1,000.00 10,00,000 110000']]),
      mkLine(656, [[40, 'Post-Issue Market Capitalization of Company 20,00,000 2,000.00 20,00,000 2,200.00']]),
      mkLine(640, [[40, 'BID/ISSUE OPENS ON - WEDNESDAY, DECEMBER 09, 2026']]),
    ], null, 'ocr');
    const ctx = mkDoc('PRICE_BAND_AD', [p]);
    extractPriceBandAd(ctx);
    expect(ctx.out.find((c) => c.fieldKey === 'val.peAtFloor')?.value).toBe(10);
    expect(ctx.out.find((c) => c.fieldKey === 'val.peAtCap')?.value).toBe(11);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.sizeAtCap')?.value).toBe(110_000_000);
    expect(ctx.out.find((c) => c.fieldKey === 'val.mcapAtCap')?.value).toBe(220_000_000);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.openDate')?.value).toBe('2026-12-09');
  });

  it('repairs Indian lakh grouping and colon decimals only when shares x price agrees', () => {
    const okPage = mkPage(1, [
      mkLine(740, [[40, 'PRICE BAND: ₹100 TO ₹110 PER EQUITY SHARE OF FACE VALUE OF ₹10 EACH.']]),
      mkLine(720, [[40, 'Particulars Up to amount (₹ in Lakhs) Up to amount (₹ in Lakhs)']]),
      mkLine(702, [[40, 'Post Offer Market Capitalisation of our Company 10,00,00,000 1,00,000:00 10,00,00,000 1.10,000.00']]),
    ], null, 'ocr');
    const okCtx = mkDoc('PRICE_BAND_AD', [okPage]);
    extractPriceBandAd(okCtx);
    expect(okCtx.out.find((c) => c.fieldKey === 'val.mcapAtFloor')?.value).toBe(10_000_000_000);
    expect(okCtx.out.find((c) => c.fieldKey === 'val.mcapAtFloor')?.confidence).toBe(0.6);
    expect(okCtx.out.find((c) => c.fieldKey === 'val.mcapAtCap')?.value).toBe(11_000_000_000);

    const badPage = mkPage(1, [
      mkLine(740, [[40, 'PRICE BAND: ₹100 TO ₹110 PER EQUITY SHARE OF FACE VALUE OF ₹10 EACH.']]),
      mkLine(720, [[40, 'Particulars Up to amount (₹ in Lakhs) Up to amount (₹ in Lakhs)']]),
      mkLine(702, [[40, 'Post Offer Market Capitalisation of our Company 10,00,00,000 1,99,000:00 10,00,00,000 1.10,000.00']]),
    ], null, 'ocr');
    const badCtx = mkDoc('PRICE_BAND_AD', [badPage]);
    extractPriceBandAd(badCtx);
    expect(badCtx.out.find((c) => c.fieldKey === 'val.mcapAtFloor')).toBeUndefined();
  });
});

describe('round 2: other income exclusion, Ind AS equity fallback, restated KPI half, anchor MF wording and contradiction gate', () => {
  it('excludes Other Operating Income from fin.otherIncome and sums Ind AS equity only without NCI', () => {
    const pl = mkPage(1, [
      mkLine(760, [[40, 'Restated Statement of Profit and Loss (₹ in lakhs)']]),
      mkLine(745, [[40, 'Particulars', 180], [280, '31st March 2026', 350], [400, '31st March 2025', 470]]),
      mkLine(720, [[40, 'Other Operating Income', 180], [300, '-', 340], [420, '-', 460]]),
      mkLine(704, [[40, 'Other income', 140], [300, '15.25', 340], [420, '8.50', 460]]),
    ]);
    const bsNoNci = mkPage(2, [
      mkLine(760, [[40, 'Restated Statement of Assets and Liabilities (₹ in million)']]),
      mkLine(745, [[40, 'Particulars', 180], [280, '31st March 2026', 350], [400, '31st March 2025', 470]]),
      mkLine(720, [[40, 'Equity Share capital', 180], [300, '100.00', 340], [420, '100.00', 460]]),
      mkLine(704, [[40, 'Other equity', 180], [300, '400.00', 340], [420, '300.00', 460]]),
    ]);
    const bsWithNci = mkPage(3, [
      mkLine(760, [[40, 'Restated Statement of Assets and Liabilities (₹ in million)']]),
      mkLine(745, [[40, 'Particulars', 180], [280, '31st March 2026', 350], [400, '31st March 2025', 470]]),
      mkLine(720, [[40, 'Equity Share capital', 180], [300, '100.00', 340], [420, '100.00', 460]]),
      mkLine(704, [[40, 'Other equity', 180], [300, '400.00', 340], [420, '300.00', 460]]),
      mkLine(688, [[40, 'Non-controlling interests', 180], [300, '25.00', 340], [420, '20.00', 460]]),
    ]);
    const c1 = mkDoc('RHP', [pl, bsNoNci]);
    extractStatementRows(c1, readStatementTables([pl, bsNoNci], 'LAKH'), 'Restated');
    expect(c1.out.find((c) => c.fieldKey === 'fin.otherIncome' && c.period === 'FY2026')?.value).toBe(1_525_000);
    expect(c1.out.find((c) => c.fieldKey === 'fin.totalEquity' && c.period === 'FY2026')?.value).toBe(500_000_000);

    const c2 = mkDoc('RHP', [bsWithNci]);
    extractStatementRows(c2, readStatementTables([bsWithNci], 'MILLION'), 'Restated');
    expect(c2.out.find((c) => c.fieldKey === 'fin.totalEquity')).toBeUndefined();
  });

  it('reads only the Restated half of a side-by-side Restated vs Combined KPI table', () => {
    const p1 = mkPage(1, [
      mkLine(760, [[40, 'Key Performance Indicators (₹ in lakhs)']]),
      mkLine(710, [[160, 'Restated Financial Statements', 300], [360, 'Special Purpose Combined Financial', 520]]),
      mkLine(685, [[40, 'Particulars', 140], [180, 'March 31, 2026', 240], [260, 'March 31, 2025', 320], [360, 'March 31, 2026', 420], [440, 'March 31, 2025', 500]]),
      mkLine(660, [[40, 'Revenue from Operations', 140], [190, '800.00', 240], [270, '600.00', 320], [370, '900.00', 420], [450, '700.00', 500]]),
      mkLine(644, [[40, 'PAT Margin (%)', 140], [190, '12.50', 240], [270, '10.20', 320], [370, '15.90', 420], [450, '14.10', 500]]),
    ]);
    const ctx = mkDoc('RHP', [p1]);
    extractKpiTable(ctx, [p1], new Set(['FY2026', 'FY2025']));
    expect(ctx.out.find((c) => c.fieldKey === 'kpi.patMargin' && c.period === 'FY2026')?.value).toBe(12.5);
    expect(ctx.out.find((c) => c.fieldKey === 'kpi.patMargin' && c.period === 'FY2025')?.value).toBe(10.2);
  });

  it('handles count-free MF sentence with OCR space repair and zero-MF phrasing', () => {
    const p1 = mkPage(1, [
      mkLine(740, [[40, 'The Board finalized allocation of 10,00,000 Equity Shares to Anchor Investors at Anchor Investor Allocation Price of ₹ 100 per Equity Share.']]),
      mkLine(700, [[40, 'Out of the total allocation of 10,00,000 Equity Shares to the Anchor Investor 4,50 000 Equity Shares (i.e. 45.00% of the total allocation to Anchor Investors) are allocated to domestic mutual funds.']]),
    ], null, 'ocr');
    const c1 = mkDoc('ANCHOR_ALLOCATION', [p1]);
    extractAnchor(c1);
    expect(c1.out.find((c) => c.fieldKey === 'anchor.mfShares')?.value).toBe(450_000);
    expect(c1.out.find((c) => c.fieldKey === 'anchor.mfPct')?.value).toBe(45);

    const p2 = mkPage(1, [
      mkLine(740, [[40, 'The Board finalized allocation of 1,00,000 Equity Shares to Anchor Investors at Anchor Investor Allocation Price of ₹ 100 per Equity Share.']]),
      mkLine(700, [[40, 'Out of the total allocation of 1,00,000 equity shares to the Anchor investor, no equity shares are allocated to domestic mutual fund.']]),
    ], null, 'ocr');
    const c2 = mkDoc('ANCHOR_ALLOCATION', [p2]);
    extractAnchor(c2);
    expect(c2.out.find((c) => c.fieldKey === 'anchor.mfShares')?.value).toBe(0);
    expect(c2.out.find((c) => c.fieldKey === 'anchor.mfPct')?.value).toBe(0);

    // Reject impossible percentages (>100%) and inconsistent space-repaired counts from garbled OCR.
    const pBad = mkPage(1, [
      mkLine(740, [[40, 'The Board finalized allocation of 10,00,000 Equity Shares to Anchor Investors at Anchor Investor Allocation Price of ₹ 100 per Equity Share.']]),
      mkLine(700, [[40, 'Out of the total allocation of 10,00,000 Equity Shares, 1,50 000 Equity Shares (i.e. 136% of the total allocation to Anchor Investors) were allocated to domestic mutual funds.']]),
    ], null, 'ocr');
    const cBad = mkDoc('ANCHOR_ALLOCATION', [pBad]);
    extractAnchor(cBad);
    expect(cBad.out.find((c) => c.fieldKey === 'anchor.mfShares')).toBeUndefined();
    expect(cBad.out.find((c) => c.fieldKey === 'anchor.mfPct')).toBeUndefined();
  });

  it('flags intra-RHP programme date contradictions instead of silently picking the first date', () => {
    const cover = mkPage(2, [
      mkLine(740, [[40, 'ANCHOR INVESTOR BID/ OFFER PERIOD: Wednesday, December 16, 2026']]),
      mkLine(720, [[40, 'BID/OFFER OPENS ON: Thursday, December 17, 2026']]),
    ], null);
    const terms = mkPage(10, [
      mkLine(740, [[40, 'The Anchor Investor Bid/Offer Period shall be Tuesday, December 15, 2026, i.e., one Working Day prior to the Bid/Offer Opening Date.']]),
      mkLine(720, [[40, 'BID/OFFER OPENS ON: Thursday, December 17, 2026']]),
    ], '8');
    const ctx = mkDoc('RHP', [mkPage(1, [mkLine(740, [[40, 'RED HERRING PROSPECTUS']])]), cover, ...Array.from({ length: 7 }, (_, k) => mkPage(k + 3, [mkLine(740, [[40, `Page ${k + 3}`]])])), terms]);
    ctx.parsed.sections = [{ title: 'TERMS OF THE OFFER', startPage: 10, endPage: 10, level: 1 }];
    extractRhp(ctx);
    const anchorDates = ctx.out.filter((c) => c.fieldKey === 'issue.anchorBidDate').map((c) => c.value);
    expect(anchorDates).toEqual(['2026-12-15', '2026-12-16']);
    const openDates = ctx.out.filter((c) => c.fieldKey === 'issue.openDate').map((c) => c.value);
    expect(openDates).toEqual(['2026-12-17']);
  });
});

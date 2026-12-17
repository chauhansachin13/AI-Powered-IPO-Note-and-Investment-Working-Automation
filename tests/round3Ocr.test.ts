// Synthetic unit tests for Round 3 OCR preprocessing and general accuracy/safety fixes.
// Uses only made-up fixtures (no real issuer names or figures; tests/leak.test.ts clean).

import { describe, expect, it } from 'vitest';
import { preprocessRgbaForOcr, removeThinTableRules, rgbaToGray } from '../src/engine/ocr/preprocess';
import { rupeeCandidate } from '../src/engine/ocr/rupee';
import { comparedFigure } from '../src/engine/ocr/agree';
import { anchorPriceInBand } from '../src/engine/resolve/plausibility';
import { extractExchangeParameters } from '../src/engine/extract/exchange';
import { extractStatementRows } from '../src/engine/extract/statements';
import { extractAnchor } from '../src/engine/extract/anchor';
import { extractRhp } from '../src/engine/extract/rhp';
import { extractDocument } from '../src/engine/extract';
import { newContext } from '../src/engine/extract/common';
import type { FieldRecord, Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';

function makeDoc(docType: SourceDocument['docType'], fileName = 'synthetic.pdf'): SourceDocument {
  return {
    docId: 'syn-1',
    fileName,
    docType,
    title: fileName,
    versionLabel: '',
    versionDate: null,
    sourceOwner: '',
    confidentiality: 'PUBLIC',
    checksumSha256: '',
    sizeBytes: 0,
    mediaType: 'application/pdf',
    ingestedAt: '2026-12-17T10:00:00+05:30',
    ingestedBy: 'u',
    pageCount: 1,
    ocrPages: [],
    hierarchyRank: 1,
  };
}

function makeLine(y: number, text: string, x0 = 40): Line {
  const words = text.split(/\s+/).filter(Boolean);
  let x = x0;
  const cells = words.map((w) => {
    const c = { text: w, x0: x, x1: x + w.length * 5, y, h: 9, conf: 92 };
    x += w.length * 5 + 8;
    return c;
  });
  return { y, x0, x1: x, h: 9, text, cells };
}

function makePage(pageNo: number, texts: string[], source: 'text' | 'ocr' = 'text', section: string | null = null): ParsedPage {
  const lines = texts.map((t, i) => makeLine(740 - i * 14, t));
  return {
    pageNo,
    printedPage: String(pageNo),
    width: 612,
    height: 792,
    lines,
    text: lines.map((l) => l.text).join('\n'),
    source,
    ...(source === 'ocr' ? { ocrConfidence: 88, ocrEngine: 'local' as const } : {}),
    section,
  };
}

describe('Round 3: thin table-rule removal (src/engine/ocr/preprocess.ts)', () => {
  it('erases long thin horizontal and vertical table rules while keeping thick strokes and dots', () => {
    const w = 120;
    const h = 100;
    const g = new Uint8Array(w * h).fill(255);
    // Horizontal 2px thin rule spanning x=10..99 at y=20..21
    for (let x = 10; x < 100; x++) {
      g[20 * w + x] = 40;
      g[21 * w + x] = 40;
    }
    // Vertical 2px thin rule spanning y=10..89 at x=30..31
    for (let y = 10; y < 90; y++) {
      g[y * w + 30] = 40;
      g[y * w + 31] = 40;
    }
    // Thick 10x10 block (simulating bold digit/banner) at x=60..69, y=50..59
    for (let y = 50; y < 60; y++) for (let x = 60; x < 70; x++) g[y * w + x] = 20;
    // Small 3x3 decimal dot at x=80..82, y=70..72
    for (let y = 70; y < 73; y++) for (let x = 80; x < 83; x++) g[y * w + x] = 30;
    // Vertical stem crossing the horizontal rule at x=50..54, y=12..30 (thickness 5 > maxThickness 4)
    for (let y = 12; y <= 30; y++) for (let x = 50; x <= 54; x++) g[y * w + x] = 25;

    const out = removeThinTableRules({ width: w, height: h, data: g });
    // Thin rule segments far from crossings are erased to white
    expect(out.data[20 * w + 15]).toBe(255);
    expect(out.data[20 * w + 85]).toBe(255);
    expect(out.data[50 * w + 30]).toBe(255);
    // Thick block, decimal dot, and crossing stem stay dark
    expect(out.data[55 * w + 65]).toBe(20);
    expect(out.data[71 * w + 81]).toBe(30);
    expect(out.data[20 * w + 52]).toBe(25);
  });

  it('converts RGBA buffers cleanly with matching dimensions and alpha=255', () => {
    const w = 80;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let x = 5; x < 75; x++) {
      const p = (15 * w + x) * 4;
      rgba[p] = 20;
      rgba[p + 1] = 20;
      rgba[p + 2] = 20;
      rgba[p + 3] = 255;
    }
    const gray = rgbaToGray(rgba, w, h);
    expect(gray.data[15 * w + 20]).toBe(20);
    const cleaned = preprocessRgbaForOcr(rgba, w, h);
    expect(cleaned.length).toBe(rgba.length);
    expect(cleaned[(15 * w + 20) * 4]).toBe(255);
    expect(cleaned[(15 * w + 20) * 4 + 3]).toBe(255);
  });
});

describe('Round 3: rupee lookalike £ and OCR agreement', () => {
  it('treats £ before digits as a rupee-sign lookalike in both rupee.ts and agree.ts', () => {
    const w = {
      text: '£12,34,56,000',
      conf: 40,
      x0: 0,
      y0: 0,
      x1: 100,
      y1: 20,
      symbols: [...'£12,34,56,000'].map((text, i) => ({ text, conf: i === 0 ? 80 : 99 })),
    };
    expect(rupeeCandidate(w)).toBe(true);
    expect(comparedFigure('₹12,34,56,000', '£12,34,56,000')).toBe('same');
  });
});

describe('Round 3: anchorPriceInBand plausibility invariant', () => {
  it('flags an anchor price outside the offer price band and any amount derived from it', () => {
    const mk = (id: string, fieldKey: string, value: number, method: string, derivedFrom?: string[]): FieldRecord =>
      ({
        id,
        fieldKey,
        period: null,
        unit: 'INR',
        status: 'single-source',
        value,
        candidates: [{ id: `${id}-c`, method, derivedFrom, citation: { docId: 'a', page: 1 } }],
        primary: { id: `${id}-c`, method, derivedFrom, citation: { docId: 'a', page: 1 } },
      }) as unknown as FieldRecord;

    const fields: Record<string, FieldRecord> = {
      'issue.priceBandLow': mk('issue.priceBandLow', 'issue.priceBandLow', 120, 'pattern'),
      'issue.priceBandHigh': mk('issue.priceBandHigh', 'issue.priceBandHigh', 128, 'pattern'),
      'anchor.price': mk('anchor.price', 'anchor.price', 2128, 'pattern'),
      'anchor.amount': mk('anchor.amount', 'anchor.amount', 2128000, 'derived-in-source', ['anchor.shares', 'anchor.price']),
    };
    anchorPriceInBand(fields);
    expect(fields['anchor.price'].status).toBe('low-confidence');
    expect(fields['anchor.price'].flags?.[0].rule).toBe('anchor-price-outside-band');
    expect(fields['anchor.amount'].status).toBe('low-confidence');
  });

  it('leaves valid in-band anchor prices untouched', () => {
    const mk = (id: string, value: number): FieldRecord =>
      ({
        id,
        fieldKey: id,
        period: null,
        unit: 'INR',
        status: 'single-source',
        value,
        candidates: [{ id: `${id}-c`, method: 'pattern', citation: { docId: 'a', page: 1 } }],
        primary: { id: `${id}-c`, method: 'pattern', citation: { docId: 'a', page: 1 } },
      }) as unknown as FieldRecord;
    const fields = {
      'issue.priceBandLow': mk('issue.priceBandLow', 120),
      'issue.priceBandHigh': mk('issue.priceBandHigh', 128),
      'anchor.price': mk('anchor.price', 128),
    };
    anchorPriceInBand(fields);
    expect(fields['anchor.price'].status).toBe('single-source');
    expect(fields['anchor.price'].flags).toBeUndefined();
  });
});

describe('Round 3: general extraction fixes from untouched blind case', () => {
  it('reads employee discount phrased as "Discount of Rs. 8/- per Equity Share is being offered to Eligible Employees"', () => {
    const doc = makeDoc('EXCHANGE_ISSUE_INFO', 'params.pdf');
    const page = makePage(1, [
      'Security symbol DEMOIPO',
      'Company Name Demo Finserve Limited',
      'Discount of Rs. 8/- per Equity Share is being offered to Eligible Employees bidding in the Employee Reservation Portion.',
    ]);
    const parsed: ParsedDocument = { docId: doc.docId, pages: [page], printedPageIndex: {}, sections: [], warnings: [] };
    const ctx = newContext(doc, parsed);
    extractExchangeParameters(ctx);
    expect(ctx.out.find((c) => c.fieldKey === 'issue.employeeDiscount')?.value).toBe(8);
  });

  it('reads CFO labelled "Cash generated from/(used in) operations (A)" without matching the pre-tax subtotal', () => {
    const doc = makeDoc('RHP', 'demo_rhp.pdf');
    const page = makePage(1, [
      'SUMMARY OF CASH FLOWS',
      'Particulars March 31, 2026',
      'Cash generated from/(used in) operations (1,200.00)',
      'Income tax paid (net) (300.00)',
      'Cash generated from/(used in) operations (A) (1,500.00)',
    ]);
    const table = {
      caption: 'SUMMARY OF CASH FLOWS',
      headerText: 'Particulars March 31, 2026',
      scale: 'MILLION' as const,
      columns: [
        { header: 'Particulars', period: null },
        { header: 'March 31, 2026', period: { key: 'FY2026', kind: 'FY' as const, endDate: '2026-03-31', months: 12 } },
      ],
      rows: [
        { label: 'Cash generated from/(used in) operations', y: 700, yTop: 709, x0: 40, x1: 400, values: [null, { text: '(1,200.00)', parsed: { value: -1200, decimals: 2 } }] },
        { label: 'Income tax paid (net)', y: 686, yTop: 695, x0: 40, x1: 400, values: [null, { text: '(300.00)', parsed: { value: -300, decimals: 2 } }] },
        { label: 'Cash generated from/(used in) operations (A)', y: 672, yTop: 681, x0: 40, x1: 400, values: [null, { text: '(1,500.00)', parsed: { value: -1500, decimals: 2 } }] },
      ],
    };
    const ctx = newContext(doc, { docId: doc.docId, pages: [page], printedPageIndex: {}, sections: [], warnings: [] });
    extractStatementRows(ctx, [{ stmt: 'CF', page, table: table as any }], 'Summary');
    expect(ctx.out.find((c) => c.fieldKey === 'fin.cfo')?.value).toBe(-1_500_000_000);
  });

  it('reads dotted MF/Insurer anchor prose "(i.c." and refuses to emit a Life Insurance total as anchor.mfShares', () => {
    const doc = makeDoc('ANCHOR_ALLOCATION', 'anchor.pdf');
    const p1 = makePage(
      1,
      [
        'December 12, 2026',
        'finalized allocation of 1,00,00,000 Equity Shares, to Anchor Investors at Anchor Investor Allocation Price of ₹100 per Equity Share',
        'Out of the total allocation of 1.00.00.000 Equity Shares to the Anchor Investors, 45.00.000 Equity Shares (i.c. 45.00% of the total allocation to Anchor Investors) were allocated to 6 domestic mutual funds which have applied through a total of 10 schemes.',
        'Out of the total allocation of 1,00,00,000 Equity Shares to the Anchor Investors, 12,00,000 Equity Shares (i.e. 12.00% of the total allocation to Anchor Investors) were allocated to 2 Life Insurance Companies.',
        'Set forth below is a scheme-wise detail of Life Insurance Companies:',
        'TOTAL 12,00,000 12.00% 12,00,00,000.00',
      ],
      'ocr',
    );
    const parsed: ParsedDocument = { docId: doc.docId, pages: [p1], printedPageIndex: {}, sections: [], warnings: [] };
    const ctx = newContext(doc, parsed);
    extractAnchor(ctx);
    const mf = ctx.out.filter((c) => c.fieldKey === 'anchor.mfShares').map((c) => c.value);
    expect(mf).toEqual([4_500_000]);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.mfPct')?.value).toBe(45);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.mfCount')?.value).toBe(6);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.insuranceShares')?.value).toBe(1_200_000);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.insurancePct')?.value).toBe(12);
  });

  it('reads marker-less "Return on Net Worth as per Restated Financial Statements" and promoter prose summary', () => {
    const doc = makeDoc('RHP', 'demo_rhp.pdf');
    const pCap = makePage(1, ['As on the date of this Red Herring Prospectus, our Promoters hold 25,00,00,000 equity shares of face value ₹10 each equivalent to 62.50% of the issued, subscribed and paid-up equity share capital.'], 'text', '0');
    const pBasis = makePage(
      2,
      [
        'Return on Net Worth as per Restated Financial Statements',
        'March 31, 2026 24.50',
        'Weighted Average 22.75',
      ],
      'text',
      '1',
    );
    const parsed: ParsedDocument = {
      docId: doc.docId,
      pages: [pCap, pBasis],
      printedPageIndex: { 1: 1, 2: 2 },
      sections: [
        { title: 'CAPITAL STRUCTURE', startPage: 1, endPage: 1, level: 1, method: 'contents', confirmed: true },
        { title: 'BASIS FOR OFFER PRICE', startPage: 2, endPage: 2, level: 1, method: 'contents', confirmed: true },
      ],
      warnings: [],
    };
    const ctx = newContext(doc, parsed);
    extractRhp(ctx);
    expect(ctx.out.find((c) => c.fieldKey === 'cap.promoterPrePct')?.value).toBe(62.5);
    expect(ctx.out.find((c) => c.fieldKey === 'val.ronwWeighted')?.value).toBe(22.75);
  });

  it('uses ocrAlt dual-view fallback to lock anchor tables using Primary openShares/openPrice hints', () => {
    const doc = makeDoc('ANCHOR_ALLOCATION', 'anchor.pdf');
    // Primary prose has clean allocation count & price, but its table rows are garbled/dropped
    const primary = makePage(
      1,
      [
        'December 10, 2026',
        'finalized allocation of 1,00,000 Equity Shares, to Anchor Investors at Anchor Investor offer price Rs. 50.00 per equity share',
        'TOTAL garbled',
      ],
      'ocr',
    );
    // Companion thin-rule-cleaned sparse pass reads both rows + total cleanly (even with a wrapped prose break)
    const alt = makePage(
      1,
      [
        '1. Alpha Fund 40,000 40.00% 50.00 20,00,000.00',
        '2. Beta Fund 60,000 60.00% 50.00 30,00,000.00',
        'TOTAL 1,00,000 100.00% 50,00,000.00',
      ],
      'ocr',
    );
    primary.ocrAlt = { lines: alt.lines, text: alt.text };
    const ctx = extractDocument(doc, { docId: doc.docId, pages: [primary], printedPageIndex: {}, sections: [], warnings: [] });
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.price')?.value).toBe(50);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.shares')?.value).toBe(100_000);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.investorCount')?.value).toBe(2);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.allocations')?.notes?.some((n) => n.includes('Fused from') || n.includes('thin-rule-cleaned'))).toBe(true);
  });

  it('repairs leading rupee-lookalike digit on anchor.price ONLY when verified by table oracle', () => {
    const doc = makeDoc('ANCHOR_ALLOCATION', 'anchor_rupee.pdf');
    const p1 = makePage(
      1,
      [
        'finalized allocation of 1,00,000 Equity Shares, to Anchor Investors at Anchor Investor Allocation Price of 2140 per Equity Share (including share premium of 2130 per Equity Share)',
        '1. Alpha Fund 40,000 40.00% 140 56,00,000.00',
        '2. Beta Fund 60,000 60.00% 140 84,00,000.00',
        'TOTAL 1,00,000 100.00% 1,40,00,000.00',
      ],
      'ocr',
    );
    const ctx = extractDocument(doc, { docId: doc.docId, pages: [p1], printedPageIndex: {}, sections: [], warnings: [] });
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.price')?.value).toBe(140);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.investorCount')?.value).toBe(2);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.price')?.notes?.some((n) => n.includes('OCR repair'))).toBe(true);

    // Negative guard: real price 242 (premium 232, diff 10 == 42-32) must NOT be stripped when table checks at 242
    const doc2 = makeDoc('ANCHOR_ALLOCATION', 'anchor_real242.pdf');
    const p2 = makePage(
      1,
      [
        'finalized allocation of 10,000 Equity Shares, to Anchor Investors at Anchor Investor Allocation Price of 242 per Equity Share (including share premium of 232 per Equity Share)',
        '1. Alpha Fund 10,000 100.00% 242 24,20,000.00',
        'TOTAL 10,000 100.00% 24,20,000.00',
      ],
      'ocr',
    );
    const ctx2 = extractDocument(doc2, { docId: doc2.docId, pages: [p2], printedPageIndex: {}, sections: [], warnings: [] });
    expect(ctx2.out.find((c) => c.fieldKey === 'anchor.price')?.value).toBe(242);
  });

  it('fuses complementary arithmetic-verified anchor rows from primary and ocrAlt passes (ROVER)', () => {
    const doc = makeDoc('ANCHOR_ALLOCATION', 'anchor_fuse.pdf');
    const pri = makePage(
      1,
      [
        'finalized allocation of 1,00,000 Equity Shares, to Anchor Investors at Anchor Investor Allocation Price of Rs. 50 per Equity Share',
        '1. Alpha Fund garbled',
        '2. Beta Fund 30,000 30.00% 50 15,00,000.00',
        '3. Gamma Fund 50,000 50.00% 50 25,00,000.00',
        'TOTAL 1,00,000 100.00% 50,00,000.00',
      ],
      'ocr',
    );
    const alt = makePage(
      1,
      [
        '1. Alpha Fund 20,000 20.00% 50 10,00,000.00',
        '2. Beta Fund garbled',
        '3. Gamma Fund 50,000 50.00% 50 25,00,000.00',
        'TOTAL 1,00,000 100.00% 50,00,000.00',
      ],
      'ocr',
    );
    // Align rows at matching y coordinates across both views
    pri.lines.forEach((l, i) => { l.y = 500 - i * 20; l.cells.forEach((c) => { c.y = l.y; c.h = 10; }); });
    alt.lines.forEach((l, i) => { l.y = 500 - (i + 1) * 20; l.cells.forEach((c) => { c.y = l.y; c.h = 10; }); });
    pri.ocrAlt = { lines: alt.lines, text: alt.text };
    const ctx = extractDocument(doc, { docId: doc.docId, pages: [pri], printedPageIndex: {}, sections: [], warnings: [] });
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.investorCount')?.value).toBe(3);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.allocations')?.notes?.some((n) => n.includes('Fused from'))).toBe(true);
  });

  it('recovers residual-skewed anchor tables via bootstrap slope estimation', () => {
    const doc = makeDoc('ANCHOR_ALLOCATION', 'anchor_skew.pdf');
    const rowLines = [
      { name: 'Alpha Fund', sh: '20,000', am: '20,00,000.00', yBase: 500 },
      { name: 'Beta Fund', sh: '30,000', am: '30,00,000.00', yBase: 470 },
      { name: 'Gamma Fund', sh: '50,000', am: '50,00,000.00', yBase: 440 },
    ];
    const hdr = makePage(1, ['finalized allocation of 1,00,000 Equity Shares, to Anchor Investors at Anchor Investor Allocation Price of Rs. 100 per Equity Share'], 'ocr');
    const skewedLines: any[] = [...hdr.lines];
    rowLines.forEach((r, idx) => {
      // Simulate +0.025 slope (~1.4 deg) causing 6.25pt Δy > 0.7 * 8 = 5.6pt across 250pt column gap
      skewedLines.push({
        text: `${idx + 1}. ${r.name} ${r.sh}`,
        y: r.yBase,
        bbox: [40, r.yBase, 300, r.yBase + 8],
        cells: [
          { text: `${idx + 1}. ${r.name}`, x0: 40, x1: 200, y: r.yBase, h: 8, conf: 92 },
          { text: r.sh, x0: 250, x1: 300, y: r.yBase, h: 8, conf: 92 },
        ],
      });
      skewedLines.push({
        text: r.am,
        y: r.yBase + 6.25,
        bbox: [500, r.yBase + 6.25, 560, r.yBase + 14.25],
        cells: [{ text: r.am, x0: 500, x1: 560, y: r.yBase + 6.25, h: 8, conf: 92 }],
      });
    });
    skewedLines.push({
      text: 'TOTAL 1,00,000 100.00% 1,00,00,000.00',
      y: 410,
      bbox: [40, 410, 560, 418],
      cells: [
        { text: 'TOTAL', x0: 40, x1: 90, y: 410, h: 8, conf: 95 },
        { text: '1,00,000', x0: 250, x1: 300, y: 410, h: 8, conf: 95 },
        { text: '1,00,00,000.00', x0: 500, x1: 560, y: 416.25, h: 8, conf: 95 },
      ],
    });
    const pg: ParsedPage = { pageNo: 1, printedPage: null, width: 600, height: 800, lines: skewedLines, text: skewedLines.map((l) => l.text).join('\n'), source: 'ocr', ocrConfidence: 90 };
    const ctx = extractDocument(doc, { docId: doc.docId, pages: [pg], printedPageIndex: {}, sections: [], warnings: [] });
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.investorCount')?.value).toBe(3);
  });

  it('rejects truncated >2.5x mcap OCR rows while keeping valid amounts and SME portion disclosures', () => {
    const badDoc = makeDoc('PRICE_BAND_AD', 'ad_bad_mcap.pdf');
    const badPg = makePage(
      1,
      [
        'PRICE BAND: ₹100 TO ₹110 PER EQUITY SHARE',
        '(₹ in million)',
        'Post Offer Market Capitalisation of the Company 45.67 1,00,000.00',
        'QIB PORTION NOT MORE THAN 50.00% OF THE NET ISSUE',
        'INDIVIDUAL INVESTOR PORTION NOT LESS THAN 35.00% OF THE NET ISSUE',
        'NON-INSTITUTIONAL PORTION NOT LESS THAN 15.00% OF THE NET ISSUE',
      ],
      'ocr',
    );
    const badCtx = extractDocument(badDoc, { docId: badDoc.docId, pages: [badPg], printedPageIndex: {}, sections: [], warnings: [] });
    expect(badCtx.out.find((c) => c.fieldKey === 'val.mcapAtFloor')).toBeUndefined();
    expect(badCtx.out.find((c) => c.fieldKey === 'val.mcapAtCap')).toBeUndefined();
    expect(badCtx.out.find((c) => c.fieldKey === 'issue.qibPortionPct')?.value).toBe(50);
    expect(badCtx.out.find((c) => c.fieldKey === 'issue.retailPortionPct')?.value).toBe(35);
    expect(badCtx.out.find((c) => c.fieldKey === 'issue.niiPortionPct')?.value).toBe(15);

    // Valid floor/cap mcap ratio is kept even when adjacent share count column was OCR-truncated
    const goodDoc = makeDoc('PRICE_BAND_AD', 'ad_good_mcap.pdf');
    const goodPg = makePage(
      1,
      [
        'PUBLIC OFFER OF EQUITY SHARES OF FACE VALUE OF ₹10 EACH BY DEMO MANUFACTURING LIMITED IN ACCORDANCE WITH SEBI ICDR REGULATIONS',
        'PRICE BAND: ₹100 TO ₹110 PER EQUITY SHARE',
        '(₹ in million)',
        'Post Offer Market Capitalisation of the Company 34.567 10,000.00 100,000,000 11,000.00',
      ],
      'ocr',
    );
    const goodCtx = extractDocument(goodDoc, { docId: goodDoc.docId, pages: [goodPg], printedPageIndex: {}, sections: [], warnings: [] });
    expect(goodCtx.out.find((c) => c.fieldKey === 'val.mcapAtFloor')?.value).toBe(10_000_000_000);
    expect(goodCtx.out.find((c) => c.fieldKey === 'val.mcapAtCap')?.value).toBe(11_000_000_000);
  });

  it('handles double-dot (i.c..) and displaced "allocated" prose and ocrBlock third-pass rescue', () => {
    const doc = makeDoc('ANCHOR_ALLOCATION', 'anchor_block.pdf');
    const p1 = makePage(
      1,
      [
        'finalized allocation of 1,00,000 Equity Shares, to Anchor Investors at Anchor Investor Allocation Price of Rs. 50 per Equity Share',
        'Out of the total allocation of 1,00,000 Equity Shares to Anchor Investors, 60,000 Equity Shares (i.e. 60.00% of the total allocation to Anchor allocated Investors) were to 2 domestic Mutual Funds.',
        'Out of the total allocation of 1,00,000 Equity Shares to Anchor Investors, 15,000 Equity Shares (i.c.. 15.00% of the total allocation to Anchor Investors) were allocated to 1 Life Insurance Company.',
        'TOTAL garbled',
      ],
      'ocr',
    );
    const blk = makePage(
      1,
      [
        '1. Alpha Fund 60,000 60.00% 50 30,00,000.00',
        '2. Beta Insurer 40,000 40.00% 50 20,00,000.00',
        'TOTAL 1,00,000 100.00% 50,00,000.00',
      ],
      'ocr',
    );
    p1.ocrBlock = { lines: blk.lines, text: blk.text };
    const ctx = extractDocument(doc, { docId: doc.docId, pages: [p1], printedPageIndex: {}, sections: [], warnings: [] });
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.mfShares')?.value).toBe(60_000);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.mfPct')?.value).toBe(60);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.insuranceShares')?.value).toBe(15_000);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.insurancePct')?.value).toBe(15);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.investorCount')?.value).toBe(2);
    expect(ctx.out.find((c) => c.fieldKey === 'anchor.allocations')?.notes?.some((n) => n.includes('third pass'))).toBe(true);
  });
});

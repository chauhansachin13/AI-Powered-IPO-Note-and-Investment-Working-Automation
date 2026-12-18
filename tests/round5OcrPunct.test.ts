// Synthetic tests for Round 5 adaptive 300-DPI Dual-View OCR, punctuation repair,
// multi-scale ROVER fusion, and promoter/NBFC completeness guards.

import { describe, expect, it } from 'vitest';
import {
  fuseScaledOcrReadings,
  medianDigitHeightPx,
  repairOcrNumericPunctuation,
  repairOcrPagePunctuation,
} from '../src/engine/ocr/punct';
import { thinRuleOptionsForWidth } from '../src/engine/ocr/preprocess';
import { extractRhp } from '../src/engine/extract/rhp';
import { newContext } from '../src/engine/extract/common';
import type { OcrPage } from '../src/engine/platform';
import type { Line, ParsedDocument, ParsedPage, SourceDocument } from '../src/engine/types';

function makeOcrPage(words: { text: string; conf: number; x0: number; y0: number; x1: number; y1: number }[], width = 2600, height = 3900): OcrPage {
  return {
    width,
    height,
    confidence: 88,
    text: words.map((w) => w.text).join(' '),
    lines: [
      {
        text: words.map((w) => w.text).join(' '),
        conf: 88,
        x0: Math.min(...words.map((w) => w.x0)),
        y0: Math.min(...words.map((w) => w.y0)),
        x1: Math.max(...words.map((w) => w.x1)),
        y1: Math.max(...words.map((w) => w.y1)),
        words,
      },
    ],
  };
}

describe('Round 5: post-OCR numeric punctuation repair', () => {
  it('repairs mathematically impossible comma/dot confusions while preserving affixes', () => {
    expect(repairOcrNumericPunctuation('1.234.567')).toBe('1,234,567');
    expect(repairOcrNumericPunctuation('12,34.567.00')).toBe('12,34,567.00');
    expect(repairOcrNumericPunctuation('12,34.000')).toBe('12,34,000');
    expect(repairOcrNumericPunctuation('123.456,78')).toBe('123,456.78');
    expect(repairOcrNumericPunctuation('89,012,34')).toBe('89,012.34');
    expect(repairOcrNumericPunctuation('2,44.,55,000')).toBe('2,44,55,000');
    expect(repairOcrNumericPunctuation('₹12,34.000')).toBe('₹12,34,000');
    expect(repairOcrNumericPunctuation('89,012,34%')).toBe('89,012.34%');
  });

  it('leaves dates, section numbers, identifiers, and valid figures untouched', () => {
    for (const s of ['12.10.2026', '1.2.3', '2.1.4', '1,234.56', 'U12345MH2020PLC123456', '12,34,567', '0.456', '98.76%']) {
      expect(repairOcrNumericPunctuation(s)).toBe(s);
    }
  });

  it('repairs numeric tokens inside an OcrPage without mutating non-numeric tokens', () => {
    const p = makeOcrPage([
      { text: 'Shares', conf: 95, x0: 10, y0: 10, x1: 60, y1: 28 },
      { text: '1.234.567', conf: 65, x0: 70, y0: 10, x1: 150, y1: 28 },
      { text: '12.10.2026', conf: 92, x0: 160, y0: 10, x1: 240, y1: 28 },
    ]);
    const out = repairOcrPagePunctuation(p);
    expect(out.lines[0].words.map((w) => w.text)).toEqual(['Shares', '1,234,567', '12.10.2026']);
    expect(out.text).toBe('Shares 1,234,567 12.10.2026');
  });
});

describe('Round 5: adaptive 300-DPI Dual-View helpers', () => {
  it('scales thin-rule parameters proportionally with render width', () => {
    expect(thinRuleOptionsForWidth(2600)).toEqual({ minHorizontal: 55, minVertical: 55, darkThreshold: 175, maxThickness: 4 });
    expect(thinRuleOptionsForWidth(3900)).toEqual({ minHorizontal: 83, minVertical: 83, darkThreshold: 175, maxThickness: 6 });
  });

  it('computes median pure-digit height and requires at least 5 numeric tokens', () => {
    const tiny = makeOcrPage([14, 16, 16, 17, 18].map((h, i) => ({ text: String(100 + i), conf: 85, x0: i * 40, y0: 10, x1: i * 40 + 30, y1: 10 + h })));
    expect(medianDigitHeightPx(tiny)).toBe(16);
    const few = makeOcrPage([14, 15, 16].map((h, i) => ({ text: String(10 + i), conf: 85, x0: i * 40, y0: 10, x1: i * 40 + 30, y1: 10 + h })));
    expect(medianDigitHeightPx(few)).toBe(0);
  });

  it('fuses scaled and base OCR readings by pivoting on scaled and preferring strictly higher base confidence', () => {
    const base = makeOcrPage([
      { text: '12,345', conf: 96, x0: 100, y0: 100, x1: 160, y1: 116 },
      { text: '67,899', conf: 70, x0: 200, y0: 100, x1: 260, y1: 116 },
    ]);
    const scaled = makeOcrPage(
      [
        { text: '12,348', conf: 80, x0: 150, y0: 150, x1: 240, y1: 174 }, // base conf 96 > 80 + 8 -> pick base
        { text: '67,890', conf: 89, x0: 300, y0: 150, x1: 390, y1: 174 }, // scaled wins
        { text: '99.50', conf: 84, x0: 450, y0: 150, x1: 525, y1: 174 }, // dropped at 2600px -> kept!
      ],
      3900,
      5850,
    );
    const fused = fuseScaledOcrReadings(base, scaled, 1.5);
    expect(fused.width).toBe(2600);
    expect(fused.lines[0].words.map((w) => w.text)).toEqual(['12,345', '67,890', '99.50']);
    expect(fused.lines[0].words[2].x0).toBeCloseTo(300, 3);
    expect(fused.lines[0].words[2].x1).toBeCloseTo(350, 3);
  });
});

describe('Round 5: promoter sub-heading guard & NBFC single-object noteAbsent', () => {
  const makeLine = (y: number, text: string): Line => {
    const words = text.split(/\s+/).filter(Boolean);
    let x = 40;
    const cells = words.map((w) => {
      const c = { text: w, x0: x, x1: x + w.length * 5, y, h: 9 };
      x += w.length * 5 + 8;
      return c;
    });
    return { y, x0: 40, x1: x, h: 9, text, cells };
  };
  const makePage = (pageNo: number, texts: string[], section: string): ParsedPage => {
    const lines = texts.map((t, i) => makeLine(740 - i * 14, t));
    return { pageNo, printedPage: String(pageNo), width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
  };
  const doc: SourceDocument = {
    docId: 'syn-rhp',
    fileName: 'Synthetic_RHP.pdf',
    docType: 'RHP',
    title: 'Synthetic RHP',
    versionLabel: '',
    versionDate: null,
    sourceOwner: '',
    confidentiality: 'PUBLIC',
    checksumSha256: '',
    sizeBytes: 0,
    mediaType: 'application/pdf',
    ingestedAt: '2026-12-18T10:00:00+05:30',
    ingestedBy: 'u',
    pageCount: 3,
    ocrPages: [],
    hierarchyRank: 1,
  };

  it('does not override Table (A) Promoters and Promoter Group with a narrowed Promoters-only sub-table', () => {
    const p1 = makePage(1, ['7. Details of Shareholding of our Promoters, members of our Promoter Group and Selling Shareholders', '(i) Equity Shareholding of the Promoters', 'Total 12,345,678 65.00'], 'CAPITAL STRUCTURE');
    const p2 = makePage(2, ['Shareholding pattern', '(A) Promoters and Promoter Group 15,000,000 78.95'], 'CAPITAL STRUCTURE');
    const p3 = makePage(3, ['Our Company proposes to utilize the Net Proceeds from the Fresh Issue towards augmenting our Company\'s Tier I capital base to meet future capital requirements.'], 'OBJECTS OF THE OFFER');
    const parsed: ParsedDocument = { docId: doc.docId, pages: [p1, p2, p3], printedPageIndex: {}, sections: [], outline: [], warnings: [] };
    const ctx = newContext(doc, parsed);
    extractRhp(ctx);
    const pct = ctx.out.filter((c) => c.fieldKey === 'cap.promoterPrePct');
    expect(pct.every((c) => !/65\.00/.test(String(c.value)))).toBe(true);
    expect((ctx.fieldNotes ?? []).some((n) => n.keys.includes('objects.freshIssueUse'))).toBe(true);
  });
});

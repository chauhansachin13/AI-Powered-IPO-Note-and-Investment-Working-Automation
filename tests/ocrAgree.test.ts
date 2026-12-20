// WP8: a scanned page is read twice (Tesseract modes 4 and 11) and the figures compared by their
// place on the page (src/engine/ocr/agree.ts). A value read from a figure the two readings disagree
// on carries a doubt naming both, so a person sees both before it is used. Made-up pages and
// figures only.

import { describe, expect, it } from 'vitest';
import { compareReadings, comparedFigure, figureOf, readingsOf, withSecondFigures } from '../src/engine/ocr/agree';
import { RUPEE_SECOND_READING_LANG } from '../src/engine/ocr/settings';
import { setPlatform, type OcrLine, type OcrPage, type OcrWord, type Platform } from '../src/engine/platform';
import { parsePdf } from '../src/engine/pdf/load';
import { newContext, ocrReadingDoubts } from '../src/engine/extract/common';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { flagDoubtful } from '../src/engine/resolve/plausibility';
import type { Candidate, FieldRecord, Line, ParsedPage, SourceDocument } from '../src/engine/types';

const word = (text: string, x0: number, y0 = 100, w = 90, conf = 90): OcrWord => ({
  text,
  conf,
  x0,
  y0,
  x1: x0 + w,
  y1: y0 + 30,
  symbols: [...text].map((c, i) => ({ text: c, conf: i === 0 ? 90 : 99 })),
});
const line = (words: OcrWord[]): OcrLine => ({ text: words.map((w) => w.text).join(' '), conf: 90, x0: Math.min(...words.map((w) => w.x0)), y0: Math.min(...words.map((w) => w.y0)), x1: Math.max(...words.map((w) => w.x1)), y1: Math.max(...words.map((w) => w.y1)), words });
const pageOf = (lines: OcrLine[]): OcrPage => ({ width: 2000, height: 3000, confidence: 90, text: lines.map((l) => l.text).join('\n'), lines });

describe('two OCR readings of a scanned page, compared figure by figure', () => {
  it('marks each figure of the first reading as agreed, read otherwise, or not read by the second', () => {
    const first = pageOf([line([word('Lot', 100), word('4,312', 200), word('shares', 300), word('83.17', 400), word('2.46%', 500)])]);
    // the second reading splits one figure in two words, reads another differently and misses the third
    const second = pageOf([line([word('Lot', 100), word('4,3', 200, 100, 40), word('12', 242, 100, 48), word('shares', 300), word('88.17', 400)])]);
    const c = compareReadings(first, second);
    expect([c.agreed, c.differ, c.alone]).toEqual([1, 1, 1]);
    const [lot, , pe, share] = [c.page.lines[0].words[1], c.page.lines[0].words[2], c.page.lines[0].words[3], c.page.lines[0].words[4]];
    expect(lot).toMatchObject({ text: '4,312', agreed: true });
    expect(pe).toMatchObject({ text: '83.17', second: '88.17' });
    expect(share).toMatchObject({ text: '2.46%', second: '' });
    // words without a digit are left as they were, and the first reading's text is not changed
    expect(c.page.lines[0].words[0]).toEqual(first.lines[0].words[0]);
    expect(c.page.lines.map((l) => l.words.map((w) => w.text))).toEqual(first.lines.map((l) => l.words.map((w) => w.text)));
    expect(readingsOf(c.page)).toEqual({ differ: [{ first: '83.17', second: '88.17' }, { first: '2.46%', second: '' }], agreed: ['4,312'] });
  });

  it('counts a figure as agreed when the second reading for rupee signs corrected it to what the sparse reading gave', () => {
    const c = compareReadings(pageOf([line([word('3105', 100), word('3111', 300)])]), pageOf([line([word('₹105', 100), word('₹112', 300)])]));
    expect(c.differ).toBe(2);
    // the rupee reading puts right both first words; the sparse reading gave the first of them
    const fixed = { ...c.page, lines: c.page.lines.map((l) => ({ ...l, words: l.words.map((w) => ({ ...w, text: w.text.replace(/^3/, '₹') })) })) };
    expect(readingsOf(fixed)).toEqual({ differ: [{ first: '₹111', second: '₹112' }], agreed: ['105'] });
  });

  it('tells another figure from the same one with its rupee sign or separators read otherwise, and from a part of it', () => {
    // the same figure
    for (const [a, b] of [['₹348', '3348'], ['₹348', '%348'], ['₹348', '¥348'], ['348', 'T348'], ['348', '03348'], ['₹6', '76'], ['6', 'ABCD6'], ['3,60,000', '360,000'], ['5,417,615,000', '5,417,615.000'], ['(4,312)', '4,312.']])
      expect(comparedFigure(a, b), `${a} / ${b}`).toBe('same');
    // a part of it: the second says nothing about the rest
    for (const [a, b] of [['348', '3'], ['5,417,615', '417'], ['2,41,76,193', '41,76,193'], ['4,312', '']]) expect(comparedFigure(a, b), `${a} / ${b}`).toBe('partial');
    // another figure: a digit, or the place of the decimal point
    for (const [a, b] of [['6,071.48', '6,081.48'], ['806,512.37', '$06,572.37'], ['3.17', '317'], ['2,41,76,193', '2,47,76,193'], ['348', '3480']])
      expect(comparedFigure(a, b), `${a} / ${b}`).toBe('differ');
  });

  it('compares figures without a rupee sign, brackets or trailing punctuation', () => {
    expect(['₹4,312', 'Rs.4,312', '(4,312)', '4,312.', '4,312,'].map(figureOf)).toEqual(['4,312', '4,312', '4,312', '4,312', '4,312']);
    const c = compareReadings(pageOf([line([word('₹4,312', 100)])]), pageOf([line([word('4,312.', 100)])]));
    expect(c.agreed).toBe(1);
  });
});

// One scanned page for the page loader: the second reading (sparse text) reads one figure otherwise.
function fakePlatform(opts: { sparseFails?: boolean; english?: string[] } = {}) {
  const calls: { lang: string; layout?: string }[] = [];
  const texts = opts.english ?? ['PRICE', 'BAND:', '3412', 'TO', '433', 'Lot', '61'];
  const p: Platform = {
    pdfjs: { getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale }), getTextContent: async () => ({ items: [] }) }) }) }) },
    renderPage: async () => ({ image: { masked: false }, width: 1000, height: 1400 }),
    keepRegions: async () => ({ masked: true }),
    ocr: async (image: unknown, lang: string, o) => {
      calls.push({ lang, ...(o?.layout ? { layout: o.layout } : {}) });
      const masked = !!(image as { masked?: boolean }).masked;
      if (lang === RUPEE_SECOND_READING_LANG) return pageOf([line([word('र412', 340)])]);
      if (o?.layout === 'sparse' && !masked) {
        if (opts.sparseFails) throw new Error('made-up failure');
        return pageOf([line(texts.map((t, i) => word(t === '61' ? '51' : t, 100 + i * 120)))]);
      }
      return pageOf([line(texts.map((t, i) => word(t, 100 + i * 120)))]);
    },
  };
  setPlatform(p);
  return calls;
}

describe('the second reading in the page loader', () => {
  it('reads each scanned page twice, keeps the first reading as the text, and records where the two differ', async () => {
    const calls = fakePlatform();
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(calls).toEqual([{ lang: 'eng' }, { lang: 'eng', layout: 'sparse' }, { lang: RUPEE_SECOND_READING_LANG, layout: 'sparse' }]);
    const p = d.pages[0];
    // the rupee sign is put right after the comparison, and the readers see the corrected word
    expect(p.text).toContain('₹412');
    expect(p.text).toContain('Lot 61');
    expect(p.ocrReadings).toMatchObject({ differ: [{ first: '61', second: '51' }], agreed: ['₹412', '433'].map(figureOf) });
    // the disputed figure's place on the page, in the page's own units, as the cell that holds it
    const box = p.ocrReadings!.differ[0].box!;
    const cell = p.lines.flatMap((l) => l.cells).find((c) => c.text.includes('61'))!;
    expect(box[0]).toBeGreaterThanOrEqual(cell.x0 - 0.01);
    expect(box[2]).toBeLessThanOrEqual(cell.x1 + 0.01);
    expect(box[1]).toBeCloseTo(cell.y, 1);
    expect(box[3] - box[1]).toBeCloseTo(cell.h, 1);
    expect(d.warnings).toEqual([]);
  });

  it('keeps the page as first read, with a warning, when the second reading fails, and makes none for a page without figures', async () => {
    fakePlatform({ sparseFails: true });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(d.pages[0].text).toContain('Lot 61');
    expect(d.pages[0].ocrReadings).toBe(null);
    expect(d.warnings).toEqual(['The second OCR reading of the figures failed on page 1: made-up failure']);
    const calls = fakePlatform({ english: ['Made-up', 'notice', 'without', 'figures'] });
    const e = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(calls).toEqual([{ lang: 'eng' }]);
    expect(e.pages[0].ocrReadings).toEqual({ differ: [], agreed: [], changed: [], settled: 5 });
  });

  it('reads a page once when the caller turns the second reading off, and says the page was not compared', async () => {
    const calls = fakePlatform();
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto', ocrTwice: false });
    expect(calls).toEqual([{ lang: 'eng' }, { lang: RUPEE_SECOND_READING_LANG, layout: 'sparse' }]);
    expect(d.pages[0].text).toContain('₹412');
    expect(d.pages[0].ocrReadings).toBe(null);
    expect(d.warnings).toEqual([]);
  });
});

function documentOf(docId: string, docType: SourceDocument['docType'], rank: number): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [1], hierarchyRank: rank,
  };
}
const textLine = (y: number, text: string): Line => ({ y, x0: 40, x1: 40 + text.length * 5, h: 9, text, cells: [{ text, x0: 40, x1: 40 + text.length * 5, y, h: 9, conf: 90 }] });
const scanned = (lines: Line[], readings: ParsedPage['ocrReadings']): ParsedPage => ({ pageNo: 1, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'ocr', ocrConfidence: 90, ocrEngine: 'local', ocrReadings: readings, section: null });

describe('a value read from a figure the two readings disagree on', () => {
  const read = (readings: ParsedPage['ocrReadings']) => {
    const doc = documentOf('ad', 'PRICE_BAND_AD', 2);
    const page = scanned([textLine(740, 'Made-up Limited'), textLine(724, 'PRICE BAND: ₹412 TO ₹433 PER EQUITY SHARE OF FACE VALUE OF ₹2 EACH.')], readings);
    const ctx = newContext(doc, { docId: doc.docId, pages: [page], printedPageIndex: {}, sections: [], warnings: [] });
    extractPriceBandAd(ctx);
    return (key: string) => ctx.out.find((c) => c.fieldKey === key)!;
  };

  it('carries a doubt naming both readings; the other figures of the same line do not', () => {
    const get = read({ differ: [{ first: '₹433', second: '₹438' }], agreed: ['412', '2'] });
    expect(get('issue.priceBandHigh').doubts).toEqual([{ rule: 'ocr-readings-differ', text: 'The two OCR readings of page 1 differ on this figure: "₹433" and "₹438". Check it on the page image' }]);
    expect(get('issue.priceBandLow').doubts).toBeUndefined();
    // a figure the second reading did not read at all is not doubted (the first reading is mostly right there)
    expect(read({ differ: [{ first: '₹412', second: '' }], agreed: ['433'] })('issue.priceBandLow').doubts).toBeUndefined();
  });

  it('is not doubted when the second reading gives the same figure with its rupee sign read otherwise, or only a part of it', () => {
    expect(read({ differ: [{ first: '₹433', second: '3433' }], agreed: [] })('issue.priceBandHigh').doubts).toBeUndefined();
    expect(read({ differ: [{ first: '₹433', second: '43' }], agreed: [] })('issue.priceBandHigh').doubts).toBeUndefined();
    expect(read({ differ: [{ first: '₹433', second: '₹438' }], agreed: [] })('issue.priceBandHigh').doubts).toHaveLength(1);
    // without the reading's place, a figure the second gives alike elsewhere stands behind it
    const page = scanned([textLine(724, 'Lot 61'), textLine(500, 'Lot 61')], { differ: [{ first: '61', second: '51' }, { first: '₹61', second: '%61' }], agreed: [] });
    expect(ocrReadingDoubts(page, '61', 61, 'pattern')).toEqual([]);
    // and only another figure goes into the page the anchor table is tried on
    const p2 = scanned([textLine(724, 'Lot 61 at ₹433')], { differ: [{ first: '61', second: '6', box: [60, 722, 70, 731] }, { first: '₹433', second: '3433', box: [80, 722, 100, 731] }], agreed: [] });
    expect(withSecondFigures(p2)).toBe(null);
  });

  it('is not doubted when the two readings agree on the figure elsewhere on the page, when the page was read once, or for a value worked out from others', () => {
    expect(read({ differ: [{ first: '₹433', second: '₹438' }], agreed: ['433'] })('issue.priceBandHigh').doubts).toBeUndefined();
    expect(read(null)('issue.priceBandHigh').doubts).toBeUndefined();
    expect(read(undefined)('issue.priceBandHigh').doubts).toBeUndefined();
    const page = scanned([textLine(724, '61 rows')], { differ: [{ first: '61', second: '51' }], agreed: [] });
    expect(ocrReadingDoubts(page, '61 rows', 61, 'derived-in-source')).toEqual([]);
    expect(ocrReadingDoubts(page, '61 rows', 61, 'table')).toHaveLength(1);
    // the figure must give the value: at its own scale, in crore, lakh or million, or as a per cent
    expect(ocrReadingDoubts(page, '61', 610_000_000, 'pattern')).toHaveLength(1);
    expect(ocrReadingDoubts(page, '61', 0.61, 'pattern')).toHaveLength(1);
    expect(ocrReadingDoubts(page, '61', 62, 'pattern')).toEqual([]);
  });

  it('counts only the disputed figures inside the reading\'s place on the page, when both have one', () => {
    // the same figure printed twice; the readings disagree on the lower one only
    const page = scanned([textLine(724, 'Lot 61 shares'), textLine(500, 'Lot 61 shares')], { differ: [{ first: '61', second: '51', box: [60, 500, 70, 509] }], agreed: ['61'] });
    expect(ocrReadingDoubts(page, '61', 61, 'pattern', [40, 498, 105, 509])).toHaveLength(1);
    expect(ocrReadingDoubts(page, '61', 61, 'pattern', [40, 722, 105, 733])).toEqual([]);
    // without the reading's place, the figure the two readings agree on elsewhere is not doubted
    expect(ocrReadingDoubts(page, '61', 61, 'pattern')).toEqual([]);
  });

  it('flags the value for a person when it is the only reading, and not when another source gives the same value', () => {
    const get = read({ differ: [{ first: '₹433', second: '₹438' }], agreed: [] });
    const doubted = get('issue.priceBandHigh');
    const field = (candidates: Candidate[]): FieldRecord =>
      ({ id: 'issue.priceBandHigh', fieldKey: 'issue.priceBandHigh', period: null, status: 'single-source', candidates, primary: candidates[0], value: 433 }) as unknown as FieldRecord;
    const alone = field([doubted]);
    flagDoubtful({ [alone.id]: alone });
    expect([alone.status, alone.flags?.[0].rule]).toEqual(['low-confidence', 'ocr-readings-differ']);
    const other = { ...doubted, id: 'nse/issue.priceBandHigh/0', doubts: undefined, method: 'pattern' } as Candidate;
    const backed = field([doubted, other]);
    flagDoubtful({ [backed.id]: backed });
    expect([backed.status, backed.flags]).toEqual(['single-source', undefined]);
  });
});

// Figures on a scanned page put right by their written form, by a choice between the two readings, or
// by a third reading of the place (src/engine/ocr/figureForm.ts, EVALUATION.md section 17). Made-up
// pages and figures only.

import { describe, expect, it } from 'vitest';
import {
  FIGURE_RULES_VERSION,
  formChange,
  readingsTie,
  repairedFigure,
  secondReadingWins,
  separatorRepairs,
  settleFigures,
  splitFigure,
  thirdReadingSides,
  wellFormedFigure,
} from '../src/engine/ocr/figureForm';
import { setPlatform, type OcrLine, type OcrPage, type OcrWord, type Platform } from '../src/engine/platform';
import { parsePdf } from '../src/engine/pdf/load';
import { newContext, ocrChangeNotes, ocrReadingDoubts } from '../src/engine/extract/common';
import { extractPriceBandAd } from '../src/engine/extract/priceBandAd';
import { RUPEE_SECOND_READING_LANG } from '../src/engine/ocr/settings';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { resolveFields } from '../src/engine/resolve/reconcile';
import type { Candidate, Line, ParsedPage, SourceDocument } from '../src/engine/types';

const word = (text: string, x0: number, extra: Partial<OcrWord> = {}): OcrWord => ({ text, conf: 90, x0, y0: 100, x1: x0 + 90, y1: 130, ...extra });
const line = (words: OcrWord[]): OcrLine => ({ text: words.map((w) => w.text).join(' '), conf: 90, x0: Math.min(...words.map((w) => w.x0)), y0: 100, x1: Math.max(...words.map((w) => w.x1)), y1: 130, words });
const pageOf = (lines: OcrLine[]): OcrPage => ({ width: 2000, height: 3000, confidence: 90, text: lines.map((l) => l.text).join('\n'), lines });

describe('the written form of a figure', () => {
  it('takes digits grouped the Western or the Indian way, or not at all, with at most one decimal point', () => {
    for (const f of ['12,345,678', '1,23,45,678', '4,318', '12345', '12.5', '1,234.56', '0.1234', '98,76,543.21'])
      expect(wellFormedFigure(f), f).toBe(true);
    // a point among the groups, three decimals after grouped digits, a group of two at the end, two points
    for (const f of ['1,23.456', '4,318.276', '1,234,56', '1.23,456', '12.34.567', '27,61', '1,23,4567', 'C514', ''])
      expect(wellFormedFigure(f), f).toBe(false);
  });

  it('splits a token into what comes before the figure, the figure, and what comes after it', () => {
    expect(splitFigure('(₹2,315.00)')).toEqual({ lead: '(₹', core: '2,315.00', tail: ')' });
    expect(splitFigure('5,00,000/-')).toEqual({ lead: '', core: '5,00,000', tail: '/-' });
    expect(splitFigure('12.75%,')).toEqual({ lead: '', core: '12.75', tail: '%,' });
  });
});

describe('rule 1: a figure written in a form no figure has', () => {
  it('is put right when the fewest swaps of its commas and points give one well-formed figure', () => {
    expect(repairedFigure('2,04.15.618')).toBe('2,04,15,618');
    expect(repairedFigure('3.40,25,000')).toBe('3,40,25,000');
    expect(repairedFigure('18,46.000')).toBe('18,46,000');
    expect(repairedFigure('4,318.276')).toBe('4,318,276');
    expect(repairedFigure('4.512.300')).toBe('4,512,300');
    expect(repairedFigure('₹2,315,00')).toBe('₹2,315.00');
    expect(repairedFigure('(9,07.31,250.00)')).toBe('(9,07,31,250.00)');
    expect(repairedFigure('5,00.000/-')).toBe('5,00,000/-');
  });

  it('leaves a well-formed figure, a date, a reference and a figure that may be cut short as they are', () => {
    for (const t of ['12.50', '1,234.56', '2,04,15,618', '31.03.2025', '31,2025', '7,2026,', '2.5.10', '27,61', '1,23,4567', 'FY2026', 'U12345MH2020PLC123456'])
      expect(repairedFigure(t), t).toBe(null);
    // a comma before the last two digits of grouped digits is the decimal point
    expect(separatorRepairs('12,345,67')).toEqual(['12,345.67']);
  });
});

describe('rule 1: the same digits written as a figure', () => {
  it('is the one repair of the separators, or else the second reading\'s figure when it has the same digits', () => {
    expect(formChange('2,04.15.618', '')).toBe('2,04,15,618');
    expect(formChange('3.68214', '3,68,214')).toBe('3,68,214');
    expect(formChange('C514', '514')).toBe('514');
    expect(formChange('(C514)', '514')).toBe('(514)');
  });

  it('is nothing for a well-formed figure, a date, other digits, or a rupee sign read as a digit', () => {
    expect(formChange('2,140', '2,190')).toBe(null);
    expect(formChange('31.03.2025', '31,03,2025')).toBe(null);
    expect(formChange('W030', '10.30')).toBe(null);
    expect(formChange('¥520', '7520')).toBe(null);
  });
});

describe('rule 2: the two readings give other digits and only one is a well-formed figure', () => {
  it('takes the second reading when the first is not written as a figure and the second is', () => {
    expect(secondReadingWins('W030', '10.30')).toBe(true);
    expect(secondReadingWins('1,2B,456', '1,28,456')).toBe(true);
  });

  it('keeps the first when both are figures, when it is a date or a reference, when the digits are the same, or when the second only adds a rupee sign read as a digit', () => {
    // the same digits written otherwise are a change of form, for rule 1 and its third reading
    expect(secondReadingWins('C514', '514')).toBe(false);
    expect(secondReadingWins('3.68214', '3,68,214')).toBe(false);
    expect(secondReadingWins('2,140', '2,190')).toBe(false);
    expect(secondReadingWins('31.03.2025', '31,03,2025')).toBe(false);
    expect(secondReadingWins('12-13', '1213')).toBe(false);
    expect(secondReadingWins('¥520', '7520')).toBe(false);
    // the second has far fewer digits: a part of the figure
    expect(secondReadingWins('4.97,1385', '497')).toBe(false);
  });
});

describe('rule 3: both readings are figures and they differ', () => {
  it('is a tie only for other figures, not the same digits with other separators', () => {
    expect(readingsTie('2,315', '2,375')).toBe(true);
    expect(readingsTie('1600', '15.00')).toBe(true);
    expect(readingsTie('1700', '17.00')).toBe(false);
    expect(readingsTie('61', '51')).toBe(false);
  });

  it('is decided by a third reading only when it gives one of the two figures exactly', () => {
    expect(thirdReadingSides('2,315', '2,375', '2,375')).toBe('second');
    expect(thirdReadingSides('2,315', '2,375', '2,315')).toBe('first');
    expect(thirdReadingSides('2,315', '2,375', '2,395')).toBe(null);
    // the same digits with the point elsewhere is not the same figure
    expect(thirdReadingSides('1600', '15.00', '1500')).toBe(null);
    // a rupee sign read in front of the figure
    expect(thirdReadingSides('412', '472', '7472')).toBe('second');
    expect(thirdReadingSides('412', '472', '')).toBe(null);
  });
});

describe('the rules on a page of the first reading', () => {
  const page = () =>
    pageOf([
      line([word('Equity', 100), word('4,318.276', 200, { second: '4,318,276' }), word('shares', 300)]),
      line([word('Cap', 100), word('C514', 200, { second: '514' }), word('Floor', 300), word('2,315', 400, { second: '2,375' })]),
      line([word('Total', 100), word('18,46.000', 200, { agreed: true }), word('7,331', 300, { second: '7,881' })]),
      line([word('Lot', 100), word('61', 200, { agreed: true })]),
    ]);

  it('puts right what the rules decide, says why, and leaves the rest marked as it was', async () => {
    const asked: string[] = [];
    const third: Record<string, string> = { '4,318.276': '4,318,276', C514: '₹514', '2,315': '2,375', '18,46.000': '18,46,000' };
    const { page: p, changes } = await settleFigures(page(), 3, async (w) => {
      asked.push(w.text);
      return third[w.text] ?? '7,391';
    });
    expect(p.lines.map((l) => l.text)).toEqual(['Equity 4,318,276 shares', 'Cap 514 Floor 2,375', 'Total 18,46,000 7,331', 'Lot 61']);
    expect(changes.map((c) => [c.read, c.as, c.kind])).toEqual([
      ['4,318.276', '4,318,276', 'confirmed'],
      ['C514', '514', 'confirmed'],
      ['2,315', '2,375', 'chosen'],
      ['18,46.000', '18,46,000', 'repaired'],
    ]);
    // a third reading is asked for each change of form and each tie
    expect(asked).toEqual(['4,318.276', 'C514', '2,315', '18,46.000', '7,331']);
    // all three readings give the same digits: a note; only the third gives the figure: a doubt
    expect(changes[0].text).toBe('The OCR read "4,318.276" on page 3, which is not written as a figure; the second reading gives "4,318,276" and a third reading of the place gives 4,318,276, so 4,318,276 is used.');
    expect(changes[3].text).toBe('The OCR read "18,46.000" on page 3, which is not written as a figure; a third reading of the place gives 18,46,000, so 18,46,000 is used. Check it on the page image');
    expect(changes[2].text).toBe('The two OCR readings of page 3 differ on this figure: "2,315" and "2,375"; a third reading of the place gives "2,375", so 2,375 is used. Check it on the page image');
    // the changed figures lose their mark: the change carries the doubt
    expect(p.lines[0].words[1]).toMatchObject({ text: '4,318,276' });
    expect(p.lines[0].words[1].second).toBeUndefined();
    expect(p.lines[1].words[3].second).toBeUndefined();
    // the tie the third reading did not settle keeps both readings, for the doubt that names them
    expect(p.lines[2].words[2]).toMatchObject({ text: '7,331', second: '7,881' });
    expect(p.lines[3]).toEqual(page().lines[3]);
  });

  it('changes no form and settles no tie without a third reading', async () => {
    const { page: p, changes } = await settleFigures(page(), 3);
    expect(p.lines[1].words[3]).toMatchObject({ text: '2,315', second: '2,375' });
    expect(p.lines[0].words[1]).toMatchObject({ text: '4,318.276', second: '4,318,276' });
    expect(changes).toEqual([]);
  });

  it('takes a second reading with other digits by its form alone', async () => {
    const one = () => pageOf([line([word('Lot', 100), word('W030', 200, { second: '10.30' })])]);
    const { page: p, changes } = await settleFigures(one(), 4, async () => null);
    expect(p.lines[0].text).toBe('Lot 10.30');
    expect(changes.map((c) => [c.read, c.as, c.kind])).toEqual([['W030', '10.30', 'chosen']]);
  });

  it('repairs the form of a figure both readings gave alike only when a third reading gives the repaired figure', async () => {
    // both readings can make the same misreading of a digit: their agreement does not show the digits are right
    const one = () => pageOf([line([word('Total', 100), word('1.74,36,000', 200, { agreed: true })])]);
    const refused = await settleFigures(one(), 2, async () => '1,79,36,000');
    expect(refused.page.lines[0].text).toBe('Total 1.74,36,000');
    expect(refused.changes).toEqual([]);
    expect((await settleFigures(one(), 2)).changes).toEqual([]);
    const taken = await settleFigures(one(), 2, async () => '1,74,36,000');
    expect(taken.changes.map((c) => [c.as, c.kind])).toEqual([['1,74,36,000', 'repaired']]);
    expect(taken.changes[0].text).toMatch(/a third reading of the place gives 1,74,36,000/);
  });
});

// One scanned page for the page loader, as in tests/ocrAgree.test.ts, with a platform that can cut out a figure.
function fakePlatform(third: ((x0: number) => string) | Error) {
  const calls: { lang: string; layout?: string }[] = [];
  const p: Platform = {
    pdfjs: { getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale }), getTextContent: async () => ({ items: [] }) }) }) }) },
    renderPage: async () => ({ image: { cut: false }, width: 1000, height: 1400 }),
    keepRegions: async () => ({ masked: true }),
    cutOut: async (_image, box) => ({ cut: true, x0: box.x0 }),
    ocr: async (image: unknown, lang: string, o) => {
      calls.push({ lang, ...(o?.layout ? { layout: o.layout } : {}) });
      if (lang === RUPEE_SECOND_READING_LANG) return pageOf([]);
      if (o?.layout === 'line') {
        if (third instanceof Error) throw third;
        return pageOf([line([word(third((image as { x0: number }).x0), 10)])]);
      }
      const texts = o?.layout === 'sparse' ? ['PRICE', 'BAND', '2,375', 'TO', '2,450.00', 'Lot', '6'] : ['PRICE', 'BAND', '2,315', 'TO', '2,450,00', 'Lot', '6'];
      return pageOf([line(texts.map((t, i) => word(t, 100 + i * 120)))]);
    },
  };
  setPlatform(p);
  return calls;
}

describe('the rules in the page loader', () => {
  it('reads a disputed figure a third time, uses the figure two readings give, and records each change', async () => {
    // the third reading of each place: the floor price and the second figure, as printed
    const calls = fakePlatform((x0) => (x0 < 450 ? '2,375' : '2,450.00'));
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(calls).toContainEqual({ lang: 'eng', layout: 'line' });
    const p = d.pages[0];
    expect(p.text).toContain('PRICE BAND 2,375 TO 2,450.00');
    expect(p.ocrReadings?.settled).toBe(FIGURE_RULES_VERSION);
    expect(p.ocrReadings?.changed?.map((c) => [c.read, c.as, c.kind])).toEqual([
      ['2,315', '2,375', 'chosen'],
      ['2,450,00', '2,450.00', 'confirmed'],
    ]);
    // each change has its place on the page, in the page's own units
    const cell = p.lines.flatMap((l) => l.cells).find((c) => c.text.includes('2,375'))!;
    const box = p.ocrReadings!.changed![0].box!;
    expect(box[0]).toBeGreaterThanOrEqual(cell.x0 - 0.01);
    expect(box[2]).toBeLessThanOrEqual(cell.x1 + 0.01);
    // the chosen figure is not also listed as a disagreement
    expect(p.ocrReadings?.differ.map((x) => x.first)).not.toContain('2,315');
  });

  it('keeps the first reading when the third reading fails, and says so', async () => {
    fakePlatform(new Error('made-up failure'));
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(d.pages[0].text).toContain('PRICE BAND 2,315 TO');
    expect(d.warnings.some((w) => w.startsWith('The third OCR reading of disputed figures failed on page 1'))).toBe(true);
    expect(d.pages[0].ocrReadings?.differ.map((x) => [x.first, x.second])).toContainEqual(['2,315', '2,375']);
  });
});

function documentOf(docId: string, docType: SourceDocument['docType']): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 1, ocrPages: [1], hierarchyRank: 2,
  };
}
const textLine = (y: number, text: string): Line => ({ y, x0: 40, x1: 40 + text.length * 5, h: 9, text, cells: [{ text, x0: 40, x1: 40 + text.length * 5, y, h: 9, conf: 90 }] });
const scanned = (lines: Line[], readings: ParsedPage['ocrReadings']): ParsedPage => ({ pageNo: 1, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'ocr', ocrConfidence: 90, ocrEngine: 'local', ocrReadings: readings, section: null });

describe('a value read from a changed figure', () => {
  const read = (readings: ParsedPage['ocrReadings']) => {
    const doc = documentOf('ad', 'PRICE_BAND_AD');
    const page = scanned([textLine(740, 'Made-up Limited'), textLine(724, 'PRICE BAND: ₹412 TO ₹433 PER EQUITY SHARE OF FACE VALUE OF ₹2 EACH.')], readings);
    const ctx = newContext(doc, { docId: doc.docId, pages: [page], printedPageIndex: {}, sections: [], warnings: [] });
    extractPriceBandAd(ctx);
    return (key: string) => ctx.out.find((c) => c.fieldKey === key)!;
  };

  it('carries the doubt of a chosen or repaired figure, and the note of a confirmed one', () => {
    const chosen = 'The two OCR readings of page 1 differ on this figure: "₹438" and "₹433"; a third reading of the place gives "₹433", so ₹433 is used. Check it on the page image';
    const get = read({ differ: [], agreed: ['412', '2'], changed: [{ read: '₹438', as: '₹433', kind: 'chosen', text: chosen }], settled: 5 });
    expect(get('issue.priceBandHigh').doubts).toEqual([{ rule: 'ocr-readings-differ', text: chosen }]);
    expect(get('issue.priceBandLow').doubts).toBeUndefined();
    const repaired = 'The OCR read "₹4.12" on page 1, which is not written as a figure; read as ₹412.';
    expect(read({ differ: [], agreed: [], changed: [{ read: '₹4.12', as: '₹412', kind: 'repaired', text: repaired }], settled: 5 })('issue.priceBandLow').doubts).toEqual([{ rule: 'ocr-figure-repaired', text: repaired }]);
    const confirmed = 'The OCR read "₹4,33" on page 1; the second reading gives "₹433" and a third reading of the place gives 433, so ₹433 is used.';
    const c = read({ differ: [], agreed: [], changed: [{ read: '₹4,33', as: '₹433', kind: 'confirmed', text: confirmed }], settled: 5 })('issue.priceBandHigh');
    expect(c.doubts).toBeUndefined();
    expect(c.notes).toContain(confirmed);
  });

  it('counts only a change inside the reading\'s place, when both have one, and only for the value the figure gives', () => {
    const page = scanned([textLine(724, 'Lot 610 shares'), textLine(500, 'Lot 610 shares')], { differ: [], agreed: [], changed: [{ read: '6l0', as: '610', box: [60, 500, 75, 509], kind: 'chosen', text: 'chosen' }], settled: 5 });
    expect(ocrReadingDoubts(page, '610', 610, 'pattern', [40, 498, 105, 509])).toHaveLength(1);
    expect(ocrReadingDoubts(page, '610', 610, 'pattern', [40, 722, 105, 733])).toEqual([]);
    expect(ocrReadingDoubts(page, '610', 611, 'pattern')).toEqual([]);
    expect(ocrReadingDoubts(page, '610', 610, 'derived-in-source')).toEqual([]);
    expect(ocrChangeNotes(page, '610', 610, 'pattern')).toEqual([]);
  });
});

describe('a misread the figure rules did not put right', () => {
  // the same advertisement scanned in three newspapers, each read by OCR with less than full
  // confidence: two read the offer size alike, the third one digit otherwise (made-up figures)
  const docs = ['ad-1', 'ad-2', 'ad-3'].map((id) => documentOf(id, 'PRICE_BAND_AD'));
  const reading = (docId: string, value: number, method: Candidate['method'], confidence: number): Candidate =>
    ({ id: `${docId}/issue.sizeAtFloor/0`, fieldKey: 'issue.sizeAtFloor', period: null, value, unit: 'INR', rawText: String(value), citation: { docId, fileName: `${docId}.pdf`, page: 1, excerpt: '' }, confidence, method, hierarchyRank: 2 }) as Candidate;

  it('is outvoted by two editions that read the figure alike, and set aside by name', () => {
    const f = resolveFields({ docs, candidates: [reading('ad-1', 5_216_400_000, 'ocr', 0.8), reading('ad-2', 5_216_400_000, 'ocr', 0.8), reading('ad-3', 5_276_400_000, 'ocr', 0.6)], params: DEFAULT_PARAMS }).fields['issue.sizeAtFloor'];
    expect(f.value).toBe(5_216_400_000);
    expect(f.setAside?.find((x) => x.reason === 'ocr-outlier')?.detail).toMatch(/one digit away/);
  });

  it('stays a conflict for a person when it is further than one digit away', () => {
    const f = resolveFields({ docs, candidates: [reading('ad-1', 5_216_400_000, 'ocr', 0.8), reading('ad-2', 5_216_400_000, 'ocr', 0.8), reading('ad-3', 5_876_400_000, 'ocr', 0.6)], params: DEFAULT_PARAMS }).fields['issue.sizeAtFloor'];
    expect(f.setAside ?? []).toEqual([]);
    expect(f.status).toBe('conflict');
  });
});

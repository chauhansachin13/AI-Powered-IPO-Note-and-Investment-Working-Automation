// The rupee sign in OCR text: the English model cannot print it, so a second reading by the Hindi
// model says whether the first character of an amount is the sign (src/engine/ocr/rupee.ts).

import { describe, expect, it } from 'vitest';
import { RUPEE_FIX_CONFIDENCE, RUPEE_MAX_FIRST_CHAR_CONFIDENCE, applyRupeeSecondReading, rupeeCandidate, rupeeCheckRegions } from '../src/engine/ocr/rupee';
import { OCR_SPARSE_SEG_MODE, RUPEE_SECOND_READING_LANG } from '../src/engine/ocr/settings';
import { tesseractToOcrPage } from '../src/engine/ocr/tesseractResult';
import { setPlatform, type OcrLine, type OcrPage, type OcrWord, type Platform } from '../src/engine/platform';
import { parsePdf } from '../src/engine/pdf/load';

/** A word as the OCR gives it: every character read at 99, except the first at `first`. */
const word = (text: string, x0: number, y0 = 100, first = 90, conf = 90, w = 90): OcrWord => ({
  text,
  conf,
  x0,
  y0,
  x1: x0 + w,
  y1: y0 + 30,
  symbols: [...text].map((c, i) => ({ text: c, conf: i === 0 ? first : 99 })),
});
/** The same with no character confidences (an OCR that does not report them). */
const bare = (text: string, x0: number, y0 = 100): OcrWord => ({ text, conf: 90, x0, y0, x1: x0 + 90, y1: y0 + 30 });
const line = (words: OcrWord[]): OcrLine => ({ text: words.map((w) => w.text).join(' '), conf: 90, x0: Math.min(...words.map((w) => w.x0)), y0: Math.min(...words.map((w) => w.y0)), x1: Math.max(...words.map((w) => w.x1)), y1: Math.max(...words.map((w) => w.y1)), words });
const pageOf = (lines: OcrLine[]): OcrPage => ({ width: 2000, height: 3000, confidence: 90, text: lines.map((l) => l.text).join('\n'), lines });

describe('rupee sign: which words are checked', () => {
  it('takes an amount whose first character is one the English model prints for the sign, when it was unsure of it', () => {
    for (const t of ['75,000.00', '3105', '2105', '32', 'T180', '¥163', '%175', '310.00', '245/-', '312.50,']) expect(rupeeCandidate(word(t, 0)), t).toBe(true);
    expect(rupeeCandidate(word('3105', 0, 100, RUPEE_MAX_FIRST_CHAR_CONFIDENCE))).toBe(true);
  });

  it('looks at the character after an opening bracket', () => {
    const w = word('(3180)', 0, 100, 99);
    w.symbols![1].conf = 88;
    expect(rupeeCandidate(w)).toBe(true);
    w.symbols![1].conf = 99;
    expect(rupeeCandidate(w)).toBe(false);
  });

  it('leaves alone a first character the English model was sure of: a real digit nearly always is', () => {
    expect(rupeeCandidate(word('73,535', 0, 100, 99))).toBe(false);
    expect(rupeeCandidate(word('27,50,000', 0, 100, 98))).toBe(false);
    expect(rupeeCandidate(word('3105', 0, 100, RUPEE_MAX_FIRST_CHAR_CONFIDENCE + 1))).toBe(false);
  });

  it('leaves alone a word whose character confidences are missing or do not line up with it', () => {
    expect(rupeeCandidate(bare('3105', 0))).toBe(false);
    expect(rupeeCandidate({ ...word('3105', 0), symbols: [] })).toBe(false);
    expect(rupeeCandidate({ ...word('3105', 0), symbols: [{ text: '31', conf: 50 }, { text: '05', conf: 99 }] })).toBe(false);
    expect(rupeeCandidate({ ...word('3105', 0), symbols: [{ text: '8', conf: 50 }, { text: '1', conf: 99 }, { text: '0', conf: 99 }, { text: '5', conf: 99 }] })).toBe(false);
  });

  it('leaves every other word alone', () => {
    // other first digits, a lone digit, words, dates and codes
    for (const t of ['105', '1,25,000', '5,000.00', '4812.50', '9', '3', 'TO', 'T', '%', '2026-11-30', '3A', 'U74999TG1995PLC020965', '30.11.2026x', '']) expect(rupeeCandidate(word(t, 0, 100, 40)), t).toBe(false);
  });

  it('asks for the whole lines that hold a candidate, a little taller than the line', () => {
    const p = pageOf([line([word('PRICE', 100), word('BAND:', 200), word('3105', 300), word('TO', 400), word('3111', 500)]), line([word('Bid', 100, 300), word('Lot', 200, 300)]), line([word('face', 100, 500), word('value', 200, 500), word('32', 300, 500)]), line([word('73,535', 100, 700, 99), word('shares', 200, 700)])]);
    expect(rupeeCheckRegions(p)).toEqual([
      { x0: 100, y0: 92, x1: 590, y1: 138 },
      { x0: 100, y0: 492, x1: 390, y1: 538 },
    ]);
    expect(rupeeCheckRegions(pageOf([line([word('Bid', 100), word('Lot', 200)])]))).toEqual([]);
  });
});

describe('rupee sign: correcting the English reading from the second one', () => {
  const eng = pageOf([line([word('PRICE', 100), word('BAND:', 200), word('3105', 300), word('TO', 400), word('3111', 500, 100, 91, 25)]), line([word('27,50,000', 100, 300, 99), word('equity', 200, 300), word('shares', 300, 300)]), line([word('face', 100, 500), word('value', 200, 500), word('%10', 300, 500, 85, 95)])]);

  it('replaces the first character where the second reading starts with a rupee sign or the letter it is read as', () => {
    // as the Hindi model reads these places: the sign as "र" or "₹", the digit 1 often lost
    const hin = pageOf([line([bare('र05', 302), { ...bare('रे', 498), x1: 528 }, { ...bare('44', 530), x1: 585 }]), line([bare('27,50,000', 100, 300)]), line([bare('[₹0', 301, 500)])]);
    const { page, changed } = applyRupeeSecondReading(eng, hin);
    expect(changed).toBe(3);
    expect(page.lines[0].text).toBe('PRICE BAND: ₹105 TO ₹111');
    expect(page.lines[2].text).toBe('face value ₹10');
    expect(page.text).toBe('PRICE BAND: ₹105 TO ₹111\n27,50,000 equity shares\nface value ₹10');
  });

  it('keeps the digits of the English reading, not those of the second', () => {
    const hin = pageOf([line([bare('र,500.00', 100)])]);
    const { page } = applyRupeeSecondReading(pageOf([line([word('21,500.00', 100)])]), hin);
    expect(page.lines[0].words[0].text).toBe('₹1,500.00');
  });

  it('does not change a digit the English model was sure of, even when the second reading takes it for the sign', () => {
    // the slip this rule is for: a printed 7 read by the Hindi model as "र"
    const sure = pageOf([line([word('LONG-SHORT', 100), word('FUND', 200), word('73,535', 300, 100, 99, 96), word('1.47%', 400)])]);
    const hin = pageOf([line([bare('र,535', 300)])]);
    const { page, changed } = applyRupeeSecondReading(sure, hin);
    expect(changed).toBe(0);
    expect(page).toBe(sure);
    // the same word with an unsure first character is corrected
    const unsure = pageOf([line([word('73,535', 300, 100, 90, 96)])]);
    expect(applyRupeeSecondReading(unsure, hin).page.lines[0].words[0].text).toBe('₹3,535');
  });

  it('leaves a figure alone when the second reading sees digits there', () => {
    const unsure = pageOf([line([word('27,50,000', 100, 300, 80)])]);
    const { page, changed } = applyRupeeSecondReading(unsure, pageOf([line([bare('27,50,000', 100, 300)])]));
    expect(changed).toBe(0);
    expect(page).toBe(unsure);
  });

  it('changes nothing where the second reading has no word, or has one somewhere else', () => {
    expect(applyRupeeSecondReading(eng, pageOf([])).changed).toBe(0);
    expect(applyRupeeSecondReading(eng, pageOf([line([bare('र05', 300, 900)])])).changed).toBe(0);
  });

  it('never touches a word that is not a candidate, whatever the second reading says', () => {
    const hin = pageOf([line([bare('रा', 100), bare('र', 200), bare('₹', 400)]), line([bare('र7,50,000', 100, 300)])]);
    const { changed } = applyRupeeSecondReading(eng, hin);
    expect(changed).toBe(0);
  });

  it('marks a corrected word as a weak reading and leaves the others as they were', () => {
    const hin = pageOf([line([bare('र05', 302), bare('र44', 500)]), line([bare('₹0', 301, 500)])]);
    const { page } = applyRupeeSecondReading(eng, hin);
    const [, , floor, , cap] = page.lines[0].words;
    expect(floor.conf).toBe(RUPEE_FIX_CONFIDENCE); // was 90
    expect(floor.symbols![0]).toEqual({ text: '₹', conf: RUPEE_FIX_CONFIDENCE });
    expect(floor.symbols!.map((c) => c.text).join('')).toBe(floor.text);
    expect(cap.conf).toBe(25); // already lower
    expect(page.lines[2].words[2].conf).toBe(RUPEE_FIX_CONFIDENCE); // was 95
    expect(page.lines[0].words[0].conf).toBe(90);
    expect(page.lines[1]).toBe(eng.lines[1]);
  });
});

describe('rupee sign: character confidences from the OCR result', () => {
  it('keeps each character and its confidence with the word', () => {
    const data = {
      confidence: 88,
      text: 'BAND 3105\n',
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  text: 'BAND 3105\n',
                  confidence: 88,
                  bbox: { x0: 10, y0: 10, x1: 300, y1: 40 },
                  words: [
                    { text: 'BAND', confidence: 96, bbox: { x0: 10, y0: 10, x1: 120, y1: 40 }, symbols: [{ text: 'B', confidence: 99 }, { text: 'A', confidence: 99 }, { text: 'N', confidence: 98 }, { text: 'D', confidence: 99 }] },
                    { text: '3105', confidence: 91, bbox: { x0: 140, y0: 10, x1: 300, y1: 40 }, symbols: [{ text: '3', confidence: 91.4 }, { text: '1', confidence: 99 }, { text: '0', confidence: 99 }, { text: '5', confidence: 99 }] },
                  ],
                },
                { text: 'x\n', confidence: 50, bbox: { x0: 10, y0: 60, x1: 30, y1: 90 }, words: [{ text: 'x', confidence: 50, bbox: { x0: 10, y0: 60, x1: 30, y1: 90 } }] },
              ],
            },
          ],
        },
      ],
    };
    const page = tesseractToOcrPage(data, 0, 0);
    expect(page.lines[0].words[1].symbols).toEqual([
      { text: '3', conf: 91.4 },
      { text: '1', conf: 99 },
      { text: '0', conf: 99 },
      { text: '5', conf: 99 },
    ]);
    expect(page.lines[1].words[0].symbols).toBeUndefined();
    expect(rupeeCandidate(page.lines[0].words[1])).toBe(true);
    expect(rupeeCandidate(page.lines[0].words[0])).toBe(false);
  });
});

// One scanned page for the page loader; the "Hindi" reading is asked for on the masked image.
function fakePlatform(opts: { keepRegions?: boolean; secondFails?: boolean; engText?: string[]; first?: number }) {
  const calls: { lang: string; masked: boolean; layout?: string }[] = [];
  const texts = opts.engText ?? ['PRICE', 'BAND:', '3105', 'TO', '3111'];
  const p: Platform = {
    pdfjs: { getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale }), getTextContent: async () => ({ items: [] }) }) }) }) },
    renderPage: async () => ({ image: { masked: false }, width: 1000, height: 1400 }),
    ocr: async (image: unknown, lang: string, o) => {
      const masked = !!(image as { masked?: boolean }).masked;
      calls.push({ lang, masked, ...(o?.layout ? { layout: o.layout } : {}) });
      if (lang === 'hin') {
        if (opts.secondFails) throw new Error('no language data');
        return pageOf([line([bare('र05', 340), bare('र44', 580)])]);
      }
      return pageOf([line(texts.map((t, i) => word(t, 100 + i * 120, 100, opts.first ?? 90)))]);
    },
  };
  if (opts.keepRegions !== false) p.keepRegions = async () => ({ masked: true });
  setPlatform(p);
  return calls;
}

describe('rupee sign: the second reading in the page loader', () => {
  it('reads the candidate lines again with the Hindi model, as sparse text, and corrects the page', async () => {
    const calls = fakePlatform({});
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    // the page's second reading in sparse text (ocr/agree.ts), then the candidate lines read again for rupee signs
    expect(calls).toEqual([{ lang: 'eng', masked: false }, { lang: 'eng', masked: false, layout: 'sparse' }, { lang: RUPEE_SECOND_READING_LANG, masked: true, layout: 'sparse' }]);
    expect(OCR_SPARSE_SEG_MODE).toBe('11');
    expect(d.pages[0].text).toContain('₹105');
    expect(d.pages[0].text).toContain('₹111');
    expect(d.pages[0].text).not.toContain('3105');
    expect(d.warnings).toEqual([]);
  });

  it('makes no second reading when the page has no candidate', async () => {
    let calls = fakePlatform({ engText: ['Bid', 'Lot', '120', 'shares'] });
    await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(calls).toEqual([{ lang: 'eng', masked: false }, { lang: 'eng', masked: false, layout: 'sparse' }]);
    // amounts the English model was sure of are not candidates
    calls = fakePlatform({ first: 99 });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(calls).toEqual([{ lang: 'eng', masked: false }, { lang: 'eng', masked: false, layout: 'sparse' }]);
    expect(d.pages[0].text).toContain('3105');
  });

  it('makes none for a page read in another language, or when the platform cannot cut regions', async () => {
    let calls = fakePlatform({});
    await parsePdf('d1', new Uint8Array(8), { ocr: 'auto', ocrLang: 'kan+eng' });
    expect(calls.map((c) => c.lang)).toEqual(['kan+eng']);
    calls = fakePlatform({ keepRegions: false });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(calls.map((c) => c.lang)).toEqual(['eng', 'eng']);
    expect(d.pages[0].text).toContain('3105');
  });

  it('keeps the first reading, with a warning, when the second one fails', async () => {
    fakePlatform({ secondFails: true });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(d.pages[0].text).toContain('3105');
    expect(d.warnings).toEqual(['The second OCR reading for rupee signs failed on page 1: no language data']);
  });
});

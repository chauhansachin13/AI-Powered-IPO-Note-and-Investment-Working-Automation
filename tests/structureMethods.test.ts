// Two methods from published work on document structure, on made-up pages only:
// - printed page numbers found as a sequence, whatever their printed form (pageSequence.ts);
// - a chapter heading worded a little differently taken for its standard title (standardChapters.ts).
// The pages, titles and numbers below are invented for these tests.

import { describe, expect, it } from 'vitest';
import { pagesIn, pagesOfOptionalChapter } from '../src/engine/extract/common';
import { detectPrintedPage } from '../src/engine/pdf/layout';
import { fillPageNumbers, numbersAtEdges } from '../src/engine/pdf/pageSequence';
import { assignSections, headingSections } from '../src/engine/pdf/sections';
import { chapterMatches, standardChapter } from '../src/engine/pdf/standardChapters';
import type { Line, ParsedDocument, ParsedPage, SectionRange } from '../src/engine/types';

const HEIGHT = 800;

/** A page with its lines spread from the top (first) to the bottom (last). */
function page(pageNo: number, lines: string[]): ParsedPage {
  const step = (HEIGHT - 60) / Math.max(lines.length - 1, 1);
  const ls: Line[] = lines.map((text, i) => {
    const y = HEIGHT - 30 - i * step;
    const x1 = 40 + text.length * 6;
    return { y, x0: 40, x1, h: 10, text, cells: [{ text, x0: 40, x1, y, h: 10 }] };
  });
  return { pageNo, printedPage: null, width: 600, height: HEIGHT, lines: ls, text: lines.join('\n'), source: 'text' };
}

/** Each page's number as the page-number reader finds it, as the loaders do. */
function readNumbers(pages: ParsedPage[]): ParsedPage[] {
  for (const p of pages) p.printedPage = detectPrintedPage(p.lines, p.height);
  return pages;
}

const BODY = ['The company makes and sells sample goods.', 'It has two plants and one office.', 'The figures below are for illustration.'];

/**
 * A short offer document: a cover, a contents list on page 2 and 28 pages that print their number
 * as "Pg. 7", two less than their position in the file. Chapters start where the contents list says.
 */
function shortDocument(): ParsedPage[] {
  const starts: Record<number, string> = { 1: 'DEFINITIONS AND ABBREVIATIONS', 5: 'RISK FACTORS', 12: 'CAPITAL STRUCTURE', 18: 'BASIS FOR OFFER PRICE', 22: 'RESTATED FINANCIAL INFORMATION', 28: 'DECLARATION' };
  const pages = [
    page(1, ['SAMPLE PRODUCTS LIMITED', 'RED HERRING PROSPECTUS', 'Initial public offer of equity shares']),
    page(2, ['TABLE OF CONTENTS', ...Object.entries(starts).map(([n, t]) => `${t} ........ ${n}`)]),
  ];
  for (let printed = 1; printed <= 28; printed++) pages.push(page(printed + 2, [starts[printed] ?? 'SAMPLE PRODUCTS LIMITED', ...BODY, `Pg. ${printed}`]));
  return readNumbers(pages);
}

describe('printed page numbers found as a sequence', () => {
  it('reads the page numbers of a form the page-number reader does not know, and the contents list is followed', () => {
    const pages = shortDocument();
    // the premise: the reader of printed forms finds no number on these pages
    expect(pages.every((p) => p.printedPage === null)).toBe(true);
    const { printedPageIndex, sections } = assignSections(pages);
    expect(pages[2].printedPage).toBe('1');
    expect(pages[29].printedPage).toBe('28');
    expect(printedPageIndex['12']).toBe(14);
    const capital = sections.find((s) => s.title === 'CAPITAL STRUCTURE');
    expect(capital?.startPage).toBe(14);
    expect(capital?.endPage).toBe(19);
    expect(pages[16].section).toBe('CAPITAL STRUCTURE');
    expect(pages[20].section).toBe('BASIS FOR OFFER PRICE');
  });

  it('leaves alone a page whose number the page-number reader found', () => {
    const pages = shortDocument();
    pages[9].printedPage = '7';
    fillPageNumbers(pages);
    expect(pages[9].printedPage).toBe('7');
    expect(pages[10].printedPage).toBe('9');
  });

  it('takes no figure that is not a page number', () => {
    // a year, an amount and a date at the foot of every page; a running count in the body
    const pages = Array.from({ length: 20 }, (_, i) =>
      page(i + 1, ['SAMPLE PRODUCTS LIMITED', ...BODY, `Note ${i + 1} to the accounts`, ...BODY, 'Fiscal 2026 | ₹ 1,234 lakh | 30.09.2026']),
    );
    expect(numbersAtEdges(pages[4])).toEqual([2026]);
    expect(fillPageNumbers(pages)).toEqual([]);
    expect(pages.every((p) => p.printedPage === null)).toBe(true);
  });

  it('needs a run of five pages', () => {
    const four = Array.from({ length: 4 }, (_, i) => page(i + 10, ['SAMPLE PRODUCTS LIMITED', ...BODY, `Pg. ${i + 3}`]));
    expect(fillPageNumbers(four)).toEqual([]);
    const five = Array.from({ length: 5 }, (_, i) => page(i + 10, ['SAMPLE PRODUCTS LIMITED', ...BODY, `Pg. ${i + 3}`]));
    expect(fillPageNumbers(five)).toEqual([10, 11, 12, 13, 14]);
    expect(five[0].printedPage).toBe('3');
  });

  it('numbers across a gap of up to three pages, and starts a new run after a longer one', () => {
    const numbered = (pageNo: number) => page(pageNo, ['SAMPLE PRODUCTS LIMITED', ...BODY, `Pg. ${pageNo + 4}`]);
    const blank = (pageNo: number) => page(pageNo, ['Full-page photograph']);
    const pages = [1, 2, 3].map(numbered).concat([4, 5, 6].map(blank), [7, 8].map(numbered), [9, 10, 11, 12].map(blank), [13, 14, 15, 16].map(numbered));
    fillPageNumbers(pages);
    expect(pages.filter((p) => p.printedPage).map((p) => p.pageNo)).toEqual([1, 2, 3, 7, 8]);
    expect(pages[6].printedPage).toBe('11');
    // the full-page photographs carry no number and get none
    expect(pages[3].printedPage).toBeNull();
  });
});

describe('a chapter heading worded a little differently', () => {
  it('is taken for its standard title', () => {
    expect(standardChapter('Summary of Offer Document')).toBe('Summary of the Offer Document');
    expect(standardChapter('SUMMARY OF OFFER DOCUMENT')).toBe('Summary of the Offer Document');
    expect(standardChapter('Capitalization Statement')).toBe('Capitalisation Statement');
    expect(standardChapter('OUTSTANDING LITIGATIONS AND MATERIAL DEVELOPMENTS')).toBe('Outstanding Litigation and Material Developments');
    expect(standardChapter('Our Group Company')).toBe('Our Group Companies');
    expect(standardChapter('Objects of Issue')).toBe('Objects of the Issue');
    expect(standardChapter('Management Discussion and Analysis of Financial Condition and Results of Operations')).toBe(
      "Management's Discussion and Analysis of Financial Condition and Results of Operations",
    );
  });

  it('is not taken from a word, a sentence, a heading already standard or one with more to it', () => {
    for (const s of ['Subsidiaries', 'Offer.', 'Management', 'our business', 'Capital Structure', 'Risk factors relating to our business', 'Capital Structure of the Company', 'Statement of Profit and Loss', 'Notes 1 to 12', 'BASIS FOR OFFER PRICE', 'Business” and “Management’s Discussion and Analysis of Financial Condition and Results of Operations”'])
      expect(standardChapter(s), s).toBeNull();
  });

  it('lets a reader find a chapter of the contents list under its standard title', () => {
    const pages = Array.from({ length: 10 }, (_, i) => page(i + 1, [i === 4 ? 'SUMMARY OF OFFER DOCUMENT' : 'SAMPLE PRODUCTS LIMITED', ...BODY]));
    const sections: SectionRange[] = [{ title: 'SUMMARY OF OFFER DOCUMENT', startPage: 5, endPage: 6, level: 2 }];
    for (const p of pages) p.section = p.pageNo >= 5 && p.pageNo <= 6 ? 'SUMMARY OF OFFER DOCUMENT' : null;
    const parsed: ParsedDocument = { docId: 'd-test', pages, printedPageIndex: {}, sections, warnings: [] };
    const pattern = /SUMMARY OF THE (?:OFFER|ISSUE) DOCUMENT|(?:OFFER|ISSUE) DOCUMENT SUMMARY/i;
    expect(chapterMatches(pattern, 'SUMMARY OF OFFER DOCUMENT')).toBe(true);
    const found = pagesIn(parsed, { section: pattern, sectionName: 'Summary of the Offer Document' });
    expect(found.map((p) => p.pageNo)).toEqual([5, 6]);
    expect(found.some((p) => p.chapterNotFound)).toBe(false);
    expect(parsed.chaptersNotFound ?? []).toEqual([]);
    expect(pagesOfOptionalChapter(parsed, pattern).map((p) => p.pageNo)).toEqual([5, 6]);
  });

  it('lets a reader find a chapter the map does not have by its heading in the body', () => {
    const pages = Array.from({ length: 60 }, (_, i) => page(i + 1, [i === 19 ? 'OBJECTS OF ISSUE' : 'SAMPLE PRODUCTS LIMITED', ...BODY]));
    const parsed: ParsedDocument = { docId: 'd-test', pages, printedPageIndex: {}, sections: [], warnings: [] };
    const found = pagesIn(parsed, { section: /OBJECTS? OF THE (?:OFFER|ISSUE)/i, sectionName: 'Objects of the Offer' });
    expect(found[0].pageNo).toBe(20);
    expect(parsed.chaptersNotFound).toEqual([{ name: 'Objects of the Offer', searched: 'heading', page: 20 }]);
  });

  it('starts a chapter from a heading at the top of a page', () => {
    const tops = ['SAMPLE PRODUCTS LIMITED', 'SUMMARY OF OFFER DOCUMENT', 'SUBSIDIARIES', 'RISK FACTORS'];
    const pages = tops.map((t, i) => page(i + 1, [t, ...BODY]));
    const found = headingSections(pages, []).map((s) => `${s.title}@${s.startPage}`);
    expect(found).toEqual(['SUMMARY OF OFFER DOCUMENT@2', 'RISK FACTORS@4']);
  });
});

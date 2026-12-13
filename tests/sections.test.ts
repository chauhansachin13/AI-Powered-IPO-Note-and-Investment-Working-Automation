// Chapters of a prospectus: from the contents list and printed page numbers, and, when that route
// cannot be followed, from the headings printed on the pages (src/engine/pdf/sections.ts).

import { describe, expect, it } from 'vitest';
import { HEADINGS_MIN_PAGES, assignSections, findSections, headingSections, pageStartsWith, parseToc, printedIndex, titleKey } from '../src/engine/pdf/sections';
import type { Line, ParsedPage } from '../src/engine/types';

const line = (text: string, k: number): Line => ({ y: 780 - k * 14, h: 10, x0: 60, x1: 60 + text.length * 5, text, cells: [{ text, x0: 60, x1: 60 + text.length * 5, y: 780 - k * 14, h: 10 }] }) as Line;
const page = (pageNo: number, lines: string[], printedPage: string | null = null): ParsedPage => ({ pageNo, printedPage, width: 595, height: 842, lines: lines.map(line), text: lines.join('\n'), source: 'text' }) as ParsedPage;
const BODY = ['The following discussion should be read with the other parts of this document.', 'Figures are in ₹ million unless stated otherwise.'];

/**
 * A prospectus of 130 pages. Chapters start at the top of a page under their title in capitals;
 * `printed` gives the page number printed on each page (physical page less 2), or none.
 */
function prospectus(opts: { printed?: boolean; contents?: boolean; contentsOffset?: number } = {}): ParsedPage[] {
  const starts: Record<number, string[]> = {
    4: ['SECTION I – GENERAL', 'DEFINITIONS AND ABBREVIATIONS'],
    20: ['SECTION II – RISK FACTORS'],
    40: ['SECTION III – INTRODUCTION', 'THE OFFER'],
    42: ['SUMMARY OF FINANCIAL INFORMATION'],
    48: ['GENERAL INFORMATION'],
    56: ['CAPITAL STRUCTURE'],
    70: ['OBJECTS OF THE OFFER'],
    80: ['BASIS FOR OFFER PRICE'],
    90: ['SECTION V – FINANCIAL INFORMATION', 'RESTATED CONSOLIDATED FINANCIAL INFORMATION'],
    110: ['OTHER FINANCIAL INFORMATION'],
    112: ['MANAGEMENT’S DISCUSSION AND ANALYSIS OF FINANCIAL CONDITION AND RESULTS OF', 'OPERATIONS'],
    125: ['CAPITALISATION STATEMENT'],
    126: ['FINANCIAL INDEBTEDNESS'],
  };
  const off = opts.contentsOffset ?? 0;
  const contents = [
    'TABLE OF CONTENTS',
    ...Object.entries(starts).flatMap(([p, titles]) => {
      const printed = +p - 2 + off;
      const t = titles[0].startsWith('MANAGEMENT') ? [titles.join(' ')] : titles;
      return t.map((x) => `${x} ${'.'.repeat(30)} ${printed}`);
    }),
  ];
  const pages: ParsedPage[] = [];
  for (let n = 1; n <= 130; n++) {
    const printed = opts.printed === false || n < 3 ? null : String(n - 2);
    if (n === 2) pages.push(page(n, opts.contents === false ? ['NOTICE TO INVESTORS', ...BODY] : contents, null));
    else if (n === 91) pages.push(page(n, ['INDEPENDENT AUDITOR’S EXAMINATION REPORT ON RESTATED CONSOLIDATED', 'FINANCIAL INFORMATION', 'The Board of Directors', ...BODY], printed));
    else if (n === 92) pages.push(page(n, ['RESTATED CONSOLIDATED STATEMENT OF ASSETS AND LIABILITIES', 'Particulars 31-03-2026 31-03-2025', 'Total assets 27,688.62 15,010.11'], printed));
    else if (n === 57) pages.push(page(n, ['CAPITAL STRUCTURE', 'Notes to the capital structure (continued)', ...BODY], printed)); // a running header
    else pages.push(page(n, [...(starts[n] ?? []), ...BODY], printed));
  }
  return pages;
}
const of = (pages: ParsedPage[], n: number) => pages[n - 1].section;

describe('titles are compared without case, punctuation or spacing', () => {
  it('gives the same key to the printed forms of one title', () => {
    expect(titleKey('Management’s Discussion  and Analysis')).toBe("MANAGEMENT'S DISCUSSION AND ANALYSIS");
    expect(titleKey('SECTION III – INTRODUCTION')).toBe(titleKey('Section III: Introduction'));
    expect(titleKey('SECTION – III INTRODUCTION')).toBe('SECTION III INTRODUCTION');
  });

  it('finds a title at the top of a page, over one line or wrapped over two', () => {
    const p = prospectus();
    expect(pageStartsWith(p[55], 'Capital Structure')).toBe(true);
    expect(pageStartsWith(p[39], 'The Offer')).toBe(true); // under the section title
    expect(pageStartsWith(p[111], 'MANAGEMENT’S DISCUSSION AND ANALYSIS OF FINANCIAL CONDITION AND RESULTS OF OPERATIONS')).toBe(true);
    expect(pageStartsWith(p[57], 'Capital Structure')).toBe(false);
    expect(pageStartsWith(undefined, 'Capital Structure')).toBe(false);
    // a title in the running text is not a heading
    expect(pageStartsWith(page(9, ['See “Capital Structure” on page 54.', 'CAPITAL STRUCTURE is described there.']), 'Capital Structure')).toBe(false);
  });
});

describe('chapters from the contents list', () => {
  it('is the route taken when the pages confirm it', () => {
    const pages = prospectus();
    const { sections } = assignSections(pages);
    expect(sections.find((s) => s.title === 'CAPITAL STRUCTURE')).toMatchObject({ startPage: 56, endPage: 69, level: 2 });
    expect(of(pages, 60)).toBe('CAPITAL STRUCTURE');
    expect(of(pages, 95)).toBe('RESTATED CONSOLIDATED FINANCIAL INFORMATION');
    expect(of(pages, 25)).toBe('SECTION II – RISK FACTORS');
    // the same ranges as the contents route alone
    expect(sections).toEqual(findSections(pages, printedIndex(pages)));
  });

  it('leaves a short document as it was: no chapters without a contents list', () => {
    const short = prospectus({ contents: false }).slice(0, HEADINGS_MIN_PAGES - 1);
    expect(assignSections(short).sections).toEqual([]);
    expect(short.every((p) => p.section === null)).toBe(true);
  });
});

describe('chapters from the headings on the pages', () => {
  it('takes over when the page numbers of the contents list cannot be matched to the pages', () => {
    // no printed page number is readable: the contents route finds no chapter
    const pages = prospectus({ printed: false });
    const { sections } = assignSections(pages);
    expect(sections.length).toBeGreaterThanOrEqual(13);
    expect(sections.find((s) => s.title === 'CAPITAL STRUCTURE')).toMatchObject({ startPage: 56, endPage: 69, level: 2 });
    expect(of(pages, 60)).toBe('CAPITAL STRUCTURE');
    expect(of(pages, 43)).toBe('SUMMARY OF FINANCIAL INFORMATION');
    expect(of(pages, 85)).toBe('BASIS FOR OFFER PRICE');
    // every page of a wanted chapter is the same as with readable page numbers
    const good = prospectus();
    assignSections(good);
    for (let n = 1; n <= 130; n++) expect(titleKey(of(pages, n) ?? ''), `page ${n}`).toBe(titleKey(of(good, n) ?? ''));
  });

  it('takes over when the contents list sends every chapter to the wrong page', () => {
    const pages = prospectus({ contentsOffset: 7 });
    assignSections(pages);
    expect(of(pages, 56)).toBe('CAPITAL STRUCTURE');
    expect(of(pages, 69)).toBe('CAPITAL STRUCTURE');
    expect(of(pages, 70)).toBe('OBJECTS OF THE OFFER');
  });

  it('reads a heading that wraps over two lines as one title', () => {
    const pages = prospectus({ printed: false });
    const { sections } = assignSections(pages);
    const mda = sections.find((s) => s.title.startsWith('MANAGEMENT’S DISCUSSION'))!;
    expect(mda).toMatchObject({ title: 'MANAGEMENT’S DISCUSSION AND ANALYSIS OF FINANCIAL CONDITION AND RESULTS OF OPERATIONS', startPage: 112, endPage: 124 });
    expect(of(pages, 111)).toBe('OTHER FINANCIAL INFORMATION');
  });

  it('does not start a chapter again at its running header', () => {
    const pages = prospectus({ printed: false });
    const { sections } = assignSections(pages);
    expect(sections.filter((s) => s.title === 'CAPITAL STRUCTURE')).toHaveLength(1);
  });

  it('works from the standard chapter titles when there is no contents list at all', () => {
    const pages = prospectus({ contents: false, printed: false });
    const { sections } = assignSections(pages);
    expect(sections.find((s) => s.title === 'CAPITAL STRUCTURE')).toMatchObject({ startPage: 56, endPage: 69, level: 2 });
    expect(sections.find((s) => s.title === 'SECTION III – INTRODUCTION')).toMatchObject({ startPage: 40, endPage: 89, level: 1 });
    expect(of(pages, 41)).toBe('THE OFFER');
    expect(of(pages, 45)).toBe('SUMMARY OF FINANCIAL INFORMATION');
    expect(of(pages, 113)).toBe('MANAGEMENT’S DISCUSSION AND ANALYSIS OF FINANCIAL CONDITION AND RESULTS OF OPERATIONS');
    expect(of(pages, 125)).toBe('CAPITALISATION STATEMENT');
    // the statements stay inside their chapter: neither the auditor's report heading (whose second
    // line reads "FINANCIAL INFORMATION") nor a statement's own title starts a chapter
    expect(of(pages, 91)).toBe('RESTATED CONSOLIDATED FINANCIAL INFORMATION');
    expect(of(pages, 92)).toBe('RESTATED CONSOLIDATED FINANCIAL INFORMATION');
    expect(of(pages, 109)).toBe('RESTATED CONSOLIDATED FINANCIAL INFORMATION');
  });

  it('accepts the wordings issuers use for the same chapter', () => {
    const titles = ['THE ISSUE', 'OBJECTS OF THE ISSUE', 'BASIS FOR ISSUE PRICE', 'CAPITALIZATION STATEMENT', 'SUMMARY FINANCIAL INFORMATION', 'FINANCIAL STATEMENTS AS RESTATED', 'OUR PROMOTER AND PROMOTER GROUP', 'MANAGEMENT DISCUSSION AND ANALYSIS OF FINANCIAL POSITION AND RESULTS OF OPERATIONS', 'OUTSTANDING LITIGATIONS AND MATERIAL DEVELOPMENTS', 'CERTIFICATE ON FINANCIAL INDEBTEDNESS', 'STATEMENT OF POSSIBLE SPECIAL TAX BENEFITS'];
    const pages = Array.from({ length: 120 }, (_, i) => page(i + 1, [...(i % 10 === 5 && titles[(i - 5) / 10] ? [titles[(i - 5) / 10]] : []), ...BODY]));
    expect(headingSections(pages, []).map((s) => s.title)).toEqual(titles);
  });

  it('does not take a line of the contents list, or of the running text, for a heading', () => {
    const pages = Array.from({ length: 120 }, (_, i) => page(i + 1, BODY));
    pages[1] = page(2, ['CONTENTS', 'SECTION I – GENERAL ........ 1', 'CAPITAL STRUCTURE ........ 54']);
    pages[2] = page(3, ['SECTION III – INTRODUCTION ........ 38', 'THE OFFER ........ 38', 'CAPITAL STRUCTURE ........ 54']); // the list runs on to a second page
    pages[30] = page(31, ['Our capital structure is set out below.', 'CAPITAL STRUCTURE AND OWNERSHIP', ...BODY]);
    expect(headingSections(pages, [])).toEqual([]);
    expect(headingSections(pages, parseToc(pages))).toEqual([]);
  });

  it('keeps the contents route when the headings do not give more', () => {
    // a long document without chapter headings at the top of its pages
    const pages = Array.from({ length: 120 }, (_, i) => page(i + 1, BODY, String(i + 1)));
    pages[1] = page(2, ['TABLE OF CONTENTS', 'CAPITAL STRUCTURE ........ 54', 'OBJECTS OF THE OFFER ........ 70'], '2');
    const { sections } = assignSections(pages);
    expect(sections.map((s) => [s.title, s.startPage, s.endPage])).toEqual([['CAPITAL STRUCTURE', 54, 69], ['OBJECTS OF THE OFFER', 70, 120]]);
  });
});

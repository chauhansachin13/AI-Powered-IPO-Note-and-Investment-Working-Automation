// A chapter map that cannot fail silently: the bookmarks of the file as a third route to the
// chapters, one map from the three routes with the route recorded for each chapter, what a reader
// does when the chapter it needs is not in the map, the "Section not found" exception, and the
// document health summary.
// Every page here is made up: the companies, dates and figures belong to no real offer.

import { describe, expect, it } from 'vitest';
import { assignSections, bookmarkSections, headingSections } from '../src/engine/pdf/sections';
import { readOutline } from '../src/engine/pdf/load';
import { detectPrintedPage } from '../src/engine/pdf/layout';
import { CHAPTER_NOT_FOUND_CONFIDENCE, add, headingPage, newContext, pagesIn, search } from '../src/engine/extract/common';
import { extractDocument } from '../src/engine/extract';
import { CH, extractRhp } from '../src/engine/extract/rhp';
import { COVERAGE_OK_FROM, COVERAGE_PROBLEM_BELOW, OCR_CHECK_BELOW, OCR_PROBLEM_BELOW, documentHealth, healthText } from '../src/engine/health';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import type { Candidate, FieldRecord, Line, OutlineEntry, ParsedDocument, ParsedPage, SectionRange, SourceDocument } from '../src/engine/types';

// ---------------------------------------------------------------------------------------------
// A made-up prospectus of 130 pages
// ---------------------------------------------------------------------------------------------

const line = (text: string, k: number): Line => ({ y: 780 - k * 14, h: 10, x0: 60, x1: 60 + text.length * 5, text, cells: [{ text, x0: 60, x1: 60 + text.length * 5, y: 780 - k * 14, h: 10 }] }) as Line;
const page = (pageNo: number, lines: string[], printedPage: string | null = null): ParsedPage => ({ pageNo, printedPage, width: 595, height: 842, lines: lines.map(line), text: lines.join('\n'), source: 'text' }) as ParsedPage;
const BODY = ['The following discussion should be read with the other parts of this document.', 'Figures are in ₹ million unless stated otherwise.'];
/** What stands above a chapter title that is not printed at the top of its page. */
const ABOVE = [
  'The details given above are as certified by the statutory auditor of our Company.',
  'For further information, investors should read the whole of this document.',
  'Our Company has not undertaken any such transaction in the last three financial years.',
  'The table above does not include amounts that are not yet due for payment.',
  'There has been no change in these arrangements since the date of the last balance sheet.',
  'No other approval is required for the matters set out on this page.',
];

/** Chapter starts: the physical page, and the titles printed there (a section title, then its first chapter). */
const CHAPTERS: [number, string[]][] = [
  [4, ['SECTION I – GENERAL', 'DEFINITIONS AND ABBREVIATIONS']],
  [20, ['SECTION II – RISK FACTORS']],
  [40, ['SECTION III – INTRODUCTION', 'THE OFFER']],
  [42, ['SUMMARY OF FINANCIAL INFORMATION']],
  [48, ['GENERAL INFORMATION']],
  [56, ['CAPITAL STRUCTURE']],
  [70, ['OBJECTS OF THE OFFER']],
  [80, ['BASIS FOR OFFER PRICE']],
  [90, ['SECTION V – FINANCIAL INFORMATION', 'RESTATED CONSOLIDATED FINANCIAL INFORMATION']],
  [110, ['OTHER FINANCIAL INFORMATION']],
  [125, ['CAPITALISATION STATEMENT']],
  [126, ['FINANCIAL INDEBTEDNESS']],
];
const TITLES = CHAPTERS.flatMap(([, t]) => t);

interface Layout {
  /** page numbers are printed on the pages (physical page less 2) */
  printed?: boolean;
  /** a contents list stands on page 2 */
  contents?: boolean;
  /** chapter titles printed lower on the page, not at its top: all of them, or the named ones */
  lowOnPage?: boolean | string[];
  /** the printed page the contents list gives for a title, where it is not the right one */
  contentsSays?: Record<string, number>;
  /** chapters the contents list leaves out (the pages still carry their titles) */
  unlisted?: string[];
  /** other lines of a page, after its titles */
  lines?: Record<number, string[]>;
}

function prospectus(o: Layout = {}): ParsedPage[] {
  const low = (t: string) => o.lowOnPage === true || (Array.isArray(o.lowOnPage) && o.lowOnPage.includes(t));
  const contents = ['TABLE OF CONTENTS', ...CHAPTERS.flatMap(([p, titles]) => titles.filter((t) => !o.unlisted?.includes(t)).map((t) => `${t} ${'.'.repeat(30)} ${o.contentsSays?.[t] ?? p - 2}`))];
  const pages: ParsedPage[] = [];
  for (let n = 1; n <= 130; n++) {
    const printed = o.printed === false || n < 3 ? null : String(n - 2);
    if (n === 2) {
      pages.push(page(n, o.contents === false ? ['NOTICE TO INVESTORS', ...BODY] : contents, null));
      continue;
    }
    const titles = CHAPTERS.find(([p]) => p === n)?.[1] ?? [];
    const top = titles.filter((t) => !low(t));
    const lower = titles.filter(low);
    pages.push(page(n, [...top, ...(lower.length ? [...ABOVE, ...lower] : []), ...(o.lines?.[n] ?? []), ...BODY], printed));
  }
  return pages;
}

/** A bookmark for every chapter title, as a file made by a word processor carries them. */
const bookmarks = (level = 1): OutlineEntry[] => CHAPTERS.flatMap(([p, titles]) => titles.map((title) => ({ title, page: p, level })));
const chapter = (sections: SectionRange[], title: string) => sections.find((s) => s.title === title);
const of = (pages: ParsedPage[], n: number) => pages[n - 1].section;

function documentOf(pages: ParsedPage[], sections: SectionRange[] = [], docType: SourceDocument['docType'] = 'RHP') {
  const doc: SourceDocument = {
    docId: 'rhp', fileName: 'rhp.pdf', docType, title: 'RHP', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: pages.length, ocrPages: [], hierarchyRank: 1,
  };
  const parsed: ParsedDocument = { docId: 'rhp', pages, printedPageIndex: {}, sections, warnings: [] };
  return { doc, parsed };
}

// ---------------------------------------------------------------------------------------------
// The bookmarks of the file
// ---------------------------------------------------------------------------------------------

describe('the bookmarks of a PDF', () => {
  const ref = (num: number) => ({ num, gen: 0 });
  const file = (tree: unknown) => ({
    getOutline: async () => tree,
    getDestination: async (name: string) => (name === 'chapter-two' ? [ref(31), { name: 'XYZ' }, 0, 700, null] : null),
    getPageIndex: async (r: unknown) => {
      const n = (r as { num: number }).num;
      if (n > 900) throw new Error('no such page');
      return n - 1;
    },
  });

  it('are read with the page each points to, nested ones included, in document order', async () => {
    const tree = [
      { title: 'Part one', dest: [ref(1), { name: 'Fit' }], items: [
        { title: '  SECTION I –  GENERAL ', dest: [ref(4), { name: 'XYZ' }, 0, 800, null], items: [{ title: 'DEFINITIONS AND ABBREVIATIONS', dest: [ref(4), { name: 'Fit' }], items: [] }] },
        { title: 'SECTION II – RISK FACTORS', dest: 'chapter-two', items: [] }, // a named destination
      ] },
      { title: 'CAPITAL STRUCTURE', dest: [55, { name: 'Fit' }], items: [] }, // the page given by its index
    ];
    expect(await readOutline(file(tree))).toEqual([
      { title: 'Part one', page: 1, level: 1 },
      { title: 'SECTION I – GENERAL', page: 4, level: 2 },
      { title: 'DEFINITIONS AND ABBREVIATIONS', page: 4, level: 3 },
      { title: 'SECTION II – RISK FACTORS', page: 31, level: 2 },
      { title: 'CAPITAL STRUCTURE', page: 56, level: 1 },
    ]);
  });

  it('leave out a bookmark that does not lead to a page, and never stop the reading of the file', async () => {
    const tree = [
      { title: 'Company website', url: 'https://example.invalid', dest: null, items: [] },
      { title: 'A name the file does not define', dest: 'missing', items: [] },
      { title: 'A page that is not there', dest: [ref(999), { name: 'Fit' }], items: [{ title: 'OBJECTS OF THE OFFER', dest: [ref(70), { name: 'Fit' }] }] },
      { title: '', dest: [ref(5), { name: 'Fit' }], items: [] },
      { dest: [ref(6), { name: 'Fit' }] },
    ];
    expect(await readOutline(file(tree))).toEqual([{ title: 'OBJECTS OF THE OFFER', page: 70, level: 2 }]);
    expect(await readOutline(file(null))).toEqual([]);
    expect(await readOutline(file('not a list'))).toEqual([]);
    const broken = { ...file([]), getOutline: async () => { throw new Error('damaged outline'); } };
    expect(await readOutline(broken)).toEqual([]);
  });
});

describe('chapters from the bookmarks', () => {
  it('are the map when neither the contents list nor the headings can be followed', () => {
    // no page number is printed, and the chapter titles do not stand at the top of their pages
    const layout: Layout = { printed: false, lowOnPage: true };
    expect(assignSections(prospectus(layout)).sections).toEqual([]);
    const pages = prospectus(layout);
    const { sections } = assignSections(pages, 'auto', bookmarks());
    expect(sections.map((s) => s.title)).toEqual(TITLES);
    expect(sections.every((s) => s.method === 'bookmarks')).toBe(true);
    // the page each bookmark points to does not start with the title: recorded, not hidden
    expect(sections.every((s) => s.confirmed === false)).toBe(true);
    expect(chapter(sections, 'CAPITAL STRUCTURE')).toMatchObject({ startPage: 56, endPage: 69, level: 2 });
    expect(chapter(sections, 'SECTION III – INTRODUCTION')).toMatchObject({ startPage: 40, endPage: 89, level: 1 });
    expect(of(pages, 60)).toBe('CAPITAL STRUCTURE');
    expect(of(pages, 41)).toBe('THE OFFER');
    expect(of(pages, 95)).toBe('RESTATED CONSOLIDATED FINANCIAL INFORMATION');
  });

  it('take their level from the title, pass over bookmarks that are not chapters, and take a title once', () => {
    // no contents list either: a chapter is a bookmark with a section line or a standard chapter title
    const pages = prospectus({ printed: false, contents: false, lowOnPage: true });
    const outline: OutlineEntry[] = [
      { title: 'Offer document, part 1 of 2', page: 1, level: 1 }, // a file put together from parts
      ...bookmarks(2),
      { title: '1. Overview of the industry', page: 44, level: 3 },
      { title: 'Annexure V – Notes to the restated statements', page: 95, level: 3 },
      { title: 'Offer document, part 2 of 2', page: 90, level: 1 },
      { title: 'CAPITAL STRUCTURE', page: 121, level: 2 }, // bookmarked a second time
      { title: 'DIVIDEND POLICY', page: 999, level: 2 }, // beyond the last page
    ];
    outline.sort((a, b) => a.page - b.page);
    const sections = bookmarkSections(pages, [], outline);
    expect(sections.map((s) => s.title)).toEqual(TITLES);
    expect(sections.filter((s) => s.level === 1).map((s) => s.title)).toEqual(TITLES.filter((t) => t.startsWith('SECTION ')));
    expect(chapter(sections, 'CAPITAL STRUCTURE')).toMatchObject({ startPage: 56, endPage: 69, level: 2 });
    expect(assignSections(pages, 'auto', outline).sections).toEqual(sections);
  });

  it('take a title bookmarked twice from the page that starts with it', () => {
    const pages = prospectus({ printed: false, contents: false });
    // a sub-heading of the same name, on a page that starts with other words, is bookmarked first
    const outline = [...bookmarks(2), { title: 'CAPITAL STRUCTURE', page: 44, level: 3 }].sort((a, b) => a.page - b.page);
    expect(outline.findIndex((b) => b.title === 'CAPITAL STRUCTURE' && b.page === 44)).toBeLessThan(outline.findIndex((b) => b.title === 'CAPITAL STRUCTURE' && b.page === 56));
    expect(chapter(bookmarkSections(pages, [], outline), 'CAPITAL STRUCTURE')).toMatchObject({ startPage: 56, endPage: 69, confirmed: true });
    // both pages start with the title (one bookmark for each part of a merged file): where it first stands
    const twice = [...bookmarks(2), { title: 'THE OFFER', page: 56, level: 2 }].sort((a, b) => a.page - b.page);
    expect(chapter(bookmarkSections(prospectus({ printed: false, contents: false, lines: { 56: ['THE OFFER'] } }), [], twice), 'THE OFFER')).toMatchObject({ startPage: 40, confirmed: true });
  });

  it('are not a chapter structure when only a few are chapters', () => {
    const pages = prospectus({ printed: false, contents: false, lowOnPage: true });
    expect(assignSections(pages, 'auto', bookmarks().slice(0, 5)).sections).toEqual([]);
    expect(bookmarkSections(pages, [], [])).toEqual([]);
  });

  it('are not consulted when every chapter of the contents list stands on its own page', () => {
    const elsewhere = bookmarks().map((b) => ({ ...b, page: b.page + 3 }));
    const { sections } = assignSections(prospectus(), 'auto', elsewhere);
    expect(sections).toEqual(assignSections(prospectus()).sections);
    expect(sections.every((s) => s.method === 'contents' && s.confirmed === true)).toBe(true);
  });
});

describe('one map from the three routes', () => {
  // the contents list sends one chapter to a page that does not carry its title (printed page 75
  // is physical page 77; the chapter starts on physical page 70)
  const layout: Layout = { contentsSays: { 'OBJECTS OF THE OFFER': 75 } };

  it('moves a chapter to the page the headings give when the page of the contents list does not carry its title', () => {
    const pages = prospectus(layout);
    const { sections } = assignSections(pages);
    expect(chapter(sections, 'OBJECTS OF THE OFFER')).toMatchObject({ startPage: 70, endPage: 79, method: 'headings', confirmed: true });
    expect(chapter(sections, 'CAPITAL STRUCTURE')).toMatchObject({ startPage: 56, endPage: 69, method: 'contents', confirmed: true });
    expect(sections.filter((s) => s.method === 'contents')).toHaveLength(TITLES.length - 1);
    expect(sections.map((s) => s.title)).toEqual(TITLES);
    expect(of(pages, 72)).toBe('OBJECTS OF THE OFFER');
    expect(of(pages, 78)).toBe('OBJECTS OF THE OFFER');
  });

  it('asks the bookmarks first', () => {
    const { sections } = assignSections(prospectus(layout), 'auto', bookmarks());
    expect(chapter(sections, 'OBJECTS OF THE OFFER')).toMatchObject({ startPage: 70, endPage: 79, method: 'bookmarks', confirmed: true });
    expect(sections.filter((s) => s.method === 'contents')).toHaveLength(TITLES.length - 1);
  });

  it('leaves a chapter no other route can place where the contents list puts it, marked as not confirmed', () => {
    const { sections } = assignSections(prospectus({ lowOnPage: ['BASIS FOR OFFER PRICE'] }));
    expect(chapter(sections, 'BASIS FOR OFFER PRICE')).toMatchObject({ startPage: 80, endPage: 89, method: 'contents', confirmed: false });
    expect(sections.filter((s) => s.confirmed)).toHaveLength(TITLES.length - 1);
  });

  it('does not list one chapter twice when two routes read its title differently', () => {
    // a heading with a line in capitals under it: the headings route joins the two lines into one
    // title, the bookmark has the title alone
    const title = 'CERTAIN CONVENTIONS, USE OF FINANCIAL INFORMATION AND MARKET DATA';
    const layout: Layout = { printed: false, contents: false, lines: { 18: [title, 'CERTAIN CONVENTIONS'] } };
    const outline = [...bookmarks(), { title, page: 18, level: 1 }].sort((a, b) => a.page - b.page);
    const joined = headingSections(prospectus(layout), []).find((s) => s.startPage === 18)!;
    expect(joined.title).not.toBe(title);
    const { sections } = assignSections(prospectus(layout), 'auto', outline);
    expect(sections.filter((s) => s.startPage === 18).map((s) => [s.title, s.method])).toEqual([[title, 'bookmarks']]);
    expect(sections).toHaveLength(TITLES.length + 1);
  });

  it('adds a chapter only another route can place', () => {
    // the bookmarks are the base (no contents list, no page numbers) and lack one chapter, which
    // the headings give
    const layout: Layout = { printed: false, contents: false };
    const outline = bookmarks().filter((b) => b.title !== 'GENERAL INFORMATION');
    // one more bookmark than the headings give, so that the bookmarks are the base
    outline.push({ title: 'DIVIDEND POLICY', page: 128, level: 1 });
    const { sections } = assignSections(prospectus(layout), 'auto', outline);
    expect(chapter(sections, 'GENERAL INFORMATION')).toMatchObject({ startPage: 48, endPage: 55, method: 'headings', confirmed: true });
    expect(chapter(sections, 'DIVIDEND POLICY')).toMatchObject({ startPage: 128, method: 'bookmarks', confirmed: false });
    expect(sections.filter((s) => s.method === 'bookmarks')).toHaveLength(TITLES.length);
  });

  it('records the route for every chapter of every map', () => {
    for (const s of assignSections(prospectus()).sections) expect(s).toMatchObject({ method: 'contents', confirmed: true });
    for (const s of assignSections(prospectus({ printed: false })).sections) expect(s).toMatchObject({ method: 'headings', confirmed: true });
  });
});

describe('page numbers printed with a word', () => {
  const footer = (text: string): Line[] => [{ ...line('Some text of the page', 3) }, { ...line(text, 0), y: 20 } as Line];
  it('are read, and can be left unread to test the routes that do without them', () => {
    expect(detectPrintedPage(footer('Page | 92'), 842)).toBe('92');
    expect(detectPrintedPage(footer('92 | Page'), 842)).toBe('92');
    expect(detectPrintedPage(footer('Page | 92'), 842, { worded: false })).toBeNull();
    expect(detectPrintedPage(footer('92 | Page'), 842, { worded: false })).toBeNull();
    expect(detectPrintedPage(footer('92'), 842, { worded: false })).toBe('92');
    expect(detectPrintedPage(footer('- 92 -'), 842, { worded: false })).toBe('92');
  });
});

// ---------------------------------------------------------------------------------------------
// A reader whose chapter is not in the map
// ---------------------------------------------------------------------------------------------

const CAPITALISATION = { section: /^(?:CAPITALI[SZ]ATION STATEMENT|STATEMENT OF CAPITALI[SZ]ATION)/i, sectionName: 'Capitalisation Statement' };

describe('a heading in the body, for a chapter the map does not have', () => {
  const body = (lines: string[]) => documentOf([page(1, ['TABLE OF CONTENTS', 'CAPITAL STRUCTURE ........ 54', 'CAPITALISATION STATEMENT ........ 310']), page(2, BODY), page(3, lines), page(4, BODY)]).parsed;

  it('is a short line that is little more than the chapter name', () => {
    expect(headingPage(body(['Annexure XXXVIII', 'CAPITALISATION STATEMENT', 'Particulars Pre-Offer']), CAPITALISATION.section)).toBe(3);
    expect(headingPage(body(['12. Capitalisation Statement', 'Particulars Pre-Offer']), CAPITALISATION.section)).toBe(3);
    expect(headingPage(body(['STATEMENT OF CAPITALISATION:', 'Particulars Pre-Offer']), CAPITALISATION.section)).toBe(3);
    expect(headingPage(body(['SECTION IV – RISK FACTORS', ...BODY]), /RISK FACTORS?\b/i)).toBe(3);
  });

  it('is not a line of the contents list, a cross-reference or a sentence', () => {
    for (const lines of [
      ['For details, see “Capitalisation Statement” on page 310.'],
      ['Capitalisation Statement on page 310'],
      ['CAPITALISATION STATEMENT .............. 310'],
      ['The capitalisation statement of our Company as at the last balance sheet date is set out in the offer document,'],
      ['Capitalisation statement and the other financial information of the group companies and subsidiaries'],
    ])
      expect(headingPage(body(lines), CAPITALISATION.section), lines[0]).toBeNull();
  });

  it('is looked for in capitals first: a heading, before a line of running text', () => {
    const parsed = documentOf([page(1, BODY), page(2, ['Capitalisation Statement', ...BODY]), page(3, ['CAPITALISATION STATEMENT', ...BODY])]).parsed;
    expect(headingPage(parsed, CAPITALISATION.section)).toBe(3);
  });
});

describe('where a heading in the body is looked for', () => {
  const THE_OFFER = /^THE (?:OFFER|ISSUE)$/i;

  it('is not the cover or its back, which may print a box under the same words', () => {
    const parsed = documentOf([page(1, ['HARBOURLINE CONTROLS LIMITED', 'THE ISSUE', 'Fresh issue of equity shares']), page(2, ['THE ISSUE', ...BODY]), page(3, BODY), page(4, ['THE ISSUE', ...BODY])]).parsed;
    expect(headingPage(parsed, THE_OFFER)).toBe(4);
  });

  it('is not a page up to the end of the contents list', () => {
    const parsed = documentOf([page(1, BODY), page(2, BODY), page(3, ['CAPITALISATION STATEMENT', ...BODY]), page(4, ['TABLE OF CONTENTS', 'CAPITALISATION STATEMENT ........ 310']), page(5, BODY), page(6, ['CAPITALISATION STATEMENT', ...BODY])]).parsed;
    expect(headingPage(parsed, CAPITALISATION.section)).toBe(6);
  });

  it('is the page that starts with the heading, before a page that prints the words further down', () => {
    const further = page(5, [...BODY, ...BODY, 'THE ISSUE', ...BODY]);
    const parsed = documentOf([page(1, BODY), page(2, BODY), page(3, BODY), page(4, BODY), further, page(6, BODY), page(7, ['SECTION III – INTRODUCTION', 'THE ISSUE', ...BODY])]).parsed;
    expect(headingPage(parsed, THE_OFFER)).toBe(7);
    // in any case at the top of a page, before capitals further down another
    const mixed = documentOf([page(1, BODY), page(2, BODY), page(3, [...BODY, ...BODY, 'CAPITALISATION STATEMENT', ...BODY]), page(4, ['Capitalisation Statement', ...BODY])]).parsed;
    expect(headingPage(mixed, CAPITALISATION.section)).toBe(4);
  });

  it('is a heading further down a page when no page starts with one', () => {
    const parsed = documentOf([page(1, BODY), page(2, BODY), page(3, BODY), page(4, [...BODY, ...BODY, ...BODY, 'CAPITALISATION STATEMENT', 'Particulars Pre-Offer'])]).parsed;
    expect(headingPage(parsed, CAPITALISATION.section)).toBe(4);
  });

  it('does not take the title of one statement for the chapter of the restated statements', () => {
    const parsed = documentOf([
      page(1, BODY),
      page(2, BODY),
      page(3, ['RESTATED CONSOLIDATED STATEMENT OF CASH FLOW', ...BODY]),
      page(4, ['RESTATED STANDALONE STATEMENT OF PROFIT AND LOSS', ...BODY]),
      page(5, ['SECTION V - FINANCIAL INFORMATION', 'RESTATED CONSOLIDATED FINANCIAL STATEMENTS', ...BODY]),
    ]).parsed;
    expect(headingPage(parsed, CH.restated.section)).toBe(5);
    expect(headingPage(documentOf([page(1, BODY), page(2, BODY), page(3, ['RESTATED CONSOLIDATED STATEMENT OF CASH FLOW', ...BODY])]).parsed, CH.restated.section)).toBeNull();
    for (const title of ['RESTATED FINANCIAL INFORMATION', 'RESTATED CONSOLIDATED SUMMARY STATEMENTS', 'RESTATED STANDALONE FINANCIAL STATEMENT', 'FINANCIAL STATEMENTS AS RESTATED'])
      expect(headingPage(documentOf([page(1, BODY), page(2, BODY), page(3, [title, ...BODY])]).parsed, CH.restated.section), title).toBe(3);
  });

  it('finds the chapter of definitions under its usual heading', () => {
    const at = (lines: string[]) => headingPage(documentOf([page(1, BODY), page(2, BODY), page(3, lines)]).parsed, CH.definitions.section);
    expect(at(['DEFINITIONS AND ABBREVIATIONS', ...BODY])).toBe(3);
    expect(at(['SECTION I – GENERAL', 'DEFINITIONS AND ABBREVIATIONS', ...BODY])).toBe(3);
    expect(at(['Definitions and Abbreviation', ...BODY])).toBe(3);
    // a heading that only has the word in it is not the chapter
    expect(at(['DEFINITIONS OF THE KEY PERFORMANCE INDICATORS', ...BODY])).toBeNull();
  });

  it('is asked for under a name of its own by every reader: one name, one chapter', () => {
    const names = Object.values(CH).map((c) => c.sectionName);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('a reader whose chapter is not in the chapter map', () => {
  // the contents list leaves the chapter out; its heading stands on page 115, inside another chapter
  const layout: Layout = { unlisted: ['CAPITALISATION STATEMENT', 'FINANCIAL INDEBTEDNESS'], lines: { 115: ['CAPITALISATION STATEMENT', 'Total borrowings 1,234.50'] } };
  const built = () => {
    const pages = prospectus(layout).map((p) => (p.pageNo === 125 ? page(125, BODY, '123') : p));
    const { sections, printedPageIndex } = assignSections(pages);
    const { doc, parsed } = documentOf(pages, sections);
    parsed.printedPageIndex = printedPageIndex;
    return newContext(doc, parsed);
  };

  it('reads the chapter itself when the map has it, at full confidence', () => {
    const ctx = built();
    const pages = pagesIn(ctx.parsed, { section: /CAPITAL STRUCTURE/i, sectionName: 'Capital Structure' });
    expect(pages.map((p) => p.pageNo)).toEqual(Array.from({ length: 14 }, (_, i) => 56 + i));
    expect(pages[0]).toBe(ctx.parsed.pages[55]);
    const c = add(ctx, 'cap.preIssueShares', 12_000_000, { raw: '1,20,00,000', page: pages[0], confidence: 0.95, method: 'table' })!;
    expect(c.confidence).toBe(0.95);
    expect(c.chapterNotFound).toBeUndefined();
    expect(ctx.parsed.chaptersNotFound ?? []).toEqual([]);
  });

  it('reads the pages under a heading of that name, to the end of the chapter the heading stands in', () => {
    const ctx = built();
    expect(ctx.parsed.sections.some((s) => /CAPITALISATION/.test(s.title))).toBe(false);
    const pages = pagesIn(ctx.parsed, CAPITALISATION);
    // "Other Financial Information" runs from page 110 to the end of the document here
    expect(pages.map((p) => p.pageNo)).toEqual(Array.from({ length: 16 }, (_, i) => 115 + i));
    expect(pages.every((p) => p.chapterNotFound?.name === 'Capitalisation Statement' && p.chapterNotFound.searched === 'heading' && p.chapterNotFound.page === 115)).toBe(true);
    // the document's own pages are not marked: another reader may read them in their own chapter
    expect(ctx.parsed.pages[114].chapterNotFound).toBeUndefined();
    expect(ctx.parsed.chaptersNotFound).toEqual([{ name: 'Capitalisation Statement', searched: 'heading', page: 115 }]);
    // asked again, the chapter is listed once
    pagesIn(ctx.parsed, CAPITALISATION);
    expect(ctx.parsed.chaptersNotFound).toHaveLength(1);
  });

  it('reads at most forty pages under such a heading', () => {
    const pages = prospectus({ unlisted: TITLES.filter((t) => !t.startsWith('SECTION ') && t !== 'DEFINITIONS AND ABBREVIATIONS' && t !== 'THE OFFER') });
    const { sections } = assignSections(pages);
    const { parsed } = documentOf(pages, sections);
    const under = pagesIn(parsed, { section: /SUMMARY (?:OF )?FINANCIAL INFORMATION/i, sectionName: 'Summary of Financial Information' });
    expect(under[0].pageNo).toBe(42);
    expect(under).toHaveLength(40);
  });

  it('marks what is read there: low confidence, a note, and the name of the chapter', () => {
    const ctx = built();
    const [hit] = search(ctx.parsed, /Total borrowings ([\d,.]+)/, CAPITALISATION);
    expect(hit.page.pageNo).toBe(115);
    const c = add(ctx, 'fin.totalBorrowings', 1_234_500_000, { period: 'FY2026', raw: hit.match[1], page: hit.page, confidence: 0.95, method: 'table', notes: ['Before the offer'] })!;
    expect(c.confidence).toBe(CHAPTER_NOT_FOUND_CONFIDENCE);
    expect(CHAPTER_NOT_FOUND_CONFIDENCE).toBeLessThan(DEFAULT_PARAMS.lowConfidenceThreshold);
    expect(c.chapterNotFound).toBe('Capitalisation Statement');
    expect(c.notes).toEqual(['Before the offer', 'The chapter "Capitalisation Statement" is not in the chapter map of this document. This was read from the pages under a heading of that name on page 115; check it on the page.']);
    expect(c.citation.page).toBe(115);
    // a reading that was already weaker stays as it was
    expect(add(ctx, 'fin.totalBorrowings', 1, { period: 'FY2025', raw: '1', page: hit.page, confidence: 0.4, method: 'pattern' })!.confidence).toBe(0.4);
    // a value worked out from such a reading, or drawing on such a page, is no surer
    const derived = add(ctx, 'fin.ltBorrowings', 2, { period: 'FY2026', raw: '2', page: ctx.parsed.pages[0], confidence: 0.9, method: 'derived-in-source', basedOn: [null, c] })!;
    expect(derived).toMatchObject({ confidence: CHAPTER_NOT_FOUND_CONFIDENCE, chapterNotFound: 'Capitalisation Statement' });
    const drawn = add(ctx, 'fin.stBorrowings', 3, { period: 'FY2026', raw: '3', page: ctx.parsed.pages[0], confidence: 0.9, method: 'table', basedOn: [hit.page] })!;
    expect(drawn).toMatchObject({ confidence: CHAPTER_NOT_FOUND_CONFIDENCE, chapterNotFound: 'Capitalisation Statement' });
    expect(add(ctx, 'fin.cash', 4, { period: 'FY2026', raw: '4', page: ctx.parsed.pages[0], confidence: 0.9, method: 'table', basedOn: [] })!.chapterNotFound).toBeUndefined();
  });

  it('keeps the mark when a page is asked for again by its number', () => {
    const ctx = built();
    const [first] = pagesIn(ctx.parsed, CAPITALISATION);
    const [again] = pagesIn(ctx.parsed, { ...CAPITALISATION, pages: [first.pageNo] });
    expect(again.pageNo).toBe(115);
    expect(again.chapterNotFound?.name).toBe('Capitalisation Statement');
  });

  it('searches the whole document when no heading of that name is found either', () => {
    const ctx = built();
    const pages = pagesIn(ctx.parsed, { section: /^OUR MANAGEMENT$/i, sectionName: 'Our Management' });
    expect(pages).toHaveLength(130);
    expect(pages.every((p) => p.chapterNotFound?.searched === 'document')).toBe(true);
    const c = add(ctx, 'issuer.business', 'A made-up business', { raw: 'A made-up business', page: pages[9], confidence: 0.9, method: 'pattern' })!;
    expect(c.confidence).toBe(CHAPTER_NOT_FOUND_CONFIDENCE);
    expect(c.notes).toEqual(['The chapter "Our Management" was not found in this document. This was read from a search of the whole document; check it on the page.']);
    // a pattern given no name is named by its wording
    pagesIn(ctx.parsed, { section: /^DIVIDEND POLICY$/i });
    expect(ctx.parsed.chaptersNotFound!.map((x) => x.name)).toEqual(['Our Management', 'DIVIDEND POLICY']);
  });
});

// ---------------------------------------------------------------------------------------------
// From the reader to the reviewer: a small made-up offer document
// ---------------------------------------------------------------------------------------------

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
function row(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}
const leaf = (lines: Line[], pageNo: number, section: string | null): ParsedPage => ({ pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section });
/** A figure cell that ends at the given right edge, as figures in a column do. */
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];

/** The chapters the readers of an offer document go to, under their usual titles. */
const READ = ['DEFINITIONS AND ABBREVIATIONS', 'RISK FACTORS', 'THE OFFER', 'SUMMARY OF FINANCIAL INFORMATION', 'SUMMARY OF CONTINGENT LIABILITIES', 'CAPITAL STRUCTURE', 'OBJECTS OF THE OFFER', 'BASIS FOR OFFER PRICE', 'OUR BUSINESS', 'RESTATED FINANCIAL INFORMATION', 'OTHER FINANCIAL INFORMATION', 'CAPITALISATION STATEMENT', 'TERMS OF THE OFFER', 'INDUSTRY OVERVIEW'];
const FILLER = [row(730, [60, 'This chapter should be read with the rest of this document.'])];

/**
 * A cover page and one page for each chapter (pages 10, 20, ...), each in the chapter map.
 * `titled` gives a chapter another title, `text` the lines of its page, `leftOut` takes chapters
 * out of the map (and off the pages), `more` adds pages.
 */
function smallOffer(o: { titled?: Record<string, string>; text?: Record<string, Line[]>; leftOut?: string[]; more?: ParsedPage[] } = {}) {
  const pages: ParsedPage[] = [leaf([row(760, [200, 'HARBOURLINE CONTROLS LIMITED']), row(640, [200, 'DETAILS OF THE OFFER TO THE PUBLIC'])], 1, null)];
  const sections: SectionRange[] = [];
  READ.forEach((usual, i) => {
    if (o.leftOut?.includes(usual)) return;
    const title = o.titled?.[usual] ?? usual;
    const n = 10 + i * 10;
    pages.push(leaf([row(770, [230, title]), ...(o.text?.[usual] ?? FILLER)], n, title));
    sections.push({ title, startPage: n, endPage: n + 9, level: 2, method: 'contents', confirmed: true });
  });
  pages.push(...(o.more ?? []));
  pages.sort((a, b) => a.pageNo - b.pageNo);
  return documentOf(pages, sections);
}

const caseOf = (doc: SourceDocument, ctx: ReturnType<typeof extractDocument>): CaseData => ({
  caseId: 'made-up',
  title: 'Made-up case',
  createdAt: '2026-10-14T10:00:00+05:30',
  createdBy: 'u',
  docs: [doc],
  candidates: ctx.out,
  docNotes: { [doc.docId]: ctx.notes },
  fieldNotes: { [doc.docId]: ctx.fieldNotes ?? [] },
  baseParams: DEFAULT_PARAMS,
  events: [],
});

/** Earnings per share as the chapter on the basis for the price prints them. */
const earnings = (heading: string | null): Line[] => [
  ...(heading ? [row(752, [230, heading])] : []),
  row(730, [60, 'A. Basic and Diluted Earnings per equity share:']),
  row(714, [60, 'Fiscal/Period ended'], [300, 'Basic EPS (in ₹)'], [400, 'Diluted EPS (in ₹)'], [500, 'Weight']),
  row(700, [60, 'March 31, 2026'], [300, '12.40'], [400, '12.10'], [500, '3']),
  row(688, [60, 'March 31, 2025'], [300, '9.80'], [400, '9.60'], [500, '2']),
  row(676, [60, 'March 31, 2024'], [300, '7.50'], [400, '7.40'], [500, '1']),
  row(664, [60, 'Weighted Average'], [300, '10.72'], [400, '10.48']),
];
const EARNINGS = [
  ['fin.epsBasic', 'FY2026', 12.4], ['fin.epsDiluted', 'FY2026', 12.1], ['fin.epsBasic', 'FY2025', 9.8], ['fin.epsDiluted', 'FY2025', 9.6],
  ['fin.epsBasic', 'FY2024', 7.5], ['fin.epsDiluted', 'FY2024', 7.4], ['val.epsWeightedBasic', null, 10.72], ['val.epsWeightedDiluted', null, 10.48],
];
const NOT_FOUND = (r: ReturnType<typeof runCase>) => r.exceptions.filter((e) => e.type === 'section-not-found');
const health = (r: ReturnType<typeof runCase>) => documentHealth({ docs: r.docs, fields: r.fields, periods: r.resolved.periods, stats: r.stats });

describe('a chapter that is not in the map, from the reader to the reviewer', () => {
  it('is read at full confidence, with nothing to report, when the map has it', () => {
    const { doc, parsed } = smallOffer({ text: { 'BASIS FOR OFFER PRICE': earnings(null) } });
    const ctx = extractDocument(doc, parsed);
    const read = ctx.out.filter((c) => c.citation.page === 80);
    expect(read.map((c) => [c.fieldKey, c.period, c.value])).toEqual(EARNINGS);
    expect(read.every((c) => c.confidence >= DEFAULT_PARAMS.lowConfidenceThreshold && c.chapterNotFound === undefined)).toBe(true);
    expect(doc.sectionMap).toEqual({ found: 14, confirmed: 14, byMethod: { contents: 14 }, notFound: [] });
    const r = runCase(caseOf(doc, ctx));
    expect(NOT_FOUND(r)).toEqual([]);
    expect(r.fields['fin.epsBasic@FY2026']).toMatchObject({ value: 12.4, status: 'single-source' });
    expect(health(r).lines.find((l) => l.id === 'chapters')).toMatchObject({ level: 'ok', text: 'rhp.pdf: 14 chapters found (contents list 14); each starts on a page that carries its title.' });
  });

  it('is read under its heading at low confidence, and reported once as "Section not found"', () => {
    // the chapter is not in the map: its page counts as part of the chapter before it
    const { doc, parsed } = smallOffer({ leftOut: ['BASIS FOR OFFER PRICE'], more: [leaf(earnings('BASIS FOR OFFER PRICE'), 75, 'OBJECTS OF THE OFFER')] });
    const ctx = extractDocument(doc, parsed);
    expect(doc.sectionMap).toEqual({ found: 13, confirmed: 13, byMethod: { contents: 13 }, notFound: [{ name: 'Basis for Offer Price', searched: 'heading', page: 75 }] });
    const read = ctx.out.filter((c) => c.citation.page === 75);
    expect(read.map((c) => [c.fieldKey, c.period, c.value])).toEqual(EARNINGS);
    expect(read.every((c) => c.confidence === CHAPTER_NOT_FOUND_CONFIDENCE && c.chapterNotFound === 'Basis for Offer Price')).toBe(true);
    expect(ctx.notes).toContain('Section not found: Basis for Offer Price. The pages under a heading of that name on page 75 were read in its place (8 values read that way, at low confidence).');

    const r = runCase(caseOf(doc, ctx));
    for (const [key, period] of EARNINGS) expect(r.fields[period ? `${key}@${period}` : `${key}`].status, `${key} ${period}`).toBe('low-confidence');
    const found = NOT_FOUND(r);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: 'section-not-found:rhp:basis-for-offer-price', severity: 'medium', status: 'open', title: 'Section not found: Basis for Offer Price' });
    expect(found[0].detail).toBe(
      'The chapter "Basis for Offer Price" is not in the chapter map of rhp.pdf (its contents list, bookmarks and page headings do not give it). A heading of that name stands on page 75, and the pages under it were read in its place. ' +
        '8 values were read that way, at low confidence, and all are in use: Basic EPS, Diluted EPS, Weighted average basic EPS, Weighted average diluted EPS. Check them on the page.',
    );
    expect(found[0].citations.length).toBeGreaterThan(0);
    expect(found[0].citations.every((c) => c.page === 75)).toBe(true);
    const chapters = health(r).lines.find((l) => l.id === 'chapters')!;
    expect(chapters.level).toBe('check');
    expect(chapters.text).toBe('rhp.pdf: 13 chapters found (contents list 13); each starts on a page that carries its title. Not found: Basis for Offer Price (read from the pages under a heading on page 75).');
  });

  it('is searched for in the whole document when it has no heading either, and says so', () => {
    const { doc, parsed } = smallOffer({ leftOut: ['BASIS FOR OFFER PRICE'], more: [leaf(earnings(null), 75, 'OBJECTS OF THE OFFER')] });
    const ctx = extractDocument(doc, parsed);
    expect(doc.sectionMap!.notFound).toEqual([{ name: 'Basis for Offer Price', searched: 'document' }]);
    const read = ctx.out.filter((c) => c.citation.page === 75);
    expect(read.map((c) => [c.fieldKey, c.period, c.value])).toEqual(EARNINGS);
    expect(read.every((c) => c.confidence === CHAPTER_NOT_FOUND_CONFIDENCE && c.chapterNotFound === 'Basis for Offer Price')).toBe(true);
    const r = runCase(caseOf(doc, ctx));
    const [e] = NOT_FOUND(r);
    expect(e.detail).toMatch(/^The chapter "Basis for Offer Price" is not in the chapter map of rhp\.pdf \(.*\)\. No heading of that name was found either, so the whole document was searched in its place\. 8 values were read that way, at low confidence, and all are in use: /);
    expect(health(r).lines.find((l) => l.id === 'chapters')).toMatchObject({ level: 'problem' });
    expect(health(r).level).toBe('problem');
  });

  it('says that nothing was read when the search finds nothing', () => {
    const { doc, parsed } = smallOffer({ leftOut: ['BASIS FOR OFFER PRICE'] });
    const ctx = extractDocument(doc, parsed);
    const [e] = NOT_FOUND(runCase(caseOf(doc, ctx)));
    expect(e.title).toBe('Section not found: Basis for Offer Price');
    expect(e.detail).toMatch(/Nothing was read that way: the values this chapter gives are missing unless another source states them\.$/);
    expect(e.citations).toEqual([]);
  });

  it('reports a document for which no chapter map could be built', () => {
    const { doc, parsed } = smallOffer({ text: { 'BASIS FOR OFFER PRICE': earnings(null) } });
    parsed.sections = [];
    for (const p of parsed.pages) p.section = null;
    const ctx = extractDocument(doc, parsed);
    expect(doc.sectionMap).toMatchObject({ found: 0, confirmed: 0, byMethod: {} });
    // each reader found the heading of its chapter in the body
    const names = doc.sectionMap!.notFound.map((c) => c.name);
    expect(names).toContain('Basis for Offer Price');
    expect(names).toContain('Capital Structure');
    expect(doc.sectionMap!.notFound.find((c) => c.name === 'Basis for Offer Price')).toEqual({ name: 'Basis for Offer Price', searched: 'heading', page: 80 });
    expect(ctx.notes.some((n) => n.startsWith('No chapter map could be built for this document'))).toBe(true);
    const read = ctx.out.filter((c) => c.citation.page === 80);
    expect(read.map((c) => [c.fieldKey, c.period, c.value])).toEqual(EARNINGS);
    expect(read.every((c) => c.confidence === CHAPTER_NOT_FOUND_CONFIDENCE)).toBe(true);
    const r = runCase(caseOf(doc, ctx));
    // one exception for each chapter, whatever their order in the list
    expect(NOT_FOUND(r).map((e) => e.title).sort()).toEqual(names.map((n) => `Section not found: ${n}`).sort());
    const chapters = health(r).lines.find((l) => l.id === 'chapters')!;
    expect(chapters.level).toBe('problem');
    expect(chapters.text).toMatch(/^rhp\.pdf: no chapter map could be built \(its contents list, bookmarks and page headings could not be followed\)\. Each reader looked for its chapter in the body: \d+ of \d+ chapters were read from the pages under a heading of that name/);
    expect(chapters.text).toMatch(/Values read this way are marked low-confidence\.$/);
  });

  const NO_PEERS = 'There are no listed companies in India that engage in a business similar to that of our Company. Accordingly, it is not possible to provide an industry comparison in relation to our Company.';
  const PEER_NOTES = (ctx: ReturnType<typeof extractDocument>) => (ctx.fieldNotes ?? []).filter((n) => n.keys.includes('val.peerPeAvg'));

  it('takes "no listed peers" as the document\'s statement only where the chapter was found', () => {
    const found = smallOffer({ text: { 'BASIS FOR OFFER PRICE': [row(730, [60, NO_PEERS])] } });
    const stated = extractDocument(found.doc, found.parsed);
    expect(PEER_NOTES(stated)).toMatchObject([{ absent: true }]);
    expect(runCase(caseOf(found.doc, stated)).fields['val.peerPeAvg'].status).toBe('not-applicable');

    // the same sentence, found in a search of the whole document: a gap to check, not "not applicable"
    const lost = smallOffer({ leftOut: ['BASIS FOR OFFER PRICE'], more: [leaf([row(730, [60, NO_PEERS])], 85, null)] });
    const ctx = extractDocument(lost.doc, lost.parsed);
    expect(PEER_NOTES(ctx)).toHaveLength(1);
    expect(PEER_NOTES(ctx)[0].absent).toBeUndefined();
    expect(PEER_NOTES(ctx)[0].text).toBe(
      'A sentence on page 85 says there are no listed companies in a business similar to the Company\'s, but it was read without the chapter "Basis for Offer Price" (not in the chapter map of this document): the industry comparison is left as a gap to check.',
    );
    expect(runCase(caseOf(lost.doc, ctx)).fields['val.peerPeAvg'].status).toBe('missing');
  });

  it('marks a value worked out from a reading made without its chapter', () => {
    const offer = [row(730, [60, 'Fresh Issue Up to 3,000,000 Equity Shares'])];
    const capital = [row(730, [60, 'ISSUED, SUBSCRIBED AND PAID-UP SHARE CAPITAL BEFORE THE OFFER']), row(716, [60, '12,000,000 Equity Shares of face value of ₹ 10 each'])];
    const post = (d: ReturnType<typeof smallOffer>) => extractDocument(d.doc, d.parsed).out.find((c) => c.fieldKey === 'cap.postIssueShares');

    // both chapters in the map: the count after the issue is worked out at its usual confidence
    expect(post(smallOffer({ text: { 'THE OFFER': offer, 'CAPITAL STRUCTURE': capital } }))).toMatchObject({ value: 15_000_000, confidence: 0.9 });

    // the capital structure read under a heading the map does not have: the sum is no surer than it
    const lost = smallOffer({ text: { 'THE OFFER': offer }, leftOut: ['CAPITAL STRUCTURE'], more: [leaf([row(770, [230, 'CAPITAL STRUCTURE']), ...capital], 61, null)] });
    const c = post(lost)!;
    expect(c).toMatchObject({ value: 15_000_000, confidence: CHAPTER_NOT_FOUND_CONFIDENCE, chapterNotFound: 'Capital Structure' });
    expect(c.notes!.join(' ')).toContain('The chapter "Capital Structure" is not in the chapter map of this document. This was read from the pages under a heading of that name on page 61');
    expect(runCase(caseOf(lost.doc, extractDocument(lost.doc, lost.parsed))).fields['cap.postIssueShares'].status).toBe('low-confidence');
  });

  it('finds the list again on every reading of the document', () => {
    const { doc, parsed } = smallOffer({ leftOut: ['BASIS FOR OFFER PRICE'] });
    extractDocument(doc, parsed);
    extractDocument(doc, parsed);
    expect(doc.sectionMap!.notFound).toHaveLength(1);
    // the chapter is in the map on a later reading: nothing is left of the earlier one
    parsed.pages.push(leaf(earnings('BASIS FOR OFFER PRICE'), 200, 'BASIS FOR OFFER PRICE'));
    extractDocument(doc, parsed);
    expect(doc.sectionMap!.notFound).toEqual([]);
  });

  it('is kept for an offer document only', () => {
    const { doc, parsed } = documentOf([leaf([row(760, [60, 'Anchor investor allocation'])], 1, null)], [], 'ANCHOR_ALLOCATION');
    extractDocument(doc, parsed);
    expect(doc.sectionMap).toBeUndefined();
  });
});

describe('a reading made without its chapter, against a reading made in its chapter', () => {
  const LOST = { name: 'Capital Structure', searched: 'document' as const };
  const offerDoc = (over: Partial<SourceDocument> = {}): SourceDocument => ({ ...documentOf([]).doc, sectionMap: { found: 12, confirmed: 12, byMethod: { contents: 12 }, notFound: [LOST] }, ...over });
  const reading = (doc: SourceDocument, n: number, value: number, page: number, over: Partial<Candidate> = {}): Candidate =>
    ({ id: `${doc.docId}/cap.preIssueShares/${n}`, fieldKey: 'cap.preIssueShares', period: null, value, unit: 'COUNT', rawText: String(value), citation: { docId: doc.docId, fileName: doc.fileName, docType: doc.docType, page, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: doc.hierarchyRank, ...over }) as Candidate;
  const unlocated = (doc: SourceDocument, n: number, value: number, page: number) => reading(doc, n, value, page, { confidence: CHAPTER_NOT_FOUND_CONFIDENCE, chapterNotFound: LOST.name });
  const run = (docs: SourceDocument[], candidates: Candidate[]) =>
    runCase({ caseId: 'made-up', title: 'Made-up case', createdAt: '2026-10-14T10:00:00+05:30', createdBy: 'u', docs, candidates, docNotes: {}, fieldNotes: {}, baseParams: DEFAULT_PARAMS, events: [] });

  it('is set aside by name when the same document gives another value in a chapter that was found', () => {
    const doc = offerDoc();
    const r = run([doc], [reading(doc, 0, 12_000_000, 100), unlocated(doc, 1, 12_500_000, 61)]);
    const f = r.fields['cap.preIssueShares'];
    expect(f).toMatchObject({ value: 12_000_000, status: 'single-source', conflict: null });
    expect(f.primary!.id).toBe('rhp/cap.preIssueShares/0');
    expect(f.setAside).toEqual([
      {
        candidateId: 'rhp/cap.preIssueShares/1',
        reason: 'chapter-not-found',
        detail: 'Read without its chapter ("Capital Structure" is not in the chapter map of rhp.pdf): 1,25,00,000 on page 61 disagrees with 1,20,00,000 from rhp.pdf page 100, read where it belongs; set aside',
      },
    ]);
    // shown in the exception for that chapter, not dropped
    expect(r.exceptions.filter((e) => e.type === 'conflict')).toEqual([]);
    const [e] = NOT_FOUND(r);
    expect(e.detail).toMatch(/1 value was read that way, at low confidence: /);
    expect(e.detail).toMatch(/1 reading made that way was set aside, against a reading made in its own chapter: .*Read without its chapter \("Capital Structure" is not in the chapter map of rhp\.pdf\): 1,25,00,000 on page 61 disagrees with 1,20,00,000 from rhp\.pdf page 100, read where it belongs; set aside\.$/);
    expect(r.resolved.docUse.rhp.setAside['chapter-not-found']).toBe(1);
  });

  it('stands with the other reading when the two agree', () => {
    const doc = offerDoc();
    const f = run([doc], [reading(doc, 0, 12_000_000, 100), unlocated(doc, 1, 12_000_000, 61)]).fields['cap.preIssueShares'];
    expect(f.value).toBe(12_000_000);
    expect(f.setAside).toEqual([]);
    expect(f.conflict).toBeNull();
  });

  it('is left to the reviewer as a conflict against a document of lower authority', () => {
    const doc = offerDoc();
    const abridged = offerDoc({ docId: 'ap', fileName: 'abridged.pdf', docType: 'ABRIDGED_PROSPECTUS', hierarchyRank: 2, sectionMap: undefined });
    const f = run([doc, abridged], [unlocated(doc, 0, 12_500_000, 61), reading(abridged, 0, 12_000_000, 4)]).fields['cap.preIssueShares'];
    expect(f.status).toBe('conflict');
    expect(f.setAside).toEqual([]);
    expect(f.conflict!.values.map((v) => v.value).sort()).toEqual([12_000_000, 12_500_000]);
  });

  it('is left as a conflict against another reading made without its chapter', () => {
    const doc = offerDoc();
    const f = run([doc], [unlocated(doc, 0, 12_500_000, 61), unlocated(doc, 1, 12_000_000, 250)]).fields['cap.preIssueShares'];
    expect(f.status).toBe('conflict');
    expect(f.setAside).toEqual([]);
  });

  it('alone, is shown as a low-confidence value', () => {
    const doc = offerDoc();
    const f = run([doc], [unlocated(doc, 0, 12_500_000, 61)]).fields['cap.preIssueShares'];
    expect(f).toMatchObject({ value: 12_500_000, status: 'low-confidence' });
  });
});

describe('a value read without its chapter is confirmed only by a reading made where it belongs', () => {
  const LOST = { name: 'The Offer', searched: 'document' as const };
  const offerDoc = (over: Partial<SourceDocument> = {}): SourceDocument => ({ ...documentOf([]).doc, sectionMap: { found: 12, confirmed: 12, byMethod: { contents: 12 }, notFound: [LOST] }, ...over });
  const circular = (): SourceDocument => offerDoc({ docId: 'ex', fileName: 'circular.pdf', docType: 'EXCHANGE_ISSUE_INFO', hierarchyRank: 2, sourceOwner: 'Exchange', sectionMap: undefined });
  const reading = (doc: SourceDocument, key: string, value: number | string, page: number, lost = false): Candidate =>
    ({
      id: `${doc.docId}/${key}/${page}`, fieldKey: key, period: null, value, unit: typeof value === 'number' ? 'SHARES' : 'TEXT', rawText: String(value),
      citation: { docId: doc.docId, fileName: doc.fileName, docType: doc.docType, page, excerpt: '' },
      confidence: lost ? CHAPTER_NOT_FOUND_CONFIDENCE : 0.95, method: 'pattern', hierarchyRank: doc.hierarchyRank, ...(lost ? { chapterNotFound: LOST.name } : {}),
    }) as Candidate;
  const run = (docs: SourceDocument[], candidates: Candidate[]) =>
    runCase({ caseId: 'made-up', title: 'Made-up case', createdAt: '2026-10-14T10:00:00+05:30', createdBy: 'u', docs, candidates, docNotes: {}, fieldNotes: {}, baseParams: DEFAULT_PARAMS, events: [] });
  const NOTE = 'Read without its chapter ("The Offer" is not in the chapter map of rhp.pdf), and no reading made where it belongs states the same value: to be checked on the page';

  it('not by a second reading made the same way on another page', () => {
    const doc = offerDoc();
    const f = run([doc], [reading(doc, 'issue.ofsShares', 2_000_000, 61, true), reading(doc, 'issue.ofsShares', 2_000_000, 250, true)]).fields['issue.ofsShares'];
    expect(f).toMatchObject({ value: 2_000_000, status: 'low-confidence' });
    expect(f.notes).toContain(NOTE);
  });

  it('by a reading of the same value in a chapter that was found, or in another document', () => {
    const doc = offerDoc();
    const same = run([doc], [reading(doc, 'issue.ofsShares', 2_000_000, 61, true), reading(doc, 'issue.ofsShares', 2_000_000, 100)]).fields['issue.ofsShares'];
    expect(same.status).toBe('validated');
    expect(same.notes).not.toContain(NOTE);
    const other = circular();
    const across = run([doc, other], [reading(doc, 'issue.ofsShares', 2_000_000, 61, true), reading(other, 'issue.ofsShares', 2_000_000, 1)]).fields['issue.ofsShares'];
    expect(across.status).toBe('validated');
    expect(across.primary!.citation.docId).toBe('rhp');
  });

  it('not by another reading of a field whose readings are not compared', () => {
    const doc = offerDoc();
    const other = circular();
    const f = run([doc, other], [reading(doc, 'issuer.business', 'A sentence found somewhere in the document.', 191, true), reading(other, 'issuer.business', 'Maker of marine control systems.', 1)]).fields['issuer.business'];
    expect(f).toMatchObject({ value: 'A sentence found somewhere in the document.', status: 'low-confidence' });
    expect(f.notes).toContain(NOTE);
    // read where it belongs, the same two readings stand as before
    expect(run([doc, other], [reading(doc, 'issuer.business', 'Maker of marine control systems and panels.', 150), reading(other, 'issuer.business', 'Maker of marine control systems.', 1)]).fields['issuer.business'].status).toBe('validated');
  });

  it('not by figures that add up', () => {
    const doc = offerDoc();
    const split = (lost: boolean) =>
      run([doc], [reading(doc, 'issue.totalOfferShares', 5_000_000, 61, lost), reading(doc, 'issue.freshIssueShares', 3_000_000, 61, lost), reading(doc, 'issue.ofsShares', 2_000_000, 61, lost)]);
    const r = split(true);
    expect(r.checks.find((c) => c.id === 'offer-split')).toMatchObject({ status: 'pass' });
    for (const id of ['issue.totalOfferShares', 'issue.freshIssueShares', 'issue.ofsShares']) {
      expect(r.fields[id].status, id).toBe('low-confidence');
      expect(r.fields[id].notes!.some((n) => n.startsWith('Cross-check passed: ')), id).toBe(true);
    }
    // the same figures read in their chapter: the passed check confirms them
    expect(split(false).fields['issue.ofsShares'].status).toBe('validated');
  });
});

describe('the wordings issuers use for the title of a chapter', () => {
  const risks = [
    row(740, [60, '1. We depend on a small number of customers for most of our revenue, and the loss of any of them would hurt us.']),
    row(720, [60, '2. There are outstanding legal proceedings involving our Company, and an adverse outcome may affect our business.']),
    row(700, [60, '3. Our manufacturing units are located in one region, which exposes us to regional risks of many kinds.']),
  ];
  const business = [row(740, [60, 'We are a manufacturer of industrial control panels and switchgear for utilities and factories across several states of India.'])];
  const balanceSheet = (title: string) => [
    row(752, [91, title]),
    row(738, [476, '(₹ in million)']),
    row(724, [318, 'As at March 31,'], [428, 'As at March 31,']),
    row(712, [133, 'Particulars'], [228, 'Note'], fig(380, '2026'), fig(490, '2025')),
    row(696, [99, 'ASSETS']),
    row(684, [99, 'Inventories'], [242, '14'], fig(390, '1,250.40'), fig(500, '1,100.10')),
    row(672, [99, 'Trade Receivables'], [242, '15'], fig(390, '2,300.00'), fig(500, '2,000.00')),
    row(660, [99, 'Total Current Assets'], fig(390, '3,550.40'), fig(500, '3,100.10')),
  ];
  const text = {
    'RISK FACTORS': risks,
    'OUR BUSINESS': business,
    'SUMMARY OF FINANCIAL INFORMATION': balanceSheet('Summary Statement of Assets and Liabilities'),
    'RESTATED FINANCIAL INFORMATION': balanceSheet('Restated Statement of Assets and Liabilities'),
    'BASIS FOR OFFER PRICE': earnings(null),
  };
  /** What the readers took from each chapter: [field, page, where it says it was read, confidence]. */
  const readings = (titled: Record<string, string>) => {
    const { doc, parsed } = smallOffer({ titled, text });
    const ctx = extractDocument(doc, parsed);
    expect(doc.sectionMap!.notFound, 'every chapter is found under its title').toEqual([]);
    expect(ctx.out.every((c) => c.chapterNotFound === undefined)).toBe(true);
    return ctx.out.filter((c) => c.fieldKey !== 'issuer.name').map((c) => [c.fieldKey, c.period, c.citation.page, c.citation.locator, c.confidence, JSON.stringify(c.value)]);
  };
  const usual = readings({});

  it('reads each chapter under its usual title', () => {
    const fields = new Set(usual.map((r) => r[0]));
    for (const key of ['issuer.business', 'risk.topRisks', 'risk.litigation', 'fin.inventories', 'fin.epsBasic']) expect(fields.has(key), key).toBe(true);
    expect(usual.filter((r) => r[0] === 'fin.inventories').map((r) => [r[2], r[3], r[4]])).toEqual([
      [40, 'Summary Financial Information', 0.97], [40, 'Summary Financial Information', 0.97],
      [100, 'Restated Financial Statements', 0.95], [100, 'Restated Financial Statements', 0.95],
    ]);
  });

  it.each([
    ['"Business Overview"', { 'OUR BUSINESS': 'BUSINESS OVERVIEW' }],
    ['"Risk Factor", under its section number', { 'RISK FACTORS': 'SECTION II - RISK FACTOR' }],
    ['"Summary of Financial Statements"', { 'SUMMARY OF FINANCIAL INFORMATION': 'SUMMARY OF FINANCIAL STATEMENTS' }],
    ['"Summary of the Restated Consolidated Financial Information"', { 'SUMMARY OF FINANCIAL INFORMATION': 'SUMMARY OF THE RESTATED CONSOLIDATED FINANCIAL INFORMATION' }],
    ['"Restated Consolidated Summary Statements"', { 'RESTATED FINANCIAL INFORMATION': 'RESTATED CONSOLIDATED SUMMARY STATEMENTS' }],
    ['"Financial Statements as Restated", beside a summary chapter named after the restated statements', { 'SUMMARY OF FINANCIAL INFORMATION': 'SUMMARY OF RESTATED FINANCIAL INFORMATION', 'RESTATED FINANCIAL INFORMATION': 'FINANCIAL STATEMENTS AS RESTATED' }],
    ['"Basis of Issue Price"', { 'BASIS FOR OFFER PRICE': 'BASIS OF ISSUE PRICE' }],
    ['"Basis for the Offer Price"', { 'BASIS FOR OFFER PRICE': 'BASIS FOR THE OFFER PRICE' }],
  ])('reads the same from a chapter titled %s', (_name, titled) => {
    expect(readings(titled)).toEqual(usual);
  });
});

// ---------------------------------------------------------------------------------------------
// Document health
// ---------------------------------------------------------------------------------------------

describe('document health', () => {
  const offer = (sectionMap: SourceDocument['sectionMap'], over: Partial<SourceDocument> = {}): SourceDocument => ({ ...documentOf([]).doc, sectionMap, ...over });
  const MAP = { found: 40, confirmed: 40, byMethod: { contents: 40 }, notFound: [] };
  const field = (value: number | null): FieldRecord => ({ value, status: value === null ? 'missing' : 'single-source' }) as FieldRecord;
  const statements = (periods: string[], without: Record<string, string[]> = {}) => {
    const out: Record<string, FieldRecord> = {};
    for (const p of periods) for (const k of ['fin.revenue', 'fin.pat', 'fin.totalAssets', 'fin.totalEquity', 'fin.cfo']) out[`${k}@${p}`] = field(without[p]?.includes(k) ? null : 1_000);
    return out;
  };
  const YEARS = ['FY2024', 'FY2025', 'FY2026'];
  const STATS = { mandatoryCoveragePct: 97.5, missingCritical: 0, missingNonCritical: 3 };
  const input = (over: Partial<Parameters<typeof documentHealth>[0]> = {}) => ({ docs: [offer(MAP)], fields: statements([...YEARS, '3M2026-06']), periods: { annual: YEARS, stub: ['3M2026-06'], latestAnnual: 'FY2026' }, stats: STATS, ...over });
  const lineOf = (h: ReturnType<typeof documentHealth>, id: string) => h.lines.find((l) => l.id === id)!;

  it('is in order when the documents were read as the readers need', () => {
    const h = documentHealth(input());
    expect(h.level).toBe('ok');
    expect(h.lines.map((l) => [l.id, l.level])).toEqual([['chapters', 'ok'], ['periods', 'ok'], ['ocr', 'ok'], ['coverage', 'ok']]);
    expect(lineOf(h, 'chapters').text).toBe('rhp.pdf: 40 chapters found (contents list 40); each starts on a page that carries its title.');
    expect(lineOf(h, 'periods').text).toBe('3 financial years and 1 part-year period read: FY2024, FY2025, FY2026 and 3 months to Jun 2026. Profit and loss, balance sheet and cash flow were read for each.');
    expect(lineOf(h, 'ocr').text).toBe('No page needed OCR: every page has a text layer.');
    expect(lineOf(h, 'coverage').text).toBe('97.5% have a value. Missing: 0 critical and 3 non-critical.');
    expect(healthText(h)).toBe(
      'Prospectus chapters (in order): rhp.pdf: 40 chapters found (contents list 40); each starts on a page that carries its title. ' +
        'Statement periods (in order): 3 financial years and 1 part-year period read: FY2024, FY2025, FY2026 and 3 months to Jun 2026. Profit and loss, balance sheet and cash flow were read for each. ' +
        'Pages read by OCR (in order): No page needed OCR: every page has a text layer. Mandatory fields (in order): 97.5% have a value. Missing: 0 critical and 3 non-critical.',
    );
  });

  it('says by which route the chapters were found, and how many stand on a page that carries their title', () => {
    const mixed = documentHealth(input({ docs: [offer({ found: 44, confirmed: 41, byMethod: { contents: 30, bookmarks: 10, headings: 4 }, notFound: [] })] }));
    expect(lineOf(mixed, 'chapters')).toMatchObject({ level: 'ok', text: 'rhp.pdf: 44 chapters found (contents list 30, bookmarks 10, page headings 4); 41 start on a page that carries their title.' });
    const unsure = documentHealth(input({ docs: [offer({ found: 44, confirmed: 12, byMethod: { bookmarks: 44 }, notFound: [] })] }));
    expect(lineOf(unsure, 'chapters').level).toBe('check');
  });

  it('is a problem when a chapter was searched for in the whole document, when no chapter was found, and when there is no prospectus', () => {
    const lost = documentHealth(input({ docs: [offer({ ...MAP, notFound: [{ name: 'Capital Structure', searched: 'document' }, { name: 'Our Business', searched: 'heading', page: 140 }] })] }));
    expect(lineOf(lost, 'chapters')).toMatchObject({
      level: 'problem',
      text: 'rhp.pdf: 40 chapters found (contents list 40); each starts on a page that carries its title. Not found: Capital Structure (the whole document was searched) and Our Business (read from the pages under a heading on page 140).',
    });
    expect(lost.level).toBe('problem');
    const none = documentHealth(input({ docs: [offer({ found: 0, confirmed: 0, byMethod: {}, notFound: [{ name: 'Capital Structure', searched: 'heading', page: 60 }, { name: 'Our Business', searched: 'document' }] })] }));
    expect(lineOf(none, 'chapters')).toMatchObject({
      level: 'problem',
      text: 'rhp.pdf: no chapter map could be built (its contents list, bookmarks and page headings could not be followed). Each reader looked for its chapter in the body: 1 of 2 chapters was read from the pages under a heading of that name, 1 from a search of the whole document. Values read this way are marked low-confidence.',
    });
    const noOffer = documentHealth(input({ docs: [offer(undefined, { docType: 'PRICE_BAND_AD' })] }));
    expect(lineOf(noOffer, 'chapters')).toMatchObject({ level: 'problem', text: 'No prospectus is among the documents. Most values come from it.' });
  });

  it('asks for a check when a chapter was read under a heading, and for a case built before the map was recorded', () => {
    const under = documentHealth(input({ docs: [offer({ ...MAP, notFound: [{ name: 'Capitalisation Statement', searched: 'heading', page: 214 }] })] }));
    expect(lineOf(under, 'chapters').level).toBe('check');
    expect(under.level).toBe('check');
    const old = documentHealth(input({ docs: [offer(undefined)] }));
    expect(lineOf(old, 'chapters')).toMatchObject({ level: 'check' });
    expect(lineOf(old, 'chapters').text).toMatch(/not recorded/);
  });

  it('names the statement a period lacks, and asks whether a year was missed', () => {
    const gap = documentHealth(input({ fields: statements([...YEARS, '3M2026-06'], { FY2024: ['fin.cfo'], '3M2026-06': ['fin.totalAssets', 'fin.totalEquity', 'fin.cfo'] }) }));
    expect(lineOf(gap, 'periods')).toMatchObject({
      level: 'check',
      text: '3 financial years and 1 part-year period read: FY2024, FY2025, FY2026 and 3 months to Jun 2026. Gaps: FY2024: no cash flow; 3 months to Jun 2026: no balance sheet and cash flow.',
    });
    const two = documentHealth(input({ fields: statements(['FY2025', 'FY2026']), periods: { annual: ['FY2025', 'FY2026'], stub: [], latestAnnual: 'FY2026' } }));
    expect(lineOf(two, 'periods')).toMatchObject({
      level: 'check',
      text: '2 financial years read: FY2025 and FY2026. Profit and loss, balance sheet and cash flow were read for each. An offer document gives three financial years as a rule: check that none was missed.',
    });
    const none = documentHealth(input({ fields: {}, periods: { annual: [], stub: [], latestAnnual: null } }));
    expect(lineOf(none, 'periods').level).toBe('problem');
  });

  it('gives the pages read by OCR with their mean confidence, weighted by pages', () => {
    const ad = (name: string, pages: number, conf: number | undefined, cloud = 0): SourceDocument =>
      offer(undefined, { docId: name, fileName: `${name}.pdf`, docType: 'PRICE_BAND_AD', ocrPages: Array.from({ length: pages }, (_, i) => i + 1), ocrMeanConfidence: conf, cloudOcrPages: Array.from({ length: cloud }, (_, i) => i + 1) });
    const good = documentHealth(input({ docs: [offer(MAP), ad('one', 3, 92), ad('two', 1, 84)] }));
    expect(lineOf(good, 'ocr')).toMatchObject({ level: 'ok', text: '4 pages in 2 documents, mean confidence 90%. Lowest: two.pdf (84%).' });
    const weak = documentHealth(input({ docs: [offer(MAP), ad('one', 2, OCR_CHECK_BELOW - 2, 2)] }));
    expect(lineOf(weak, 'ocr')).toMatchObject({ level: 'check', text: `2 pages in 1 document, mean confidence ${OCR_CHECK_BELOW - 2}%. 2 pages read by the cloud OCR service. Check the figures taken from these pages against the page images.` });
    // one poorly read document among good ones is still to be checked
    const one = documentHealth(input({ docs: [offer(MAP), ad('one', 9, 95), ad('two', 1, OCR_PROBLEM_BELOW - 5)] }));
    expect(lineOf(one, 'ocr').level).toBe('check');
    const bad = documentHealth(input({ docs: [offer(MAP), ad('one', 2, OCR_PROBLEM_BELOW - 1)] }));
    expect(lineOf(bad, 'ocr').level).toBe('problem');
    const unknown = documentHealth(input({ docs: [offer(MAP), ad('one', 2, undefined)] }));
    expect(lineOf(unknown, 'ocr')).toMatchObject({ level: 'check', text: '2 pages in 1 document; the confidence was not recorded (the case was built by an earlier version).' });
  });

  it('grades the mandatory coverage', () => {
    const at = (pct: number, critical: number) => lineOf(documentHealth(input({ stats: { mandatoryCoveragePct: pct, missingCritical: critical, missingNonCritical: 4 } })), 'coverage').level;
    expect(at(COVERAGE_OK_FROM, 0)).toBe('ok');
    expect(at(COVERAGE_OK_FROM, 1)).toBe('check');
    expect(at(COVERAGE_OK_FROM - 0.1, 0)).toBe('check');
    expect(at(COVERAGE_PROBLEM_BELOW, 3)).toBe('check');
    expect(at(COVERAGE_PROBLEM_BELOW - 0.1, 0)).toBe('problem');
    expect(lineOf(documentHealth(input({ stats: { mandatoryCoveragePct: 100, missingCritical: 0, missingNonCritical: 0 } })), 'coverage').text).toBe('100.0% have a value. None is missing.');
  });
});

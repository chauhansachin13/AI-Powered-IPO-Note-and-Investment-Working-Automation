// Two real offer documents, each with one route to its chapters taken away. The first prints its
// page numbers with a word ("Page | 92"). Read without that rule, its page numbers are still found
// as a sequence (pageSequence.ts); read without that rule and without the sequence, no page of it
// has a number and the contents list cannot be followed. The second is read with its contents page
// removed. In each case the chapters must still be found, on the same pages, and the readers must
// read the same values.
// Nothing here states a value of either document: each is compared with its own normal reading.
//
// The first run parses the two documents (a minute or two); later runs read the parse cache.

import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { terminateOcr, useNodePlatform } from '../src/cli/nodePlatform';
import { loadDocument, type LoadedDoc, type ManifestDoc } from '../src/cli/loadCase';
import { extractDocument } from '../src/engine/extract';
import { detectPrintedPage } from '../src/engine/pdf/layout';
import { CONTENTS_PAGE, assignSections, parseToc, titleKey } from '../src/engine/pdf/sections';
import type { OutlineEntry, ParsedDocument, ParsedPage, SectionRange, TableValue } from '../src/engine/types';

const prospectusOf = (caseFile: string): ManifestDoc => (JSON.parse(fs.readFileSync(caseFile, 'utf8')).documents as ManifestDoc[]).find((d) => d.docType === 'RHP')!;
const load = (caseFile: string) => loadDocument(prospectusOf(caseFile), 'u-test', '2026-12-01T10:00:00+05:30', () => {});

/** The chapters the readers go to, by the wordings of their titles. */
const READ = [/DEFINITIONS/, /RISK FACTORS?\b/, /^THE (OFFER|ISSUE)$/, /SUMMARY (OF )?.*FINANCIAL/, /CAPITAL STRUCTURE/, /OBJECTS? OF THE/, /BASIS (FOR|OF)/, /^(OUR BUSINESS|BUSINESS OVERVIEW)$/, /RESTATED/, /^OTHER FINANCIAL INFORMATION/, /TERMS (OF|FOR) THE|(OFFER|ISSUE) STRUCTURE/];

/** Every reading of the document, in a form that does not depend on page numbers. */
function readings(L: LoadedDoc, parsed: ParsedDocument): string[] {
  const ctx = extractDocument(structuredClone(L.doc), parsed);
  return ctx.out.map((c) => {
    let value: unknown = c.value;
    const t = c.value as TableValue | null;
    if (t && typeof t === 'object' && Array.isArray(t.columns) && Array.isArray(t.rows)) {
      const keep = t.columns.map((name) => !/\bpage\b/i.test(String(name)));
      value = { columns: t.columns.filter((_, i) => keep[i]), rows: t.rows.map((r) => r.filter((_, i) => keep[i])) };
    }
    return `${c.fieldKey}@${c.period ?? ''} = ${JSON.stringify(value)} (confidence ${c.confidence}${c.chapterNotFound ? `, chapter not found: ${c.chapterNotFound}` : ''})`;
  });
}

/** Chapters of `full` that stand on a page carrying their title, with the page each has in `other` (shifted back by `removed` pages). */
function placed(full: SectionRange[], other: SectionRange[], removed = 0) {
  return full
    .filter((s) => s.confirmed)
    .map((s) => ({ title: s.title, page: s.startPage, found: (other.find((o) => titleKey(o.title) === titleKey(s.title))?.startPage ?? NaN) + removed }));
}

beforeAll(() => {
  useNodePlatform();
});
afterAll(async () => {
  await terminateOcr();
});

describe('a prospectus whose page numbers are printed with a word, read without that rule', () => {
  let L: LoadedDoc;
  let bySequence: ParsedDocument;
  let without: ParsedDocument;
  beforeAll(async () => {
    L = await load('data/cases/matangi.case.json');
    const read = (pageSequence: boolean): ParsedDocument => {
      const pages: ParsedPage[] = structuredClone(L.parsed.pages);
      for (const p of pages) p.printedPage = detectPrintedPage(p.lines, p.height, { worded: false });
      return { ...L.parsed, pages, ...assignSections(pages, 'auto', L.parsed.outline ?? [], { pageSequence }) };
    };
    bySequence = read(true);
    without = read(false);
  }, 900_000);

  it('finds its page numbers as a sequence: the same numbers, and the same chapters from the contents list', () => {
    const numbers = (d: ParsedDocument) => new Map(d.pages.filter((p) => p.printedPage).map((p) => [p.pageNo, p.printedPage]));
    const normal = numbers(L.parsed);
    const seq = numbers(bySequence);
    expect(seq.size).toBeGreaterThan(L.parsed.pages.length * 0.9);
    expect([...seq].filter(([pg, n]) => normal.has(pg) && normal.get(pg) !== n)).toEqual([]);
    expect(bySequence.sections.every((s) => s.method === 'contents')).toBe(true);
    expect(bySequence.sections.map((s) => `${s.title}@${s.startPage}`)).toEqual(L.parsed.sections.map((s) => `${s.title}@${s.startPage}`));
    expect(readings(L, bySequence)).toEqual(readings(L, L.parsed));
  });

  it('without the sequence either, has no page number left, so the contents list cannot be followed', () => {
    const numbered = (pages: ParsedPage[]) => pages.filter((p) => p.printedPage).length;
    expect(numbered(L.parsed.pages)).toBeGreaterThan(L.parsed.pages.length * 0.9);
    expect(numbered(without.pages)).toBeLessThan(L.parsed.pages.length * 0.05);
    expect(L.parsed.sections.every((s) => s.method === 'contents')).toBe(true);
    expect(without.sections.some((s) => s.method === 'contents')).toBe(false);
  });

  it('still finds every chapter that stands on a page carrying its title, on the same page', () => {
    const chapters = placed(L.parsed.sections, without.sections);
    expect(chapters.length).toBeGreaterThanOrEqual(30);
    expect(chapters.filter((c) => c.found !== c.page)).toEqual([]);
    for (const re of READ) expect(without.sections.some((s) => re.test(titleKey(s.title))), String(re)).toBe(true);
  });

  it('reads the same values, at the same confidence', () => {
    expect(readings(L, without)).toEqual(readings(L, L.parsed));
  });
});

describe('a prospectus read with its contents page removed', () => {
  let L: LoadedDoc;
  let contents: number[];
  /** The document without its contents pages, pages numbered again; the bookmarks follow, or are dropped too. */
  const cut = (bookmarks: boolean): ParsedDocument => {
    const pages: ParsedPage[] = structuredClone(L.parsed.pages).filter((p) => !contents.includes(p.pageNo));
    pages.forEach((p, i) => (p.pageNo = i + 1));
    const before = (n: number) => contents.filter((c) => c < n).length;
    const outline: OutlineEntry[] = bookmarks ? (L.parsed.outline ?? []).filter((b) => !contents.includes(b.page)).map((b) => ({ ...b, page: b.page - before(b.page) })) : [];
    return { ...L.parsed, pages, outline, ...assignSections(pages, 'auto', outline) };
  };
  beforeAll(async () => {
    L = await load('data/cases/watrana.case.json');
    contents = L.parsed.pages.filter((p) => p.pageNo <= 20 && CONTENTS_PAGE.test(p.text)).map((p) => p.pageNo);
  }, 900_000);

  it('has a contents list to remove, and none afterwards', () => {
    expect(contents.length).toBeGreaterThan(0);
    expect(parseToc(L.parsed.pages).length).toBeGreaterThanOrEqual(30);
    expect(parseToc(cut(true).pages)).toEqual([]);
    // every chapter starts after the contents list: one shift brings the pages back
    expect(L.parsed.sections.every((s) => s.startPage > Math.max(...contents))).toBe(true);
  });

  it('finds its chapters from the bookmarks of the file, on the same pages', () => {
    const doc = cut(true);
    expect((L.parsed.outline ?? []).length).toBeGreaterThan(0);
    const by = doc.sections.filter((s) => s.method === 'bookmarks').length;
    expect(by).toBeGreaterThan(doc.sections.length * 0.9);
    const chapters = placed(L.parsed.sections, doc.sections, contents.length);
    expect(chapters.length).toBeGreaterThanOrEqual(30);
    expect(chapters.filter((c) => c.found !== c.page)).toEqual([]);
    expect(readings(L, doc)).toEqual(readings(L, L.parsed));
  });

  it('finds the chapters the readers go to from the page headings when the file has no bookmarks either', () => {
    const doc = cut(false);
    expect(doc.sections.length).toBeGreaterThanOrEqual(30);
    expect(doc.sections.every((s) => s.method === 'headings')).toBe(true);
    const chapters = placed(L.parsed.sections, doc.sections, contents.length);
    const read = chapters.filter((c) => READ.some((re) => re.test(titleKey(c.title))));
    expect(read.length).toBeGreaterThanOrEqual(READ.length);
    expect(read.filter((c) => c.found !== c.page)).toEqual([]);
    // of all its chapters, nine in ten are on the same page
    expect(chapters.filter((c) => c.found === c.page).length).toBeGreaterThanOrEqual(chapters.length * 0.9);
    expect(readings(L, doc)).toEqual(readings(L, L.parsed));
  });
});

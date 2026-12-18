// Table-of-contents parsing and section ranges.
//
// A prospectus is read chapter by chapter, so every reader depends on knowing where each chapter
// starts. The first route is the contents list with the page numbers printed on the pages. When
// that route cannot be followed (a contents layout or a page-number style not seen before), the
// chapters are found from the bookmarks of the PDF, where it has them, and from their headings on
// the pages themselves: work on the structure of financial prospectuses (the FinTOC shared tasks,
// FNP workshop 2019 to 2022) treats a contents list and the titles detected in the body as two
// views of the same structure, and each can stand in for the other. Every chapter records which
// route placed it and whether its start page carries its title.

import type { OutlineEntry, ParsedPage, SectionMethod, SectionRange } from '../types';
import { fillPageNumbers } from './pageSequence';
import { standardChapter } from './standardChapters';

export interface TocEntry {
  title: string;
  printed: number;
  level: number;
}

const TOC_LINE = /^(.{3,140}?)\s*(?:\.{2,}|…+|\s{2,}|\.\s)\s*\.*\s*(\d{1,4})\s*$/;
// Single-space-separated TOC entries (common in SME prospectuses without leader dots):
// require a letter-bearing title starting with a capital letter and a trailing printed page number.
const SIMPLE_TOC_LINE = /^([A-Z][A-Za-z0-9 &(),.’'’\/–—-]{2,140}?)\s+(\d{1,4})\s*$/;
const BARE_TOC_PAGE = /^(?:[IVXLC]+\.\s+)?(\d{1,4})\s*(.*)$/;

function parseSimpleToc(tocPages: ParsedPage[], pageCount: number): TocEntry[] {
  const entries: TocEntry[] = [];
  for (const p of tocPages) {
    const lines = p.text.split('\n').map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (/^(?:table of contents?|contents|section\s+contents\s+page\s+no\.?)$/i.test(ln.replace(/\s+/g, ' '))) continue;
      if (/^[IVXLC]+\.\s+[A-Z ]+$/.test(ln) && !/\d+$/.test(ln)) continue; // part banner without page number
      let title: string | null = null;
      let printed: number | null = null;
      const m = SIMPLE_TOC_LINE.exec(ln);
      if (m) {
        title = m[1];
        printed = +m[2];
      } else if (i + 1 < lines.length && /^[A-Z][A-Z0-9 &(),.’'’\/–—-]{3,140}$/.test(ln) && !/\d$/.test(ln)) {
        // Wrapped title whose page number sits on the next line ("CERTAIN CONVENTIONS ... AND" / "19" / "MARKET DATA..."
        // or "MAIN PROVISIONS OF ... OUR" / "VIII. 370" / "COMPANY")
        const b = BARE_TOC_PAGE.exec(lines[i + 1]);
        if (b && +b[1] >= 1 && +b[1] <= pageCount) {
          printed = +b[1];
          let cont = b[2].trim();
          if (!cont && i + 2 < lines.length && /^[A-Z][A-Z0-9 &(),.’'’\/–—-]{2,80}$/.test(lines[i + 2]) && !/\d$/.test(lines[i + 2])) {
            cont = lines[i + 2];
            i++;
          }
          title = `${ln} ${cont}`.trim();
          i++;
        }
      }
      if (!title || printed === null || printed < 1 || printed > pageCount) continue;
      title = title.replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
      if (!/[A-Za-z]{3,}/.test(title) || /table of contents?\b/i.test(title)) continue;
      if (/\b(?:19|20)\d{2}\b/.test(String(printed)) && printed > pageCount) continue;
      entries.push({ title, printed, level: /^section\s*[-–—]?\s*[ivxlc\d]+\b/i.test(title) ? 1 : 2 });
    }
  }
  if (entries.length < HEADINGS_MIN_FOUND) return [];
  // Monotonicity gate: printed page numbers in a real contents list do not jump backward.
  let nonDec = 0;
  for (let i = 1; i < entries.length; i++) if (entries[i].printed >= entries[i - 1].printed) nonDec++;
  return nonDec >= Math.floor((entries.length - 1) * 0.9) ? entries : [];
}

export function parseToc(pages: ParsedPage[]): TocEntry[] {
  // "Table of Contents", or "Table of Content" as some SME prospectuses print it
  const tocPages = pages.slice(0, 20).filter((p) => /table of contents?\b|^\s*contents\s*$/im.test(p.text));
  const entries: TocEntry[] = [];
  for (const p of tocPages) {
    const lines = p.text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      let ln = lines[i].trim();
      // the heading itself, which would otherwise be joined to the first entry as a wrapped title
      if (/^(?:table of contents?|contents)$/i.test(ln.replace(/\s+/g, ' '))) continue;
      let m = TOC_LINE.exec(ln);
      if (!m && i + 1 < lines.length) {
        // title wrapped onto the next line: "MANAGEMENT'S DISCUSSION AND ANALYSIS OF ... OF\nOPERATIONS ..... 405"
        const joined = `${ln} ${lines[i + 1].trim()}`;
        const m2 = TOC_LINE.exec(joined);
        if (m2 && !/\d{1,4}\s*$/.test(ln)) {
          m = m2;
          i++;
        }
      }
      if (!m) continue;
      const title = m[1].replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
      if (!/[A-Za-z]{3,}/.test(title) || /table of contents?\b/i.test(title)) continue;
      // "SECTION III - INTRODUCTION", "SECTION - III INTRODUCTION", "SECTION VII- ISSUE RELATED INFORMATION"
      entries.push({ title, printed: +m[2], level: /^section\s*[-–—]?\s*[ivxlc\d]+\b/i.test(title) ? 1 : 2 });
    }
  }
  if (entries.length < HEADINGS_MIN_FOUND) {
    const simple = parseSimpleToc(tocPages, pages.length);
    if (simple.length > entries.length) return simple;
  }
  return entries;
}

export function printedIndex(pages: ParsedPage[]): Record<string, number> {
  const idx: Record<string, number> = {};
  for (const p of pages) if (p.printedPage && !(p.printedPage in idx)) idx[p.printedPage] = p.pageNo;
  return idx;
}

/** Most common offset physical - printed among numbered pages. */
export function pageOffset(pages: ParsedPage[]): number | null {
  const counts = new Map<number, number>();
  for (const p of pages) {
    if (!p.printedPage || !/^\d+$/.test(p.printedPage)) continue;
    const off = p.pageNo - +p.printedPage;
    counts.set(off, (counts.get(off) ?? 0) + 1);
  }
  let best: number | null = null;
  let n = 0;
  for (const [k, v] of counts) if (v > n) {
    best = k;
    n = v;
  }
  return best;
}

interface Start {
  title: string;
  level: number;
  start: number;
  method?: SectionMethod;
  confirmed?: boolean;
}

/** Section ranges from their starts, in document order: a section ends just before the next one of the same or a higher level. */
function ranges(resolved: Start[], pageCount: number): SectionRange[] {
  const out: SectionRange[] = [];
  for (let i = 0; i < resolved.length; i++) {
    const e = resolved[i];
    // the section ends just before the next entry of the same or a higher level
    let end = pageCount;
    for (let j = i + 1; j < resolved.length; j++) {
      if (resolved[j].level <= e.level || e.level === 2) {
        end = Math.max(e.start, resolved[j].start - (resolved[j].start > e.start ? 1 : 0));
        break;
      }
    }
    out.push({
      title: e.title,
      startPage: e.start,
      endPage: Math.min(end, pageCount),
      level: e.level,
      ...(e.method ? { method: e.method } : {}),
      ...(e.confirmed !== undefined ? { confirmed: e.confirmed } : {}),
    });
  }
  return out;
}

export function buildSections(pages: ParsedPage[], toc: TocEntry[], index: Record<string, number>): SectionRange[] {
  if (!toc.length) return [];
  const off = pageOffset(pages);
  const resolved = toc
    .map((e) => {
      const phys = index[String(e.printed)] ?? (off !== null ? e.printed + off : null);
      return phys ? { ...e, start: phys } : null;
    })
    .filter((x): x is TocEntry & { start: number } => !!x)
    .map((x) => ({ ...x, method: 'contents' as const, confirmed: pageStartsWith(pages[x.start - 1], x.title) }));
  return ranges(resolved, pages.length);
}

// ---------------------------------------------------------------------------------------------
// Chapters from the headings on the pages
// ---------------------------------------------------------------------------------------------

/** A chapter heading starts on the first or second line of its page (a section title may sit above it). */
export const HEADING_LINES = 4;
/** A heading may run over this many lines. */
const HEADING_SPAN = 3;
/** A line in capitals at least this long that is not a heading is one that wraps: the next line is its ending, not a heading. */
const WRAPPED_LINE_CHARS = 45;
/** Only a long document (a prospectus) is given chapters from its headings. */
export const HEADINGS_MIN_PAGES = 100;
/** Fewer headings than this is not a chapter structure. */
export const HEADINGS_MIN_FOUND = 8;

/** How titles are compared: capitals, punctuation and spacing ignored. */
export function titleKey(s: string): string {
  return s
    .toUpperCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^A-Z0-9']+/g, ' ')
    .trim();
}

const SECTION_LINE = /^SECTION [IVXLC\d]+ \S/;

// Chapter titles of an Indian offer document, in the order the SEBI (ICDR) Regulations lay them
// out, in the wordings issuers use (offer or issue, singular or plural). Used when the document's
// own contents list cannot be read; matched against the whole heading line (titleKey form).
const STANDARD_CHAPTERS: RegExp[] = [
  /^DEFINITIONS AND ABBREVIATIONS?$/,
  /^CERTAIN CONVENTIONS\b.{0,120}$/,
  /^FORWARD LOOKING STATEMENTS?$/,
  /^SUMMARY OF THE (OFFER|ISSUE) DOCUMENT$/,
  /^(OFFER|ISSUE) DOCUMENT SUMMARY$/,
  /^RISK FACTORS?$/,
  /^THE (OFFER|ISSUE)$/,
  /^SUMMARY (OF )?(THE |OUR )?(RESTATED )?(CONSOLIDATED |STANDALONE )?FINANCIAL (INFORMATION|STATEMENTS?)$/,
  /^SUMMARY OF CONTINGENT LIABILIT(Y|IES)$/,
  /^SUMMARY OF RELATED PARTY TRANSACTIONS$/,
  /^GENERAL INFORMATION$/,
  /^CAPITAL STRUCTURE$/,
  /^OBJECTS? OF THE (OFFER|ISSUE)$/,
  /^BASIS (FOR|OF) (THE )?(OFFER|ISSUE) PRICE$/,
  /^STATEMENT OF (POSSIBLE )?(SPECIAL )?(DIRECT )?TAX BENEFITS\b.{0,80}$/,
  /^INDUSTRY OVERVIEW$/,
  /^(OUR BUSINESS|BUSINESS OVERVIEW)$/,
  /^KEY (INDUSTRY )?REGULATIONS( AND POLICIES)?( IN INDIA)?$/,
  /^(OUR )?HISTORY AND (CERTAIN )?(OTHER )?CORPORATE (MATTERS|STRUCTURE)$/,
  /^OUR MANAGEMENT$/,
  /^OUR PROMOTERS?( AND)? PROMOTER GROUP$/,
  /^(OUR )?GROUP (COMPAN(Y|IES)|ENTIT(Y|IES))$/,
  /^OUR PRINCIPAL SHAREHOLDERS$/,
  /^OUR SUBSIDIAR(Y|IES)$/,
  /^DIVIDEND POLICY$/,
  // not the bare "FINANCIAL INFORMATION": that is the title of the part, and the last line of longer headings
  /^RESTATED (CONSOLIDATED |STANDALONE )?(SUMMARY )?FINANCIAL (INFORMATION|STATEMENTS?)$/,
  /^FINANCIAL (INFORMATION|STATEMENTS?) AS RESTATED$/,
  /^FINANCIAL INFORMATION OF (THE|OUR) COMPANY$/,
  /^(UNAUDITED )?PRO ?FORMA (CONSOLIDATED |CONDENSED |COMBINED )*FINANCIAL (INFORMATION|STATEMENTS?)$/,
  /^RELATED PARTY TRANSACTIONS$/,
  /^OTHER FINANCIAL INFORMATION$/,
  /^CAPITALI[SZ]ATION STATEMENT$/,
  /^(CERTIFICATE ON |STATEMENT OF )?FINANCIAL INDEBTEDNESS$/,
  /^MANAGEMENT('S|S)? DISCUSSION AND ANALYSIS OF\b.{0,80}$/,
  /^OUTSTANDING LITIGATIONS? AND (OTHER )?MATERIAL DEVELOPMENTS?$/,
  /^GOVERNMENT AND (OTHER )?(STATUTORY )?APPROVALS$/,
  /^OTHER REGULATORY AND STATUTORY DISCLOSURES$/,
  /^TERMS (OF|FOR) THE (OFFER|ISSUE)$/,
  /^(OFFER|ISSUE) STRUCTURE$/,
  /^(OFFER|ISSUE) PROCEDURE$/,
  /^RESTRICTIONS? ON FOREIGN OWNERSHIP OF INDIAN SECURITIES$/,
  /^(MAIN PROVISIONS OF|DESCRIPTION OF EQUITY SHARES AND TERMS OF) (THE |OUR )?ARTICLES? OF ASSOCIATION\b.{0,40}$/,
  /^MATERIAL CONTRACTS AND DOCUMENTS FOR INSPECTION$/,
  /^DECLARATIONS?$/,
];

/** A standard chapter title as printed, or worded a little differently (standardChapters.ts). */
function isStandardChapter(key: string): boolean {
  return STANDARD_CHAPTERS.some((re) => re.test(key)) || standardChapter(key) !== null;
}

export const CONTENTS_PAGE = /table of contents?\b|^\s*contents\s*$/im;
/** A line of the contents list: a title, leader dots and a page number. */
const CONTENTS_LINE = /(?:\.{2,}|…)\s*\d{1,4}\s*$/;

/** A line that can be (part of) a chapter heading: printed in capitals, with words in it, and not a line of the contents list. */
function capitals(t: string): boolean {
  return /[A-Z]{3,}/.test(t) && t === t.toUpperCase() && !CONTENTS_LINE.test(t);
}

/**
 * The headings at the top of a page: `levelOf` says whether a line (or two or three lines read as
 * one, for a heading that wraps) is a title, and at what level. The longest reading is tried first.
 */
function headingsAt(p: ParsedPage, levelOf: (key: string, lines: number) => number): { title: string; level: number }[] {
  const top = p.lines.slice(0, HEADING_LINES + HEADING_SPAN - 1).map((l) => l.text.trim().replace(/\s+/g, ' '));
  const out: { title: string; level: number }[] = [];
  let i = 0;
  while (i < HEADING_LINES && i < top.length) {
    if (!capitals(top[i])) {
      i++;
      continue;
    }
    let used = 0;
    for (let span = Math.min(HEADING_SPAN, top.length - i); span >= 1 && !used; span--) {
      const part = top.slice(i, i + span);
      if (!part.every(capitals)) continue;
      const title = part.join(' ');
      const level = levelOf(titleKey(title), span);
      if (level) {
        out.push({ title, level });
        used = span;
      }
    }
    if (used) i += used;
    else if (top[i].length >= WRAPPED_LINE_CHARS) {
      // a long line that is not a title, and the lines it runs on into
      i++;
      while (i < top.length && capitals(top[i])) i++;
    } else i++;
  }
  return out;
}

/** Whether the page carries this title as a heading at its top. */
export function pageStartsWith(p: ParsedPage | undefined, title: string): boolean {
  if (!p) return false;
  const want = titleKey(title);
  return headingsAt(p, (key) => (key === want ? 1 : 0)).length > 0;
}

/**
 * Chapters found from the headings printed on the pages: a line in capitals at the top of a page
 * that is one of the document's own chapter titles (from its contents list, when that could be
 * read: `toc`) or a standard chapter title of an offer document. The page numbers of the contents
 * list are not used, so this works when they cannot be matched to the pages. A heading that repeats
 * the title of the chapter the page is already in (a running header) does not start a new one.
 */
export function headingSections(pages: ParsedPage[], toc: TocEntry[]): SectionRange[] {
  const known = new Map<string, TocEntry>();
  for (const e of toc) if (!known.has(titleKey(e.title))) known.set(titleKey(e.title), e);
  const levelOf = (key: string, lines: number): number => {
    if (known.size) return known.get(key)?.level ?? 0;
    // "SECTION III - INTRODUCTION" is taken on its own line: the chapter title under it is not part of it
    if (lines === 1 && SECTION_LINE.test(key)) return 1;
    return isStandardChapter(key) ? 2 : 0;
  };
  const starts: Start[] = [];
  const current: Record<number, string | null> = { 1: null, 2: null };
  for (const p of pages) {
    // the contents list names every chapter, and is not one
    if (p.pageNo <= 20 && CONTENTS_PAGE.test(p.text)) continue;
    for (const h of headingsAt(p, levelOf)) {
      const key = titleKey(h.title);
      if (current[h.level] === key) continue;
      current[h.level] = key;
      if (h.level === 1) current[2] = null;
      starts.push({ title: h.title, level: h.level, start: p.pageNo, method: 'headings', confirmed: true });
    }
  }
  return ranges(starts, pages.length);
}

/**
 * Chapters from the bookmarks of the PDF. A bookmark counts when its title is one of the
 * document's own chapter titles (from its contents list, when that could be read) or a standard
 * chapter title of an offer document; the level comes from the title, not from the depth of the
 * bookmark, as a file put together from several parts nests its chapters under one bookmark for
 * each part. Bookmarks for anything else (sub-headings, the parts themselves) are passed over.
 */
export function bookmarkSections(pages: ParsedPage[], toc: TocEntry[], outline: OutlineEntry[]): SectionRange[] {
  if (!outline.length) return [];
  const known = new Map<string, TocEntry>();
  for (const e of toc) if (!known.has(titleKey(e.title))) known.set(titleKey(e.title), e);
  const byTitle = new Map<string, Start>();
  for (const b of outline) {
    if (!(b.page >= 1 && b.page <= pages.length)) continue;
    const key = titleKey(b.title);
    const level = known.size ? (known.get(key)?.level ?? 0) : SECTION_LINE.test(key) ? 1 : isStandardChapter(key) ? 2 : 0;
    if (!level) continue;
    const start: Start = { title: known.get(key)?.title ?? b.title.replace(/\s+/g, ' ').trim(), level, start: b.page, method: 'bookmarks', confirmed: pageStartsWith(pages[b.page - 1], b.title) };
    // A title bookmarked twice (a sub-heading of the same name, or one bookmark for each part of a
    // merged file): the bookmark whose page starts with the title is the chapter; where both or
    // neither do, the title is taken where it first stands.
    const first = byTitle.get(key);
    if (!first || (!first.confirmed && start.confirmed)) byTitle.set(key, start);
  }
  const starts = [...byTitle.values()];
  starts.sort((a, b) => a.start - b.start || a.level - b.level);
  return ranges(starts, pages.length);
}

/**
 * One map from several routes. `base` is the route chosen for the document; each chapter of it
 * whose start page does not carry its title is moved to the page another route gives for the same
 * title when that page does carry it, and chapters the base could not place at all are added from
 * the other routes where the page carries the title. The route that placed each chapter is kept on it.
 */
function combine(base: SectionRange[], others: SectionRange[][], pageCount: number): SectionRange[] {
  const starts: Start[] = base.map((s) => ({ title: s.title, level: s.level, start: s.startPage, method: s.method, confirmed: s.confirmed }));
  const have = new Set(starts.map((s) => titleKey(s.title)));
  let moved = false;
  for (const s of starts) {
    if (s.confirmed) continue;
    const key = titleKey(s.title);
    for (const route of others) {
      const alt = route.find((o) => o.confirmed && o.level === s.level && titleKey(o.title) === key);
      if (!alt) continue;
      if (alt.startPage !== s.start) moved = true;
      s.start = alt.startPage;
      s.method = alt.method;
      s.confirmed = true;
      break;
    }
  }
  for (const route of others) {
    for (const o of route) {
      const key = titleKey(o.title);
      if (have.has(key) || !o.confirmed) continue;
      // the same chapter under a title read a little differently (a heading that takes in the line
      // below it): one chapter of a level starts at the top of a page, and the map has it
      if (starts.some((s) => s.start === o.startPage && s.level === o.level)) continue;
      have.add(key);
      starts.push({ title: o.title, level: o.level, start: o.startPage, method: o.method, confirmed: true });
      moved = true;
    }
  }
  if (!moved) return ranges(starts, pageCount);
  // document order again: by page, a section title before the chapter that starts on its page
  const order = starts.map((s, i) => ({ s, i }));
  order.sort((a, b) => a.s.start - b.s.start || a.s.level - b.s.level || a.i - b.i);
  return ranges(order.map((x) => x.s), pageCount);
}

/**
 * How the chapters of a document are found. 'auto' is what the application does: the contents list
 * and printed page numbers, checked against the headings on the pages. The other two are for
 * testing the second route on documents where the first works: 'headings' takes the titles from the
 * contents list but ignores its page numbers, 'headings-only' ignores the contents list altogether,
 * and 'none' finds no chapters (what a reader is left with when neither route works).
 */
export type SectionRoute = 'auto' | 'headings' | 'headings-only' | 'none';

/**
 * The chapters of a document, from three routes: the contents list with the printed page numbers,
 * the bookmarks of the PDF, and the headings on the pages. For a long document the contents route
 * is checked against the pages: a chapter is confirmed when the page it is said to start on carries
 * its title. While at least half of its chapters are confirmed it is the base. When it is not (none
 * at all when the contents list or the page numbers could not be read), the base is the bookmarks
 * or the headings, whichever gives more chapters, provided that is a chapter structure (eight or
 * more) and more than twice what the contents route confirmed. Whatever the base, a chapter whose start
 * page does not carry its title is moved to the page another route gives when that page does, and a
 * chapter only another route could place is added (`combine`).
 */
export function findSections(pages: ParsedPage[], printedPageIndex: Record<string, number>, route: SectionRoute = 'auto', outline: OutlineEntry[] = []): SectionRange[] {
  if (route === 'none') return [];
  const toc = route === 'headings-only' ? [] : parseToc(pages);
  if (route !== 'auto') return headingSections(pages, toc);
  const byContents = buildSections(pages, toc, printedPageIndex);
  if (pages.length < HEADINGS_MIN_PAGES) return byContents;
  const confirmed = byContents.filter((s) => s.confirmed).length;
  const byBookmarks = bookmarkSections(pages, toc, outline);
  const contentsHolds = byContents.length > 0 && confirmed * 2 >= byContents.length;
  // every chapter of the contents route stands on its own page: nothing for another route to add
  if (contentsHolds && confirmed === byContents.length) return byContents;
  const byHeadings = headingSections(pages, toc);
  if (contentsHolds) return combine(byContents, [byBookmarks, byHeadings], pages.length);
  // the contents route does not hold: the bookmarks (pages given by the file itself) or the
  // headings, whichever gives more chapters, when that is a chapter structure at all
  const enough = (r: SectionRange[]) => r.length >= HEADINGS_MIN_FOUND && r.length > confirmed * 2;
  if (enough(byBookmarks) && byBookmarks.length >= byHeadings.length) return combine(byBookmarks, [byHeadings, byContents], pages.length);
  if (enough(byHeadings)) return combine(byHeadings, [byBookmarks, byContents], pages.length);
  return byContents;
}

export function sectionOf(sections: SectionRange[], page: number): string | null {
  let best: SectionRange | null = null;
  for (const s of sections) if (page >= s.startPage && page <= s.endPage && (!best || s.level >= best.level)) best = s;
  return best?.title ?? null;
}

/**
 * Section names for every page, from the table of contents and the printed page numbers (with the
 * numbers of a run found as a sequence for pages the page-number reader left without one). Run when a
 * document is parsed and again when a parse is read back from a cache, so a change to how sections
 * are found applies without parsing (and OCR) again.
 */
export function assignSections(
  pages: ParsedPage[],
  route: SectionRoute = 'auto',
  outline: OutlineEntry[] = [],
  opts: { pageSequence?: boolean } = {},
): { printedPageIndex: Record<string, number>; sections: SectionRange[] } {
  // pages whose number is printed in a form the page-number reader does not know (pageSequence.ts);
  // `pageSequence: false` is for tests of a document whose page numbers cannot be read at all
  if (opts.pageSequence !== false) fillPageNumbers(pages);
  const printedPageIndex = printedIndex(pages);
  const sections = findSections(pages, printedPageIndex, route, outline);
  for (const p of pages) p.section = sectionOf(sections, p.pageNo);
  return { printedPageIndex, sections };
}

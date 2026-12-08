// Table-of-contents parsing and section ranges.

import type { ParsedPage, SectionRange } from '../types';

export interface TocEntry {
  title: string;
  printed: number;
  level: number;
}

const TOC_LINE = /^(.{3,140}?)\s*(?:\.{2,}|…+|\s{2,}|\.\s)\s*\.*\s*(\d{1,4})\s*$/;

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

export function buildSections(pages: ParsedPage[], toc: TocEntry[], index: Record<string, number>): SectionRange[] {
  if (!toc.length) return [];
  const off = pageOffset(pages);
  const resolved = toc
    .map((e) => {
      const phys = index[String(e.printed)] ?? (off !== null ? e.printed + off : null);
      return phys ? { ...e, start: phys } : null;
    })
    .filter((x): x is TocEntry & { start: number } => !!x);
  const out: SectionRange[] = [];
  for (let i = 0; i < resolved.length; i++) {
    const e = resolved[i];
    // the section ends just before the next entry of the same or a higher level
    let end = pages.length;
    for (let j = i + 1; j < resolved.length; j++) {
      if (resolved[j].level <= e.level || e.level === 2) {
        end = Math.max(e.start, resolved[j].start - (resolved[j].start > e.start ? 1 : 0));
        break;
      }
    }
    out.push({ title: e.title, startPage: e.start, endPage: Math.min(end, pages.length), level: e.level });
  }
  return out;
}

export function sectionOf(sections: SectionRange[], page: number): string | null {
  let best: SectionRange | null = null;
  for (const s of sections) if (page >= s.startPage && page <= s.endPage && (!best || s.level >= best.level)) best = s;
  return best?.title ?? null;
}

/**
 * Section names for every page, from the table of contents and the printed page numbers. Run when a
 * document is parsed and again when a parse is read back from a cache, so a change to how sections
 * are found applies without parsing (and OCR) again.
 */
export function assignSections(pages: ParsedPage[]): { printedPageIndex: Record<string, number>; sections: SectionRange[] } {
  const printedPageIndex = printedIndex(pages);
  const sections = buildSections(pages, parseToc(pages), printedPageIndex);
  for (const p of pages) p.section = sectionOf(sections, p.pageNo);
  return { printedPageIndex, sections };
}

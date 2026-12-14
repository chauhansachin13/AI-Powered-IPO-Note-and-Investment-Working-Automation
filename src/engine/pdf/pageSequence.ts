// Printed page numbers found as a sequence, whatever their printed form.
//
// The page-number reader (layout.ts) knows the forms it has met ("92", "Page | 92", "- 92 -",
// "92 | Page"). A new prospectus may print another, and then no printed page is mapped, the
// contents list cannot be placed and no chapter is found from it. Déjean and Meunier ("Versatile
// page numbering analysis", Document Recognition and Retrieval XV, SPIE 6815, 2008) find page
// numbers without a list of forms: a page number is a number near the top or the bottom of the page
// that goes up by one from each page to the next. So among the whole numbers in the first and last
// lines of every page, runs of pages are found where the number minus the page's position stays the
// same, and a page the reader gave no number takes the number of its run. Only a number printed on
// the page itself is taken: a page with none stays without one.

import type { ParsedPage } from '../types';

/** Lines at the top and at the bottom of a page where a page number is looked for. */
export const BAND_LINES = 3;
/** Pages that must carry the sequence for it to count. */
export const MIN_RUN = 5;
/** Pages in a run that may show no number of the sequence (a full-page picture, a blank page). */
export const MAX_GAP = 3;
/** The highest page number taken. */
const MAX_PAGE = 3000;

type Page = Pick<ParsedPage, 'pageNo' | 'lines' | 'printedPage'>;

/** Whole numbers standing alone in the first and last lines: not part of an amount (1,234), a decimal (12.5) or a date (30.09.2026). */
export function numbersAtEdges(p: Page): number[] {
  const n = p.lines.length;
  const band = n <= 2 * BAND_LINES ? p.lines : [...p.lines.slice(0, BAND_LINES), ...p.lines.slice(n - BAND_LINES)];
  const out = new Set<number>();
  for (const l of band) {
    for (const m of l.text.matchAll(/(?<![\d,./-])(\d{1,4})(?![\d,]|\.\d|\/\d)/g)) {
      const v = +m[1];
      if (v >= 1 && v <= MAX_PAGE) out.add(v);
    }
  }
  return [...out];
}

/**
 * Gives a printed page number, in place, to every page that has none and carries the number of a
 * run: at least MIN_RUN pages, gaps of at most MAX_GAP, where the number minus the page's position
 * is the same. A page in more than one run takes the longest. Returns the pages it numbered.
 */
export function fillPageNumbers(pages: Page[]): number[] {
  const byOffset = new Map<number, Set<number>>();
  for (const p of pages) {
    for (const v of numbersAtEdges(p)) {
      const o = v - p.pageNo;
      let s = byOffset.get(o);
      if (!s) byOffset.set(o, (s = new Set()));
      s.add(p.pageNo);
    }
  }
  const best = new Map<number, { offset: number; length: number }>();
  const keep = (offset: number, run: number[]) => {
    if (run.length < MIN_RUN) return;
    for (const pg of run) {
      const b = best.get(pg);
      if (!b || run.length > b.length) best.set(pg, { offset, length: run.length });
    }
  };
  for (const [offset, set] of byOffset) {
    let run: number[] = [];
    for (const pg of [...set].sort((a, b) => a - b)) {
      if (run.length && pg - run[run.length - 1] > MAX_GAP + 1) {
        keep(offset, run);
        run = [];
      }
      run.push(pg);
    }
    keep(offset, run);
  }
  const filled: number[] = [];
  for (const p of pages) {
    if (p.printedPage) continue;
    const b = best.get(p.pageNo);
    if (!b) continue;
    p.printedPage = String(p.pageNo + b.offset);
    filled.push(p.pageNo);
  }
  return filled;
}

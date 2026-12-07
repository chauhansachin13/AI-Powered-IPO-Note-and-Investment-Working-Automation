// Figure columns of a table read from positioned text. A column is found from where its figures
// stand; a heading cell belongs to the column it is centred on.

import type { Line } from '../types';

export interface Band {
  x0: number;
  x1: number;
  /** heading cells of the column, in reading order */
  head: string[];
}

/** The x-ranges the given cells occupy, merged where they overlap: one per figure column. */
export function bandsOf(cells: { x0: number; x1: number }[]): Band[] {
  const bands: Band[] = [];
  for (const s of [...cells].sort((a, b) => a.x0 - b.x0)) {
    const b = bands[bands.length - 1];
    if (b && s.x0 <= b.x1 + 1) b.x1 = Math.max(b.x1, s.x1);
    else bands.push({ x0: s.x0, x1: s.x1, head: [] });
  }
  return bands;
}

/**
 * Give each heading cell to the column it is centred on. A column reaches half way to its
 * neighbours, since a heading is often wider than the figures under it. A heading that spans
 * several columns belongs to each of them. Cells centred left of the first column (the headings of
 * the text columns) are left out.
 */
export function assignHeadings(bands: Band[], headingLines: Line[]): void {
  const reach = bands.map((b, k) => {
    const gapL = k > 0 ? b.x0 - bands[k - 1].x1 : bands.length > 1 ? bands[1].x0 - b.x1 : 80;
    const gapR = k + 1 < bands.length ? bands[k + 1].x0 - b.x1 : bands.length > 1 ? b.x0 - bands[k - 1].x1 : 80;
    return { from: b.x0 - gapL / 2, to: b.x1 + gapR / 2 };
  });
  for (const ln of headingLines)
    for (const c of ln.cells) {
      const spanned = bands.filter((b) => Math.min(c.x1, b.x1) - Math.max(c.x0, b.x0) >= 0.5 * (b.x1 - b.x0));
      const mid = (c.x0 + c.x1) / 2;
      const own = bands.filter((_, k) => mid >= reach[k].from && mid < reach[k].to);
      for (const b of spanned.length >= 2 ? spanned : own) b.head.push(c.text.trim());
    }
}

/** Whether a cell stands in a column. */
export function inBand(c: { x0: number; x1: number }, b: Band): boolean {
  return Math.min(c.x1, b.x1) - Math.max(c.x0, b.x0) > 0;
}

/**
 * A footnote mark printed raised beside a word comes out as a line of its own just above that
 * word's line ("#" over "General Corporate Purposes"). True when line i is such a mark: its one
 * cell holds only marks and the next line, a few points below, has a cell ending just left of it.
 */
export function isRaisedMark(lines: Line[], i: number): boolean {
  const ln = lines[i];
  const next = lines[i + 1];
  if (!next || ln.cells.length !== 1 || !/^(?:[*#^@&$†‡]|\(\d{1,2}\))+$/.test(ln.cells[0].text.trim())) return false;
  if (ln.y - next.y > 6 || ln.y - next.y < 0) return false;
  const m = ln.cells[0];
  return next.cells.some((c) => c.x1 <= m.x0 + 2 && c.x1 >= m.x0 - 6);
}

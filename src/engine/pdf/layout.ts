// Rebuild reading lines and cells from positioned text items (PDF.js text content or OCR words).

import type { Cell, Line } from '../types';
import { isNumberToken, parseNumber } from '../util/numbers';

export interface RawItem {
  str: string;
  x: number; // left, PDF points
  y: number; // baseline, PDF points from bottom
  w: number;
  h: number;
  conf?: number;
}

/** Convert PDF.js text items (transform matrix) to RawItems, dropping rotated text. */
export function itemsFromPdfjs(items: any[]): RawItem[] {
  const out: RawItem[] = [];
  for (const it of items) {
    if (!it || typeof it.str !== 'string' || !it.transform) continue;
    const [a, b, c, d, e, f] = it.transform as number[];
    if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01) continue; // rotated / vertical text
    const fontH = Math.abs(d) || Math.abs(a) || it.height || 0;
    const h = it.height || fontH;
    out.push({ str: it.str, x: e, y: f, w: it.width || 0, h: h || fontH || 8 });
  }
  return out;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Group items into lines (same baseline) and split each line into cells at large gaps.
 * Whitespace-only items are treated as gap markers.
 */
export function buildLines(raw: RawItem[]): Line[] {
  const items = raw.filter((r) => r.str.length > 0 && r.h > 0).sort((p, q) => q.y - p.y || p.x - q.x);
  const lines: { y: number; h: number; items: RawItem[] }[] = [];
  for (const it of items) {
    const tol = Math.max(1.6, 0.35 * it.h);
    let target: { y: number; h: number; items: RawItem[] } | null = null;
    // search recent lines (items are sorted top-down, so the matching line is near the end)
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) {
      if (Math.abs(lines[i].y - it.y) <= tol) {
        target = lines[i];
        break;
      }
    }
    if (target) {
      target.items.push(it);
      if (it.str.trim()) target.h = Math.max(target.h, it.h);
    } else {
      lines.push({ y: it.y, h: it.str.trim() ? it.h : 0, items: [it] });
    }
  }
  const out: Line[] = [];
  for (const ln of lines) {
    const its = ln.items.sort((p, q) => p.x - q.x);
    const h = ln.h || median(its.map((i) => i.h)) || 8;
    const cells: Cell[] = [];
    let cur: Cell | null = null;
    let forceBreak = false;
    for (const it of its) {
      const text = it.str;
      if (!text.trim()) {
        // whitespace item: a wide one marks a column gap
        if (it.w > Math.max(6, 0.9 * h)) forceBreak = true;
        else if (cur && !cur.text.endsWith(' ')) cur.text += ' ';
        continue;
      }
      const x0 = it.x;
      const x1 = it.x + Math.max(it.w, 0.3 * h * text.length * 0.5);
      if (!cur) {
        cur = { text, x0, x1, y: it.y, h: it.h, conf: it.conf };
        forceBreak = false;
        continue;
      }
      const gap = x0 - cur.x1;
      const bothNumeric = isNumberToken(cur.text.trim()) && isNumberToken(text.trim());
      const breakGap = Math.max(4.5, 0.75 * h);
      if (forceBreak || gap > breakGap || (bothNumeric && gap > 1.2)) {
        cells.push(finishCell(cur));
        cur = { text, x0, x1, y: it.y, h: it.h, conf: it.conf };
      } else {
        const needSpace = gap > 0.12 * h && !cur.text.endsWith(' ') && !text.startsWith(' ');
        cur.text += (needSpace ? ' ' : '') + text;
        cur.x1 = Math.max(cur.x1, x1);
        if (it.conf !== undefined) cur.conf = Math.min(cur.conf ?? 100, it.conf);
      }
      forceBreak = false;
    }
    if (cur) cells.push(finishCell(cur));
    const finalCells = cells.flatMap(splitNumericRuns).filter((c) => c.text.length > 0);
    if (!finalCells.length) continue;
    out.push({
      y: ln.y,
      h,
      x0: Math.min(...finalCells.map((c) => c.x0)),
      x1: Math.max(...finalCells.map((c) => c.x1)),
      text: finalCells.map((c) => c.text).join(' '),
      cells: finalCells,
    });
  }
  return out.sort((a, b) => b.y - a.y || a.x0 - b.x0);
}

const FIGURE_OR_DASH = /^[-–—=_]$/;

/**
 * On a scanned page the figures of a row may be read a little above or below its name, and stand as a
 * line of their own: the name is then left without figures, and the next row's are taken for them.
 * Such a line of figures is put back on the line of the name it almost touches: within a third of the
 * distance between the rows of the page, right of the name, and with no figures there already.
 */
export function rejoinSplitRows(lines: Line[]): Line[] {
  const gaps = lines.slice(1).map((l, i) => lines[i].y - l.y);
  const near = (a: Line, b: Line) => a.y - b.y <= Math.min(0.5 * Math.min(a.h, b.h), median(gaps.filter((g) => g > 0.6 * Math.min(a.h, b.h) && g < 40)) / 3);
  const figure = (c: Cell) => isNumberToken(c.text.trim()) || FIGURE_OR_DASH.test(c.text.trim());
  const ofFigures = (l: Line) => l.cells.length >= 2 && l.cells.every(figure) && l.cells.filter((c) => /\d[.,]\d/.test(c.text)).length >= 2;
  // a name, with the number of its note at most
  const ofName = (l: Line) => /[A-Za-z]{3}/.test(l.cells[0].text) && l.cells.slice(1).every((c) => !/\d[.,]\d/.test(c.text));
  const out: Line[] = [];
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    const b = lines[i + 1];
    const [f, n] = b && ofFigures(a) && ofName(b) ? [a, b] : b && ofName(a) && ofFigures(b) ? [b, a] : [null, null];
    // the figures of the row below stand nearer to their own name
    const below = f === b && lines[i + 2] && ofName(lines[i + 2]) && b.y - lines[i + 2].y < a.y - b.y;
    if (!f || !n || below || !near(a, b) || n.cells[n.cells.length - 1].x1 > f.cells[0].x0) {
      out.push(a);
      continue;
    }
    const cells = [...n.cells, ...f.cells];
    out.push({ y: n.y, h: Math.max(a.h, b.h), x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), text: cells.map((c) => c.text).join(' '), cells });
    i++;
  }
  return out;
}

function finishCell(c: Cell): Cell {
  return { ...c, text: plainTypography(c.text.replace(/\s+/g, ' ').trim()) };
}

/**
 * Typography that carries no meaning, written one way, so that no reader depends on which form a
 * printer chose: a hyphen in its other Unicode forms, and an en dash that stands inside a word
 * ("Non–Institutional", "Paid‑up"), become "-"; so does a minus sign anywhere, and a dash printed
 * against the figure it negates ("–3.09", with no figure or letter before it); a soft hyphen or a
 * zero-width character is dropped; a ligature is written as its letters. A dash between spaces or
 * between figures (a range, a nil in a table) is left as printed, and so is an em dash between two
 * words of a sentence, which is punctuation and never a hyphen.
 */
export function plainTypography(s: string): string {
  if (!/[\u00AD\u200B-\u200D\u2060\uFEFF\u2010-\u2015\u2212\uFB00-\uFB06]/.test(s)) return s;
  return s
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/\u2212/g, '-')
    .replace(/(?<=\p{L})[\u2012\u2013](?=\p{L})/gu, '-')
    .replace(/(?<![\p{L}\d])[\u2012-\u2015](?=\d)/gu, '-')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/[\uFB05\uFB06]/g, 'st');
}

/**
 * The lines of a page parsed before plainTypography was applied when cells are built (a parse read
 * back from a cache): each cell is put through it, and the line text joined again from the cells.
 * Returns the same array when nothing changes.
 */
export function retypeset(lines: Line[]): Line[] {
  let any = false;
  const out = lines.map((ln) => {
    let changed = false;
    const cells = ln.cells.map((c) => {
      const text = plainTypography(c.text);
      if (text === c.text) return c;
      changed = true;
      return { ...c, text };
    });
    if (!changed) return ln;
    any = true;
    return { ...ln, cells, text: cells.map((c) => c.text).join(' ') };
  });
  return any ? out : lines;
}

/**
 * A cell holding several numbers separated by spaces ("9.19  8.88") is split into one cell
 * per number with interpolated positions. Text followed by numbers is left alone.
 */
function splitNumericRuns(c: Cell): Cell[] {
  const parts = c.text.split(/\s{1,}/).filter(Boolean);
  if (parts.length < 2) return [c];
  const allNumeric = parts.every((p) => {
    const n = parseNumber(p);
    return n.value !== null || n.isDash || n.isNA;
  });
  if (!allNumeric) return [c];
  const total = c.text.length;
  const width = c.x1 - c.x0;
  const out: Cell[] = [];
  let idx = 0;
  for (const p of parts) {
    const start = c.text.indexOf(p, idx);
    const end = start + p.length;
    idx = end;
    out.push({ ...c, text: p, x0: c.x0 + (width * start) / total, x1: c.x0 + (width * end) / total });
  }
  return out;
}

/**
 * Detect the page number printed in the header or footer. `worded: false` reads only a bare number
 * ("92", "- 92 -"), not the worded styles ("Page | 92", "92 | Page"): what the engine saw of such a
 * document before those styles were known, kept for testing the routes that do without page numbers.
 */
export function detectPrintedPage(lines: Line[], pageHeight: number, opts: { worded?: boolean } = {}): string | null {
  const zone = (ln: Line) => ln.y < pageHeight * 0.085 || ln.y > pageHeight * 0.93;
  const cands = lines.filter(zone);
  for (const ln of cands) {
    const t = ln.text.trim();
    let m = /^(\d{1,4})$/.exec(t);
    if (m) return m[1];
    if (opts.worded === false) {
      m = /^-\s*(\d{1,4})\s*-$/.exec(t);
      if (m) return m[1];
      continue;
    }
    // "Page 92", "Page 92 of 400", "Page | 92", "Page: 92", "P a g e | 92"
    m = /^p\s?a\s?g\s?e\s*[|:.\-–—]?\s*(\d{1,4})(\s*(?:of|\/)\s*\d{1,4})?$/i.exec(t);
    if (m) return m[1];
    // "92 | Page"
    m = /^(\d{1,4})\s*[|:\-–—]\s*p\s?a\s?g\s?e$/i.exec(t);
    if (m) return m[1];
    m = /^-\s*(\d{1,4})\s*-$/.exec(t);
    if (m) return m[1];
  }
  return null;
}

export function linesToText(lines: Line[]): string {
  return lines.map((l) => l.text).join('\n');
}

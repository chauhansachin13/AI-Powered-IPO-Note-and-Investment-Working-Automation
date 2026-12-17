// A second reading of a scanned page, compared with the first figure by figure (WP8).
//
// The first reading of a scanned page uses Tesseract's page segmentation mode 4 (one column of text
// of variable sizes), which keeps sentences whole for the readers (ocr/settings.ts). The second
// reads the same image in mode 11 (sparse text), which places each piece of text on its own and
// misreads other figures than mode 4 does: two recognisers whose outputs are aligned by their place
// on the page (the ROVER idea, Fiscus 1997, as in ocr/rupee.ts).
//
// For each word of the first reading that holds a digit, the words of the second reading at the
// same place are joined and compared as figures. The outcome is kept on the word:
//   agreed      both readings give the same figure;
//   second      the second reading gives another figure there, or nothing ('' when it read no word
//               at that place).
// Nothing in the first reading is changed: the text the readers work on stays the first reading.
// A value read from a figure the two readings disagree on is marked with a doubt that names both
// (extract/common.ts), so a person sees both readings before the value is used (rule 3).

import type { OcrLine, OcrPage, OcrWord } from '../platform';
import type { ParsedPage } from '../types';
import { linesToText } from '../pdf/layout';

/** A figure as the two readings are compared: without brackets, trailing punctuation or a rupee sign in front. */
export function figureOf(t: string): string {
  return t
    .trim()
    .replace(/^[|[\](){}:;'"`~_—–-]+|[|[\](){}:;'"`~_—–]+$/g, '')
    .replace(/[.,;:*"'’”]+$/, '')
    .replace(/^(?:Rs\.?|₹)\s*(?=\d)/, '');
}

const digitsOf = (t: string) => t.replace(/\D/g, '');
/** The decimal part of a figure: the digits after its last point when there are one or two of them ("3.17"), else ''. A point before three digits is a misread group separator ("5,417,615.000"). */
const decimalsOf = (t: string) => /\.(\d{1,2})%?$/.exec(t)?.[1] ?? '';
/** What OCR makes of a rupee sign at the head of a figure, in either reading: a symbol, a 3 or 7 (with a stray 0), or letters run into the figure. */
const RUPEE_LIKE = /^(?:[₹£%XxTt¥$zZ?FR]|0?[37]|[A-Za-z]{1,4})$/;

/**
 * How the second reading's text at the place of a figure stands to the first reading's:
 *   same     the same figure: the same digits with the decimal point in the same place (group
 *            separators may differ, "3,60,000" and "360,000"), or the second has a rupee sign read
 *            as a symbol, a digit or letters in front of the same figure ("₹348" and "3348")
 *   partial  the second read only a run of the figure's digits ("5,417,615" and "417"): it says
 *            nothing about the rest
 *   differ   another figure ("6,071.48" and "6,081.48", "3.17" and "317")
 * Measured on hand-listed figures (EVALUATION.md section 11): where the second gives another
 * figure, the first is wrong about half the time; where it reads nothing or part, rarely.
 */
export function comparedFigure(first: string, second: string): 'same' | 'partial' | 'differ' {
  const a = figureOf(first);
  const b = figureOf(second);
  const da = digitsOf(a);
  const db = digitsOf(b);
  if (!db) return 'partial';
  if (da === db && decimalsOf(a) === decimalsOf(b)) return 'same';
  // a rupee sign in front of the second's figure, read as something else
  for (let cut = 1; cut <= 4 && cut < b.length; cut++) {
    const head = b.slice(0, cut);
    const rest = b.slice(cut);
    if (RUPEE_LIKE.test(head) && digitsOf(rest) === da && decimalsOf(rest) === decimalsOf(a) && /^\d/.test(rest)) return 'same';
  }
  if (db.length < da.length && da.includes(db)) return 'partial';
  return 'differ';
}

const area = (w: OcrWord) => Math.max(1, (w.x1 - w.x0) * (w.y1 - w.y0));
const overlap = (a: OcrWord, b: OcrWord) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** The second reading's words at the place of `w`, left to right, joined. */
function readingAt(w: OcrWord, others: OcrWord[]): string {
  return others
    .filter((o) => overlap(w, o) > 0.5 * Math.min(area(w), area(o)))
    .sort((a, b) => a.x0 - b.x0)
    .map((o) => o.text.trim())
    .join('');
}

export interface Comparison {
  page: OcrPage;
  /** figures of the first reading the second gives the same */
  agreed: number;
  /** figures it gives otherwise */
  differ: number;
  /** figures where it read nothing */
  alone: number;
}

/** The first reading with each of its figures marked by what the second reading gives at the same place. */
export function compareReadings(first: OcrPage, second: OcrPage): Comparison {
  const others = second.lines.flatMap((l) => l.words).filter((w) => w.text.trim());
  let agreed = 0;
  let differ = 0;
  let alone = 0;
  const lines: OcrLine[] = first.lines.map((l) => ({
    ...l,
    words: l.words.map((w) => {
      if (!/\d/.test(w.text)) return w;
      const there = readingAt(w, others);
      if (there && figureOf(there) === figureOf(w.text)) {
        agreed++;
        return { ...w, agreed: true };
      }
      if (there) differ++;
      else alone++;
      return { ...w, second: there };
    }),
  }));
  return { page: { ...first, lines }, agreed, differ, alone };
}

type Box = [number, number, number, number];

/**
 * What a parsed page keeps of the comparison: the figures the two readings disagree on, each with
 * both readings ('' where the second read nothing) and, given `boxOf`, its place on the page, and
 * the figures they agree on. The figures are the words as the readers see them, after the second
 * reading for rupee signs: a word that reading corrected to what the sparse reading gave is agreed.
 */
export function readingsOf(page: OcrPage, boxOf?: (w: OcrWord) => Box): { differ: { first: string; second: string; box?: Box }[]; agreed: string[] } {
  const differ: { first: string; second: string; box?: Box }[] = [];
  const agreed: string[] = [];
  for (const w of page.lines.flatMap((l) => l.words)) {
    if (w.agreed || (w.second && figureOf(w.second) === figureOf(w.text))) agreed.push(figureOf(w.text));
    else if (w.second !== undefined) differ.push({ first: w.text.trim(), second: w.second, ...(boxOf ? { box: boxOf(w).map((v) => Math.round(v * 100) / 100) as Box } : {}) });
  }
  return { differ, agreed };
}

const meets = (c: { x0: number; x1: number; y: number; h: number }, b: Box) => Math.min(c.x1, b[2]) > Math.max(c.x0, b[0]) && Math.min(c.y + c.h, b[3]) > Math.max(c.y, b[1]);

/**
 * The page as the second reading gives its disputed figures: each figure the two readings disagree
 * on, where the second read one there, is put in its cell in place of the first reading's. Null
 * when no figure changes. For a reader whose result is checked by arithmetic (the anchor table:
 * rows that agree through the price and add up exactly to the total), never for one that takes a
 * figure as read.
 */
export function withSecondFigures(page: ParsedPage): ParsedPage | null {
  const differ = page.source === 'ocr' ? (page.ocrReadings?.differ ?? []).filter((d) => d.box && comparedFigure(d.first, d.second) === 'differ') : [];
  if (!differ.length) return null;
  let changed = 0;
  const lines = page.lines.map((l) => {
    let touched = false;
    const cells = l.cells.map((c) => {
      let text = c.text;
      for (const d of differ) {
        if (!meets(c, d.box!)) continue;
        const words = text.split(' ');
        const i = words.indexOf(d.first);
        if (i < 0) continue;
        words[i] = d.second.replace(/\s+/g, '');
        text = words.join(' ');
        touched = true;
        changed++;
      }
      return text === c.text ? c : { ...c, text };
    });
    return touched ? { ...l, cells, text: cells.map((c) => c.text).join(' ') } : l;
  });
  return changed ? { ...page, lines, text: linesToText(lines) } : null;
}

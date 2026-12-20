// How figures are written in Indian offer documents, and three ways of putting right what OCR makes of
// them on a scanned page (EVALUATION.md section 17), measured on the 26 hand-listed scanned pages
// (scripts/ocr-bench.ts --settle). None of them turns a right figure into a wrong one there.
//
// 1. A figure written in a form no figure has. OCR confuses the comma and the point more than any
//    other pair in a figure (EVALUATION.md section 14.1), and a figure read with a point among its
//    groups ("2,04.15.618") or with three decimals after grouped digits ("18,46.000") is parsed into a
//    wrong number or none. Its form is put right when the fewest swaps of its separators give exactly
//    one well-formed figure, or when the second reading gives the same digits as a well-formed figure.
//    This is the noisy-channel correction of a misspelt word (Kernighan, Church and Gale, COLING 1990)
//    with the candidates limited by the grammar of written amounts, as a cheque reader verifies the
//    syntax of the amount it reads before it accepts it (Oliveira, Sabourin, Bortolozzi and Suen
//    2002). The form says where the separators go, not that the digits are right: both readings can
//    misread a digit alike ("1.78,76,000" for 1,79,76,000), and the second reading's own separators
//    may have been put right by rule (ocr/punct.ts). So a change of form stands only when a third
//    reading of the place gives the new figure exactly.
// 2. The two readings of the page give other digits, and only one is a well-formed figure: that one
//    is used. Selection between the outputs of several recognisers by a feature of each output (Lund,
//    Walker and Ringger, ICDAR 2011), here whether it can be a figure at all.
// 3. Both readings are well-formed figures with other digits. Two readers cannot outvote each other,
//    so a third reads the place: the first reading's box, enlarged twice and read as one line of
//    text. It decides only when it gives one of the two figures exactly (ROVER, Fiscus 1997; voting
//    over the outputs of differently trained or differently fed recognisers, Reul et al. 2018 and
//    Lund et al. 2013). Otherwise the first reading stays, as before.
//
// Nothing here is silent. Every figure changed carries a doubt naming what was read (extract/common.ts),
// so a person sees it before the value is used (rule 3 of the project), except a change of form that
// the second and the third readings both give: all three readings then have the same digits, and the
// change carries a note.

import type { OcrPage, OcrWord } from '../platform';
import { comparedFigure, figureOf } from './agree';

/**
 * The version of these rules a page was read with (ParsedPage.ocrReadings.settled). A cached page read
 * with another version is read again: the rules need the page image. 3: a change of form stands only
 * when a third reading gives the new figure. 4: the figures are compared with the second reading before
 * it is reconciled with the first (pdf/load.ts). 5: a change of form the second and third readings both
 * give carries a note, not a doubt.
 */
export const FIGURE_RULES_VERSION = 5;

/** A token as lead (brackets, a rupee sign), figure and tail (a "/-", per cent sign, brackets, punctuation). */
export function splitFigure(token: string): { lead: string; core: string; tail: string } {
  const m = /^([(\[{|'"`~_—–-]*(?:Rs\.?|₹)?)(.*?)((?:\/-)?%?[)\]}|'"`~_—–]*[.,;:*"'’”]*)$/.exec(token.trim());
  return m ? { lead: m[1], core: m[2], tail: m[3] } : { lead: '', core: token.trim(), tail: '' };
}

const WESTERN = /^\d{1,3}(?:,\d{3})+$/;
const INDIAN = /^\d{1,2}(?:,\d{2})*,\d{3}$/;
const PLAIN = /^\d+$/;

/**
 * A figure as it can be printed: digits grouped the Western way (12,345,678) or the Indian way
 * (1,23,45,678) or not at all, and at most one decimal point; after grouped digits, one or two decimals.
 */
export function wellFormedFigure(core: string): boolean {
  if (!/^\d[\d,.]*$/.test(core)) return false;
  if (core.split('.').length > 2) return false;
  const [int, dec] = core.split('.');
  const grouped = WESTERN.test(int) || INDIAN.test(int);
  if (!grouped && !PLAIN.test(int)) return false;
  if (dec === undefined) return true;
  return grouped ? /^\d{1,2}$/.test(dec) : /^\d{1,4}$/.test(dec);
}

/** Dates a figure rule must leave alone: "31,2025" (a space lost after the comma of "March 31, 2025"), "31.03.2025". */
const DATE_LIKE = /^\d{1,2},(?:19|20)\d{2}$|^\d{1,2}[.,]\d{1,2}[.,](?:19|20)?\d{2}$/;

/**
 * The well-formed grouped figures the fewest swaps of separators (',' and '.') reach from a figure that
 * is not well formed: every separator a comma, or all but the last, which is then the decimal point with
 * one or two digits after it. Only figures with grouped digits come out ("27,72" is not read as 27.72:
 * it may be the start of a longer figure).
 */
export function separatorRepairs(core: string): string[] {
  if (!/^\d[\d,.]*\d$/.test(core) || DATE_LIKE.test(core) || wellFormedFigure(core)) return [];
  const seps = [...core].map((c, i) => (c === ',' || c === '.' ? i : -1)).filter((i) => i >= 0);
  if (!seps.length || seps.length > 8) return [];
  const last = seps[seps.length - 1];
  let best: string[] = [];
  let bestCost = Infinity;
  for (const pointAtLast of [false, true]) {
    const chars = [...core];
    let cost = 0;
    for (const i of seps) {
      const want = pointAtLast && i === last ? '.' : ',';
      if (chars[i] !== want) cost++;
      chars[i] = want;
    }
    const s = chars.join('');
    const [int, dec] = s.split('.');
    if (!int.includes(',') || (dec !== undefined && !/^\d{1,2}$/.test(dec)) || !wellFormedFigure(s)) continue;
    if (cost < bestCost) {
      bestCost = cost;
      best = [s];
    } else if (cost === bestCost) best.push(s);
  }
  return best;
}

/** The token with its figure put right (rule 1), or null when it is well formed or no single repair exists. */
export function repairedFigure(token: string): string | null {
  const { lead, core, tail } = splitFigure(token);
  const r = separatorRepairs(core);
  return r.length === 1 ? lead + r[0] + tail : null;
}

const digitsOf = (t: string) => t.replace(/\D/g, '');

/** A token the reading rules may change: at least three digits, not a date, a code or a reference. */
function figureLike(core: string): boolean {
  return digitsOf(core).length >= 3 && !DATE_LIKE.test(core) && !/[/:-]/.test(core);
}

/**
 * Rule 2: the first reading is not a well-formed figure and the second is, with other digits but about
 * as many. Not when the second differs only by a digit 3 or 7 in front, a rupee sign read as a digit
 * ("¥520" and "7520" are both ₹520 as the page prints it; ocr/agree.ts). The same digits written
 * otherwise are a change of form (rule 1).
 */
export function secondReadingWins(first: string, second: string): boolean {
  const a = splitFigure(first).core;
  const b = splitFigure(second).core;
  if (!figureLike(a) || wellFormedFigure(a) || !wellFormedFigure(b)) return false;
  const da = digitsOf(a);
  const db = digitsOf(b);
  if (da === db) return false;
  if (db.length === da.length + 1 && /^[37]/.test(db) && db.slice(1) === da) return false;
  return db.length >= da.length - 1;
}

/**
 * Rule 1's candidate for a figure the first reading wrote in a form no figure has: the one figure the
 * fewest separator swaps give, or else the second reading's figure when it has the same digits and is
 * well formed. Null when neither applies.
 */
export function formChange(first: string, second: string): string | null {
  const repaired = repairedFigure(first);
  if (repaired) return repaired;
  const { lead, core, tail } = splitFigure(first);
  const b = splitFigure(second).core;
  if (!second || !figureLike(core) || wellFormedFigure(core) || !wellFormedFigure(b) || digitsOf(core) !== digitsOf(b)) return null;
  return lead + b + tail;
}

/** Rule 3 applies: both readings are well-formed figures, and other figures (not the same digits read with other separators). */
export function readingsTie(first: string, second: string): boolean {
  const a = splitFigure(first).core;
  const b = splitFigure(second).core;
  return figureLike(a) && wellFormedFigure(a) && wellFormedFigure(b) && digitsOf(a) !== digitsOf(b) && comparedFigure(first, second) === 'differ';
}

/** Which of two tied readings a third reading gives exactly (a rupee sign read in front of it allowed), or null. */
export function thirdReadingSides(first: string, second: string, third: string): 'first' | 'second' | null {
  const t = splitFigure(repairedFigure(third.replace(/\s+/g, '')) ?? third.replace(/\s+/g, '')).core;
  const a = splitFigure(first).core;
  const b = splitFigure(second).core;
  const gives = (c: string) => t === c || (t.length === c.length + 1 && t.slice(1) === c);
  const sa = gives(a);
  const sb = gives(b);
  return sa === sb ? null : sa ? 'first' : 'second';
}

/** A figure the rules changed in the reading the readers see: what was read, what is used, and why. */
export interface FigureChange {
  word: OcrWord;
  read: string;
  as: string;
  /**
   * repaired: its form put right, a third reading giving the same figure (a doubt); confirmed: the
   * same, and the second reading gives it too (a note); chosen: one of two readings with other digits
   * (rules 2 and 3; a doubt).
   */
  kind: 'repaired' | 'confirmed' | 'chosen';
  text: string;
}

/**
 * The first reading of a page (its words marked by compareReadings with what the second reading gives at
 * the same place) with the three rules applied. `readThird` reads the place of a word again (rule 3); without
 * it ties stay as they are. Changed words lose their mark: the change carries the doubt.
 */
export async function settleFigures(page: OcrPage, pageNo: number, readThird?: (w: OcrWord) => Promise<string | null>): Promise<{ page: OcrPage; changes: FigureChange[] }> {
  const changes: FigureChange[] = [];
  const lines = [];
  for (const l of page.lines) {
    const before = changes.length;
    const words: OcrWord[] = [];
    for (const w of l.words) {
      if (!/\d/.test(w.text)) {
        words.push(w);
        continue;
      }
      const read = w.text.trim();
      const second = w.second ?? '';
      // rule 1: the same digits in a well-formed form, when a third reading gives that figure exactly
      const form = formChange(read, second);
      if (form && readThird) {
        const third = await readThird(w);
        if (third && thirdReadingSides(form, '', third) === 'first') {
          const nw: OcrWord = { ...w, text: form };
          delete nw.second;
          delete nw.agreed;
          const secondGives = !!second && second !== read && figureOf(repairedFigure(second) ?? second) === figureOf(form);
          if (secondGives)
            changes.push({ word: nw, read, as: form, kind: 'confirmed', text: `The OCR read "${read}" on page ${pageNo}, which is not written as a figure; the second reading gives "${second}" and a third reading of the place gives ${figureOf(third)}, so ${form} is used.` });
          else {
            const said = second && second !== read ? `the second reading gives "${second}"; ` : '';
            changes.push({ word: nw, read, as: form, kind: 'repaired', text: `The OCR read "${read}" on page ${pageNo}, which is not written as a figure; ${said}a third reading of the place gives ${figureOf(third)}, so ${form} is used. Check it on the page image` });
          }
          words.push(nw);
          continue;
        }
      }
      const { lead, tail } = splitFigure(read);
      if (second && secondReadingWins(read, second)) {
        const as = lead + splitFigure(second).core + tail;
        const nw: OcrWord = { ...w, text: as };
        delete nw.second;
        delete nw.agreed;
        changes.push({ word: nw, read, as, kind: 'chosen', text: `The first OCR reading of page ${pageNo} gives "${read}" here, which is not written as a figure; the second reading gives "${second}", read as ${as}. Check it on the page image` });
        words.push(nw);
        continue;
      }
      if (second && readThird && readingsTie(read, second)) {
        const third = await readThird(w);
        if (third && thirdReadingSides(read, second, third) === 'second') {
          const as = lead + splitFigure(second).core + tail;
          const nw: OcrWord = { ...w, text: as };
          delete nw.second;
          delete nw.agreed;
          changes.push({ word: nw, read, as, kind: 'chosen', text: `The two OCR readings of page ${pageNo} differ on this figure: "${read}" and "${second}"; a third reading of the place gives "${figureOf(third)}", so ${as} is used. Check it on the page image` });
          words.push(nw);
          continue;
        }
      }
      words.push(w);
    }
    // a line keeps its own text unless a figure on it changed
    lines.push(changes.length === before ? { ...l, words } : { ...l, words, text: words.map((w) => w.text).join(' ') });
  }
  return { page: changes.length ? { ...page, lines, text: lines.map((l) => l.text).join('\n') } : { ...page, lines }, changes };
}

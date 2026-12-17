// The rupee sign in OCR text. Tesseract's English model cannot print "₹": the sign is not among
// the 112 characters it knows, so on a scanned page it comes out as whatever looks nearest, most
// often a digit joined to the amount ("₹5,000.00" as "75,000.00", "₹105" as "3105", "₹2" as "32").
// The Hindi model does know the sign (and reads it as "₹" or as the letter "र", which it
// resembles), but reads English text and the digit 1 badly.
//
// So the two are combined, each for what it reads well: the English reading keeps its digits, and
// the Hindi reading of the same place says whether the first character is a rupee sign. This is the
// multiple-recogniser idea of ROVER (Fiscus 1997) with the outputs aligned by their place on the
// page; it needs voters that differ (Reul et al. 2018), which two passes of the same English model
// are not (several page layouts voted, tried and dropped: about one point).
//
// A first character is replaced by "₹" only when all of this holds:
//   1. the word is an amount that starts with one of the characters the English model prints for
//      the sign (RUPEE_LOOKALIKES);
//   2. the English model was itself unsure of that character (its confidence in it is at most
//      RUPEE_MAX_FIRST_CHAR_CONFIDENCE). It is nearly always sure of a real digit: of 146 true
//      figures starting with such a character, 143 had a first character read at 98 or 99, and
//      every misread sign that could be put right had one at 98 or below;
//   3. the Hindi model's reading of the same place starts with "₹" or "र".
// Without rule 2 the Hindi model's own slip, a printed 7 read as "र", once turned the true count
// "73,535" into "₹3,535"; with it, on 16 scanned pages from seven IPOs (1,003 figures listed by
// hand), 26 more figures were read exactly and none was lost (docs/EVALUATION.md, section 11). A
// corrected word is still marked as a weak reading: its confidence is capped, so a value read from
// it is flagged or set aside against a stronger source.

import type { OcrLine, OcrPage, OcrWord } from '../platform';

/** Characters the English model prints for a rupee sign in front of digits. */
export const RUPEE_LOOKALIKES = '237T%¥£';
/** The first character is open to correction only when the English model's confidence in it is at most this (0 to 100). */
export const RUPEE_MAX_FIRST_CHAR_CONFIDENCE = 97;
/** Confidence given to a word whose first character was replaced, on the 0 to 100 scale. */
export const RUPEE_FIX_CONFIDENCE = 60;

// [bracket] lookalike digits[,digits][.digits] [trailing punctuation]
const AMOUNT = new RegExp(`^([\\[(]?)([${RUPEE_LOOKALIKES}])(\\d[\\d,]*(?:\\.\\d+)?)([%/\\-.,*)\\]]*)$`);

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The OCR's confidence in the character that may be a misread sign: the first of the word, or the
 * one after an opening bracket. Null when the OCR gave no character confidences, or its characters
 * do not line up with the word.
 */
function firstCharConfidence(w: OcrWord, bracket: string, lead: string): number | null {
  const s = w.symbols;
  if (!s || !s.length) return null;
  const at = bracket ? 1 : 0;
  if (s.map((c) => c.text).join('') !== w.text.trim() || s[at]?.text !== lead) return null;
  return s[at].conf;
}

/**
 * A word that may be an amount whose rupee sign was read as its first character: it has the shape
 * of one, and the OCR was not sure of that character.
 */
export function rupeeCandidate(w: OcrWord): boolean {
  const m = AMOUNT.exec(w.text.trim());
  if (!m) return false;
  const conf = firstCharConfidence(w, m[1], m[2]);
  return conf !== null && conf <= RUPEE_MAX_FIRST_CHAR_CONFIDENCE;
}

/**
 * The parts of the page a second reading is needed for: the text lines holding at least one
 * candidate, a little taller than the line so the sign is whole. Whole lines, not single words: on
 * the test pages the Hindi model read a word cut out on its own less reliably than the same word
 * within its line.
 */
export function rupeeCheckRegions(page: OcrPage): Box[] {
  const out: Box[] = [];
  for (const l of page.lines) {
    if (!l.words.some(rupeeCandidate)) continue;
    const pad = Math.round((l.y1 - l.y0) * 0.25);
    out.push({ x0: Math.max(0, Math.floor(l.x0)), y0: Math.max(0, Math.floor(l.y0) - pad), x1: Math.ceil(l.x1), y1: Math.ceil(l.y1) + pad });
  }
  return out;
}

const area = (b: Box) => Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0));
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** Whether the second reading of the place of `word` starts with a rupee sign. */
function secondReadingStartsWithRupee(word: OcrWord, second: OcrWord[]): boolean {
  const there = second.filter((s) => overlap(word, s) > 0.3 * Math.min(area(word), area(s))).sort((a, b) => a.x0 - b.x0);
  if (!there.length) return false;
  const text = there
    .map((s) => s.text)
    .join('')
    .replace(/^[\[({|]+/, '');
  return text.startsWith('₹') || text.startsWith('र');
}

/**
 * The English reading with every candidate amount corrected where the second (Hindi) reading of
 * the same place starts with a rupee sign. Returns the page and how many words were changed; the
 * page is returned as it came when nothing was.
 */
export function applyRupeeSecondReading(page: OcrPage, second: OcrPage): { page: OcrPage; changed: number } {
  const others = second.lines.flatMap((l) => l.words);
  if (!others.length) return { page, changed: 0 };
  let changed = 0;
  const lines: OcrLine[] = page.lines.map((l) => {
    let touched = false;
    const words = l.words.map((w) => {
      if (!rupeeCandidate(w) || !secondReadingStartsWithRupee(w, others)) return w;
      const m = AMOUNT.exec(w.text.trim())!;
      touched = true;
      changed++;
      const symbols = w.symbols?.map((c, i) => (i === (m[1] ? 1 : 0) ? { text: '₹', conf: Math.min(c.conf, RUPEE_FIX_CONFIDENCE) } : c));
      return { ...w, text: `${m[1]}₹${m[3]}${m[4]}`, conf: Math.min(w.conf, RUPEE_FIX_CONFIDENCE), ...(symbols ? { symbols } : {}) };
    });
    return touched ? { ...l, text: words.map((w) => w.text).join(' '), words } : l;
  });
  if (!changed) return { page, changed: 0 };
  return { page: { ...page, text: lines.map((l) => l.text).join('\n'), lines }, changed };
}

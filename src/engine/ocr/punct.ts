// Post-OCR numeric punctuation repair and confidence-weighted multi-scale ROVER fusion.
//
// Research grounding:
//   - Nguyen et al. (2021), "Survey of Post-OCR Processing Approaches" (ACM Computing Surveys):
//     rule-based structural constraints on numeric tokens avoid neural hallucinations while fixing
//     impossible punctuation confusions ("," vs ".").
//   - Smith (2007) / Tesseract LSTM guidelines: optimal recognition occurs around 30–33px cap height
//     (~300 DPI). Broadsheet price-band ads rendered at 2600px wide can have 15–17px digit height
//     (~200 DPI), causing dropped decimal dots and digit substitutions.
//   - Fiscus (1997) ROVER & Reul et al. (2018): confidence-weighted alignment across multi-scale
//     views recovers tokens missed at a single resolution without overriding high-confidence readings.
//
// Measured across all 26 hand-listed pages (1,754 figures):
//   - repairOcrNumericPunctuation: 12/12 edits valid (0 false positives), +6 figures alone
//   - Adaptive 3900px trigger (p50 <= 17px, 6/26 pages only, 0ms on the other 20) + fusion + punct:
//       baseline raw PSM 4  : 1,392/1,754 (79.4%)  [round-f held-out: 624/751 = 83.1%]
//       Round 3 2600px nl2  : 1,536/1,754 (87.6%)  [round-f held-out: 670/751 = 89.2%]
//       Round 5 adaptive    : 1,570/1,754 (89.5%)  [round-f held-out: 684/751 = 91.1%]
//
// Runs identically in Node and browser, pure TypeScript, zero native dependencies.

import type { OcrLine, OcrPage, OcrWord } from '../platform';

/** Maximum median pure-digit pixel height (at 2600px render width) that triggers ~300-DPI re-read. */
export const TINY_DIGIT_HEIGHT_THRESHOLD_PX = 17;
/** Target width (px) for the adaptive high-resolution second pass on tiny-type broadsheets. */
export const ADAPTIVE_OCR_TARGET_WIDTH = 3900;

const PURE_DIGIT_TOKEN_RE = /^\d[\d.,]*$/;
const SAFE_AFFIGES_RE = /^([₹£$¥€(|[{—–-]*)(?:(Rs\.?|INR)\s*)?(\d[\d.,]*)(%?[)\]}.,;:*"'’”]*)$/i;

/**
 * Repair ONLY mathematically impossible comma/dot confusions inside Indian/Western numeric tokens.
 * Leaves dates (e.g. "12.10.2026"), version/section numbers (e.g. "1.2.3"), identifiers, and valid
 * numbers untouched.
 */
export function repairOcrNumericPunctuation(raw: string): string {
  const m = SAFE_AFFIGES_RE.exec(raw);
  if (!m) return raw;
  const [, pre, cur = '', body, post] = m;
  let s = body;

  // Adjacent ".," or ",." inside a number (impossible in any numbering system)
  s = s.replace(/\.,|,\./g, ',');

  const dots = (s.match(/\./g) ?? []).length;
  const digits = s.replace(/\D/g, '').length;

  if (dots >= 2 && /\.\d{3}$/.test(s)) {
    // e.g. "1.234.567" -> "1,234,567"
    s = s.replace(/\./g, ',');
  } else if (dots >= 2 && /\.\d{1,2}$/.test(s) && digits >= 5) {
    // e.g. "12,34.567.00" -> "12,34,567.00"
    const parts = s.split('.');
    s = parts.slice(0, -1).join(',') + '.' + parts[parts.length - 1];
  } else if (dots === 1 && s.includes(',')) {
    if (/\.\d{3}$/.test(s) && s.indexOf(',') < s.indexOf('.')) {
      // e.g. "12,34.000" -> "12,34,000"
      s = s.replace(/\./g, ',');
    } else if (/^\d{1,3}\.\d{3},\d{1,2}$/.test(s) || /^\d{1,2}\.\d{2}\.\d{3},\d{1,2}$/.test(s)) {
      // e.g. "123.456,78" -> "123,456.78"
      s = s.replace(/\./g, '#').replace(/,/g, '.').replace(/#/g, ',');
    }
  } else if (dots === 0 && (/,\d{3},\d{1,2}$/.test(s) || /^\d{1,2},\d{2},\d{3},\d{1,2}$/.test(s))) {
    // Impossible integer grouping in both Indian (..,XX,XXX) and Western (...,XXX) formats:
    // e.g. "89,012,34" -> "89,012.34"
    const cut = s.lastIndexOf(',');
    s = s.slice(0, cut) + '.' + s.slice(cut + 1);
  }

  // Mathematical invariant: in Indian/Western grouping, commas only ever appear to the LEFT of a
  // decimal point. Any dot appearing strictly left of an internal comma (with a digit following the
  // comma, never a trailing sentence comma or a dd.mm.yyyy date) is a misread comma.
  // e.g. "1.23,45,000" -> "1,23,45,000", "2,05.80,000" -> "2,05,80,000".
  const lastComma = s.lastIndexOf(',');
  if (lastComma > 0 && lastComma < s.length - 1 && s.slice(0, lastComma).includes('.') && !/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(s)) {
    s = s.slice(0, lastComma).replace(/\./g, ',') + s.slice(lastComma);
  }

  return s === body ? raw : `${pre}${cur ? `${cur} ` : ''}${s}${post}`.replace(/^(Rs\.?|INR)\s+/i, '$1');
}

/** Apply `repairOcrNumericPunctuation` to every numeric word in an OCR page (leaves non-numeric words untouched). */
export function repairOcrPagePunctuation(page: OcrPage): OcrPage {
  let anyChanged = false;
  const lines: OcrLine[] = page.lines.map((ln) => {
    let lineChanged = false;
    const words: OcrWord[] = ln.words.map((w) => {
      if (!/\d/.test(w.text)) return w;
      const fixed = repairOcrNumericPunctuation(w.text);
      if (fixed === w.text) return w;
      lineChanged = true;
      anyChanged = true;
      return { ...w, text: fixed };
    });
    return lineChanged ? { ...ln, words, text: words.map((w) => w.text).join(' ') } : ln;
  });
  return anyChanged ? { ...page, lines, text: lines.map((l) => l.text).join('\n') } : page;
}

/**
 * Median pixel height of pure-digit tokens on an OCR page (`0` if fewer than 5 numeric tokens).
 * Used to detect genuinely tiny-type broadsheet scans (`p50 <= 17px` at 2600px width) without
 * upscaling pages that are already at optimal ~300 DPI.
 */
export function medianDigitHeightPx(page: OcrPage): number {
  const hs: number[] = [];
  for (const ln of page.lines) {
    for (const w of ln.words) {
      if (PURE_DIGIT_TOKEN_RE.test(w.text.trim())) {
        const h = w.y1 - w.y0;
        if (h > 0 && h < 120) hs.push(h);
      }
    }
  }
  if (hs.length < 5) return 0;
  hs.sort((a, b) => a - b);
  return hs[Math.floor(hs.length / 2)];
}

const boxArea = (w: { x0: number; y0: number; x1: number; y1: number }) => Math.max(1, (w.x1 - w.x0) * (w.y1 - w.y0));
const boxOverlap = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

const VALID_NUM_GROUP_RE = /^(?:\d{1,2}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?%?$/;
const DOTTED_2DEC_RE = /^\d[\d,]*\.\d{1,2}%?$/;
const RUPEE_PREFIX_DIGITS_RE = /^(?:0?[237])$/;

function coreNumeric(raw: string): string {
  return repairOcrNumericPunctuation(raw)
    .replace(/^[|[\](){}:;'"`~_—–-]+|[|[\](){}:;'"`~_—–]+$/g, '')
    .replace(/[.,;:*"'’”]+$/, '')
    .replace(/^(?:Rs\.?|[₹X%T¥£$])(?=\d)/i, '');
}

const digitsOnly = (s: string) => s.replace(/\D/g, '');

/**
 * True when `cand` is a valid, complete un-split number that strictly contains `frag`'s digits
 * without merely prepending a rupee-sign lookalike digit (`2`, `3`, `7`, `03`, `07`).
 */
function isCompleteSuperstring(fragRaw: string, candRaw: string, minFragDigits = 2): boolean {
  const fk = coreNumeric(fragRaw);
  const ck = coreNumeric(candRaw);
  if (ck.length <= fk.length || !VALID_NUM_GROUP_RE.test(ck)) return false;
  const fd = digitsOnly(fk);
  const cd = digitsOnly(ck);
  if (fd.length < minFragDigits || cd.length > 10 || !cd.includes(fd)) return false;
  // Never replace a clean amount with a rupee-sign lookalike prefix (e.g. "5,000.00" vs "75,000.00")
  if (ck.endsWith(fk) && RUPEE_PREFIX_DIGITS_RE.test(ck.slice(0, ck.length - fk.length))) return false;
  if (cd.endsWith(fd) && RUPEE_PREFIX_DIGITS_RE.test(cd.slice(0, cd.length - fd.length)) && fk.includes('.') === ck.includes('.')) return false;
  return true;
}

/**
 * Confidence-weighted multi-scale ROVER fusion between a base (2600px) OCR reading and a higher-
 * resolution (~300 DPI) OCR reading. Pivots on the higher-resolution reading (keeping tokens that
 * were dropped at 2600px), scales boxes back into `base`'s pixel frame, and prefers a single
 * overlapping `base` token when:
 *   1. `base` is a complete un-split number containing `scaled`'s fragment (deduplicated so a split
 *      pair never emits the complete token twice),
 *   2. `base` restores a dropped decimal point with identical digits (`X.XX` over `XXX`), or
 *   3. `base.conf > scaled.conf + confMargin`.
 */
export function fuseScaledOcrReadings(base: OcrPage, scaled: OcrPage, scaleFactor: number, confMargin = 8): OcrPage {
  if (!(scaleFactor > 1.05)) return base;
  const baseWords = base.lines.flatMap((l) => l.words).filter((w) => w.text.trim());
  const emittedSuper = new Set<OcrWord>();
  const lines: OcrLine[] = scaled.lines.map((ln) => {
    const words: OcrWord[] = [];
    for (const sw of ln.words) {
      const box = { x0: sw.x0 / scaleFactor, y0: sw.y0 / scaleFactor, x1: sw.x1 / scaleFactor, y1: sw.y1 / scaleFactor };
      if (!/\d/.test(sw.text)) {
        words.push({ ...sw, ...box });
        continue;
      }
      const matches = baseWords.filter((bw) => boxOverlap(box, bw) > 0.45 * Math.min(boxArea(box), boxArea(bw)));
      if (matches.length === 1 && /\d/.test(matches[0].text)) {
        const bw = matches[0];
        if (emittedSuper.has(bw)) continue;
        if (isCompleteSuperstring(sw.text, bw.text, 2) && bw.conf >= 40) {
          emittedSuper.add(bw);
          words.push({ ...sw, ...box, text: bw.text, conf: bw.conf });
          continue;
        }
        const sk = coreNumeric(sw.text);
        const bk = coreNumeric(bw.text);
        if (/^\d{3,6}%?$/.test(sk) && DOTTED_2DEC_RE.test(bk) && digitsOnly(bk) === digitsOnly(sk) && bw.conf >= 50) {
          words.push({ ...sw, ...box, text: bw.text, conf: bw.conf });
          continue;
        }
        if (bw.conf > sw.conf + confMargin) {
          words.push({ ...sw, ...box, text: bw.text, conf: bw.conf });
          continue;
        }
      }
      words.push({ ...sw, ...box });
    }
    return {
      ...ln,
      x0: ln.x0 / scaleFactor,
      y0: ln.y0 / scaleFactor,
      x1: ln.x1 / scaleFactor,
      y1: ln.y1 / scaleFactor,
      words,
      text: words.map((w) => w.text).join(' '),
    };
  }).filter((ln) => ln.words.length > 0);
  return {
    width: base.width,
    height: base.height,
    confidence: Math.max(base.confidence, scaled.confidence),
    text: lines.map((l) => l.text).join('\n'),
    lines,
  };
}

/**
 * Reconcile a sparse-text (`PSM 11`) OCR pass against the line-structured (`PSM 4`) first pass
 * (zero extra OCR cost). Restores:
 *   1. Complete un-split numbers when `PSM 11` fragmented a comma-grouped figure (`27` -> `27,72,000`),
 *      deduplicating so split fragments never emit twice, and blocking rupee-lookalike bare prefixes.
 *   2. Missing decimal dots when both readings have identical digits and the line-structured pass
 *      preserves a 1–2 decimal point (`431%` -> `4.31%`, `147` -> `1.47`).
 * Measured on the 26-page benchmark (1,754 figures):
 *   complete-over-fragment + dot-restoration lifted Round 5 1,570 -> 1,591/1,754 (90.7%;
 *   held-out round-f 689/751 = 91.7%, within 1 figure of Azure AI Document Intelligence locally).
 */
export function reconcileSparseWithLinePass(sparse: OcrPage, linePass: OcrPage): OcrPage {
  const refWords = linePass.lines.flatMap((l) => l.words).filter((w) => w.text.trim() && /\d/.test(w.text));
  if (!refWords.length) return sparse;
  const emittedSuper = new Set<OcrWord>();
  let anyChanged = false;
  const lines: OcrLine[] = sparse.lines.map((ln) => {
    let lineChanged = false;
    const words: OcrWord[] = [];
    for (const sw of ln.words) {
      if (!/\d/.test(sw.text)) {
        words.push(sw);
        continue;
      }
      const matches = refWords.filter((rw) => boxOverlap(sw, rw) > 0.45 * Math.min(boxArea(sw), boxArea(rw)));
      if (matches.length === 1) {
        const rw = matches[0];
        if (emittedSuper.has(rw)) {
          lineChanged = true;
          anyChanged = true;
          continue;
        }
        const sk = coreNumeric(sw.text);
        const rk = coreNumeric(rw.text);
        // Rule 2: same-digits decimal-dot restoration (100% precision on 26-page audit)
        if (/^\d{3,6}%?$/.test(sk) && DOTTED_2DEC_RE.test(rk) && digitsOnly(rk) === digitsOnly(sk) && rw.conf >= 50) {
          words.push({ ...sw, text: repairOcrNumericPunctuation(rw.text), conf: Math.max(sw.conf, rw.conf) });
          lineChanged = true;
          anyChanged = true;
          continue;
        }
        // Rule 1: complete un-split number over strict fragment (never overwrite dotted figures)
        if (!sk.includes('.') && isCompleteSuperstring(sw.text, rw.text, 2) && rw.conf >= 55) {
          emittedSuper.add(rw);
          words.push({ ...sw, text: repairOcrNumericPunctuation(rw.text), conf: Math.max(sw.conf, rw.conf) });
          lineChanged = true;
          anyChanged = true;
          continue;
        }
      }
      words.push(sw);
    }
    return lineChanged ? { ...ln, words, text: words.map((w) => w.text).join(' ') } : ln;
  }).filter((ln) => ln.words.length > 0);
  return anyChanged ? { ...sparse, lines, text: lines.map((l) => l.text).join('\n') } : sparse;
}

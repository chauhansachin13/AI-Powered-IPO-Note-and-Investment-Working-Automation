// Text checks for what the language model writes. Two questions are asked of every answer:
// is each quoted passage really on the page it cites, and does every figure in the answer
// appear in a quoted passage (or, for a drafted narrative, in the section's facts)?
// Both checks are plain string work on the parsed page text, so they are deterministic.

import { BAND_MULTIPLES, repairBandByMultiples, repairPriceBand } from '../util/priceBand';

const DASHES = /[‐-―−]/g;
const SQUOTES = /[‘’‚‛′]/g;
const DQUOTES = /[“”„‟″]/g;

/** One kind of dash and quote, compatibility forms folded, single spaces. */
export function normText(s: string): string {
  return s.normalize('NFKC').replace(DASHES, '-').replace(SQUOTES, "'").replace(DQUOTES, '"').replace(/\s+/g, ' ').trim();
}

/** The normalised text with, for each of its UTF-16 units, the offset of the source character. */
function normWithMap(text: string): { s: string; map: number[] } {
  let s = '';
  const map: number[] = [];
  let space = true;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    const raw = String.fromCodePoint(cp);
    const folded = raw.normalize('NFKC').replace(DASHES, '-').replace(SQUOTES, "'").replace(DQUOTES, '"');
    for (const c of folded) {
      if (/\s/.test(c)) {
        if (!space) {
          s += ' ';
          map.push(i);
          space = true;
        }
      } else {
        s += c;
        for (let k = 0; k < c.length; k++) map.push(i);
        space = false;
      }
    }
    if (raw.length === 2) i++;
  }
  if (s.endsWith(' ')) {
    s = s.slice(0, -1);
    map.pop();
  }
  return { s, map };
}

export interface Span {
  start: number;
  end: number; // exclusive
}

/**
 * Where a quoted passage sits in a page text, tolerating differences in spacing, dashes, quotes
 * and letter case. Offsets are into the original text. Null when the passage is not on the page.
 */
export function findSpan(text: string, quote: string, hint?: Span | null): Span | null {
  if (!quote || !quote.trim()) return null;
  if (hint && hint.start >= 0 && hint.end <= text.length && text.slice(hint.start, hint.end) === quote) return { start: hint.start, end: hint.end };
  const exact = text.indexOf(quote);
  if (exact >= 0) return { start: exact, end: exact + quote.length };
  const nq = normText(quote);
  if (!nq) return null;
  const { s, map } = normWithMap(text);
  let at = s.indexOf(nq);
  if (at < 0) {
    const lower = s.toLowerCase();
    if (lower.length === s.length) at = lower.indexOf(nq.toLowerCase());
  }
  if (at < 0) return null;
  const last = map[at + nq.length - 1];
  const lastLen = String.fromCodePoint(text.codePointAt(last)!).length;
  return { start: map[at], end: last + lastLen };
}

/** A figure as written: digits with Indian or international grouping and an optional decimal part. */
const FIGURE = /\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

/** Figures compare by value as printed: grouping commas, leading zeros and trailing decimal zeros ignored. */
export function canonicalFigure(raw: string): string {
  const t = raw.replace(/,/g, '');
  const [int, frac = ''] = t.split('.');
  const i = int.replace(/^0+(?=\d)/, '') || '0';
  const f = frac.replace(/0+$/, '');
  return f ? `${i}.${f}` : i;
}

export interface Figure {
  raw: string;
  canon: string;
}

const LIST_MARKER = /^(\s*)\d{1,2}[.)](?=\s)/gm;

/**
 * The free-standing figures in a text. A number that is part of a word or code (FY2026, R6, S1,
 * 3M2026) is a label, not a figure, and is skipped; so are list numbers at the start of a line.
 */
export function figuresIn(text: string): Figure[] {
  const t = text.normalize('NFKC').replace(LIST_MARKER, '$1');
  const out: Figure[] = [];
  const seen = new Set<string>();
  for (const m of t.matchAll(FIGURE)) {
    const at = m.index ?? 0;
    const before = at > 0 ? t[at - 1] : ' ';
    const after = t.slice(at + m[0].length, at + m[0].length + 2);
    if (/\p{L}/u.test(before)) continue;
    if (/^\p{L}\d/u.test(after)) continue;
    const canon = canonicalFigure(m[0]);
    if (seen.has(canon)) continue;
    seen.add(canon);
    out.push({ raw: m[0], canon });
  }
  return out;
}

/**
 * A price band as the OCR text of a scanned advertisement prints it, with the rupee sign read as one
 * of the glyphs OCR makes of it ("PRICE BAND: 3105 TO 111", "PRICE BAND: X65 TO X70").
 */
const PRICE_BAND = /price\s+(?:band|range)\s*:?\s*(?:of\s+)?(?:[₹XTZ%¥]\s?|Rs\.?\s*)?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:to|-|–)\s*(?:[₹XTZ%¥]\s?|Rs\.?\s*)?(\d[\d,]*(?:\.\d{1,2})?)/gi;

/**
 * Every figure a source text supports: all digit runs, including those inside labels (FY2026
 * supports 2026), plus the two-digit form of years (FY2026 supports FY26 and 2024-26).
 *
 * A price band read from a scan with the rupee sign taken for a leading "3" or "2" also supports
 * the figures without that digit, where the advertisement extractor would read them so: when the
 * band cannot be legal as printed ("3105 TO 111": the cap must lie between the floor and 120% of it)
 * and is legal without the digit, or when the floor and cap as multiples of the face value, printed
 * on the same page (`page`, the text of the page the quote is on), fit only the band without it
 * ("3105 TO 3111" with 52.50 and 55.50 times a face value of ₹2).
 */
export function supportedFigures(text: string, page?: string): Set<string> {
  const set = new Set<string>();
  const t = text.normalize('NFKC');
  for (const m of t.matchAll(FIGURE)) {
    const c = canonicalFigure(m[0]);
    set.add(c);
    if (/^(19|20)\d\d$/.test(c)) set.add(String(Number(c.slice(2))));
  }
  for (const m of t.matchAll(PRICE_BAND)) {
    const band = repairPriceBand(m[1], m[2]);
    if (!band) continue;
    const times = BAND_MULTIPLES.exec((page ?? text).normalize('NFKC'));
    const read = band.notes.length ? band : times ? repairBandByMultiples(m[1], m[2], band, +times[1], +times[2]) : null;
    if (read) for (const v of [read.floor, read.cap]) set.add(canonicalFigure(String(v)));
  }
  return set;
}

/** A quoted passage, with the text of the page it is on (see supportedFigures). */
export interface Quoted {
  quote: string;
  page?: string;
}

export interface FigureCheck {
  figure: string; // as written in the checked text
  found: boolean;
}

/** Numeric calendar dates (DD.MM.YYYY, DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD) checked as whole dates rather than split decimals. */
const NUMERIC_DATE = /\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{1,2}-\d{1,2})\b/g;

/** Each figure in `text`, and whether one of the source texts contains the same figure. Valid numeric dates are checked via `quoteHasDate` so `12.10.2026` is never split into `12.10` and `2026`. */
export function checkFigures(text: string, sources: (string | Quoted)[]): FigureCheck[] {
  const sourceTexts = sources.map((s) => (typeof s === 'string' ? s : s.quote));
  const supported = new Set<string>();
  for (const s of sources) for (const f of typeof s === 'string' ? supportedFigures(s) : supportedFigures(s.quote, s.page)) supported.add(f);
  const norm = text.normalize('NFKC');
  const dateChecks: FigureCheck[] = [];
  const seenDates = new Set<string>();
  const stripped = norm.replace(NUMERIC_DATE, (raw) => {
    const iso = parseDate(raw);
    if (!iso) return raw;
    if (!seenDates.has(iso)) {
      seenDates.add(iso);
      dateChecks.push({ figure: raw, found: sourceTexts.some((q) => quoteHasDate(q, iso)) });
    }
    return ' '.repeat(raw.length);
  });
  return [...figuresIn(stripped).map((f) => ({ figure: f.raw, found: supported.has(f.canon) })), ...dateChecks];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** A date as printed in Indian offer documents (14 October 2026, October 14, 2026, 14.10.2026, 14/10/2026, 2026-10-14) as an ISO date. */
export function parseDate(raw: string): string | null {
  const t = raw.normalize('NFKC').toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const iso = (y: number, m: number, d: number) => {
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(t);
  if (m) return iso(+m[3], +m[2], +m[1]); // day first, as in Indian documents
  const month = (w: string) => (w.length >= 3 ? MONTHS.findIndex((x) => x.startsWith(w.slice(0, 3)) && (w.length <= 4 || x === w)) + 1 : 0);
  m = /^(?:[a-z]+ )?(\d{1,2}) ([a-z]+)\.? (\d{4})$/.exec(t);
  if (m && month(m[2])) return iso(+m[3], month(m[2]), +m[1]);
  m = /^(?:[a-z]+ )?([a-z]+)\.? (\d{1,2}) (\d{4})$/.exec(t);
  if (m && month(m[1])) return iso(+m[3], month(m[1]), +m[2]);
  return null;
}

const DATE_FORMS = /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?[A-Za-z]{3,9}\.?,?\s+\d{4}\b|\b[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b|\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b|\b\d{4}-\d{1,2}-\d{1,2}\b/g;

/** The dates printed in a text, each once, as ISO dates with the text as printed. */
export function datesIn(text: string): { iso: string; raw: string }[] {
  const out: { iso: string; raw: string }[] = [];
  for (const m of text.normalize('NFKC').matchAll(DATE_FORMS)) {
    const iso = parseDate(m[0].replace(/\bof\s+/i, ''));
    if (iso && !out.some((d) => d.iso === iso)) out.push({ iso, raw: m[0] });
  }
  return out;
}

/** Whether a quoted passage states the given ISO date (in any of the usual printed forms). */
export function quoteHasDate(quote: string, isoDate: string): boolean {
  const [y, mo, d] = isoDate.split('-').map(Number);
  const q = quote.normalize('NFKC').toLowerCase();
  const name = MONTHS[mo - 1];
  const forms = [
    new RegExp(`\\b0?${d}(st|nd|rd|th)?\\s*(of\\s+)?${name.slice(0, 3)}[a-z]*\\.?,?\\s*${y}\\b`),
    new RegExp(`\\b${name.slice(0, 3)}[a-z]*\\.?\\s+0?${d}(st|nd|rd|th)?,?\\s*${y}\\b`),
    new RegExp(`\\b0?${d}[./-]0?${mo}[./-]${y}\\b`),
    new RegExp(`\\b${y}-0?${mo}-0?${d}\\b`),
  ];
  return forms.some((r) => r.test(q));
}

/** Scale of an amount from the unit written next to it (₹ million, Rs. crore, lakh, billion). */
export function moneyScale(unit: string | null | undefined): number | null {
  const u = (unit ?? '').toLowerCase();
  if (/crore|\bcr\b/.test(u)) return 1e7;
  if (/million|\bmn\b/.test(u)) return 1e6;
  if (/lakh|lac\b/.test(u)) return 1e5;
  if (/billion|\bbn\b/.test(u)) return 1e9;
  if (/₹|rs\.?|rupee|inr/.test(u)) return 1;
  return null;
}

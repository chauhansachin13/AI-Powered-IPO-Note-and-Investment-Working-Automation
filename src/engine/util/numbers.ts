// Number parsing and formatting for Indian offer documents.
// Handles Indian digit grouping (1,40,52,318), western grouping (14,052,318),
// negatives in brackets, dashes for nil, NA markers, footnote symbols and
// common OCR slips (₹ read as X or %, missing decimal point).

export interface ParsedNumber {
  value: number | null;
  raw: string;
  isPercent: boolean;
  isDash: boolean;
  isNA: boolean;
  negative: boolean;
  /** Number of decimals present in the source text (precision of the disclosed figure). */
  decimals: number;
  /** Set when the text was repaired (e.g. OCR noise). */
  repaired?: string;
}

const FOOTNOTE_CHARS = /[*#^$†‡§¶@~]+/g;
const NA_RE = /^(n\.?a\.?|not applicable|nil\*?|—|–\s*–)$/i;
const DASH_RE = /^[-–—]+$/;

/** Strip currency markers, footnotes and spacing around a numeric token. */
export function cleanNumericToken(s: string): string {
  let t = s.trim();
  t = t.replace(/ /g, ' ');
  t = t.replace(FOOTNOTE_CHARS, '');
  // superscript footnote digits like ⁽¹⁾ or (1) glued to the end of a number: 1,234.56(1)
  t = t.replace(/([\d.])\((\d)\)$/, '$1');
  t = t.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+$/g, '');
  t = t.replace(/^(₹|rs\.?|inr|r\$)\s*/i, '');
  t = t.replace(/\s*(₹|rs\.?|inr)$/i, '');
  return t.trim();
}

const NUM_BODY = /^[+-]?(\d{1,3}(,\d{2,3})*(,\d{3})?|\d+)(\.\d+)?$/;

export function parseNumber(input: string | null | undefined): ParsedNumber {
  const raw = (input ?? '').toString();
  const out: ParsedNumber = { value: null, raw, isPercent: false, isDash: false, isNA: false, negative: false, decimals: 0 };
  let t = cleanNumericToken(raw);
  if (!t) return out;
  if (DASH_RE.test(t)) {
    out.isDash = true;
    out.value = 0;
    return out;
  }
  if (NA_RE.test(t)) {
    out.isNA = true;
    return out;
  }
  if (/%\)?$/.test(t)) {
    out.isPercent = true;
    t = t.replace(/%(\))?$/, '$1').trim();
  }
  let negative = false;
  const bracket = /^\((.*)\)$/.exec(t);
  if (bracket) {
    negative = true;
    t = bracket[1].trim();
  }
  if (t.startsWith('-') || t.startsWith('–') || t.startsWith('−')) {
    negative = true;
    t = t.slice(1).trim();
  }
  if (t.endsWith('%')) {
    out.isPercent = true;
    t = t.slice(0, -1).trim();
  }
  t = t.replace(/\s+/g, '');
  if (!NUM_BODY.test(t)) return out;
  const plain = t.replace(/,/g, '');
  const dot = plain.indexOf('.');
  out.decimals = dot >= 0 ? plain.length - dot - 1 : 0;
  const v = Number(plain);
  if (!Number.isFinite(v)) return out;
  out.value = negative ? -v : v;
  out.negative = negative;
  return out;
}

/** True when a token looks like a numeric table cell (number, percent, dash or NA). */
export function isNumericCell(s: string): boolean {
  const p = parseNumber(s);
  return p.value !== null || p.isDash || p.isNA;
}

/** True when a token is a real number (not a dash / NA). */
export function isNumberToken(s: string): boolean {
  return parseNumber(s).value !== null;
}

/**
 * Exact decimal shift: returns value * 10^exp without binary floating drift
 * for values that came from decimal text (e.g. 4512.30 million -> rupees).
 */
export function shiftDecimal(value: number, exp: number): number {
  if (!Number.isFinite(value) || exp === 0) return value;
  const neg = value < 0;
  let s = Math.abs(value).toString();
  if (/e/i.test(s)) return value * Math.pow(10, exp);
  let [intPart, frac = ''] = s.split('.');
  if (exp > 0) {
    if (frac.length <= exp) {
      intPart = intPart + frac.padEnd(exp, '0');
      frac = '';
    } else {
      intPart = intPart + frac.slice(0, exp);
      frac = frac.slice(exp);
    }
  } else {
    const k = -exp;
    if (intPart.length <= k) {
      frac = intPart.padStart(k, '0') + frac;
      intPart = '0';
    } else {
      frac = intPart.slice(intPart.length - k) + frac;
      intPart = intPart.slice(0, intPart.length - k);
    }
  }
  const out = Number(`${intPart}${frac ? '.' + frac : ''}`);
  return neg ? -out : out;
}

export type MoneyScale = 'INR' | 'THOUSAND' | 'LAKH' | 'MILLION' | 'CRORE' | 'BILLION';

export const SCALE_EXP: Record<MoneyScale, number> = {
  INR: 0,
  THOUSAND: 3,
  LAKH: 5,
  MILLION: 6,
  CRORE: 7,
  BILLION: 9,
};

/** Detect the money scale declared in a caption such as "(₹ in million)" or "(Amount in ₹ lakhs)". */
export function detectScale(text: string): MoneyScale | null {
  const t = text.toLowerCase();
  if (!/(₹|rs\.?|inr|rupees|amount)/.test(t)) {
    // captions like "(in million)" still count
    if (!/\bin\s+(million|lakhs?|crores?|billion|thousands?)\b/.test(t)) return null;
  }
  if (/\bcrores?\b|\bcr\.?\b/.test(t)) return 'CRORE';
  if (/\bmillions?\b|\bmn\b/.test(t)) return 'MILLION';
  if (/\blakhs?\b|\blacs?\b/.test(t)) return 'LAKH';
  if (/\bbillions?\b|\bbn\b/.test(t)) return 'BILLION';
  if (/\bthousands?\b|'000/.test(t)) return 'THOUSAND';
  return null;
}

/**
 * Every scale a text names as the unit of its amounts: "(₹ in lakh)", "in million", "₹ crore",
 * "Rs. lakhs", "INR million", in the order printed. A figure followed by a scale word ("₹ 1 crore")
 * is an amount, not a unit, and is not counted.
 */
export function scalesNamed(text: string): MoneyScale[] {
  const out: MoneyScale[] = [];
  for (const m of text.matchAll(/(?:\bin|₹|\brs\.?|\binr)\s*(lakhs?|lacs?|crores?|millions?|billions?|thousands?)\b/gi)) {
    const w = m[1].toLowerCase();
    const s: MoneyScale = w.startsWith('la') ? 'LAKH' : w.startsWith('cr') ? 'CRORE' : w.startsWith('mi') ? 'MILLION' : w.startsWith('bi') ? 'BILLION' : 'THOUSAND';
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

export function toInr(value: number, scale: MoneyScale): number {
  return shiftDecimal(value, SCALE_EXP[scale]);
}

export function fromInr(valueInr: number, scale: MoneyScale): number {
  return shiftDecimal(valueInr, -SCALE_EXP[scale]);
}

// ---------------------------------------------------------------------------
// Rounding and formatting
// ---------------------------------------------------------------------------

/** Round half away from zero, robust to binary representation (2.675 -> 2.68). */
export function round(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return value;
  const factor = Math.pow(10, decimals);
  const n = Math.abs(value) * factor;
  const r = Math.round(Number(n.toPrecision(15)));
  const out = r / factor;
  return value < 0 ? -out : out;
}

const inGroup = (decimals: number) =>
  new Intl.NumberFormat('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

export function fmtIndian(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  const r = round(value, decimals);
  const s = inGroup(decimals).format(Math.abs(r));
  return r < 0 ? `(${s})` : s;
}

export function fmtCrore(valueInr: number | null | undefined, decimals = 2): string {
  if (valueInr === null || valueInr === undefined || !Number.isFinite(valueInr)) return 'n/a';
  return `₹${fmtIndian(fromInr(valueInr, 'CRORE'), decimals)} cr`;
}

export function fmtMillion(valueInr: number | null | undefined, decimals = 2): string {
  if (valueInr === null || valueInr === undefined || !Number.isFinite(valueInr)) return 'n/a';
  return `₹${fmtIndian(fromInr(valueInr, 'MILLION'), decimals)} mn`;
}

export function fmtPct(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  const r = round(value, decimals);
  return `${r < 0 ? '-' : ''}${Math.abs(r).toFixed(decimals)}%`;
}

export function fmtTimes(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return `${round(value, decimals).toFixed(decimals)}x`;
}

export function fmtShares(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return inGroup(0).format(Math.round(value));
}

export function fmtRupees(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return `₹${fmtIndian(value, decimals)}`;
}

/** Relative difference |a-b| / max(|a|,|b|), 0 when both are 0. */
export function relDiff(a: number, b: number): number {
  const m = Math.max(Math.abs(a), Math.abs(b));
  if (m === 0) return 0;
  return Math.abs(a - b) / m;
}

/**
 * Two disclosed figures agree when they match after rounding to the coarser
 * precision of the two (e.g. 745.21 crore vs 7,452.13 million).
 */
export function agreesAtPrecision(a: number, b: number, decimalsA: number, decimalsB: number): boolean {
  const d = Math.min(decimalsA, decimalsB);
  const tol = 0.5 * Math.pow(10, -d) + 1e-9;
  return Math.abs(a - b) <= tol;
}

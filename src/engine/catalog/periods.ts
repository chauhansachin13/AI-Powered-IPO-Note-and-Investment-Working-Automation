// Financial period model. Indian fiscal years end on 31 March.
//   FY2026      = twelve months ended 31-Mar-2026 (also used for balances "as at 31-Mar-2026")
//   3M2026-06   = three months ended 30-Jun-2026 (stub period, not annualised)

import { MONTH_NAMES, monthNumber, printedDates } from '../util/dates';

export interface Period {
  key: string;
  label: string;
  endDate: string;
  months: number;
  kind: 'FY' | 'STUB';
}

function pad(n: number) {
  return n.toString().padStart(2, '0');
}

const MONTH_END: Record<number, number> = { 1: 31, 2: 28, 3: 31, 4: 30, 5: 31, 6: 30, 7: 31, 8: 31, 9: 30, 10: 31, 11: 30, 12: 31 };

export function fyPeriod(year: number): Period {
  return { key: `FY${year}`, label: `FY${String(year).slice(2)}`, endDate: `${year}-03-31`, months: 12, kind: 'FY' };
}

export function stubPeriod(year: number, month: number, months?: number): Period {
  const m = months ?? ((month - 3 + 12) % 12 || 12);
  const day = month === 2 && year % 4 === 0 ? 29 : MONTH_END[month];
  return {
    key: `${m}M${year}-${pad(month)}`,
    label: `${m}M ${MONTH_NAMES[month - 1].slice(0, 3)}-${String(year).slice(2)}`,
    endDate: `${year}-${pad(month)}-${pad(day)}`,
    months: m,
    kind: 'STUB',
  };
}

export function periodFromKey(key: string): Period | null {
  let m = /^FY(\d{4})$/.exec(key);
  if (m) return fyPeriod(+m[1]);
  m = /^(\d{1,2})M(\d{4})-(\d{2})$/.exec(key);
  if (m) return stubPeriod(+m[2], +m[3], +m[1]);
  return null;
}

export function periodLabel(key: string | null | undefined): string {
  if (!key) return '';
  return periodFromKey(key)?.label ?? key;
}

/**
 * A period in running text: "FY2026" stays as it is, a part-year period is spelled out
 * ("3 months to Jun 2026"). Table headings use the shorter periodLabel.
 */
export function periodName(key: string | null | undefined): string {
  if (!key) return '';
  const p = periodFromKey(key);
  if (!p) return key;
  if (p.kind === 'FY') return p.key;
  return `${p.months} months to ${MONTH_NAMES[+p.endDate.slice(5, 7) - 1].slice(0, 3)} ${p.endDate.slice(0, 4)}`;
}

/** Previous comparable period (FY2026 -> FY2025). Stub periods have no comparable here. */
export function previousPeriod(key: string): string | null {
  const p = periodFromKey(key);
  if (!p || p.kind !== 'FY') return null;
  return `FY${+key.slice(2) - 1}`;
}

export function comparePeriods(a: string, b: string): number {
  const pa = periodFromKey(a);
  const pb = periodFromKey(b);
  if (!pa || !pb) return a.localeCompare(b);
  return pa.endDate.localeCompare(pb.endDate);
}

const MONTH_WORD = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/i;

/** words for a part of a financial year */
const PART_YEAR = /\b(?:Q[1-4]|[1-4]Q|H[12]|[12]H|[369]M)(?=$|[^A-Za-z0-9]|FY)|\b(?:first|second|third|fourth)\s+(?:quarter|half)\b|\bhalf[\s-]+year\b|\b(?:three|six|nine)\s+months\b/i;
/** "2023-24", "FY 2023-24", "FY2024-25", "F.Y. 2025-2026", "Fiscal 25-26": a word for the financial year, the first year, the second */
const FISCAL_RANGE = /(?:\b(fiscal|fy|financial year|f\.y\.)\s*'?)?(?<!\d)((?:19|20)\d{2}|\d{2})\s*[-–/]\s*((?:19|20)\d{2}|\d{2})(?!\d)/i;
/** a heading for part of a year, a quarter or a half: a financial year range in it is not the period */
const PART_OF_YEAR = /\b(?:up\s*to|upto|till|until|q[1-4]|h[12]|[1-9]\s*m|quarter|half|months?|period)\b/i;
/** the last day of a month, for a date whose year is printed in two figures */
const monthEnd = (day: number, month: number, year: number) => day === new Date(Date.UTC(year, month, 0)).getUTCDate();

/** "Septembr 30, 2025", "Decmber 31, 2025": a misspelt month in front of its day and year, put right */
const MISSPELT = /\b([A-Za-z]{5,10})(?=\.?\s*\d{1,2}(?:st|nd|rd|th)?\s*,?\s+(?:19|20)\d{2}\b)/g;
function rightMonth(word: string): string {
  if (monthNumber(word)) return word;
  const w = word.toLowerCase();
  const near = MONTH_NAMES.filter((m) => {
    const n = m.toLowerCase();
    if (n.length < 5 || n[0] !== w[0] || Math.abs(n.length - w.length) > 1) return false;
    // the letters left when the same start and the same end are taken away: one added, lost, changed or turned round
    let a = 0;
    while (a < Math.min(n.length, w.length) && n[a] === w[a]) a++;
    let b = 0;
    while (b < Math.min(n.length, w.length) - a && n[n.length - 1 - b] === w[w.length - 1 - b]) b++;
    const [x, y] = [n.slice(a, n.length - b), w.slice(a, w.length - b)];
    return x.length + y.length <= 2 || (x.length === 2 && x === [...y].reverse().join(''));
  });
  return near.length === 1 ? near[0] : word;
}

const WORD_MONTHS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

/**
 * Interpret a column header such as "As at June 30, 2026", "For the period ended June 30, 2026",
 * "Fiscal 2025", "FY 2024", "March 31, 2026" or a bare "2025" under a spanning
 * "For the year ended March 31," header. `context` carries spanning header text.
 */
export function periodFromHeader(header: string, context = '', opts: { column?: boolean } = {}): Period | null {
  // "July 31,2026": a year straight after the comma is still the date's year. So is a year that
  // follows a footnote mark ("June 30, * 2026", "June 30,(1) 2026"): the mark is not part of the date.
  const h = header
    .replace(/(\d{1,2}(?:st|nd|rd|th)?\s*,?)\s*(?:[*#^†‡@]+|\(\d{1,2}\))\s*(?=(?:19|20)\d{2}\b)/g, '$1 ')
    .replace(/,(?=(?:19|20)\d{2}\b)/g, ', ')
    // "30-09-" / "2025": a date in figures broken before its year in a narrow column
    .replace(/\b(\d{1,2}[./-]\d{1,2}[./-])\s+(?=(?:19|20)\d{2}\b)/g, '$1')
    // "01.04.2025 to 31.03.2026": a period named by both its days ends on the second
    .replace(/\b0?1[./-]\d{1,2}[./-](?:19|20)\d{2}\s*(?:to|till|upto|[-–—])\s*(?=\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d{2}\b)/gi, '')
    .replace(MISSPELT, rightMonth)
    .replace(/\s+/g, ' ')
    .trim();
  context = context.replace(/,(?=(?:19|20)\d{2}\b)/g, ', ');
  const all = `${context} ${h}`.replace(/\s+/g, ' ');
  // explicit "month day, year"; the day may be printed against the month ("June30, 2026")
  const md = /([A-Za-z]{3,9})\.?\s*(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/.exec(h) || /(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}),?\s+(\d{4})/.exec(h);
  let month: number | null = null;
  let year: number | null = null;
  // the year is named as a financial year or printed alone, with no month of its own
  let yearOnly = false;
  if (md) {
    const a = monthNumber(md[1]);
    const b = monthNumber(md[2]);
    if (a) {
      month = a;
      year = +md[3];
    } else if (b) {
      month = b;
      year = +md[3];
    }
  }
  if (!year) {
    // "30.09.2026", "31/03/2026", "30-09-2026": day, month and year, in the order Indian documents
    // use; with the year in two figures ("30-09-27", "31.03.27") only a month's last day, the end of
    // a period, and not a date something takes effect from ("w.e.f. 15.11.27")
    const nd = /\b(\d{1,2})[./-](\d{1,2})[./-]((?:19|20)\d{2}|\d{2})\b/.exec(h);
    if (nd && +nd[1] >= 1 && +nd[1] <= 31 && +nd[2] >= 1 && +nd[2] <= 12) {
      const yy = +nd[3];
      const y = nd[3].length === 2 ? (yy <= 49 ? 2000 + yy : 1900 + yy) : yy;
      if (nd[3].length === 4 || (monthEnd(+nd[1], +nd[2], y) && !/w\.?\s*e\.?\s*f\b/i.test(h))) {
        month = +nd[2];
        year = y;
      }
    }
  }
  if (!year && opts.column && !printedDates(context).length && !MONTH_WORD.test(context)) {
    // a column heading only: "2026-09-30", "30-Sep-2026", or a month and year with no day ("September
    // 2026", "Sep 2026"); where it prints several, the last one, and a range stands for its end ("April
    // 2025 to March 2026"). Not where the heading over several columns names the month itself (its
    // date is the period's; a month in the column's own words may be anything). Row dates in running
    // text keep the forms above.
    const ends = printedDates(h).filter((d) => !d.startsRange);
    const last = ends[ends.length - 1];
    if (last) {
      month = last.month;
      year = last.year;
    }
  }
  if (!year && opts.column) {
    // ISO year-month column header ("2026-09"): never fall through to bare year 2026 (FY2026).
    const ym = /^\s*(20\d{2}|19\d{2})-(0[1-9]|1[0-2])\s*$/.exec(h);
    if (ym) {
      year = +ym[1];
      month = +ym[2];
    }
  }
  if (!year) {
    // a financial year written as its two calendar years ("2023-24", "FY 2023-24", "F.Y. 2025-2026",
    // "Fiscal 25-26", or "23-24" under a "year ended" heading) is the year that ends on 31 March of
    // the second: FY2024 for 2023-24. Not where the heading names a month or a part of the year
    // ("2027-28 (upto Sep 2027)"), whose period is not the year; a projected or estimated year
    // ("2027-28P") is no period of the accounts at all; a quarter or a half of a year named without
    // its month ("Q3 FY 2027-28", "H1 FY28") cannot be placed: no period, rather than the year it
    // belongs to
    if (/\b(?:q[1-4]|h[12])\b/i.test(all) && !MONTH_WORD.test(all)) return null;
    const fr = FISCAL_RANGE.exec(h);
    if (fr && !MONTH_WORD.test(all) && !PART_OF_YEAR.test(all)) {
      const a = fr[2].length === 2 ? 2000 + +fr[2] : +fr[2];
      const b = fr[3].length === 2 ? Math.floor(a / 100) * 100 + +fr[3] : +fr[3];
      const named = !!fr[1] || fr[2].length === 4 || /fiscal|\bfy\b|financial year|f\.y\.|year ended/i.test(all);
      if (b === a + 1 && named) {
        if (/^\s*\(?[PEF]\b/i.test(h.slice(fr.index + fr[0].length))) return null;
        year = b;
        month = 3;
      }
    }
  }
  if (!year) {
    // the same beside a part of the year ("9M FY2022-23"), which is placed further down, and over the turn
    // of a century ("1999-00"). Not "2022-09-30" (a date), nor beside the name of another month.
    const r = /(?<!\d)((?:19|20)\d{2})\s*[-–—/]\s*((?:19|20)?\d{2})\b(?!\s*[-./]\s*\d)/.exec(h);
    if (r && +r[2] % 100 === (+r[1] + 1) % 100 && (r[2].length === 2 || +r[2] === +r[1] + 1) && !MONTH_WORD.test(h.replace(/\bMarch\b/gi, ''))) {
      year = +r[1] + 1;
      month = 3;
      yearOnly = true;
    }
  }
  if (!year) {
    const fy = /\b(?:fiscal|fy|financial year|f\.y\.)\s*'?(\d{2,4})\b/i.exec(h);
    if (fy) {
      year = fy[1].length === 2 ? 2000 + +fy[1] : +fy[1];
      month = 3;
      yearOnly = true;
    }
  }
  if (!year) {
    const y = /\b(20\d{2}|19\d{2})\b/.exec(h);
    if (y) {
      year = +y[1];
      // month from spanning context
      const cm = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/i.exec(context);
      yearOnly = !cm && !MONTH_WORD.test(h);
      month = cm ? monthNumber(cm[1]) : /fiscal|fy|financial year|year ended/i.test(all) ? 3 : null;
    }
  }
  if (!year) return null;
  if (yearOnly && PART_YEAR.test(h)) {
    // "H1 2022-23", "9M FY23": part of the year, counted from its 1 April, never the whole of it. A
    // quarter or half that does not start the year has no period here: it is not read.
    const end = /\b(?:Q1|1Q|3M|first\s+quarter|three\s+months)/i.test(h) ? 6 : /\b(?:H1|1H|6M|first\s+half|six\s+months)|\bhalf[\s-]+year(?!ly)/i.test(h) ? 9 : /\b(?:9M|nine\s+months)/i.test(h) ? 12 : null;
    return end ? stubPeriod(year - 1, end, end - 3) : null;
  }
  // a day other than the 31st with no month ("For the period ended 30th 2026", its "June" lost from
  // the wrapped heading) cannot be a 31 March year end: the period is not known
  if (!month && /\b(?:[12]?\d|30)(?:st|nd|rd|th)\b/i.test(h)) return null;
  // nor can "30, 2025", its month lost the same way: no month that ends on the 30th ends the year
  if (yearOnly && !MONTH_WORD.test(context) && /^\(?(?:[12]?\d|30),\s*(?:19|20)\d{2}\b/.test(h)) return null;
  if (!month) month = 3;
  const lower = all.toLowerCase();
  const explicitMonths = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})[\s-]+months?\b/.exec(lower);
  const isStubWord = /period ended|months? ended|month period|quarter ended|half year|nine months|six months|three months/.test(lower);
  if (month === 3 && !(isStubWord && explicitMonths && explicitMonths[1] !== 'twelve' && explicitMonths[1] !== '12')) {
    return fyPeriod(year);
  }
  let months: number | undefined;
  if (explicitMonths) {
    const w = explicitMonths[1];
    months = WORD_MONTHS[w] ?? +w;
  }
  if (month === 3 && months === undefined) return fyPeriod(year);
  return stubPeriod(year, month, months);
}

/** True when two periods can be compared directly (same length, both annual or both same-length stubs). */
export function comparable(a: string, b: string): boolean {
  const pa = periodFromKey(a);
  const pb = periodFromKey(b);
  if (!pa || !pb) return false;
  return pa.months === pb.months;
}

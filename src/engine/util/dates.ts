// Date helpers. Dates are ISO yyyy-mm-dd strings; timestamps are ISO strings with offset.

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function monthNumber(name: string): number | null {
  return MONTHS[name.toLowerCase().replace(/\.$/, '')] ?? null;
}

function pad(n: number): string {
  return n.toString().padStart(2, '0');
}

export function isoDate(y: number, m: number, d: number): string | null {
  if (!(y > 1900 && y < 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Parse common date spellings found in offer documents and portals:
 * "October 14, 2026", "Wednesday, October 14, 2026", "14-Oct-2026", "14th Oct 2026",
 * "15/10/2026", "2026-10-14", "Oct 21, 2026".
 */
export function parseDate(text: string | null | undefined): string | null {
  if (!text) return null;
  const t = text.replace(/ /g, ' ').replace(/,/g, ', ').replace(/\s+/g, ' ').trim();
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(t);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/.exec(t);
  if (m && monthNumber(m[1])) return isoDate(+m[3], monthNumber(m[1])!, +m[2]);
  m = /\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{4})\b/.exec(t);
  if (m && monthNumber(m[2])) return isoDate(+m[3], monthNumber(m[2])!, +m[1]);
  m = /\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/.exec(t);
  if (m) return isoDate(+m[3], +m[2], +m[1]); // Indian dd/mm/yyyy
  return null;
}

/** Find every date mentioned in a text, in order. */
export function findDates(text: string): { iso: string; index: number; raw: string }[] {
  const out: { iso: string; index: number; raw: string }[] = [];
  const re = /\b(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+)?(?:[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}(?:st|nd|rd|th)?[\s-]+[A-Za-z]{3,9}\.?,?[\s-]+\d{4}|\d{4}-\d{2}-\d{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const iso = parseDate(m[0]);
    if (iso) out.push({ iso, index: m.index, raw: m[0] });
  }
  return out;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'n/a';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${+m[3]} ${MONTH_NAMES[+m[2] - 1].slice(0, 3)} ${m[1]}`;
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return 'n/a';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  // Show in IST, the working timezone of the desk.
  const ist = new Date(d.getTime() + 330 * 60000);
  const hh = pad(ist.getUTCHours());
  const mm = pad(ist.getUTCMinutes());
  return `${ist.getUTCDate()} ${MONTH_NAMES[ist.getUTCMonth()].slice(0, 3)} ${ist.getUTCFullYear()}, ${hh}:${mm} IST`;
}

/** Hours between two ISO timestamps/dates (b - a). */
export function hoursBetween(a: string, b: string): number {
  const ta = toTime(a);
  const tb = toTime(b);
  return (tb - ta) / 3600000;
}

export function toTime(iso: string): number {
  // A bare date means end of that day in IST for "as-of" comparisons.
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return Date.parse(`${iso}T23:59:59+05:30`);
  return Date.parse(iso);
}

export function daysBetween(a: string, b: string): number {
  return Math.round(hoursBetween(a, b) / 24);
}

/** Indian fiscal year label for a date: 2026-03-31 -> FY2026, 2026-06-30 -> FY2027. */
export function fiscalYearOf(iso: string): number {
  const [y, m] = iso.split('-').map(Number);
  return m >= 4 ? y + 1 : y;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

export function weekdayOf(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * OCR check for dates printed with their weekday ("WEDNESDAY, OCTOBER 14, 2026").
 * When the weekday does not match the date (or the day is impossible), single-character
 * edits of the day number are tried; a repair is returned only when exactly one edit gives a
 * real date on the printed weekday. Ambiguous readings return iso = null with the options.
 */
export function checkWeekdayDate(text: string): { iso: string | null; repaired: string | null; consistent: boolean | null; options: string[] } {
  const m = /\b(MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY),?\s+([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(text);
  if (!m) return { iso: parseDate(text), repaired: null, consistent: null, options: [] };
  const wd = WEEKDAYS.indexOf(m[1].toUpperCase());
  const mon = monthNumber(m[2]);
  const y = +m[4];
  const dayRaw = m[3];
  if (!mon) return { iso: null, repaired: null, consistent: null, options: [] };
  const direct = isoDate(y, mon, +dayRaw);
  if (direct && weekdayOf(direct) === wd) return { iso: direct, repaired: null, consistent: true, options: [] };
  const cands = new Set<string>();
  const digits = '0123456789';
  for (let i = 0; i <= dayRaw.length; i++) for (const c of digits) cands.add(dayRaw.slice(0, i) + c + dayRaw.slice(i));
  for (let i = 0; i < dayRaw.length; i++) {
    for (const c of digits) cands.add(dayRaw.slice(0, i) + c + dayRaw.slice(i + 1));
    cands.add(dayRaw.slice(0, i) + dayRaw.slice(i + 1));
  }
  const ok = [...new Set([...cands].filter((s) => s.length > 0 && s.length <= 2).map((s) => isoDate(y, mon, +s)).filter((x): x is string => !!x && weekdayOf(x) === wd))].sort();
  if (ok.length === 1)
    return { iso: ok[0], repaired: `day "${dayRaw}" does not fall on a ${m[1].toLowerCase()}; the only one-character correction that does is ${ok[0]}`, consistent: false, options: ok };
  return { iso: null, repaired: null, consistent: false, options: ok };
}

// Second readers: the summary tables an offer document repeats its main figures in.
//
// SEBI's formats make an issuer print its main figures more than once: in the table of selected
// financial information (in "Summary of the Offer Document", and in the abridged prospectus), in
// the key performance indicators, and in the accounting ratios of "Other Financial Information".
// The reader here takes those tables on their own terms. A row is known by its whole label, and a
// column by the period it is printed for, which has to be settled twice: by the periods named (in
// the sentence that introduces the table, or in the column headings) and by the year printed over
// each column. It does not go through the statement readers (statements.ts), which first decide
// which statement a table is, so that a fault in one is not a fault in the other.
//
// Every value read here is a candidate for the same field as the statement reading, with its own
// page: where the two agree the field is validated, where only one is read it fills the field, and
// where they differ the field is a conflict for a person to settle.

import type { Line, ParsedPage } from '../types';
import type { Period } from '../catalog/periods';
import { fyPeriod, periodName, stubPeriod } from '../catalog/periods';
import { fieldDef } from '../catalog/fields';
import { monthNumber } from '../util/dates';
import { SCALE_EXP, detectScale, shiftDecimal, type MoneyScale } from '../util/numbers';
import { readTables, type TCell, type TRow, type Table } from '../pdf/tables';
import { add, confidenceForPage, noteUnread, type ExtractContext } from './common';

// ---------------------------------------------------------------------------
// The periods a sentence names
// ---------------------------------------------------------------------------

const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
const COUNT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11 };
const COUNT = `(?:${Object.keys(COUNT_WORDS).join('|')}|\\d{1,2})`;

/** What comes before a list of dates or years, and says what kind of period they are. */
const LEAD = new RegExp(
  [
    `\\b(?<months>${COUNT})[\\s-]*months?(?:\\s+periods?)?\\s+ended(?:\\s+on)?`, // "three months ended", "six-month period ended on"
    `\\b(?<quarter>quarters?)\\s+ended(?:\\s+on)?`,
    `\\b(?<half>half[\\s-]years?)\\s+ended(?:\\s+on)?`,
    `\\b(?<fy>(?:financial|fiscal)\\s+years?(?:\\s+ended(?:\\s+on)?)?|years?\\s+ended(?:\\s+on)?|fiscals?|FYs?)(?![A-Za-z])`,
    `\\b(?<period>periods?)\\s+ended(?:\\s+on)?`,
    `\\b(?<asAt>as\\s+(?:at|of|on))(?![A-Za-z])`,
  ].join('|'),
  'gi',
);
/**
 * One entry of the list: "June 30, 2026", "30 June 2026", a financial year written as a range
 * ("2025-26", the year it ends in), or a bare "2025" after a full date.
 */
const ITEM = new RegExp(
  `^\\s*(?:(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*((?:19|20)\\d{2})|(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})\\s*,?\\s*((?:19|20)\\d{2})|((?:19|20)\\d{2})\\s*[-–/]\\s*(\\d{2}|(?:19|20)\\d{2})|((?:19|20)\\d{2}))(?!\\d)`,
  'i',
);
const SEPARATOR = /^\s*(?:,\s*and\b|,|and\b|&)/i;

/**
 * The periods a sentence names, in the order it names them: "as at and for the three months ended
 * June 30, 2026 and the Financial Years ended March 31, 2026, March 31, 2025 and March 31, 2024"
 * gives the three months to June 2026 and the three financial years. A year without a month is a
 * financial year after "Fiscal" or "Financial Years ended", and takes the month of the date before
 * it after "months ended" ("September 30, 2026 and 2025"). Text that names no period gives none.
 */
export function periodsNamedIn(text: string): Period[] {
  // footnote marks stand between the entries of a list without being part of it: "June 30, 2026*", "Fiscal 2026(1)"
  const s = text.replace(/\(\d{1,2}\)|[*#^†‡]+/g, ' ').replace(/\s+/g, ' ').replace(/\s+,/g, ',');
  const out: Period[] = [];
  LEAD.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LEAD.exec(s))) {
    const g = m.groups ?? {};
    const months = g.months ? (COUNT_WORDS[g.months.toLowerCase()] ?? +g.months) : g.quarter ? 3 : g.half ? 6 : undefined;
    const annual = !!g.fy;
    let at = LEAD.lastIndex;
    let lastMonth: number | null = null;
    for (;;) {
      const it = ITEM.exec(s.slice(at));
      if (!it) break;
      const named = it[1] ?? it[5];
      const range = it[7] !== undefined;
      const month: number | null = named ? monthNumber(named) : annual || range ? 3 : lastMonth;
      const year = range ? (it[8].length === 2 ? +`${it[7].slice(0, 2)}${it[8]}` : +it[8]) : +(it[3] ?? it[6] ?? it[9]);
      // a bare year that follows nothing: "period ended 2026" names no date
      if (!month) break;
      if ((annual || range) && month === 3) out.push(fyPeriod(year));
      else if (annual) out.push(stubPeriod(year, month, 12));
      else if (g.asAt && month === 3) out.push(fyPeriod(year));
      else out.push(stubPeriod(year, month, months));
      lastMonth = month;
      at += it[0].length;
      const sep = SEPARATOR.exec(s.slice(at));
      if (!sep) break;
      at += sep[0].length;
    }
    LEAD.lastIndex = Math.max(at, LEAD.lastIndex);
  }
  return out;
}

/**
 * A part-year period of an offer document runs from the start of the financial year, 1 April:
 * three months to June, six to September, nine to December (and the four months to July of an
 * issuer that closes its books then). "Six months ended June 30" does not, so one of the two is
 * misprinted, and a figure is not filed under a period the document cannot mean.
 */
export function runsFromApril(p: Period): boolean {
  if (p.kind === 'FY') return true;
  const month = +p.endDate.slice(5, 7);
  return p.months < 12 && p.months === (month - 3 + 12) % 12;
}

// ---------------------------------------------------------------------------
// The period of each column
// ---------------------------------------------------------------------------

const YEAR_RANGE = /\b(?:19|20)\d{2}\s*[-–]\s*(\d{2}|(?:19|20)\d{2})\b/;
const YEAR = /\b((?:19|20)\d{2})\b/g;

/** The one year a heading cell names: "2026", "June 30, 2026", "Fiscal 2025", "2025-26" (the year it ends in). */
function yearOfCell(text: string): number | null {
  const range = YEAR_RANGE.exec(text);
  if (range) return range[1].length === 2 ? +`${range[0].slice(0, 2)}${range[1]}` : +range[1];
  const years = [...text.matchAll(YEAR)].map((x) => +x[1]);
  return years.length === 1 ? years[0] : null;
}

/** A unit note on a line of its own: "(in ₹ millions, except per share data)", "(₹ in lakhs)", "(Amount in Rs. Lakhs)". */
const UNIT_NOTE = /^\(?\s*(?:all\s+)?(?:amounts?\s+|figures\s+)?(?:are\s+)?(?:in\s+)?(?:₹|Rs\.?|INR|rupees)?\s*(?:in\s+)?(?:₹|Rs\.?|INR|rupees)?\s*(?:millions?|lakhs?|lacs?|crores?|thousands?)\b[^)]{0,60}\)?\s*$/i;

/** What a column heading says about its period, where it says it: a part of a year, or a whole year. */
const PART_YEAR = /\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven)[\s-]*months?\b|\bquarter\b|\bhalf[\s-]?year\b|\b(?:January|February|April|May|June|July|August|September|October|November|December)\b/i;
const WHOLE_YEAR = /\bfiscals?\b|\bfinancial\s+years?\b|\bFY\b|\byears?\s+ended\b|\bMarch\b/i;

/** Words that say a table is about other companies: their figures are not the issuer's. */
const PEERS = /\bpeers?\b|\bpeer\s+group\b|\bcomparable\s+compan|\bcompetitors?\b|\blisted\s+(?:industry\s+)?compan|\bindustry\s+(?:average|composite)\b/i;

interface Above {
  /** the sentences that introduce the table, nearest first, each joined into one string */
  sentences: string[];
  /** the heading lines between the nearest sentence and the first row */
  headings: Line[];
  scale: MoneyScale | null;
  /** the lines of words straight above the first row, in the label column: a group heading the row stands under */
  lead: string;
}

/**
 * The lines above the first row of a table: its column headings, its unit note, and the sentences
 * before them. Running text is a single run of five words or more that starts at the left of the
 * page. The last line of a paragraph can be shorter ("March 31, 2024:"): it is known by standing
 * straight under a line of running text, at the same left margin.
 */
function above(page: ParsedPage, t: Table): Above {
  const first = t.rows[0];
  const figuresLeft = Math.min(...t.columns.map((c) => c.x0));
  const squash = (x: string) => x.replace(/\s+/g, ' ').trim();
  const inLabelColumn = (ln: Line) => ln.cells.length === 1 && ln.x0 < figuresLeft - 40;
  const prose = (ln: Line) => inLabelColumn(ln) && squash(ln.text).split(' ').length >= 5;
  const spaced = (upper: Line, lower: Line) => upper.y - lower.y <= Math.max(upper.h, lower.h) * 2.1;
  // the first row's own label, where it runs over more than one line, is not a heading
  const ownLabel = `${first.group ?? ''} ${first.label}`;
  const lines = page.lines.filter((ln) => ln.y > first.y + 0.5).sort((x, y) => x.y - y.y); // nearest first
  const headings: Line[] = []; // top to bottom
  let scale: MoneyScale | null = null;
  let i = 0;
  let lastY = first.y;
  for (; i < lines.length; i++) {
    const ln = lines[i];
    const text = squash(ln.text);
    if (ln.y - lastY > 60 || headings.length > 12 || prose(ln)) break;
    lastY = ln.y;
    if (!headings.length && inLabelColumn(ln) && ownLabel.includes(text)) continue;
    if (UNIT_NOTE.test(text)) scale = scale ?? detectScale(text);
    else headings.unshift(ln);
  }
  const sentences: string[] = [];
  let nearest: Line | null = null;
  while (i < lines.length && sentences.length < 2) {
    const start = lines[i];
    if (!prose(start) || start.y - lastY > 60) break;
    const parts = [squash(start.text)];
    if (!sentences.length) {
      nearest = start;
      // the short last lines of the paragraph, taken for headings so far
      let low = start;
      while (headings.length && headings[0].cells.length === 1 && Math.abs(headings[0].x0 - start.x0) <= 3 && spaced(low, headings[0])) {
        low = headings.shift()!;
        parts.push(squash(low.text));
      }
    }
    // the lines of the same sentence above it: up to a line that ends the sentence before, or a paragraph gap
    let top = start;
    for (i++; i < lines.length && parts.length < 8; i++) {
      const ln = lines[i];
      const text = squash(ln.text);
      if (!prose(ln) || /[.:;]$/.test(text) || !spaced(ln, top)) break;
      parts.unshift(text);
      top = ln;
    }
    lastY = top.y;
    sentences.push(parts.join(' '));
  }
  // the unit said in the headings ("₹ in lakhs" over the columns) or in the sentence itself
  // (an amount the sentence mentions, "raised ₹ 25.00 crore", is not the unit of the table)
  scale = scale ?? detectScale(headings.map((h) => h.text).join(' ')) ?? (sentences.length ? statedScale(sentences[0]) : null);
  // a group heading the table reader left outside the table: one short line of words, and what hangs under it
  const labelLines = headings.filter(inLabelColumn);
  const leadLines = nearest && squash(nearest.text).split(' ').length <= 12 && (!labelLines.length || spaced(nearest, labelLines[0])) ? [nearest, ...labelLines] : labelLines;
  return { sentences, headings, scale, lead: leadLines.map((ln) => squash(ln.text)).join(' ') };
}

const MONTH_NAMED = new RegExp(`\\b${MONTH}\\b`, 'gi');
const MONTHS_SAID = new RegExp(`\\b(${COUNT})[\\s-]*months?\\b`, 'i');
/** A heading cell of one column that calls it a year ("Year ended", "Fiscal"), and one that calls it a part of a year or leaves it open ("Period/year ended"). */
const YEAR_SAID = /\bfiscals?\b|\bfinancial\s+years?\b|\bFY\b|\byears?\s+ended\b/i;
const PART_SAID = /\bperiods?\b|\bmonths?\b|\bquarter\b|\bhalf[\s-]?year\b/i;

/** The usual distance between two columns of figures. */
function columnPitch(t: Table): number {
  const rights = t.columns.map((c) => c.right);
  return rights.length > 1 ? (rights[rights.length - 1] - rights[0]) / (rights.length - 1) : 90;
}

/**
 * The column of figures a heading cell stands over, or -1: the column whose figures it spans most
 * (figures may be set flush left or flush right under a wider heading, so its middle can sit past
 * the column's edge), else, over no figures, the column its middle falls in.
 */
function columnUnder(t: Table): (c: { x0: number; x1: number }) => number {
  const rights = t.columns.map((c) => c.right);
  const pitch = columnPitch(t);
  return (c) => {
    let best = -1;
    let most = 0;
    t.columns.forEach((col, i) => {
      const overlap = Math.min(c.x1, col.x1) - Math.max(c.x0, col.x0);
      if (overlap > most) {
        most = overlap;
        best = i;
      }
    });
    if (best >= 0) return best;
    const centre = (c.x0 + c.x1) / 2;
    return t.columns.findIndex((_, i) => centre > (i === 0 ? rights[0] - pitch : rights[i - 1]) && centre <= rights[i] + 2);
  };
}

/** A cell of figures, and a cell that says a figure is not given: neither is a heading. */
const FIGURE_CELL = /^[(\[]?\s*[-–—]?\s*(?:₹|Rs\.?)?\s*\d[\d,]*(?:\.\d+)?\s*[)\]]?\s*%?[*#^]*$/;
const NOT_GIVEN = /^(?:n\.?\s?a\.?|nil|n\.?\s?m\.?|not\s+(?:applicable|available|meaningful|ascertainable))\W*$/i;

/**
 * Whether a line of words stands over the columns of figures: a heading row of the table's own
 * ("Domestic | Exports | Others | Total"). A row of figures is not one, and neither is a single run
 * of words (a group heading, or the running title of the page).
 */
function headedInWords(t: Table, headings: Line[]): boolean {
  const under = columnUnder(t);
  const figuresLeft = Math.min(...t.columns.map((c) => c.x0));
  return headings.some((ln) => {
    const cells = ln.cells.filter((c) => c.x0 >= figuresLeft - 40 && under(c) >= 0);
    if (cells.some((c) => FIGURE_CELL.test(c.text.trim()))) return false;
    const worded = new Set(cells.filter((c) => /[A-Za-z]{3,}/.test(c.text) && !NOT_GIVEN.test(c.text.trim())).map(under));
    return worded.size >= Math.min(2, t.columns.length);
  });
}

interface Seen {
  /** the years printed over the column */
  years: number[];
  /** what its headings say it is for, where they say it: a part of a year, or a whole one */
  kind: 'STUB' | 'FY' | null;
  /** the period its own heading cells date it to ("June 30," over "2026"), when they name one month and one year */
  own: Period | null;
}

/**
 * What the heading lines say over each column of figures. A heading cell belongs to the column its
 * middle stands over. A cell printed across several columns ("As at and for the financial year
 * ended March 31," over three of them) can say what kind of period they are, but it does not date
 * one column, and a cell across all of them says nothing of any one.
 */
function over(t: Table, headings: Line[]): Seen[] {
  const rights = t.columns.map((c) => c.right);
  const pitch = columnPitch(t);
  const span = rights[rights.length - 1] - (rights[0] - pitch);
  const under = columnUnder(t);
  const out = t.columns.map(() => ({ years: [] as number[], part: false, whole: false, yearSaid: false, months: new Set<number>(), length: new Set<number>() }));
  for (const ln of headings) {
    for (const c of ln.cells) {
      const ci = under(c);
      if (ci < 0) continue;
      const width = c.x1 - c.x0;
      const year = yearOfCell(c.text);
      if (year !== null) out[ci].years.push(year);
      if (rights.length > 1 && width > span * 0.8) continue;
      if (PART_YEAR.test(c.text)) out[ci].part = true;
      if (WHOLE_YEAR.test(c.text)) out[ci].whole = true;
      if (width > pitch * 1.5) continue;
      if (YEAR_SAID.test(c.text) && !PART_SAID.test(c.text)) out[ci].yearSaid = true;
      for (const m of c.text.match(MONTH_NAMED) ?? []) out[ci].months.add(monthNumber(m)!);
      const said = MONTHS_SAID.exec(c.text);
      if (said) out[ci].length.add(COUNT_WORDS[said[1].toLowerCase()] ?? +said[1]);
    }
  }
  return out.map((o) => {
    const years = [...new Set(o.years)];
    let own: Period | null = null;
    if (o.months.size === 1 && years.length === 1 && o.length.size <= 1) {
      const month = [...o.months][0];
      // "Year ended December 31, 2025" is twelve months, not the nine that run from 1 April
      const length = [...o.length][0] ?? (o.yearSaid && month !== 3 ? 12 : undefined);
      own = month === 3 && (length === undefined || length === 12) ? fyPeriod(years[0]) : stubPeriod(years[0], month, length);
    }
    return { years: o.years, kind: o.part === o.whole ? null : o.part ? 'STUB' : 'FY', own };
  });
}

const yearOf = (p: Period) => +p.endDate.slice(0, 4);

export interface ColumnPeriods {
  /** the period of each column of figures; null for a column that is not read */
  periods: (Period | null)[];
  /** which of the two ways settled them */
  from: 'sentence' | 'headings';
  scale: MoneyScale | null;
  /** why a column is not read, for the document's notes */
  skipped: string[];
  /** the sentence that introduces the table */
  sentence: string;
  /** the words straight above the first row (see Above.lead) */
  lead: string;
  /** the columns whose period is the one the table reader gave them (so its doubts apply) */
  fromReader?: boolean[];
}

export interface ColumnsUnread {
  unread: string;
  /** nothing over the columns names a year or heads them in words, and no sentence above names a period: the table may carry on another one */
  headless: boolean;
  /** set when the table is introduced as the figures of other companies: no period of its columns is the issuer's */
  peers?: boolean;
  scale: MoneyScale | null;
  lead: string;
}

/**
 * The period of every column of figures, or the reason the table is left unread. Two things have to
 * agree: the periods named (by the sentence above the table, in its order, or else by the column
 * headings as the table reader took them) and what is printed over each column: the year, and where
 * the heading says it, whether the column is for a part of a year or a whole one. A table whose
 * columns cannot be settled that way is not read: a figure filed under the wrong period is worse
 * than no figure. Nor is a table introduced as the figures of other companies.
 */
export function columnPeriods(page: ParsedPage, t: Table): ColumnPeriods | ColumnsUnread {
  const n = t.columns.length;
  const { sentences, headings, scale, lead } = above(page, t);
  const said = `${sentences.join(' ')} ${headings.map((h) => h.text).join(' ')}`;
  if (PEERS.test(said)) return { unread: 'it is introduced as a comparison with other companies, whose figures are not the issuer\'s', headless: false, peers: true, scale, lead };
  const seen = over(t, headings);
  const fits = (p: Period | null, i: number) =>
    !!p && seen[i].years.length > 0 && seen[i].years.every((y) => y === yearOf(p)) && (seen[i].kind === null || seen[i].kind === p.kind) && (seen[i].own === null || seen[i].own!.key === p.key);
  const distinct = (ps: (Period | null)[]) => new Set(ps.filter(Boolean).map((p) => p!.key)).size === ps.filter(Boolean).length;
  let periods: (Period | null)[] | null = null;
  let from: ColumnPeriods['from'] = 'sentence';
  let sentence = sentences[0] ?? '';
  let named: Period[] = [];
  let fromReader: boolean[] | undefined;
  for (const s of sentences) {
    named = periodsNamedIn(s);
    if (!named.length) continue;
    // the sentence names its periods in the order of the columns: all of them, or none is taken from it
    if (named.length === n && distinct(named) && named.every(fits)) {
      periods = named;
      sentence = s;
    }
    break;
  }
  if (!periods) {
    // each column on its own heading: the date its own cells print, or else the period the table
    // reader took from the headings over it, where the year printed over the column agrees
    const own = t.columns.map((c, i) => seen[i].own ?? (fits(c.period, i) ? c.period : null));
    if (own.some(Boolean) && distinct(own)) {
      periods = own;
      from = 'headings';
      fromReader = t.columns.map((c, i) => !seen[i].own && !!own[i]);
    }
  }
  if (!periods) {
    const printed = seen.map((o) => (o.years.length ? o.years.join('/') : 'none')).join(', ');
    return {
      unread: named.length
        ? `the sentence above it names ${named.length} period${named.length === 1 ? '' : 's'} (${named.map((p) => periodName(p.key)).join(', ')}) and the table has ${n} column${n === 1 ? '' : 's'} of figures, with the years ${printed} printed over them`
        : `no sentence above it names its periods, and its column headings do not give a period that the year printed over the column confirms (years over the columns: ${printed})`,
      headless: !named.length && seen.every((o) => !o.years.length) && !headedInWords(t, headings),
      scale,
      lead,
    };
  }
  const skipped: string[] = [];
  periods = periods.map((p) => {
    if (!p || runsFromApril(p)) return p;
    skipped.push(
      p.months === 12
        ? `the column for the year ended ${p.endDate} is not read: the periods read are financial years that end on 31 March and the parts of one that run from 1 April`
        : `the column for the ${p.months} months ended ${p.endDate} is not read: a part-year period of an offer document runs from 1 April, and this one would not`,
    );
    return null;
  });
  if (!periods.some(Boolean)) return { unread: skipped.join('; '), headless: false, scale, lead };
  return { periods, from, scale, skipped, sentence, lead, fromReader };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

type Kind = 'money' | 'perShare' | 'pct';

interface SummaryRule {
  key: string;
  kind: Kind;
  /** the label, cleaned (see cleanLabel), must match this in full */
  is: RegExp;
  /** or the label is this under a group heading that `under` accepts ("Basic" under "Earnings per share") */
  short?: RegExp;
  under?: (heading: string) => boolean;
}

const EPS = String.raw`(?:restated )?(?:earnings?|earnings? loss) per (?:equity )?share(?: eps)?|eps`;
/**
 * A group heading that is earnings per share as a whole: "Earnings per equity share (face value of
 * ₹ 10 each):", "Restated basic and diluted EPS". A heading that only mentions it is another
 * measure: "Weighted average number of equity shares for computing earnings per share".
 */
const EPS_HEADING = new RegExp(`^(?:restated )?(?:basic (?:and )?diluted )?(?:${EPS})(?![a-z])`);
const isEpsHeading = (heading: string): boolean => EPS_HEADING.test(cleanLabel(heading).label);
const PROFIT = String.raw`(?:restated )?(?:net )?(?:profit(?: loss| or loss| and loss)?|loss)`;
const FOR_THE_YEAR = String.raw`for the (?:year|period)(?: (?:year|period))?`;
/** "from", "generated from", "from / (used in)", "(used in) / generated from": the joining words of a cash-flow line */
const CASH = String.raw`(?:net )?cash (?:flows? )?(?:(?:generated|used|provided|from|in|by|inflow|outflow) )+`;

/**
 * The rows of the summary tables, each known by its whole label. A label that says more than the
 * measure ("Adjusted EBITDA", "Profit for the year before exceptional items", "Profit attributable
 * to owners", "Revenue from operations (from India)", "Return on average net worth") matches
 * nothing here: it is another measure, or may be.
 *
 * Two rows of the prescribed summary are left out on purpose, because an issuer defines them its
 * own way and the figure cannot stand for a line of the statements: "Net worth" (not total equity:
 * it leaves out some reserves) and "Total borrowings" (with or without interest accrued, current
 * maturities and lease liabilities; the one reading of it kept is the capitalisation statement's,
 * which the total-debt calculation is compared with).
 */
export const SUMMARY_RULES: SummaryRule[] = [
  { key: 'fin.shareCapital', kind: 'money', is: /^(?:paid up )?(?:equity )?share capital$/ },
  { key: 'fin.revenue', kind: 'money', is: /^(?:total )?revenue from operations?$/ },
  { key: 'fin.totalIncome', kind: 'money', is: /^total income$/ },
  { key: 'fin.pbt', kind: 'money', is: new RegExp(`^(?:${PROFIT} before tax(?: ${FOR_THE_YEAR})?|pbt)$`) },
  { key: 'fin.pat', kind: 'money', is: new RegExp(`^(?:${PROFIT} (?:after tax(?: pat)?(?: and extraordinary items)?(?: ${FOR_THE_YEAR})?|${FOR_THE_YEAR}(?: pat)?)|pat)$`) },
  { key: 'fin.epsBasic', kind: 'perShare', is: new RegExp(`^(?:basic (?:${EPS})|(?:${EPS}) basic)$`), short: /^basic(?: eps)?$/, under: isEpsHeading },
  { key: 'fin.epsDiluted', kind: 'perShare', is: new RegExp(`^(?:diluted (?:${EPS})|(?:${EPS}) diluted)$`), short: /^diluted(?: eps)?$/, under: isEpsHeading },
  { key: 'val.navPerShare', kind: 'perShare', is: /^net asset value(?: nav)? per (?:equity )?share(?: of face value (?:of )?(?:₹|rs\.?|inr)? ?\d+(?: each)?)?$/ },
  { key: 'val.ronw', kind: 'pct', is: /^(?:ronw|return on (?:average )?net ?worth(?: ronw)?)$/ },
  { key: 'fin.totalEquity', kind: 'money', is: /^total equity$/ },
  { key: 'fin.totalAssets', kind: 'money', is: /^total assets$/ },
  { key: 'fin.cfo', kind: 'money', is: new RegExp(`^${CASH}operating activities$`) },
  { key: 'fin.cfi', kind: 'money', is: new RegExp(`^${CASH}investing activities$`) },
  { key: 'fin.cff', kind: 'money', is: new RegExp(`^${CASH}financing activities$`) },
  { key: 'kpi.ebitda', kind: 'money', is: /^ebitda$/ },
  { key: 'kpi.ebitdaMargin', kind: 'pct', is: /^ebitda margin$/ },
  { key: 'kpi.patMargin', kind: 'pct', is: /^(?:pat|profit after tax) margin$/ },
  { key: 'kpi.grossProfit', kind: 'money', is: /^gross profit$/ },
  { key: 'kpi.grossMargin', kind: 'pct', is: /^gross (?:profit )?margin$/ },
  { key: 'kpi.roe', kind: 'pct', is: /^(?:roe|return on equity(?: roe)?)$/ },
  { key: 'kpi.roce', kind: 'pct', is: /^(?:roce|return on capital employed(?: roce)?)$/ },
];

const SCALE_WORD = String.raw`(?:millions?|mn|lakhs?|lacs?|crores?|cr|thousands?|billions?|bn)\b`;
const UNIT_IN_LABEL = new RegExp(String.raw`\(?\s*(?:in\s+)?(?:₹|Rs\.?|INR)\s*(?:in\s+)?${SCALE_WORD}\.?\s*\)?|\(?\s*in\s+(?:₹|Rs\.?|INR)(?:\s*\/\s*share)?\s*\)?`, 'gi');

/**
 * The unit a sentence states for the table it introduces: the currency and the scale with no figure
 * between them ("(₹ in million)", "in ₹ lakhs"), or "amounts in lakhs". An amount the sentence
 * mentions ("raised ₹ 25.00 crore") states no unit for the table.
 */
const UNIT_STATED = new RegExp(String.raw`(?:₹|Rs\.?|INR|rupees)\s*(?:in\s+)?${SCALE_WORD}|\b(?:amounts?|figures)\s+(?:are\s+)?(?:stated\s+|expressed\s+|presented\s+)?in\s+${SCALE_WORD}`, 'gi');

function statedScale(sentence: string): MoneyScale | null {
  const units = new Set((sentence.match(UNIT_STATED) ?? []).map((u) => detectScale(u)));
  return units.size === 1 ? [...units][0] : null;
}

/** A bracket that only refers to a line or a sum of lines: "(A)", "(iv)", "(IV = I + II)", "(A+B)". */
const REFERENCE = /^(?:[A-Za-z]|[ivx]{1,5}|[IVX]{1,5}|\d{1,2})(?:\s*[-+=/*]\s*(?:[A-Za-z]|[ivx]{1,5}|[IVX]{1,5}|\d{1,2}))*$/;
/** A bracket written the way a short name is: "(PAT)", "(EPS)", "(RoNW)", "(EBITDA)". Not "(India)". */
const SHORT_NAME = /^(?:[A-Z][a-z]?){2,6}$/;

/**
 * Whether such a bracket is the short name of the words before it: its letters are the first
 * letters of those words, in their order ("(PAT)" after "Profit after tax", "(RoNW)" after "Return
 * on Net Worth", "(EBITDA)" after "Earnings before interest, taxes, depreciation and
 * amortisation"). "(USA)", "(TTM)" or "(OEM)" after a measure is not: it says which part of the
 * measure the row is, so it stays in the label.
 */
function isShortNameOf(short: string, before: string): boolean {
  const initials = (before.toLowerCase().match(/[a-z]+/g) ?? []).map((w) => w[0]);
  let at = 0;
  for (const letter of short.toLowerCase()) {
    at = initials.indexOf(letter, at) + 1;
    if (!at) return false;
  }
  return true;
}
/** The words of a unit, and nothing else: "(₹)", "(in %)", "(Rs. per share)", "(times)". */
const UNIT_WORDS = /₹|\brs\b\.?|\binr\b|\brupees?\b|\bin\b|%|\bper ?cent\b|\bpercentage\b|\btimes\b|\bx\b|\bper\b|\bequity\b|\bshare\b|[/.,\s]/gi;

export interface CleanLabel {
  /** lower case, without its item number, footnote marks, reference brackets and unit */
  label: string;
  scale: MoneyScale | null;
  pct: boolean;
}

/**
 * A row label as its words alone: "2 Net Worth (1)" is "net worth", "Net Asset Value Per Equity
 * Share(4)" is "net asset value per equity share", "- Basic(in ₹) (1)" is "basic", "EBITDA2" is
 * "ebitda", and "Profit/(Loss) for the period/year(20) in ₹ million" is "profit loss for the period
 * year", in millions. A bracket that says which part of the measure the row is keeps its words:
 * "Revenue from operations (from India)" is "revenue from operations from india" and "EBITDA
 * (TTM)" is "ebitda ttm", other measures than revenue from operations and EBITDA. Only a bracket
 * that repeats the label as its short name is dropped: "Profit after tax (PAT)".
 */
export function cleanLabel(raw: string): CleanLabel {
  // footnote numbers first, so that a unit they stand inside is still read ("₹ in (8) million")
  let s = raw.replace(/\(\d{1,2}\)/g, ' ').replace(/\s+/g, ' ').trim();
  const scale = detectScale(s.match(UNIT_IN_LABEL)?.join(' ') ?? '');
  const pct = /%|\bper ?cent\b|\bpercentage\b/i.test(s);
  s = s.replace(UNIT_IN_LABEL, ' ').replace(/[“”"‘’']/g, ' ');
  // the definition after the name: "EBITDA Margin as a percentage of Total Income", "PAT Margin (% of Total Income)"
  s = s.replace(/\s+as\s+(?:a\s+)?(?:%|percentage)\s+of\b.*$/i, ' ').replace(/\(\s*%\s+of\b[^)]*\)?/i, ' ');
  s = s.replace(/\(([^()]*)\)/g, (bracket: string, inner: string, at: number, whole: string) => {
    const x = inner.trim();
    // a short name with nothing around it is the end of a label that began on the line above, not a row of its own
    const alone = !whole.slice(0, at).trim() && !whole.slice(at + bracket.length).trim();
    if (!x || REFERENCE.test(x) || (SHORT_NAME.test(x) && (alone || isShortNameOf(x, whole.slice(0, at)))) || !x.replace(UNIT_WORDS, '')) return ' ';
    return ` ${x} `;
  });
  s = s
    .replace(/^\s*(?:[-–—•]|\(?(?:[ivx]{1,5}|[a-z]|\d{1,2})[.)]|\d{1,2}(?=\s))\s*/i, '')
    .replace(/([A-Za-z])\d{1,2}(?=\s|$)/g, '$1') // footnote numbers printed against a word: "EBITDA2", "Margin5"
    .replace(/[%*#^@$†‡:()]+/g, ' ')
    .replace(/[/&,-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return { label: s, scale, pct };
}

interface RowHit {
  row: TRow;
  clean: CleanLabel;
  rule: SummaryRule;
  /** matched as the short name under a group heading ("Basic" under "Earnings per share") */
  under: string | null;
}

const BOTH_EPS = new RegExp(`^(?:basic (?:and )?diluted (?:${EPS})|(?:${EPS}) basic (?:and )?diluted)$`);

function rulesOf(row: TRow, lead: string): RowHit[] {
  const clean = cleanLabel(row.label);
  const group = row.group ?? lead;
  const inEps = !!group && isEpsHeading(group);
  // one row for both: "Basic and diluted earnings per share", "Basic & Diluted" under "Earnings per share"
  if (BOTH_EPS.test(clean.label) || (/^basic (?:and )?diluted(?: eps)?$/.test(clean.label) && (inEps || /eps$/.test(clean.label)))) {
    return SUMMARY_RULES.filter((r) => r.key === 'fin.epsBasic' || r.key === 'fin.epsDiluted').map((rule) => ({ row, clean, rule, under: BOTH_EPS.test(clean.label) ? null : group }));
  }
  const out: RowHit[] = [];
  for (const rule of SUMMARY_RULES) {
    if (rule.is.test(clean.label)) out.push({ row, clean, rule, under: null });
    else if (rule.short?.test(clean.label) && !!group && rule.under?.(group)) out.push({ row, clean, rule, under: group });
  }
  return out;
}

/** A table is one of the summary tables when it prints at least this many of their rows. */
const MIN_ROWS = 3;

export interface SummaryOptions {
  /** what the table is, for the citation: "Abridged prospectus: summary of financial information" */
  locator: string;
  /** the same for a table introduced as the key performance indicators */
  kpiLocator?: string;
  /** read only these fields (the others are read elsewhere in the same chapter) */
  only?: Set<string>;
  confidence?: number;
}

/** One table of the pages, with the summary rows found in it and its columns as settled. */
interface Part {
  page: ParsedPage;
  t: Table;
  found: Map<string, RowHit[]>;
  cols: ColumnPeriods | ColumnsUnread;
  /** the earlier part of the same table: above it on the page, or on the page before */
  continues: Part | null;
  scale: MoneyScale | null;
}

interface Reading {
  key: string;
  period: Period;
  value: number;
  precision: number;
  part: Part;
  hit: RowHit;
  cell: TCell;
  /** the column the figure is read from */
  ci: number;
  scale: MoneyScale | null;
}

const settled = (c: Part['cols']): c is ColumnPeriods => !('unread' in c);
const keysOf = (c: ColumnPeriods) => c.periods.map((p) => p?.key ?? '-').join(',');

/** Two tables with the same number of columns at the same places (a table carried on further down, or on a new page). */
function sameColumns(a: Table, b: Table): boolean {
  return a.columns.length === b.columns.length && a.columns.every((c, i) => Math.abs(c.right - b.columns[i].right) <= 12);
}

/**
 * Read the summary tables on these pages. Returns the number of values read.
 *
 * A table is read when at least three of the rows above are found in it (counting the parts of it
 * that the page layout set apart) and the period of its columns is settled. A table with the rows
 * but without settled columns is reported in the document's notes, and so is a row printed without
 * a unit, and a measure the pages give two different figures for: the labels do not say which one
 * is meant, so neither is used.
 */
export function readSummaryTables(ctx: ExtractContext, pages: ParsedPage[], o: SummaryOptions): number {
  // 1. every table of the pages, with its columns settled or not, and the summary rows it prints
  const parts: Part[] = [];
  let lastOfPage: { pageNo: number; part: Part | null } | null = null;
  for (const page of pages) {
    const tables = readTables(page);
    let prevHere: Part | null = null;
    tables.forEach((t, i) => {
      let cols = columnPeriods(page, t);
      const prev: Part | null = i > 0 ? prevHere : lastOfPage && lastOfPage.pageNo === page.pageNo - 1 ? lastOfPage.part : null;
      let continues: Part | null = null;
      if (prev && settled(prev.cols) && sameColumns(prev.t, t)) {
        // no headings of its own, the same columns: the rest of the table above it, or of the one on the page before
        if (!settled(cols) && cols.headless) {
          cols = { ...prev.cols, skipped: [], scale: cols.scale, lead: cols.lead };
          continues = prev;
        }
        // the headings repeated at the top of a new page, with no sentence of its own
        else if (i === 0 && settled(cols) && cols.from === 'headings' && keysOf(cols) === keysOf(prev.cols)) continues = prev;
      }
      const found = new Map<string, RowHit[]>();
      for (const row of t.rows) {
        if (!row.values.some((v) => v && v.parsed.value !== null)) continue;
        for (const hit of rulesOf(row, cols.lead)) found.set(hit.rule.key, [...(found.get(hit.rule.key) ?? []), hit]);
      }
      // the unit is said once, over the first part
      const part: Part = { page, t, found, cols, continues, scale: cols.scale ?? continues?.scale ?? null };
      parts.push(part);
      prevHere = part;
    });
    lastOfPage = { pageNo: page.pageNo, part: prevHere };
  }

  // 2. a table and the parts that carry it on count their rows together
  const head = (p: Part): Part => (p.continues ? head(p.continues) : p);
  const rowsOfTable = new Map<Part, Set<string>>();
  for (const p of parts) {
    const h = head(p);
    const set = rowsOfTable.get(h) ?? new Set<string>();
    for (const k of p.found.keys()) set.add(k);
    rowsOfTable.set(h, set);
  }

  // 3. the readings
  const readings: Reading[] = [];
  for (const part of parts) {
    if ((rowsOfTable.get(head(part))?.size ?? 0) < MIN_ROWS) continue;
    const { page, cols } = part;
    const keys = [...part.found.keys()].filter((k) => !o.only || o.only.has(k));
    if (!keys.length) continue;
    if (!settled(cols)) {
      noteUnread(ctx, keys, `${o.locator}: the table on page ${page.pageNo} was not read, because ${cols.unread}.`);
      continue;
    }
    for (const reason of cols.skipped) noteUnread(ctx, keys, `${o.locator}: in the table on page ${page.pageNo}, ${reason}.`);
    for (const key of keys) {
      const { rule } = part.found.get(key)![0];
      // an amount is never printed as a percentage, and a percentage never in rupees
      const hits = part.found.get(key)!.filter((h) => (rule.kind === 'pct' ? !h.clean.scale : !h.clean.pct));
      if (!hits.length) continue;
      // two rows for one measure (before and after a bonus issue, say): the labels do not say which
      const figures = (h: RowHit) => h.row.values.map((v) => v?.text ?? '').join('|');
      if (hits.length > 1 && new Set(hits.map(figures)).size > 1) {
        noteUnread(ctx, [key], `${fieldDef(key).label}: ${o.locator} (page ${page.pageNo}) prints ${hits.length} rows for it (${hits.map((h) => `"${h.row.label}"`).join(', ')}); not read, because the labels do not say which one to use.`);
        continue;
      }
      const hit = hits[0];
      const { row, clean } = hit;
      const scale = rule.kind === 'money' ? (clean.scale ?? part.scale) : null;
      if (rule.kind === 'money' && !scale) {
        noteUnread(ctx, [key], `${fieldDef(key).label}: ${o.locator} (page ${page.pageNo}) prints it without saying whether the figures are in lakhs, millions or crores; not read.`);
        continue;
      }
      cols.periods.forEach((period, ci) => {
        const cell = row.values[ci];
        if (!period || !cell || cell.parsed.value === null) return;
        if (rule.kind !== 'pct' && cell.parsed.isPercent) return;
        // a percentage is read where the row or the figure says it is one: "14.95" under "RoNW" alone may be a ratio
        if (rule.kind === 'pct' && !clean.pct && !cell.parsed.isPercent) return;
        const unit = Math.pow(10, -cell.parsed.decimals);
        readings.push({
          key,
          period,
          value: scale ? shiftDecimal(cell.parsed.value, SCALE_EXP[scale]) : cell.parsed.value,
          precision: scale ? shiftDecimal(unit, SCALE_EXP[scale]) : unit,
          part,
          hit,
          cell,
          ci,
          scale,
        });
      });
    }
  }

  // 4. one measure, one figure: where the pages give two, neither is used
  let n = 0;
  const byField = new Map<string, Reading[]>();
  for (const r of readings) byField.set(`${r.key}@${r.period.key}`, [...(byField.get(`${r.key}@${r.period.key}`) ?? []), r]);
  for (const rs of byField.values()) {
    const def = fieldDef(rs[0].key);
    const same = (a: Reading, b: Reading) => {
      const d = Math.abs(a.value - b.value);
      return d <= Math.max(def.absTolerance ?? 0, 0.5 * a.precision + 0.5 * b.precision) + 1e-9 * Math.max(1, Math.abs(a.value)) || (!!def.tolerance && d <= def.tolerance * Math.max(Math.abs(a.value), Math.abs(b.value)));
    };
    const other = rs.find((r) => !same(rs[0], r));
    if (other) {
      const said = (r: Reading) => `${r.cell.text}${r.scale ? ` (₹ ${r.scale.toLowerCase()})` : ''} under "${r.hit.row.label}" on page ${r.part.page.pageNo}`;
      noteUnread(ctx, [rs[0].key], `${def.label}, ${periodName(rs[0].period.key)}: ${o.locator} prints ${said(rs[0])} and ${said(other)}. The labels do not say which one is the measure, so neither is used as a reading.`);
      continue;
    }
    const pagesDone = new Set<number>();
    for (const r of rs) {
      // the same figure twice on a page is one reading
      if (pagesDone.has(r.part.page.pageNo)) continue;
      pagesDone.add(r.part.page.pageNo);
      const { part, hit, cell, period, scale } = r;
      const cols = part.cols as ColumnPeriods;
      const notes: string[] = [];
      if (part.continues) notes.push(`Table carried on from ${part.continues.page.pageNo === part.page.pageNo ? 'higher up the page' : `page ${part.continues.page.pageNo}`}; its columns${scale && !cols.scale && !hit.clean.scale ? ' and unit' : ''} as headed there`);
      else if (cols.from === 'sentence') notes.push('Column periods as named, in order, by the sentence above the table; the year printed over each column agrees');
      if (/\*/.test(cell.text) && period.kind === 'STUB') notes.push('Not annualised (stub period)');
      const kpi = !!o.kpiLocator && /key performance indicators?|\bKPIs?\b/i.test(`${cols.sentence} ${head(part).t.caption}`);
      add(ctx, r.key, r.value, {
        period: period.key,
        raw: cell.text,
        page: part.page,
        excerpt: `${hit.under ? `${hit.under} — ` : ''}${hit.row.label} — ${period.kind === 'FY' ? 'FY ended' : `${period.months}M ended`} ${period.endDate}: ${cell.text}${scale ? ` (₹ ${scale.toLowerCase()})` : ''}`,
        bbox: [hit.row.x0, hit.row.y - 2, hit.row.x1, hit.row.yTop],
        locator: kpi ? o.kpiLocator : o.locator,
        confidence: confidenceForPage(part.page, o.confidence ?? 0.93),
        method: 'table',
        reader: 'summary-table',
        precision: r.precision,
        // a period the table reader gave the column comes with what its heading gives to doubt it
        doubts: cols.fromReader?.[r.ci] && part.t.columns[r.ci]?.period?.key === period.key ? cell.doubts : undefined,
        notes: notes.length ? notes : undefined,
      });
      n++;
    }
  }
  return n;
}
